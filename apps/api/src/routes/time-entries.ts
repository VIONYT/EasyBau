import type { Tx } from '@easybau/db'
import { workingDay } from '@easybau/domain'
import { csv, germanDate } from '@easybau/exports'
import {
  type TimeEntryDto,
  type TimeEntryList,
  type TimePosition,
  timeApproveRequest,
  timeEntryQuery,
  timeEntryRequest,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  requireAuth,
  requirePermission,
  requireVisibleProject,
  type Services,
} from '../context.js'
import { forbidden, HttpError, notFound, parse } from '../http.js'
import { contentDisposition } from './pdf.js'
import { plannedDocuments } from './project-figures.js'

/**
 * Zeiterfassung (Phase 2, Entscheidung Nutzer): times are recorded afterwards (no clock), by the
 * person (time.own), for people of one's own projects (time.team, Kolonne) or for anyone
 * (time.others, the office). The office approves; approved entries are locked by the database and
 * corrected by a reversal (Gegenbuchung). Hints by the Arbeitszeitgesetz never block anything.
 */

const MAX_RANGE_DAYS = 62
const idParam = z.object({ id: z.uuid('Ungültige ID.') })

const canTime = (auth: AuthContext) =>
  ['time.own', 'time.team', 'time.others'].some((p) => auth.permissions.has(p))

/** Entries the person may see: everything (office), own + own projects (Kolonne), or own. */
export function visible(tx: Tx, auth: AuthContext, alias = 'e') {
  const e = tx(alias)
  if (auth.permissions.has('time.others')) return tx`true`
  if (auth.permissions.has('time.team'))
    return tx`(${e}.user_id = ${auth.userId} or exists (
      select 1 from project_member m where m.project_id = ${e}.project_id and m.user_id = ${auth.userId}))`
  return tx`${e}.user_id = ${auth.userId}`
}

interface Row extends Omit<TimeEntryDto, 'canDelete'> {
  createdBy: string
}

const COLUMNS = (tx: Tx) => tx`
  e.id, json_build_object('id', u.id, 'displayName', u.display_name) as "user",
  json_build_object('id', p.id, 'number', p.number, 'name', p.name) as project,
  to_char(e.work_date, 'YYYY-MM-DD') as "workDate", to_char(e.start_time, 'HH24:MI') as start,
  to_char(e.end_time, 'HH24:MI') as "end", e.break_minutes as "breakMinutes", e.minutes, e.note,
  to_char(e.approved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "approvedAt",
  e.reverses_entry_id as "reversesEntryId",
  (select json_build_object('id', i.id, 'oz', i.oz, 'shortText', i.short_text)
   from document_item i where i.id = e.document_item_id) as position,
  exists (select 1 from time_entry r where r.reverses_entry_id = e.id) as reversed,
  e.created_by as "createdBy"`

const toDto = (auth: AuthContext, row: Row): TimeEntryDto => {
  const { createdBy, ...entry } = row
  return {
    ...entry,
    canDelete:
      !row.approvedAt &&
      (auth.permissions.has('time.others') ||
        createdBy === auth.userId ||
        (row.user.id === auth.userId && auth.permissions.has('time.own'))),
  }
}

async function listEntries(
  tx: Tx,
  auth: AuthContext,
  query: z.output<typeof timeEntryQuery>,
): Promise<TimeEntryList> {
  const rows = await tx<Row[]>`
    select ${COLUMNS(tx)}
    from time_entry e join app_user u on u.id = e.user_id join project p on p.id = e.project_id
    where e.work_date between ${query.from} and ${query.to}
      and (${query.userId ?? null}::uuid is null or e.user_id = ${query.userId ?? null})
      and (${query.projectId ?? null}::uuid is null or e.project_id = ${query.projectId ?? null})
      and ${visible(tx, auth)}
    order by e.work_date, u.display_name, e.start_time, e.created_at`
  const counted = rows.filter((r) => !r.reversed && !r.reversesEntryId)
  const groups = new Map<string, typeof counted>()
  for (const r of counted) {
    const key = `${r.user.id}|${r.workDate}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  // Entered for a day the person is away (Urlaub, krank …): allowed, only a hint (Entscheidung Nutzer).
  const away = await tx<{ userId: string; day: string }[]>`
    select a.user_id as "userId", to_char(d, 'YYYY-MM-DD') as day
    from absence a, generate_series(greatest(a.start_date, ${query.from}::date),
                                    least(a.end_date, ${query.to}::date), interval '1 day') d
    where a.start_date <= ${query.to} and a.end_date >= ${query.from}
      and a.user_id = any(${[...new Set(counted.map((r) => r.user.id))]}::uuid[])`
  const absent = new Set(away.map((a) => `${a.userId}|${a.day}`))
  return {
    items: rows.map((r) => toDto(auth, r)),
    days: [...groups.entries()].map(([key, entries]) => {
      const day = workingDay(
        entries.map((e) => ({ start: e.start, end: e.end, breakMinutes: e.breakMinutes })),
      )
      return {
        userId: entries[0]?.user.id as string,
        workDate: entries[0]?.workDate as string,
        ...day,
        hints: absent.has(key) ? [...day.hints, 'absent' as const] : day.hints,
      }
    }),
  }
}

/**
 * Positions times can be assigned to: those of a finalized contract (AB + beauftragte Nachträge),
 * the same positions the Nachkalkulation counts as Soll. Without a finalized AB: none (items of a
 * draft or a quote would not be the ones billed later).
 */
export async function timePositions(tx: Tx, projectId: string): Promise<TimePosition[]> {
  const { docs, basis } = await plannedDocuments(tx, projectId)
  if (basis?.kind !== 'contract') return []
  const positions: TimePosition[] = []
  for (const doc of docs) {
    const rows = await tx<(TimePosition & { sort: number })[]>`
      select i.id, i.oz, i.short_text as "shortText"
      from document_item i join document d on d.id = i.document_id
      where i.document_id = ${doc.id} and d.status <> 'draft'
        and i.position_type in ('item', 'lump_sum')
      order by i.sort, i.id`
    positions.push(...rows.filter((r) => !doc.onlyItems || doc.onlyItems.has(r.id)))
  }
  return positions
}

/** May the person record times for `userId` on this project? */
async function checkTarget(tx: Tx, auth: AuthContext, userId: string, projectId: string) {
  const [member] = await tx<{ name: string; inProject: boolean; meInProject: boolean }[]>`
    select u.display_name as name,
      exists (select 1 from project_member m where m.project_id = ${projectId} and m.user_id = u.id) as "inProject",
      exists (select 1 from project_member m where m.project_id = ${projectId} and m.user_id = ${auth.userId}) as "meInProject"
    from membership ms join app_user u on u.id = ms.user_id
    where ms.user_id = ${userId} and (ms.valid_until is null or ms.valid_until > now())`
  if (!member)
    throw new HttpError(400, 'Diese Person gehört nicht zur Firma.', { userIds: 'Unbekannt' })
  if (auth.permissions.has('time.others')) return member.name
  if (
    userId === auth.userId &&
    (auth.permissions.has('time.own') || auth.permissions.has('time.team'))
  )
    return member.name
  if (auth.permissions.has('time.team') && member.inProject && member.meInProject)
    return member.name
  throw forbidden()
}

export function registerTimeEntryRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/time-entries', async (request): Promise<TimeEntryList> => {
    const auth = requireAuth(request)
    if (!canTime(auth)) throw forbidden()
    const query = parse(timeEntryQuery, request.query)
    if (Date.parse(query.to) - Date.parse(query.from) > MAX_RANGE_DAYS * 86_400_000)
      throw new HttpError(400, `Höchstens ${MAX_RANGE_DAYS} Tage auf einmal.`, { to: 'Zu lang' })
    return inTenant(services, auth, (tx) => listEntries(tx, auth, query))
  })

  app.get('/api/v1/projects/:id/time-positions', async (request): Promise<TimePosition[]> => {
    const auth = requireAuth(request)
    // Also for assigning incoming invoices and costs to a position (Nachkalkulation).
    if (
      !canTime(auth) &&
      !auth.permissions.has('incoming_invoice.write') &&
      !auth.permissions.has('price.view')
    )
      throw forbidden()
    const { id } = parse(idParam, request.params)
    return inTenant(services, auth, async (tx) => {
      await requireVisibleProject(tx, auth, id)
      return timePositions(tx, id)
    })
  })

  app.post('/api/v1/time-entries', async (request, reply) => {
    const auth = requireAuth(request)
    if (!canTime(auth)) throw forbidden()
    const input = parse(timeEntryRequest, request.body)
    const userIds = [...new Set(input.userIds ?? [auth.userId])]
    const result = await inTenant(services, auth, async (tx) => {
      // Offline: the same client id again answers with the entry recorded the first time.
      if (input.id) {
        const [existing] = await tx<{ createdBy: string }[]>`
          select created_by as "createdBy" from time_entry where id = ${input.id}`
        if (existing) {
          if (existing.createdBy !== auth.userId) throw new HttpError(409, 'Die ID ist vergeben.')
          return { status: 200, ids: [input.id] }
        }
      }
      await requireVisibleProject(tx, auth, input.projectId)
      if (
        input.documentItemId &&
        !(await timePositions(tx, input.projectId)).some((p) => p.id === input.documentItemId)
      )
        throw new HttpError(400, 'Diese Position gehört nicht zum Auftrag des Projekts.', {
          documentItemId: 'Unbekannt',
        })
      const ids: string[] = []
      // Sorted, so two Kolonnen in reverse order cannot deadlock on the locks below.
      for (const userId of [...userIds].sort()) {
        const name = await checkTarget(tx, auth, userId, input.projectId)
        // Serializes concurrent entries of the same person and day, so the overlap check holds.
        await tx`select pg_advisory_xact_lock(hashtext(${userId} || ${input.workDate}))`
        // One person cannot be on two sites at once (reversed entries and reversals do not count).
        const [overlap] = await tx`
          select 1 from time_entry e
          where e.user_id = ${userId} and e.work_date = ${input.workDate}
            and e.reverses_entry_id is null
            and not exists (select 1 from time_entry r where r.reverses_entry_id = e.id)
            and e.start_time < ${input.end}::time and e.end_time > ${input.start}::time`
        if (overlap)
          throw new HttpError(
            409,
            `${name} hat am ${germanDate(input.workDate)} schon eine Zeit, die sich überschneidet.`,
            {
              start: 'Überschneidung',
            },
          )
        if (input.breakMinutes >= minutesBetween(input.start, input.end))
          throw new HttpError(400, 'Die Pause ist länger als die Zeit.', {
            breakMinutes: 'Zu lang',
          })
        const [row] = await tx<{ id: string }[]>`
          insert into time_entry (id, tenant_id, user_id, project_id, work_date, start_time, end_time,
                                  break_minutes, note, document_item_id, created_by)
          values (coalesce(${input.id ?? null}::uuid, uuid_v7()), current_tenant_id(), ${userId},
                  ${input.projectId}, ${input.workDate}, ${input.start}, ${input.end},
                  ${input.breakMinutes}, ${input.note ?? null}, ${input.documentItemId ?? null},
                  ${auth.userId})
          returning id`
        ids.push(row?.id as string)
      }
      return { status: 201, ids }
    })
    const items = await inTenant(services, auth, async (tx) =>
      (
        await tx<Row[]>`
          select ${COLUMNS(tx)}
          from time_entry e join app_user u on u.id = e.user_id join project p on p.id = e.project_id
          where e.id in ${tx(result.ids)} order by u.display_name`
      ).map((r) => toDto(auth, r)),
    )
    return reply.code(result.status).send(items)
  })

  app.delete('/api/v1/time-entries/:id', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(idParam, request.params)
    await inTenant(services, auth, async (tx) => {
      const [row] = await tx<Row[]>`
        select ${COLUMNS(tx)}
        from time_entry e join app_user u on u.id = e.user_id join project p on p.id = e.project_id
        where e.id = ${id} and ${visible(tx, auth)}`
      if (!row || !canTime(auth)) throw notFound('Der Zeiteintrag')
      if (row.approvedAt)
        throw new HttpError(409, 'Freigegebene Zeiten lassen sich nicht löschen, nur gegenbuchen.')
      if (!toDto(auth, row).canDelete) throw forbidden()
      await tx`delete from time_entry where id = ${id}`
    })
    return reply.code(204).send()
  })

  app.post('/api/v1/time-entries/approve', async (request): Promise<{ approved: number }> => {
    const auth = requirePermission(request, 'time.others')
    const { ids } = parse(timeApproveRequest, request.body)
    return inTenant(services, auth, async (tx) => {
      // The Kostensatz is frozen now: the person's Lohngruppe, otherwise the first active one.
      const updated = await tx`
        update time_entry t set approved_at = now(), approved_by = ${auth.userId},
          cost_per_hour_cents = coalesce(
            (select w.cost_per_hour_cents from membership m join wage_group w on w.id = m.wage_group_id
             where m.user_id = t.user_id),
            (select cost_per_hour_cents from wage_group where is_active order by sort, name limit 1))
        where id in ${tx(ids)} and approved_at is null
          -- Four eyes: own times only for whoever runs the company (tenant.manage).
          and (t.user_id <> ${auth.userId} or ${auth.permissions.has('tenant.manage')})`
      return { approved: updated.count }
    })
  })

  app.post('/api/v1/time-entries/:id/reverse', async (request, reply) => {
    const auth = requirePermission(request, 'time.others')
    const { id } = parse(idParam, request.params)
    const [entry] = await inTenant(services, auth, async (tx) => {
      const [original] = await tx<{ approved: boolean; reversed: boolean; reversal: boolean }[]>`
        select e.approved_at is not null as approved, e.reverses_entry_id is not null as reversal,
               exists (select 1 from time_entry r where r.reverses_entry_id = e.id) as reversed
        from time_entry e where e.id = ${id}`
      if (!original) throw notFound('Der Zeiteintrag')
      if (!original.approved)
        throw new HttpError(409, 'Nicht freigegebene Zeiten bitte löschen statt gegenbuchen.')
      if (original.reversed || original.reversal)
        throw new HttpError(409, 'Dieser Eintrag ist schon gegengebucht.')
      const [reversal] = await tx<{ id: string }[]>`
        insert into time_entry (tenant_id, user_id, project_id, work_date, start_time, end_time,
                                break_minutes, note, document_item_id, cost_per_hour_cents,
                                reverses_entry_id, approved_at, approved_by, created_by)
        select tenant_id, user_id, project_id, work_date, start_time, end_time, break_minutes,
               note, document_item_id, cost_per_hour_cents, id, now(), ${auth.userId}, ${auth.userId}
        from time_entry where id = ${id}
        returning id`
      return tx<Row[]>`
        select ${COLUMNS(tx)}
        from time_entry e join app_user u on u.id = e.user_id join project p on p.id = e.project_id
        where e.id = ${reversal?.id as string}`
    })
    return reply.code(201).send(toDto(auth, entry as Row))
  })

  /** Für die Lohnabrechnung: alle Zeiten im Zeitraum, Gegenbuchungen negativ. */
  app.get('/api/v1/time-entries/export.csv', async (request, reply) => {
    const auth = requirePermission(request, 'time.others')
    const query = parse(timeEntryQuery, request.query)
    const { items } = await inTenant(services, auth, (tx) => listEntries(tx, auth, query))
    const hours = (minutes: number) => (minutes / 60).toFixed(2).replace('.', ',')
    const body = csv(
      [
        'Datum',
        'Person',
        'Projekt',
        'Position',
        'Beginn',
        'Ende',
        'Pause (min)',
        'Stunden',
        'Status',
        'Notiz',
      ],
      items.map((e) => [
        germanDate(e.workDate),
        e.user.displayName,
        [e.project.number, e.project.name].filter(Boolean).join(' '),
        e.position ? [e.position.oz, e.position.shortText].filter(Boolean).join(' ') : '',
        e.start,
        e.end,
        e.breakMinutes,
        hours(e.reversesEntryId ? -e.minutes : e.minutes),
        e.reversesEntryId ? 'Gegenbuchung' : e.approvedAt ? 'freigegeben' : 'offen',
        e.note ?? '',
      ]),
      { spreadsheet: true },
    )
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', contentDisposition(`Zeiten_${query.from}_${query.to}.csv`))
      .send(`﻿${body}`)
  })
}

const minutesBetween = (start: string, end: string) =>
  Number(end.slice(0, 2)) * 60 +
  Number(end.slice(3)) -
  Number(start.slice(0, 2)) * 60 -
  Number(start.slice(3))

import type { Tx } from '@easybau/db'
import { defectNumber, defectStep, defectsFromText } from '@easybau/domain'
import {
  createDefectRequest,
  type DefectDetail,
  type DefectList,
  type DefectSummary,
  defectStatusRequest,
  type ReportSection,
  type UpdateDefectRequest,
  updateDefectRequest,
  uploadDefectPhotoQuery,
} from '@easybau/schemas'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  projectVisibility,
  requireAuth,
  requirePermission,
  requireVisibleProject,
  type Services,
} from '../context.js'
import { checkIfMatch, etagOf, HttpError, notFound, parse } from '../http.js'
import { usableContact } from './contacts.js'
import { documentSettings } from './document-settings.js'
import { storeUploadedFile } from './files.js'
import { type NewNotification, notify } from './notifications.js'

/**
 * Mängelliste: defects per project with photos, place, deadline and who fixes them (a person of the
 * team or a Nachunternehmer). Everyone who sees the project sees its defects; `report.write` records
 * and changes them, also offline (ADR 0010: ids from the device, repeated requests change nothing).
 * Closing in one or two steps is a company setting (`defectTwoStep`); the check needs `project.write`.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const photoParam = z.object({ id: z.uuid('Ungültige ID.'), fileId: z.uuid('Ungültige ID.') })
const ISO = (tx: Tx, column: string) =>
  tx`to_char(${tx.unsafe(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const invalid = (errors: Record<string, string>) =>
  new HttpError(400, 'Die Eingaben sind unvollständig oder ungültig.', errors)

const canReview = (auth: AuthContext) => auth.permissions.has('project.write')

const summaryColumns = (tx: Tx) => tx`
  d.id, d.project_id as "projectId", d.number, d.title, d.location, d.status,
  to_char(d.due_on, 'YYYY-MM-DD') as "dueOn",
  case when d.assignee_user_id is not null
         then json_build_object('kind', 'user', 'id', au.id, 'name', au.display_name)
       when d.assignee_contact_id is not null
         then json_build_object('kind', 'contact', 'id', ac.id, 'name', ac.display_name) end as assignee,
  (select count(*)::int from defect_photo ph where ph.defect_id = d.id) as "photoCount",
  json_build_object('id', cu.id, 'displayName', cu.display_name) as "createdBy",
  ${ISO(tx, 'd.created_at')} as "createdAt", ${ISO(tx, 'd.updated_at')} as "updatedAt"`

const fromDefects = (tx: Tx) => tx`
  defect d
  join project p on p.id = d.project_id
  join app_user cu on cu.id = d.created_by
  left join app_user au on au.id = d.assignee_user_id
  left join contact ac on ac.id = d.assignee_contact_id`

/** Defects of a project: open ones by deadline, done ones last. */
export async function listDefects(tx: Tx, projectId: string): Promise<DefectSummary[]> {
  return tx<DefectSummary[]>`
    select ${summaryColumns(tx)} from ${fromDefects(tx)}
    where d.project_id = ${projectId}
    order by d.status = 'done', d.due_on nulls last, d.number`
}

export async function loadDefect(
  tx: Tx,
  auth: AuthContext,
  id: string,
): Promise<(DefectDetail & { etag: string }) | null> {
  const [row] = await tx<(Omit<DefectDetail, 'photos' | 'twoStep'> & { updatedRaw: Date })[]>`
    select ${summaryColumns(tx)}, d.description, d.note, d.updated_at as "updatedRaw",
           json_build_object('id', p.id, 'number', p.number, 'name', p.name) as project,
           case when d.fixed_at is not null then json_build_object('at', ${ISO(tx, 'd.fixed_at')},
             'by', (select display_name from app_user where id = d.fixed_by)) end as fixed,
           case when d.done_at is not null then json_build_object('at', ${ISO(tx, 'd.done_at')},
             'by', (select display_name from app_user where id = d.done_by)) end as done,
           (select json_build_object('id', r.id, 'label', t.name || ' vom ' || to_char(r.report_date, 'DD.MM.YYYY'))
            from report r join report_template t on t.id = r.template_id
            where r.id = d.source_report_id) as "sourceReport"
    from ${fromDefects(tx)}
    where d.id = ${id} and ${projectVisibility(tx, auth)}`
  if (!row) return null
  const photos = await tx<DefectDetail['photos']>`
    select ph.file_id as "fileId", f.filename
    from defect_photo ph join file f on f.id = ph.file_id
    where ph.defect_id = ${id} order by ph.created_at, ph.file_id`
  const { updatedRaw, ...defect } = row
  const { defectTwoStep } = await documentSettings(tx)
  return { ...defect, photos, twoStep: defectTwoStep, etag: etagOf(updatedRaw) }
}

function send(reply: FastifyReply, defect: (DefectDetail & { etag: string }) | null, status = 200) {
  if (!defect) throw notFound('Der Mangel')
  const { etag, ...body } = defect
  return reply.status(status).header('etag', etag).send(body)
}

interface LockedDefect {
  projectId: string
  number: number
  title: string
  status: DefectSummary['status']
  updatedAt: Date
  createdBy: string
  assigneeUserId: string | null
  assigneeContactId: string | null
}

async function lockDefect(tx: Tx, auth: AuthContext, id: string): Promise<LockedDefect> {
  const [row] = await tx<LockedDefect[]>`
    select d.project_id as "projectId", d.number, d.title, d.status, d.updated_at as "updatedAt",
           d.created_by as "createdBy", d.assignee_user_id as "assigneeUserId",
           d.assignee_contact_id as "assigneeContactId"
    from defect d join project p on p.id = d.project_id
    where d.id = ${id} and ${projectVisibility(tx, auth)} for update of d`
  if (!row) throw notFound('Der Mangel')
  return row
}

/** Zuständig: only the project team (others could not see the defect) or a usable contact. */
async function assigneeProblem(
  tx: Tx,
  projectId: string,
  input: UpdateDefectRequest,
): Promise<Record<string, string> | null> {
  if (input.assigneeUserId) {
    const [member] = await tx`
      select 1 from project_member where project_id = ${projectId} and user_id = ${input.assigneeUserId}`
    if (!member) return { assigneeUserId: 'Die Person gehört nicht zum Projektteam.' }
  }
  if (input.assigneeContactId && !(await usableContact(tx, input.assigneeContactId))) {
    return { assigneeContactId: 'Unbekannter Kontakt.' }
  }
  return null
}

/** Notifies the others about a defect; the caller removes an earlier notification first. */
function notifyOthers(
  tx: Tx,
  auth: AuthContext,
  userIds: string[],
  input: Omit<NewNotification, 'refId' | 'route'> & { defectId: string },
) {
  const { defectId, ...rest } = input
  return notify(
    tx,
    auth.tenantId,
    userIds.filter((id) => id !== auth.userId),
    { ...rest, refId: defectId, route: `/maengel/${defectId}` },
  )
}

async function notifyAssignee(tx: Tx, auth: AuthContext, id: string, body: string | null = null) {
  const defect = await loadDefect(tx, auth, id)
  await tx`delete from notification where ref_id = ${id} and kind = 'defect_assigned'`
  if (defect?.assignee?.kind !== 'user') return
  await notifyOthers(tx, auth, [defect.assignee.id], {
    kind: 'defect_assigned',
    defectId: id,
    title: `Mangel ${defectNumber(defect.number as number)} beheben: ${defect.title}`,
    body: body ?? [defect.project.name, defect.location].filter(Boolean).join(' · '),
  })
}

/**
 * „Behoben“ reported: the people who may close it check it – those of the project team, or everyone
 * who sees all projects when the team has nobody – and the recorder is told.
 */
async function notifyFixed(
  tx: Tx,
  auth: AuthContext,
  id: string,
  defect: LockedDefect,
  note: string | null,
) {
  const people = await tx<{ id: string; reviewer: boolean; inTeam: boolean }[]>`
    select m.user_id as id, 'project.write' = any(r.permissions) as reviewer,
           exists (select 1 from project_member pm
                   where pm.project_id = ${defect.projectId} and pm.user_id = m.user_id) as "inTeam"
    from membership m join role r on r.id = m.role_id
    where ('project.write' = any(r.permissions) and ('project.read_all' = any(r.permissions) or exists (
             select 1 from project_member pm where pm.project_id = ${defect.projectId} and pm.user_id = m.user_id)))
       or m.user_id = ${defect.createdBy}`
  const team = people.filter((p) => p.reviewer && p.inTeam)
  const reviewers = team.length ? team : people.filter((p) => p.reviewer)
  const title = `Mangel ${defectNumber(defect.number)} behoben`
  const body = [`von ${auth.displayName}`, note].filter(Boolean).join(' · ')
  await notifyOthers(
    tx,
    auth,
    reviewers.map((p) => p.id),
    { kind: 'defect_fixed', defectId: id, title: `${title} – bitte prüfen: ${defect.title}`, body },
  )
  // Already told as reviewer? Then this second text is not added (one per person and defect).
  await notifyOthers(
    tx,
    auth,
    people.filter((p) => p.id === defect.createdBy).map((p) => p.id),
    { kind: 'defect_fixed', defectId: id, title: `${title}: ${defect.title}`, body },
  )
}

async function insertDefect(
  tx: Tx,
  auth: AuthContext,
  projectId: string,
  input: z.output<typeof createDefectRequest> & { sourceReportId?: string },
): Promise<string> {
  // One number after the other, also when two phones synchronise at the same time.
  const [counter] = await tx<{ n: number }[]>`
    insert into defect_counter (project_id, tenant_id, last_number) values (${projectId}, ${auth.tenantId}, 1)
    on conflict (project_id) do update set last_number = defect_counter.last_number + 1
    returning last_number as n`
  const [row] = await tx<{ id: string }[]>`
    insert into defect (id, tenant_id, project_id, number, title, description, location, due_on,
                        assignee_user_id, assignee_contact_id, source_report_id, created_by)
    values (coalesce(${input.id ?? null}::uuid, uuid_v7()), ${auth.tenantId}, ${projectId},
            ${(counter as { n: number }).n}, ${input.title}, ${input.description ?? null}, ${input.location ?? null},
            ${input.dueOn ?? null}::date, ${input.assigneeUserId ?? null}, ${input.assigneeContactId ?? null},
            ${input.sourceReportId ?? null}, ${auth.userId})
    returning id`
  return (row as { id: string }).id
}

export function registerDefectRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/projects/:id/defects', async (request): Promise<DefectList> => {
    const auth = requireAuth(request)
    const { id } = parse(idParam, request.params)
    return inTenant(services, auth, async (tx) => {
      await requireVisibleProject(tx, auth, id)
      const { defectTwoStep } = await documentSettings(tx)
      return { twoStep: defectTwoStep, items: await listDefects(tx, id) }
    })
  })

  app.post('/api/v1/projects/:id/defects', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    const input = parse(createDefectRequest, request.body)
    const result = await inTenant(services, auth, async (tx) => {
      const project = await requireVisibleProject(tx, auth, id)
      // Offline capture sends its own id: the same defect again (sync retry) changes nothing.
      if (input.id) {
        const [existing] = await tx<{ projectId: string }[]>`
          select project_id as "projectId" from defect where id = ${input.id}`
        if (existing) {
          if (existing.projectId !== id)
            throw new HttpError(409, 'Diese Mangel-ID gehört zu einem anderen Projekt.')
          return { defect: await loadDefect(tx, auth, input.id), created: false }
        }
      }
      if (project.archived)
        throw new HttpError(409, 'Das Projekt ist archiviert. Bitte zuerst wiederherstellen.')
      // Left the team or merged away since the phone was offline: keep the defect, without assignee.
      const assignee = (await assigneeProblem(tx, id, input))
        ? { assigneeUserId: null, assigneeContactId: null }
        : {}
      const defectId = await insertDefect(tx, auth, id, { ...input, ...assignee })
      await notifyAssignee(tx, auth, defectId)
      return { defect: await loadDefect(tx, auth, defectId), created: true }
    })
    reply.header('location', `/api/v1/defects/${result.defect?.id}`)
    return send(reply, result.defect, result.created ? 201 : 200)
  })

  app.get('/api/v1/defects/:id', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(idParam, request.params)
    return send(reply, await inTenant(services, auth, (tx) => loadDefect(tx, auth, id)))
  })

  app.patch('/api/v1/defects/:id', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    const input = parse(updateDefectRequest, request.body)
    const defect = await inTenant(services, auth, async (tx) => {
      const current = await lockDefect(tx, auth, id)
      // Done stays as it was accepted.
      if (current.status === 'done')
        throw new HttpError(409, 'Der Mangel ist erledigt. Zum Ändern bitte zuerst wieder öffnen.')
      checkIfMatch(request.headers['if-match'], current.updatedAt)
      const problem = await assigneeProblem(tx, current.projectId, input)
      if (problem) throw invalid(problem)
      const columns: Record<string, unknown> = {}
      if (input.title !== undefined) columns.title = input.title
      if (input.description !== undefined) columns.description = input.description
      if (input.location !== undefined) columns.location = input.location
      if (input.dueOn !== undefined) columns.due_on = input.dueOn
      // One of the two: choosing a person removes the Nachunternehmer and the other way round.
      if (input.assigneeUserId !== undefined || input.assigneeContactId !== undefined) {
        columns.assignee_user_id = input.assigneeUserId ?? null
        columns.assignee_contact_id = input.assigneeContactId ?? null
      }
      if (Object.keys(columns).length) await tx`update defect set ${tx(columns)} where id = ${id}`
      if ('assignee_user_id' in columns && columns.assignee_user_id !== current.assigneeUserId)
        await notifyAssignee(tx, auth, id)
      return loadDefect(tx, auth, id)
    })
    return send(reply, defect)
  })

  // Only for entries made by mistake; a real defect is closed, not deleted.
  app.delete('/api/v1/defects/:id', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    await inTenant(services, auth, async (tx) => {
      const current = await lockDefect(tx, auth, id)
      if (current.status !== 'open')
        throw new HttpError(409, 'Löschen lassen sich nur offene Mängel.')
      if (current.createdBy !== auth.userId && !canReview(auth)) {
        throw new HttpError(
          403,
          'Nur die erstellende Person oder die Projektleitung kann diesen Mangel löschen.',
        )
      }
      await tx`delete from notification where ref_id = ${id}`
      await tx`delete from defect where id = ${id}`
    })
    return reply.status(204).send()
  })

  app.post('/api/v1/defects/:id/status', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    const { status, note } = parse(defectStatusRequest, request.body)
    const defect = await inTenant(services, auth, async (tx) => {
      const current = await lockDefect(tx, auth, id)
      const { defectTwoStep } = await documentSettings(tx)
      const next = defectStep({
        from: current.status,
        to: status,
        twoStep: defectTwoStep,
        canReview: canReview(auth),
      })
      if (!next)
        throw new HttpError(
          403,
          'Erledigt setzen und erneut öffnen kann nur die Projektleitung. Bitte „behoben“ melden.',
        )
      if (note) await tx`update defect set note = ${note} where id = ${id}`
      if (next === current.status) return loadDefect(tx, auth, id)
      await tx`
        update defect set status = ${next},
          fixed_at = case ${next}::text when 'fixed' then now() when 'open' then null else fixed_at end,
          fixed_by = case ${next}::text when 'fixed' then ${auth.userId}::uuid when 'open' then null else fixed_by end,
          done_at = case when ${next}::text = 'done' then now() end,
          done_by = case when ${next}::text = 'done' then ${auth.userId}::uuid end
        where id = ${id}`
      // Earlier hints about this defect are settled with the new status.
      await tx`delete from notification where ref_id = ${id}`
      if (next === 'fixed') {
        await notifyFixed(tx, auth, id, current, note ?? null)
      } else if (next === 'open') {
        // Left the team or merged away while the defect was closed: nobody is responsible any more.
        if (await assigneeProblem(tx, current.projectId, current))
          await tx`update defect set assignee_user_id = null, assignee_contact_id = null where id = ${id}`
        await notifyAssignee(tx, auth, id, note ? `Wieder offen: ${note}` : 'Wieder offen')
      }
      return loadDefect(tx, auth, id)
    })
    return send(reply, defect)
  })

  // Photo straight from the camera (also from the offline outbox, then perhaps after the defect was
  // closed), stored in the Ablage („Fotos“).
  app.post('/api/v1/defects/:id/photos/upload', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    const { filename } = parse(uploadDefectPhotoQuery, request.query)
    const target = await inTenant(services, auth, async (tx) => {
      const { projectId } = await lockDefect(tx, auth, id)
      const [folder] = await tx<{ id: string }[]>`
        select id from project_folder where project_id = ${projectId} and name = 'Fotos' limit 1`
      return { projectId, folderId: folder?.id ?? null }
    })
    await storeUploadedFile(services, auth, request, target.projectId, {
      filename,
      folderId: target.folderId,
      caption: null,
      imageOnly: true,
      onStored: async (tx, fileId) => {
        await lockDefect(tx, auth, id)
        await tx`insert into defect_photo (tenant_id, defect_id, file_id)
                 values (${auth.tenantId}, ${id}, ${fileId})`
        await tx`update defect set updated_at = now() where id = ${id}`
      },
    })
    return send(reply, await inTenant(services, auth, (tx) => loadDefect(tx, auth, id)), 201)
  })

  // Removes the photo from the defect; the file stays in the Ablage.
  app.delete('/api/v1/defects/:id/photos/:fileId', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id, fileId } = parse(photoParam, request.params)
    const defect = await inTenant(services, auth, async (tx) => {
      const { status } = await lockDefect(tx, auth, id)
      if (status === 'done')
        throw new HttpError(409, 'Der Mangel ist erledigt. Zum Ändern bitte zuerst wieder öffnen.')
      const deleted =
        await tx`delete from defect_photo where defect_id = ${id} and file_id = ${fileId}`
      if (!deleted.count) throw notFound('Das Foto')
      await tx`update defect set updated_at = now() where id = ${id}`
      return loadDefect(tx, auth, id)
    })
    return send(reply, defect)
  })

  // Abnahmeprotokoll: its text section „Mängel“ becomes one defect per line, once per report and
  // only when it is signed – before that the text can still change.
  app.post('/api/v1/reports/:id/defects', async (request, reply) => {
    const auth = requirePermission(request, 'report.write')
    const { id } = parse(idParam, request.params)
    const created = await inTenant(services, auth, async (tx) => {
      const [report] = await tx<
        {
          projectId: string
          archived: boolean
          status: string
          data: Record<string, { text?: string; date?: string | null } | undefined>
          sections: ReportSection[]
        }[]
      >`
        select r.project_id as "projectId", p.archived_at is not null as archived, r.status, r.data,
               coalesce(r.template_snapshot, t.sections) as sections
        from report r join report_template t on t.id = r.template_id join project p on p.id = r.project_id
        where r.id = ${id} and ${projectVisibility(tx, auth)}
        for no key update of r`
      if (!report) throw notFound('Der Bericht')
      if (report.archived)
        throw new HttpError(409, 'Das Projekt ist archiviert. Bitte zuerst wiederherstellen.')
      if (report.status !== 'signed')
        throw new HttpError(409, 'Bitte den Bericht zuerst unterschreiben lassen.')
      const [taken] = await tx`select 1 from defect where source_report_id = ${id} limit 1`
      if (taken)
        throw new HttpError(409, 'Die Mängel dieses Berichts stehen schon in der Mängelliste.')
      const lines = defectsFromText(report.data.defects?.text ?? '')
      if (!lines.length) throw new HttpError(409, 'Im Bericht sind keine Mängel eingetragen.')
      const deadline = report.sections.find((s) => s.type === 'deadline')
      const dueOn = deadline ? (report.data[deadline.id]?.date ?? null) : null
      for (const line of lines) {
        await insertDefect(tx, auth, report.projectId, {
          title: line.length > 200 ? `${line.slice(0, 199)}…` : line,
          description: line.length > 200 ? line.slice(0, 5000) : null,
          dueOn,
          sourceReportId: id,
        })
      }
      return { projectId: report.projectId, count: lines.length }
    })
    return reply.status(201).send(created)
  })
}

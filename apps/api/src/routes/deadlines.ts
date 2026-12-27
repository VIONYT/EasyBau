import type { Tx } from '@easybau/db'
import { addDays, defectNumber, formatCents, offerFollowUp } from '@easybau/domain'
import { germanDate } from '@easybau/exports'
import { type DeadlineItem, type DeadlineList, invoiceListQuery } from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import {
  type AuthContext,
  inTenant,
  projectVisibility,
  requirePermission,
  type Services,
} from '../context.js'
import { parse } from '../http.js'
import { builtUponCondition } from './offer-state.js'
import { todayIn } from './receivable-state.js'
import { listInvoices } from './receivables.js'

/**
 * Fristenwächter: one source for the list „Fristen“ and the reminders (`refreshDeadlines`):
 * end of the Gewährleistung, Sicherheitseinbehalt to call in, Freistellungsbescheinigung
 * (§ 48b EStG), offers without an answer and Mängel with a deadline. Archived projects count for
 * Gewährleistung and Einbehalt – they end years after the work.
 */

/** Days before the deadline the reminder starts. */
const LEAD = { warranty: 30, retention: 14, ownExemption: 60, exemption: 30, defect: 1 } as const
/** Unanswered offers leave the list this many days after they were sent. */
const OFFER_DAYS = 90
/** The list looks this far ahead. */
const HORIZON_DAYS = 365

export interface Deadline extends DeadlineItem {
  /** Reminder of this person from this many days before the date; null = only in the list. */
  remind: number | null
}

/** Offers still waiting for the customer (also used by the Übersicht). */
export const openOfferCondition = (tx: Tx) => tx`
  d.type in ('quote', 'cost_estimate', 'change_order') and d.status in ('finalized', 'sent')
  -- With an Auftragsbestätigung or an invoice it is decided, even when its status was not set.
  and not exists (select 1 from document o where o.source_document_id = d.id
                  and o.type = 'order_confirmation' and o.status <> 'cancelled')
  and not ${builtUponCondition(tx)}
  -- Replaced by a finished newer version (P2.12); a forgotten draft does not replace it.
  and not exists (select 1 from document v where v.previous_version_id = d.id and v.status <> 'draft')
  and p.archived_at is null`

const OFFER: Record<string, string> = {
  quote: 'Angebot',
  cost_estimate: 'Kostenvoranschlag',
  change_order: 'Nachtrag',
}

const projectLabel = (p: { number: string | null; name: string }) =>
  [p.number, p.name].filter(Boolean).join(' · ')

async function warranties(tx: Tx, auth: AuthContext, until: string, today: string) {
  const rows = await tx<
    { id: string; number: string | null; name: string; acceptedOn: string; until: string | null }[]
  >`
    select p.id, p.number, p.name, to_char(p.accepted_on, 'YYYY-MM-DD') as "acceptedOn",
           to_char(p.warranty_until, 'YYYY-MM-DD') as until
    from project p left join contact c on c.id = p.customer_id
    where ${projectVisibility(tx, auth)} and c.erased_at is null
      and (p.warranty_until between ${addDays(today, -30)}::date and ${until}::date
           or (p.warranty_until is null and p.accepted_on is not null))
    order by p.warranty_until limit 500`
  return rows.map(
    (p): Deadline => ({
      kind: 'warranty_end',
      id: p.id,
      date: p.until,
      title: p.until
        ? `Gewährleistung endet: ${projectLabel(p)}`
        : `Ende der Gewährleistung fehlt: ${projectLabel(p)}`,
      detail: p.acceptedOn ? `Abnahme am ${germanDate(p.acceptedOn)}` : null,
      amountCents: null,
      route: `/projekte/${p.id}`,
      remind: LEAD.warranty,
    }),
  )
}

/** Amounts come from the invoice list (`receivableState`), never from own SQL. */
async function retentions(tx: Tx, auth: AuthContext, today: string): Promise<Deadline[]> {
  const { items } = await listInvoices(
    tx,
    auth,
    parse(invoiceListQuery, { retention: 'true' }),
    today,
  )
  const invoices = items.filter(
    (i) => i.type === 'invoice' && i.status !== 'cancelled' && i.status !== 'draft',
  )
  const held = new Map<string, number>()
  for (const i of invoices)
    held.set(i.project.id, (held.get(i.project.id) ?? 0) + i.retentionHeldCents)
  const ids = [...held].filter(([, cents]) => cents > 0).map(([id]) => id)
  const projects = ids.length
    ? await tx<{ id: string; number: string | null; name: string; due: string | null }[]>`
        select id, number, name, to_char(retention_due_on, 'YYYY-MM-DD') as due
        from project where id in ${tx(ids)}`
    : []
  return [
    ...projects.map((p): Deadline => {
      const cents = held.get(p.id) as number
      return {
        kind: 'retention_due',
        id: p.id,
        date: p.due,
        title: p.due
          ? `Sicherheitseinbehalt ${formatCents(BigInt(cents))} abrufen: ${projectLabel(p)}`
          : `Fälligkeit des Sicherheitseinbehalts fehlt: ${projectLabel(p)}`,
        detail: null,
        amountCents: cents,
        route: `/projekte/${p.id}`,
        remind: LEAD.retention,
      }
    }),
    // Agreed on the invoice, but not recorded when the customer paid: it would be dunned instead.
    ...invoices
      .filter((i) => !i.retentionHeldCents && i.openCents > 0 && i.status !== 'open')
      .map(
        (i): Deadline => ({
          kind: 'retention_due',
          id: i.id,
          date: null,
          title: `Rechnung ${i.number}: Einbehalt vereinbart, aber nicht als Abzug erfasst`,
          detail: projectLabel(i.project),
          amountCents: null,
          route: `/dokumente/${i.id}`,
          remind: null,
        }),
      ),
  ]
}

async function exemptions(tx: Tx, auth: AuthContext, until: string): Promise<Deadline[]> {
  const own = auth.permissions.has('tenant.manage')
    ? await tx<{ date: string }[]>`
        select to_char(exemption_valid_until, 'YYYY-MM-DD') as date from tenant
        where id = current_tenant_id() and exemption_valid_until <= ${until}::date`
    : []
  const contacts = auth.permissions.has('incoming_invoice.write')
    ? await tx<{ id: string; name: string; date: string }[]>`
        select id, display_name as name, to_char(exemption_valid_until, 'YYYY-MM-DD') as date
        from contact
        where exemption_valid_until <= ${until}::date and archived_at is null and blocked_at is null
          and erased_at is null
        order by exemption_valid_until limit 500`
    : []
  return [
    ...own.map(
      ({ date }): Deadline => ({
        kind: 'exemption_expiring',
        id: auth.tenantId,
        date,
        title: 'Eigene Freistellungsbescheinigung läuft ab',
        detail: 'Beim Finanzamt rechtzeitig eine neue beantragen (§ 48b EStG)',
        amountCents: null,
        route: '/einstellungen',
        remind: LEAD.ownExemption,
      }),
    ),
    ...contacts.map(
      (c): Deadline => ({
        kind: 'exemption_expiring',
        id: c.id,
        date: c.date,
        title: `Freistellungsbescheinigung läuft ab: ${c.name}`,
        detail: 'Ohne gültige Bescheinigung Bauabzugsteuer prüfen (§ 48 EStG)',
        amountCents: null,
        route: `/kontakte/${c.id}`,
        remind: LEAD.exemption,
      }),
    ),
  ]
}

async function offers(tx: Tx, auth: AuthContext, today: string): Promise<Deadline[]> {
  const rows = await tx<
    {
      id: string
      type: string
      number: string | null
      recipient: string | null
      project: { number: string | null; name: string }
      since: string
      sent: boolean
      validUntil: string | null
      own: boolean
    }[]
  >`
    select d.id, d.type, d.number, coalesce(d.recipient_snapshot ->> 'name', c.display_name) as recipient,
           json_build_object('number', p.number, 'name', p.name) as project,
           to_char(coalesce(d.sent_at, d.finalized_at) at time zone 'Europe/Berlin', 'YYYY-MM-DD') as since,
           d.sent_at is not null as sent, to_char(d.valid_until, 'YYYY-MM-DD') as "validUntil",
           (d.created_by = ${auth.userId} or exists (
              select 1 from project_member m where m.project_id = p.id and m.user_id = ${auth.userId})) as own
    from document d join project p on p.id = d.project_id left join contact c on c.id = d.contact_id
    where ${openOfferCondition(tx)} and ${projectVisibility(tx, auth)}
      and coalesce(d.sent_at, d.finalized_at) >= ${addDays(today, -OFFER_DAYS)}::date
      -- A closed project needs no Angebot any more; a Nachtrag may still have to be agreed and paid.
      and (d.type = 'change_order' or not exists (
             select 1 from project_status s where s.id = p.status_id and s.is_closed))
    order by coalesce(d.sent_at, d.finalized_at) desc limit 500`
  return rows.map((d) => ({
    kind: 'offer_followup',
    id: d.id,
    date: offerFollowUp({ sentOn: d.since, validUntil: d.validUntil }),
    title: `${OFFER[d.type]} ${d.number} nachfassen${d.recipient ? `: ${d.recipient}` : ''}`,
    detail: [
      d.sent
        ? `versendet am ${germanDate(d.since)}`
        : `fertig seit ${germanDate(d.since)}, nicht als versendet markiert`,
      d.validUntil ? `gültig bis ${germanDate(d.validUntil)}` : null,
      projectLabel(d.project),
    ]
      .filter(Boolean)
      .join(' · '),
    amountCents: null,
    route: `/dokumente/${d.id}`,
    // Reminders only for who wrote the offer or works on the project.
    remind: d.own ? 0 : null,
  }))
}

async function defects(tx: Tx, auth: AuthContext, until: string): Promise<Deadline[]> {
  const rows = await tx<
    {
      id: string
      number: number
      title: string
      date: string
      assignee: string | null
      project: { number: string | null; name: string }
    }[]
  >`
    select d.id, d.number, d.title, to_char(d.due_on, 'YYYY-MM-DD') as date,
           coalesce(u.display_name, c.display_name) as assignee,
           json_build_object('number', p.number, 'name', p.name) as project
    from defect d join project p on p.id = d.project_id
    left join app_user u on u.id = d.assignee_user_id left join contact c on c.id = d.assignee_contact_id
    where d.status <> 'done' and d.due_on <= ${until}::date and p.archived_at is null
      and ${projectVisibility(tx, auth)}
    order by d.due_on, d.number limit 500`
  return rows.map((d) => ({
    kind: 'defect_due',
    id: d.id,
    date: d.date,
    title: `${defectNumber(d.number)} ${d.title}`,
    detail: [d.assignee, projectLabel(d.project)].filter(Boolean).join(' · '),
    amountCents: null,
    route: `/maengel/${d.id}`,
    // Reminded per project and day instead (many Mängel share one deadline), see `defectReminders`.
    remind: null,
  }))
}

/**
 * Mängel this person has to fix, or recorded and gave to nobody of the team: one reminder per
 * project and deadline, not one per defect (an Abnahme can leave dozens with the same date). When
 * that person can no longer see the project (left the team or the company), the Projektleitung is
 * reminded instead.
 */
export async function defectReminders(tx: Tx, auth: AuthContext): Promise<Deadline[]> {
  const rows = await tx<
    {
      ref: string
      projectId: string
      project: { number: string | null; name: string }
      date: string
      n: number
    }[]
  >`
    select md5(d.project_id::text || d.due_on)::uuid as ref, d.project_id as "projectId",
           json_build_object('number', p.number, 'name', p.name) as project,
           to_char(d.due_on, 'YYYY-MM-DD') as date, count(*)::int as n
    from defect d join project p on p.id = d.project_id
    where d.status = 'open' and d.due_on is not null and p.archived_at is null
      and (coalesce(d.assignee_user_id, d.created_by) = ${auth.userId}
           or (${auth.permissions.has('project.write')} and not exists (
                 select 1 from membership m join role r on r.id = m.role_id
                 where m.user_id = coalesce(d.assignee_user_id, d.created_by)
                   and ('project.read_all' = any(r.permissions) or exists (
                          select 1 from project_member pm
                          where pm.project_id = d.project_id and pm.user_id = m.user_id)))))
      and ${projectVisibility(tx, auth)}
    group by d.project_id, d.due_on, p.number, p.name`
  return rows.map((r) => ({
    kind: 'defect_due',
    id: r.ref,
    date: r.date,
    title: r.n === 1 ? '1 Mangel ist zu beheben' : `${r.n} Mängel sind zu beheben`,
    detail: projectLabel(r.project),
    amountCents: null,
    route: `/projekte/${r.projectId}/maengel`,
    remind: LEAD.defect,
  }))
}

/** Everything the person may see, by date; entries without a date (something is missing) last. */
export async function loadDeadlines(tx: Tx, auth: AuthContext, today: string): Promise<Deadline[]> {
  const may = (permission: string) => auth.permissions.has(permission)
  const until = addDays(today, HORIZON_DAYS)
  const items = [
    ...(may('project.write') ? await warranties(tx, auth, until, today) : []),
    ...(may('document.read') && may('payment.write') ? await retentions(tx, auth, today) : []),
    ...(await exemptions(tx, auth, until)),
    ...(may('document.read') ? await offers(tx, auth, today) : []),
    ...(await defects(tx, auth, until)),
  ]
  return items
    .filter((i) => !i.date || i.date <= until)
    .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))
}

export function registerDeadlineRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/deadlines', async (request): Promise<DeadlineList> => {
    const auth = requirePermission(request)
    const today = todayIn(services.now())
    const items = await inTenant(services, auth, (tx) => loadDeadlines(tx, auth, today))
    return { today, items: items.map(({ remind: _, ...item }) => item) }
  })
}

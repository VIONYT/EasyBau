import type { Tx } from '@easybau/db'
import { dayworkDeadline, formatCents } from '@easybau/domain'
import { germanDate } from '@easybau/exports'
import { invoiceListQuery, type NotificationKind, type NotificationList } from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type AuthContext, inTenant, requirePermission, type Services } from '../context.js'
import { notFound, parse } from '../http.js'
import { hitRateLimit } from '../security/sessions.js'
import { holidayDates } from './document-settings.js'
import { todayIn } from './receivable-state.js'
import { listInvoices } from './receivables.js'

/**
 * Benachrichtigungen (P2.8): per person, written in the same transaction as the event
 * (Bericht unterschrieben, Nachtrag entschieden). „Rechnung überfällig“ (for people with the
 * right to dun, from the invoice list / `receivableState`) and „Regiebericht vorlegen“ are created
 * when the person opens the list – at most once an hour per person and day, not on every poll
 * (the app asks every 5 minutes).
 */

/** The invoice list is evaluated for overdue invoices at most this often per person. */
const OVERDUE_REFRESH_SECONDS = 3600

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const ISO = (tx: Tx, column: string) =>
  tx.unsafe(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`)

export interface NewNotification {
  kind: NotificationKind
  refId: string
  title: string
  body?: string | null
  route: string
}

/** Inserts one notification per person; repeated events for the same object are ignored. */
export async function notify(
  tx: Tx,
  tenantId: string,
  userIds: readonly string[],
  n: NewNotification,
): Promise<void> {
  const users = [...new Set(userIds)]
  if (!users.length) return
  await tx`
    insert into notification (tenant_id, user_id, kind, ref_id, title, body, route)
    select ${tenantId}, u, ${n.kind}, ${n.refId}, ${n.title}, ${n.body ?? null}, ${n.route}
    from unnest(${users}::uuid[]) as u
    on conflict (tenant_id, user_id, kind, ref_id) do nothing`
}

/** Members of a project except the person who caused the event. */
export async function projectMembersExcept(
  tx: Tx,
  projectId: string,
  userId: string,
): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    select user_id as id from project_member where project_id = ${projectId} and user_id <> ${userId}`
  return rows.map((r) => r.id)
}

/** Overdue invoices (status overdue) become a notification for people who may dun. */
async function refreshOverdue(tx: Tx, auth: AuthContext, today: string): Promise<void> {
  if (!auth.permissions.has('dunning.write') || !auth.permissions.has('document.read')) return
  const { items } = await listInvoices(
    tx,
    auth,
    parse(invoiceListQuery, { status: 'overdue' }),
    today,
  )
  for (const invoice of items.filter((i) => i.type === 'invoice')) {
    await notify(tx, auth.tenantId, [auth.userId], {
      kind: 'invoice_overdue',
      refId: invoice.id,
      title: `Rechnung ${invoice.number} ist überfällig`,
      body: [
        invoice.recipient,
        `offen ${formatCents(BigInt(invoice.openCents))}`,
        invoice.dueDate ? `fällig seit ${germanDate(invoice.dueDate)}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      route: `/dokumente/${invoice.id}`,
    })
  }
}

/**
 * Stundenlohnzettel not yet handed to the client whose deadline (VOB/B § 15 Abs. 3) ends today or
 * tomorrow, or passed at most a week ago – for project members and the author. Older ones are left
 * to the report list, so turning this on does not flood anyone.
 */
async function refreshDayworkDeadlines(tx: Tx, auth: AuthContext, today: string): Promise<void> {
  const rows = await tx<{ id: string; reportDate: string; performedOn: string }[]>`
    select r.id, to_char(r.report_date, 'YYYY-MM-DD') as "reportDate",
           to_char(coalesce(r.service_to, r.report_date), 'YYYY-MM-DD') as "performedOn"
    from report r join report_template t on t.id = r.template_id
    where t.key = 'daywork_report' and r.status <> 'signed' and r.submitted_on is null
      and coalesce(r.service_to, r.report_date) >= ${today}::date - 21
      and (r.created_by = ${auth.userId} or exists (
        select 1 from project_member m where m.project_id = r.project_id and m.user_id = ${auth.userId}))`
  if (!rows.length) return
  const year = Number(today.slice(0, 4))
  const holidays = await holidayDates(tx, [year - 1, year, year + 1])
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  for (const row of rows) {
    const { submitBy } = dayworkDeadline({
      performedOn: row.performedOn,
      submittedOn: null,
      returned: false,
      today,
      holidays,
    })
    if (!submitBy || submitBy < from || submitBy > until) continue
    await notify(tx, auth.tenantId, [auth.userId], {
      kind: 'daywork_deadline',
      refId: row.id,
      title: `Regiebericht vom ${germanDate(row.reportDate)} dem Auftraggeber vorlegen`,
      body: `${submitBy < today ? 'Frist abgelaufen am' : 'Frist bis'} ${germanDate(submitBy)} (VOB/B § 15 Abs. 3)`,
      route: `/berichte/${row.id}`,
    })
  }
}

async function list(tx: Tx, auth: AuthContext): Promise<NotificationList> {
  const items = await tx<NotificationList['items']>`
    select id, kind, title, body, route, ${ISO(tx, 'created_at')} as "createdAt", read_at is not null as read
    from notification where user_id = ${auth.userId}
    order by created_at desc, id desc limit 50`
  const [count] = await tx<{ n: number }[]>`
    select count(*)::int as n from notification where user_id = ${auth.userId} and read_at is null`
  return { unreadCount: count?.n ?? 0, items }
}

export function registerNotificationRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/notifications', async (request): Promise<NotificationList> => {
    const auth = requirePermission(request)
    const today = todayIn(services.now())
    // A new key every day, so an invoice that became overdue overnight shows up in the morning.
    const due = await hitRateLimit(
      services.sql,
      `overdue:${auth.tenantId}:${auth.userId}:${today}`,
      1,
      OVERDUE_REFRESH_SECONDS,
    )
    return inTenant(services, auth, async (tx) => {
      if (due.allowed) {
        await refreshOverdue(tx, auth, today)
        await refreshDayworkDeadlines(tx, auth, today)
      }
      return list(tx, auth)
    })
  })

  app.post('/api/v1/notifications/:id/read', async (request): Promise<NotificationList> => {
    const auth = requirePermission(request)
    const { id } = parse(idParam, request.params)
    return inTenant(services, auth, async (tx) => {
      const updated = await tx`
        update notification set read_at = coalesce(read_at, now())
        where id = ${id} and user_id = ${auth.userId}`
      if (!updated.count) throw notFound('Die Benachrichtigung')
      return list(tx, auth)
    })
  })

  app.post('/api/v1/notifications/read-all', async (request): Promise<NotificationList> => {
    const auth = requirePermission(request)
    return inTenant(services, auth, async (tx) => {
      await tx`update notification set read_at = now() where user_id = ${auth.userId} and read_at is null`
      return list(tx, auth)
    })
  })
}

import { isPushEndpoint } from '@easybau/config'
import type { Tx } from '@easybau/db'
import { dayworkDeadline, formatCents, remindOfDeadline } from '@easybau/domain'
import { germanDate } from '@easybau/exports'
import {
  invoiceListQuery,
  type NotificationKind,
  type NotificationList,
  type NotificationSettings,
  notificationSettingsRequest,
  pushSubscriptionRequest,
  pushUnsubscribeQuery,
} from '@easybau/schemas'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  requirePermission,
  type Services,
  servicesOf,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { hitRateLimit, loadTenantContext } from '../security/sessions.js'
import { type Deadline, defectReminders, loadDeadlines } from './deadlines.js'
import { holidayDates } from './document-settings.js'
import { queueEmail } from './email.js'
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

/**
 * Inserts one notification per person; repeated events for the same object are ignored. People who
 * chose this kind by e-mail (and only with SMTP) also get it in the outbox, in the same transaction.
 */
export async function notify(
  tx: Tx,
  tenantId: string,
  userIds: readonly string[],
  input: NewNotification,
): Promise<void> {
  const users = [...new Set(userIds)]
  if (!users.length) return
  // Titles carry outside text (supplier names): one line, within the column limits, so a long or
  // multi-line name never breaks the e-mail subject or the action that triggered it.
  const clip = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max - 1)}…` : text
  const n = {
    ...input,
    title: clip(input.title.replace(/[\r\n\t]+/g, ' ').trim(), 300),
    body: input.body == null ? input.body : clip(input.body, 1000),
  }
  const inserted = await tx<{ userId: string }[]>`
    insert into notification (tenant_id, user_id, kind, ref_id, title, body, route)
    select ${tenantId}, u, ${n.kind}, ${n.refId}, ${n.title}, ${n.body ?? null}, ${n.route}
    from unnest(${users}::uuid[]) as u
    on conflict (tenant_id, user_id, kind, ref_id) do nothing
    returning user_id as "userId"`
  // Only people on the daily summary wait for e-mail; for everyone else this one is handled.
  if (inserted.length)
    await tx`
      update notification n set digest_at = now()
      from membership m
      where m.user_id = n.user_id and not m.notify_digest and n.kind = ${n.kind} and n.ref_id = ${n.refId}
        and n.user_id = any(${inserted.map((i) => i.userId)}::uuid[]) and n.digest_at is null`
  const config = servicesOf(tx)?.config
  if (!inserted.length || !config?.SMTP_ENABLED) return
  const recipients = await tx<{ email: string }[]>`
    select u.email from membership m join app_user u on u.id = m.user_id
    where m.user_id = any(${inserted.map((i) => i.userId)}::uuid[]) and u.is_active
      and ${n.kind} = any(m.notify_email) and not m.notify_digest
      and (m.valid_until is null or m.valid_until >= current_date)`
  const link = config.PUBLIC_URL ? `${config.PUBLIC_URL.replace(/\/$/, '')}${n.route}` : null
  for (const { email } of recipients) {
    await queueEmail(
      tx,
      { tenantId, userId: null },
      {
        kind: 'notification',
        to: email,
        subject: `${config.APP_NAME}: ${n.title}`,
        text: [
          n.title,
          n.body,
          link ? `Öffnen: ${link}` : null,
          `Diese E-Mail erhalten Sie, weil Sie diese Benachrichtigung in ${config.APP_NAME} unter „Benachrichtigungen › Per E-Mail“ eingeschaltet haben.`,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    )
  }
}

/** Members of a project except the person who caused the event (null: a customer, online). */
export async function projectMembersExcept(
  tx: Tx,
  projectId: string,
  userId: string | null,
): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    select user_id as id from project_member where project_id = ${projectId} and user_id is distinct from ${userId}::uuid`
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

/**
 * Fristen in Berichten (Antwortfrist einer Bedenkenanzeige, Mängelbeseitigung im Abnahmeprotokoll,
 * jede Frist-Abschnitt einer Vorlage): due today or tomorrow, or passed at most a week ago – for the
 * author and project members, once per report (the earliest such deadline).
 */
async function refreshReportDeadlines(tx: Tx, auth: AuthContext, today: string): Promise<void> {
  const rows = await tx<{ id: string; template: string; label: string | null; date: string }[]>`
    select distinct on (r.id) r.id, t.name as template, s ->> 'label' as label,
           r.data -> (s ->> 'id') ->> 'date' as date
    from report r
    join report_template t on t.id = r.template_id
    cross join lateral jsonb_array_elements(coalesce(r.template_snapshot, t.sections)) s
    where s ->> 'type' = 'deadline'
      and (r.data -> (s ->> 'id') ->> 'date') between to_char(${today}::date - 7, 'YYYY-MM-DD')
                                                  and to_char(${today}::date + 1, 'YYYY-MM-DD')
      -- Taken over into the Mängelliste: its defects remind of their own deadline.
      and not exists (select 1 from defect f where f.source_report_id = r.id)
      and (r.created_by = ${auth.userId} or exists (
        select 1 from project_member m where m.project_id = r.project_id and m.user_id = ${auth.userId}))
    order by r.id, date`
  for (const row of rows) {
    await notify(tx, auth.tenantId, [auth.userId], {
      kind: 'report_deadline',
      refId: row.id,
      title: `${row.label ?? 'Frist'}: ${row.template}`,
      body: `${row.date < today ? 'Frist abgelaufen am' : 'Frist bis'} ${germanDate(row.date)}`,
      route: `/berichte/${row.id}`,
    })
  }
}

const DEADLINE_WORD: Record<Deadline['kind'], string> = {
  warranty_end: 'Ende am',
  retention_due: 'Fällig am',
  exemption_expiring: 'Gültig bis',
  offer_followup: 'Nachfassen ab',
  defect_due: 'Frist bis',
}

/** Fristenwächter: what is due soon (or passed within a week), from the same source as the list. */
async function refreshDeadlines(tx: Tx, auth: AuthContext, today: string): Promise<void> {
  const deadlines = [
    ...(await loadDeadlines(tx, auth, today)),
    ...(await defectReminders(tx, auth)),
  ]
  for (const d of deadlines) {
    if (!d.date || d.remind === null || !remindOfDeadline(d.date, today, d.remind)) continue
    const body = [`${DEADLINE_WORD[d.kind]} ${germanDate(d.date)}`, d.detail]
      .filter(Boolean)
      .join(' · ')
    // The date was changed since the last reminder: remind again.
    await tx`delete from notification where user_id = ${auth.userId} and kind = ${d.kind}
             and ref_id = ${d.id} and split_part(body, ' · ', 1) <> split_part(${body}, ' · ', 1)`
    await notify(tx, auth.tenantId, [auth.userId], {
      kind: d.kind,
      refId: d.id,
      title: d.title,
      body,
      route: d.route,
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

async function settings(
  services: Services,
  tx: Tx,
  auth: AuthContext,
): Promise<NotificationSettings> {
  const [row] = await tx<
    { kinds: NotificationKind[]; digest: boolean; push: NotificationKind[] }[]
  >`
    select notify_email as kinds, notify_digest as digest, notify_push as push
    from membership where user_id = ${auth.userId}`
  return {
    emailAvailable: services.config.SMTP_ENABLED,
    email: row?.kinds ?? [],
    digest: row?.digest ?? false,
    pushKey: services.config.PUSH_PUBLIC_KEY ?? null,
    push: row?.push ?? [],
  }
}

/** Morning run after this hour (Europe/Berlin), once a day. */
const REMINDER_HOUR = 6

/**
 * Erinnerungen ohne geöffnete App: once a day (after 06:00) the same refresh as opening the list
 * runs for every active member, so overdue invoices and deadlines notify (and e-mail) without the
 * app. Then people who chose „einmal täglich“ get one e-mail with their new notifications.
 * Runs in the API process (like the mailbox), one instance at a time. Returns the people visited.
 */
export async function runDailyReminders(
  services: Services,
  logger?: Pick<FastifyBaseLogger, 'warn'>,
): Promise<number> {
  const now = services.now()
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(now),
  )
  if (hour < REMINDER_HOUR) return 0
  const today = todayIn(now)
  const reserved = await services.sql.reserve()
  try {
    const [lock] = await reserved<
      { ok: boolean }[]
    >`select pg_try_advisory_lock(hashtext('easybau.reminders')) as ok`
    if (!lock?.ok) return 0
    try {
      const due = await hitRateLimit(services.sql, `reminders:${today}`, 1, 2 * 86_400)
      if (!due.allowed) return 0
      const members = await reserved<{ tenantId: string; userId: string }[]>`
        select tenant_id as "tenantId", user_id as "userId" from reminder_members()`
      for (const m of members) {
        try {
          await remindMember(services, m.tenantId, m.userId, today)
        } catch (err) {
          // One broken membership must not stop the others; the next day retries.
          logger?.warn({ err, tenantId: m.tenantId }, 'daily reminder failed')
        }
      }
      return members.length
    } finally {
      await reserved`select pg_advisory_unlock(hashtext('easybau.reminders'))`
    }
  } finally {
    reserved.release()
  }
}

async function remindMember(services: Services, tenantId: string, userId: string, today: string) {
  const context = await loadTenantContext(services.sql, userId, tenantId)
  if (!context) return
  const auth: AuthContext = {
    ...context,
    sessionId: '',
    userId,
    email: '',
    displayName: '',
    totpEnabled: false,
    webauthnCount: 0,
    permissions: new Set(context.permissions),
  }
  await inTenant(services, auth, async (tx) => {
    await refreshOverdue(tx, auth, today)
    await refreshDayworkDeadlines(tx, auth, today)
    await refreshReportDeadlines(tx, auth, today)
    await refreshDeadlines(tx, auth, today)
    if (services.config.SMTP_ENABLED) await sendDigest(services, tx, tenantId, userId)
  })
}

/** Sammel-E-Mail: the chosen kinds not yet mailed, from the last 7 days, in one e-mail. */
async function sendDigest(services: Services, tx: Tx, tenantId: string, userId: string) {
  const [member] = await tx<{ email: string }[]>`
    select u.email from membership m join app_user u on u.id = m.user_id
    where m.user_id = ${userId} and m.notify_digest and u.is_active`
  if (!member) return
  const rows = await tx<{ id: string; title: string; body: string | null; route: string }[]>`
    update notification n set digest_at = now()
    from membership m
    where m.user_id = n.user_id and n.user_id = ${userId} and n.digest_at is null
      and n.kind = any(m.notify_email) and n.created_at > now() - interval '7 days'
    returning n.id, n.title, n.body, n.route`
  if (!rows.length) return
  const { config } = services
  const base = config.PUBLIC_URL?.replace(/\/$/, '')
  await queueEmail(
    tx,
    { tenantId, userId: null },
    {
      kind: 'notification',
      to: member.email,
      subject: `${config.APP_NAME}: ${rows.length === 1 ? '1 neue Benachrichtigung' : `${rows.length} neue Benachrichtigungen`}`,
      text: [
        ...rows.map((r) =>
          [`• ${r.title}`, r.body ? `  ${r.body}` : null, base ? `  ${base}${r.route}` : null]
            .filter(Boolean)
            .join('\n'),
        ),
        `Diese E-Mail erhalten Sie einmal täglich, weil Sie in ${config.APP_NAME} unter „Benachrichtigungen › Per E-Mail“ die tägliche Zusammenfassung gewählt haben.`,
      ].join('\n\n'),
    },
  )
}

export function registerNotificationRoutes(
  app: FastifyInstance,
  services: Services,
  options: { remind?: boolean } = {},
) {
  if (options.remind) {
    let timer: NodeJS.Timeout | undefined
    let running = false
    const tick = async () => {
      if (running) return
      running = true
      try {
        await runDailyReminders(services, app.log)
      } catch (err) {
        app.log.error({ err }, 'daily reminders failed')
      } finally {
        running = false
      }
    }
    app.addHook('onReady', async () => {
      timer = setInterval(tick, 15 * 60_000)
      void tick()
    })
    app.addHook('onClose', async () => {
      if (timer) clearInterval(timer)
    })
  }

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
        await refreshReportDeadlines(tx, auth, today)
        await refreshDeadlines(tx, auth, today)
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

  app.get('/api/v1/notifications/settings', async (request): Promise<NotificationSettings> => {
    const auth = requirePermission(request)
    return inTenant(services, auth, (tx) => settings(services, tx, auth))
  })

  app.put('/api/v1/notifications/settings', async (request): Promise<NotificationSettings> => {
    const auth = requirePermission(request)
    const input = parse(notificationSettingsRequest, request.body)
    return inTenant(services, auth, async (tx) => {
      await tx`
        update membership set notify_email = ${[...new Set(input.email)]}::text[],
                              notify_digest = coalesce(${input.digest ?? null}::boolean, notify_digest),
                              notify_push = coalesce(${input.push ? [...new Set(input.push)] : null}::text[], notify_push)
        where user_id = ${auth.userId}`
      return settings(services, tx, auth)
    })
  })

  // Push auf diesem Gerät: the browser's subscription, one row per device (re-subscribing replaces it).
  app.post('/api/v1/push/subscriptions', async (request, reply) => {
    const auth = requirePermission(request)
    if (!services.config.PUSH_PUBLIC_KEY)
      throw new HttpError(409, 'Push ist auf diesem Server nicht eingeschaltet.')
    const input = parse(pushSubscriptionRequest, request.body)
    if (!isPushEndpoint(input.endpoint))
      throw new HttpError(400, 'Unbekannter Push-Dienst.', { endpoint: 'Unbekannter Push-Dienst.' })
    await inTenant(
      services,
      auth,
      (tx) => tx`
      insert into push_subscription (tenant_id, user_id, session_id, endpoint, p256dh, auth)
      values (${auth.tenantId}, ${auth.userId}, ${auth.sessionId}, ${input.endpoint}, ${input.keys.p256dh}, ${input.keys.auth})
      on conflict (tenant_id, endpoint) do update
        set user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh,
            auth = excluded.auth`,
    )
    return reply.status(204).send()
  })

  // Logout or „ausschalten“: only the person's own device subscription.
  app.delete('/api/v1/push/subscriptions', async (request, reply) => {
    const auth = requirePermission(request)
    const { endpoint } = parse(pushUnsubscribeQuery, request.query)
    await inTenant(
      services,
      auth,
      (tx) => tx`
      delete from push_subscription where endpoint = ${endpoint} and user_id = ${auth.userId}`,
    )
    return reply.status(204).send()
  })

  app.post('/api/v1/notifications/read-all', async (request): Promise<NotificationList> => {
    const auth = requirePermission(request)
    return inTenant(services, auth, async (tx) => {
      await tx`update notification set read_at = now() where user_id = ${auth.userId} and read_at is null`
      return list(tx, auth)
    })
  })
}

import type {
  AdminPasswordReset,
  EmailSettings,
  InvitationSummary,
  InviteResponse,
  MemberSummary,
  RoleSummary,
  WageGroup,
} from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useCallback, useEffect, useId, useState } from 'react'
import { type ApiError, api, downloadFile } from '../api'
import { formatDateTime } from '../format'
import { Field, FormError, optional, useForm, value } from '../forms'
import { t, tf } from '../i18n'

/** Default end of a Prüfer access: 30 days from today. */
const inDays = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(d)
}

/** Benutzerverwaltung: members, roles, invitations (permission users.manage). */
export function Users() {
  const [roles, setRoles] = useState<RoleSummary[]>([])
  const [wageGroups, setWageGroups] = useState<WageGroup[]>([])
  const [members, setMembers] = useState<MemberSummary[] | null>(null)
  const [invitations, setInvitations] = useState<InvitationSummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [emailQueued, setEmailQueued] = useState(false)
  const [emailEnabled, setEmailEnabled] = useState(false)
  const [inviteRole, setInviteRole] = useState('team_member')
  const [reset, setReset] = useState<(AdminPasswordReset & { name: string }) | null>(null)
  useEffect(() => {
    // Lohngruppe of a person: rates the labor costs of their times (Nachkalkulation).
    api<WageGroup[]>('GET', '/api/v1/settings/wage-groups')
      .then((groups) => setWageGroups(groups.filter((g) => g.isActive)))
      .catch(() => setWageGroups([]))
  }, [])
  useEffect(() => {
    api<EmailSettings>('GET', '/api/v1/settings/email')
      .then((s) => setEmailEnabled(s.enabled))
      .catch(() => setEmailEnabled(false))
  }, [])

  const reload = useCallback(() => {
    Promise.all([
      api<RoleSummary[]>('GET', '/api/v1/roles'),
      api<MemberSummary[]>('GET', '/api/v1/users'),
      api<InvitationSummary[]>('GET', '/api/v1/invitations'),
    ])
      .then(([r, m, i]) => {
        setRoles(r)
        setMembers(m)
        setInvitations(i)
      })
      .catch((err: Error) => setError(err.message))
  }, [])
  useEffect(reload, [reload])

  const wageSelect = (m: MemberSummary) =>
    wageGroups.length ? (
      <select
        className="select"
        aria-label={tf('users.wageGroupOf', { name: m.displayName })}
        value={m.wageGroupId ?? ''}
        onChange={(e) =>
          act(() =>
            api('PATCH', `/api/v1/users/${m.userId}`, { wageGroupId: e.target.value || null }),
          )
        }
      >
        <option value="">{t('users.noWageGroup')}</option>
        {wageGroups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
    ) : null

  const act = async (action: () => Promise<unknown>, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return
    setError(null)
    try {
      await action()
      reload()
    } catch (err) {
      setError((err as ApiError).message)
    }
  }

  const invite = useForm(
    (data) =>
      api<InviteResponse>('POST', '/api/v1/invitations', {
        email: value(data, 'email'),
        displayName: optional(data, 'displayName'),
        roleKey: value(data, 'roleKey'),
        accessUntil: optional(data, 'accessUntil'),
        sendEmail: data.get('sendEmail') === 'on',
      }),
    (result) => {
      setLink(result.acceptUrl)
      setEmailQueued(result.emailQueued)
      reload()
    },
  )

  return (
    <section aria-labelledby="users-title">
      <h1 id="users-title">{t('users.title')}</h1>
      <FormError>{error}</FormError>
      {reset ? (
        <div className="panel">
          <h2>{tf('users.resetLinkFor', { name: reset.name })}</h2>
          {reset.emailQueued ? <p role="status">{t('users.resetEmailQueued')}</p> : null}
          <InviteLink
            link={reset.resetUrl}
            intro={tf('users.resetLinkIntro', { until: formatDateTime(reset.expiresAt) })}
          />
          <Button type="button" variant="ghost" width="natural" onClick={() => setReset(null)}>
            {t('contacts.close')}
          </Button>
        </div>
      ) : null}
      {!members ? <p className="muted">{t('common.loading')}</p> : null}
      {members ? (
        <ul className="list">
          {members.map((m) => (
            <li key={m.userId} className="list-row">
              <span>
                <strong>
                  {m.displayName}
                  {m.isSelf ? ` (${t('users.you')})` : ''}
                </strong>
                <br />
                <span className="muted">
                  {m.email} · {m.totpEnabled || m.webauthnCount ? t('users.mfa') : t('users.noMfa')}
                </span>
                {m.validUntil ? (
                  <>
                    <br />
                    <span className={m.expired ? 'warning-text' : 'muted'}>
                      {tf(m.expired ? 'users.accessEnded' : 'users.accessLine', {
                        date: formatDateTime(m.validUntil, 'date'),
                      })}
                    </span>
                  </>
                ) : null}
              </span>
              {m.isSelf ? (
                <span className="actions">
                  <span className="muted">{m.role.name}</span>
                  {wageSelect(m)}
                </span>
              ) : (
                <span className="actions">
                  {wageSelect(m)}
                  <RoleSelect
                    roles={roles}
                    label={tf('users.roleOf', { name: m.displayName })}
                    value={m.role.key}
                    onChange={(roleKey) =>
                      act(() =>
                        api('PATCH', `/api/v1/users/${m.userId}`, {
                          roleKey,
                          // A Prüfer always gets an end date (30 days, changeable below).
                          ...(roleKey === 'auditor' && !m.validUntil
                            ? { validUntil: inDays(30) }
                            : {}),
                        }),
                      )
                    }
                  />
                  {m.validUntil || m.role.key === 'auditor' ? (
                    <input
                      type="date"
                      aria-label={`${t('users.accessUntil')} ${m.displayName}`}
                      defaultValue={m.validUntil ?? ''}
                      onBlur={(e) => {
                        const next = e.target.value || null
                        if (next !== m.validUntil) {
                          void act(() =>
                            api('PATCH', `/api/v1/users/${m.userId}`, { validUntil: next }),
                          )
                        }
                      }}
                    />
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    width="natural"
                    onClick={() =>
                      act(async () => {
                        const sendEmail = emailEnabled && window.confirm(t('users.resetSendEmail'))
                        const result = await api<AdminPasswordReset>(
                          'POST',
                          `/api/v1/users/${m.userId}/password-reset`,
                          { sendEmail },
                        )
                        setReset({ ...result, name: m.displayName })
                      })
                    }
                  >
                    {t('users.resetPassword')}
                  </Button>
                  {m.totpEnabled || m.webauthnCount || m.oidcLinked ? (
                    <Button
                      type="button"
                      variant="ghost"
                      width="natural"
                      onClick={() =>
                        act(
                          () => api('POST', `/api/v1/users/${m.userId}/reset-mfa`),
                          t('users.resetMfaConfirm'),
                        )
                      }
                    >
                      {t('users.resetMfa')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    width="natural"
                    onClick={() =>
                      act(() => downloadFile(`/api/v1/users/${m.userId}/privacy-report`))
                    }
                  >
                    {t('users.privacyReport')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    width="natural"
                    danger
                    onClick={() =>
                      act(
                        () => api('DELETE', `/api/v1/users/${m.userId}`),
                        t('users.removeConfirm'),
                      )
                    }
                  >
                    {t('users.remove')}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="panel">
        <h2>{t('users.invite')}</h2>
        <form className="stack" onSubmit={invite.onSubmit} noValidate>
          <FormError>{invite.error}</FormError>
          <Field
            label={t('auth.email')}
            name="email"
            type="email"
            required
            error={invite.fieldErrors.email}
          />
          <Field
            label={t('users.inviteName')}
            name="displayName"
            error={invite.fieldErrors.displayName}
          />
          <RoleField
            roles={roles}
            value={inviteRole}
            onChange={setInviteRole}
            error={invite.fieldErrors.roleKey}
          />
          {inviteRole === 'auditor' ? (
            <Field
              label={t('users.accessUntil')}
              name="accessUntil"
              type="date"
              required
              defaultValue={inDays(30)}
              hint={t('users.accessUntilHint')}
              error={invite.fieldErrors.accessUntil}
            />
          ) : null}
          {emailEnabled ? (
            <label className="check">
              <input type="checkbox" name="sendEmail" defaultChecked />
              {t('users.sendEmail')}
            </label>
          ) : null}
          <Button type="submit" variant="primary" width="natural" disabled={invite.busy}>
            {t('users.inviteSend')}
          </Button>
        </form>
        {link ? <InviteLink link={link} /> : null}
        {link && emailQueued ? (
          <p className="success" role="status">
            {t('users.emailSent')}
          </p>
        ) : null}
      </div>

      {invitations.length ? (
        <div className="panel">
          <h2>{t('users.openInvitations')}</h2>
          <ul className="list">
            {invitations.map((i) => (
              <li key={i.id} className="list-row">
                <span>
                  <strong>{i.email}</strong>
                  <br />
                  <span className="muted">
                    {i.role.name} · {t('users.validUntil')} {formatDateTime(i.expiresAt, 'date')}
                    {i.accessUntil
                      ? ` · ${tf('users.accessLine', { date: formatDateTime(i.accessUntil, 'date') })}`
                      : ''}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  width="natural"
                  onClick={() => act(() => api('DELETE', `/api/v1/invitations/${i.id}`))}
                >
                  {t('users.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

function RoleSelect({
  roles,
  label,
  value,
  onChange,
}: {
  roles: RoleSummary[]
  label: string
  value: string
  onChange: (key: string) => void
}) {
  return (
    <select
      className="select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {roles.map((r) => (
        <option key={r.key} value={r.key}>
          {r.name}
        </option>
      ))}
    </select>
  )
}

function RoleField({
  roles,
  value,
  onChange,
  error,
}: {
  roles: RoleSummary[]
  value: string
  onChange: (key: string) => void
  error?: string | undefined
}) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{t('users.role')}</label>
      <select
        id={id}
        name="roleKey"
        className="select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {roles.map((r) => (
          <option key={r.key} value={r.key}>
            {r.name}
          </option>
        ))}
      </select>
      {error ? <p className="field-error">{error}</p> : null}
    </div>
  )
}

function InviteLink({ link, intro }: { link: string; intro?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="stack" role="status">
      <p>{intro ?? t('users.inviteLink')}</p>
      <code className="secret">{link}</code>
      <Button
        type="button"
        variant="ghost"
        width="natural"
        onClick={async () => {
          await navigator.clipboard.writeText(link).catch(() => undefined)
          setCopied(true)
        }}
      >
        {copied ? t('users.copied') : t('users.copy')}
      </Button>
    </div>
  )
}

import type { Me, VacationAccountDto } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useCallback, useEffect, useId, useState } from 'react'
import { type ApiError, api } from '../api'
import { Field, FormError, useForm, value } from '../forms'
import { t, tf } from '../i18n'

const days = (n: number) =>
  tf('vacation.days', { n: n.toLocaleString('de-DE', { maximumFractionDigits: 1 }) })
/** German input („2,5“) to a number. */
const number = (text: string) => Number(text.replace(',', '.'))

/** Urlaubskonten: the office sees and edits everyone, everyone else sees their own account. */
export function VacationPanel({ me }: { me: Me }) {
  const id = useId()
  const office = me.permissions.includes('project.write')
  const [year, setYear] = useState(() => new Date().getFullYear())
  const [accounts, setAccounts] = useState<VacationAccountDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    api<VacationAccountDto[]>('GET', `/api/v1/vacation?year=${year}`)
      .then(setAccounts)
      .catch((err: ApiError) => setError(err.message))
  }, [year])
  useEffect(load, [load])
  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>
        {t('vacation.title')} {year}
      </h2>
      <div className="button-row">
        <Button type="button" variant="ghost" size="small" onClick={() => setYear(year - 1)}>
          {t('vacation.prev')}
        </Button>
        <Button type="button" variant="ghost" size="small" onClick={() => setYear(year + 1)}>
          {t('vacation.next')}
        </Button>
      </div>
      <p className="hint">{t('vacation.hint')}</p>
      <FormError>{error}</FormError>
      <ul className="list">
        {accounts?.map((a) => (
          <li key={a.user.id}>
            <strong>{a.user.displayName}</strong>
            <span className="muted block">
              {[
                a.entitlementDays === null
                  ? t('vacation.none')
                  : `${t('vacation.entitlement')} ${days(a.entitlementDays)}`,
                a.carriedOverDays ? `${t('vacation.carried')} ${days(a.carriedOverDays)}` : null,
                `${t('vacation.taken')} ${days(a.takenDays)}`,
                a.plannedDays ? `${t('vacation.planned')} ${days(a.plannedDays)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {a.remainingDays !== null ? (
              <span className="block">
                {t('vacation.remaining')}: <strong>{days(a.remainingDays)}</strong>
              </span>
            ) : null}
            {office ? <VacationForm account={a} onSaved={load} /> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function VacationForm({ account, onSaved }: { account: VacationAccountDto; onSaved: () => void }) {
  const form = useForm(
    (data) =>
      api('PUT', `/api/v1/vacation/${account.user.id}/${account.year}`, {
        entitlementDays: number(value(data, 'entitlementDays')),
        carriedOverDays: number(value(data, 'carriedOverDays') || '0'),
      }),
    onSaved,
  )
  return (
    <details>
      <summary>{t('vacation.edit')}</summary>
      <form className="stack" onSubmit={form.onSubmit} noValidate>
        <div className="row">
          <Field
            label={t('vacation.entitlement')}
            name="entitlementDays"
            inputMode="decimal"
            required
            defaultValue={account.entitlementDays?.toLocaleString('de-DE') ?? ''}
            error={form.fieldErrors.entitlementDays}
          />
          <Field
            label={t('vacation.carried')}
            name="carriedOverDays"
            inputMode="decimal"
            defaultValue={account.carriedOverDays.toLocaleString('de-DE')}
            error={form.fieldErrors.carriedOverDays}
          />
        </div>
        <FormError>{form.error}</FormError>
        <Button type="submit" width="natural" disabled={form.busy}>
          {t('vacation.save')}
        </Button>
      </form>
    </details>
  )
}

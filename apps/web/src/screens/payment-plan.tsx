import type { DocumentDetail, PaymentPlan } from '@easybau/schemas'
import { Button, formatEuroInput, parseEuro, SelectField } from '@easybau/ui'
import { useCallback, useEffect, useId, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatCents } from '../format'
import { FormError } from '../forms'
import { t, tf } from '../i18n'

interface Row {
  id?: string
  label: string
  kind: 'percent' | 'amount'
  value: string
  condition: string
  billed: boolean
}

const rowsOf = (plan: PaymentPlan): Row[] =>
  plan.rates.map((r) => ({
    id: r.id,
    label: r.label,
    kind: r.percent === null ? 'amount' : 'percent',
    value: r.percent === null ? formatEuroInput(r.amountCents) : r.percent.replace('.', ','),
    condition: r.condition ?? '',
    billed: Boolean(r.invoice),
  }))

/**
 * Zahlungsplan of an order confirmation (Entscheidung Nutzer: Vorschlag je Abschlag): rates as
 * percent of the net sum or a fixed amount; the next open rate becomes an Abschlagsrechnung.
 */
export function PaymentPlanPanel({
  doc,
  canWrite,
  openDocument,
}: {
  doc: DocumentDetail
  canWrite: boolean
  openDocument: (id: string) => void
}) {
  const id = useId()
  const [plan, setPlan] = useState<PaymentPlan | null>(null)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    api<PaymentPlan>('GET', `/api/v1/documents/${doc.id}/payment-plan`)
      .then(setPlan)
      .catch((err: ApiError) => setError(err.message))
  }, [doc.id])
  useEffect(load, [load])
  if (!plan) return <FormError>{error}</FormError>

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      const e = err as ApiError
      setError([e.message, ...Object.values(e.fieldErrors ?? {})].join(' '))
    } finally {
      setBusy(false)
    }
  }
  const save = () =>
    run(async () => {
      const next = await api<PaymentPlan>('PUT', `/api/v1/documents/${doc.id}/payment-plan`, {
        rates: (rows ?? []).map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          label: r.label,
          percent: r.kind === 'percent' ? r.value : null,
          amountCents: r.kind === 'amount' ? Number(parseEuro(r.value) ?? 0) : null,
          condition: r.condition || null,
        })),
      })
      setPlan(next)
      setRows(null)
    })
  const bill = (rateId: string) =>
    run(async () => {
      const created = await api<DocumentDetail>(
        'POST',
        `/api/v1/projects/${doc.projectId}/documents`,
        {
          type: 'invoice',
          invoiceKind: 'progress',
          sourceDocumentId: doc.id,
          paymentPlanRateId: rateId,
        },
      )
      openDocument(created.id)
    })
  const next = plan.rates.find((r) => r.id === plan.nextRateId)
  const sum = plan.rates.reduce((s, r) => s + r.netCents, 0)
  const update = (index: number, change: Partial<Row>) =>
    setRows((all) => all?.map((r, i) => (i === index ? { ...r, ...change } : r)) ?? null)

  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('plan.title')}</h2>
      {rows === null ? (
        <>
          {plan.rates.length ? (
            <ul className="list">
              {plan.rates.map((r) => (
                <li key={r.id}>
                  <strong>{r.label}</strong>
                  <span className="block tabular">
                    {r.percent !== null ? `${r.percent.replace('.', ',')} % · ` : ''}
                    {formatCents(r.netCents)} {t('plan.net')}
                  </span>
                  {r.condition ? <span className="muted block">{r.condition}</span> : null}
                  {r.invoice ? (
                    <a
                      className="block"
                      href={`/dokumente/${r.invoice.id}`}
                      onClick={(e) => {
                        e.preventDefault()
                        openDocument(r.invoice?.id as string)
                      }}
                    >
                      {r.invoice.number
                        ? tf('plan.billedIn', { number: r.invoice.number })
                        : t('plan.inDraft')}
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t('plan.empty')}</p>
          )}
          {plan.rates.length ? (
            <p className={sum === plan.contractNetCents ? 'hint' : 'notice inline'}>
              {tf('plan.sum', {
                sum: formatCents(sum),
                contract: formatCents(plan.contractNetCents),
              })}
            </p>
          ) : null}
          <FormError>{error}</FormError>
          <div className="button-row">
            {next && canWrite && doc.status !== 'draft' ? (
              <Button type="button" variant="primary" disabled={busy} onClick={() => bill(next.id)}>
                {tf('plan.bill', { label: next.label })}
              </Button>
            ) : null}
            {canWrite ? (
              <Button
                type="button"
                variant="ghost"
                width="natural"
                onClick={() => setRows(rowsOf(plan))}
              >
                {t('plan.edit')}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          {rows.map((r, index) => (
            <fieldset key={r.id ?? index} className="stack">
              <legend>{tf('plan.rate', { n: String(index + 1) })}</legend>
              <div className="field">
                <label htmlFor={`${id}-${index}-label`}>{t('plan.label')}</label>
                <input
                  id={`${id}-${index}-label`}
                  value={r.label}
                  maxLength={200}
                  onChange={(e) => update(index, { label: e.target.value })}
                />
              </div>
              <SelectField
                label={t('plan.kind')}
                name={`kind-${index}`}
                value={r.kind}
                options={[
                  { value: 'percent', label: t('plan.kind.percent') },
                  { value: 'amount', label: t('plan.kind.amount') },
                ]}
                onChange={(kind) => update(index, { kind: kind as Row['kind'], value: '' })}
              />
              <div className="field">
                <label htmlFor={`${id}-${index}-value`}>
                  {r.kind === 'percent' ? t('plan.percent') : t('plan.amount')}
                </label>
                <input
                  id={`${id}-${index}-value`}
                  inputMode="decimal"
                  value={r.value}
                  onChange={(e) => update(index, { value: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor={`${id}-${index}-condition`}>{t('plan.condition')}</label>
                <input
                  id={`${id}-${index}-condition`}
                  value={r.condition}
                  maxLength={300}
                  placeholder={t('plan.conditionExample')}
                  onChange={(e) => update(index, { condition: e.target.value })}
                />
              </div>
              {r.billed ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  width="natural"
                  size="small"
                  onClick={() => setRows(rows.filter((_, i) => i !== index))}
                >
                  {t('plan.remove')}
                </Button>
              )}
            </fieldset>
          ))}
          <Button
            type="button"
            variant="ghost"
            width="natural"
            onClick={() =>
              setRows([
                ...rows,
                {
                  label: tf('plan.defaultLabel', { n: String(rows.length + 1) }),
                  kind: 'percent',
                  value: '',
                  condition: '',
                  billed: false,
                },
              ])
            }
          >
            {t('plan.add')}
          </Button>
          <FormError>{error}</FormError>
          <div className="button-row">
            <Button type="button" variant="primary" disabled={busy} onClick={save}>
              {t('plan.save')}
            </Button>
            <Button type="button" variant="ghost" width="natural" onClick={() => setRows(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

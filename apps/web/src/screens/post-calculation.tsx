import type {
  PostCalculationDto,
  ProjectCostDto,
  ProjectCostRequest,
  TimePosition,
} from '@easybau/schemas'
import { Button, DataTable, formatEuroInput, MoneyField, SelectField } from '@easybau/ui'
import { useCallback, useEffect, useId, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatCents, formatDateTime, formatInputNumber, parseEuro } from '../format'
import { FormError } from '../forms'
import { type TextKey, t, tf } from '../i18n'

/**
 * Nachkalkulation: Soll (Kalkulation of the contract documents) vs Ist (approved times, incoming
 * invoices, costs recorded by hand) per cost kind. Only with price.view (purchase prices).
 */

const COST_TYPES = ['labor', 'material', 'equipment', 'subcontract', 'other'] as const
type Row = { key: string; label: string; planned: number | null; actual: number | null }

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format()

export function PostCalculationPanel({
  projectId,
  canWrite,
}: {
  projectId: string
  canWrite: boolean
}) {
  const id = useId()
  const [data, setData] = useState<PostCalculationDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const reload = useCallback(() => {
    api<PostCalculationDto>('GET', `/api/v1/projects/${projectId}/post-calculation`)
      .then(setData)
      .catch((err: ApiError) => setError(err.message))
  }, [projectId])
  useEffect(reload, [reload])
  const [positions, setPositions] = useState<TimePosition[]>([])
  useEffect(() => {
    api<TimePosition[]>('GET', `/api/v1/projects/${projectId}/time-positions`)
      .then(setPositions)
      .catch(() => undefined)
  }, [projectId])
  if (error && !data) return <FormError>{error}</FormError>
  if (!data) return null

  const money = (cents: number | null) => (cents === null ? '' : formatCents(cents))
  const rows: Row[] = [
    ...data.rows.map((r) => ({
      key: r.kind,
      label: t(`in.cost.${r.kind}` as TextKey),
      planned: r.plannedCents,
      actual: r.actualCents,
    })),
    ...(data.uncalculatedCount
      ? [
          {
            key: 'uncalculated',
            label: `${t('pc.uncalculated')} (${data.uncalculatedCount})`,
            planned: data.uncalculatedCents,
            actual: null,
          },
        ]
      : []),
    {
      key: 'total',
      label: t('pc.total'),
      planned: data.plannedTotalCents,
      actual: data.actualTotalCents,
    },
    {
      key: 'contribution',
      label: t('pc.contribution'),
      planned: data.plannedContributionCents,
      actual: data.actualContributionCents,
    },
  ]
  const remove = async (cost: ProjectCostDto) => {
    if (!window.confirm(t('pc.deleteConfirm'))) return
    setError(null)
    try {
      await api('DELETE', `/api/v1/project-costs/${cost.id}`)
      reload()
    } catch (err) {
      setError((err as ApiError).message)
    }
  }

  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('pc.title')}</h2>
      <p className="hint">
        {data.basis ? tf('pc.basis', { label: data.basis.label }) : t('pc.noBasis')}
      </p>
      <DataTable
        caption={t('pc.title')}
        rowKey={(r) => r.key}
        rows={rows}
        columns={[
          { key: 'kind', header: t('pc.kind'), cell: (r) => r.label, rowHeader: true },
          { key: 'planned', header: t('pc.planned'), cell: (r) => money(r.planned), numeric: true },
          { key: 'actual', header: t('pc.actual'), cell: (r) => money(r.actual), numeric: true },
          {
            key: 'difference',
            header: t('pc.difference'),
            numeric: true,
            // Costs: more than planned is worse; the contribution the other way round.
            cell: (r) =>
              r.planned === null || r.actual === null || r.key === 'contribution'
                ? ''
                : money(r.actual - r.planned),
          },
        ]}
      />
      <p className="hint">
        {`${t('pc.hours')}: ${t('pc.planned')} ${formatInputNumber(data.plannedHours)} · ${t('pc.actual')} ${formatInputNumber(data.actualHours)}`}
      </p>
      <p className="hint">{t('pc.contributionHint')}</p>
      {Number(data.openHours) ? (
        <p className="hint">{tf('pc.openHours', { hours: formatInputNumber(data.openHours) })}</p>
      ) : null}
      {Number(data.unratedHours) ? (
        <p className="warning">
          {tf('pc.unratedHours', { hours: formatInputNumber(data.unratedHours) })}
        </p>
      ) : null}

      {data.positions.length ? (
        <>
          <h3>{t('pc.positions')}</h3>
          <DataTable
            caption={t('pc.positions')}
            rowKey={(p) => p.id}
            rows={data.positions}
            columns={[
              {
                key: 'position',
                header: t('pc.position'),
                rowHeader: true,
                cell: (p) =>
                  `${[p.oz, p.shortText].filter(Boolean).join(' ')}${p.planned ? '' : ` (${t('pc.notPlanned')})`}`,
              },
              {
                key: 'hours',
                header: t('pc.hoursShort'),
                numeric: true,
                cell: (p) =>
                  `${formatInputNumber(p.actualHours)} / ${formatInputNumber(p.plannedHours)}`,
              },
              {
                key: 'labor',
                header: t('pc.laborShort'),
                numeric: true,
                cell: (p) => `${money(p.actualLaborCents)} / ${money(p.plannedLaborCents)}`,
              },
              {
                key: 'other',
                header: t('pc.otherShort'),
                numeric: true,
                cell: (p) => `${money(p.actualOtherCents)} / ${money(p.plannedOtherCents)}`,
              },
            ]}
          />
          <p className="hint">
            {tf('pc.positionsHint', { hours: formatInputNumber(data.unassignedHours) })}
          </p>
        </>
      ) : null}

      <h3>{t('pc.costs')}</h3>
      <p className="hint">{t('pc.costsHint')}</p>
      {error ? <FormError>{error}</FormError> : null}
      {data.costs.length ? (
        <ul className="list">
          {data.costs.map((c) =>
            editing === c.id ? (
              <li key={c.id}>
                <CostForm
                  projectId={projectId}
                  positions={positions}
                  cost={c}
                  onSaved={() => {
                    setEditing(null)
                    reload()
                  }}
                  onCancel={() => setEditing(null)}
                  onError={setError}
                />
              </li>
            ) : (
              <li key={c.id} className="list-row">
                <span>
                  <strong>{c.description}</strong>
                  <br />
                  <span className="muted">
                    {[
                      formatDateTime(c.costDate, 'date'),
                      t(`in.cost.${c.costType}` as TextKey),
                      positionLabel(positions.find((p) => p.id === c.documentItemId)),
                      c.createdBy,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="actions">
                  <span className="amount">{formatCents(c.netCents)}</span>
                  {canWrite ? (
                    <Button
                      type="button"
                      variant="ghost"
                      width="natural"
                      onClick={() => setEditing(c.id)}
                    >
                      {t('common.edit')}
                    </Button>
                  ) : null}
                  {canWrite ? (
                    <Button
                      type="button"
                      variant="ghost"
                      width="natural"
                      danger
                      onClick={() => remove(c)}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : null}
                </span>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="muted">{t('pc.noCosts')}</p>
      )}
      {canWrite ? (
        <CostForm projectId={projectId} positions={positions} onSaved={reload} onError={setError} />
      ) : null}
    </section>
  )
}

export const positionLabel = (p: TimePosition | undefined) =>
  p ? [p.oz, p.shortText].filter(Boolean).join(' ') : ''

/** Optional contract position of a cost (Nachkalkulation je Position); hidden without contract. */
export function PositionSelect({
  positions,
  value,
  onChange,
}: {
  positions: TimePosition[]
  value: string | null
  onChange: (itemId: string | null) => void
}) {
  if (!positions.length) return null
  return (
    <SelectField
      label={t('pc.costPosition')}
      name="documentItemId"
      value={value ?? ''}
      options={[
        { value: '', label: t('pc.noPosition') },
        ...positions.map((p) => ({ value: p.id, label: positionLabel(p) })),
      ]}
      onChange={(v) => onChange(v || null)}
    />
  )
}

/** New costs, or with `cost` change existing ones. */
function CostForm({
  projectId,
  positions,
  cost,
  onSaved,
  onCancel,
  onError,
}: {
  projectId: string
  positions: TimePosition[]
  cost?: ProjectCostDto
  onSaved: () => void
  onCancel?: () => void
  onError: (message: string | null) => void
}) {
  const id = useId()
  const [costDate, setCostDate] = useState(cost?.costDate ?? today)
  const [costType, setCostType] = useState<ProjectCostRequest['costType']>(
    cost?.costType ?? 'equipment',
  )
  const [description, setDescription] = useState(cost?.description ?? '')
  const [amount, setAmount] = useState(cost ? formatEuroInput(cost.netCents) : '')
  const [itemId, setItemId] = useState(cost?.documentItemId ?? '')
  const [busy, setBusy] = useState(false)
  const cents = parseEuro(amount)
  const valid = cents !== null && Number.isFinite(cents) && cents !== 0 && description.trim() !== ''
  return (
    <form
      className="stack inline-form"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault()
        if (!valid) return
        setBusy(true)
        onError(null)
        try {
          const body = {
            costDate,
            costType,
            description: description.trim(),
            netCents: cents as number,
            documentItemId: itemId || null,
          } satisfies ProjectCostRequest
          if (cost) await api('PATCH', `/api/v1/project-costs/${cost.id}`, body)
          else await api('POST', `/api/v1/projects/${projectId}/costs`, body)
          setDescription('')
          setAmount('')
          setItemId('')
          onSaved()
        } catch (err) {
          onError((err as ApiError).message)
        }
        setBusy(false)
      }}
    >
      <div className="row">
        <div className="field">
          <label htmlFor={`${id}-date`}>{t('pc.date')}</label>
          <input
            id={`${id}-date`}
            type="date"
            value={costDate}
            onChange={(e) => setCostDate(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-type`}>{t('in.costType')}</label>
          <select
            id={`${id}-type`}
            className="select"
            value={costType}
            onChange={(e) => setCostType(e.target.value as ProjectCostRequest['costType'])}
          >
            {COST_TYPES.map((k) => (
              <option key={k} value={k}>
                {t(`in.cost.${k}` as TextKey)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor={`${id}-description`}>{t('pc.description')}</label>
          <input
            id={`${id}-description`}
            maxLength={300}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <MoneyField
          label={t('pc.amount')}
          name="amount"
          invalidText={t('doc.invalidAmount')}
          value={amount}
          onChange={setAmount}
          invalid={Number.isNaN(cents)}
        />
      </div>
      <PositionSelect
        positions={positions}
        value={itemId || null}
        onChange={(v) => setItemId(v ?? '')}
      />
      <div className="actions">
        <Button type="submit" width="natural" disabled={!valid || busy}>
          {cost ? t('common.save') : t('pc.add')}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" width="natural" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  )
}

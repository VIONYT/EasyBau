import type { DeadlineItem, DeadlineList } from '@easybau/schemas'
import { useEffect, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatCents, formatDateTime } from '../format'
import { FormError } from '../forms'
import { type TextKey, t } from '../i18n'
import { type Navigate, parseRoute } from '../router'

function useDeadlines() {
  const [list, setList] = useState<DeadlineList | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api<DeadlineList>('GET', '/api/v1/deadlines')
      .then(setList)
      .catch((err: ApiError) => setError(err.message))
  }, [])
  return { list, error }
}

function DeadlineRows({
  items,
  today,
  navigate,
  hideAmounts = false,
}: {
  items: DeadlineItem[]
  today: string
  navigate: Navigate
  hideAmounts?: boolean
}) {
  return (
    <ul className="list">
      {items.map((d) => (
        <li key={`${d.kind}-${d.id}`} className="list-link">
          <a
            href={d.route}
            onClick={(e) => {
              e.preventDefault()
              navigate(parseRoute(d.route))
            }}
          >
            <span className="doc-line">
              <strong>{hideAmounts && d.amountCents !== null ? t('dl.retention') : d.title}</strong>
              <span
                className={`chip chip--${!d.date || d.date < today ? 'pay-overdue' : 'pay-open'}`}
              >
                {d.date ? formatDateTime(d.date, 'date') : t('dl.missing')}
              </span>
              {d.amountCents !== null && !hideAmounts ? (
                <span className="amount">{formatCents(d.amountCents)}</span>
              ) : null}
            </span>
            <span className="muted">
              {[t(`dl.kind.${d.kind}` as TextKey), d.detail].filter(Boolean).join(' · ')}
            </span>
          </a>
        </li>
      ))}
    </ul>
  )
}

/** Fristen (Fristenwächter): everything with a date nobody may forget, sorted by date. */
export function DeadlinesScreen({ navigate }: { navigate: Navigate }) {
  const { list, error } = useDeadlines()
  return (
    <section aria-labelledby="deadlines-title">
      <h1 id="deadlines-title">{t('dl.title')}</h1>
      <p className="hint">{t('dl.intro')}</p>
      <FormError>{error}</FormError>
      {!list && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {list && !list.items.length ? <p className="muted">{t('dl.none')}</p> : null}
      {list?.items.length ? (
        <DeadlineRows items={list.items} today={list.today} navigate={navigate} />
      ) : null}
    </section>
  )
}

const TILE_ROWS = 5

/** The next deadlines on the Übersicht; nothing is shown offline or when there are none. */
export function DeadlinesTile({
  navigate,
  hideAmounts,
}: {
  navigate: Navigate
  hideAmounts: boolean
}) {
  const { list } = useDeadlines()
  if (!list?.items.length) return null
  // Open offers have their own place on the Übersicht; here they would hide the next dates.
  const next = list.items.filter((d) => d.kind !== 'offer_followup').slice(0, TILE_ROWS)
  return (
    <section className="panel" aria-labelledby="deadlines-tile">
      <h2 id="deadlines-tile">{t('dl.title')}</h2>
      {next.length ? (
        <DeadlineRows
          items={next}
          today={list.today}
          navigate={navigate}
          hideAmounts={hideAmounts}
        />
      ) : null}
      <p>
        <a
          href="/fristen"
          onClick={(e) => {
            e.preventDefault()
            navigate({ view: 'deadlines' })
          }}
        >
          {t('dl.all')} ({list.items.length})
        </a>
      </p>
    </section>
  )
}

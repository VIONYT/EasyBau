import type {
  DashboardDto,
  DashboardSiteDto,
  DashboardSum,
  DashboardWeatherDto,
  Me,
} from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useEffect, useId, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatCents, formatDateTime } from '../format'
import { FormError } from '../forms'
import { type TextKey, t, tf, tn } from '../i18n'
import type { Navigate } from '../router'
import { DeadlinesTile } from './deadlines'
import { ProjectStatusSelect, StatusBadge, useStatuses } from './projects'

const HIDE_KEY = 'easybau.dashboard.hideAmounts'

/** Per-device preference only (no data): Beträge ausblenden, e.g. in front of customers. */
function useHideAmounts(): [boolean, (hide: boolean) => void] {
  const [hide, setHide] = useState(() => {
    try {
      return window.localStorage.getItem(HIDE_KEY) === '1'
    } catch {
      return false
    }
  })
  const set = (value: boolean) => {
    setHide(value)
    try {
      window.localStorage.setItem(HIDE_KEY, value ? '1' : '0')
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  }
  return [hide, set]
}

/** Übersicht (P2.8, DESIGN.md §7.3): Startseite nach der Anmeldung. */
export function Dashboard({ me, navigate }: { me: Me; navigate: Navigate }) {
  const id = useId()
  const [data, setData] = useState<DashboardDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [siteOnly, setSiteOnly] = useState(false)
  const [hide, setHide] = useHideAmounts()
  // Status direkt ändern (online; the offline overview only shows it).
  const canChangeStatus = me.permissions.includes('project.write') && !siteOnly
  const statuses = useStatuses()
  const [weather, setWeather] = useState<DashboardWeatherDto['sites']>([])
  useEffect(() => {
    // Opt-in (WEATHER_ENABLED); only online, never cached on the device.
    api<DashboardWeatherDto>('GET', '/api/v1/dashboard/weather')
      .then((w) => setWeather(w.sites))
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    const site = () => api<DashboardSiteDto>('GET', '/api/v1/dashboard/site')
    api<DashboardDto>('GET', '/api/v1/dashboard')
      .then((full) => {
        setData(full)
        // Keep the part without amounts on the device for the start page without network.
        site().catch(() => undefined)
      })
      .catch(async (err: ApiError) => {
        try {
          const part = await site()
          setData({ ...part, receivables: null, incomingReviewCount: null, openOffers: null })
          setSiteOnly(true)
        } catch {
          setError(err.message)
        }
      })
  }, [])
  const money = (cents: number) => (hide ? '•••' : formatCents(cents))
  const link = (href: string, go: () => void, label: string) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        go()
      }}
    >
      {label}
    </a>
  )
  // Signal colour only when there is something to act on (0,00 € overdue is not a warning).
  const sum = (key: 'open' | 'overdue' | 'dunned', s: DashboardSum) => (
    <div className={`receivable-sum${s.cents ? ` receivable-sum--${key}` : ''}`}>
      <span className="muted">{t(`dash.receivables.${key}` as TextKey)}</span>
      <strong className="amount">{money(s.cents)}</strong>
      <span className="muted">{tn('dash.count', s.count)}</span>
    </div>
  )

  return (
    <section aria-labelledby={`${id}-title`}>
      <div className="section-head">
        <h1 id={`${id}-title`}>{t('nav.dashboard')}</h1>
        {data?.receivables || data?.openOffers ? (
          <label className="check">
            <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
            <span>{t('dash.hideAmounts')}</span>
          </label>
        ) : null}
      </div>
      <div className="button-row dashboard-actions">
        {me.permissions.includes('project.write') ? (
          <Button type="button" variant="primary" onClick={() => navigate({ view: 'projects' })}>
            {t('dash.action.project')}
          </Button>
        ) : null}
        {data?.todaysSites[0] && me.permissions.includes('report.write') ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              navigate({ view: 'project', id: data.todaysSites[0]?.id as string, section: 'diary' })
            }
          >
            {t('dash.action.report')}
          </Button>
        ) : null}
      </div>
      <FormError>{error}</FormError>
      {siteOnly ? <p className="hint">{t('dash.siteOnly')}</p> : null}
      {!data && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {data ? (
        <div className="dashboard">
          {data.receivables ? (
            <section className="panel" aria-labelledby={`${id}-rec`}>
              <h2 id={`${id}-rec`}>{t('dash.receivables')}</h2>
              <p className="amount-hero">{money(data.receivables.total.cents)}</p>
              <div className="dashboard-sums">
                {sum('open', data.receivables.open)}
                {sum('overdue', data.receivables.overdue)}
                {sum('dunned', data.receivables.dunned)}
              </div>
              <p>
                {link('/rechnungen', () => navigate({ view: 'invoices' }), t('dash.toInvoices'))}
                {data.receivables.dunningDueCount
                  ? ` · ${tf('dash.dunningDue', { count: String(data.receivables.dunningDueCount) })}`
                  : ''}
              </p>
            </section>
          ) : null}
          {siteOnly ? null : <DeadlinesTile navigate={navigate} hideAmounts={hide} />}
          {data.incomingReviewCount !== null ? (
            <section className="panel" aria-labelledby={`${id}-in`}>
              <h2 id={`${id}-in`}>{t('dash.incoming')}</h2>
              <p className="amount-big">{data.incomingReviewCount}</p>
              <p>
                {link(
                  '/eingangsrechnungen',
                  () => navigate({ view: 'incoming' }),
                  data.incomingReviewCount ? t('dash.incomingReview') : t('dash.incomingNone'),
                )}
              </p>
            </section>
          ) : null}
          <section className="panel" aria-labelledby={`${id}-today`}>
            <h2 id={`${id}-today`}>{t('dash.today')}</h2>
            {data.todaysSites.length ? (
              <ul className="list">
                {data.todaysSites.map((p) => (
                  <li key={p.id} className="list-link">
                    <a
                      href={`/projekte/${p.id}`}
                      onClick={(e) => {
                        e.preventDefault()
                        navigate({ view: 'project', id: p.id, section: 'overview' })
                      }}
                    >
                      <strong>
                        {p.number ? `${p.number} · ` : ''}
                        {p.name}
                      </strong>
                      <span className="muted">
                        {[
                          p.site,
                          p.endDate
                            ? tf('dash.until', { date: formatDateTime(p.endDate, 'date') })
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <SiteWeather weather={weather.find((w) => w.projectId === p.id)?.weather} />
                      <SiteSpan start={p.startDate} end={p.endDate} today={data.today} />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t('dash.todayNone')}</p>
            )}
          </section>
          {data.openOffers ? (
            <section className="panel" aria-labelledby={`${id}-offers`}>
              <h2 id={`${id}-offers`}>{t('dash.offers')}</h2>
              {data.openOffers.length ? (
                <ul className="list">
                  {data.openOffers.map((o) => (
                    <li key={o.id} className="list-link">
                      <a
                        href={`/dokumente/${o.id}`}
                        onClick={(e) => {
                          e.preventDefault()
                          navigate({ view: 'document', id: o.id })
                        }}
                      >
                        <span className="doc-line">
                          <strong>
                            {t(`dash.type.${o.type}` as TextKey)} {o.number}
                          </strong>
                          <span className={`chip chip--${o.status}`}>
                            {t(`dash.status.${o.status}` as TextKey)}
                          </span>
                          <span className="amount">{money(o.netCents)}</span>
                        </span>
                        <span className="muted">
                          {[
                            o.project.name,
                            o.subject,
                            o.validUntil
                              ? tf('dash.validUntil', {
                                  date: formatDateTime(o.validUntil, 'date'),
                                })
                              : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t('dash.offersNone')}</p>
              )}
            </section>
          ) : null}
          <section className="panel" aria-labelledby={`${id}-recent`}>
            <h2 id={`${id}-recent`}>{t('dash.recent')}</h2>
            {data.recentProjects.length ? (
              <ul className="list">
                {data.recentProjects.map((p) => (
                  <li key={p.id} className="list-link">
                    <a
                      href={`/projekte/${p.id}`}
                      onClick={(e) => {
                        e.preventDefault()
                        navigate({ view: 'project', id: p.id, section: 'overview' })
                      }}
                    >
                      <strong>
                        {p.number ? `${p.number} · ` : ''}
                        {p.name}
                      </strong>
                      <span className="muted">
                        {[p.customer?.displayName, p.siteCity].filter(Boolean).join(' · ')}
                      </span>
                      {p.status && !canChangeStatus ? <StatusBadge status={p.status} /> : null}
                    </a>
                    {canChangeStatus ? (
                      <ProjectStatusSelect
                        project={p}
                        statuses={statuses}
                        onChanged={(status) =>
                          setData((d) =>
                            d
                              ? {
                                  ...d,
                                  recentProjects: d.recentProjects.map((x) =>
                                    x.id === p.id ? { ...x, status } : x,
                                  ),
                                }
                              : d,
                          )
                        }
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t('common.empty')}</p>
            )}
          </section>
        </div>
      ) : null}
    </section>
  )
}

const DAY = 86_400_000
const dayOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`)

/**
 * Bauzeit as a measured line: „Tag 25 von 117“ with a thin bar for how much of the planned
 * period has passed (not progress of the work). Without an end date only the day is shown.
 */
function SiteSpan({
  start,
  end,
  today,
}: {
  start: string | null
  end: string | null
  today: string
}) {
  if (!start) return null
  const day = Math.floor((dayOf(today) - dayOf(start)) / DAY) + 1
  if (day < 1) return null
  if (!end)
    return <span className="site-span muted">{tf('dash.siteDay', { day: String(day) })}</span>
  const days = Math.floor((dayOf(end) - dayOf(start)) / DAY) + 1
  const share = Math.min(100, Math.round((day / days) * 100))
  return (
    <span className="site-span muted">
      {tf('dash.siteDayOf', { day: String(day), days: String(days) })}
      <span className="site-span__track" aria-hidden="true">
        <span className="site-span__fill" style={{ width: `${share}%` }} />
      </span>
    </span>
  )
}

const number = (v: number) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 })

/** Wetter des Arbeitstags (06–18 Uhr) an der Baustelle, Daten: Deutscher Wetterdienst. */
function SiteWeather({
  weather,
}: {
  weather: DashboardWeatherDto['sites'][number]['weather'] | undefined
}) {
  if (!weather) return null
  const parts = [
    weather.condition ? t(`dash.weather.${weather.condition}` as TextKey) : '',
    weather.minTemperature !== null && weather.maxTemperature !== null
      ? tf('dash.weather.temp', {
          min: number(weather.minTemperature),
          max: number(weather.maxTemperature),
        })
      : '',
    weather.precipitationMm ? `${number(weather.precipitationMm)} mm` : '',
    weather.maxWindKmh !== null && weather.maxWindKmh >= 39
      ? tf('dash.weather.wind', { kmh: String(weather.maxWindKmh) })
      : '',
  ].filter(Boolean)
  return (
    <span className="muted block" title={t('dash.weather.source')}>
      {tf('dash.weather', { text: parts.join(' · ') })}
    </span>
  )
}

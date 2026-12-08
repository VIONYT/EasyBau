import type { HolidayList, Me, Page, ProjectDetail, ProjectSummary } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { type ApiError, api, apiWithEtag } from '../api'
import { FormError } from '../forms'
import { type TextKey, t, tf } from '../i18n'
import type { Navigate } from '../router'
import {
  addDays,
  barOf,
  daysBetween,
  lanesOf,
  mondayOf,
  movePeriod,
  type Period,
  resizePeriodEnd,
  type ScheduleDay,
  scheduleDays,
} from '../schedule'

/** Zoom: weeks shown and the width of one day in px. */
const ZOOM = { 4: 32, 8: 22, 13: 14 } as const
/** Height of one lane in a row (touch target). */
const LANE = 44
type Weeks = keyof typeof ZOOM
type Grouping = 'projects' | 'people'

const today = () => new Date().toISOString().slice(0, 10)
const german = (iso: string | null) =>
  iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '…'

/** Every project whose period overlaps the window (all pages of the project list). */
async function loadProjects(from: string, to: string): Promise<ProjectSummary[]> {
  const all: ProjectSummary[] = []
  let cursor: string | null = null
  do {
    const params = new URLSearchParams({ from, to, limit: '100' })
    if (cursor) params.set('cursor', cursor)
    const page: Page<ProjectSummary> = await api('GET', `/api/v1/projects?${params}`)
    all.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return all
}

async function loadHolidays(days: readonly ScheduleDay[]): Promise<Map<string, string>> {
  const years = [...new Set(days.map((d) => d.date.slice(0, 4)))]
  const lists = await Promise.all(
    years.map((y) => api<HolidayList>('GET', `/api/v1/settings/holidays?year=${y}`)),
  )
  return new Map(lists.flatMap((l) => l.holidays.map((h) => [h.date, h.name] as const)))
}

/**
 * Plantafel (DESIGN.md §2): project periods on a timeline by Kalenderwoche, by project or by
 * person (project members). Dragging a bar moves the project, its right edge changes the end;
 * with the keyboard: arrow keys move by a day, Shift + arrow keys change the end.
 */
export function Schedule({ me, navigate }: { me: Me; navigate: Navigate }) {
  const id = useId()
  const canEdit = me.permissions.includes('project.write')
  const [start, setStart] = useState(() => mondayOf(today()))
  const [weeks, setWeeks] = useState<Weeks>(8)
  const [grouping, setGrouping] = useState<Grouping>('projects')
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [holidays, setHolidays] = useState<Map<string, string>>(new Map())
  const [preview, setPreview] = useState<{ id: string; period: Period } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const days = scheduleDays(start, weeks)
  const first = days[0]?.date as string
  const last = days.at(-1)?.date as string
  const cell = ZOOM[weeks]

  useEffect(() => {
    let current = true
    const range = scheduleDays(start, weeks)
    setProjects(null)
    Promise.all([
      loadProjects(range[0]?.date as string, range.at(-1)?.date as string),
      loadHolidays(range),
    ])
      .then(([list, dates]) => {
        if (!current) return
        setProjects(list)
        setHolidays(dates)
      })
      .catch((err: ApiError) => current && setError(err.message))
    return () => {
      current = false
    }
  }, [start, weeks])

  const save = async (project: ProjectSummary, period: Period) => {
    setSaving(project.id)
    setError(null)
    try {
      const current = await apiWithEtag<ProjectDetail>('GET', `/api/v1/projects/${project.id}`)
      const saved = await apiWithEtag<ProjectDetail>(
        'PATCH',
        `/api/v1/projects/${project.id}`,
        { startDate: period.startDate, endDate: period.endDate },
        current.etag,
      )
      setProjects(
        (all) =>
          all?.map((p) =>
            p.id === project.id
              ? { ...p, startDate: saved.data.startDate, endDate: saved.data.endDate }
              : p,
          ) ?? null,
      )
    } catch (err) {
      setError(`${project.name}: ${(err as ApiError).message}`)
    } finally {
      setSaving(null)
      setPreview(null)
    }
  }

  const rows: { key: string; label: string; projectId?: string; items: ProjectSummary[] }[] =
    grouping === 'projects'
      ? [...(projects ?? [])]
          .sort((a, b) => (a.startDate ?? first).localeCompare(b.startDate ?? first))
          .map((p) => ({
            key: p.id,
            label: [p.number, p.name].filter(Boolean).join(' '),
            projectId: p.id,
            items: [p],
          }))
      : peopleRows(projects ?? [])

  const shift = (by: number) => setStart((s) => addDays(s, by * 7))
  const todayIndex = daysBetween(first, today())

  return (
    <section className="stack schedule" aria-labelledby={`${id}-title`}>
      <h1 id={`${id}-title`}>{t('schedule.title')}</h1>
      <div className="schedule-tools">
        <div className="schedule-nav">
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => shift(-Math.max(1, Math.floor(weeks / 2)))}
          >
            {t('schedule.earlier')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => setStart(mondayOf(today()))}
          >
            {t('schedule.today')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => shift(Math.max(1, Math.floor(weeks / 2)))}
          >
            {t('schedule.later')}
          </Button>
        </div>
        <fieldset className="segmented">
          <legend className="visually-hidden">{t('schedule.grouping')}</legend>
          {(['projects', 'people'] as const).map((g) => (
            <label key={g}>
              <input
                type="radio"
                name={`${id}-grouping`}
                checked={grouping === g}
                onChange={() => setGrouping(g)}
              />
              {t(`schedule.by.${g}` as TextKey)}
            </label>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor={`${id}-zoom`}>{t('schedule.zoom')}</label>
          <select
            className="select"
            id={`${id}-zoom`}
            value={weeks}
            onChange={(e) => setWeeks(Number(e.target.value) as Weeks)}
          >
            {(Object.keys(ZOOM) as unknown as Weeks[]).map((w) => (
              <option key={w} value={w}>
                {tf('schedule.weeks', { n: String(w) })}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="muted">
        {tf('schedule.range', { from: german(first), to: german(last) })}
        {canEdit ? ` ${t('schedule.hint')}` : ''}
      </p>
      <FormError>{error}</FormError>
      {projects === null && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {projects !== null && !rows.length ? <p className="muted">{t('schedule.empty')}</p> : null}
      {projects !== null && rows.length ? (
        <div className="schedule-board" style={{ '--cell': `${cell}px` } as CSSProperties}>
          <div className="schedule-row schedule-head" aria-hidden="true">
            <div className="schedule-label" />
            <div className="schedule-track" style={{ width: days.length * cell }}>
              {days.map((d, i) =>
                i === 0 || d.date === mondayOf(d.date) ? (
                  <span
                    key={d.date}
                    className="schedule-week"
                    style={{ left: i * cell, width: Math.min(7, days.length - i) * cell }}
                  >
                    {tf('schedule.week', { n: String(d.week) })}
                  </span>
                ) : null,
              )}
            </div>
          </div>
          {rows.map((row) => {
            // Lanes from the saved periods, so bars do not jump between lanes while dragging.
            const lanes = lanesOf(row.items.map((p) => barOf(p, days) ?? { from: -1, to: -1 }))
            return (
              <div className="schedule-row" key={row.key}>
                <div className="schedule-label">
                  {row.projectId ? (
                    <a
                      href={`/projekte/${row.projectId}`}
                      onClick={(e) => {
                        e.preventDefault()
                        navigate({
                          view: 'project',
                          id: row.projectId as string,
                          section: 'overview',
                        })
                      }}
                    >
                      {row.label}
                    </a>
                  ) : (
                    row.label
                  )}
                </div>
                <div
                  className="schedule-track"
                  style={{
                    width: days.length * cell,
                    minHeight: (Math.max(0, ...lanes) + 1) * LANE,
                  }}
                >
                  {days.map((d, i) =>
                    d.weekend || holidays.has(d.date) || i === todayIndex ? (
                      <span
                        key={d.date}
                        className={i === todayIndex ? 'schedule-day today' : 'schedule-day off'}
                        style={{ left: i * cell }}
                        title={holidays.get(d.date)}
                      />
                    ) : null,
                  )}
                  {row.items.map((p, i) => (
                    <ProjectBar
                      key={p.id}
                      top={(lanes[i] ?? 0) * LANE}
                      project={p}
                      period={preview?.id === p.id ? preview.period : p}
                      days={days}
                      cell={cell}
                      canEdit={canEdit && saving === null}
                      busy={saving === p.id}
                      showName={grouping === 'people'}
                      onPreview={(period) => setPreview(period ? { id: p.id, period } : null)}
                      onSave={(period) => save(p, period)}
                      onOpen={() => navigate({ view: 'project', id: p.id, section: 'overview' })}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

/** Rows per person: every project the person is a member of. */
function peopleRows(projects: readonly ProjectSummary[]) {
  const people = new Map<string, { name: string; items: ProjectSummary[] }>()
  for (const p of projects)
    for (const m of p.members) {
      const row = people.get(m.id) ?? { name: m.displayName, items: [] }
      row.items.push(p)
      people.set(m.id, row)
    }
  return [...people.entries()]
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, 'de'))
    .map(([key, row]) => ({ key, label: row.name, items: row.items }))
}

function ProjectBar({
  project,
  period,
  days,
  cell,
  canEdit,
  busy,
  top,
  showName,
  onPreview,
  onSave,
  onOpen,
}: {
  project: ProjectSummary
  period: Period
  days: readonly ScheduleDay[]
  cell: number
  canEdit: boolean
  busy: boolean
  top: number
  showName: boolean
  onPreview: (period: Period | null) => void
  onSave: (period: Period) => void
  onOpen: () => void
}) {
  const drag = useRef<{ x: number; mode: 'move' | 'end'; moved: boolean } | null>(null)
  const bar = barOf(period, days)
  if (!bar) return null
  const original: Period = { startDate: project.startDate, endDate: project.endDate }
  const change = (mode: 'move' | 'end', by: number) =>
    mode === 'move' ? movePeriod(original, by) : resizePeriodEnd(original, by)

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (!canEdit || e.button !== 0) return
    const mode = (e.target as HTMLElement).dataset.handle === 'end' ? 'end' : 'move'
    drag.current = { x: e.clientX, mode, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d) return
    const by = Math.round((e.clientX - d.x) / cell)
    if (by !== 0) d.moved = true
    if (d.moved) onPreview(change(d.mode, by))
  }
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    const by = Math.round((e.clientX - d.x) / cell)
    if (by === 0) onPreview(null)
    else onSave(change(d.mode, by))
    // A drag is not a click: keep the browser from opening the project afterwards.
    e.currentTarget.dataset.dragged = 'true'
  }
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!canEdit || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    onSave(change(e.shiftKey ? 'end' : 'move', e.key === 'ArrowLeft' ? -1 : 1))
  }

  const name = [project.number, project.name].filter(Boolean).join(' ')
  const label = `${name}: ${german(period.startDate)} – ${german(period.endDate)}${
    canEdit ? `. ${t('schedule.keys')}` : ''
  }`
  return (
    <button
      type="button"
      className={[
        'schedule-bar',
        bar.cutStart ? 'cut-start' : '',
        bar.cutEnd ? 'cut-end' : '',
        canEdit ? 'editable' : '',
      ].join(' ')}
      style={{
        top: top + 4,
        left: bar.from * cell,
        width: (bar.to - bar.from + 1) * cell,
        borderLeftColor: project.status?.color ?? undefined,
      }}
      aria-label={label}
      aria-busy={busy || undefined}
      title={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null
        onPreview(null)
      }}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.currentTarget.dataset.dragged) {
          delete e.currentTarget.dataset.dragged
          return
        }
        onOpen()
      }}
    >
      <span className="schedule-bar-text">{showName ? name : (project.status?.label ?? '')}</span>
      {canEdit && period.endDate && !bar.cutEnd ? (
        <span className="schedule-handle" data-handle="end" aria-hidden="true" />
      ) : null}
    </button>
  )
}

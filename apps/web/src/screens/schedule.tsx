import {
  ABSENCE_KINDS,
  type AbsenceDto,
  type AssignmentDto,
  type HolidayList,
  type Me,
  type Page,
  type ProjectDetail,
  type ProjectSummary,
  type TeamMember,
} from '@easybau/schemas'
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
import { Field, FormError, optional, SelectField, useForm, value } from '../forms'
import { type TextKey, t, tf } from '../i18n'
import type { Navigate } from '../router'
import {
  addDays,
  barOf,
  daysBetween,
  doubleBooked,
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
  const [assignments, setAssignments] = useState<AssignmentDto[]>([])
  const [team, setTeam] = useState<TeamMember[]>([])
  const [absences, setAbsences] = useState<AbsenceDto[]>([])
  const [selected, setSelected] = useState<AssignmentDto | null>(null)
  const [selectedAbsence, setSelectedAbsence] = useState<AbsenceDto | null>(null)
  const [reload, setReload] = useState(0)
  const [holidays, setHolidays] = useState<Map<string, string>>(new Map())
  const [preview, setPreview] = useState<{ id: string; period: Period } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const days = scheduleDays(start, weeks)
  const first = days[0]?.date as string
  const last = days.at(-1)?.date as string
  const cell = ZOOM[weeks]

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` refetches after planning an Einsatz.
  useEffect(() => {
    let current = true
    const range = scheduleDays(start, weeks)
    setProjects(null)
    const from = range[0]?.date as string
    const to = range.at(-1)?.date as string
    Promise.all([
      loadProjects(from, to),
      loadHolidays(range),
      api<AssignmentDto[]>('GET', `/api/v1/assignments?from=${from}&to=${to}`),
      api<AbsenceDto[]>('GET', `/api/v1/absences?from=${from}&to=${to}`),
    ])
      .then(([list, dates, planned, away]) => {
        if (!current) return
        setProjects(list)
        setHolidays(dates)
        setAssignments(planned)
        setAbsences(away)
      })
      .catch((err: ApiError) => current && setError(err.message))
    return () => {
      current = false
    }
  }, [start, weeks, reload])
  useEffect(() => {
    api<TeamMember[]>('GET', '/api/v1/team')
      .then(setTeam)
      .catch(() => undefined)
  }, [])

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

  const saveAssignment = async (a: AssignmentDto, period: Period) => {
    setSaving(a.id)
    setError(null)
    try {
      const saved = await api<AssignmentDto>('PATCH', `/api/v1/assignments/${a.id}`, period)
      setAssignments((all) => all.map((x) => (x.id === a.id ? saved : x)))
    } catch (err) {
      setError(`${a.user.displayName}: ${(err as ApiError).message}`)
    } finally {
      setSaving(null)
      setPreview(null)
    }
  }
  const removeAssignment = async (a: AssignmentDto) => {
    setError(null)
    try {
      await api('DELETE', `/api/v1/assignments/${a.id}`)
      setAssignments((all) => all.filter((x) => x.id !== a.id))
      setSelected(null)
    } catch (err) {
      setError((err as ApiError).message)
    }
  }
  const saveAbsence = async (a: AbsenceDto, period: Period) => {
    setSaving(a.id)
    setError(null)
    try {
      const saved = await api<AbsenceDto>('PATCH', `/api/v1/absences/${a.id}`, period)
      setAbsences((all) => all.map((x) => (x.id === a.id ? saved : x)))
    } catch (err) {
      setError(`${a.user.displayName}: ${(err as ApiError).message}`)
    } finally {
      setSaving(null)
      setPreview(null)
    }
  }
  const removeAbsence = async (a: AbsenceDto) => {
    setError(null)
    try {
      await api('DELETE', `/api/v1/absences/${a.id}`)
      setAbsences((all) => all.filter((x) => x.id !== a.id))
      setSelectedAbsence(null)
    } catch (err) {
      setError((err as ApiError).message)
    }
  }
  // Einsätze on a day the person is away: only a hint, like a double booking.
  const away = new Set(
    assignments
      .filter((a) =>
        absences.some(
          (x) => x.user.id === a.user.id && x.startDate <= a.endDate && a.startDate <= x.endDate,
        ),
      )
      .map((a) => a.id),
  )
  const twice = doubleBooked(
    assignments.map((a) => ({
      id: a.id,
      userId: a.user.id,
      startDate: a.startDate,
      endDate: a.endDate,
    })),
  )

  const projectRows = [...(projects ?? [])]
    .sort((a, b) => (a.startDate ?? first).localeCompare(b.startDate ?? first))
    .map((p) => {
      const label = [p.number, p.name].filter(Boolean).join(' ')
      const item: BarItem = {
        id: p.id,
        name: label,
        text: p.status?.label ?? '',
        color: p.status?.color ?? null,
        original: { startDate: p.startDate, endDate: p.endDate },
        project: p,
      }
      return { key: p.id, label, projectId: p.id as string | undefined, items: [item] }
    })
  const personRows = peopleRows(team, assignments, absences)
  const rowCount = grouping === 'projects' ? projectRows.length : personRows.length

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
        {canEdit ? ` ${t(grouping === 'projects' ? 'schedule.hint' : 'schedule.hint.people')}` : ''}
      </p>
      {grouping === 'people' && canEdit ? (
        <>
          <AssignmentForm team={team} onSaved={() => setReload((n) => n + 1)} />
          <AbsenceForm team={team} onSaved={() => setReload((n) => n + 1)} />
        </>
      ) : null}
      <FormError>{error}</FormError>
      {selected ? (
        <section className="panel stack" aria-live="polite">
          <p>
            <strong>{selected.user.displayName}</strong> ·{' '}
            {[selected.project.number, selected.project.name].filter(Boolean).join(' ')} ·{' '}
            {german(selected.startDate)} – {german(selected.endDate)}
            {selected.note ? ` · ${selected.note}` : ''}
            {twice.has(selected.id) ? ` · ${t('schedule.twice')}` : ''}
            {away.has(selected.id) ? ` · ${t('schedule.away')}` : ''}
          </p>
          <div className="schedule-nav">
            <Button
              type="button"
              width="natural"
              onClick={() =>
                navigate({ view: 'project', id: selected.project.id, section: 'overview' })
              }
            >
              {t('schedule.openProject')}
            </Button>
            {canEdit ? (
              <Button
                type="button"
                variant="secondary"
                width="natural"
                danger
                onClick={() => removeAssignment(selected)}
              >
                {t('schedule.remove')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" width="natural" onClick={() => setSelected(null)}>
              {t('schedule.close')}
            </Button>
          </div>
        </section>
      ) : null}
      {selectedAbsence ? (
        <section className="panel stack" aria-live="polite">
          <p>
            <strong>{selectedAbsence.user.displayName}</strong> · {absenceText(selectedAbsence)} ·{' '}
            {german(selectedAbsence.startDate)} – {german(selectedAbsence.endDate)}
            {selectedAbsence.note ? ` · ${selectedAbsence.note}` : ''}
          </p>
          <div className="schedule-nav">
            {canEdit ? (
              <Button
                type="button"
                variant="secondary"
                width="natural"
                danger
                onClick={() => removeAbsence(selectedAbsence)}
              >
                {t('schedule.absence.remove')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              width="natural"
              onClick={() => setSelectedAbsence(null)}
            >
              {t('schedule.close')}
            </Button>
          </div>
        </section>
      ) : null}
      {projects === null && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {projects !== null && !rowCount ? (
        <p className="muted">
          {t(grouping === 'projects' ? 'schedule.empty' : 'schedule.empty.people')}
        </p>
      ) : null}
      {projects !== null && rowCount ? (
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
          {(grouping === 'projects' ? projectRows : personRows).map((row) => {
            const bars = row.items.map((item) => ({
              id: item.id,
              name: item.name,
              text: item.text,
              color: item.color,
              original: item.original,
              warning: twice.has(item.id) || away.has(item.id),
              absence: 'absence' in item,
              save: (period: Period) =>
                'assignment' in item
                  ? saveAssignment(item.assignment, period)
                  : 'absence' in item
                    ? saveAbsence(item.absence, period)
                    : save(item.project, period),
              open: () =>
                'assignment' in item
                  ? setSelected(item.assignment)
                  : 'absence' in item
                    ? setSelectedAbsence(item.absence)
                    : navigate({ view: 'project', id: item.project.id, section: 'overview' }),
            }))
            // Lanes from the saved periods, so bars do not jump between lanes while dragging.
            const lanes = lanesOf(bars.map((b) => barOf(b.original, days) ?? { from: -1, to: -1 }))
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
                  {bars.map((b, i) => (
                    <ScheduleBar
                      key={b.id}
                      top={(lanes[i] ?? 0) * LANE}
                      name={b.name}
                      text={b.text}
                      color={b.color}
                      warning={b.warning}
                      absence={b.absence}
                      original={b.original}
                      period={preview?.id === b.id ? preview.period : b.original}
                      days={days}
                      cell={cell}
                      canEdit={canEdit && saving === null}
                      busy={saving === b.id}
                      onPreview={(period) => setPreview(period ? { id: b.id, period } : null)}
                      onSave={b.save}
                      onOpen={b.open}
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

type BarItem = {
  id: string
  /** Project number and name. */
  name: string
  /** Shown on the bar: project status, or the project name on an Einsatz. */
  text: string
  color: string | null
  original: Period
} & ({ project: ProjectSummary } | { assignment: AssignmentDto } | { absence: AbsenceDto })

/** The reason only for the office and the person themselves (kind is null otherwise). */
const absenceText = (a: AbsenceDto) =>
  (a.kind ? t(`schedule.absence.${a.kind}` as TextKey) : t('schedule.absence.away')) +
  (a.halfDay ? ` (${t('schedule.absence.half')})` : '')

/** Rows per person (everyone in the team, also without Einsätze, so they can be planned). */
function peopleRows(
  team: readonly TeamMember[],
  assignments: readonly AssignmentDto[],
  absences: readonly AbsenceDto[],
) {
  const people = new Map<string, { name: string; items: BarItem[] }>(
    team.map((m) => [m.id, { name: m.displayName, items: [] }]),
  )
  for (const a of assignments) {
    const row = people.get(a.user.id) ?? { name: a.user.displayName, items: [] }
    row.items.push({
      id: a.id,
      name: [a.project.number, a.project.name].filter(Boolean).join(' '),
      text: a.project.name,
      color: a.project.color,
      original: { startDate: a.startDate, endDate: a.endDate },
      assignment: a,
    })
    people.set(a.user.id, row)
  }
  for (const a of absences) {
    const row = people.get(a.user.id) ?? { name: a.user.displayName, items: [] }
    row.items.push({
      id: a.id,
      name: absenceText(a),
      text: absenceText(a),
      color: null,
      original: { startDate: a.startDate, endDate: a.endDate },
      absence: a,
    })
    people.set(a.user.id, row)
  }
  return [...people.entries()]
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, 'de'))
    .map(([key, row]) => ({ key, label: row.name, projectId: undefined, items: row.items }))
}

function ScheduleBar({
  name,
  text,
  color,
  warning,
  absence,
  original,
  period,
  days,
  cell,
  canEdit,
  busy,
  top,
  onPreview,
  onSave,
  onOpen,
}: {
  name: string
  text: string
  color: string | null
  warning: boolean
  absence: boolean
  original: Period
  period: Period
  days: readonly ScheduleDay[]
  cell: number
  canEdit: boolean
  busy: boolean
  top: number
  onPreview: (period: Period | null) => void
  onSave: (period: Period) => void
  onOpen: () => void
}) {
  const drag = useRef<{ x: number; mode: 'move' | 'end'; moved: boolean } | null>(null)
  const bar = barOf(period, days)
  if (!bar) return null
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

  const label = `${name}: ${german(period.startDate)} – ${german(period.endDate)}${
    warning ? `, ${t('schedule.warning')}` : ''
  }${canEdit ? `. ${t('schedule.keys')}` : ''}`
  return (
    <button
      type="button"
      className={[
        'schedule-bar',
        bar.cutStart ? 'cut-start' : '',
        bar.cutEnd ? 'cut-end' : '',
        canEdit ? 'editable' : '',
        warning ? 'twice' : '',
        absence ? 'absence' : '',
      ].join(' ')}
      style={{
        top: top + 4,
        left: bar.from * cell,
        width: (bar.to - bar.from + 1) * cell,
        borderLeftColor: color ?? undefined,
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
      <span className="schedule-bar-text">{text}</span>
      {canEdit && period.endDate && !bar.cutEnd ? (
        <span className="schedule-handle" data-handle="end" aria-hidden="true" />
      ) : null}
    </button>
  )
}

/** Einsatz planen: a person on a project for a period of days (Plantafel Stufe 2). */
function AssignmentForm({ team, onSaved }: { team: TeamMember[]; onSaved: () => void }) {
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  useEffect(() => {
    api<Page<ProjectSummary>>('GET', '/api/v1/projects?limit=100')
      .then((p) => setProjects(p.items))
      .catch(() => undefined)
  }, [])
  const form = useForm(
    (data) =>
      api<AssignmentDto>('POST', '/api/v1/assignments', {
        id: crypto.randomUUID(),
        userId: value(data, 'userId'),
        projectId: value(data, 'projectId'),
        startDate: value(data, 'startDate'),
        endDate: value(data, 'endDate'),
        halfDay: data.get('halfDay') === 'on',
        note: optional(data, 'note'),
      }),
    onSaved,
  )
  return (
    <details className="panel">
      <summary>{t('schedule.plan')}</summary>
      <form className="stack" onSubmit={form.onSubmit} noValidate>
        <div className="row">
          <SelectField
            label={t('schedule.person')}
            name="userId"
            options={[
              { value: '', label: t('schedule.choosePerson') },
              ...team.map((m) => ({ value: m.id, label: m.displayName })),
            ]}
            error={form.fieldErrors.userId}
          />
          <SelectField
            label={t('time.project')}
            name="projectId"
            options={[
              { value: '', label: t('time.chooseProject') },
              ...projects.map((p) => ({
                value: p.id,
                label: [p.number, p.name].filter(Boolean).join(' '),
              })),
            ]}
            error={form.fieldErrors.projectId}
          />
        </div>
        <div className="row">
          <Field
            label={t('schedule.from')}
            name="startDate"
            type="date"
            required
            defaultValue={today()}
            error={form.fieldErrors.startDate}
          />
          <Field
            label={t('schedule.to')}
            name="endDate"
            type="date"
            required
            defaultValue={today()}
            error={form.fieldErrors.endDate}
          />
        </div>
        <Field label={t('time.note')} name="note" error={form.fieldErrors.note} />
        <FormError>{form.error}</FormError>
        <Button type="submit" width="natural" disabled={form.busy}>
          {t('schedule.planSave')}
        </Button>
      </form>
    </details>
  )
}

/** Abwesenheit eintragen (Urlaub, Krank …): only the office (project.write). */
function AbsenceForm({ team, onSaved }: { team: TeamMember[]; onSaved: () => void }) {
  const form = useForm(
    (data) =>
      api<AbsenceDto>('POST', '/api/v1/absences', {
        id: crypto.randomUUID(),
        userId: value(data, 'userId'),
        kind: value(data, 'kind'),
        startDate: value(data, 'startDate'),
        endDate: value(data, 'endDate'),
        halfDay: data.get('halfDay') === 'on',
        note: optional(data, 'note'),
      }),
    onSaved,
  )
  return (
    <details className="panel">
      <summary>{t('schedule.absence.add')}</summary>
      <form className="stack" onSubmit={form.onSubmit} noValidate>
        <div className="row">
          <SelectField
            label={t('schedule.person')}
            name="userId"
            options={[
              { value: '', label: t('schedule.choosePerson') },
              ...team.map((m) => ({ value: m.id, label: m.displayName })),
            ]}
            error={form.fieldErrors.userId}
          />
          <SelectField
            label={t('schedule.absence.kind')}
            name="kind"
            options={ABSENCE_KINDS.map((k) => ({
              value: k,
              label: t(`schedule.absence.${k}` as TextKey),
            }))}
            error={form.fieldErrors.kind}
          />
        </div>
        <div className="row">
          <Field
            label={t('schedule.from')}
            name="startDate"
            type="date"
            required
            defaultValue={today()}
            error={form.fieldErrors.startDate}
          />
          <Field
            label={t('schedule.to')}
            name="endDate"
            type="date"
            required
            defaultValue={today()}
            error={form.fieldErrors.endDate}
          />
        </div>
        <label className="check">
          <input type="checkbox" name="halfDay" />
          {t('schedule.absence.halfDay')}
        </label>
        <FormError>{form.fieldErrors.halfDay}</FormError>
        <Field label={t('time.note')} name="note" error={form.fieldErrors.note} />
        <FormError>{form.error}</FormError>
        <Button type="submit" width="natural" disabled={form.busy}>
          {t('schedule.absence.save')}
        </Button>
      </form>
    </details>
  )
}

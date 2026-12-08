import type {
  AssignmentDto,
  Me,
  Page,
  ProjectSummary,
  TeamMember,
  TimeEntryDto,
  TimeEntryList,
  TimePosition,
} from '@easybau/schemas'
import { Button, Notice } from '@easybau/ui'
import { useCallback, useEffect, useId, useState } from 'react'
import { type ApiError, api, downloadFile, mutate } from '../api'
import { Field, FormError, optional, SelectField, useForm, value } from '../forms'
import { type TextKey, t, tf } from '../i18n'
import { addDays, mondayOf, weekdayOf } from '../schedule'
import { VacationPanel } from './vacation'

const today = () => new Date().toISOString().slice(0, 10)
const hours = (minutes: number) =>
  `${Math.trunc(minutes / 60)}:${String(Math.abs(minutes % 60)).padStart(2, '0')} h`
const positionLabel = (p: TimePosition) => [p.oz, p.shortText].filter(Boolean).join(' ')
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
const dayLabel = (iso: string) =>
  `${WEEKDAYS[weekdayOf(iso)]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.`

/**
 * Zeiterfassung (Phase 2): times are recorded afterwards per day (no clock). With time.team or
 * time.others for several people at once (Kolonne); the office approves and corrects by reversal.
 */
export function TimeScreen({ me }: { me: Me }) {
  const id = useId()
  const office = me.permissions.includes('time.others')
  const forOthers = office || me.permissions.includes('time.team')
  const [week, setWeek] = useState(() => mondayOf(today()))
  const [person, setPerson] = useState(office ? '' : me.user.id)
  const [list, setList] = useState<TimeEntryList | null>(null)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [team, setTeam] = useState<TeamMember[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const sunday = addDays(week, 6)
  const query = `from=${week}&to=${sunday}${person ? `&userId=${person}` : ''}`

  const load = useCallback(() => {
    api<TimeEntryList>('GET', `/api/v1/time-entries?${query}`)
      .then((l) => {
        setList(l)
        setSelected(new Set())
      })
      .catch((err: ApiError) => setError(err.message))
  }, [query])
  useEffect(load, [load])
  useEffect(() => {
    api<Page<ProjectSummary>>('GET', '/api/v1/projects?limit=100')
      .then((p) => setProjects(p.items))
      .catch(() => undefined)
    if (forOthers)
      api<TeamMember[]>('GET', '/api/v1/team')
        .then(setTeam)
        .catch(() => undefined)
  }, [forOthers])

  const act = async (run: () => Promise<unknown>) => {
    setError(null)
    try {
      await run()
      load()
    } catch (err) {
      setError((err as ApiError).message)
    }
  }
  const open = list?.items.filter((e) => !e.approvedAt) ?? []
  const days = [...new Set(list?.items.map((e) => e.workDate))].sort()
  const showPerson = forOthers && !person

  return (
    <section className="stack" aria-labelledby={`${id}-title`}>
      <h1 id={`${id}-title`}>{t('time.title')}</h1>
      <TimeForm
        me={me}
        projects={projects}
        team={forOthers ? team : []}
        listPath={`/api/v1/time-entries?${query}`}
        onSaved={(entries) => {
          const date = entries[0]?.workDate
          if (date && (date < week || date > sunday)) setWeek(mondayOf(date))
          else load()
        }}
      />

      <div className="schedule-tools">
        <div className="schedule-nav">
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => setWeek(addDays(week, -7))}
          >
            {t('time.prevWeek')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => setWeek(mondayOf(today()))}
          >
            {t('time.thisWeek')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => setWeek(addDays(week, 7))}
          >
            {t('time.nextWeek')}
          </Button>
        </div>
        {forOthers ? (
          <SelectField
            label={t('time.person')}
            name="person"
            value={person}
            onChange={setPerson}
            options={[
              ...(office ? [{ value: '', label: t('time.everyone') }] : []),
              { value: me.user.id, label: t('time.me') },
              ...team
                .filter((p) => p.id !== me.user.id)
                .map((p) => ({ value: p.id, label: p.displayName })),
            ]}
          />
        ) : null}
      </div>
      <h2>
        {tf('time.weekOf', { from: dayLabel(week), to: dayLabel(sunday) })}
        {list ? ` · ${hours(netMinutes(list.items))}` : ''}
      </h2>
      <FormError>{error}</FormError>

      {office && list?.items.length ? (
        <div className="schedule-nav">
          <Button
            type="button"
            width="natural"
            disabled={!open.length}
            onClick={() =>
              act(() =>
                api('POST', '/api/v1/time-entries/approve', {
                  ids: selected.size ? [...selected] : open.map((e) => e.id),
                }),
              )
            }
          >
            {selected.size
              ? tf('time.approveSelected', { n: String(selected.size) })
              : tf('time.approveAll', { n: String(open.length) })}
          </Button>
          <Button
            type="button"
            variant="secondary"
            width="natural"
            onClick={() => act(() => downloadFile(`/api/v1/time-entries/export.csv?${query}`))}
          >
            {t('time.export')}
          </Button>
        </div>
      ) : null}

      {list === null && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {list && !list.items.length ? <p className="muted">{t('time.empty')}</p> : null}
      {days.map((date) => {
        const entries = list?.items.filter((e) => e.workDate === date) ?? []
        const totals = list?.days.filter((d) => d.workDate === date) ?? []
        return (
          <section key={date} className="panel" aria-labelledby={`${id}-${date}`}>
            <h3 id={`${id}-${date}`}>
              {dayLabel(date)} · {hours(totals.reduce((s, d) => s + d.workedMinutes, 0))}
            </h3>
            {totals
              .filter((d) => d.hints.length)
              .map((d) => (
                <Notice key={d.userId} tone="warning">
                  {showPerson
                    ? `${entries.find((e) => e.user.id === d.userId)?.user.displayName}: `
                    : ''}
                  {d.hints.map((h) => t(`time.hint.${h}` as TextKey)).join(' ')}
                </Notice>
              ))}
            <ul className="list">
              {entries.map((e) => (
                <EntryRow
                  key={e.id}
                  entry={e}
                  showPerson={showPerson}
                  office={office}
                  selected={selected.has(e.id)}
                  onSelect={(on) =>
                    setSelected((s) => {
                      const next = new Set(s)
                      if (on) next.add(e.id)
                      else next.delete(e.id)
                      return next
                    })
                  }
                  onDelete={() => act(() => api('DELETE', `/api/v1/time-entries/${e.id}`))}
                  onReverse={() =>
                    window.confirm(t('time.reverseConfirm')) &&
                    act(() => api('POST', `/api/v1/time-entries/${e.id}/reverse`, {}))
                  }
                />
              ))}
            </ul>
          </section>
        )
      })}
      <VacationPanel me={me} />
    </section>
  )
}

/** Sum of the week; a reversal counts negatively. */
const netMinutes = (items: readonly TimeEntryDto[]) =>
  items.reduce((s, e) => s + (e.reversesEntryId ? -e.minutes : e.minutes), 0)

function EntryRow({
  entry: e,
  showPerson,
  office,
  selected,
  onSelect,
  onDelete,
  onReverse,
}: {
  entry: TimeEntryDto
  showPerson: boolean
  office: boolean
  selected: boolean
  onSelect: (on: boolean) => void
  onDelete: () => void
  onReverse: () => void
}) {
  const status = e.reversesEntryId
    ? t('time.status.reversal')
    : e.reversed
      ? t('time.status.reversed')
      : e.approvedAt
        ? t('time.status.approved')
        : t('time.status.open')
  return (
    <li className={`time-entry${e.reversed || e.reversesEntryId ? ' is-cancelled' : ''}`}>
      {office && !e.approvedAt ? (
        <label className="check">
          <input
            type="checkbox"
            checked={selected}
            onChange={(ev) => onSelect(ev.target.checked)}
          />
          <span className="visually-hidden">{t('time.select')}</span>
        </label>
      ) : null}
      <div className="time-entry-main">
        <strong className="tabular">
          {e.start}–{e.end} · {hours(e.reversesEntryId ? -e.minutes : e.minutes)}
        </strong>
        <span>
          {showPerson ? `${e.user.displayName} · ` : ''}
          {[e.project.number, e.project.name].filter(Boolean).join(' ')}
          {e.position ? ` · ${positionLabel(e.position)}` : ''}
        </span>
        <span className="muted">
          {[e.breakMinutes ? tf('time.pause', { n: String(e.breakMinutes) }) : null, e.note, status]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {e.canDelete ? (
        <Button type="button" variant="ghost" width="natural" size="small" onClick={onDelete}>
          {t('time.delete')}
        </Button>
      ) : null}
      {office && e.approvedAt && !e.reversed && !e.reversesEntryId ? (
        <Button type="button" variant="ghost" width="natural" size="small" onClick={onReverse}>
          {t('time.reverse')}
        </Button>
      ) : null}
    </li>
  )
}

function TimeForm({
  me,
  projects,
  team,
  listPath,
  onSaved,
}: {
  me: Me
  projects: ProjectSummary[]
  team: TeamMember[]
  /** Cached week list that shows an entry saved offline right away. */
  listPath: string
  onSaved: (entries: TimeEntryDto[]) => void
}) {
  const id = useId()
  const [people, setPeople] = useState<Set<string>>(() => new Set([me.user.id]))
  const [workDate, setWorkDate] = useState(today)
  const [projectId, setProjectId] = useState('')
  // Plantafel: the own Einsatz of the day suggests the project.
  useEffect(() => {
    api<AssignmentDto[]>('GET', `/api/v1/assignments?from=${workDate}&to=${workDate}`)
      .then((list) => {
        const own = list.find((a) => a.user.id === me.user.id)
        if (own) setProjectId(own.project.id)
      })
      .catch(() => undefined)
  }, [workDate, me.user.id])
  // Nachkalkulation je Position: positions of the finalized contract, optional.
  const [positions, setPositions] = useState<TimePosition[]>([])
  useEffect(() => {
    setPositions([])
    if (!projectId) return
    api<TimePosition[]>('GET', `/api/v1/projects/${projectId}/time-positions`)
      .then(setPositions)
      .catch(() => undefined)
  }, [projectId])
  const form = useForm(async (data) => {
    const body = {
      id: crypto.randomUUID(),
      userIds: team.length ? [...people] : undefined,
      projectId: value(data, 'projectId'),
      workDate: value(data, 'workDate'),
      start: value(data, 'start'),
      end: value(data, 'end'),
      breakMinutes: Number(value(data, 'breakMinutes') || 0),
      note: optional(data, 'note') ?? null,
      documentItemId: optional(data, 'documentItemId'),
    }
    const project = projects.find((p) => p.id === body.projectId)
    const names = new Map([
      [me.user.id, me.user.displayName],
      ...team.map((p) => [p.id, p.displayName] as const),
    ])
    const [h1 = 0, m1 = 0] = body.start.split(':').map(Number)
    const [h2 = 0, m2 = 0] = body.end.split(':').map(Number)
    // Offline: shown at once from the outbox, sent when the network is back (ADR 0010).
    const optimistic: TimeEntryDto[] = [...(team.length ? people : [me.user.id])].map(
      (userId, n) => ({
        id: n === 0 ? body.id : crypto.randomUUID(),
        user: { id: userId, displayName: names.get(userId) ?? '' },
        project: { id: body.projectId, number: project?.number ?? null, name: project?.name ?? '' },
        workDate: body.workDate,
        start: body.start,
        end: body.end,
        breakMinutes: body.breakMinutes,
        minutes: h2 * 60 + m2 - (h1 * 60 + m1) - body.breakMinutes,
        note: body.note,
        position: positions.find((p) => p.id === body.documentItemId) ?? null,
        approvedAt: null,
        reversesEntryId: null,
        reversed: false,
        canDelete: false,
      }),
    )
    const { data: entries } = await mutate<TimeEntryDto[]>({
      method: 'POST',
      path: '/api/v1/time-entries',
      json: { ...body, id: people.size === 1 || !team.length ? body.id : undefined },
      resource: `/api/v1/time-entries/${body.id}`,
      label: `${t('time.title')} ${body.workDate}`,
      optimistic: () => optimistic,
      alsoUpdate: [
        {
          resource: listPath,
          apply: (current) => {
            const list = current as TimeEntryList
            const days = [...list.days]
            for (const e of optimistic) {
              const i = days.findIndex((d) => d.userId === e.user.id && d.workDate === e.workDate)
              const day = days[i]
              if (day) days[i] = { ...day, workedMinutes: day.workedMinutes + e.minutes }
              else
                days.push({
                  userId: e.user.id,
                  workDate: e.workDate,
                  workedMinutes: e.minutes,
                  breakMinutes: e.breakMinutes,
                  hints: [],
                })
            }
            return { ...list, items: [...list.items, ...optimistic], days }
          },
        },
      ],
    })
    return entries
  }, onSaved)
  return (
    <details className="panel" open>
      <summary>{t('time.add')}</summary>
      <form
        className="stack"
        onSubmit={form.onSubmit}
        onChange={(e) => {
          const target = e.target as unknown as HTMLInputElement
          if (target.name === 'workDate' && target.value) setWorkDate(target.value)
        }}
        noValidate
      >
        <div className="row">
          <Field
            label={t('time.date')}
            name="workDate"
            type="date"
            required
            defaultValue={today()}
            error={form.fieldErrors.workDate}
          />
          <SelectField
            label={t('time.project')}
            name="projectId"
            value={projectId}
            onChange={setProjectId}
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
            label={t('time.start')}
            name="start"
            type="time"
            required
            defaultValue="07:00"
            error={form.fieldErrors.start}
          />
          <Field
            label={t('time.end')}
            name="end"
            type="time"
            required
            defaultValue="16:00"
            error={form.fieldErrors.end}
          />
          <Field
            label={t('time.break')}
            name="breakMinutes"
            type="number"
            inputMode="numeric"
            defaultValue="45"
            error={form.fieldErrors.breakMinutes}
          />
        </div>
        {positions.length ? (
          <SelectField
            label={t('time.position')}
            name="documentItemId"
            options={[
              { value: '', label: t('time.noPosition') },
              ...positions.map((p) => ({ value: p.id, label: positionLabel(p) })),
            ]}
            error={form.fieldErrors.documentItemId}
          />
        ) : null}
        <Field label={t('time.note')} name="note" error={form.fieldErrors.note} />
        {team.length ? (
          <fieldset className="time-people">
            <legend>{t('time.for')}</legend>
            {[
              { id: me.user.id, displayName: t('time.me') },
              ...team.filter((p) => p.id !== me.user.id),
            ].map((p) => (
              <label key={p.id} className="check">
                <input
                  type="checkbox"
                  name={`${id}-people`}
                  checked={people.has(p.id)}
                  onChange={(e) =>
                    setPeople((s) => {
                      const next = new Set(s)
                      if (e.target.checked) next.add(p.id)
                      else next.delete(p.id)
                      return next
                    })
                  }
                />
                <span>{p.displayName}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <FormError>{form.error}</FormError>
        <Button type="submit" width="natural" disabled={form.busy || !people.size}>
          {t('time.save')}
        </Button>
      </form>
    </details>
  )
}

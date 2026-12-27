import { type DefectStep, defectNumber, defectStep } from '@easybau/domain'
import type {
  ContactSummary,
  DefectDetail,
  DefectList,
  DefectSummary,
  Me,
  Page,
  ProjectDetail,
} from '@easybau/schemas'
import { Button, buttonClass } from '@easybau/ui'
import { Fragment, useCallback, useEffect, useId, useState } from 'react'
import { ApiError, api, mutate } from '../api'
import { formatDateTime } from '../format'
import { Field, FormError, TextArea, useForm, value } from '../forms'
import { type TextKey, t, tf } from '../i18n'
import { useOnline } from '../offline/client'
import { PhotoPanel } from '../photos'
import type { Navigate } from '../router'

const listPath = (projectId: string) => `/api/v1/projects/${projectId}/defects`
const defectPath = (id: string) => `/api/v1/defects/${id}`
const CHIP: Record<DefectStep, string> = { open: 'pay-open', fixed: 'sent', done: 'accepted' }

const localToday = () => {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

/** Checked here, because offline no server answers; marks the field like an error of the server. */
const titleMissing = () =>
  new ApiError(400, t('def.titleMissing'), { title: t('def.titleMissing') })

/** M-007; the number comes from the server, so offline it follows with the transfer. */
const numberOf = (d: Pick<DefectSummary, 'number'>) =>
  d.number === null ? t('def.numberLater') : defectNumber(d.number)

type Assignee = DefectSummary['assignee']
const assigneeKey = (a: Assignee) => (a ? `${a.kind}:${a.id}` : '')
const assigneeFields = (a: Assignee) => ({
  assigneeUserId: a?.kind === 'user' ? a.id : null,
  assigneeContactId: a?.kind === 'contact' ? a.id : null,
})

/** Contacts for Nachunternehmer: only with the right to see them, and never offline (ADR 0010). */
function useContacts(me: Me): ContactSummary[] {
  const [contacts, setContacts] = useState<ContactSummary[]>([])
  const online = useOnline()
  const allowed = online && me.permissions.includes('contacts.read')
  useEffect(() => {
    if (!allowed) return
    const load = async () => {
      const all: ContactSummary[] = []
      let cursor: string | null = null
      do {
        const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        const page: Page<ContactSummary> = await api('GET', `/api/v1/contacts?limit=100${query}`)
        all.push(...page.items)
        cursor = page.nextCursor
      } while (cursor)
      setContacts(all)
    }
    load().catch(() => undefined)
  }, [allowed])
  return contacts
}

/** Zuständig: project team, Nachunternehmer from the contacts, and always the current one. */
function AssigneeSelect({
  members,
  contacts,
  selected,
  onChange,
}: {
  members: ProjectDetail['members']
  contacts: ContactSummary[]
  selected: Assignee
  onChange: (assignee: Assignee) => void
}) {
  const id = useId()
  const people: NonNullable<Assignee>[] = members.map((m) => ({
    kind: 'user',
    id: m.id,
    name: m.displayName,
  }))
  const companies: NonNullable<Assignee>[] = contacts.map((c) => ({
    kind: 'contact',
    id: c.id,
    name: c.displayName,
  }))
  const known = [...people, ...companies]
  const current =
    selected && !known.some((a) => assigneeKey(a) === assigneeKey(selected)) ? selected : null
  const options = (list: NonNullable<Assignee>[]) =>
    list.map((a) => (
      <option key={assigneeKey(a)} value={assigneeKey(a)}>
        {a.name}
      </option>
    ))
  return (
    <div className="field">
      <label htmlFor={id}>{t('def.assignee')}</label>
      <select
        id={id}
        className="select"
        value={assigneeKey(selected)}
        onChange={(e) =>
          onChange(
            [...known, ...(current ? [current] : [])].find(
              (a) => assigneeKey(a) === e.target.value,
            ) ?? null,
          )
        }
      >
        <option value="">{t('def.nobody')}</option>
        {current ? options([current]) : null}
        {people.length ? <optgroup label={t('def.team')}>{options(people)}</optgroup> : null}
        {companies.length ? (
          <optgroup label={t('def.contacts')}>{options(companies)}</optgroup>
        ) : null}
      </select>
    </div>
  )
}

function StatusChip({ defect }: { defect: Pick<DefectSummary, 'status' | 'dueOn'> }) {
  const overdue = defect.status !== 'done' && defect.dueOn !== null && defect.dueOn < localToday()
  return (
    <span className="status-chips">
      <span className={`chip chip--${CHIP[defect.status]}`}>
        {t(`def.status.${defect.status}` as TextKey)}
      </span>
      {overdue ? <span className="chip chip--pay-overdue">{t('def.overdue')}</span> : null}
    </span>
  )
}

/** Mängelliste of a project; works offline (ADR 0010). */
export function ProjectDefects({
  me,
  project,
  navigate,
}: {
  me: Me
  project: ProjectDetail
  navigate: Navigate
}) {
  const [list, setList] = useState<DefectList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [assignee, setAssignee] = useState('')
  const online = useOnline()
  const filterId = useId()
  const canWrite = me.permissions.includes('report.write') && !project.archived

  const load = useCallback(() => {
    api<DefectList>('GET', listPath(project.id))
      .then(setList)
      .catch((err: ApiError) => setError(err.message))
  }, [project.id])
  useEffect(load, [load])

  const all = list?.items ?? []
  const assignees = [
    ...new Map(all.flatMap((d) => (d.assignee ? [[assigneeKey(d.assignee), d.assignee]] : []))),
  ] as [string, NonNullable<Assignee>][]
  const shown = all.filter(
    (d) => (showDone || d.status !== 'done') && (!assignee || assigneeKey(d.assignee) === assignee),
  )
  const pdf = new URLSearchParams({ open: String(!showDone) })
  const [kind, assigneeId] = assignee.split(':')
  if (assigneeId) pdf.set(kind === 'user' ? 'userId' : 'contactId', assigneeId)

  return (
    <div>
      <div className="section-head">
        <h2>{t('def.title')}</h2>
        {canWrite && !creating ? (
          <Button type="button" variant="primary" onClick={() => setCreating(true)}>
            {t('def.new')}
          </Button>
        ) : null}
      </div>
      {creating ? (
        <DefectForm
          me={me}
          project={project}
          twoStep={list?.twoStep ?? true}
          onCancel={() => setCreating(false)}
          onSaved={(photoError) => {
            setCreating(false)
            setError(photoError && tf('def.photoFailed', { reason: photoError }))
            load()
          }}
        />
      ) : null}
      <FormError>{error}</FormError>
      {!list && !error ? <p className="muted">{t('common.loading')}</p> : null}
      {all.length ? (
        <div className="button-row defect-filters">
          {assignees.length ? (
            <div className="field">
              <label htmlFor={filterId}>{t('def.assignee')}</label>
              <select
                id={filterId}
                className="select"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              >
                <option value="">{t('def.all')}</option>
                {assignees.map(([key, a]) => (
                  <option key={key} value={key}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={showDone}
              onChange={(e) => setShowDone(e.target.checked)}
            />
            <span>{t('def.showDone')}</span>
          </label>
          {online ? (
            <a
              className={buttonClass({ variant: 'ghost', width: 'natural' })}
              href={`${listPath(project.id)}/pdf?${pdf}`}
              target="_blank"
              rel="noopener"
            >
              {t('def.pdf')}
            </a>
          ) : null}
        </div>
      ) : null}
      {list && !shown.length ? (
        <p className="muted">{t(all.length ? 'def.noneOpen' : 'def.empty')}</p>
      ) : null}
      {shown.length ? (
        <ul className="list">
          {shown.map((d) => (
            <li key={d.id} className="list-link">
              <a
                href={`/maengel/${d.id}`}
                onClick={(e) => {
                  e.preventDefault()
                  navigate({ view: 'defect', id: d.id })
                }}
              >
                <span className="doc-line">
                  <strong>
                    {numberOf(d)} · {d.title}
                  </strong>
                  <StatusChip defect={d} />
                </span>
                <span className="muted">
                  {[
                    d.location,
                    d.assignee?.name,
                    d.dueOn ? tf('def.until', { date: formatDateTime(d.dueOn, 'date') }) : '',
                    d.photoCount
                      ? `${d.photoCount} ${d.photoCount === 1 ? t('d.photo') : t('d.photos')}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** Mangel erfassen: the id is made on the device, photos follow in the same order. */
function DefectForm({
  me,
  project,
  twoStep,
  onSaved,
  onCancel,
}: {
  me: Me
  project: ProjectDetail
  twoStep: boolean
  /** Stored; a photo the server refused is reported, not a reason to keep the form open. */
  onSaved: (photoError: string | null) => void
  onCancel: () => void
}) {
  const contacts = useContacts(me)
  const [assignee, setAssignee] = useState<Assignee>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const form = useForm(async (data) => {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const fields = {
      title: value(data, 'title'),
      location: value(data, 'location') || null,
      description: value(data, 'description') || null,
      dueOn: value(data, 'dueOn') || null,
    }
    if (!fields.title) throw titleMissing()
    const summary: DefectSummary = {
      id,
      projectId: project.id,
      number: null,
      title: fields.title,
      location: fields.location,
      status: 'open',
      dueOn: fields.dueOn,
      assignee,
      photoCount: photos.length,
      createdBy: { id: me.user.id, displayName: me.user.displayName },
      createdAt: now,
      updatedAt: now,
    }
    await mutate<DefectDetail>({
      method: 'POST',
      path: listPath(project.id),
      json: { id, ...fields, ...assigneeFields(assignee) },
      resource: defectPath(id),
      label: `${t('def.one')}: ${fields.title}`,
      optimistic: () => ({
        ...summary,
        photoCount: 0,
        twoStep,
        project: { id: project.id, number: project.number, name: project.name },
        description: fields.description,
        note: null,
        photos: [],
        fixed: null,
        done: null,
        sourceReport: null,
      }),
      alsoUpdate: [
        {
          resource: listPath(project.id),
          apply: (list) => ({
            ...(list as DefectList),
            items: [summary, ...(list as DefectList).items],
          }),
        },
      ],
    })
    let photoError: string | null = null
    for (const file of photos) {
      const filename = file.name || 'Foto.jpg'
      await mutate<DefectDetail>({
        method: 'POST',
        path: `${defectPath(id)}/photos/upload?${new URLSearchParams({ filename })}`,
        blob: file,
        resource: defectPath(id),
        label: `${t('d.photo')}: ${filename}`,
        optimistic: (current) => {
          const base = current as DefectDetail
          return {
            ...base,
            photoCount: base.photoCount + 1,
            photos: [
              ...base.photos,
              { fileId: `local-${crypto.randomUUID()}`, filename, pending: true },
            ],
          }
        },
        alsoUpdate: [{ resource: listPath(project.id), apply: (list) => list }],
      }).catch((err: ApiError) => {
        photoError = err.message
      })
    }
    return photoError
  }, onSaved)
  return (
    <form className="panel" onSubmit={form.onSubmit} noValidate>
      <h3>{t('def.new')}</h3>
      <FormError>{form.error}</FormError>
      <Field label={t('def.what')} name="title" required error={form.fieldErrors.title} />
      <Field
        label={t('def.location')}
        name="location"
        hint={t('def.locationHint')}
        error={form.fieldErrors.location}
      />
      <TextArea
        label={t('def.description')}
        name="description"
        error={form.fieldErrors.description}
      />
      <div className="row">
        <AssigneeSelect
          members={project.members}
          contacts={contacts}
          selected={assignee}
          onChange={setAssignee}
        />
        <Field label={t('def.dueOn')} name="dueOn" type="date" error={form.fieldErrors.dueOn} />
      </div>
      <label
        className={buttonClass({ variant: 'ghost', width: 'natural', className: 'file-button' })}
      >
        {photos.length ? tf('def.photosChosen', { n: String(photos.length) }) : t('d.photo.add')}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          className="visually-hidden"
          onChange={(e) => {
            setPhotos([...photos, ...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
      </label>
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={form.busy}>
          {t('def.save')}
        </Button>
        <Button type="button" variant="ghost" width="natural" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}

/** One Mangel: details, photos and the way to „erledigt“. */
export function DefectScreen({ me, id, navigate }: { me: Me; id: string; navigate: Navigate }) {
  const [defect, setDefect] = useState<DefectDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const online = useOnline()
  const noteId = useId()
  useEffect(() => {
    api<DefectDetail>('GET', defectPath(id))
      .then(setDefect)
      .catch((err: ApiError) => setError(err.message))
  }, [id])
  if (!defect) {
    return error ? <FormError>{error}</FormError> : <p className="muted">{t('common.loading')}</p>
  }
  const canWrite = me.permissions.includes('report.write')
  const canReview = me.permissions.includes('project.write')
  const steps = (['fixed', 'done', 'open'] as const).filter(
    (to) =>
      to !== defect.status &&
      defectStep({ from: defect.status, to, twoStep: defect.twoStep, canReview }) === to,
  )
  const back = () => navigate({ view: 'project', id: defect.project.id, section: 'defects' })
  const patchList = (patch: Partial<DefectSummary>) => [
    {
      resource: listPath(defect.project.id),
      apply: (list: unknown) => ({
        ...(list as DefectList),
        items: (list as DefectList).items.map((d) => (d.id === id ? { ...d, ...patch } : d)),
      }),
    },
  ]
  const setStatus = async (status: DefectStep) => {
    setBusy(true)
    setError(null)
    const by = { at: new Date().toISOString(), by: me.user.displayName }
    try {
      const result = await mutate<DefectDetail>({
        method: 'POST',
        path: `${defectPath(id)}/status`,
        json: { status, note: note.trim() || null },
        resource: defectPath(id),
        label: `${numberOf(defect)}: ${t(`def.status.${status}` as TextKey)}`,
        optimistic: (current) => ({
          ...(current ?? defect),
          status,
          note: note.trim() || (current ?? defect).note,
          fixed: status === 'fixed' ? by : status === 'open' ? null : (current ?? defect).fixed,
          done: status === 'done' ? by : null,
        }),
        alsoUpdate: patchList({ status }),
      })
      setDefect(result.data)
      setNote('')
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!window.confirm(t('def.deleteConfirm'))) return
    try {
      await api('DELETE', defectPath(id))
      back()
    } catch (err) {
      setError((err as ApiError).message)
    }
  }
  const facts: [TextKey, string | null][] = [
    ['def.location', defect.location],
    ['def.assignee', defect.assignee?.name ?? null],
    ['def.dueOn', defect.dueOn ? formatDateTime(defect.dueOn, 'date') : null],
    [
      'def.recorded',
      [defect.createdBy?.displayName, formatDateTime(defect.createdAt)].filter(Boolean).join(', '),
    ],
    [
      'def.fixedBy',
      defect.fixed
        ? [defect.fixed.by, formatDateTime(defect.fixed.at)].filter(Boolean).join(', ')
        : null,
    ],
    [
      'def.doneBy',
      defect.done
        ? [defect.done.by, formatDateTime(defect.done.at)].filter(Boolean).join(', ')
        : null,
    ],
    ['def.note', defect.note],
  ]
  return (
    <section className="site" aria-labelledby="defect-title">
      <a
        className="back"
        href={`/projekte/${defect.project.id}/maengel`}
        onClick={(e) => {
          e.preventDefault()
          back()
        }}
      >
        ← {defect.project.number ? `${defect.project.number} · ` : ''}
        {defect.project.name}
      </a>
      <div className="section-head">
        <h1 id="defect-title">
          <span className="muted">{numberOf(defect)} · </span>
          {defect.title}
        </h1>
        <span className="doc-line">
          <StatusChip defect={defect} />
        </span>
      </div>
      <FormError>{error}</FormError>
      {editing ? (
        <DefectEdit
          me={me}
          defect={defect}
          patchList={patchList}
          onSaved={(next) => {
            setDefect(next)
            setEditing(false)
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="panel">
          <dl className="facts">
            {facts.map(([label, text]) =>
              text ? (
                <Fragment key={label}>
                  <dt>{t(label)}</dt>
                  <dd>{text}</dd>
                </Fragment>
              ) : null,
            )}
          </dl>
          {defect.description ? <p className="pre">{defect.description}</p> : null}
          {defect.sourceReport ? (
            <p>
              <a
                href={`/berichte/${defect.sourceReport.id}`}
                onClick={(e) => {
                  e.preventDefault()
                  navigate({ view: 'report', id: defect.sourceReport?.id as string })
                }}
              >
                {tf('def.fromReport', { report: defect.sourceReport.label })}
              </a>
            </p>
          ) : null}
          <div className="button-row">
            {canWrite && defect.status !== 'done' ? (
              <Button type="button" variant="ghost" onClick={() => setEditing(true)}>
                {t('common.edit')}
              </Button>
            ) : null}
            {canWrite &&
            online &&
            defect.status === 'open' &&
            (canReview || defect.createdBy?.id === me.user.id) ? (
              <Button type="button" variant="ghost" danger onClick={remove}>
                {t('common.delete')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      <PhotoPanel
        record={defect}
        resource={defectPath(id)}
        views={[listPath(defect.project.id)]}
        editable={canWrite}
        removable={defect.status !== 'done'}
        apply={({ data }) => setDefect(data)}
        setError={setError}
      />
      {canWrite && steps.length ? (
        <div className="panel">
          <h2>{t('def.next')}</h2>
          <div className="field">
            <label htmlFor={noteId}>{t('def.noteInput')}</label>
            <textarea
              id={noteId}
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <div className="button-row">
            {steps.map((to, index) => (
              <Button
                key={to}
                type="button"
                variant={index === 0 && to !== 'open' ? 'primary' : 'ghost'}
                disabled={busy}
                onClick={() => setStatus(to)}
              >
                {t(`def.to.${to}` as TextKey)}
              </Button>
            ))}
          </div>
          {defect.twoStep && !canReview ? <p className="hint">{t('def.twoStepHint')}</p> : null}
        </div>
      ) : null}
    </section>
  )
}

/** Only changed fields are sent, so a phone that was offline does not undo what the office changed. */
function DefectEdit({
  me,
  defect,
  patchList,
  onSaved,
  onCancel,
}: {
  me: Me
  defect: DefectDetail
  patchList: (
    patch: Partial<DefectSummary>,
  ) => { resource: string; apply: (current: unknown) => unknown }[]
  onSaved: (defect: DefectDetail) => void
  onCancel: () => void
}) {
  const [members, setMembers] = useState<ProjectDetail['members']>([])
  const contacts = useContacts(me)
  const [assignee, setAssignee] = useState<Assignee>(defect.assignee)
  useEffect(() => {
    api<ProjectDetail>('GET', `/api/v1/projects/${defect.project.id}`)
      .then((p) => setMembers(p.members))
      .catch(() => undefined)
  }, [defect.project.id])
  const form = useForm(async (data) => {
    const next = {
      title: value(data, 'title'),
      location: value(data, 'location') || null,
      description: value(data, 'description') || null,
      dueOn: value(data, 'dueOn') || null,
    }
    if (!next.title) throw titleMissing()
    const changed: Record<string, string | null> = Object.fromEntries(
      Object.entries(next).filter(([key, v]) => v !== defect[key as keyof typeof next]),
    )
    const reassigned = assigneeKey(assignee) !== assigneeKey(defect.assignee)
    if (!Object.keys(changed).length && !reassigned) return defect
    const result = await mutate<DefectDetail>({
      method: 'PATCH',
      path: defectPath(defect.id),
      json: { ...changed, ...(reassigned ? assigneeFields(assignee) : {}) },
      resource: defectPath(defect.id),
      label: `${numberOf(defect)}: ${next.title}`,
      optimistic: (current) => ({ ...(current ?? defect), ...changed, assignee }) as DefectDetail,
      alsoUpdate: patchList({
        title: next.title,
        location: next.location,
        dueOn: next.dueOn,
        assignee,
      }),
    })
    return result.data
  }, onSaved)
  return (
    <form className="panel" onSubmit={form.onSubmit} noValidate>
      <FormError>{form.error}</FormError>
      <Field
        label={t('def.what')}
        name="title"
        required
        defaultValue={defect.title}
        error={form.fieldErrors.title}
      />
      <Field
        label={t('def.location')}
        name="location"
        defaultValue={defect.location ?? ''}
        error={form.fieldErrors.location}
      />
      <TextArea
        label={t('def.description')}
        name="description"
        defaultValue={defect.description}
        error={form.fieldErrors.description}
      />
      <div className="row">
        <AssigneeSelect
          members={members}
          contacts={contacts}
          selected={assignee}
          onChange={setAssignee}
        />
        <Field
          label={t('def.dueOn')}
          name="dueOn"
          type="date"
          defaultValue={defect.dueOn ?? ''}
          error={form.fieldErrors.dueOn}
        />
      </div>
      <div className="button-row">
        <Button type="submit" variant="primary" disabled={form.busy}>
          {t('common.save')}
        </Button>
        <Button type="button" variant="ghost" width="natural" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}

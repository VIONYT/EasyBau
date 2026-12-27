import { withTenant } from '@easybau/db'
import type { DefectDetail, DefectList, NotificationList } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Mängelliste: erfassen (auch vom Gerät mit eigener ID), zuständig Team oder Nachunternehmer,
 * ein- oder zweistufig abschließen, Fotos, PDF, Übernahme aus dem Abnahmeprotokoll, RLS.
 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
)

describe.skipIf(!process.env.DATABASE_URL)('Mängelliste (integration)', () => {
  let h: Harness
  let office: Client
  let worker: Client
  let workerId: string
  let project: string
  let subcontractor: string

  const kindsOf = async (client: Client) =>
    ((await client.get('/api/v1/notifications')).json() as NotificationList).items.map(
      (n) => n.kind,
    )
  const create = async (client: Client, body: Record<string, unknown>) => {
    const res = await client.post(`/api/v1/projects/${project}/defects`, body)
    expect(res.statusCode, res.body).toBe(201)
    return res.json() as DefectDetail
  }
  const setTwoStep = async (defectTwoStep: boolean) => {
    const current = (await office.get('/api/v1/settings/documents')).json()
    const res = await office.put('/api/v1/settings/documents', { ...current, defectTwoStep })
    expect(res.statusCode, res.body).toBe(200)
  }

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    h.clock.now = Date.parse('2026-12-28T10:00:00Z')
    office = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Mangelfrei Bau GmbH' },
      admin: {
        email: 'buero@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Büro',
      },
    })
    const invite = await office.post('/api/v1/invitations', {
      email: 'monteur@example.test',
      roleKey: 'team_member',
    })
    worker = new Client(h.app)
    const accepted = await worker.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName: 'Monteur',
      password: 'monteur-passwort-1',
    })
    workerId = accepted.json().me.user.id
    subcontractor = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Fenster Schmidt GmbH',
      })
    ).json().id
    project = (await office.post('/api/v1/projects', { name: 'Neubau Ahornweg' })).json().id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('assigns only people of the project team and notifies them', async () => {
    // Recorded offline while the person left the team: the defect is kept, without assignee.
    const orphan = await create(office, { title: 'Putzriss', assigneeUserId: workerId })
    expect(orphan.assignee).toBeNull()
    const strict = await office.patch(`/api/v1/defects/${orphan.id}`, { assigneeUserId: workerId })
    expect(strict.statusCode).toBe(400)
    expect(strict.json().errors.assigneeUserId).toContain('Projektteam')
    expect((await office.delete(`/api/v1/defects/${orphan.id}`)).statusCode).toBe(204)
    expect((await worker.get(`/api/v1/projects/${project}/defects`)).statusCode).toBe(404)

    await office.patch(`/api/v1/projects/${project}`, { memberIds: [workerId] })
    const defect = await create(office, {
      title: 'Fuge offen',
      location: 'EG Bad',
      dueOn: '2027-01-15',
      assigneeUserId: workerId,
    })
    // A number is never given twice: M-001 was deleted above.
    expect(defect).toMatchObject({
      number: 2,
      status: 'open',
      twoStep: true,
      assignee: { kind: 'user', id: workerId, name: 'Monteur' },
    })
    expect(await kindsOf(worker)).toEqual(['defect_assigned'])
    // Both a person and a Nachunternehmer is not possible.
    expect(
      (
        await office.patch(`/api/v1/defects/${defect.id}`, {
          assigneeUserId: workerId,
          assigneeContactId: subcontractor,
        })
      ).statusCode,
    ).toBe(400)
  })

  it('closes in two steps: site reports, project lead checks', async () => {
    const { items } = (await worker.get(`/api/v1/projects/${project}/defects`)).json() as DefectList
    const id = items[0]?.id as string
    const status = (client: Client, body: Record<string, unknown>) =>
      client.post(`/api/v1/defects/${id}/status`, body)

    expect((await status(worker, { status: 'done' })).statusCode).toBe(403)
    const fixed = await status(worker, { status: 'fixed', note: 'Neu verfugt' })
    expect(fixed.json()).toMatchObject({
      status: 'fixed',
      note: 'Neu verfugt',
      fixed: { by: 'Monteur' },
    })
    // Repeated by the outbox: nothing changes, no second notification.
    expect((await status(worker, { status: 'fixed', note: 'Neu verfugt' })).statusCode).toBe(200)
    expect(await kindsOf(office)).toEqual(['defect_fixed'])

    const reopened = await status(office, { status: 'open', note: 'Ecke fehlt noch' })
    expect(reopened.json()).toMatchObject({ status: 'open', fixed: null, note: 'Ecke fehlt noch' })
    const [hint] = ((await worker.get('/api/v1/notifications')).json() as NotificationList).items
    expect(hint).toMatchObject({ kind: 'defect_assigned', body: 'Wieder offen: Ecke fehlt noch' })
    expect(await kindsOf(office)).toEqual([])

    await status(worker, { status: 'fixed' })
    const done = await status(office, { status: 'done' })
    expect(done.json()).toMatchObject({ status: 'done', done: { by: 'Büro' } })
    // „Behoben“ from a phone that was offline arrives after the check: stays done, no error.
    expect((await status(worker, { status: 'fixed', note: 'Spät gemeldet' })).json()).toMatchObject(
      {
        status: 'done',
        note: 'Spät gemeldet',
      },
    )
    // Done stays as accepted.
    expect((await worker.patch(`/api/v1/defects/${id}`, { title: 'x' })).statusCode).toBe(409)
    expect((await office.delete(`/api/v1/defects/${id}`)).statusCode).toBe(409)
    expect((await status(worker, { status: 'open' })).statusCode).toBe(403)
  })

  it('closes in one step when the company chose so', async () => {
    await setTwoStep(false)
    const { id, twoStep } = await create(worker, { title: 'Steckdose schief' })
    expect(twoStep).toBe(false)
    const status = (to: string) => worker.post(`/api/v1/defects/${id}/status`, { status: to })
    // „Behoben“ (from an old screen) closes it directly.
    expect((await status('fixed')).json()).toMatchObject({
      status: 'done',
      done: { by: 'Monteur' },
    })
    expect((await status('open')).json()).toMatchObject({ status: 'open', done: null })
    await setTwoStep(true)
  })

  it('accepts ids from the device once and numbers without gaps in parallel', async () => {
    const id = '0195f3c4-0000-7000-8000-00000000dddd'
    const first = await create(worker, { id, title: 'Kratzer in der Tür' })
    const again = await worker.post(`/api/v1/projects/${project}/defects`, { id, title: 'anders' })
    expect(again.statusCode).toBe(200)
    expect(again.json()).toMatchObject({ number: first.number, title: 'Kratzer in der Tür' })

    const more = await Promise.all(
      Array.from({ length: 5 }, (_, i) => create(worker, { title: `Parallel ${i}` })),
    )
    const numbers = more.map((d) => d.number as number).sort((a, b) => a - b)
    expect(numbers).toEqual(Array.from({ length: 5 }, (_, i) => (first.number as number) + 1 + i))
    // Only the recorder or the project lead deletes, and only open ones.
    const mine = await create(office, { title: 'Versehen' })
    expect((await worker.delete(`/api/v1/defects/${mine.id}`)).statusCode).toBe(403)
    expect((await office.delete(`/api/v1/defects/${mine.id}`)).statusCode).toBe(204)
  })

  it('keeps photos in the Ablage and prints the list for the Nachunternehmer', async () => {
    const defect = await create(office, {
      title: 'Fensterflügel klemmt',
      location: 'OG Schlafzimmer',
      description: 'Schleift unten links.',
      assigneeContactId: subcontractor,
    })
    const photo = await worker.upload(
      `/api/v1/defects/${defect.id}/photos/upload?filename=fenster.png`,
      PNG,
    )
    expect(photo.statusCode, photo.body).toBe(201)
    const { fileId } = photo.json().photos[0]
    // Used as evidence of the defect: not deletable in the Ablage, only taken off the defect.
    expect((await office.delete(`/api/v1/files/${fileId}`)).statusCode).toBe(409)
    expect(
      (await worker.upload(`/api/v1/defects/${defect.id}/photos/upload?filename=x.txt`, PNG))
        .statusCode,
    ).toBe(415)

    const pdf = await office.get(
      `/api/v1/projects/${project}/defects/pdf?contactId=${subcontractor}`,
    )
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200)
    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    // For a person of the team the list names that person, not the customer.
    await create(office, { title: 'Silikon fehlt', assigneeUserId: workerId })
    const own = await office.get(`/api/v1/projects/${project}/defects/pdf?userId=${workerId}`)
    expect(own.statusCode).toBe(200)

    // Accepted as done: the photo that proves it stays.
    const photoPath = `/api/v1/defects/${defect.id}/photos/${fileId}`
    const status = (to: string) =>
      office.post(`/api/v1/defects/${defect.id}/status`, { status: to })
    await status('done')
    expect((await worker.delete(photoPath)).statusCode).toBe(409)
    await status('open')
    expect((await worker.delete(photoPath)).json().photos).toEqual([])
    expect((await office.delete(`/api/v1/files/${fileId}`)).statusCode).toBe(204)
  })

  it('moves open defects when contacts are merged', async () => {
    const into = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Schmidt Fensterbau GmbH',
      })
    ).json().id
    const merged = await office.post(`/api/v1/contacts/${subcontractor}/merge`, {
      intoId: into,
      confirm: true,
    })
    expect(merged.statusCode, merged.body).toBe(200)
    const { items } = (await office.get(`/api/v1/projects/${project}/defects`)).json() as DefectList
    expect(items.find((d) => d.title === 'Fensterflügel klemmt')?.assignee).toMatchObject({
      kind: 'contact',
      id: into,
    })
  })

  it('takes the Mängel of an Abnahmeprotokoll over, once', async () => {
    const report = (
      await worker.post(`/api/v1/projects/${project}/reports`, {
        templateKey: 'acceptance_protocol',
        reportDate: '2026-12-28',
      })
    ).json()
    await worker.patch(`/api/v1/reports/${report.id}`, {
      data: {
        accepted: { value: true },
        defects: { text: '- Silikonfuge Dusche\n- Türblatt verkratzt\n' },
        deadline: { date: '2027-01-31' },
      },
    })
    // Before the signature the text can still change.
    expect((await worker.post(`/api/v1/reports/${report.id}/defects`)).statusCode).toBe(409)
    const signed = await office.post(`/api/v1/reports/${report.id}/sign`, {
      signatures: [
        { role: 'contractor', name: 'Büro' },
        { role: 'client', name: 'Familie Ahorn' },
      ],
    })
    expect(signed.statusCode, signed.body).toBe(200)
    // „Leistung abgenommen: ja“ starts the Gewährleistung.
    expect((await office.get(`/api/v1/projects/${project}`)).json().acceptedOn).toBe('2026-12-28')
    const res = await worker.post(`/api/v1/reports/${report.id}/defects`)
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json()).toEqual({ projectId: project, count: 2 })
    expect((await worker.post(`/api/v1/reports/${report.id}/defects`)).statusCode).toBe(409)
    const { items } = (await office.get(`/api/v1/projects/${project}/defects`)).json() as DefectList
    const taken = items.filter((d) => d.dueOn === '2027-01-31')
    expect(taken.map((d) => d.title)).toEqual(['Silikonfuge Dusche', 'Türblatt verkratzt'])
    const detail = (await office.get(`/api/v1/defects/${taken[0]?.id}`)).json() as DefectDetail
    expect(detail.sourceReport?.label).toBe('Abnahmeprotokoll vom 28.12.2026')
  })

  it('gives open defects back when the person leaves the project', async () => {
    const { id } = await create(office, { title: 'Sockelleiste lose', assigneeUserId: workerId })
    await office.patch(`/api/v1/projects/${project}`, { memberIds: [] })
    expect((await office.get(`/api/v1/defects/${id}`)).json().assignee).toBeNull()
  })

  it('reopens a defect without the person who has left meanwhile', async () => {
    await office.patch(`/api/v1/projects/${project}`, { memberIds: [workerId] })
    const { id } = await create(office, { title: 'Tür schleift', assigneeUserId: workerId })
    const status = (to: string) => office.post(`/api/v1/defects/${id}/status`, { status: to })
    await status('done')
    await office.patch(`/api/v1/projects/${project}`, { memberIds: [] })
    expect((await office.get(`/api/v1/defects/${id}`)).json().assignee?.id).toBe(workerId)
    expect((await status('open')).json().assignee).toBeNull()
  })

  it('refuses links across projects and companies in the database, and hides rows (RLS)', async () => {
    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`
        select (select count(*) from defect) + (select count(*) from defect_photo) as n`,
    )
    expect(Number(seen[0]?.n)).toBe(0)
    const other = (await office.post('/api/v1/projects', { name: 'Anderes Projekt' })).json().id
    await expect(
      h.adminSql`update defect set project_id = ${other} where project_id = ${project}`,
    ).rejects.toThrow('cannot be moved')
    await expect(
      h.adminSql`
        insert into defect_photo (tenant_id, defect_id, file_id)
        select d.tenant_id, d.id, f.id from defect d, (
          insert into file (tenant_id, project_id, filename, mime_type, size_bytes, sha256, storage_key)
          select tenant_id, ${other}, 'x.png', 'image/png', 1, ''::bytea, 'x' from project where id = ${other}
          returning id) f limit 1`,
    ).rejects.toThrow()
  })
})

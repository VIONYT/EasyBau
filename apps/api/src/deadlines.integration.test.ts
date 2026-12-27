import type { DeadlineList, DocumentDetail, NotificationList } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Fristenwächter: Gewährleistung und Einbehalt (auch archivierte Projekte, ohne stornierte
 * Rechnungen), Freistellungsbescheinigungen, offene Angebote, Mängel – Liste und Erinnerungen.
 */
describe.skipIf(!process.env.DATABASE_URL)('Fristenwächter (integration)', () => {
  let h: Harness
  let office: Client
  let worker: Client
  let workerId: string
  let customerId: string
  let projectId: string

  const day = (iso: string) => {
    h.clock.now = Date.parse(`${iso}T09:00:00Z`)
  }
  const deadlines = async (client = office) => {
    const res = await client.get('/api/v1/deadlines')
    expect(res.statusCode, res.body).toBe(200)
    return (res.json() as DeadlineList).items
  }
  const hints = async (client = office) =>
    ((await client.get('/api/v1/notifications')).json() as NotificationList).items
  const patchProject = async (body: Record<string, unknown>) => {
    const res = await office.patch(`/api/v1/projects/${projectId}`, body)
    expect(res.statusCode, res.body).toBe(200)
  }
  async function invoice() {
    const draft = (
      await office.post(`/api/v1/projects/${projectId}/documents`, {
        type: 'invoice',
        invoiceKind: 'standard',
      })
    ).json() as DocumentDetail
    await office.patch(`/api/v1/documents/${draft.id}`, {
      contactId: customerId,
      documentDate: '2026-12-01',
      serviceFrom: '2026-11-20',
      paymentDueDays: 14,
      retentionPercent: '5',
    })
    await office.post(`/api/v1/documents/${draft.id}/items`, {
      positionType: 'lump_sum',
      shortText: 'Dachstuhl',
      quantity: '1',
      unitPriceCents: 1_000_000,
    })
    const res = await office.post(`/api/v1/documents/${draft.id}/finalize`, {})
    expect(res.statusCode, res.body).toBe(200)
    return res.json() as DocumentDetail
  }

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    day('2026-12-02')
    office = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Frist Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    await office.patch('/api/v1/settings/company', {
      street: 'Werkstraße 2',
      postalCode: '30169',
      city: 'Hannover',
      taxNumber: '25/123/45678',
      iban: 'DE89370400440532013000',
    })
    customerId = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Wohnbau Nord eG',
        addresses: [{ kind: 'main', street: 'Lindenweg 4', postalCode: '30159', city: 'Hannover' }],
      })
    ).json().id
    const invite = await office.post('/api/v1/invitations', {
      email: 'monteur@example.test',
      roleKey: 'team_member',
    })
    worker = new Client(h.app)
    workerId = (
      await worker.post('/api/v1/invitations/accept', {
        token: new URL(invite.json().acceptUrl).hash.slice(1),
        displayName: 'Monteur',
        password: 'monteur-passwort-1',
      })
    ).json().me.user.id
    projectId = (
      await office.post('/api/v1/projects', {
        name: 'Dachstuhl Lindenweg',
        customerId,
        memberIds: [workerId],
      })
    ).json().id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('watches the Gewährleistung, also of archived projects, and asks for a missing end', async () => {
    const wrong = await office.patch(`/api/v1/projects/${projectId}`, {
      acceptedOn: '2026-12-01',
      warrantyUntil: '2026-11-30',
    })
    expect(wrong.statusCode).toBe(400)
    expect(wrong.json().errors.warrantyUntil).toContain('Abnahme')

    await patchProject({ acceptedOn: '2026-12-01' })
    expect(await deadlines()).toMatchObject([
      { kind: 'warranty_end', date: null, title: expect.stringContaining('fehlt') },
    ])
    await patchProject({ warrantyUntil: '2031-12-01' })
    expect(await deadlines()).toEqual([])

    expect((await office.post(`/api/v1/projects/${projectId}/archive`)).statusCode).toBe(204)
    day('2031-11-05')
    expect(await deadlines()).toMatchObject([
      { kind: 'warranty_end', id: projectId, date: '2031-12-01', route: `/projekte/${projectId}` },
    ])
    expect(await hints()).toMatchObject([
      { kind: 'warranty_end', body: 'Ende am 01.12.2031 · Abnahme am 01.12.2026' },
    ])
    // Site staff neither sees nor gets it.
    expect(await deadlines(worker)).toEqual([])
    expect(await hints(worker)).toEqual([])
    await office.post(`/api/v1/projects/${projectId}/unarchive`)
    day('2026-12-02')
  })

  it('reminds of the Einbehalt, once per date, without cancelled invoices', async () => {
    const cancelled = await invoice()
    const pay = (id: string, settle: unknown[]) =>
      office.post(`/api/v1/documents/${id}/payments`, {
        paidOn: '2026-12-02',
        amountCents: 1_130_500,
        settle,
      })
    const held = [{ kind: 'retention', amountCents: 59_500 }]
    expect((await pay(cancelled.id, held)).statusCode).toBe(201)
    const storno = await office.post(`/api/v1/documents/${cancelled.id}/cancel`, {
      reason: 'Falscher Empfänger',
    })
    expect(storno.statusCode, storno.body).toBe(201)
    const current = await invoice()
    // Paid without recording the Einbehalt: the list says so instead of dunning it silently.
    expect((await pay(current.id, [])).statusCode).toBe(201)
    const retention = async () => (await deadlines()).filter((d) => d.kind === 'retention_due')
    expect(await retention()).toMatchObject([
      { id: current.id, date: null, title: expect.stringContaining('nicht als Abzug erfasst') },
    ])
    await office.post(`/api/v1/documents/${current.id}/adjustments`, {
      kind: 'retention',
      amountCents: 59_500,
    })
    expect(await retention()).toMatchObject([
      { id: projectId, date: null, amountCents: 59_500, title: expect.stringContaining('fehlt') },
    ])

    await patchProject({ retentionDueOn: '2026-12-15' })
    day('2026-12-03')
    const reminders = async () => (await hints()).filter((n) => n.kind === 'retention_due')
    expect(await reminders()).toMatchObject([
      { title: expect.stringContaining('595,00'), body: 'Fällig am 15.12.2026' },
    ])
    // Moved: reminded again with the new date, not twice for the same one.
    await patchProject({ retentionDueOn: '2026-12-16' })
    day('2026-12-04')
    expect((await reminders()).map((n) => n.body)).toEqual(['Fällig am 16.12.2026'])
    day('2026-12-05')
    expect(await reminders()).toHaveLength(1)

    await office.post(`/api/v1/documents/${current.id}/retention-release`, {
      paidOn: '2026-12-05',
      amountCents: 59_500,
    })
    expect(await retention()).toEqual([])
  })

  it('watches the Freistellungsbescheinigungen of the company and of Nachunternehmer', async () => {
    await office.patch('/api/v1/settings/company', { exemptionValidUntil: '2027-01-31' })
    expect((await office.get('/api/v1/settings/company')).json().exemptionValidUntil).toBe(
      '2027-01-31',
    )
    const contact = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Elektro Meier',
        exemptionValidUntil: '2026-12-20',
      })
    ).json()
    expect(contact.exemptionValidUntil).toBe('2026-12-20')
    day('2026-12-06')
    const found = (await deadlines()).filter((d) => d.kind === 'exemption_expiring')
    expect(found.map((d) => [d.date, d.route])).toEqual([
      ['2026-12-20', `/kontakte/${contact.id}`],
      ['2027-01-31', '/einstellungen'],
    ])
    const titles = (await hints())
      .filter((n) => n.kind === 'exemption_expiring')
      .map((n) => n.title)
    expect(titles.sort()).toEqual([
      'Eigene Freistellungsbescheinigung läuft ab',
      'Freistellungsbescheinigung läuft ab: Elektro Meier',
    ])
    // Erased contact: its reminder goes with it (DSGVO).
    await office.post(`/api/v1/contacts/${contact.id}/erase`, { confirm: true })
    expect((await hints()).some((n) => n.title.includes('Elektro Meier'))).toBe(false)
  })

  it('follows up offers without an answer', async () => {
    const draft = (
      await office.post(`/api/v1/projects/${projectId}/documents`, { type: 'quote' })
    ).json() as DocumentDetail
    await office.patch(`/api/v1/documents/${draft.id}`, { contactId: customerId })
    await office.post(`/api/v1/documents/${draft.id}/items`, {
      positionType: 'lump_sum',
      shortText: 'Gauben',
      quantity: '1',
      unitPriceCents: 500_000,
    })
    await office.post(`/api/v1/documents/${draft.id}/finalize`, {})
    await h.adminSql`update document set sent_at = '2026-12-06T10:00:00Z', status = 'sent' where id = ${draft.id}`
    const offer = async () => (await deadlines()).filter((d) => d.kind === 'offer_followup')
    expect(await offer()).toMatchObject([
      { id: draft.id, date: '2026-12-20', detail: expect.stringContaining('versendet am 06.12.') },
    ])
    expect((await hints()).some((n) => n.kind === 'offer_followup')).toBe(false)
    // A forgotten draft of a new version does not replace what the customer has.
    const version = await office.post(`/api/v1/documents/${draft.id}/versions`)
    expect(version.statusCode, version.body).toBe(201)
    expect(await offer()).toHaveLength(1)
    await office.delete(`/api/v1/documents/${version.json().id}`)
    // Three months later nobody waits for it, and a closed project needs no offer.
    day('2027-03-10')
    expect(await offer()).toEqual([])
    day('2026-12-20')
    expect((await hints()).filter((n) => n.kind === 'offer_followup')).toHaveLength(1)
    await office.post(`/api/v1/documents/${draft.id}/status`, { status: 'accepted' })
    expect(await offer()).toEqual([])
  })

  it('reminds of Mängel once per project and deadline', async () => {
    for (const title of ['Ziegel locker', 'Rinne undicht']) {
      await office.post(`/api/v1/projects/${projectId}/defects`, {
        title,
        dueOn: '2026-12-23',
        assigneeUserId: workerId,
      })
    }
    day('2026-12-22')
    expect((await deadlines(worker)).map((d) => d.title)).toEqual([
      'M-001 Ziegel locker',
      'M-002 Rinne undicht',
    ])
    // Reported as fixed: the office checks it, the worker has nothing to fix any more.
    const extra = (
      await office.post(`/api/v1/projects/${projectId}/defects`, {
        title: 'Haken lose',
        dueOn: '2026-12-23',
        assigneeUserId: workerId,
      })
    ).json()
    await worker.post(`/api/v1/defects/${extra.id}/status`, { status: 'fixed' })
    const due = (await hints(worker)).filter((n) => n.kind === 'defect_due')
    expect(due).toMatchObject([
      {
        title: '2 Mängel sind zu beheben',
        body: expect.stringContaining('Frist bis 23.12.2026'),
        route: `/projekte/${projectId}/maengel`,
      },
    ])
    expect((await hints()).some((n) => n.kind === 'defect_due')).toBe(false)
  })

  it('reminds the Projektleitung when the person in charge has left the team or the company', async () => {
    const record = (title: string, dueOn: string) =>
      worker.post(`/api/v1/projects/${projectId}/defects`, {
        title,
        dueOn,
        assigneeUserId: workerId,
      })
    await record('Kabel frei', '2027-02-10')
    await record('Haken fehlt', '2027-02-20')
    const due = async () => (await hints()).filter((n) => n.kind === 'defect_due').length
    day('2027-02-08')
    expect(await due()).toBe(0)
    await patchProject({ memberIds: [] })
    day('2027-02-09')
    expect(await due()).toBe(1)
    expect((await office.delete(`/api/v1/users/${workerId}`)).statusCode).toBe(204)
    day('2027-02-19')
    expect(await due()).toBe(2)
  })
})

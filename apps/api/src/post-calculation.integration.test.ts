import { withTenant } from '@easybau/db'
import type { DocumentDetail, PostCalculationDto, ProjectCostDto } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Nachkalkulation: Soll from the AB's Kalkulation vs Ist from approved times × Lohngruppe and
 * costs recorded by hand, per cost kind; only with price.view.
 */
describe.skipIf(!process.env.DATABASE_URL)('Nachkalkulation (integration)', () => {
  let h: Harness
  let office: Client
  let worker: Client
  let workerId: string
  let projectId: string
  let quoteWallId: string
  let ownWageGroupId: string

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    h.clock.now = Date.parse('2026-12-08T10:00:00Z')
    office = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Nachkalk Bau GmbH' },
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
    const customerId = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Wohnbau Nord eG',
        addresses: [{ kind: 'main', street: 'Lindenweg 4', postalCode: '30159', city: 'Hannover' }],
      })
    ).json().id
    projectId = (
      await office.post('/api/v1/projects', {
        name: 'Lindenweg',
        customerId,
        memberIds: [workerId],
      })
    ).json().id
    // First active Lohngruppe 40 €/h (fallback), the Monteur's own one 30 €/h.
    await office.post('/api/v1/settings/wage-groups', {
      name: 'A Geselle',
      costPerHourCents: 4000,
      markupPercent: '0',
    })
    const own = await office.post('/api/v1/settings/wage-groups', {
      name: 'B Helfer',
      costPerHourCents: 3000,
      markupPercent: '0',
    })
    ownWageGroupId = own.json().id
    const assigned = await office.patch(`/api/v1/users/${workerId}`, {
      wageGroupId: ownWageGroupId,
    })
    expect(assigned.statusCode, assigned.body).toBe(204)
  })
  afterAll(async () => {
    await h?.close()
  })

  const result = async (client = office) => {
    const res = await client.get(`/api/v1/projects/${projectId}/post-calculation`)
    return { status: res.statusCode, body: res.json() as PostCalculationDto }
  }

  it('compares the Soll of the AB with approved times and manual costs', async () => {
    const units = (await office.get('/api/v1/units')).json() as { id: string; symbol: string }[]
    const unit = (s: string) => units.find((u) => u.symbol === s)?.id
    const docs = `/api/v1/projects/${projectId}/documents`
    const quote = (await office.post(docs, { type: 'quote' })).json() as DocumentDetail
    let doc = (
      await office.post(`/api/v1/documents/${quote.id}/items`, {
        positionType: 'item',
        shortText: 'Wände streichen',
        quantity: '100',
        unitId: unit('m²'),
      })
    ).json() as DocumentDetail
    const wall = doc.items.find((i) => i.shortText === 'Wände streichen')
    quoteWallId = wall?.id as string
    const calc = await office.post(`/api/v1/documents/${quote.id}/items/${wall?.id}/calculation`, {
      lines: [
        {
          kind: 'labor',
          quantity: '6',
          unitId: unit('min'),
          unitCostCents: 4000,
          markupPercent: '20',
        },
        {
          kind: 'material',
          quantity: '1',
          unitId: unit('m²'),
          unitCostCents: 150,
          markupPercent: '20',
        },
      ],
    })
    expect(calc.statusCode, calc.body).toBe(200)
    doc = (
      await office.post(`/api/v1/documents/${quote.id}/items`, {
        positionType: 'item',
        shortText: 'Baustelleneinrichtung',
        quantity: '1',
        unitId: unit('psch'),
        unitPriceCents: 20_000,
      })
    ).json() as DocumentDetail
    const finalize = (id: string) =>
      office.post(`/api/v1/documents/${id}/finalize`, { acknowledgeWarnings: true })
    expect((await finalize(quote.id)).statusCode).toBe(200)
    const ab = (
      await office.post(docs, { type: 'order_confirmation', sourceDocumentId: quote.id })
    ).json()
    const finalAb = await finalize(ab.id)
    expect(finalAb.statusCode).toBe(200)

    // 3 h approved (Helfer 30 €/h = 90 €), 1 h open (not counted).
    const time = (start: string, end: string) =>
      worker.post('/api/v1/time-entries', {
        projectId,
        workDate: '2026-12-07',
        start,
        end,
        breakMinutes: 0,
      })
    const approved = (await time('07:00', '10:00')).json()[0].id
    await time('11:00', '12:00')
    expect(
      (await office.post('/api/v1/time-entries/approve', { ids: [approved] })).statusCode,
    ).toBe(200)

    const cost = await office.post(`/api/v1/projects/${projectId}/costs`, {
      costDate: '2026-12-07',
      costType: 'equipment',
      description: 'Rüttelplatte eigene',
      netCents: 4500,
    })
    expect(cost.statusCode, cost.body).toBe(201)
    expect(cost.json()).toMatchObject({ costType: 'equipment', netCents: 4500, createdBy: 'Chef' })

    const { status, body } = await result()
    expect(status).toBe(200)
    // Soll: 100 m² × 6 min × 40 €/h = 400 € Lohn, 150 € Material, Pauschale 200 € ohne Kalkulation.
    expect(body.rows.map((r) => [r.kind, r.plannedCents, r.actualCents])).toEqual([
      ['labor', 40_000, 9_000],
      ['material', 15_000, 0],
      ['equipment', 0, 4_500],
      ['subcontract', 0, 0],
      ['other', 0, 0],
    ])
    expect(body).toMatchObject({
      basis: { kind: 'contract', label: finalAb.json().number },
      uncalculatedCents: 20_000,
      uncalculatedCount: 1,
      plannedTotalCents: 75_000,
      actualTotalCents: 13_500,
      timesCents: 9_000,
      manualCents: 4_500,
      plannedHours: '10.00',
      actualHours: '3.00',
      openHours: '1.00',
      unratedHours: '0.00',
      contractNetCents: 86_000, // 480 € + 180 € (20 % Zuschlag) + 200 €
      plannedContributionCents: 11_000,
      actualContributionCents: -13_500,
    })
    expect(body.costs).toHaveLength(1)
  })

  it('freezes the rate at approval and compares hours per position', async () => {
    const positions = await worker.get(`/api/v1/projects/${projectId}/time-positions`)
    expect(positions.statusCode).toBe(200)
    const list = positions.json() as { id: string; shortText: string }[]
    expect(list.map((p) => p.shortText)).toEqual(['Wände streichen', 'Baustelleneinrichtung'])
    const wallId = list[0]?.id
    const time = (start: string, end: string, documentItemId?: string) =>
      worker.post('/api/v1/time-entries', {
        projectId,
        workDate: '2026-12-08',
        start,
        end,
        breakMinutes: 0,
        documentItemId,
      })
    // A position of the quote is not one of the contract.
    expect((await time('06:00', '07:00', quoteWallId)).statusCode).toBe(400)
    const entry = (await time('07:00', '09:00', wallId)).json()[0]
    expect(entry.position).toMatchObject({ id: wallId, shortText: 'Wände streichen' })
    await office.post('/api/v1/time-entries/approve', { ids: [entry.id] })

    // The person moves to the 40 € group: approved times keep 30 €/h.
    const groups = (await office.get('/api/v1/settings/wage-groups')).json() as {
      id: string
      name: string
    }[]
    const geselle = groups.find((g) => g.name === 'A Geselle')?.id
    expect(
      (await office.patch(`/api/v1/users/${workerId}`, { wageGroupId: geselle })).statusCode,
    ).toBe(204)
    let body = (await result()).body
    expect(body.timesCents).toBe(15_000) // 5 h × 30 €
    expect(body.unassignedHours).toBe('3.00')
    expect(body.positions).toEqual([
      {
        id: wallId,
        oz: expect.any(String),
        shortText: 'Wände streichen',
        planned: true,
        plannedHours: '10.00',
        actualHours: '2.00',
        plannedLaborCents: 40_000,
        actualLaborCents: 6_000,
        plannedOtherCents: 15_000,
        actualOtherCents: 0,
      },
    ])

    // The reversal mirrors position and rate.
    expect((await office.post(`/api/v1/time-entries/${entry.id}/reverse`)).statusCode).toBe(201)
    body = (await result()).body
    expect(body.positions[0]).toMatchObject({ actualHours: '0.00', actualLaborCents: 0 })
    expect(body.timesCents).toBe(9_000)
    await office.patch(`/api/v1/users/${workerId}`, { wageGroupId: ownWageGroupId })
  })

  it('assigns incoming invoices and manual costs to a position', async () => {
    const positions = (await office.get(`/api/v1/projects/${projectId}/time-positions`)).json()
    const wallId = positions[0].id as string
    // A position of the quote is not part of the contract.
    const wrong = await office.post(`/api/v1/projects/${projectId}/costs`, {
      costDate: '2026-12-08',
      costType: 'material',
      description: 'Farbe',
      netCents: 3_000,
      documentItemId: quoteWallId,
    })
    expect(wrong.statusCode).toBe(400)
    const cost = await office.post(`/api/v1/projects/${projectId}/costs`, {
      costDate: '2026-12-08',
      costType: 'material',
      description: 'Farbe',
      netCents: 3_000,
      documentItemId: wallId,
    })
    expect(cost.json()).toMatchObject({ documentItemId: wallId })

    const pdf = await office.upload(
      '/api/v1/incoming-invoices?filename=farbe.pdf',
      Buffer.from('%PDF-1.4\n%Rechnung Farbe\n'),
    )
    const allocation = {
      projectId,
      costType: 'material',
      ratePercent: '19',
      netCents: 10_000,
    }
    const fields = {
      supplierName: 'Farbenhandel',
      invoiceNumber: 'F-1',
      invoiceDate: '2026-12-08',
      netCents: 10_000,
      taxCents: 1_900,
      grossCents: 11_900,
      taxLines: [{ ratePercent: '19', netCents: 10_000, taxCents: 1_900 }],
    }
    const bad = await office.patch(
      `/api/v1/incoming-invoices/${pdf.json().id}`,
      { ...fields, allocations: [{ ...allocation, documentItemId: quoteWallId }] },
      { 'if-match': pdf.headers.etag as string },
    )
    expect(bad.statusCode).toBe(422)
    const done = await office.patch(
      `/api/v1/incoming-invoices/${pdf.json().id}`,
      { ...fields, allocations: [{ ...allocation, documentItemId: wallId }] },
      { 'if-match': pdf.headers.etag as string },
    )
    expect(done.json().allocations[0]).toMatchObject({ documentItemId: wallId })
    expect(
      (await office.post(`/api/v1/incoming-invoices/${pdf.json().id}/confirm`, {})).json(),
    ).toMatchObject({ status: 'confirmed' })

    const body = (await result()).body
    expect(body.positions[0]).toMatchObject({
      id: wallId,
      plannedOtherCents: 15_000,
      actualOtherCents: 13_000,
    })
    await office.delete(`/api/v1/project-costs/${cost.json().id}`)
  })

  it('changes and deletes manual costs, hidden without price.view', async () => {
    const [entry] = (await result()).body.costs as ProjectCostDto[]
    const patched = await office.patch(`/api/v1/project-costs/${entry?.id}`, { netCents: -500 })
    expect(patched.json()).toMatchObject({ netCents: -500 })
    expect(
      (
        await office.post(`/api/v1/projects/${projectId}/costs`, {
          costDate: '2026-12-07',
          costType: 'other',
          description: 'x',
          netCents: 0,
        })
      ).statusCode,
    ).toBe(400)
    expect((await result(worker)).status).toBe(403)
    expect((await worker.delete(`/api/v1/project-costs/${entry?.id}`)).statusCode).toBe(403)
    expect((await office.delete(`/api/v1/project-costs/${entry?.id}`)).statusCode).toBe(204)
    expect((await result()).body.manualCents).toBe(0)
  })

  it('keeps other companies out (RLS)', async () => {
    await office.post(`/api/v1/projects/${projectId}/costs`, {
      costDate: '2026-12-07',
      costType: 'other',
      description: 'Entsorgung',
      netCents: 1000,
    })
    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`select count(*)::int as n from project_cost`,
    )
    expect(seen[0]?.n).toBe(0)
  })
})

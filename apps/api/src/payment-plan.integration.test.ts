import { withTenant } from '@easybau/db'
import type { DocumentDetail, FinalizeCheck, PaymentPlan } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Zahlungsplan im Auftrag (Entscheidung Nutzer): rates of the AB (percent or amount), the next open
 * rate becomes the lump sum of a new Abschlagsrechnung; Einbehalt/Bauumlage as customer defaults.
 */
describe.skipIf(!process.env.DATABASE_URL)('Zahlungsplan (integration)', () => {
  let h: Harness
  let admin: Client
  let projectId: string
  let order: DocumentDetail

  const plan = async () =>
    (await admin.get(`/api/v1/documents/${order.id}/payment-plan`)).json() as PaymentPlan

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    admin = new Client(h.app)
    await admin.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Plan Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    const customer = await admin.post('/api/v1/contacts', {
      kind: 'organization',
      organizationName: 'Wohnbau Nord eG',
      retentionPercent: '5',
      constructionLevyPercent: '0,5',
      addresses: [{ kind: 'main', street: 'Lindenweg 4', postalCode: '30159', city: 'Hannover' }],
    })
    expect(customer.statusCode, customer.body).toBe(201)
    expect((await admin.get(`/api/v1/contacts/${customer.json().id}`)).json()).toMatchObject({
      retentionPercent: '5',
      constructionLevyPercent: '0.5',
    })
    projectId = (
      await admin.post('/api/v1/projects', { name: 'Lindenweg', customerId: customer.json().id })
    ).json().id
    const units = (await admin.get('/api/v1/units')).json() as { id: string; symbol: string }[]
    order = (
      await admin.post(`/api/v1/projects/${projectId}/documents`, { type: 'order_confirmation' })
    ).json()
    await admin.post(`/api/v1/documents/${order.id}/items`, {
      positionType: 'item',
      shortText: 'Fliesen 30×60',
      quantity: '100',
      unitId: units.find((u) => u.symbol === 'm²')?.id,
      unitPriceCents: 1050,
    })
    expect((await admin.post(`/api/v1/documents/${order.id}/finalize`, {})).statusCode).toBe(200)
  })

  afterAll(async () => {
    await h?.close()
  })

  it('keeps the rates of the order and suggests the next open one', async () => {
    const bad = await admin.put(`/api/v1/documents/${order.id}/payment-plan`, {
      rates: [{ label: 'Beides', percent: '10', amountCents: 100 }],
    })
    expect(bad.statusCode).toBe(400)
    const saved = await admin.put(`/api/v1/documents/${order.id}/payment-plan`, {
      rates: [
        { label: '1. Abschlag nach Auftrag', percent: '30' },
        { label: '2. Abschlag', amountCents: 50_000, condition: 'nach Fertigstellung Bad' },
      ],
    })
    expect(saved.statusCode, saved.body).toBe(200)
    const current = saved.json() as PaymentPlan
    expect(current.contractNetCents).toBe(105_000)
    expect(current.rates.map((r) => [r.label, r.netCents, r.invoice])).toEqual([
      ['1. Abschlag nach Auftrag', 31_500, null],
      ['2. Abschlag', 50_000, null],
    ])
    expect(current.nextRateId).toBe(current.rates[0]?.id)
  })

  it('bills a rate as one lump sum with the customer defaults, once', async () => {
    const [first, second] = (await plan()).rates
    const res = await admin.post(`/api/v1/projects/${projectId}/documents`, {
      type: 'invoice',
      invoiceKind: 'progress',
      sourceDocumentId: order.id,
      paymentPlanRateId: first?.id,
    })
    expect(res.statusCode, res.body).toBe(201)
    const invoice = res.json() as DocumentDetail
    expect(invoice.items).toHaveLength(1)
    expect(invoice.items[0]).toMatchObject({
      positionType: 'lump_sum',
      shortText: '1. Abschlag nach Auftrag',
      quantity: '1',
      unitPriceCents: 31_500,
    })
    expect(invoice).toMatchObject({
      progressBillingMode: 'individual',
      retentionPercent: '5',
      constructionLevyPercent: '0.5',
    })
    const check = (
      await admin.get(`/api/v1/documents/${invoice.id}/finalize-check`)
    ).json() as FinalizeCheck
    expect(check.warnings.map((w) => w.message).join(' ')).not.toContain('freie Position')

    const after = await plan()
    expect(after.rates[0]?.invoice).toMatchObject({ id: invoice.id, status: 'draft' })
    expect(after.nextRateId).toBe(second?.id)
    const again = await admin.post(`/api/v1/projects/${projectId}/documents`, {
      type: 'invoice',
      invoiceKind: 'progress',
      sourceDocumentId: order.id,
      paymentPlanRateId: first?.id,
    })
    expect(again.statusCode).toBe(409)
    // A billed rate cannot be removed from the plan.
    const removed = await admin.put(`/api/v1/documents/${order.id}/payment-plan`, {
      rates: [{ id: second?.id, label: '2. Abschlag', amountCents: 50_000 }],
    })
    expect(removed.statusCode).toBe(409)
    // Deleting the draft makes the rate open again.
    expect((await admin.delete(`/api/v1/documents/${invoice.id}`)).statusCode).toBe(204)
    expect((await plan()).nextRateId).toBe(first?.id)
  })

  it('keeps other companies out (RLS)', async () => {
    const own = await h.adminSql<{ n: number }[]>`select count(*)::int as n from payment_plan_rate`
    expect(own[0]?.n).toBeGreaterThan(0)
    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`select count(*)::int as n from payment_plan_rate`,
    )
    expect(seen[0]?.n).toBe(0)
  })
})

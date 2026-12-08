import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BillableDeliveryNote, CancelInvoiceResult, DocumentDetail } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * Lieferscheine (Entscheidungen Nutzer): Restmenge from the order, Empfangsbestätigung when
 * finalizing, Sammelrechnung with one title per Lieferschein; billed again after a Storno.
 */
describe.skipIf(!process.env.DATABASE_URL)('Lieferscheine (integration)', () => {
  let h: Harness
  let admin: Client
  let projectId: string
  let customerId: string
  let contract: DocumentDetail

  const create = async (body: Record<string, unknown>) => {
    const res = await admin.post(`/api/v1/projects/${projectId}/documents`, body)
    expect(res.statusCode, res.body).toBe(201)
    return res.json() as DocumentDetail
  }
  const quantities = (doc: DocumentDetail) =>
    doc.items.filter((i) => i.positionType === 'item').map((i) => i.quantity)
  const invoiceDraft = async () => {
    const doc = await create({ type: 'invoice', invoiceKind: 'partial' })
    await admin.patch(`/api/v1/documents/${doc.id}`, {
      contactId: customerId,
      documentDate: '2026-12-08',
      serviceFrom: '2026-12-01',
      serviceTo: '2026-12-05',
      paymentDueDays: 14,
    })
    return doc
  }
  const candidates = async (id: string) =>
    (await admin.get(`/api/v1/documents/${id}/delivery-notes`)).json() as BillableDeliveryNote[]
  const get = async (id: string) =>
    (await admin.get(`/api/v1/documents/${id}`)).json() as DocumentDetail

  let first: DocumentDetail
  let second: DocumentDetail

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    admin = new Client(h.app)
    await admin.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Liefer Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    await admin.patch('/api/v1/settings/company', {
      street: 'Werkstraße 2',
      postalCode: '30169',
      city: 'Hannover',
      taxNumber: '25/123/45678',
      iban: 'DE89370400440532013000',
    })
    customerId = (
      await admin.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Wohnbau Nord eG',
        addresses: [{ kind: 'main', street: 'Lindenweg 4', postalCode: '30159', city: 'Hannover' }],
      })
    ).json().id
    projectId = (await admin.post('/api/v1/projects', { name: 'Lindenweg', customerId })).json().id
    const units = (await admin.get('/api/v1/units')).json() as { id: string; symbol: string }[]
    const ab = await create({ type: 'order_confirmation' })
    for (const [shortText, quantity, symbol] of [
      ['Fliesen 30×60', '100', 'm²'],
      ['Fugenmörtel', '5', 'Stk.'],
    ] as const) {
      const res = await admin.post(`/api/v1/documents/${ab.id}/items`, {
        positionType: 'item',
        shortText,
        quantity,
        unitId: units.find((u) => u.symbol === symbol)?.id,
        unitPriceCents: 1000,
      })
      expect(res.statusCode, res.body).toBe(201)
    }
    expect((await admin.post(`/api/v1/documents/${ab.id}/finalize`, {})).statusCode).toBe(200)
    contract = await get(ab.id)
  })

  afterAll(async () => {
    await h?.close()
  })

  it('suggests the rest quantity and signs the receipt when finalizing', async () => {
    first = await create({ type: 'delivery_note', sourceDocumentId: contract.id })
    expect(quantities(first)).toEqual(['100', '5'])
    const tiles = first.items.find((i) => i.positionType === 'item')
    const patched = await admin.patch(`/api/v1/documents/${first.id}/items/${tiles?.id}`, {
      quantity: '40',
    })
    expect(patched.statusCode, patched.body).toBe(200)

    const signature = (await admin.upload('/api/v1/signatures', PNG)).json().assetId as string
    const missing = await admin.post(`/api/v1/documents/${first.id}/finalize`, {
      receipt: { name: ' ', signatureAssetId: signature },
    })
    expect(missing.statusCode).toBe(400)
    const res = await admin.post(`/api/v1/documents/${first.id}/finalize`, {
      receipt: { name: 'Erika Mustermann', signatureAssetId: signature },
    })
    expect(res.statusCode, res.body).toBe(200)
    first = res.json() as DocumentDetail
    expect(first.deliveryNote?.receipt).toMatchObject({
      name: 'Erika Mustermann',
      signatureAssetId: signature,
    })
    // Archived right after finalizing: the original PDF contains the receipt.
    expect((await get(first.id)).archive).not.toBeNull()
    const pdf = await admin.get(`/api/v1/documents/${first.id}/pdf`)
    expect(pdf.statusCode).toBe(200)

    // The receipt is evidence: no change, no second one.
    await expect(h.adminSql`update delivery_receipt set signer_name = 'X'`).rejects.toThrow()
    await expect(h.adminSql`delete from delivery_receipt`).rejects.toThrow()

    // The next Lieferschein suggests what is not yet delivered.
    second = await create({ type: 'delivery_note', sourceDocumentId: contract.id })
    // Fugenmörtel is fully delivered: left out.
    expect(quantities(second)).toEqual(['60'])
    const finalized = await admin.post(`/api/v1/documents/${second.id}/finalize`, {})
    expect(finalized.statusCode, finalized.body).toBe(200)
    second = finalized.json() as DocumentDetail
    expect(second.deliveryNote).toEqual({
      receipt: null,
      billedIn: null,
    })

    // Only Lieferscheine have a receipt.
    const quote = await create({ type: 'quote', sourceDocumentId: contract.id })
    const wrong = await admin.post(`/api/v1/documents/${quote.id}/finalize`, {
      receipt: { name: 'Erika Mustermann', signatureAssetId: signature },
    })
    expect(wrong.statusCode).toBe(400)
  })

  it('bills the Lieferscheine in a Sammelrechnung, again after a Storno', async () => {
    const draft = await invoiceDraft()
    const listed = await candidates(draft.id)
    expect(listed.map((n) => [n.number, n.received, n.blocked])).toEqual([
      [first.number, true, null],
      [second.number, false, null],
    ])
    const applied = await admin.post(`/api/v1/documents/${draft.id}/apply-delivery-notes`, {
      documentIds: [first.id, second.id],
    })
    expect(applied.statusCode, applied.body).toBe(200)
    const doc = applied.json() as DocumentDetail
    const titles = doc.items.filter((i) => i.positionType === 'title')
    expect(titles.map((t) => t.shortText)).toEqual([
      `Lieferschein ${first.number} vom ${first.documentDate.split('-').reverse().join('.')}`,
      `Lieferschein ${second.number} vom ${second.documentDate.split('-').reverse().join('.')}`,
    ])
    expect(doc.items.filter((i) => i.parentId === titles[0]?.id).map((i) => i.quantity)).toEqual([
      '40',
      '5',
    ])
    expect(quantities(doc)).toEqual(['40', '5', '60'])
    expect(
      (
        await admin.post(`/api/v1/documents/${draft.id}/apply-delivery-notes`, {
          documentIds: [first.id],
        })
      ).statusCode,
    ).toBe(409)

    // Another draft cannot take them while the first one has them.
    const other = await invoiceDraft()
    expect((await candidates(other.id))[0]?.blocked).toBe(
      'Bereits in einem anderen Rechnungsentwurf enthalten.',
    )

    const finalized = await admin.post(`/api/v1/documents/${draft.id}/finalize`, {
      acknowledgeWarnings: true,
    })
    expect(finalized.statusCode, finalized.body).toBe(200)
    const number = finalized.json().number as string
    expect((await get(first.id)).deliveryNote?.billedIn).toEqual({ id: draft.id, number })
    expect((await candidates(other.id))[0]?.blocked).toBe(
      `Bereits in Rechnung ${number} enthalten.`,
    )

    // An invoice made directly from a billed Lieferschein is caught at Festschreiben.
    const direct = await create({
      type: 'invoice',
      invoiceKind: 'partial',
      sourceDocumentId: first.id,
    })
    const check = (await admin.get(`/api/v1/documents/${direct.id}/finalize-check`)).json()
    expect(check.errors.map((e: { message: string }) => e.message)).toContain(
      `Lieferschein ${first.number} ist bereits mit Rechnung ${number} abgerechnet. Bitte die Positionen entfernen.`,
    )
    await admin.delete(`/api/v1/documents/${direct.id}`)

    // Storno + „Rechnung korrigieren“: open again, the corrected invoice bills it.
    const cancel = await admin.post(`/api/v1/documents/${draft.id}/cancel`, {
      reason: 'Menge falsch',
      reissue: true,
    })
    expect(cancel.statusCode, cancel.body).toBe(201)
    const result = cancel.json() as CancelInvoiceResult
    expect((await get(first.id)).deliveryNote?.billedIn).toBeNull()
    const reissueId = result.reissue?.id as string
    expect((await candidates(reissueId))[0]).toMatchObject({ inThisDocument: true, blocked: null })
    const again = await admin.post(`/api/v1/documents/${reissueId}/finalize`, {
      acknowledgeWarnings: true,
    })
    expect(again.statusCode, again.body).toBe(200)
    expect((await get(second.id)).deliveryNote?.billedIn?.number).toBe(again.json().number)
  })

  it('cancels an unbilled Lieferschein; its quantities count as not delivered again', async () => {
    // Billed (via the corrected invoice): no Storno.
    const billed = await admin.post(`/api/v1/documents/${first.id}/cancel-delivery-note`, {
      reason: 'falsch',
    })
    expect(billed.statusCode).toBe(409)
    expect(billed.json().detail).toMatch(/mit Rechnung .* abgerechnet/)

    const third = await create({ type: 'delivery_note', sourceDocumentId: contract.id })
    expect(third.items.filter((i) => i.positionType === 'item')).toEqual([])
    await admin.delete(`/api/v1/documents/${third.id}`)
    // Fresh order position, delivered once and cancelled.
    const ab = await create({ type: 'order_confirmation' })
    const units = (await admin.get('/api/v1/units')).json() as { id: string; symbol: string }[]
    await admin.post(`/api/v1/documents/${ab.id}/items`, {
      positionType: 'item',
      shortText: 'Silikon',
      quantity: '10',
      unitId: units.find((u) => u.symbol === 'm')?.id,
      unitPriceCents: 500,
    })
    expect((await admin.post(`/api/v1/documents/${ab.id}/finalize`, {})).statusCode).toBe(200)
    const note = await create({ type: 'delivery_note', sourceDocumentId: ab.id })
    expect((await admin.post(`/api/v1/documents/${note.id}/finalize`, {})).statusCode).toBe(200)
    expect(
      (await admin.post(`/api/v1/documents/${note.id}/cancel-delivery-note`, { reason: 'x' }))
        .statusCode,
    ).toBe(400)
    const cancelled = await admin.post(`/api/v1/documents/${note.id}/cancel-delivery-note`, {
      reason: 'Falsche Baustelle',
    })
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    expect(cancelled.json()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Falsche Baustelle',
    })
    expect(
      (await admin.post(`/api/v1/documents/${note.id}/cancel-delivery-note`, { reason: 'nochmal' }))
        .statusCode,
    ).toBe(409)
    const again = await create({ type: 'delivery_note', sourceDocumentId: ab.id })
    expect(quantities(again)).toEqual(['10'])
    // Cancelled Lieferscheine are not offered for billing; the DB refuses to reopen them.
    const draft = await invoiceDraft()
    expect((await candidates(draft.id)).map((n) => n.id)).not.toContain(note.id)
    await expect(
      h.adminSql`update document set status = 'finalized' where id = ${note.id}`,
    ).rejects.toThrow()
  })

  it('anonymises the receipt together with the document', async () => {
    const key = (
      await h.adminSql<{ key: string }[]>`
        select a.storage_key as key from delivery_receipt r
        join tenant_asset a on a.id = r.signature_asset_id where r.document_id = ${first.id}`
    )[0]?.key as string
    expect(existsSync(join(h.storageDir, 'objects', key))).toBe(true)
    await h.adminSql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update document set document_date = '2010-03-01', finalized_at = '2010-03-01'
               where id = ${first.id}`
      await tx`update document_artifact set locked_until = '2016-12-31' where document_id = ${first.id}`
    })
    const res = await admin.post('/api/v1/retention/purge', {
      documentIds: [first.id],
      confirm: true,
    })
    expect(res.json()).toEqual({ purged: 1, failed: [] })
    const [receipt] = await h.adminSql<{ name: string; asset: string | null }[]>`
      select signer_name as name, signature_asset_id as asset from delivery_receipt
      where document_id = ${first.id}`
    expect(receipt).toEqual({ name: 'Gelöscht', asset: null })
    const events = await h.adminSql<{ before: unknown; after: unknown }[]>`
      select before, after from audit_event where entity = 'delivery_receipt'`
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((e) => e.before === null && e.after === null)).toBe(true)
    expect(existsSync(join(h.storageDir, 'objects', key))).toBe(false)
  })
})

import { withTenant } from '@easybau/db'
import type {
  DocumentDetail,
  NotificationList,
  OfferLink,
  ProjectContract,
  PublicOffer,
} from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Online-Annahme (ADR 0015): Link, Annahme mit Unterschrift, Ablehnung, Widerruf durch Verbraucher,
 * Doppelklick, Folgen für Auftragsbestätigung und Rechnung, Anonymisierung, RLS.
 */
const SIGNATURE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
const NOTICE = 'Widerrufsrecht\nSie haben das Recht, binnen vierzehn Tagen zu widerrufen.'

describe.skipIf(!process.env.DATABASE_URL)('Online-Annahme (integration)', () => {
  let h: Harness
  let office: Client
  let customer: Client
  let person: string
  let company: string

  const day = (iso: string) => {
    h.clock.now = Date.parse(`${iso}T09:00:00Z`)
  }
  const get = async (id: string) =>
    (await office.get(`/api/v1/documents/${id}`)).json() as DocumentDetail
  const hints = async () =>
    ((await office.get('/api/v1/notifications')).json() as NotificationList).items
  const mails = (documentId: string) =>
    h.adminSql<{ to: string; subject: string; text: string; html: string; files: string[] }[]>`
      select to_address as "to", subject, body_text as text, body_html as html,
             array(select filename from email_attachment e where e.email_message_id = m.id
                   and content_id is null order by position) as files
      from email_message m where document_id = ${documentId} order by created_at`

  async function document(
    projectId: string,
    body: Record<string, unknown>,
    options: { contactId?: string; finalize?: boolean } = {},
  ) {
    const created = await office.post(`/api/v1/projects/${projectId}/documents`, body)
    expect(created.statusCode, created.body).toBe(201)
    const { id } = created.json() as DocumentDetail
    if (options.contactId)
      await office.patch(`/api/v1/documents/${id}`, { contactId: options.contactId })
    if (!body.sourceDocumentId)
      await office.post(`/api/v1/documents/${id}/items`, {
        positionType: 'lump_sum',
        shortText: 'Bad fliesen',
        quantity: '1',
        unitPriceCents: 1_000_000,
      })
    if (options.finalize !== false) {
      const done = await office.post(`/api/v1/documents/${id}/finalize`, {})
      expect(done.statusCode, done.body).toBe(200)
    }
    return id
  }
  const project = async (customerId: string) =>
    (await office.post('/api/v1/projects', { name: 'Badsanierung', customerId })).json()
      .id as string
  async function link(id: string, body: Record<string, unknown> = { consumer: false }) {
    const res = await office.post(`/api/v1/documents/${id}/offer-link`, body)
    expect(res.statusCode, res.body).toBe(201)
    return new URL((res.json() as OfferLink).url).hash.slice(1)
  }
  const call = (path: string, body: Record<string, unknown>) =>
    customer.post(`/api/v1/public/offer/${path}`, body)
  const accept = (token: string, body: Record<string, unknown> = {}) =>
    call('answer', { token, decision: 'accepted', name: 'Erika Muster', ...body })
  /** Consumer offer, accepted online by Erika Muster. */
  async function acceptedByConsumer() {
    const projectId = await project(person)
    const id = await document(projectId, { type: 'quote' }, { contactId: person })
    const token = await link(id, { consumer: true })
    const res = await accept(token, { email: 'erika@example.test', earlyStart: true })
    expect(res.statusCode, res.body).toBe(200)
    return { projectId, id, token, offer: res.json() as PublicOffer }
  }

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false, smtp: true })
    day('2026-12-28')
    office = new Client(h.app)
    customer = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Fliesen Huber GmbH' },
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
      email: 'info@huber.example',
      taxNumber: '25/123/45678',
      iban: 'DE89370400440532013000',
    })
    const address = [{ kind: 'main', street: 'Weg 1', postalCode: '30159', city: 'Hannover' }]
    person = (
      await office.post('/api/v1/contacts', {
        kind: 'person',
        firstName: 'Erika',
        lastName: 'Muster',
        addresses: address,
      })
    ).json().id
    company = (
      await office.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Wohnbau Nord eG',
        addresses: address,
      })
    ).json().id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('lets a business customer accept once, with signature and archived declaration', async () => {
    const id = await document(await project(company), { type: 'quote' }, { contactId: company })
    expect((await get(id)).offer).toMatchObject({ blocked: null, suggestConsumer: false })
    const token = await link(id)
    const offer = (await call('lookup', { token })).json() as PublicOffer
    expect(offer).toMatchObject({
      company: { name: 'Fliesen Huber GmbH' },
      type: 'quote',
      netCents: 1_000_000,
      grossCents: 1_190_000,
      consumer: false,
      withdrawalNotice: null,
      answer: null,
      items: [{ shortText: 'Bad fliesen', totalCents: 1_000_000 }],
    })
    // Nothing internal: no costs, margins, notes or people of the company.
    expect(JSON.stringify(offer)).not.toMatch(/cost|margin|markup|labor|Chef/i)
    const pdf = await call('pdf', { token })
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')

    // Double tap on „Zahlungspflichtig beauftragen“: one order, two times the same answer.
    const both = await Promise.all([
      accept(token, { signature: SIGNATURE, message: 'Bitte ab Februar' }),
      accept(token, { signature: SIGNATURE, message: 'Bitte ab Februar' }),
    ])
    expect(both.map((r) => r.statusCode)).toEqual([200, 200])
    expect(both[0]?.json().answer).toMatchObject({ decision: 'accepted', withdrawalUntil: null })
    expect((await call('answer', { token, decision: 'rejected', name: 'X' })).statusCode).toBe(409)
    // A business customer cannot withdraw here.
    expect((await call('withdraw', { token, name: 'X', email: 'x@example.test' })).statusCode).toBe(
      409,
    )

    const doc = await get(id)
    expect(doc.status).toBe('accepted')
    expect(doc.offer?.response).toMatchObject({
      name: 'Erika Muster',
      message: 'Bitte ab Februar',
      confirmation: null,
    })
    expect(await mails(id)).toHaveLength(0)
    const declaration = await office.get(`/api/v1/documents/${id}/offer-response/pdf`)
    expect(declaration.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    const answered = (await hints()).filter((n) => n.kind === 'offer_answered')
    expect(answered).toMatchObject([
      { title: expect.stringContaining('online angenommen'), route: `/dokumente/${id}` },
    ])
    // The office can no longer revoke the link or replace the ordered offer.
    expect((await office.delete(`/api/v1/documents/${id}/offer-link`)).statusCode).toBe(409)
    expect((await office.post(`/api/v1/documents/${id}/versions`)).statusCode).toBe(409)
  })

  it('refuses unreadable signatures, unknown, replaced and expired links', async () => {
    const id = await document(await project(company), { type: 'quote' }, { contactId: company })
    const old = await link(id)
    const token = await link(id, { consumer: false, expiresOn: '2027-01-05' })
    expect((await call('lookup', { token: old })).statusCode).toBe(410)
    expect((await call('lookup', { token: 'x'.repeat(43) })).statusCode).toBe(410)
    expect((await call('lookup', { token: 'kurz' })).statusCode).toBe(400)
    const broken = await accept(token, { signature: Buffer.from('kein Bild').toString('base64') })
    expect(broken.statusCode).toBe(400)
    expect(broken.json().errors.signature).toContain('neu zeichnen')
    expect((await get(id)).status).toBe('finalized')
    day('2027-01-06')
    const late = await accept(token)
    expect(late.statusCode).toBe(410)
    expect(late.json().detail).toContain('Fliesen Huber GmbH')
    day('2026-12-28')
    // Decided by hand meanwhile: the link is closed.
    await office.post(`/api/v1/documents/${id}/status`, { status: 'rejected' })
    expect((await accept(token)).statusCode).toBe(410)
    expect(
      (await office.post(`/api/v1/documents/${id}/offer-link`, { consumer: false })).statusCode,
    ).toBe(409)
  })

  it('never stores the token: neither in the link table nor as answer for repeats', async () => {
    const id = await document(await project(company), { type: 'quote' }, { contactId: company })
    const res = await office.post(
      `/api/v1/documents/${id}/offer-link`,
      { consumer: false },
      { 'idempotency-key': 'link-key-0001' },
    )
    expect(res.statusCode).toBe(201)
    const rows = await h.adminSql`select 1 from idempotency_key where key = 'link-key-0001'`
    expect(rows).toHaveLength(0)
    const draft = await document(
      await project(company),
      { type: 'quote' },
      { contactId: company, finalize: false },
    )
    expect(
      (await office.post(`/api/v1/documents/${draft}/offer-link`, { consumer: false })).statusCode,
    ).toBe(409)
    const invoice = await document(
      await project(company),
      { type: 'cost_estimate' },
      { contactId: company },
    )
    expect(
      (await office.post(`/api/v1/documents/${invoice}/offer-link`, { consumer: false }))
        .statusCode,
    ).toBe(409)
  })

  it('needs the Widerrufsbelehrung for consumers and freezes it in the link', async () => {
    const id = await document(await project(person), { type: 'quote' }, { contactId: person })
    expect((await get(id)).offer).toMatchObject({
      suggestConsumer: true,
      consumerBlocked: expect.stringContaining('Widerrufsbelehrung'),
    })
    expect(
      (await office.post(`/api/v1/documents/${id}/offer-link`, { consumer: true })).statusCode,
    ).toBe(409)
    const settings = (await office.get('/api/v1/settings/documents')).json()
    const save = (withdrawalNotice: string) =>
      office.put('/api/v1/settings/documents', { ...settings, withdrawalNotice })
    expect((await save(NOTICE)).json().withdrawalNotice).toBe(NOTICE)
    // An app window from before the update does not send the text: it stays.
    const { withdrawalNotice: _, defectTwoStep: __, ...before } = settings
    expect((await office.put('/api/v1/settings/documents', before)).json().withdrawalNotice).toBe(
      NOTICE,
    )

    const token = await link(id, { consumer: true })
    await save('Neuer Text')
    expect((await call('lookup', { token })).json().withdrawalNotice).toBe(NOTICE)
    await save(NOTICE)
    const missing = await accept(token)
    expect(missing.statusCode).toBe(400)
    expect(missing.json().errors.email).toBeTruthy()
  })

  it('confirms the order to a consumer and takes the withdrawal back to the offer', async () => {
    const { projectId, id, token, offer } = await acceptedByConsumer()
    // 28.12. + 14 days = Monday 11.01.
    expect(offer.answer).toMatchObject({
      withdrawalUntil: '2027-01-11',
      confirmationTo: 'erika@example.test',
      withdrawal: null,
    })
    const [mail] = await mails(id)
    expect(mail).toMatchObject({ to: 'erika@example.test' })
    expect(mail?.files).toHaveLength(2)
    expect(mail?.text).toContain('binnen vierzehn Tagen')
    expect(mail?.text).toContain(`/annahme#${token}`)
    expect(mail?.text).toContain('Ich verlange ausdrücklich')
    expect(mail?.html).toMatch(/<a href="[^"]+\/annahme#/)

    const draftOrder = await document(
      projectId,
      { type: 'order_confirmation', sourceDocumentId: id },
      { finalize: false },
    )
    day('2027-01-04')
    const withdraw = () =>
      call('withdraw', {
        token,
        name: 'Erika Muster',
        email: 'erika@example.test',
        message: 'Zu teuer',
      })
    const first = await withdraw()
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().answer.withdrawal).toMatchObject({ name: 'Erika Muster' })
    // Again after a lost answer: same time, no second receipt.
    expect((await withdraw()).json().answer.withdrawal).toEqual(first.json().answer.withdrawal)
    const receipts = (await mails(id)).slice(1)
    expect(receipts).toHaveLength(1)
    expect(receipts[0]?.subject).toContain('Widerruf')
    expect(receipts[0]?.text).toContain('04.01.2027, 10:00 Uhr')
    expect(receipts[0]?.text).toContain('Zu teuer')

    const doc = await get(id)
    expect(doc.status).toBe('rejected')
    expect(doc.offer?.response?.withdrawal).toMatchObject({ late: false, message: 'Zu teuer' })
    // Art. 15 DSGVO: the Auskunft names the answer and the withdrawal.
    const report = await office.get(`/api/v1/contacts/${doc.contact?.id}/privacy-report`)
    expect(JSON.parse(report.body)['Online-Antworten']).toContainEqual(
      expect.objectContaining({ Name: 'Erika Muster', 'Widerrufen am': '2027-01-04 10:00' }),
    )
    expect((await hints()).some((n) => n.title.startsWith('Widerruf:'))).toBe(true)
    // Neither the open draft nor a new Auftragsbestätigung may rest on it.
    const finalize = await office.post(`/api/v1/documents/${draftOrder}/finalize`, {})
    expect(finalize.statusCode).toBe(409)
    expect(finalize.json().detail).toContain('widerrufen')
    await office.delete(`/api/v1/documents/${draftOrder}`)
    const again = await office.post(`/api/v1/projects/${projectId}/documents`, {
      type: 'order_confirmation',
      sourceDocumentId: id,
    })
    expect(again.statusCode).toBe(409)
    day('2026-12-28')
  })

  it('records a withdrawal even when the order is confirmed and billed, and warns the office', async () => {
    const { projectId, id, token } = await acceptedByConsumer()
    const order = await document(projectId, { type: 'order_confirmation', sourceDocumentId: id })
    // Late, too: the page takes it, the office sees that the period was over.
    day('2027-01-20')
    const res = await call('withdraw', { token, name: 'Erika Muster', email: 'neu@example.test' })
    expect(res.statusCode, res.body).toBe(200)
    expect((await get(id)).status).toBe('accepted')
    expect((await get(order)).offer?.response?.withdrawal).toMatchObject({ late: true })
    const invoice = await document(
      projectId,
      { type: 'invoice', invoiceKind: 'standard', sourceDocumentId: order },
      { finalize: false },
    )
    const check = (await office.get(`/api/v1/documents/${invoice}/finalize-check`)).json()
    expect(JSON.stringify(check.warnings)).toContain('widerrufen')
    day('2026-12-28')
  })

  it('accepts and withdraws a Nachtrag as a whole', async () => {
    const projectId = await project(person)
    const quote = await document(projectId, { type: 'quote' }, { contactId: person })
    await office.post(`/api/v1/documents/${quote}/status`, { status: 'accepted' })
    const order = await document(projectId, { type: 'order_confirmation', sourceDocumentId: quote })
    const id = await document(projectId, {
      type: 'change_order',
      changeOrder: { contractDocumentId: order, basis: 'additional_work' },
    })
    const total = async () =>
      ((await office.get(`/api/v1/projects/${projectId}/contract`)).json() as ProjectContract)
        .totals.totalNetCents
    expect(await total()).toBe(1_000_000)
    const token = await link(id, { consumer: true })
    await accept(token, { email: 'erika@example.test' })
    expect(await total()).toBe(2_000_000)
    expect((await get(id)).status).toBe('accepted')
    // The customer's name is not copied into the Nachtrag data (it could not be anonymised there).
    const [meta] =
      await h.adminSql`select decided_by_name as by from change_order_meta where document_id = ${id}`
    expect(meta?.by).toBe('Kunde (online)')
    await call('withdraw', { token, name: 'Erika Muster', email: 'erika@example.test' })
    expect(await total()).toBe(1_000_000)
  })

  it('declines, and sends a lost confirmation again with a working link', async () => {
    const id = await document(await project(company), { type: 'quote' }, { contactId: company })
    const token = await link(id)
    const res = await call('answer', {
      token,
      decision: 'rejected',
      name: 'Max',
      message: 'Zu spät',
    })
    expect(res.json().answer).toMatchObject({ decision: 'rejected' })
    expect((await get(id)).status).toBe('rejected')

    const consumer = await acceptedByConsumer()
    const again = await office.post(`/api/v1/documents/${consumer.id}/offer-confirmation`, {
      to: 'richtig@example.test',
    })
    expect(again.statusCode, again.body).toBe(200)
    const last = (await mails(consumer.id)).at(-1)
    expect(last?.to).toBe('richtig@example.test')
    const token2 = /annahme#([\w-]{43})/.exec(last?.text ?? '')?.[1] as string
    expect(token2).not.toBe(consumer.token)
    for (const t of [consumer.token, token2])
      expect((await call('lookup', { token: t })).json().answer.decision).toBe('accepted')
  })

  it('anonymises the answer with the document and hides everything from other companies', async () => {
    const { id } = await acceptedByConsumer()
    const response = () =>
      h.adminSql`select signer_name as name, signer_email as email from offer_response where document_id = ${id}`
    await expect(
      h.adminSql`update offer_response set signer_name = 'X' where document_id = ${id}`,
    ).rejects.toThrow('not allowed')
    const [end] = await h.adminSql`select to_char(document_retention_end(${id}), 'YYYY-MM-DD') as d`
    expect(end?.d).toBe('2032-12-31')
    await h.adminSql`alter table document disable trigger user`
    await h.adminSql`alter table document enable trigger trg_offer_response_purge`
    await withTenant(
      h.sql,
      { tenantId: (await h.adminSql`select id from tenant`)[0]?.id },
      (tx) => tx`update document set purged_at = now() where id = ${id}`,
    )
    await h.adminSql`alter table document enable trigger user`
    expect(await response()).toMatchObject([{ name: 'Gelöscht', email: null }])
    const events = await h.adminSql`
      select count(*)::int as n from audit_event a join offer_response r on r.id = a.entity_id
      where a.entity = 'offer_response' and r.document_id = ${id} and (a.before is not null or a.after is not null)`
    expect(events[0]?.n).toBe(0)

    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`
        select (select count(*) from offer_link) + (select count(*) from offer_response) as n`,
    )
    expect(Number(seen[0]?.n)).toBe(0)
  })
})

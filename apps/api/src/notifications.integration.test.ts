import { withTenant } from '@easybau/db'
import type { NotificationList, NotificationSettings, ReportDetail } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Services } from './context.js'
import { notify, runDailyReminders } from './routes/notifications.js'
import { todayIn } from './routes/receivable-state.js'
import { Client, createHarness, type Harness } from './testing/harness.js'

const UBL = (
  number: string,
  net = '1000.00',
  category = 'S',
  rate = '19',
  tax = '190.00',
) => `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ID>${number}</cbc:ID>
  <cbc:IssueDate>2026-11-03</cbc:IssueDate>
  <cbc:DueDate>2026-11-17</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>Lindenweg</cbc:BuyerReference>
  <cac:AccountingSupplierParty><cac:Party>
    <cbc:EndpointID schemeID="EM">rechnung@trockenbau.example</cbc:EndpointID>
    <cac:PartyName><cbc:Name>Trockenbau Süd GmbH</cbc:Name></cac:PartyName>
    <cac:PostalAddress><cbc:StreetName>Gipsweg 3</cbc:StreetName><cbc:CityName>Hildesheim</cbc:CityName>
      <cbc:PostalZone>31134</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyTaxScheme><cbc:CompanyID>DE 123 456 789</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party><cac:PartyName><cbc:Name>Eingang Bau GmbH</cbc:Name></cac:PartyName></cac:Party></cac:AccountingCustomerParty>
  <cac:PaymentMeans><cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount><cbc:ID>DE02120300000000202051</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
  <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount>
    <cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">${net}</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${rate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>
    </cac:TaxSubtotal></cac:TaxTotal>
  <cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">${net}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">${net}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">${(Number(net) + Number(tax)).toFixed(2)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">${(Number(net) + Number(tax)).toFixed(2)}</cbc:PayableAmount></cac:LegalMonetaryTotal>
  <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="MTK">80</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">${net}</cbc:LineExtensionAmount>
    <cac:Item><cbc:Name>Trockenbauwände</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${rate}</cbc:Percent>
      <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="EUR">12.50</cbc:PriceAmount></cac:Price></cac:InvoiceLine>
</Invoice>`

/** Benachrichtigungen per E-Mail (Opt-in je Art), Eingangsrechnung eingegangen, Fristen in Berichten. */
describe.skipIf(!process.env.DATABASE_URL)('Benachrichtigungen (integration)', () => {
  let h: Harness
  let admin: Client
  let office: Client
  let projectId: string

  const outbox = () =>
    h.adminSql<{ to: string; subject: string; text: string }[]>`
      select to_address as to, subject, body_text as text from email_message
      where kind = 'notification' order by created_at`
  const upload = (number: string) =>
    admin.upload(
      `/api/v1/incoming-invoices?filename=${encodeURIComponent(`${number}.xml`)}`,
      Buffer.from(UBL(number)),
    )

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false, smtp: true, push: true })
    admin = new Client(h.app)
    await admin.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Eingang Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    projectId = (await admin.post('/api/v1/projects', { name: 'Lindenweg' })).json().id
    const invitation = await admin.post('/api/v1/invitations', {
      email: 'buero@example.test',
      roleKey: 'office_lead',
    })
    office = new Client(h.app)
    await office.post('/api/v1/invitations/accept', {
      token: new URL(invitation.json().acceptUrl).hash.slice(1),
      displayName: 'Olga',
      password: 'olga-passwort-123',
    })
  })

  afterAll(async () => {
    await h?.close()
  })

  it('tells the reviewers about a new incoming invoice and e-mails only who chose it', async () => {
    expect((await upload('ER-1')).statusCode).toBe(201)
    const list = (await office.get('/api/v1/notifications')).json() as NotificationList
    expect(list.items[0]).toMatchObject({
      kind: 'incoming_invoice',
      title: 'Eingangsrechnung Trockenbau Süd GmbH ER-1 zu prüfen',
      body: 'brutto 1.190,00 € · fällig 17.11.2026',
    })
    expect(list.items[0]?.route).toMatch(/^\/eingangsrechnungen\//)
    // Not to the person who uploaded it; no e-mail without opt-in.
    const own = (await admin.get('/api/v1/notifications')).json() as NotificationList
    expect(own.items.map((i) => i.kind)).not.toContain('incoming_invoice')
    expect(await outbox()).toEqual([])

    expect((await office.get('/api/v1/notifications/settings')).json()).toEqual({
      emailAvailable: true,
      email: [],
      digest: false,
      pushKey: expect.stringMatching(/^B[A-Za-z0-9_-]{86}$/),
      push: [],
    })
    expect(
      (await office.put('/api/v1/notifications/settings', { email: ['nonsense'] })).statusCode,
    ).toBe(400)
    const saved = await office.put('/api/v1/notifications/settings', {
      email: ['incoming_invoice', 'incoming_invoice'],
    })
    expect(saved.json() as NotificationSettings).toEqual({
      emailAvailable: true,
      email: ['incoming_invoice'],
      digest: false,
      pushKey: expect.any(String),
      push: [],
    })
    expect((await upload('ER-2')).statusCode).toBe(201)
    const mails = await outbox()
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({
      to: 'buero@example.test',
      subject: 'Test-ERP: Eingangsrechnung Trockenbau Süd GmbH ER-2 zu prüfen',
    })
    expect(mails[0]?.text).toContain('brutto 1.190,00 €')
  })

  it('reminds of a deadline in a report (Antwortfrist der Bedenkenanzeige)', async () => {
    const report = (
      await admin.post(`/api/v1/projects/${projectId}/reports`, {
        templateKey: 'concern_notice',
        reportDate: '2026-11-02',
      })
    ).json() as ReportDetail
    const etag = (await admin.get(`/api/v1/reports/${report.id}`)).headers.etag as string
    const res = await admin.patch(
      `/api/v1/reports/${report.id}`,
      { data: { deadline: { date: '2026-11-09' } } },
      { 'if-match': etag },
    )
    expect(res.statusCode, res.body).toBe(200)
    // The admin opened the list already today: deadlines are looked at again the next day.
    h.clock.now += 86_400_000
    const list = (await admin.get('/api/v1/notifications')).json() as NotificationList
    expect(list.items.find((i) => i.kind === 'report_deadline')).toMatchObject({
      title: 'Antwortfrist: Bedenkenanzeige gemäß VOB/B § 4 Abs. 3',
      body: 'Frist bis 09.11.2026',
      route: `/berichte/${report.id}`,
    })
  })

  it('reminds every morning without the app and sends one summary e-mail', async () => {
    const services = {
      sql: h.sql,
      now: () => h.clock.now,
      config: { APP_NAME: 'Test-ERP', SMTP_ENABLED: true, PUBLIC_URL: 'https://bau.example' },
    } as unknown as Services
    const saved = await office.put('/api/v1/notifications/settings', {
      email: ['incoming_invoice', 'report_deadline'],
      digest: true,
    })
    expect(saved.json()).toMatchObject({ digest: true })
    // Changing the kinds without `digest` keeps the choice.
    await office.put('/api/v1/notifications/settings', {
      email: ['incoming_invoice', 'report_deadline'],
    })
    // Before 06:00 (Berlin) nothing runs.
    const day = todayIn(h.clock.now + 86_400_000)
    h.clock.now = Date.parse(`${day}T04:00:00Z`)
    expect(await runDailyReminders(services)).toBe(0)
    h.clock.now = Date.parse(`${day}T07:00:00Z`)

    const report = (
      await office.post(`/api/v1/projects/${projectId}/reports`, {
        templateKey: 'concern_notice',
        reportDate: day,
      })
    ).json() as ReportDetail
    const etag = (await office.get(`/api/v1/reports/${report.id}`)).headers.etag as string
    await office.patch(
      `/api/v1/reports/${report.id}`,
      { data: { deadline: { date: day } } },
      { 'if-match': etag },
    )
    expect((await upload('ER-3')).statusCode).toBe(201)
    const before = (await outbox()).length

    expect(await runDailyReminders(services)).toBe(2)
    // Created by the nightly run, not by opening the list.
    const [deadline] = await h.adminSql<{ title: string }[]>`
      select title from notification where kind = 'report_deadline' and ref_id = ${report.id}`
    expect(deadline?.title).toBe('Antwortfrist: Bedenkenanzeige gemäß VOB/B § 4 Abs. 3')
    const mails = (await outbox()).slice(before)
    // ER-3 waited for the summary; ER-2 had already been e-mailed immediately.
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({
      to: 'buero@example.test',
      subject: 'Test-ERP: 2 neue Benachrichtigungen',
    })
    expect(mails[0]?.text).toContain('Eingangsrechnung Trockenbau Süd GmbH ER-3 zu prüfen')
    expect(mails[0]?.text).toContain(`https://bau.example/berichte/${report.id}`)
    expect(mails[0]?.text).not.toContain('ER-2')
    // Once a day.
    expect(await runDailyReminders(services)).toBe(0)
    expect((await outbox()).length).toBe(before + 1)
  })

  it('keeps one push subscription per device, only for the push services of the browsers', async () => {
    const keys = {
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    }
    const bad = await office.post('/api/v1/push/subscriptions', {
      endpoint: 'https://db.intern.example/x',
      keys,
    })
    expect(bad.statusCode).toBe(400)
    const endpoint = 'https://web.push.apple.com/QGeraet'
    expect((await office.post('/api/v1/push/subscriptions', { endpoint, keys })).statusCode).toBe(
      204,
    )
    // The same device after a logout and another login: it now belongs to the admin.
    expect((await admin.post('/api/v1/push/subscriptions', { endpoint, keys })).statusCode).toBe(
      204,
    )
    const rows = await h.adminSql<{ userId: string }[]>`
      select u.email as "userId" from push_subscription s join app_user u on u.id = s.user_id`
    expect(rows).toEqual([{ userId: 'chef@example.test' }])
    const saved = await office.put('/api/v1/notifications/settings', {
      email: ['incoming_invoice'],
      push: ['report_signed', 'report_signed'],
    })
    expect(saved.json()).toMatchObject({ push: ['report_signed'], digest: true })
    // Only the own subscription can be removed.
    const query = `?endpoint=${encodeURIComponent(endpoint)}`
    expect((await office.delete(`/api/v1/push/subscriptions${query}`)).statusCode).toBe(204)
    expect(await h.adminSql`select 1 from push_subscription`).toHaveLength(1)
    expect((await admin.delete(`/api/v1/push/subscriptions${query}`)).statusCode).toBe(204)
    expect(await h.adminSql`select 1 from push_subscription`).toHaveLength(0)
  })

  it('stops pushing to the devices of a person whose sessions an admin ended (lost phone)', async () => {
    const keys = {
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    }
    const endpoint = 'https://web.push.apple.com/QVerloren'
    expect((await office.post('/api/v1/push/subscriptions', { endpoint, keys })).statusCode).toBe(
      204,
    )
    expect(await h.adminSql`select 1 from push_subscription`).toHaveLength(1)
    const [user] = await h.adminSql<{ id: string }[]>`
      select id from app_user where email = 'buero@example.test'`
    expect((await admin.post(`/api/v1/users/${user?.id}/reset-mfa`, {})).statusCode).toBe(204)
    expect(await h.adminSql`select 1 from push_subscription`).toHaveLength(0)
  })

  it('keeps titles from outside text on one line and within the limits', async () => {
    const [user] = await h.adminSql<{ id: string; tenantId: string }[]>`
      select u.id, m.tenant_id as "tenantId" from app_user u join membership m on m.user_id = u.id
      where u.email = 'buero@example.test'`
    const { id, tenantId } = user as { id: string; tenantId: string }
    await withTenant(h.sql, { tenantId, userId: id }, (tx) =>
      notify(tx, tenantId, [id], {
        kind: 'incoming_invoice',
        refId: '0195f3c4-0000-7000-8000-00000000eeee',
        title: `Lieferant\r\nBcc: x@example.test ${'X'.repeat(400)}`,
        body: 'Y'.repeat(2000),
        route: '/',
      }),
    )
    const [row] = await h.adminSql<{ title: string; body: string }[]>`
      select title, body from notification where ref_id = '0195f3c4-0000-7000-8000-00000000eeee'`
    expect(row?.title).toMatch(/^Lieferant Bcc: /)
    expect(row?.title).toHaveLength(300)
    expect(row?.body).toHaveLength(1000)
  })
})

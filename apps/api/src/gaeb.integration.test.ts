import type { DocumentDetail, GaebImportResult } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

const item = (part: string, extra: string, qty: string, unit: string, text: string) =>
  `<Item ID="I${part}" RNoPart="${part}">${extra}<Qty>${qty}</Qty><QU>${unit}</QU>
     <Description><CompleteText><DetailTxt><Text><p><span>${text} – Langtext</span></p></Text></DetailTxt>
     <OutlineText><OutlTxt><TextOutlTxt><span>${text}</span></TextOutlTxt></OutlTxt></OutlineText></CompleteText></Description></Item>`

const x83 = (unit = 'm2') => `<?xml version="1.0" encoding="UTF-8"?>
<GAEB xmlns="http://www.gaeb.de/GAEB_DA_XML/DA83/3.2">
  <GAEBInfo><Version>3.2</Version><VersDate>2013-10</VersDate></GAEBInfo>
  <PrjInfo><NamePrj>Rathaus</NamePrj></PrjInfo>
  <Award><DP>83</DP>
    <BoQ ID="BoQ_7"><BoQInfo><Name>Fliesenarbeiten</Name>
      <BoQBkdn><Type>BoQLevel</Type><Length>2</Length><Num>Yes</Num></BoQBkdn>
      <BoQBkdn><Type>Item</Type><Length>4</Length><Num>Yes</Num></BoQBkdn></BoQInfo>
      <BoQBody>
        <BoQCtgy ID="C1" RNoPart="01"><LblTx><span>Boden</span></LblTx><BoQBody><Itemlist>
          ${item('0010', '', '12.500', unit, 'Fliesen verlegen')}
          ${item('0020', '<Provis>WithoutTotal</Provis>', '5', 'St', 'Fliesen ersetzen')}
        </Itemlist></BoQBody></BoQCtgy>
        <BoQCtgy ID="C2" RNoPart="02"><LblTx><span>Wand</span></LblTx><BoQBody><Itemlist>
          ${item('0010', '<LumpSumItem>Yes</LumpSumItem>', '1', 'psch', 'Fugen')}
        </Itemlist></BoQBody></BoQCtgy>
      </BoQBody></BoQ></Award></GAEB>`

/** GAEB: X83 → quote with the OZ of the tender → X84 with prices; unknown units block. */
describe.skipIf(!process.env.DATABASE_URL)('GAEB (integration)', () => {
  let h: Harness
  let admin: Client
  let projectId: string

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    admin = new Client(h.app)
    await admin.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Fliesen Huber GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    projectId = (await admin.post('/api/v1/projects', { name: 'Rathaus' })).json().id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('previews, refuses unknown units and imports as a quote with the tender OZ', async () => {
    const url = `/api/v1/projects/${projectId}/gaeb-import`
    const unknown = (await admin.post(url, { xml: x83('Rolle5'), dryRun: false })).json()
    expect(unknown).toMatchObject({ unknownUnits: ['Rolle5'], documentId: null })
    expect(unknown.problems[0]).toContain('Einheit „Rolle5“ ist unbekannt')
    expect((await admin.post(url, { xml: '<GAEB/>' })).statusCode).toBe(400)
    // The original goes to the Ablage: a name that does not fit the content is refused (no 500).
    expect((await admin.post(url, { xml: x83(), filename: 'lv.pdf' })).statusCode).toBe(400)

    const preview = (await admin.post(url, { xml: x83() })).json() as GaebImportResult
    expect(preview).toMatchObject({ dryRun: true, phase: '83', titles: 2, items: 3, problems: [] })
    expect(preview.documentId).toBeNull()

    const res = await admin.post(url, { xml: x83(), dryRun: false })
    expect(res.statusCode, res.body).toBe(201)
    const docId = (res.json() as GaebImportResult).documentId as string
    const doc = (await admin.get(`/api/v1/documents/${docId}`)).json() as DocumentDetail
    expect(doc).toMatchObject({ type: 'quote', subject: 'Fliesenarbeiten', gaeb: true })
    expect(
      doc.items.map((i) => [i.oz, i.positionType, i.quantity, i.unit?.symbol ?? null]),
    ).toEqual([
      ['01', 'title', null, null],
      ['01.0010', 'item', '12.5', 'm²'],
      ['01.0020', 'optional', '5', 'Stk.'],
      ['02', 'title', null, null],
      ['02.0010', 'lump_sum', '1', 'psch'],
    ])
    expect(doc.items[1]?.longText).toBe('Fliesen verlegen – Langtext')
  })

  it('keeps the OZ when priced and writes the bid as X84', async () => {
    const [summary] = (await admin.get(`/api/v1/projects/${projectId}/documents`)).json() as {
      id: string
    }[]
    const id = summary?.id as string
    const doc = (await admin.get(`/api/v1/documents/${id}`)).json() as DocumentDetail
    const price = async (oz: string, cents: number) => {
      const target = doc.items.find((i) => i.oz === oz)
      const res = await admin.patch(`/api/v1/documents/${id}/items/${target?.id}`, {
        unitPriceCents: cents,
      })
      expect(res.statusCode, res.body).toBe(200)
      return res.json() as DocumentDetail
    }
    await price('01.0010', 4590)
    await price('01.0020', 1200)
    const priced = await price('02.0010', 25000)
    expect(priced.items.map((i) => i.oz)).toEqual(['01', '01.0010', '01.0020', '02', '02.0010'])

    const bid = await admin.get(`/api/v1/documents/${id}/gaeb.x84`)
    expect(bid.statusCode, bid.body).toBe(200)
    expect(bid.headers['content-disposition']).toContain('.x84')
    expect(bid.body).toContain('<DP>84</DP>')
    expect(bid.body).toContain('<Name1>Fliesen Huber GmbH</Name1>')
    expect(bid.body).toContain('<BoQ ID="BoQ_7">')
    expect(bid.body).toContain('RNoPart="0010"><UP>45.90</UP><IT>573.75</IT>')
    // Bedarfsposition is priced but not in the totals: 573.75 + 250.00.
    expect(bid.body).toContain('<BoQInfo><Name>Fliesenarbeiten</Name>')
    expect(bid.body).toMatch(/<Totals><Total>823.75<\/Total><\/Totals><\/BoQInfo>/)

    // A position added by hand has no tender OZ and cannot be bid.
    await admin.post(`/api/v1/documents/${id}/items`, {
      positionType: 'item',
      shortText: 'Zusatz',
      quantity: '1',
      unitId: priced.items[2]?.unit?.id,
      unitPriceCents: 100,
    })
    const refused = await admin.get(`/api/v1/documents/${id}/gaeb.x84`)
    expect(refused.statusCode).toBe(409)
    expect(refused.json().detail).toContain('Zusatz')
  })

  it('turns the award (X86) into the order confirmation from the GAEB quote', async () => {
    const customerId = (
      await admin.post('/api/v1/contacts', {
        kind: 'organization',
        organizationName: 'Stadt Hannover',
        addresses: [
          { kind: 'main', street: 'Trammplatz 2', postalCode: '30159', city: 'Hannover' },
        ],
      })
    ).json().id
    const project = (await admin.post('/api/v1/projects', { name: 'Schule', customerId })).json().id
    const url = `/api/v1/projects/${project}/gaeb-import`
    const original = Buffer.from(x83(), 'utf8').toString('base64')
    const imported = await admin.post(url, {
      xml: x83(),
      dryRun: false,
      filename: 'Ausschreibung.x83',
      original,
    })
    const quoteId = (imported.json() as GaebImportResult).documentId as string
    const quote = (await admin.get(`/api/v1/documents/${quoteId}`)).json() as DocumentDetail
    const at = (oz: string) => quote.items.find((i) => i.oz === oz)?.id
    const units = (await admin.get('/api/v1/units')).json() as { id: string; symbol: string }[]
    // 01.0010 calculated: 30 min × 40 €/h + 20 % = 24,00 €.
    const calc = await admin.post(
      `/api/v1/documents/${quoteId}/items/${at('01.0010')}/calculation`,
      {
        lines: [
          {
            kind: 'labor',
            quantity: '30',
            unitId: units.find((u) => u.symbol === 'min')?.id,
            unitCostCents: 4000,
            markupPercent: '20',
          },
        ],
      },
    )
    expect(calc.statusCode, calc.body).toBe(200)
    await admin.patch(`/api/v1/documents/${quoteId}/items/${at('01.0020')}`, {
      unitPriceCents: 1200,
    })
    await admin.patch(`/api/v1/documents/${quoteId}/items/${at('02.0010')}`, {
      unitPriceCents: 25000,
    })

    const x86 = x83()
      .replace('DA83/3.2', 'DA86/3.2')
      .replace('<DP>83', '<DP>86')
      .replace('<Qty>12.500</Qty>', '<Qty>13</Qty><UP>25.00</UP>')
      .replace(
        '<Provis>WithoutTotal</Provis>',
        '<Provis>WithoutTotal</Provis><ProvisAccpt>Yes</ProvisAccpt>',
      )
      .replace(
        '<LumpSumItem>Yes</LumpSumItem>',
        '<NotAppl>Yes</NotAppl><LumpSumItem>Yes</LumpSumItem>',
      )
    // The quote is still a draft: no award without a finished GAEB quote.
    const early = (await admin.post(url, { xml: x86 })).json() as GaebImportResult
    expect(early.problems[0]).toContain('kein fertiggestelltes GAEB-Angebot')

    const fin = await admin.post(`/api/v1/documents/${quoteId}/finalize`, {
      acknowledgeWarnings: true,
    })
    expect(fin.statusCode, fin.body).toBe(200)
    const preview = (await admin.post(url, { xml: x86 })).json() as GaebImportResult
    expect(preview.problems).toEqual([])
    expect(preview.award?.quoteId).toBe(quoteId)
    expect(preview.award?.deviations.map((d) => [d.oz, d.kind, d.from, d.to])).toEqual([
      ['01.0010', 'quantity', '12.5', '13'],
      ['01.0010', 'price', '2400', '2500'],
      ['01.0020', 'accepted', null, null],
      ['02.0010', 'removed', null, null],
    ])
    // An award with a position the quote does not have is refused.
    const extra = (
      await admin.post(url, { xml: x86.replace('RNoPart="0020"', 'RNoPart="0030"') })
    ).json() as GaebImportResult
    expect(extra.problems).toContain('Position 01.0030 des Auftrags fehlt im Angebot.')

    const res = await admin.post(url, { xml: x86, dryRun: false, filename: 'Auftrag.x86' })
    expect(res.statusCode, res.body).toBe(201)
    const result = res.json() as GaebImportResult
    expect(result.hints).toEqual([])
    const ab = (await admin.get(`/api/v1/documents/${result.documentId}`)).json() as DocumentDetail
    expect(ab.type).toBe('order_confirmation')
    expect(
      ab.items.map((i) => [i.oz, i.positionType, i.quantity, i.unitPriceCents, i.totalCents]),
    ).toEqual([
      ['01', 'title', null, null, null],
      ['01.0010', 'item', '13', 2500, 32_500],
      ['01.0020', 'item', '5', 1200, 6_000],
      ['02', 'title', null, null, null],
    ])
    // The awarded price came from scaled Zuschläge: the Kalkulation (costs) is kept.
    expect(ab.items[1]?.costLines.map((l) => l.markupPercent)).toEqual(['25'])

    // An awarded price of 0 cannot come from Zuschläge: the Kalkulation goes, the price is set.
    const free = await admin.post(url, {
      xml: x86.replace('<UP>25.00</UP>', '<UP>0</UP>'),
      dryRun: false,
      filename: 'Auftrag.x86',
    })
    expect(free.statusCode, free.body).toBe(201)
    expect((free.json() as GaebImportResult).hints[0]).toContain('01.0010')
    const second = (
      await admin.get(`/api/v1/documents/${(free.json() as GaebImportResult).documentId}`)
    ).json() as DocumentDetail
    expect(second.items[1]).toMatchObject({ unitPriceCents: 0, costLines: [] })

    const folders = (await admin.get(`/api/v1/projects/${project}/folders`)).json() as {
      id: string
      name: string
    }[]
    const gaeb = folders.find((f) => f.name === 'GAEB')?.id
    const files = (
      await admin.get(`/api/v1/projects/${project}/files?folderId=${gaeb}`)
    ).json() as {
      filename: string
    }[]
    expect(files.map((f) => f.filename).sort()).toEqual([
      'Auftrag.x86',
      'Auftrag.x86',
      'Ausschreibung.x83',
    ])
  })
})

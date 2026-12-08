import type {
  CatalogImportResult,
  CatalogItem,
  CatalogPriceChange,
  WageGroup,
} from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/** Stammdaten als CSV (P2.12): export, import with preview, update of prices. */
describe.skipIf(!process.env.DATABASE_URL)('Stammdaten CSV (integration)', () => {
  let h: Harness
  let admin: Client
  let worker: Client

  const items = async (kind: 'service' | 'material') =>
    (await admin.get(`/api/v1/catalog/items?kind=${kind}`)).json() as CatalogItem[]

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    admin = new Client(h.app)
    await admin.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Stamm Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    const invite = await admin.post('/api/v1/invitations', {
      email: 'monteur@example.test',
      roleKey: 'team_member',
    })
    worker = new Client(h.app)
    await worker.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName: 'Monteur',
      password: 'monteur-passwort-1',
    })
  })

  afterAll(async () => {
    await h?.close()
  })

  const FILE = [
    'Art;Warengruppe;Art.-Nr.;Hersteller;EAN;Bezeichnung;Langtext;ME;Einkaufspreis;Aufschlag;VK;Gebinde',
    'Material;Fliesen;F-100;Keramo;4006381333931;Bodenfliese 30x60;"grau, matt";m²;"1.234,50";20;;',
    'Material;Fliesen;F-200;Keramo;;Wandfliese 20x40;;m²;18,00;;25,00;1,44',
    'Leistung;Sanitär;;;;Silikonfuge erneuern;;m;;;12,50;',
    'Material;;F-300;;;Kleber;;Sack;abc;;;',
    'Material;;F-400;;;Fugenmasse;;Kiste;5;;;',
    'Material;Fliesen;F-200;Keramo;;doppelt;;m²;1;;;',
    'Werkzeug;;;;;Hammer;;Stk;1;;;',
    ';;;;;;;;;;;',
  ].join('\r\n')

  it('previews an import without saving anything', async () => {
    expect((await worker.post('/api/v1/catalog/import', { csv: FILE })).statusCode).toBe(403)
    const res = await admin.post('/api/v1/catalog/import', { csv: FILE })
    expect(res.statusCode, res.body).toBe(200)
    const preview = res.json() as CatalogImportResult
    expect(preview).toMatchObject({ dryRun: true, created: 3, updated: 0, skipped: 1, errors: 3 })
    expect(preview.newFolders).toEqual(['Material: Fliesen', 'Leistung: Sanitär'])
    expect(preview.rows.map((r) => [r.line, r.action])).toEqual([
      [2, 'create'],
      [3, 'create'],
      [4, 'create'],
      [5, 'error'],
      [6, 'error'],
      [7, 'skip'],
      [8, 'error'],
    ])
    expect(preview.rows[3]?.message).toBe('EK: „abc“ ist keine Zahl.')
    expect(preview.rows[4]?.message).toMatch(/Unbekannte Einheit „Kiste“/)
    expect(preview.rows[6]?.message).toMatch(/Unbekannte Art „Werkzeug“/)
    expect(await items('material')).toEqual([])
    expect(
      (await admin.post('/api/v1/catalog/import', { csv: 'Name;Preis\r\nx;1' })).statusCode,
    ).toBe(400)
  })

  it('imports, exports and updates prices', async () => {
    const res = (
      await admin.post('/api/v1/catalog/import', { csv: FILE, dryRun: false })
    ).json() as CatalogImportResult
    expect(res).toMatchObject({ dryRun: false, created: 3, errors: 3 })
    const materials = await items('material')
    const floor = materials.find((m) => m.articleNo === 'F-100')
    // EK 1234,50 + default Zuschlag of materials (EK × 1,2 with 20 %)
    expect(floor).toMatchObject({
      shortText: 'Bodenfliese 30x60',
      longText: 'grau, matt',
      manufacturer: 'Keramo',
      ean: '4006381333931',
      costCents: 123_450,
      markupPercent: '20',
      priceCents: 148_140,
    })
    expect(materials.find((m) => m.articleNo === 'F-200')).toMatchObject({
      costCents: 1800,
      priceCents: 2500,
      packSize: '1.44',
    })
    expect((await items('service')).map((s) => [s.shortText, s.priceCents])).toEqual([
      ['Silikonfuge erneuern', 1250],
    ])

    const exported = await admin.get('/api/v1/catalog/export.csv?kind=material')
    expect(exported.statusCode).toBe(200)
    expect(exported.headers['content-disposition']).toMatch(/Stammdaten_\d{4}-\d{2}-\d{2}\.csv/)
    const lines = exported.body.replace('﻿', '').trim().split('\r\n')
    expect(lines[0]).toBe(
      'Art;Ordner;Artikelnummer;Hersteller;EAN;Kurztext;Langtext;Einheit;EK;Zuschlag %;VK;Gebindeinhalt;Kostenart;Menge;Lohngruppe',
    )
    expect(lines).toContain(
      'Material;Fliesen;F-100;Keramo;4006381333931;Bodenfliese 30x60;grau, matt;m²;1234,50;20;1481,40;;;;',
    )

    // The export is the template: a second import skips, with updateExisting it updates prices
    const again = (
      await admin.post('/api/v1/catalog/import', { csv: exported.body, dryRun: false })
    ).json() as CatalogImportResult
    expect(again).toMatchObject({ created: 0, skipped: 2 })
    const changed = exported.body.replace('1234,50;20;1481,40', '1300,00;20;')
    const updated = (
      await admin.post('/api/v1/catalog/import', {
        csv: changed,
        dryRun: false,
        updateExisting: true,
      })
    ).json() as CatalogImportResult
    expect(updated).toMatchObject({ created: 0, updated: 2 })
    expect((await items('material')).find((m) => m.articleNo === 'F-100')).toMatchObject({
      costCents: 130_000,
      priceCents: 156_000,
    })
  })

  it('carries Kalkulation, Unterordner and Preisverlauf; archives and skips archived entries', async () => {
    const group = (
      await admin.post('/api/v1/settings/wage-groups', {
        name: 'Facharbeiter',
        costPerHourCents: 3000,
        markupPercent: '50',
        isActive: true,
      })
    ).json() as WageGroup
    const file = [
      'Art;Ordner;Artikelnummer;Kurztext;Einheit;EK;Zuschlag %;VK;Kostenart;Menge;Lohngruppe',
      `Leistung;Fliesen > Wand > Bad;L-1;Wand fliesen;m²;;;;;;`,
      `Bestandteil;;;Fliesenleger;h;45,00;;;Lohn;0,8;${group?.name}`,
      'Bestandteil;;;Kleber;kg;1,50;10;;Material;4;',
      'Bestandteil;;;Kleber;kg;x;;;Material;4;',
      'Leistung;Fliesen > Wand;L-2;Sockel;m;;;;;;',
      'Bestandteil;;;Fliesenleger;h;45;;;Zauberei;1;',
    ].join('\r\n')
    const preview = (
      await admin.post('/api/v1/catalog/import', { csv: file })
    ).json() as CatalogImportResult
    expect(preview.rows.map((r) => [r.line, r.action])).toEqual([
      [2, 'error'],
      [6, 'error'],
    ])
    expect(preview.rows[0]?.message).toMatch(/^Zeile 5: Menge, EK oder Zuschlag/)
    expect(preview.rows[1]?.message).toMatch(/Unbekannte Kostenart „Zauberei“/)
    // Without the broken rows: two levels of Unterordner below the existing „Fliesen“.
    const good = file
      .split('\r\n')
      .filter((_, i) => i !== 4 && i !== 6)
      .join('\r\n')
    const done = (
      await admin.post('/api/v1/catalog/import', { csv: good, dryRun: false })
    ).json() as CatalogImportResult
    expect(done, JSON.stringify(done.rows)).toMatchObject({ created: 2, errors: 0 })
    expect(done.newFolders).toEqual([
      'Leistung: Fliesen',
      'Leistung: Fliesen > Wand',
      'Leistung: Fliesen > Wand > Bad',
    ])
    const services = await items('service')
    const wall = services.find((s) => s.articleNo === 'L-1') as CatalogItem
    expect(
      wall.components.map((c) => [c.kind, c.quantity, c.unitCostCents, c.wageGroupId]),
    ).toEqual([
      ['labor', '0.8', 4500, group?.id],
      ['material', '4', 150, null],
    ])
    expect(wall.priceCents).toBeGreaterThan(0)

    // Export writes the Kalkulation below its entry and the folder path; the round trip is stable.
    const exported = (await admin.get('/api/v1/catalog/export.csv?kind=service')).body
    const lines = exported.replace('﻿', '').trim().split('\r\n')
    const at = lines.findIndex((l) => l.includes(';L-1;'))
    expect(lines[at]).toMatch(/^Leistung;Fliesen > Wand > Bad;L-1;/)
    expect(lines[at + 1]).toBe(`Bestandteil;;;;;Fliesenleger;;Std;45,00;;;;Lohn;0,8;${group.name}`)
    expect(lines[at + 2]).toBe('Bestandteil;;;;;Kleber;;kg;1,50;10;;;Material;4;')
    // Without price.view (Teamleitung): no Bestandteile in the export, and no EK in the Preisverlauf.
    const invite = await admin.post('/api/v1/invitations', {
      email: 'team@example.test',
      roleKey: 'team_lead',
    })
    const lead = new Client(h.app)
    await lead.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName: 'Team',
      password: 'team-passwort-123',
    })
    expect((await lead.get('/api/v1/catalog/export.csv?kind=service')).body).not.toMatch(
      /Bestandteil/,
    )

    // Re-import with a changed Kalkulation replaces it; the Preisverlauf records the change as CSV.
    const changed = exported.replace(';Std;45,00;', ';Std;50,00;')
    const again = (
      await admin.post('/api/v1/catalog/import', {
        csv: changed,
        dryRun: false,
        updateExisting: true,
      })
    ).json() as CatalogImportResult
    expect(again.rows.find((r) => r.name === 'Wand fliesen')).toMatchObject({
      action: 'update',
      message: '2 Bestandteile',
    })
    const history = (
      await admin.get(`/api/v1/catalog/items/${wall.id}/prices`)
    ).json() as CatalogPriceChange[]
    expect(history.map((h) => h.source)).toEqual(['csv', 'csv'])
    expect(history[0]?.priceCents).toBeGreaterThan(history[1]?.priceCents ?? 0)
    expect(history[0]?.changedBy).toBe('Chef')
    const hidden = (
      await lead.get(`/api/v1/catalog/items/${wall.id}/prices`)
    ).json() as CatalogPriceChange[]
    expect(hidden[0]?.costCents).toBeNull()
    // Only the EK changes: without price.view not even the when and who.
    await h.adminSql`update catalog_item set cost_cents = cost_cents + 1 where id = ${wall.id}`
    expect((await admin.get(`/api/v1/catalog/items/${wall.id}/prices`)).json()).toHaveLength(3)
    expect((await lead.get(`/api/v1/catalog/items/${wall.id}/prices`)).json()).toHaveLength(2)

    // An archived entry with the same Artikelnummer is not created again.
    // Archivieren: out of the list, in the archived list, still readable, not editable.
    expect((await lead.post(`/api/v1/catalog/items/${wall.id}/archive`)).statusCode).toBe(403)
    const archivedItem = await admin.post(`/api/v1/catalog/items/${wall.id}/archive`)
    expect(archivedItem.statusCode, archivedItem.body).toBe(200)
    expect((archivedItem.json() as CatalogItem).archivedAt).not.toBeNull()
    expect((await admin.post(`/api/v1/catalog/items/${wall.id}/archive`)).statusCode).toBe(409)
    expect((await items('service')).map((i) => i.id)).not.toContain(wall.id)
    const inArchive = (
      await admin.get('/api/v1/catalog/items?kind=service&archived=true')
    ).json() as CatalogItem[]
    expect(inArchive.map((i) => i.id)).toEqual([wall.id])
    expect((await admin.get(`/api/v1/catalog/items/${wall.id}`)).statusCode).toBe(200)
    expect(
      (await admin.patch(`/api/v1/catalog/items/${wall.id}`, { shortText: 'x' })).statusCode,
    ).toBe(404)
    const archived = (
      await admin.post('/api/v1/catalog/import', { csv: changed, updateExisting: true })
    ).json() as CatalogImportResult
    expect(archived.rows.find((r) => r.name === 'Wand fliesen')).toMatchObject({
      action: 'skip',
      message: expect.stringMatching(/archiviert; bitte .* wiederherstellen/),
    })
    // Wiederherstellen: back in the list with Kalkulation and Preisverlauf.
    const restored = await admin.post(`/api/v1/catalog/items/${wall.id}/unarchive`)
    expect((restored.json() as CatalogItem).archivedAt).toBeNull()
    expect((restored.json() as CatalogItem).components).toHaveLength(2)
    expect((await admin.post(`/api/v1/catalog/items/${wall.id}/unarchive`)).statusCode).toBe(404)
    expect((await items('service')).map((i) => i.id)).toContain(wall.id)
  })
})

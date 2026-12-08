import type { Tx } from '@easybau/db'
import { Decimal, toCents } from '@easybau/domain'
import { csv, germanAmount, parseCsv } from '@easybau/exports'
import {
  CATALOG_CSV_COLUMNS,
  type CatalogImportResult,
  type CatalogImportRow,
  catalogExportQuery,
  importCatalogCsvRequest,
  type UpdateCatalogItemRequest,
  updateCatalogItemRequest,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { inTenant, requirePermission, type Services } from '../context.js'
import { HttpError, parse } from '../http.js'
import { saveItem } from './catalog.js'
import { todayIn } from './receivable-state.js'

/**
 * Stammdaten als CSV (P2.12): export of Leistungen/Materialien and import with preview (like
 * the contact import). Unterordner as path "Fliesen > Wand". The Kalkulation travels as rows
 * with Art „Bestandteil“ below their entry (only for roles with price.view); an entry with
 * Kalkulation is only changed by Bestandteile from the file, never by bare prices. Archived
 * entries are recognized and skipped (restore them in the Stammdaten).
 */

type Column = (typeof CATALOG_CSV_COLUMNS)[number]
const MAX_ROWS = 10_000

const normalize = (header: string) =>
  header
    .toLowerCase()
    .replace(/[\s.\-_%]/g, '')
    .replace('ß', 'ss')
const ALIASES: Record<string, Column> = {
  ...Object.fromEntries(CATALOG_CSV_COLUMNS.map((c) => [normalize(c), c])),
  typ: 'Art',
  kategorie: 'Ordner',
  gruppe: 'Ordner',
  warengruppe: 'Ordner',
  artikelnr: 'Artikelnummer',
  artnr: 'Artikelnummer',
  nummer: 'Artikelnummer',
  bezeichnung: 'Kurztext',
  name: 'Kurztext',
  beschreibung: 'Langtext',
  me: 'Einheit',
  mengeneinheit: 'Einheit',
  einkaufspreis: 'EK',
  zuschlag: 'Zuschlag %',
  aufschlag: 'Zuschlag %',
  verkaufspreis: 'VK',
  preis: 'VK',
  gebinde: 'Gebindeinhalt',
  gtin: 'EAN',
}

/** "1.234,56", "1234,56", "1234.56", "12 €" → Decimal; '' → null; invalid → undefined. */
function germanNumber(value: string): Decimal | null | undefined {
  const v = value.replace(/[\s€%]/g, '')
  if (!v) return null
  const normalized = v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return undefined
  return new Decimal(normalized)
}

const KIND_LABEL = { service: 'Leistung', material: 'Material' } as const
const COST_KIND_LABEL = {
  labor: 'Lohn',
  material: 'Material',
  equipment: 'Gerät',
  subcontract: 'Fremdleistung',
  other: 'Sonstiges',
} as const
type CostKind = keyof typeof COST_KIND_LABEL
/** Unterordner in the column „Ordner“: "Fliesen > Wand". */
const PATH_SEPARATOR = ' > '

function kindOf(value: string, fallback: 'service' | 'material') {
  const v = value.trim().toLowerCase()
  if (!v) return fallback
  if (v.startsWith('l') || v === 'service') return 'service'
  if (v.startsWith('m')) return 'material'
  if (v.startsWith('b') || v === 'component') return 'component'
  return null
}

function costKindOf(value: string): CostKind | null {
  const v = value.trim().toLowerCase()
  const found = Object.entries(COST_KIND_LABEL).find(
    ([key, label]) => key === v || label.toLowerCase() === v,
  )
  return found ? (found[0] as CostKind) : null
}

type Line = { line: number; cells: string[] }

async function importCatalog(
  tx: Tx,
  auth: Parameters<typeof saveItem>[1],
  input: ReturnType<typeof importCatalogCsvRequest.parse>,
): Promise<CatalogImportResult> {
  const [header, ...lines] = parseCsv(input.csv)
  if (!header) throw new HttpError(400, 'Die Datei ist leer.', { csv: 'Keine Zeilen gefunden.' })
  const columns = header.map((h) => ALIASES[normalize(h)] ?? null)
  if (!columns.includes('Kurztext') || !columns.includes('Einheit')) {
    throw new HttpError(
      400,
      'Die Kopfzeile braucht mindestens „Kurztext“ und „Einheit“. Bitte die Vorlage aus dem Export verwenden.',
      { csv: 'Unbekannte Spalten.' },
    )
  }
  if (lines.length > MAX_ROWS) {
    throw new HttpError(400, `Höchstens ${MAX_ROWS} Einträge je Import.`, {
      csv: 'Zu viele Zeilen.',
    })
  }
  // Preisverlauf: price changes of this import are marked as CSV (trigger, migration 0065).
  if (!input.dryRun) await tx`select set_config('app.price_source', 'csv', true)`
  const units = await tx<{ id: string; symbol: string; name: string; aliases: string[] }[]>`
    select id, symbol, name, aliases from unit where is_active`
  const unitOf = (value: string) => {
    const v = value.trim().toLowerCase()
    return units.find(
      (u) =>
        u.symbol.toLowerCase() === v ||
        u.name.toLowerCase() === v ||
        u.aliases.some((a) => a.toLowerCase() === v),
    )
  }
  const wageGroups = new Map(
    (await tx<{ id: string; name: string }[]>`select id, lower(name) as name from wage_group`).map(
      (w) => [w.name, w.id],
    ),
  )
  const newFolders: string[] = []
  // Ordner with Unterordnern: key "kind|path" (lower case) → id (null: created only in the preview).
  const folders = new Map(
    (
      await tx<{ id: string; kind: string; path: string }[]>`
        with recursive tree as (
          select id, kind, lower(name) as path from catalog_folder where parent_id is null
          union all
          select f.id, f.kind, t.path || ${PATH_SEPARATOR} || lower(f.name)
          from catalog_folder f join tree t on t.id = f.parent_id
        )
        select id, kind, path from tree`
    ).map((f) => [`${f.kind}|${f.path}`, f.id as string | null]),
  )
  const folderFor = async (kind: 'service' | 'material', value: string) => {
    const segments = value
      .split('>')
      .map((s) => s.trim())
      .filter(Boolean)
    let parentId: string | null = null
    for (const [depth, segment] of segments.entries()) {
      const path = segments.slice(0, depth + 1)
      const key = `${kind}|${path.join(PATH_SEPARATOR).toLowerCase()}`
      if (!folders.has(key)) {
        newFolders.push(`${KIND_LABEL[kind]}: ${path.join(PATH_SEPARATOR)}`)
        let id: string | null = null
        if (!input.dryRun) {
          const [created] = await tx<{ id: string }[]>`
            insert into catalog_folder (tenant_id, parent_id, kind, name, sort)
            values (${auth.tenantId}, ${parentId}, ${kind}, ${segment},
                    (select coalesce(max(sort), 0) + 10 from catalog_folder
                     where kind = ${kind} and parent_id is not distinct from ${parentId}))
            returning id`
          id = (created as { id: string }).id
        }
        folders.set(key, id)
      }
      parentId = folders.get(key) ?? null
    }
    return parentId
  }
  const existing = await tx<
    {
      id: string
      kind: string
      article: string | null
      key: string
      calculated: boolean
      archived: boolean
    }[]
  >`
    select i.id, i.kind, lower(i.article_no) as article, lower(i.short_text) || '|' || i.unit_id as key,
           exists (select 1 from catalog_component c where c.catalog_item_id = i.id) as calculated,
           i.archived_at is not null as archived
    from catalog_item i order by i.archived_at nulls first`
  // Active entries win over archived ones with the same key (first one stays in the map).
  const byArticle = new Map<string, (typeof existing)[number]>()
  const byKey = new Map<string, (typeof existing)[number]>()
  for (const e of existing) {
    if (e.article && !byArticle.has(`${e.kind}|${e.article}`))
      byArticle.set(`${e.kind}|${e.article}`, e)
    if (!byKey.has(`${e.kind}|${e.key}`)) byKey.set(`${e.kind}|${e.key}`, e)
  }
  const seen = new Set<string>()
  const rows: CatalogImportRow[] = []

  // Bestandteil rows belong to the Leistung/Material above them.
  const entries: { item: Line; components: Line[] }[] = []
  for (const [index, cells] of lines.entries()) {
    if (cells.every((cell) => !cell.trim())) continue
    const line = { line: index + 2, cells }
    const art = (cells[columns.indexOf('Art')] ?? '').trim()
    if (art && kindOf(art, input.kind) === 'component') {
      const current = entries.at(-1)
      if (current) current.components.push(line)
      else {
        rows.push({
          line: line.line,
          name: (cells[columns.indexOf('Kurztext')] ?? '').trim() || '–',
          action: 'error',
          message: 'Ein Bestandteil braucht darüber eine Leistung oder ein Material.',
        })
      }
    } else entries.push({ item: line, components: [] })
  }

  for (const { item, components: componentLines } of entries) {
    const get = (column: Column, cells = item.cells) =>
      (cells[columns.indexOf(column)] ?? '').trim()
    const name = get('Kurztext') || '–'
    const row = (action: CatalogImportRow['action'], message: string | null) =>
      rows.push({ line: item.line, name, action, message })
    const kind = kindOf(get('Art'), input.kind)
    if (!kind || kind === 'component') {
      row('error', `Unbekannte Art „${get('Art')}“ (Leistung, Material oder Bestandteil).`)
      continue
    }
    const unit = unitOf(get('Einheit'))
    if (!unit) {
      row(
        'error',
        `Unbekannte Einheit „${get('Einheit')}“. Bitte unter Einstellungen › Einheiten anlegen.`,
      )
      continue
    }
    const cost = germanNumber(get('EK'))
    const markup = germanNumber(get('Zuschlag %'))
    const price = germanNumber(get('VK'))
    const pack = germanNumber(get('Gebindeinhalt'))
    const bad = (
      [
        ['EK', cost],
        ['Zuschlag %', markup],
        ['VK', price],
        ['Gebindeinhalt', pack],
      ] as const
    ).find(([, v]) => v === undefined)
    if (bad) {
      row('error', `${bad[0]}: „${get(bad[0])}“ ist keine Zahl.`)
      continue
    }
    // Kalkulation: costs are visible only with price.view, so only such roles may import them.
    if (componentLines.length && !auth.permissions.has('price.view')) {
      row(
        'error',
        'Bestandteile (Kalkulation) dürfen nur Personen mit Einblick in die Preise importieren.',
      )
      continue
    }
    const components: NonNullable<UpdateCatalogItemRequest['components']> = []
    let componentError: string | null = null
    for (const c of componentLines) {
      const at = `Zeile ${c.line}: `
      const costKind = costKindOf(get('Kostenart', c.cells))
      const quantity = germanNumber(get('Menge', c.cells) || '1')
      const unitCost = germanNumber(get('EK', c.cells))
      const componentMarkup = germanNumber(get('Zuschlag %', c.cells))
      const unitName = get('Einheit', c.cells)
      const componentUnit = unitName ? unitOf(unitName) : null
      const group = get('Lohngruppe', c.cells)
      if (!costKind) {
        componentError = `${at}Unbekannte Kostenart „${get('Kostenart', c.cells)}“ (Lohn, Material, Gerät, Fremdleistung, Sonstiges).`
      } else if (!quantity || unitCost === undefined || componentMarkup === undefined) {
        componentError = `${at}Menge, EK oder Zuschlag ist keine Zahl.`
      } else if (componentUnit === undefined) {
        componentError = `${at}Unbekannte Einheit „${unitName}“.`
      } else if (group && !wageGroups.has(group.toLowerCase())) {
        componentError = `${at}Unbekannte Lohngruppe „${group}“.`
      } else {
        components.push({
          kind: costKind,
          description: get('Kurztext', c.cells) || null,
          quantity: quantity.toString(),
          unitId: componentUnit?.id ?? null,
          unitCostCents: Number(toCents((unitCost ?? new Decimal(0)).mul(100))),
          markupPercent: componentMarkup ? componentMarkup.toFixed(4) : null,
          wageGroupId:
            costKind === 'labor' && group ? (wageGroups.get(group.toLowerCase()) ?? null) : null,
        })
        continue
      }
      break
    }
    if (componentError) {
      row('error', componentError)
      continue
    }
    const folderName = get('Ordner')
    const request: UpdateCatalogItemRequest = {
      shortText: get('Kurztext'),
      longText: get('Langtext') || null,
      unitId: unit.id,
      articleNo: get('Artikelnummer') || null,
      manufacturer: get('Hersteller') || null,
      ean: get('EAN') || null,
      ...(cost ? { costCents: Number(toCents(cost.mul(100))) } : {}),
      ...(markup ? { markupPercent: markup.toFixed(4) } : {}),
      ...(price ? { priceCents: Number(toCents(price.mul(100))) } : {}),
      packSize: pack ? pack.toString() : null,
      ...(components.length ? { components } : {}),
    }
    const parsed = updateCatalogItemRequest.safeParse(request)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      row('error', `${issue?.path.join('.') || 'Zeile'}: ${issue?.message ?? 'ungültig'}`)
      continue
    }
    const article = request.articleNo?.toLowerCase()
    const key = `${kind}|${article ? `a:${article}` : `k:${name.toLowerCase()}|${unit.id}`}`
    if (seen.has(key)) {
      row('skip', 'Steht weiter oben schon in der Datei.')
      continue
    }
    seen.add(key)
    const match = article
      ? byArticle.get(`${kind}|${article}`)
      : byKey.get(`${kind}|${name.toLowerCase()}|${unit.id}`)
    if (match?.archived) {
      row(
        'skip',
        'Ein archivierter Eintrag hat dieselbe Artikelnummer bzw. denselben Kurztext; er wird nicht neu angelegt.',
      )
      continue
    }
    if (match && !input.updateExisting) {
      row(
        'skip',
        article
          ? `Artikelnummer ${request.articleNo} gibt es schon.`
          : 'Diesen Eintrag gibt es schon.',
      )
      continue
    }
    // A Kalkulation is only replaced by Bestandteile from the file, never by bare prices.
    if (match?.calculated && !components.length) {
      row('skip', 'Der Eintrag hat eine Kalkulation; Preise bitte im Eintrag ändern.')
      continue
    }
    const folderId = folderName ? await folderFor(kind, folderName) : null
    if (!input.dryRun) {
      await saveItem(
        tx,
        auth,
        kind,
        { ...parsed.data, ...(folderName ? { folderId } : {}) },
        match?.id,
      )
    }
    row(match ? 'update' : 'create', components.length ? `${components.length} Bestandteile` : null)
  }
  rows.sort((a, b) => a.line - b.line)
  return {
    dryRun: input.dryRun,
    created: rows.filter((r) => r.action === 'create').length,
    updated: rows.filter((r) => r.action === 'update').length,
    skipped: rows.filter((r) => r.action === 'skip').length,
    errors: rows.filter((r) => r.action === 'error').length,
    newFolders,
    rows,
  }
}

export function registerCatalogCsvRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/catalog/export.csv', async (request, reply) => {
    const auth = requirePermission(request, 'catalog.read')
    const { kind } = parse(catalogExportQuery, request.query)
    const prices = auth.permissions.has('price.view')
    const rows = await inTenant(
      services,
      auth,
      (tx) => tx<
        (Record<string, string | null> & { components: Record<string, string | null>[] })[]
      >`
        with recursive tree as (
          select id, name as path from catalog_folder where parent_id is null
          union all
          select f.id, t.path || ${PATH_SEPARATOR} || f.name from catalog_folder f join tree t on t.id = f.parent_id
        )
        select i.kind, t.path as folder, i.article_no as article, i.manufacturer, i.ean,
               i.short_text as short, i.long_text as long, u.symbol as unit,
               i.cost_cents::text as cost, trim_scale(i.markup_percent)::text as markup,
               i.price_cents::text as price, trim_scale(i.pack_size)::text as pack,
               coalesce((select json_agg(json_build_object(
                          'kind', c.cost_kind, 'description', c.description,
                          'quantity', trim_scale(c.quantity)::text, 'unit', cu.symbol,
                          'cost', c.unit_cost_cents::text, 'markup', trim_scale(c.markup_percent)::text,
                          'wageGroup', w.name) order by c.sort, c.id)
                         from catalog_component c left join unit cu on cu.id = c.unit_id
                         left join wage_group w on w.id = c.wage_group_id
                         where c.catalog_item_id = i.id), '[]') as components
        from catalog_item i join unit u on u.id = i.unit_id
        left join tree t on t.id = i.folder_id
        where i.archived_at is null and (${kind ?? null}::text is null or i.kind = ${kind ?? null})
        order by i.kind desc, lower(t.path), lower(i.short_text), i.id`,
    )
    const body = csv(
      CATALOG_CSV_COLUMNS,
      rows.flatMap((r) => [
        [
          KIND_LABEL[r.kind as 'service' | 'material'],
          r.folder,
          r.article,
          r.manufacturer,
          r.ean,
          r.short,
          r.long,
          r.unit,
          // EK and markup only for roles with price.view (security audit run-1).
          prices ? germanAmount(r.cost ?? '0') : null,
          prices ? (r.markup ?? '0').replace('.', ',') : null,
          germanAmount(r.price ?? '0'),
          r.pack?.replace('.', ',') ?? null,
          null,
          null,
          null,
        ],
        // Kalkulation: costs, so only with price.view.
        ...(prices ? r.components : []).map((c) => [
          'Bestandteil',
          null,
          null,
          null,
          null,
          c.description,
          null,
          c.unit,
          germanAmount(c.cost ?? '0'),
          c.markup?.replace('.', ',') ?? null,
          null,
          null,
          COST_KIND_LABEL[c.kind as CostKind],
          c.quantity?.replace('.', ',') ?? null,
          c.wageGroup,
        ]),
      ]),
      { spreadsheet: true },
    )
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="Stammdaten_${todayIn(services.now())}.csv"`,
      )
      .send(`﻿${body}`)
  })

  app.post(
    '/api/v1/catalog/import',
    // The CSV (≤ 10 MB) travels as JSON string: quotes and umlauts can double its size.
    { bodyLimit: 21 * 1024 * 1024 },
    async (request): Promise<CatalogImportResult> => {
      const auth = requirePermission(request, 'catalog.write')
      const input = parse(importCatalogCsvRequest, request.body)
      return inTenant(services, auth, (tx) => importCatalog(tx, auth, input))
    },
  )
}

import type { Tx } from '@easybau/db'
import { CalculationError, Decimal, scaleMarkupPercent, toCents } from '@easybau/domain'
import {
  GaebError,
  type GaebLv,
  type GaebMeta,
  type GaebNode,
  readGaeb,
  toGaebX84,
} from '@easybau/einvoice'
import { type GaebDeviation, type GaebImportResult, gaebImportRequest } from '@easybau/schemas'
import { detectFileType, sanitizeFilename } from '@easybau/storage'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  requirePermission,
  requireVisibleProject,
  type Services,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { createDocument, recalculate } from './documents.js'
import { contentDisposition, storeGeneratedFile } from './files.js'
import { todayOf } from './receivable-state.js'

/**
 * GAEB DA XML 3.2/3.3/3.4 (Entscheidungen Nutzer): an LV (X81–X83) becomes a new quote in the
 * project, keeping the Ordnungszahlen; the priced quote goes back to the client as bid (X84). The
 * award (X86) becomes the order confirmation from that quote, with the awarded quantities and
 * prices – the differences are shown first. The original file is kept in the project's Ablage.
 */

const projectParam = z.object({ id: z.uuid('Ungültige ID.') })
const documentParam = z.object({ id: z.uuid('Ungültige ID.') })
const PRICED = ['item', 'lump_sum', 'optional', 'alternative']
const COUNTED = ['item', 'lump_sum']
const FOLDER = 'GAEB'
// Far above real LVs; protects the request from a crafted file with countless positions.
const MAX_NODES = 20_000

type AwardItem = Extract<GaebNode, { kind: 'item' }>
const itemsOf = (nodes: GaebNode[]): AwardItem[] =>
  nodes.flatMap((n) => (n.kind === 'title' ? itemsOf(n.children) : n.kind === 'item' ? [n] : []))
const priceCents = (euro: string) => toCents(new Decimal(euro).mul(100))
const same = (a: string, b: string) => new Decimal(a).eq(b)

interface QuoteItem {
  id: string
  oz: string
  type: string
  shortText: string
  quantity: string
  unitPriceCents: string
}

/** The GAEB quote of the project the award belongs to: same LV id, else the only one. */
async function quoteFor(tx: Tx, projectId: string, lv: GaebLv) {
  const quotes = await tx<{ id: string; number: string | null; boqId: string }[]>`
    select id, number, gaeb->>'boqId' as "boqId" from document
    where project_id = ${projectId} and type = 'quote' and gaeb is not null
      and status in ('finalized', 'sent', 'accepted')
    order by created_at desc`
  return quotes.find((q) => q.boqId === lv.meta.boqId) ?? (quotes.length === 1 ? quotes[0] : null)
}

/** Differences between award and quote; positions of the award missing in the quote are problems. */
function compareAward(quote: QuoteItem[], lv: GaebLv) {
  const awarded = new Map(itemsOf(lv.nodes).map((i) => [i.oz, i]))
  const quoted = new Set(quote.map((q) => q.oz))
  const problems = [...awarded.keys()]
    .filter((oz) => !quoted.has(oz))
    .map((oz) => `Position ${oz} des Auftrags fehlt im Angebot.`)
  const deviations: GaebDeviation[] = []
  for (const q of quote) {
    const a = awarded.get(q.oz)
    const base = { oz: q.oz, shortText: q.shortText }
    if (!a || a.award?.notApplicable || (q.type === 'alternative' && !a.award?.accepted)) {
      deviations.push({ ...base, kind: 'removed', from: null, to: null })
      continue
    }
    if ((q.type === 'alternative' || q.type === 'optional') && a.award?.accepted)
      deviations.push({ ...base, kind: 'accepted', from: null, to: null })
    if (!same(a.quantity, q.quantity))
      deviations.push({ ...base, kind: 'quantity', from: q.quantity, to: a.quantity })
    const up = a.award?.unitPrice
    if (up && priceCents(up).toString() !== q.unitPriceCents)
      deviations.push({
        ...base,
        kind: 'price',
        from: q.unitPriceCents,
        to: priceCents(up).toString(),
      })
  }
  return { deviations, problems }
}

/**
 * Applies the award to the order confirmation (a copy of the quote). A changed price of a
 * calculated position scales its Zuschläge (the costs stay); if that does not reach the price to the
 * cent, the Kalkulation is removed and the awarded price set (named in the hints).
 */
async function applyAward(tx: Tx, abId: string, deviations: GaebDeviation[]) {
  const items = new Map(
    (
      await tx<{ id: string; oz: string; unitPriceCents: string; calculated: boolean }[]>`
        select i.id, i.oz, coalesce(i.unit_price_cents, 0)::text as "unitPriceCents",
               exists (select 1 from item_calc_component c where c.document_item_id = i.id) as calculated
        from document_item i where i.document_id = ${abId} and i.oz is not null`
    ).map((i) => [i.oz, i]),
  )
  const priced: { id: string; oz: string; target: string }[] = []
  for (const d of deviations) {
    const item = items.get(d.oz)
    if (!item) continue
    if (d.kind === 'removed') await tx`delete from document_item where id = ${item.id}`
    else if (d.kind === 'accepted')
      await tx`update document_item set position_type = 'item' where id = ${item.id}`
    else if (d.kind === 'quantity')
      await tx`update document_item set quantity = ${d.to} where id = ${item.id}`
    else if (!item.calculated || item.unitPriceCents === '0')
      await tx`update document_item set unit_price_cents = ${d.to} where id = ${item.id}`
    else {
      const ratio = new Decimal(d.to as string).div(item.unitPriceCents)
      const lines = await tx<{ id: string; markup: string }[]>`
        select id, markup_percent::text as markup from item_calc_component
        where document_item_id = ${item.id}`
      try {
        for (const line of lines)
          await tx`update item_calc_component set markup_percent = ${scaleMarkupPercent(line.markup, ratio)}
                   where id = ${line.id}`
      } catch (error) {
        if (!(error instanceof CalculationError)) throw error
      }
      priced.push({ id: item.id, oz: d.oz, target: d.to as string })
    }
  }
  await recalculate(tx, abId)
  const hints: string[] = []
  for (const p of priced) {
    const [row] = await tx<{ up: string }[]>`
      select coalesce(unit_price_cents, 0)::text as up from document_item where id = ${p.id}`
    if (row?.up === p.target) continue
    await tx`delete from item_calc_component where document_item_id = ${p.id}`
    await tx`update document_item set unit_price_cents = ${p.target} where id = ${p.id}`
    hints.push(
      `Position ${p.oz}: Der beauftragte Preis ließ sich nicht über die Zuschläge erreichen, die Kalkulation wurde entfernt.`,
    )
  }
  if (hints.length) await recalculate(tx, abId)
  return hints
}

type Unit = { id: string; symbol: string; name: string; aliases: string[]; unece: string }

async function unitResolver(tx: Tx) {
  const units = await tx<Unit[]>`
    select id, symbol, name, aliases, unece_code as unece from unit where is_active`
  const key = (value: string) => value.trim().toLowerCase().replace(/\.$/, '')
  const byKey = new Map<string, Unit>()
  for (const u of units) for (const k of [u.symbol, u.name, ...u.aliases]) byKey.set(key(k), u)
  return (value: string) => byKey.get(key(value))
}

function count(nodes: GaebNode[], acc = { titles: 0, items: 0, texts: 0, units: [] as string[] }) {
  for (const node of nodes) {
    if (node.kind === 'title') {
      acc.titles++
      count(node.children, acc)
    } else if (node.kind === 'item') {
      acc.items++
      acc.units.push(node.unit)
    } else acc.texts++
  }
  return acc
}

async function insertNodes(
  tx: Tx,
  auth: AuthContext,
  documentId: string,
  nodes: GaebNode[],
  parentId: string | null,
  unitOf: (value: string) => Unit | undefined,
  taxRate: string,
) {
  for (const [index, node] of nodes.entries()) {
    const unit = node.kind === 'item' ? (unitOf(node.unit) as Unit) : null
    const [row] = await tx<{ id: string }[]>`
      insert into document_item ${tx({
        tenant_id: auth.tenantId,
        document_id: documentId,
        parent_id: parentId,
        sort: (index + 1) * 10,
        position_type: node.kind === 'item' ? node.positionType : node.kind,
        oz: node.kind === 'text' ? null : node.oz,
        short_text: node.kind === 'title' ? node.text : node.shortText,
        long_text: node.kind === 'title' ? null : node.longText,
        quantity: node.kind === 'item' ? node.quantity : null,
        unit_id: unit?.id ?? null,
        unit_symbol: unit?.symbol ?? null,
        unit_unece_code: unit?.unece ?? null,
        unit_price_cents: node.kind === 'item' ? 0 : null,
        tax_rate_percent: node.kind === 'item' ? taxRate : null,
        calc_mode: node.kind === 'item' ? 'unit_price' : null,
      })}
      returning id`
    if (node.kind === 'title') {
      await insertNodes(tx, auth, documentId, node.children, row?.id ?? null, unitOf, taxRate)
    }
  }
}

export function registerGaebRoutes(app: FastifyInstance, services: Services) {
  // LVs with long texts exceed the default 1 MB body limit.
  app.post(
    '/api/v1/projects/:id/gaeb-import',
    // Text plus the original as Base64.
    { bodyLimit: 26 * 1024 * 1024 },
    async (request, reply): Promise<GaebImportResult> => {
      const auth = requirePermission(request, 'document.write')
      const { id } = parse(projectParam, request.params)
      const input = parse(gaebImportRequest, request.body)
      let lv: ReturnType<typeof readGaeb>
      try {
        lv = readGaeb(input.xml)
      } catch (error) {
        if (error instanceof GaebError)
          throw new HttpError(400, error.message, { xml: error.message })
        throw error
      }
      const { titles, items, texts } = count(lv.nodes)
      if (titles + items + texts > MAX_NODES)
        throw new HttpError(
          400,
          `Höchstens ${MAX_NODES} Positionen und Titel je Leistungsverzeichnis.`,
        )
      // The original goes to the Ablage: same size and type rules as an upload.
      const original = {
        filename: sanitizeFilename(input.filename ?? `GAEB.x${lv.phase}`),
        data: input.original
          ? Buffer.from(input.original, 'base64')
          : Buffer.from(input.xml, 'utf8'),
      }
      if (original.data.length > services.config.UPLOAD_MAX_MB * 1024 * 1024)
        throw new HttpError(
          413,
          `Die Datei ist zu groß (höchstens ${services.config.UPLOAD_MAX_MB} MB).`,
        )
      if (!detectFileType(original.filename, original.data.subarray(0, 4096)))
        throw new HttpError(400, 'Der Dateityp wird nicht unterstützt.', {
          filename: 'Bitte die GAEB-Datei (.x83, .x86) wählen.',
        })
      const keepOriginal = (tx: Tx) =>
        storeGeneratedFile(tx, services, auth, id, { folderName: FOLDER, ...original })
      const result = await inTenant(services, auth, async (tx): Promise<GaebImportResult> => {
        const project = await requireVisibleProject(tx, auth, id)
        if (project.archived) {
          throw new HttpError(409, 'Das Projekt ist archiviert. Bitte zuerst wiederherstellen.')
        }
        const summary = {
          dryRun: input.dryRun,
          phase: lv.phase,
          version: lv.meta.version,
          projectName: lv.meta.projectName,
          boqName: lv.meta.boqName,
        }
        if (lv.phase === '86') {
          const { units: _, ...stats } = count(lv.nodes)
          const quote = await quoteFor(tx, id, lv)
          if (!quote) {
            return {
              ...summary,
              ...stats,
              unknownUnits: [],
              problems: [
                'Im Projekt gibt es kein fertiggestelltes GAEB-Angebot zu diesem Auftrag. Bitte zuerst das Leistungsverzeichnis (X83) einlesen und das Angebot fertigstellen.',
              ],
              documentId: null,
              award: null,
              hints: [],
            }
          }
          const quoteItems = await tx<QuoteItem[]>`
            select id, oz, position_type as type, short_text as "shortText",
                   trim_scale(coalesce(quantity, 0))::text as quantity,
                   coalesce(unit_price_cents, 0)::text as "unitPriceCents"
            from document_item
            where document_id = ${quote.id} and oz is not null and position_type = any(${PRICED})
            order by oz`
          const { deviations, problems } = compareAward(quoteItems, lv)
          problems.push(...lv.problems)
          let documentId: string | null = null
          let hints: string[] = []
          if (!input.dryRun && !problems.length) {
            documentId = await createDocument(tx, auth, id, {
              type: 'order_confirmation',
              sourceDocumentId: quote.id,
            })
            hints = await applyAward(tx, documentId, deviations)
            await keepOriginal(tx)
          }
          return {
            ...summary,
            ...stats,
            unknownUnits: [],
            problems,
            documentId,
            award: { quoteId: quote.id, quoteNumber: quote.number, deviations },
            hints,
          }
        }
        const unitOf = await unitResolver(tx)
        const stats = count(lv.nodes)
        const unknownUnits = [...new Set(stats.units.filter((u) => !unitOf(u)))]
        const problems = [
          ...(stats.items ? [] : ['Das Leistungsverzeichnis enthält keine Positionen.']),
          ...unknownUnits.map(
            (u) =>
              `Einheit „${u || '(leer)'}“ ist unbekannt. Bitte in Einstellungen › Einheiten mit diesem Kürzel anlegen.`,
          ),
          ...lv.problems,
        ]
        let documentId: string | null = null
        if (!input.dryRun && !problems.length) {
          documentId = await createDocument(tx, auth, id, {
            type: 'quote',
            subject: (lv.meta.boqName || lv.meta.projectName || undefined)?.slice(0, 300),
          })
          const [rate] = await tx<{ percent: string }[]>`
            select trim_scale(percent)::text as percent from tax_rate where is_default limit 1`
          await insertNodes(tx, auth, documentId, lv.nodes, null, unitOf, rate?.percent ?? '19')
          await tx`update document set gaeb = ${tx.json(lv.meta as never)} where id = ${documentId}`
          await recalculate(tx, documentId)
          await keepOriginal(tx)
        }
        return {
          ...summary,
          titles: stats.titles,
          items: stats.items,
          texts: stats.texts,
          unknownUnits,
          problems,
          documentId,
          award: null,
          hints: [],
        }
      })
      return reply.code(result.documentId ? 201 : 200).send(result)
    },
  )

  app.get('/api/v1/documents/:id/gaeb.x84', async (request, reply) => {
    const auth = requirePermission(request, 'document.read')
    const { id } = parse(documentParam, request.params)
    const { xml, filename } = await inTenant(services, auth, async (tx) => {
      const [doc] = await tx<
        {
          type: string
          number: string | null
          gaeb: GaebMeta | null
          projectId: string
          projectName: string
        }[]
      >`
        select d.type, d.number, d.gaeb, p.id as "projectId", p.name as "projectName"
        from document d join project p on p.id = d.project_id
        where d.id = ${id}`
      if (!doc) throw notFound('Das Dokument')
      await requireVisibleProject(tx, auth, doc.projectId)
      if (doc.type !== 'quote' || !doc.gaeb) {
        throw new HttpError(
          409,
          'Ein GAEB-Angebot (X84) gibt es nur für Angebote aus einem GAEB-Import.',
        )
      }
      const items = await tx<
        { oz: string | null; type: string; shortText: string | null; up: string; total: string }[]
      >`
        select oz, position_type as type, short_text as "shortText",
               coalesce(unit_price_cents, 0)::text as up, coalesce(total_cents, 0)::text as total
        from document_item where document_id = ${id} and position_type = any(${PRICED})
        order by oz`
      const missing = items.filter((i) => !i.oz)
      if (missing.length) {
        throw new HttpError(
          409,
          `Positionen ohne GAEB-OZ können nicht abgegeben werden: ${missing.map((i) => i.shortText).join(', ')}. Bitte entfernen.`,
        )
      }
      const [tenant] = await tx<
        { name: string; street: string; postalCode: string; city: string }[]
      >`
        select name, coalesce(street, '') as street, coalesce(postal_code, '') as "postalCode",
               coalesce(city, '') as city
        from tenant where id = ${auth.tenantId}`
      try {
        return {
          filename: `${doc.number ?? 'Angebot'}.x84`,
          xml: toGaebX84({
            meta: doc.gaeb,
            projectName: doc.projectName,
            date: todayOf(tx),
            programName: services.config.APP_NAME,
            bidder: tenant as NonNullable<typeof tenant>,
            items: items.map((i) => ({
              oz: i.oz as string,
              unitPriceCents: BigInt(i.up),
              totalCents: BigInt(i.total),
              counted: COUNTED.includes(i.type),
              markup: doc.gaeb?.markups?.includes(i.oz as string) ?? false,
            })),
          }),
        }
      } catch (error) {
        if (error instanceof GaebError) throw new HttpError(409, error.message)
        throw error
      }
    })
    return reply
      .header('content-type', 'application/xml; charset=utf-8')
      .header('content-disposition', contentDisposition('attachment', filename))
      .send(xml)
  })
}

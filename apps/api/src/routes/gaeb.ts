import type { Tx } from '@easybau/db'
import { GaebError, type GaebMeta, type GaebNode, readGaeb, toGaebX84 } from '@easybau/einvoice'
import { type GaebImportResult, gaebImportRequest } from '@easybau/schemas'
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
import { contentDisposition } from './files.js'
import { todayOf } from './receivable-state.js'

/**
 * GAEB DA XML 3.2/3.3 (Entscheidung Nutzer): an LV (X81–X83) becomes a new quote in the project,
 * keeping the Ordnungszahlen; the priced quote goes back to the client as bid (X84).
 */

const projectParam = z.object({ id: z.uuid('Ungültige ID.') })
const documentParam = z.object({ id: z.uuid('Ungültige ID.') })
const PRICED = ['item', 'lump_sum', 'optional', 'alternative']
const COUNTED = ['item', 'lump_sum']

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
    { bodyLimit: 11 * 1024 * 1024 },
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
      const result = await inTenant(services, auth, async (tx) => {
        const project = await requireVisibleProject(tx, auth, id)
        if (project.archived) {
          throw new HttpError(409, 'Das Projekt ist archiviert. Bitte zuerst wiederherstellen.')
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
        }
        return {
          dryRun: input.dryRun,
          phase: lv.phase,
          version: lv.meta.version,
          projectName: lv.meta.projectName,
          boqName: lv.meta.boqName,
          titles: stats.titles,
          items: stats.items,
          texts: stats.texts,
          unknownUnits,
          problems,
          documentId,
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

import {
  CalculationError,
  COUNTED_POSITION_TYPES,
  compareVersions,
  Decimal,
  type PositionType,
  scaleMarkupPercent,
  targetPriceRatios,
  toCents,
  type VersionItem,
} from '@easybau/domain'
import {
  type TargetPriceResult,
  targetPriceRequest,
  type VersionComparison,
  type VersionItemDto,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { inTenant, requirePermission, type Services } from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { restrictedContact, usableContact } from './contacts.js'
import { copyItems, loadDocument, lockDraft, recalculate, sendDocument } from './documents.js'

/**
 * Angebot (P2.12): Zielpreis („Preis anpassen“) and Angebotsversionen.
 *
 * Zielpreis: positions with Kalkulation keep their costs; the Zuschläge of their cost lines are
 * scaled so the net total reaches the target (domain `targetPriceRatios`). Positions without
 * Kalkulation and locked positions keep their price. After recalculating, the remaining
 * rounding difference (EP × Menge) is reported, never hidden.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const compareQuery = z.object({ with: z.uuid('Ungültige ID.') })

/** Document types whose prices may be adjusted to a target (not invoices: prices from the contract). */
const ADJUSTABLE_TYPES = ['quote', 'cost_estimate', 'order_confirmation', 'change_order']
/** Document types with versions. */
const VERSIONED_TYPES = ['quote', 'cost_estimate', 'change_order']

export function registerOfferToolRoutes(app: FastifyInstance, services: Services) {
  app.post('/api/v1/documents/:id/target-price', async (request): Promise<TargetPriceResult> => {
    // The preview shows costs and margins: Kalkulation is for roles with price.view.
    const auth = requirePermission(request, 'document.write', 'price.view')
    const { id } = parse(idParam, request.params)
    const input = parse(targetPriceRequest, request.body)
    return inTenant(services, auth, async (tx) => {
      await lockDraft(tx, auth, id)
      const doc = await loadDocument(tx, auth, id)
      if (!doc) throw notFound('Das Dokument')
      if (!ADJUSTABLE_TYPES.includes(doc.type)) {
        throw new HttpError(
          409,
          'Einen Zielpreis gibt es nur für Angebote, Kostenvoranschläge, Aufträge und Nachträge.',
        )
      }
      const counted = doc.items.filter(
        (i) => COUNTED_POSITION_TYPES.has(i.positionType as PositionType) && i.totalCents !== null,
      )
      const locked = new Set(input.lockedItemIds)
      // Target of the positions: the document discount (Gesamtrabatt) applies afterwards.
      const discount = new Decimal(doc.discountPercent ?? '0').div(100)
      if (discount.gte(1)) throw new HttpError(409, 'Bei 100 % Rabatt gibt es keinen Zielpreis.')
      const itemsTarget = toCents(
        new Decimal(input.targetNetCents).div(new Decimal(1).minus(discount)),
      )
      let result: ReturnType<typeof targetPriceRatios>
      try {
        result = targetPriceRatios(
          counted.map((i) => ({
            id: i.id,
            quantity: i.quantity ?? '0',
            unitPriceCents: BigInt(i.unitPriceCents ?? 0),
            totalCents: BigInt(i.totalCents ?? 0),
            costCents: i.calculation ? BigInt(i.calculation.costCents) : null,
            locked: locked.has(i.id),
          })),
          itemsTarget,
        )
      } catch (error) {
        if (error instanceof CalculationError) {
          throw new HttpError(409, error.message, { targetNetCents: error.message })
        }
        throw error
      }
      const belowCost = counted
        .filter((i) => result.belowCost.includes(i.id))
        .map((i) => ({ id: i.id, oz: i.oz, shortText: i.shortText }))
      const fixedCount = counted.length - result.ratios.size
      if (!input.apply) {
        // Estimate: exact new totals before rounding of the unit prices.
        let items = 0n
        for (const i of counted) {
          const ratio = result.ratios.get(i.id)
          items += ratio ? toCents(ratio.mul(i.totalCents ?? 0)) : BigInt(i.totalCents ?? 0)
        }
        const net = Number(items - toCents(new Decimal(items.toString()).mul(discount)))
        return {
          currentNetCents: doc.totals.netCents,
          targetNetCents: input.targetNetCents,
          netCents: net,
          residualCents: input.targetNetCents - net,
          adjustedCount: result.ratios.size,
          fixedCount,
          belowCost,
          applied: false,
          document: null,
        }
      }
      try {
        for (const item of counted) {
          const ratio = result.ratios.get(item.id)
          if (!ratio) continue
          for (const line of item.costLines) {
            await tx`update item_calc_component set markup_percent = ${scaleMarkupPercent(line.markupPercent, ratio)}
                     where id = ${line.id}`
          }
        }
      } catch (error) {
        if (error instanceof CalculationError) {
          throw new HttpError(409, error.message, { targetNetCents: error.message })
        }
        throw error
      }
      await recalculate(tx, id)
      const updated = await loadDocument(tx, auth, id)
      if (!updated) throw notFound('Das Dokument')
      return {
        currentNetCents: doc.totals.netCents,
        targetNetCents: input.targetNetCents,
        netCents: updated.totals.netCents,
        residualCents: input.targetNetCents - updated.totals.netCents,
        adjustedCount: result.ratios.size,
        fixedCount,
        belowCost,
        applied: true,
        document: updated,
      }
    })
  })

  /** Neue Version eines fertiggestellten Angebots: a draft copy; the old version stays unchanged. */
  app.post('/api/v1/documents/:id/versions', async (request, reply) => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const doc = await inTenant(services, auth, async (tx) => {
      const source = await loadDocument(tx, auth, id)
      if (!source) throw notFound('Das Dokument')
      if (!VERSIONED_TYPES.includes(source.type)) {
        throw new HttpError(
          409,
          'Versionen gibt es für Angebote, Kostenvoranschläge und Nachträge.',
        )
      }
      if (source.status === 'draft') {
        throw new HttpError(
          409,
          'Den Entwurf bitte direkt bearbeiten; eine neue Version entsteht aus dem fertigen Angebot.',
        )
      }
      // Status under the lock: a decision made meanwhile must not get a new version.
      const [locked] = await tx<{ status: string }[]>`
        select status from document where id = ${id} for update`
      if (
        source.type === 'change_order' &&
        ['accepted', 'partially_accepted', 'rejected'].includes(locked?.status ?? '')
      ) {
        throw new HttpError(
          409,
          'Über diesen Nachtrag ist schon entschieden; eine Änderung wird ein neuer Nachtrag.',
        )
      }
      const [ordered] = await tx`
        select 1 from offer_response where document_id = ${id} and decision = 'accepted'
          and (withdrawn_at is null or ${locked?.status === 'accepted'})`
      if (ordered) {
        throw new HttpError(
          409,
          'Der Kunde hat dieses Angebot online angenommen; eine neue Version würde den Auftrag ersetzen.',
        )
      }
      // DSGVO: no new document for a blocked, erased or merged contact (also as „z. Hd.“).
      const [contacts] = await tx<{ contactId: string | null; personId: string | null }[]>`
        select contact_id as "contactId", contact_person_id as "personId" from document where id = ${id}`
      for (const contactId of [contacts?.contactId, contacts?.personId]) {
        if (contactId && !(await usableContact(tx, contactId))) throw restrictedContact()
      }
      const [newer] = await tx<{ id: string }[]>`
        select id from document where previous_version_id = ${id}`
      if (newer) {
        throw new HttpError(409, 'Zu diesem Angebot gibt es schon eine neuere Version.', {
          versionId: newer.id,
        })
      }
      const [created] = await tx<{ id: string }[]>`
        insert into document (tenant_id, project_id, type, subject, place_of_performance, contact_id,
                              contact_person_id, tax_mode, currency, intro_text, closing_text, payment_due_days,
                              cash_discount_percent, cash_discount_days, discount_percent, retention_percent,
                              construction_levy_percent, show_labor_share, gaeb, version, previous_version_id, created_by)
        select tenant_id, project_id, type, subject, place_of_performance, contact_id,
               contact_person_id, tax_mode, currency, intro_text, closing_text, payment_due_days,
               cash_discount_percent, cash_discount_days, discount_percent, retention_percent,
               construction_levy_percent, show_labor_share, gaeb, version + 1, id, ${auth.userId}
        from document where id = ${id}
        returning id`
      const newId = (created as { id: string }).id
      // Nachtragsversion: same Nachtrag number, decided anew (status draft until offered).
      await tx`
        insert into change_order_meta (document_id, tenant_id, contract_document_id, number, basis,
                                       reason, evidence, version)
        select ${newId}, tenant_id, contract_document_id, number, basis, reason, evidence, version + 1
        from change_order_meta where document_id = ${id}`
      await copyItems(tx, id, newId)
      // A Mehrmengen-Nachtrag stays one in its next version; other copies drop the link.
      await tx`
        update document_item n set variance_of_item_id = o.variance_of_item_id
        from document_item o
        where n.document_id = ${newId} and n.source_item_id = o.id and o.variance_of_item_id is not null`
      await recalculate(tx, newId)
      return loadDocument(tx, auth, newId)
    })
    return sendDocument(reply, doc, 201)
  })

  /** Versionsvergleich: positions matched by their origin, so renumbering is not a change. */
  app.get('/api/v1/documents/:id/compare', async (request): Promise<VersionComparison> => {
    const auth = requirePermission(request, 'document.read')
    const { id } = parse(idParam, request.params)
    const query = parse(compareQuery, request.query)
    return inTenant(services, auth, async (tx) => {
      const a = await loadDocument(tx, auth, id)
      const b = await loadDocument(tx, auth, query.with)
      if (!a || !b) throw notFound('Das Dokument')
      if (!a.versions.some((v) => v.id === b.id)) {
        throw new HttpError(409, 'Nur Versionen desselben Dokuments lassen sich vergleichen.')
      }
      const [before, after] = a.version < b.version ? [a, b] : [b, a]
      const itemsOf = (documentId: string) => tx<VersionItem[]>`
        select document_item_root(id) as key, oz, position_type as "positionType",
               coalesce(short_text, '') as "shortText", quantity::text as quantity,
               unit_price_cents as "unitPriceCents", total_cents as "totalCents"
        from document_item where document_id = ${documentId} order by sort, id`
      const dto = (item: VersionItem | null): VersionItemDto | null =>
        item && {
          oz: item.oz,
          positionType: item.positionType as VersionItemDto['positionType'],
          shortText: item.shortText,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents === null ? null : Number(item.unitPriceCents),
          totalCents: item.totalCents === null ? null : Number(item.totalCents),
        }
      const changes = compareVersions(await itemsOf(before.id), await itemsOf(after.id))
      const head = (d: typeof a) => ({
        id: d.id,
        version: d.version,
        number: d.number,
        netCents: d.totals.netCents,
      })
      return {
        before: head(before),
        after: head(after),
        changes: changes.map((c) => ({
          key: c.key,
          change: c.change,
          fields: c.fields,
          before: dto(c.before),
          after: dto(c.after),
        })),
      }
    })
  })
}

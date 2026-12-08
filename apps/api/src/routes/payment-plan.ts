import type { Tx } from '@easybau/db'
import { rateCents } from '@easybau/domain'
import { type PaymentPlan, type PaymentPlanRate, paymentPlanRequest } from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type AuthContext, inTenant, requirePermission, type Services } from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { loadDocument } from './documents.js'

/**
 * Zahlungsplan im Auftrag (Entscheidung Nutzer: Vorschlag je Abschlag): rates of an order
 * confirmation. A rate is billed while a not cancelled Abschlagsrechnung (draft or finalized)
 * has a position for it; the first open rate is suggested for the next Abschlagsrechnung.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const num = (v: string | null) => (v === null ? null : Number(v))

interface RateRow {
  id: string
  label: string
  percent: string | null
  amountCents: string | null
  condition: string | null
  invoice: PaymentPlanRate['invoice']
}

export async function loadPaymentPlan(tx: Tx, orderId: string): Promise<PaymentPlan> {
  const [sum] = await tx<{ net: string }[]>`
    select coalesce(sum(net_cents), 0)::text as net from document_tax_line where document_id = ${orderId}`
  const net = BigInt(sum?.net ?? 0)
  const rows = await tx<RateRow[]>`
    select r.id, r.label, trim_scale(r.percent)::text as percent, r.amount_cents::text as "amountCents",
           r.condition,
           (select json_build_object('id', d.id, 'number', d.number, 'status', d.status)
            from document_item i join document d on d.id = i.document_id
            where i.payment_plan_rate_id = r.id and d.type = 'invoice' and d.status <> 'cancelled'
              and d.invoice_kind is distinct from 'cancellation'
            order by d.status = 'draft', d.created_at limit 1) as invoice
    from payment_plan_rate r where r.document_id = ${orderId} order by r.sort, r.id`
  const rates = rows.map((r) => ({
    ...r,
    amountCents: r.amountCents === null ? null : Number(r.amountCents),
    netCents: Number(
      rateCents(net, {
        percent: r.percent,
        amountCents: r.amountCents === null ? null : BigInt(r.amountCents),
      }),
    ),
  }))
  return {
    contractNetCents: Number(net),
    rates,
    nextRateId: rates.find((r) => !r.invoice)?.id ?? null,
  }
}

async function requireOrder(tx: Tx, auth: AuthContext, id: string) {
  const doc = await loadDocument(tx, auth, id)
  if (!doc) throw notFound('Das Dokument')
  if (doc.type !== 'order_confirmation')
    throw new HttpError(409, 'Einen Zahlungsplan gibt es nur in der Auftragsbestätigung.')
  return doc
}

export function registerPaymentPlanRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/documents/:id/payment-plan', async (request): Promise<PaymentPlan> => {
    const auth = requirePermission(request, 'document.read')
    const { id } = parse(idParam, request.params)
    return inTenant(services, auth, async (tx) => {
      await requireOrder(tx, auth, id)
      return loadPaymentPlan(tx, id)
    })
  })

  app.put('/api/v1/documents/:id/payment-plan', async (request): Promise<PaymentPlan> => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const { rates } = parse(paymentPlanRequest, request.body)
    return inTenant(services, auth, async (tx) => {
      await requireOrder(tx, auth, id)
      await tx`select id from document where id = ${id} for update`
      const current = await loadPaymentPlan(tx, id)
      const kept = new Set(rates.flatMap((r) => (r.id ? [r.id] : [])))
      for (const rate of current.rates) {
        if (kept.has(rate.id)) continue
        if (rate.invoice)
          throw new HttpError(
            409,
            `Die Rate „${rate.label}“ ist bereits in einer Rechnung und bleibt.`,
          )
        // A cancelled invoice still points to the rate (its positions stay): keep the rate then.
        const [used] =
          await tx`select 1 from document_item where payment_plan_rate_id = ${rate.id} limit 1`
        if (used)
          throw new HttpError(
            409,
            `Die Rate „${rate.label}“ steht in einer stornierten Rechnung und bleibt.`,
          )
        await tx`delete from payment_plan_rate where id = ${rate.id}`
      }
      for (const [sort, rate] of rates.entries()) {
        const values = {
          sort,
          label: rate.label,
          percent: rate.percent,
          amount_cents: rate.amountCents,
          condition: rate.condition ?? null,
        }
        if (rate.id) {
          const before = current.rates.find((r) => r.id === rate.id)
          if (!before) throw notFound('Die Rate')
          // The invoice already billed this amount; changing it would let plan and invoice drift.
          if (
            before.invoice &&
            (num(before.percent) !== num(rate.percent) || before.amountCents !== rate.amountCents)
          )
            throw new HttpError(
              409,
              `Die Rate „${before.label}“ ist bereits abgerechnet; Prozent und Betrag bleiben.`,
            )
          await tx`update payment_plan_rate set ${tx(values)} where id = ${rate.id}`
        } else {
          await tx`insert into payment_plan_rate ${tx({ ...values, tenant_id: auth.tenantId, document_id: id })}`
        }
      }
      return loadPaymentPlan(tx, id)
    })
  })
}

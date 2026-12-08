import type { Tx } from '@easybau/db'
import {
  applyDeliveryNotesRequest,
  type BillableDeliveryNote,
  cancelInvoiceRequest,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type AuthContext, inTenant, requirePermission, type Services } from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { copyItems, loadDocument, lockDraft, recalculate, sendDocument } from './documents.js'

/**
 * Sammelrechnung (Entscheidung Nutzer): finalized Lieferscheine of the project go into an invoice
 * draft, one title per Lieferschein. A Lieferschein counts as billed while a finalized, not
 * cancelled invoice contains it (document_item.delivery_note_id) – after a Storno it is open again.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })

interface NoteRow {
  id: string
  number: string
  documentDate: string
  subject: string | null
  received: boolean
  /** Non-cancelled invoice (draft or finalized) that contains the Lieferschein. */
  usedIn: { id: string; number: string | null } | null
}

function noteRows(tx: Tx, where: ReturnType<Tx>) {
  return tx<NoteRow[]>`
    select n.id, n.number, to_char(n.document_date, 'YYYY-MM-DD') as "documentDate", n.subject,
           exists (select 1 from delivery_receipt r where r.document_id = n.id) as received,
           (select json_build_object('id', d.id, 'number', d.number)
            from document_item i join document d on d.id = i.document_id
            where i.delivery_note_id = n.id and d.type = 'invoice' and d.status <> 'cancelled'
              and d.invoice_kind is distinct from 'cancellation'
            order by d.status = 'draft', d.created_at limit 1) as "usedIn"
    from document n
    where n.type = 'delivery_note' and n.status not in ('draft', 'cancelled') and ${where}
    order by n.document_date, n.number`
}

function blockedReason(row: NoteRow, documentId: string): string | null {
  if (!row.usedIn || row.usedIn.id === documentId) return null
  return row.usedIn.number
    ? `Bereits in Rechnung ${row.usedIn.number} enthalten.`
    : 'Bereits in einem anderen Rechnungsentwurf enthalten.'
}

async function requireInvoiceDraft(tx: Tx, auth: AuthContext, id: string) {
  const doc = await loadDocument(tx, auth, id)
  if (!doc) throw notFound('Das Dokument')
  if (doc.type !== 'invoice' || doc.invoiceKind === 'cancellation') {
    throw new HttpError(409, 'Lieferscheine lassen sich nur in eine Rechnung übernehmen.')
  }
  return doc
}

export function registerDeliveryNoteRoutes(app: FastifyInstance, services: Services) {
  // Storno: only while no invoice contains it; number and original PDF stay (trigger 0067).
  app.post('/api/v1/documents/:id/cancel-delivery-note', async (request, reply) => {
    const auth = requirePermission(request, 'document.cancel')
    const { id } = parse(idParam, request.params)
    const { reason } = parse(cancelInvoiceRequest, request.body ?? {})
    const doc = await inTenant(services, auth, async (tx) => {
      const current = await loadDocument(tx, auth, id)
      if (!current) throw notFound('Das Dokument')
      await tx`select id from document where id = ${id} for update`
      if (current.type !== 'delivery_note' || current.status === 'draft') {
        throw new HttpError(409, 'Stornieren lassen sich hier nur fertige Lieferscheine.')
      }
      if (current.status === 'cancelled')
        throw new HttpError(409, 'Der Lieferschein ist bereits storniert.')
      const [row] = await noteRows(tx, tx`n.id = ${id}`)
      if (row?.usedIn) {
        throw new HttpError(
          409,
          row.usedIn.number
            ? `Der Lieferschein ist mit Rechnung ${row.usedIn.number} abgerechnet. Bitte zuerst die Rechnung stornieren.`
            : 'Der Lieferschein ist in einem Rechnungsentwurf. Bitte dort zuerst die Positionen entfernen.',
        )
      }
      await tx`update document set status = 'cancelled', cancel_reason = ${reason} where id = ${id}`
      return loadDocument(tx, auth, id)
    })
    return sendDocument(reply, doc)
  })

  app.get(
    '/api/v1/documents/:id/delivery-notes',
    async (request): Promise<BillableDeliveryNote[]> => {
      const auth = requirePermission(request, 'document.read')
      const { id } = parse(idParam, request.params)
      return inTenant(services, auth, async (tx) => {
        const doc = await requireInvoiceDraft(tx, auth, id)
        const rows = await noteRows(tx, tx`n.project_id = ${doc.project.id}`)
        return rows.map(({ usedIn, ...row }) => ({
          ...row,
          inThisDocument: usedIn?.id === id,
          blocked: blockedReason({ ...row, usedIn }, id),
        }))
      })
    },
  )

  app.post('/api/v1/documents/:id/apply-delivery-notes', async (request, reply) => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const { documentIds } = parse(applyDeliveryNotesRequest, request.body)
    const doc = await inTenant(services, auth, async (tx) => {
      const { projectId } = await lockDraft(tx, auth, id)
      await requireInvoiceDraft(tx, auth, id)
      const ids = [...new Set(documentIds)]
      // Lock the Lieferscheine so two drafts cannot take the same one at the same time.
      await tx`select id from document where id = any(${ids}::uuid[]) for update`
      const rows = await noteRows(
        tx,
        tx`n.id = any(${ids}::uuid[]) and n.project_id = ${projectId}`,
      )
      const errors: Record<string, string> = {}
      for (const [index, noteId] of ids.entries()) {
        const row = rows.find((r) => r.id === noteId)
        const problem = !row
          ? 'Diesen fertigen Lieferschein gibt es in diesem Projekt nicht.'
          : row.usedIn?.id === id
            ? 'Der Lieferschein ist bereits in dieser Rechnung.'
            : blockedReason(row, id)
        if (problem) errors[`documentIds.${index}`] = problem
      }
      if (Object.keys(errors).length) {
        throw new HttpError(409, Object.values(errors)[0] as string, errors)
      }
      for (const row of rows) {
        const [title] = await tx<{ id: string }[]>`
          insert into document_item (tenant_id, document_id, parent_id, sort, position_type, short_text,
                                     delivery_note_id)
          values (${auth.tenantId}, ${id}, null,
                  (select (coalesce(max(sort), 0) + 10)::int from document_item
                   where document_id = ${id} and parent_id is null),
                  'title', ${`Lieferschein ${row.number} vom ${row.documentDate.split('-').reverse().join('.')}`},
                  ${row.id})
          returning id`
        const titleId = (title as { id: string }).id
        // Same copy as Zusammenhängend erstellen (prices, Kalkulation, origin, delivery_note_id),
        // its top level moved below the new title.
        await copyItems(tx, row.id, id)
        await tx`
          update document_item set parent_id = ${titleId}
          where document_id = ${id} and delivery_note_id = ${row.id} and parent_id is null
            and id <> ${titleId}`
      }
      await recalculate(tx, id)
      return loadDocument(tx, auth, id)
    })
    return sendDocument(reply, doc)
  })
}

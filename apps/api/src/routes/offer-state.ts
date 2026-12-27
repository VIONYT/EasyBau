import type { Tx } from '@easybau/db'
import type { DocumentOffer } from '@easybau/schemas'
import { servicesOf } from '../context.js'
import { documentSettings } from './document-settings.js'
import { ISO, todayIn, todayOf } from './receivable-state.js'

/**
 * State of the Online-Annahme (ADR 0015), kept apart from its routes so that loading a document
 * does not import them.
 */

/**
 * SQL for the offer `d`: it is billed – by an invoice made from it or with its positions (also through
 * an Auftragsbestätigung, a Lieferschein or a corrected invoice). The billed positions are followed
 * back to their offers once for all rows; `one` limits that to the project when only a single offer
 * is looked at. An offer that was only copied into the billed one stays open; a Kostenvoranschlag
 * that became an Angebot does not.
 */
const billedCondition = (tx: Tx, one: boolean) => tx`(
  exists (select 1 from document b where b.source_document_id = d.id
          and b.type = 'invoice' and b.status not in ('draft', 'cancelled')
          and b.invoice_kind is distinct from 'cancellation')
  or d.id in (
    with recursive billed as (
      select i.source_item_id as id from document_item i join document b on b.id = i.document_id
      where i.source_item_id is not null and b.type = 'invoice' and b.status not in ('draft', 'cancelled')
        and b.invoice_kind is distinct from 'cancellation' ${one ? tx`and b.project_id = d.project_id` : tx``}
      union
      select s.source_item_id
      from billed join document_item s on s.id = billed.id join document sd on sd.id = s.document_id
      join document_item t on t.id = s.source_item_id join document td on td.id = t.document_id
      where sd.type not in ('quote', 'cost_estimate', 'change_order')
         or (sd.type = 'quote' and td.type = 'cost_estimate')
    )
    select distinct s.document_id from billed join document_item s on s.id = billed.id))`

/** SQL for the offer `d`: billed, or confirmed by an Auftragsbestätigung. */
export const builtUponCondition = (tx: Tx, one = false) => tx`(
  exists (select 1 from document b where b.source_document_id = d.id
          and b.type = 'order_confirmation' and b.status not in ('draft', 'cancelled'))
  or ${billedCondition(tx, one)})`

/** Something finalized rests on the offer: then the office decides what a withdrawal means. */
export async function builtUpon(tx: Tx, documentId: string): Promise<boolean> {
  const [row] = await tx<{ built: boolean }[]>`
    select ${builtUponCondition(tx, true)} as built from document d where d.id = ${documentId}`
  return row?.built ?? false
}

/** Billed: the invoice has to be cancelled before the office can take the order back. */
export async function isBilled(tx: Tx, documentId: string): Promise<boolean> {
  const [row] = await tx<{ billed: boolean }[]>`
    select ${billedCondition(tx, true)} as billed from document d where d.id = ${documentId}`
  return row?.billed ?? false
}

/** Why the customer cannot answer this Angebot or Nachtrag (any more); null = still open. */
export async function offerClosed(tx: Tx, documentId: string): Promise<string | null> {
  const [d] = await tx<
    { status: string; expired: boolean; replaced: boolean; ordered: boolean; answered: boolean }[]
  >`
    select d.status, coalesce(d.valid_until < ${todayOf(tx)}::date, false) as expired,
           -- Only a finished newer version replaces it; a forgotten draft does not.
           exists (select 1 from document v where v.previous_version_id = d.id and v.status <> 'draft') as replaced,
           -- Confirmed, or billed at once (small jobs without an Auftragsbestätigung).
           ${builtUponCondition(tx, true)} as ordered,
           exists (select 1 from offer_response r where r.document_id = d.id) as answered
    from document d where d.id = ${documentId} and d.purged_at is null
      and d.type in ('quote', 'change_order')`
  if (!d) return 'Online annehmen lassen sich nur Angebote und Nachträge.'
  if (d.answered) return 'Der Kunde hat bereits online geantwortet.'
  if (d.status === 'draft') return 'Bitte das Dokument zuerst fertigstellen.'
  if (d.replaced) return 'Es gibt eine neuere Version.'
  if (d.ordered || !['finalized', 'sent'].includes(d.status))
    return 'Darüber ist schon entschieden.'
  if (d.expired) return 'Die Bindefrist ist abgelaufen.'
  return null
}

/** Why a link for a consumer is not possible yet; null = everything is set up. */
export async function consumerLinkProblem(tx: Tx): Promise<string | null> {
  if (!(await documentSettings(tx)).withdrawalNotice)
    return 'Für Privatkunden fehlt die Widerrufsbelehrung (Einstellungen › Dokumente).'
  if (!servicesOf(tx)?.config.SMTP_ENABLED)
    return 'Für Privatkunden muss der E-Mail-Versand eingerichtet sein: Sie müssen Auftrag und Widerruf per E-Mail bestätigen.'
  const [company] = await tx<{ state: string | null }[]>`
    select federal_state as state from tenant where id = current_tenant_id()`
  if (!company?.state)
    return 'Für Privatkunden fehlt das Bundesland (Einstellungen › Firma): Es bestimmt die Feiertage für die Widerrufsfrist.'
  return null
}

/**
 * Withdrawn by the customer: no Auftragsbestätigung and no further billing without a check. After
 * the Widerrufsfrist it counts only when the office has accepted it (Angebot „abgelehnt“).
 */
export async function withdrawnOffer(
  tx: Tx,
  documentId: string | null | undefined,
): Promise<{ number: string; on: string } | null> {
  if (!documentId) return null
  const [row] = await tx<{ number: string; at: string }[]>`
    select d.number, ${ISO(tx, 'r.withdrawn_at')} as at
    from offer_response r join document d on d.id = r.document_id
    where r.document_id = ${documentId} and r.withdrawn_at is not null
      and (d.status = 'rejected'
           or (r.withdrawn_at at time zone 'Europe/Berlin')::date <= r.withdrawal_until)`
  return row ? { number: row.number, on: todayIn(Date.parse(row.at)) } : null
}

/** Link, answer and withdrawal for the document screen (on an AB: those of its Angebot). */
export async function loadOffer(
  tx: Tx,
  doc: {
    id: string
    type: string
    status: string
    sourceDocumentId: string | null
    contact: { id: string } | null
  },
): Promise<DocumentOffer | null> {
  const own = doc.type === 'quote' || doc.type === 'change_order'
  const target = own ? doc.id : doc.type === 'order_confirmation' ? doc.sourceDocumentId : null
  if (!target || (own && doc.status === 'draft')) return null
  const [row] = await tx<
    {
      number: string
      decision: 'accepted' | 'rejected'
      name: string
      email: string | null
      message: string | null
      decidedAt: string
      consumer: boolean
      earlyStart: boolean
      withdrawalUntil: string | null
      withdrawnAt: string | null
      withdrawnName: string | null
      withdrawnEmail: string | null
      withdrawalMessage: string | null
    }[]
  >`
    select d.number, r.decision, r.signer_name as name, r.signer_email as email, r.message,
           ${ISO(tx, 'r.decided_at')} as "decidedAt", r.consumer,
           r.early_start_text is not null as "earlyStart",
           to_char(r.withdrawal_until, 'YYYY-MM-DD') as "withdrawalUntil",
           ${ISO(tx, 'r.withdrawn_at')} as "withdrawnAt", r.withdrawn_name as "withdrawnName",
           r.withdrawn_email as "withdrawnEmail", r.withdrawal_message as "withdrawalMessage"
    from offer_response r join document d on d.id = r.document_id where r.document_id = ${target}`
  if (!own && !row) return null
  const [link] = await tx<{ expiresOn: string; consumer: boolean; createdAt: string }[]>`
    select to_char(expires_on, 'YYYY-MM-DD') as "expiresOn", consumer, ${ISO(tx, 'created_at')} as "createdAt"
    from offer_link where document_id = ${target} and revoked_at is null
      and expires_on >= ${todayOf(tx)}::date
    order by created_at desc limit 1`
  const [mail] = row
    ? await tx<NonNullable<NonNullable<DocumentOffer['response']>['confirmation']>[]>`
        select to_address as "to", status from email_message
        where document_id = ${target} and kind = 'offer_confirmation' order by created_at desc limit 1`
    : []
  const [person] = doc.contact
    ? await tx`select 1 from contact where id = ${doc.contact.id} and kind = 'person'`
    : []
  return {
    blocked: own ? await offerClosed(tx, target) : 'Darüber ist schon entschieden.',
    suggestConsumer: Boolean(person),
    consumerBlocked: await consumerLinkProblem(tx),
    link: row ? null : (link ?? null),
    response: row
      ? {
          documentNumber: row.number,
          decision: row.decision,
          name: row.name,
          email: row.email,
          message: row.message,
          decidedAt: row.decidedAt,
          consumer: row.consumer,
          earlyStart: row.earlyStart,
          withdrawalUntil: row.withdrawalUntil,
          confirmation: mail ?? null,
          withdrawal: row.withdrawnAt
            ? {
                receivedAt: row.withdrawnAt,
                name: row.withdrawnName ?? '',
                email: row.withdrawnEmail ?? '',
                message: row.withdrawalMessage,
                late:
                  row.withdrawalUntil !== null &&
                  todayIn(Date.parse(row.withdrawnAt)) > row.withdrawalUntil,
              }
            : null,
        }
      : null,
  }
}

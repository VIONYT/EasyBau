import type { Tx } from '@easybau/db'
import { addDays, formatCents, withdrawalEnd } from '@easybau/domain'
import { germanDate } from '@easybau/exports'
import {
  acceptanceLetter,
  documentTitle,
  imageDimensions,
  isUsableImage,
  renderLetterPdf,
} from '@easybau/pdf-templates'
import {
  type DocumentDetail,
  type OfferLink,
  offerConfirmationRequest,
  offerLinkRequest,
  type PublicOffer,
  publicOfferAnswerRequest,
  publicOfferRequest,
  publicOfferWithdrawalRequest,
} from '@easybau/schemas'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { openArtifact, storeArtifact } from '../artifacts.js'
import { lockProjectBilling } from '../billing.js'
import {
  type AuthContext,
  inTenant,
  projectVisibility,
  publicOrigin,
  requirePermission,
  type Services,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { randomToken, sha256 } from '../security/crypto.js'
import { rateLimit } from './auth-common.js'
import { documentFileName, documentSettings, holidayDates } from './document-settings.js'
import { applyOfferStatus, loadDocument, sendDocument } from './documents.js'
import { queueEmail, signedMail } from './email.js'
import { notify } from './notifications.js'
import { builtUpon, consumerLinkProblem, offerClosed } from './offer-state.js'
import { archiveDocumentPdf, contentDisposition, logoFor } from './pdf.js'
import { ISO, todayIn, todayOf } from './receivable-state.js'
import { SIGNATURE_MAX_BYTES } from './signatures.js'

/**
 * Online-Annahme (ADR 0015): the office makes a link for a finished Angebot or Nachtrag; the
 * customer opens it without login, accepts („Zahlungspflichtig beauftragen“, § 312j BGB) or declines.
 * Consumers get the Widerrufsbelehrung and can withdraw on the same page (§ 356a BGB) – that path
 * never fails because of a status, a newer version or a switched-off mail server.
 *
 * The token (256 bit) is only in the link; the database has its SHA-256. No session, so repeated
 * requests are recognised by the stored answer instead of an Idempotency-Key.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const GONE = 'Der Link ist ungültig oder abgelaufen. Bitte wenden Sie sich an den Absender.'
const DEFAULT_LINK_DAYS = 30
const MAX_LINK_DAYS = 365
/** The answered page stays open at least this long (withdrawal, PDF). */
const ANSWERED_DAYS = 30
/** A signature is a line drawing; more pixels only cost memory when the PDF is made. */
const SIGNATURE_MAX_PIXELS = 4_000_000

const DECLARATION =
  'Ich nehme das oben genannte Angebot an und beauftrage die darin beschriebenen Leistungen zahlungspflichtig.'
const EARLY_START =
  'Ich verlange ausdrücklich, dass Sie vor Ablauf der Widerrufsfrist mit den Arbeiten beginnen. Mir ist bekannt, dass ich bei einem Widerruf für die bis dahin erbrachten Leistungen Wertersatz schulde und dass mein Widerrufsrecht erlischt, wenn der Vertrag vollständig erfüllt ist.'

const invalid = (errors: Record<string, string>) =>
  new HttpError(400, 'Die Eingaben sind unvollständig oder ungültig.', errors)

/** „28.12.2026, 10:15 Uhr“ in Germany. */
const timeOf = (iso: string) =>
  `${new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))} Uhr`

/** „Angebot AN-00101“, „Nachtrag AB-00101/N01“ */
const offerName = (doc: Pick<DocumentDetail, 'number'> & Parameters<typeof documentTitle>[0]) =>
  `${documentTitle(doc)} ${doc.number}`

/** The customer has no login: reads exactly the document of the link, whatever its project. */
const customerContext = (tenantId: string): AuthContext => ({
  sessionId: '',
  userId: '',
  email: '',
  displayName: '',
  totpEnabled: false,
  webauthnCount: 0,
  tenantId,
  tenantName: '',
  roleKey: '',
  roleName: '',
  access: 'readonly',
  permissions: new Set(['project.read_all']),
})

interface LinkRow {
  id: string
  tenantId: string
  documentId: string
}

interface LinkState {
  consumer: boolean
  withdrawalNotice: string | null
  expiresOn: string
  revoked: boolean
}

interface AnswerRow {
  id: string
  decision: 'accepted' | 'rejected'
  name: string
  email: string | null
  message: string | null
  earlyStart: string | null
  decidedAt: string
  withdrawalUntil: string | null
  withdrawnAt: string | null
  withdrawnName: string | null
  withdrawnEmail: string | null
  withdrawalMessage: string | null
}

async function findLink(services: Services, token: string): Promise<LinkRow> {
  const [row] = await services.sql<LinkRow[]>`
    select id, tenant_id as "tenantId", document_id as "documentId" from offer_link_by_token(${sha256(token)})`
  if (!row) throw new HttpError(410, GONE)
  return row
}

async function linkState(tx: Tx, id: string): Promise<LinkState> {
  const [row] = await tx<LinkState[]>`
    select consumer, withdrawal_notice as "withdrawalNotice", to_char(expires_on, 'YYYY-MM-DD') as "expiresOn",
           revoked_at is not null as revoked
    from offer_link where id = ${id}`
  if (!row) throw new HttpError(410, GONE)
  return row
}

async function answerOf(tx: Tx, documentId: string): Promise<AnswerRow | null> {
  const [row] = await tx<AnswerRow[]>`
    select r.id, r.decision, r.signer_name as name, r.signer_email as email, r.message,
           r.early_start_text as "earlyStart", ${ISO(tx, 'r.decided_at')} as "decidedAt",
           to_char(r.withdrawal_until, 'YYYY-MM-DD') as "withdrawalUntil",
           ${ISO(tx, 'r.withdrawn_at')} as "withdrawnAt", r.withdrawn_name as "withdrawnName",
           r.withdrawn_email as "withdrawnEmail", r.withdrawal_message as "withdrawalMessage"
    from offer_response r where r.document_id = ${documentId}`
  return row ?? null
}

async function originalOf(
  tx: Tx,
  documentId: string,
): Promise<{ id: string; key: string; sha256: string } | null> {
  const [row] = await tx<{ id: string; key: string; sha256: string }[]>`
    select id, storage_key as key, encode(sha256, 'hex') as sha256 from document_artifact
    where document_id = ${documentId} and kind = 'pdf' order by created_at limit 1`
  return row ?? null
}

/** The page of an answered offer stays open until this day. */
const answeredUntil = (answer: AnswerRow): string =>
  [
    addDays(todayIn(Date.parse(answer.decidedAt)), ANSWERED_DAYS),
    answer.withdrawalUntil ?? '',
  ].sort()[1] as string

/** The link still leads somewhere: to an open offer, or for a while to the answer. */
async function requireOpenLink(
  tx: Tx,
  link: LinkRow,
): Promise<{ state: LinkState; answer: AnswerRow | null }> {
  const state = await linkState(tx, link.id)
  const answer = await answerOf(tx, link.documentId)
  const today = todayOf(tx)
  if (answer) {
    if (state.revoked || today > answeredUntil(answer)) throw new HttpError(410, GONE)
    return { state, answer }
  }
  if (state.revoked || today > state.expiresOn || (await offerClosed(tx, link.documentId))) {
    const [company] = await tx<{ name: string }[]>`
      select name from tenant where id = current_tenant_id()`
    throw new HttpError(
      410,
      `Dieses Angebot kann nicht mehr online angenommen werden. Bitte wenden Sie sich an ${company?.name}.`,
    )
  }
  return { state, answer: null }
}

async function requireOffer(tx: Tx, link: LinkRow): Promise<DocumentDetail> {
  const doc = await loadDocument(tx, customerContext(link.tenantId), link.documentId)
  if (!doc?.number) throw new HttpError(410, GONE)
  return doc
}

/** Everything the page shows – built field by field, so nothing internal slips through. */
async function publicOffer(tx: Tx, services: Services, link: LinkRow): Promise<PublicOffer> {
  const { state, answer } = await requireOpenLink(tx, link)
  const doc = await requireOffer(tx, link)
  const original = await originalOf(tx, link.documentId)
  if (!original) throw new HttpError(410, GONE)
  const [company] = await tx<PublicOffer['company'][]>`
    select name, email, phone from tenant where id = current_tenant_id()`
  const smtp = services.config.SMTP_ENABLED
  return {
    company: company as PublicOffer['company'],
    type: doc.type as PublicOffer['type'],
    number: doc.number as string,
    documentDate: doc.documentDate,
    subject: doc.subject,
    expiresOn: state.expiresOn,
    items: doc.items
      .filter((i) => i.positionType !== 'image')
      .map((i) => ({
        id: i.id,
        oz: i.oz,
        level: i.level,
        positionType: i.positionType,
        shortText: i.shortText,
        quantity: i.quantity,
        unit: i.unit?.symbol ?? null,
        decimals: i.unit?.decimals ?? 2,
        totalCents: i.totalCents,
      })),
    itemsNetCents: doc.totals.itemsNetCents,
    discountCents: doc.totals.discountCents,
    discountPercent: doc.discountPercent,
    netCents: doc.totals.netCents,
    taxLines: doc.totals.taxLines.map(({ ratePercent, taxCents }) => ({ ratePercent, taxCents })),
    grossCents: doc.totals.grossCents,
    notes: [
      ...new Set([
        ...doc.totals.taxLines.flatMap((l) => l.exemptionReason ?? []),
        ...doc.legalNotes,
      ]),
    ],
    sha256: original.sha256,
    consumer: state.consumer,
    withdrawalNotice: state.withdrawalNotice,
    earlyStartText: state.consumer ? EARLY_START : null,
    answer: answer
      ? {
          decision: answer.decision,
          name: answer.name,
          decidedAt: answer.decidedAt,
          confirmationTo: smtp && answer.decision === 'accepted' ? answer.email : null,
          withdrawalUntil: answer.withdrawalUntil,
          withdrawal: answer.withdrawnAt
            ? {
                name: answer.withdrawnName ?? '',
                receivedAt: answer.withdrawnAt,
                confirmationTo: smtp ? answer.withdrawnEmail : null,
              }
            : null,
        }
      : null,
  }
}

function signatureImage(base64: string | null | undefined): Buffer | null {
  if (!base64) return null
  const data = Buffer.from(base64, 'base64')
  const size = imageDimensions(data)
  if (
    data.length > SIGNATURE_MAX_BYTES ||
    !size ||
    size.width * size.height > SIGNATURE_MAX_PIXELS ||
    data.readUInt32BE(0) !== 0x89504e47 ||
    !isUsableImage('/signature.png', data)
  )
    throw invalid({ signature: 'Die Unterschrift ist nicht lesbar. Bitte neu zeichnen.' })
  return data
}

/** Annahmeerklärung as PDF/A, archived like the offer itself (6 years from the answer). */
async function storeDeclaration(
  tx: Tx,
  services: Services,
  link: LinkRow,
  state: LinkState,
  doc: DocumentDetail,
  answer: AnswerRow,
  sha256Hex: string,
  signature: Buffer | null,
): Promise<string> {
  const { logoPosition, ...letter } = acceptanceLetter({
    issuer: {
      name: doc.issuer.name,
      layout: doc.issuer.letterhead,
      values: (doc.issuer.values ?? {}) as never,
    },
    recipient: doc.recipient ? [doc.recipient.name, ...doc.recipient.lines] : [],
    offer: offerName(doc),
    documentDate: doc.documentDate,
    subject: doc.subject,
    grossCents: doc.totals.grossCents,
    sha256: sha256Hex,
    name: answer.name,
    email: answer.email,
    message: answer.message,
    decidedAt: timeOf(answer.decidedAt),
    declaration: DECLARATION,
    earlyStart: answer.earlyStart,
    withdrawalNotice: state.withdrawalNotice,
    signaturePath: signature ? '/signature.png' : null,
  })
  const data = renderLetterPdf(
    { ...letter, logo: await logoFor(tx, services, logoPosition) },
    {
      assets: signature ? [{ path: '/signature.png', data: signature }] : [],
      createdAt: new Date(answer.decidedAt),
    },
  )
  return storeArtifact(tx, services, { tenantId: link.tenantId }, link.documentId, {
    kind: 'acceptance_pdf',
    data,
    mime: 'application/pdf',
    retentionFrom: todayIn(Date.parse(answer.decidedAt)),
  })
}

/** Text of the customer inside an e-mail: one line, so it never looks like a part of the letter. */
const quoted = (text: string) => text.replace(/\s+/g, ' ')

const pageUrl = (services: Services, request: FastifyRequest, token: string) =>
  `${publicOrigin(services, request)}/annahme#${token}`

/** Confirms the order (§ 312f BGB) with offer, Annahmeerklärung, Belehrung and the way to withdraw. */
async function queueConfirmation(
  tx: Tx,
  tenantId: string,
  input: { doc: DocumentDetail; state: LinkState; answer: AnswerRow; to: string; url: string },
) {
  const { doc, state, answer } = input
  const [declaration] = await tx<{ id: string }[]>`
    select id from document_artifact where document_id = ${doc.id} and kind = 'acceptance_pdf'`
  const original = await originalOf(tx, doc.id)
  const signed = await signedMail(
    tx,
    [
      `Guten Tag ${answer.name},`,
      `vielen Dank für Ihren Auftrag. Wir haben Ihre Annahme am ${timeOf(answer.decidedAt)} erhalten:`,
      [
        `${offerName(doc)} vom ${germanDate(doc.documentDate)}`,
        doc.subject,
        `Gesamtpreis: ${formatCents(BigInt(doc.totals.grossCents))} (brutto)`,
      ]
        .filter(Boolean)
        .join('\n'),
      answer.message ? `Ihre Nachricht: ${quoted(answer.message)}` : null,
      answer.earlyStart ? `Sie haben außerdem erklärt: „${answer.earlyStart}“` : null,
      'Das Angebot und Ihre Annahmeerklärung finden Sie im Anhang.',
      ...(state.withdrawalNotice && answer.withdrawalUntil
        ? [
            state.withdrawalNotice,
            // Sent again long after the answer, the page is closed.
            todayOf(tx) <= answeredUntil(answer)
              ? `Online widerrufen können Sie bis zum ${germanDate(answer.withdrawalUntil)} auf dieser Seite, ohne Anmeldung (Knopf „Vertrag widerrufen“):\n${input.url}`
              : null,
          ]
        : []),
    ]
      .filter(Boolean)
      .join('\n\n'),
  )
  await queueEmail(
    tx,
    { tenantId, userId: null },
    {
      kind: 'offer_confirmation',
      to: input.to,
      subject: `Ihr Auftrag: ${offerName(doc)}`,
      text: signed.text,
      html: signed.html,
      documentId: doc.id,
      attachments: [
        ...(original
          ? [{ artifactId: original.id, filename: await documentFileName(tx, doc) }]
          : []),
        ...(declaration ? [{ artifactId: declaration.id, filename: 'Annahmeerklaerung.pdf' }] : []),
        ...signed.logo,
      ],
    },
  )
}

/** Eingangsbestätigung of the withdrawal (§ 356a Abs. 4 BGB): its content, date and time. */
async function queueWithdrawalReceipt(
  tx: Tx,
  tenantId: string,
  input: { doc: DocumentDetail; answer: AnswerRow; to: string },
) {
  const { doc, answer } = input
  const signed = await signedMail(
    tx,
    [
      `Guten Tag ${answer.withdrawnName},`,
      `wir bestätigen den Eingang Ihres Widerrufs am ${timeOf(answer.withdrawnAt as string)}.`,
      [
        'Inhalt Ihrer Erklärung:',
        `Hiermit widerrufe ich den Vertrag über ${offerName(doc)} vom ${germanDate(doc.documentDate)}, angenommen am ${timeOf(answer.decidedAt)}.`,
        `Name: ${answer.withdrawnName}`,
        answer.withdrawalMessage ? `Nachricht: ${quoted(answer.withdrawalMessage)}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
      'Wir melden uns bei Ihnen zu den nächsten Schritten.',
    ].join('\n\n'),
  )
  await queueEmail(
    tx,
    { tenantId, userId: null },
    {
      kind: 'offer_confirmation',
      to: input.to,
      subject: `Eingang Ihres Widerrufs: ${offerName(doc)}`,
      text: signed.text,
      html: signed.html,
      documentId: doc.id,
      attachments: signed.logo,
    },
  )
}

/**
 * Tells the project team and whoever wrote the offer and can still see it. The text goes only to people who may read
 * documents (customers write about prices in it); is none of them left, to the office. With `crew`
 * the others of the team get the title: they must not go on with a Nachtrag that was withdrawn.
 */
async function tellOffice(
  tx: Tx,
  tenantId: string,
  documentId: string,
  input: { refId: string; title: string; body: string | null; crew?: boolean },
) {
  const people = await tx<{ id: string; involved: boolean; reads: boolean; office: boolean }[]>`
    select m.user_id as id, 'document.read' = any(r.permissions) as reads,
           'document.write' = any(r.permissions) and 'project.read_all' = any(r.permissions) as office,
           (m.user_id = d.created_by and 'project.read_all' = any(r.permissions)) or exists (
             select 1 from project_member pm
             where pm.project_id = d.project_id and pm.user_id = m.user_id) as involved
    from document d cross join membership m join role r on r.id = m.role_id
    where d.id = ${documentId}`
  const team = people.filter((p) => p.involved && p.reads)
  const { crew, ...message } = input
  const tell = (to: { id: string }[], body: string | null) =>
    notify(
      tx,
      tenantId,
      to.map((p) => p.id),
      { ...message, kind: 'offer_answered', route: `/dokumente/${documentId}`, body },
    )
  await tell(team.length ? team : people.filter((p) => p.office), message.body)
  if (crew)
    await tell(
      people.filter((p) => p.involved && !p.reads),
      null,
    )
}

export function registerOfferAcceptanceRoutes(app: FastifyInstance, services: Services) {
  // ---- Office ----

  app.post('/api/v1/documents/:id/offer-link', async (request, reply) => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const input = parse(offerLinkRequest, request.body)
    // The customer answers to the archived original; make it now if that failed after finalizing.
    const missing = await inTenant(services, auth, async (tx) => {
      const [visible] = await tx`
        select 1 from document d join project p on p.id = d.project_id
        where d.id = ${id} and ${projectVisibility(tx, auth)}`
      if (!visible) throw notFound('Das Dokument')
      const closed = await offerClosed(tx, id)
      if (closed) throw new HttpError(409, closed)
      return !(await originalOf(tx, id))
    })
    if (missing) await archiveDocumentPdf(services, auth, id)
    const token = randomToken(32)
    const link = await inTenant(services, auth, async (tx) => {
      const [doc] = await tx<{ validUntil: string | null }[]>`
        select to_char(valid_until, 'YYYY-MM-DD') as "validUntil" from document
        where id = ${id} for update`
      const closed = await offerClosed(tx, id)
      if (closed) throw new HttpError(409, closed)
      if (!(await originalOf(tx, id)))
        throw new HttpError(500, 'Das PDF des Angebots konnte nicht erstellt werden.')
      const today = todayOf(tx)
      const limit = doc?.validUntil ?? addDays(today, MAX_LINK_DAYS)
      const expiresOn = input.expiresOn ?? doc?.validUntil ?? addDays(today, DEFAULT_LINK_DAYS)
      if (expiresOn < today) throw invalid({ expiresOn: 'Das Datum liegt in der Vergangenheit.' })
      if (expiresOn > limit)
        throw invalid({
          expiresOn: doc?.validUntil
            ? `Das Angebot gilt nur bis ${germanDate(limit)}.`
            : 'Höchstens ein Jahr.',
        })
      const problem = input.consumer ? await consumerLinkProblem(tx) : null
      if (problem) throw new HttpError(409, problem, { consumer: problem })
      const { withdrawalNotice } = await documentSettings(tx)
      // One link at a time, so a forwarded old one stops working.
      await tx`update offer_link set revoked_at = now() where document_id = ${id} and revoked_at is null`
      await tx`
        insert into offer_link (tenant_id, document_id, token_hash, consumer, withdrawal_notice,
                                expires_on, created_by)
        values (${auth.tenantId}, ${id}, ${sha256(token)}, ${input.consumer},
                ${input.consumer ? (withdrawalNotice ?? null) : null}, ${expiresOn}::date, ${auth.userId})`
      return { url: pageUrl(services, request, token), expiresOn }
    })
    if (request.idempotency) request.idempotency.discard = true
    const body: OfferLink = link
    return reply.status(201).header('cache-control', 'no-store').send(body)
  })

  app.delete('/api/v1/documents/:id/offer-link', async (request, reply) => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const doc = await inTenant(services, auth, async (tx) => {
      const [found] = await tx`
        select 1 from document d join project p on p.id = d.project_id
        where d.id = ${id} and ${projectVisibility(tx, auth)} for update of d`
      if (!found) throw notFound('Das Dokument')
      if (await answerOf(tx, id))
        throw new HttpError(409, 'Der Kunde hat bereits geantwortet; der Link bleibt gültig.')
      await tx`update offer_link set revoked_at = now() where document_id = ${id} and revoked_at is null`
      return loadDocument(tx, auth, id)
    })
    return sendDocument(reply, doc)
  })

  app.get('/api/v1/documents/:id/offer-response/pdf', async (request, reply) => {
    const auth = requirePermission(request, 'document.read')
    const { id } = parse(idParam, request.params)
    const file = await inTenant(services, auth, async (tx) => {
      const [row] = await tx<{ key: string; number: string }[]>`
        select a.storage_key as key, d.number from document_artifact a
        join document d on d.id = a.document_id join project p on p.id = d.project_id
        where d.id = ${id} and a.kind = 'acceptance_pdf' and d.purged_at is null
          and ${projectVisibility(tx, auth)}`
      return row
    })
    const stream = file ? await openArtifact(services, file.key) : null
    if (!file || !stream) throw notFound('Die Annahmeerklärung')
    return reply
      .header('content-type', 'application/pdf')
      .header(
        'content-disposition',
        contentDisposition(`Annahmeerklaerung_${file.number.replace(/\//g, '-')}.pdf`),
      )
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(stream)
  })

  // The confirmation did not arrive (wrong address, mail server down): send it again, with a link
  // of its own – the first token is not stored.
  app.post('/api/v1/documents/:id/offer-confirmation', async (request, reply) => {
    const auth = requirePermission(request, 'document.write')
    const { id } = parse(idParam, request.params)
    const { to } = parse(offerConfirmationRequest, request.body)
    if (!services.config.SMTP_ENABLED)
      throw new HttpError(409, 'Der E-Mail-Versand ist nicht eingerichtet (SMTP).')
    const doc = await inTenant(services, auth, async (tx) => {
      const current = await loadDocument(tx, auth, id)
      if (!current) throw notFound('Das Dokument')
      await tx`select id from document where id = ${id} for update`
      const answer = await answerOf(tx, id)
      if (answer?.decision !== 'accepted' || current.purgedAt)
        throw new HttpError(409, 'Der Kunde hat dieses Angebot nicht online angenommen.')
      if (answer.withdrawnAt) {
        await queueWithdrawalReceipt(tx, auth.tenantId, { doc: current, answer, to })
      } else {
        const token = randomToken(32)
        const [link] = await tx<{ id: string }[]>`
          insert into offer_link (tenant_id, document_id, token_hash, consumer, withdrawal_notice,
                                  expires_on, created_by)
          select l.tenant_id, l.document_id, ${sha256(token)}, l.consumer, l.withdrawal_notice,
                 l.expires_on, ${auth.userId}
          from offer_link l join offer_response r on r.link_id = l.id where r.document_id = ${id}
          returning id`
        const state = await linkState(tx, (link as { id: string }).id)
        const url = pageUrl(services, request, token)
        await queueConfirmation(tx, auth.tenantId, { doc: current, state, answer, to, url })
      }
      return loadDocument(tx, auth, id)
    })
    return sendDocument(reply, doc)
  })

  // ---- Customer: no login, the token in the body (never in a URL that a server logs) ----

  app.post('/api/v1/public/offer/lookup', async (request, reply) => {
    const { token } = parse(publicOfferRequest, request.body)
    await rateLimit(services, `offer:ip:${request.ip}`, 60)
    const link = await findLink(services, token)
    const offer: PublicOffer = await inTenant(services, { ...link, userId: null }, (tx) =>
      publicOffer(tx, services, link),
    )
    return reply.header('cache-control', 'no-store').send(offer)
  })

  app.post('/api/v1/public/offer/pdf', async (request, reply) => {
    const { token } = parse(publicOfferRequest, request.body)
    await rateLimit(services, `offer:ip:${request.ip}`, 60)
    const link = await findLink(services, token)
    const file = await inTenant(services, { ...link, userId: null }, async (tx) => {
      await requireOpenLink(tx, link)
      const original = await originalOf(tx, link.documentId)
      return original
        ? { key: original.key, filename: await documentFileName(tx, await requireOffer(tx, link)) }
        : null
    })
    const stream = file ? await openArtifact(services, file.key) : null
    if (!file || !stream) throw new HttpError(410, GONE)
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', contentDisposition(file.filename))
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(stream)
  })

  app.post('/api/v1/public/offer/answer', async (request, reply) => {
    const input = parse(publicOfferAnswerRequest, request.body)
    await rateLimit(services, `offer:ip:${request.ip}`, 60)
    const link = await findLink(services, input.token)
    // Per link too: every try may decode a picture, whatever makes the answer fail afterwards.
    await rateLimit(services, `offer:answer:${link.id}`, 10)
    const offer: PublicOffer = await inTenant(services, { ...link, userId: null }, async (tx) => {
      // Locks in the same order as finalizing: a Nachtrag is not decided while an invoice is.
      await lockProjectBilling(tx, link.documentId)
      await tx`select id from document where id = ${link.documentId} for update`
      const { state, answer: earlier } = await requireOpenLink(tx, link)
      if (earlier) {
        // Double tap or a lost answer: the same decision again changes nothing (rule 10).
        if (earlier.decision === input.decision) return publicOffer(tx, services, link)
        throw new HttpError(409, 'Sie haben dieses Angebot bereits beantwortet.')
      }
      const accepted = input.decision === 'accepted'
      const smtp = services.config.SMTP_ENABLED
      const [company] = await tx<{ name: string; state: string | null }[]>`
        select name, federal_state as state from tenant where id = current_tenant_id()`
      if (accepted && state.consumer) {
        if (!input.email)
          throw invalid({
            email: 'Bitte angeben: Wir müssen Ihnen den Auftrag per E-Mail bestätigen.',
          })
        // Without the Bundesland the Widerrufsfrist could end on a holiday.
        if (!smtp || !company?.state)
          throw new HttpError(
            409,
            `Die Online-Annahme ist gerade nicht möglich. Bitte wenden Sie sich direkt an ${company?.name}.`,
          )
      }
      const original = await originalOf(tx, link.documentId)
      if (!original) throw new HttpError(410, GONE)
      // Decoding the image costs memory: only for an answer that can be stored, never for a closed link.
      const signature = accepted ? signatureImage(input.signature) : null
      const decidedAt = new Date(services.now()).toISOString()
      const today = todayOf(tx)
      const year = Number(today.slice(0, 4))
      const withdrawalUntil =
        accepted && state.consumer
          ? withdrawalEnd(today, await holidayDates(tx, [year, year + 1]))
          : null
      await tx`
        insert into offer_response (tenant_id, document_id, link_id, decision, signer_name, signer_email,
                                    message, consumer, early_start_text, withdrawal_until, document_sha256,
                                    decided_at)
        values (${link.tenantId}, ${link.documentId}, ${link.id}, ${input.decision}, ${input.name},
                ${input.email ?? null}, ${input.message ?? null}, ${state.consumer},
                ${accepted && state.consumer && input.earlyStart ? EARLY_START : null},
                ${withdrawalUntil}::date, decode(${original.sha256}, 'hex'), ${decidedAt}::timestamptz)`
      const doc = await requireOffer(tx, link)
      // The name stays in offer_response only: it can be anonymised there, not in the Nachtrag data.
      // The message too: everyone in the project team is told, also people without document rights.
      await applyOfferStatus(
        tx,
        {
          tenantId: link.tenantId,
          userId: null,
          decidedBy: 'Kunde (online)',
          note: `online von ${input.name}`,
        },
        { id: link.documentId, type: doc.type },
        input.decision,
      )
      if (doc.type === 'quote') {
        await tellOffice(tx, link.tenantId, link.documentId, {
          refId: link.documentId,
          title: `${offerName(doc)} online ${accepted ? 'angenommen' : 'abgelehnt'}`,
          body: [`von ${input.name}`, input.message].filter(Boolean).join(': '),
        })
      }
      if (accepted) {
        const answer = (await answerOf(tx, link.documentId)) as AnswerRow
        await storeDeclaration(tx, services, link, state, doc, answer, original.sha256, signature)
        if (smtp && input.email) {
          await queueConfirmation(tx, link.tenantId, {
            doc,
            state,
            answer,
            to: input.email,
            url: pageUrl(services, request, input.token),
          })
        }
      }
      return publicOffer(tx, services, link)
    })
    return reply.header('cache-control', 'no-store').send(offer)
  })

  // „Vertrag widerrufen“ → „Widerruf bestätigen“: recorded first and always, whatever happened since.
  app.post('/api/v1/public/offer/withdraw', async (request, reply) => {
    const input = parse(publicOfferWithdrawalRequest, request.body)
    await rateLimit(services, `offer:ip:${request.ip}`, 60)
    const link = await findLink(services, input.token)
    const offer: PublicOffer = await inTenant(services, { ...link, userId: null }, async (tx) => {
      await lockProjectBilling(tx, link.documentId)
      await tx`select id from document where id = ${link.documentId} for update`
      const { state, answer: earlier } = await requireOpenLink(tx, link)
      if (earlier?.decision !== 'accepted' || !state.consumer)
        throw new HttpError(
          409,
          'Zu diesem Angebot gibt es keinen Auftrag, der widerrufen werden kann.',
        )
      if (earlier.withdrawnAt) return publicOffer(tx, services, link)
      const receivedAt = new Date(services.now()).toISOString()
      await tx`
        update offer_response set withdrawn_at = ${receivedAt}::timestamptz, withdrawn_name = ${input.name},
               withdrawn_email = ${input.email}, withdrawal_message = ${input.message ?? null}
        where id = ${earlier.id}`
      const doc = await requireOffer(tx, link)
      const built = await builtUpon(tx, link.documentId)
      const late = earlier.withdrawalUntil !== null && todayOf(tx) > earlier.withdrawalUntil
      // Too late, or something finalized rests on it: the office decides (POST …/status).
      if (!built && !late) {
        await tx`update document set status = 'rejected' where id = ${link.documentId}`
        await tx`update change_order_meta set status = 'rejected', decided_at = now(),
                        decided_by_name = 'Kunde (online widerrufen)'
                 where document_id = ${link.documentId}`
      }
      await tellOffice(tx, link.tenantId, link.documentId, {
        refId: earlier.id,
        title: `Widerruf: ${offerName(doc)}`,
        crew: doc.type === 'change_order' && !built && !late,
        body: [
          `von ${input.name} am ${timeOf(receivedAt)}`,
          late ? 'nach Ablauf der Widerrufsfrist eingegangen, bitte entscheiden' : null,
          built ? 'Auftragsbestätigung oder Rechnung vorhanden, bitte prüfen' : null,
          services.config.SMTP_ENABLED
            ? null
            : 'E-Mail-Versand ist aus: Eingang bitte selbst bestätigen',
          input.message,
        ]
          .filter(Boolean)
          .join(' · '),
      })
      if (services.config.SMTP_ENABLED) {
        const answer = (await answerOf(tx, link.documentId)) as AnswerRow
        await queueWithdrawalReceipt(tx, link.tenantId, { doc, answer, to: input.email })
      }
      return publicOffer(tx, services, link)
    })
    return reply.header('cache-control', 'no-store').send(offer)
  })
}

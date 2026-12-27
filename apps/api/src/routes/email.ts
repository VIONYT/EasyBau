import type { Tx } from '@easybau/db'
import {
  emailHtml,
  type SignatureCompany,
  signatureLines,
  textWithSignature,
} from '@easybau/domain'
import { type EmailMessageSummary, type EmailSettings, testEmailRequest } from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { type AuthContext, inTenant, requirePermission, type Services } from '../context.js'
import { HttpError, parse } from '../http.js'
import { loadLetterhead } from './letterhead.js'

export interface QueuedEmail {
  kind:
    | 'invitation'
    | 'test'
    | 'document'
    | 'dunning'
    | 'password_reset'
    | 'email_verify'
    | 'email_change'
    | 'security_notice'
    | 'notification'
    | 'offer_confirmation'
  to: string
  subject: string
  text: string
  /** HTML part next to the text (with signature, see `signedMail`). */
  html?: string | null
  /** Archived originals or company files (AGB …) sent as attachments (read by the worker). */
  attachments?: (({ artifactId: string } | { assetId: string } | { fileId: string }) & {
    filename: string
    /** Inline image (the logo in the signature), referenced as cid:… in the HTML part. */
    contentId?: string
  })[]
  dunningNoticeId?: string | null
  /** Dokumente per E-Mail: the document is marked as sent once the server accepted the message. */
  documentId?: string | null
  cc?: string[]
  bcc?: string[]
}

/**
 * Puts a message into the outbox in the caller's transaction: it is sent only if the change
 * commits (same rule as for jobs). Replies go to the company's e-mail address if set.
 */
export async function queueEmail(
  tx: Tx,
  auth: Pick<AuthContext, 'tenantId'> & { userId: string | null },
  mail: QueuedEmail,
): Promise<string> {
  const [company] = await tx<
    { email: string | null }[]
  >`select email from tenant where id = current_tenant_id()`
  const [row] = await tx<{ id: string }[]>`
    insert into email_message (tenant_id, kind, to_address, reply_to, subject, body_text, created_by,
                               dunning_notice_id, document_id, cc_addresses, bcc_addresses, body_html)
    values (${auth.tenantId}, ${mail.kind}, ${mail.to}, ${company?.email ?? null}, ${mail.subject}, ${mail.text},
            ${auth.userId}, ${mail.dunningNoticeId ?? null}, ${mail.documentId ?? null},
            ${mail.cc ?? []}::text[], ${mail.bcc ?? []}::text[], ${mail.html ?? null})
    returning id`
  const id = (row as { id: string }).id
  for (const [position, attachment] of (mail.attachments ?? []).entries()) {
    await tx`
      insert into email_attachment (tenant_id, email_message_id, artifact_id, asset_id, file_id, filename, position,
                                    content_id)
      values (${auth.tenantId}, ${id}, ${'artifactId' in attachment ? attachment.artifactId : null},
              ${'assetId' in attachment ? attachment.assetId : null},
              ${'fileId' in attachment ? attachment.fileId : null}, ${attachment.filename}, ${position},
              ${attachment.contentId ?? null})`
  }
  return id
}

const LOGO_CID = 'logo@easybau'

/**
 * Text and HTML part with the company signature (Dokumente, Mahnungen): from the company data and
 * the letterhead logo, unless switched off in Einstellungen › E-Mail-Vorlagen. The logo goes along
 * as an inline attachment.
 */
export async function signedMail(
  tx: Tx,
  text: string,
): Promise<{ text: string; html: string | null; logo: NonNullable<QueuedEmail['attachments']> }> {
  const [company] = await tx<(SignatureCompany & { htmlSignature: boolean })[]>`
    select name, street, postal_code as "postalCode", city, phone, email, website,
           manager_name as "managerName", register_court as "registerCourt",
           register_number as "registerNumber", vat_id as "vatId",
           coalesce((settings -> 'email' ->> 'htmlSignature')::boolean, true) as "htmlSignature"
    from tenant where id = current_tenant_id()`
  if (!company?.htmlSignature) return { text, html: null, logo: [] }
  const lines = signatureLines(company)
  const layout = await loadLetterhead(tx)
  const [logo] = layout.logo
    ? await tx<{ id: string; mime: string }[]>`
        select id, mime_type as mime from tenant_asset where id = ${layout.logo.assetId} and kind = 'logo'`
    : []
  return {
    text: textWithSignature(text, lines),
    html: emailHtml(text, lines, logo ? { contentId: LOGO_CID } : null),
    logo: logo
      ? [{ assetId: logo.id, filename: `logo.${logo.mime.split('/')[1]}`, contentId: LOGO_CID }]
      : [],
  }
}

export function registerEmailRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/settings/email', async (request): Promise<EmailSettings> => {
    requirePermission(request, 'settings.read')
    return { enabled: services.config.SMTP_ENABLED, from: services.config.SMTP_FROM ?? null }
  })

  app.post('/api/v1/settings/email/test', async (request, reply) => {
    const auth = requirePermission(request, 'settings.write')
    const input = parse(testEmailRequest, request.body)
    if (!services.config.SMTP_ENABLED) {
      throw new HttpError(
        409,
        'Der E-Mail-Versand ist nicht eingerichtet (SMTP_HOST und SMTP_FROM in der .env).',
      )
    }
    await inTenant(services, auth, (tx) =>
      queueEmail(tx, auth, {
        kind: 'test',
        to: input.to ?? auth.email,
        subject: `Test-E-Mail von ${services.config.APP_NAME}`,
        text: `Hallo ${auth.displayName},\n\ndiese Test-E-Mail bestätigt, dass der E-Mail-Versand für ${auth.tenantName} funktioniert.\n`,
      }),
    )
    return reply.status(202).send({ queued: true })
  })

  app.get('/api/v1/settings/email/messages', async (request): Promise<EmailMessageSummary[]> => {
    const auth = requirePermission(request, 'settings.read')
    return inTenant(
      services,
      auth,
      (tx) => tx<EmailMessageSummary[]>`
        select id, kind, to_address as "toAddress", subject, status, attempts, last_error as "lastError",
               to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt",
               to_char(sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "sentAt"
        from email_message order by created_at desc limit 50`,
    )
  })
}

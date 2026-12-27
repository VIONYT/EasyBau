import { z } from 'zod'
import { accountToken } from './auth.js'
import { email, isoDate, optionalText, text } from './common.js'
import type { DocumentItem, DocumentTaxLine } from './documents.js'

/** Online-Annahme of an Angebot or Nachtrag (ADR 0015): link for the customer, answer, withdrawal. */

/** A drawn signature is a small PNG; Base64 adds a third. */
const SIGNATURE_BASE64_MAX = 700_000

export const offerLinkRequest = z.object({
  /** Verbraucher (Privatkunde): with Widerrufsbelehrung and „Vertrag widerrufen“. */
  consumer: z.boolean(),
  /** Last day to answer; default: Bindefrist of the offer, otherwise 30 days. */
  expiresOn: isoDate.nullish(),
})

export interface OfferLink {
  /** Shown once: only a hash of the token is stored. */
  url: string
  expiresOn: string
}

/** Sends the confirmation again (the first one could not be delivered). */
export const offerConfirmationRequest = z.object({ to: email })

/** Typed name of the customer: one line (it is printed into letters and e-mails). */
const signerName = text(200).transform((name) => name.replace(/\s+/g, ' '))

export const publicOfferRequest = z.object({ token: accountToken })

export const publicOfferAnswerRequest = z.object({
  token: accountToken,
  decision: z.enum(['accepted', 'rejected']),
  name: signerName,
  /** Where the confirmation goes; required for consumers who accept. */
  email: email.nullish(),
  message: optionalText(2000),
  /** Drawn signature (PNG, Base64); the typed name alone is enough. */
  signature: z
    .string()
    .max(SIGNATURE_BASE64_MAX, 'Die Unterschrift ist zu groß. Bitte neu zeichnen.')
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Bitte neu zeichnen.')
    .nullish(),
  /** Consumer asks to start before the Widerrufsfrist ends (wording: `earlyStartText`). */
  earlyStart: z.boolean().default(false),
})
export type PublicOfferAnswer = z.input<typeof publicOfferAnswerRequest>

export const publicOfferWithdrawalRequest = z.object({
  token: accountToken,
  name: signerName,
  /** Where the confirmation of receipt goes. */
  email,
  message: optionalText(2000),
})

/** What the customer sees: only what is in the PDF as well – no costs, no internal notes. */
export interface PublicOffer {
  company: { name: string; email: string | null; phone: string | null }
  type: 'quote' | 'change_order'
  number: string
  documentDate: string
  subject: string | null
  /** Last day to answer online. */
  expiresOn: string
  items: {
    id: string
    oz: string | null
    level: number
    positionType: DocumentItem['positionType']
    shortText: string | null
    quantity: string | null
    unit: string | null
    decimals: number
    totalCents: number | null
  }[]
  /** Positions before the Gesamtrabatt; without one the same as `netCents`. */
  itemsNetCents: number
  discountCents: number
  discountPercent: string | null
  netCents: number
  taxLines: Pick<DocumentTaxLine, 'ratePercent' | 'taxCents'>[]
  grossCents: number
  /** Notes such as § 13b, as printed on the offer. */
  notes: string[]
  /** SHA-256 of the PDF original the answer refers to. */
  sha256: string
  consumer: boolean
  withdrawalNotice: string | null
  /** Wording of the optional request to start early (consumers). */
  earlyStartText: string | null
  answer: {
    decision: 'accepted' | 'rejected'
    name: string
    decidedAt: string
    /** Address the confirmation goes to; null = none sent. */
    confirmationTo: string | null
    /** Consumers: end of the Widerrufsfrist; the page takes a withdrawal also after it. */
    withdrawalUntil: string | null
    withdrawal: { name: string; receivedAt: string; confirmationTo: string | null } | null
  } | null
}

/** Online-Annahme in the document screen of the office. */
export interface DocumentOffer {
  /** Why no (new) link can be made; null = possible. */
  blocked: string | null
  /** Suggestion for „Privatkunde“: the recipient is a person. */
  suggestConsumer: boolean
  /** Consumers need the Widerrufsbelehrung in the settings and e-mail for the confirmation. */
  consumerBlocked: string | null
  link: { expiresOn: string; consumer: boolean; createdAt: string } | null
  response: {
    documentNumber: string
    decision: 'accepted' | 'rejected'
    name: string
    email: string | null
    message: string | null
    decidedAt: string
    consumer: boolean
    earlyStart: boolean
    withdrawalUntil: string | null
    /** Last confirmation e-mail to the customer; null = none. */
    confirmation: { to: string; status: 'queued' | 'sending' | 'sent' | 'failed' } | null
    withdrawal: {
      receivedAt: string
      name: string
      email: string
      message: string | null
      /** Received after the Widerrufsfrist: the company decides whether it accepts it. */
      late: boolean
    } | null
  } | null
}

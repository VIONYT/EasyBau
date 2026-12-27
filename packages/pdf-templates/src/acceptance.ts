import { formatEuro, germanDate, type LetterheadValues } from '@easybau/domain'
import { EMPTY_BODY, type LogoPosition, letterFrame } from './frame.js'
import type { LetterBlock, LetterPdfInput } from './types.js'

/**
 * Annahmeerklärung (Online-Annahme, ADR 0015): what the customer declared on the web page, with the
 * drawn signature, archived as PDF/A next to the offer it refers to (named by its SHA-256).
 */
export function acceptanceLetter(input: {
  issuer: {
    name: string
    layout: Parameters<typeof letterFrame>[0]['layout']
    values: LetterheadValues
  }
  recipient: string[]
  /** „Angebot AN-00101“ */
  offer: string
  documentDate: string
  subject: string | null
  grossCents: number
  sha256: string
  name: string
  email: string | null
  message: string | null
  /** „28.12.2026, 10:15 Uhr“ */
  decidedAt: string
  declaration: string
  earlyStart: string | null
  withdrawalNotice: string | null
  /** Drawn signature as template asset; null = declared with the typed name. */
  signaturePath: string | null
}): Omit<LetterPdfInput, 'logo'> & { logoPosition: LogoPosition | null } {
  const title = 'Annahmeerklärung'
  const blocks: LetterBlock[] = [
    {
      kind: 'facts',
      rows: [
        { label: 'Angenommen', value: `${input.offer} vom ${germanDate(input.documentDate)}` },
        ...(input.subject ? [{ label: 'Betreff', value: input.subject }] : []),
        { label: 'Gesamtpreis', value: `${formatEuro(BigInt(input.grossCents))} (brutto)` },
        { label: 'Erklärt am', value: input.decidedAt },
        { label: 'Von', value: [input.name, input.email].filter(Boolean).join(', ') },
      ],
    },
    { kind: 'heading', text: 'Erklärung' },
    { kind: 'text', text: input.declaration },
    ...(input.earlyStart ? [{ kind: 'text' as const, text: input.earlyStart }] : []),
    ...(input.message
      ? [
          { kind: 'heading' as const, text: 'Nachricht' },
          { kind: 'text' as const, text: input.message },
        ]
      : []),
    {
      kind: 'signatures',
      items: [
        {
          label: input.signaturePath ? 'Unterschrift' : 'Bestätigt durch Eingabe des Namens',
          name: input.name,
          date: input.decidedAt,
          image: input.signaturePath,
        },
      ],
    },
    ...(input.withdrawalNotice
      ? [
          { kind: 'heading' as const, text: 'Widerrufsbelehrung (wie angezeigt)' },
          { kind: 'text' as const, text: input.withdrawalNotice },
        ]
      : []),
    { kind: 'heading', text: 'Nachweis' },
    {
      kind: 'text',
      text: `Elektronisch abgegeben über die Online-Annahme von ${input.issuer.name}. Prüfsumme (SHA-256) des angenommenen PDF: ${input.sha256}`,
    },
  ]
  return {
    ...letterFrame({
      issuerName: input.issuer.name,
      layout: input.issuer.layout,
      values: input.issuer.values,
      recipient: input.recipient,
      info: [
        { label: 'Zu', value: input.offer },
        { label: 'Erklärt am', value: input.decidedAt },
      ],
      title: `${title} ${input.offer}`,
      watermark: null,
    }),
    body: { ...EMPTY_BODY, heading: title, subject: input.offer, small: [], blocks },
  }
}

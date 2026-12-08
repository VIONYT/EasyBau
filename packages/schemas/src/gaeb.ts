import { z } from 'zod'

/**
 * GAEB DA XML 3.2/3.3/3.4: ein LV (X81–X83) als neues Angebot oder einen Auftrag (X86) als
 * Auftragsbestätigung aus dem passenden GAEB-Angebot im Projekt einlesen.
 */
export const gaebImportRequest = z.object({
  xml: z
    .string()
    .min(1, 'Die Datei ist leer.')
    .max(10_000_000, 'Die Datei ist zu groß (max. 10 MB).'),
  /** Nur prüfen und Vorschau zeigen (Standard), sonst Angebot anlegen. */
  dryRun: z.boolean().default(true),
  /** Original file name and bytes (Base64), kept in the project's Ablage on import. */
  filename: z.string().trim().min(1).max(200).optional(),
  original: z.base64().max(14_000_000, 'Die Datei ist zu groß (max. 10 MB).').optional(),
})
export type GaebImportRequest = z.infer<typeof gaebImportRequest>

export interface GaebImportResult {
  dryRun: boolean
  /** Austauschphase, e.g. "83". */
  phase: string
  version: string
  projectName: string
  boqName: string
  titles: number
  items: number
  texts: number
  /** GAEB units without a matching unit (symbol, name or alias). */
  unknownUnits: string[]
  /** Everything that blocks the import (unknown units, invalid quantities, Zuschlagspositionen). */
  problems: string[]
  /** Set when the quote (X83) or the order confirmation (X86) was created. */
  documentId: string | null
  /** X86: the matched quote and what the award changes in it. */
  award: {
    quoteId: string
    quoteNumber: string | null
    deviations: GaebDeviation[]
  } | null
  /** After the import: what was done beyond the award (e.g. a Kalkulation removed). */
  hints: string[]
}

/** A difference between the award (X86) and the quote. */
export interface GaebDeviation {
  oz: string
  shortText: string
  /** quantity/price changed, removed (entfällt, Alternative not chosen), accepted (Alternative/Bedarf). */
  kind: 'quantity' | 'price' | 'removed' | 'accepted'
  /** Quote value and award value (quantity, or price in cents as text). */
  from: string | null
  to: string | null
}

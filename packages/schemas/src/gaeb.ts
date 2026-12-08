import { z } from 'zod'

/** GAEB DA XML 3.2/3.3 (X81–X83) als neues Angebot im Projekt einlesen. */
export const gaebImportRequest = z.object({
  xml: z
    .string()
    .min(1, 'Die Datei ist leer.')
    .max(10_000_000, 'Die Datei ist zu groß (max. 10 MB).'),
  /** Nur prüfen und Vorschau zeigen (Standard), sonst Angebot anlegen. */
  dryRun: z.boolean().default(true),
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
  /** Set when the quote was created. */
  documentId: string | null
}

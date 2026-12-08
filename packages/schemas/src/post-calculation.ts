import { z } from 'zod'
import { id, isoDate, text } from './common.js'
import { COST_TYPES } from './constants.js'
import type { CostType } from './incoming.js'
import type { ProjectFiguresDto } from './projects.js'

/** Nachkalkulation: costs recorded by hand per project; net, negative = credit. */
export const projectCostRequest = z.object({
  costDate: isoDate,
  costType: z.enum(COST_TYPES, 'Unbekannte Kostenart.'),
  description: text(300),
  netCents: z
    .number('Betrag fehlt.')
    .int('Betrag in Cent erwartet.')
    .refine((v) => v !== 0, 'Der Betrag darf nicht 0 sein.')
    .refine((v) => Math.abs(v) <= 10_000_000_000, 'Der Betrag ist zu groß.'),
  /** Contract position the cost belongs to (optional, Nachkalkulation je Position). */
  documentItemId: id.nullable().optional(),
})
export type ProjectCostRequest = z.infer<typeof projectCostRequest>
export const projectCostPatch = projectCostRequest.partial()

export interface ProjectCostDto {
  id: string
  costDate: string
  costType: CostType
  description: string
  netCents: number
  documentItemId: string | null
  createdBy: string
}

export interface PostCalculationDto {
  /** Soll documents (like the Soll-Stunden); null = nothing to compare with. */
  basis: ProjectFiguresDto['hoursBasis']
  rows: { kind: CostType; plannedCents: number; actualCents: number; differenceCents: number }[]
  /** Positions without Kalkulation, counted at VK. */
  uncalculatedCents: number
  uncalculatedCount: number
  plannedTotalCents: number
  actualTotalCents: number
  incomingCents: number
  manualCents: number
  timesCents: number
  plannedHours: string
  /** Approved hours only. */
  actualHours: string
  /** Approved hours of people without Lohngruppe (not in the labor costs). */
  unratedHours: string
  /** Recorded but not yet approved hours (not in the labor costs). */
  openHours: string
  contractNetCents: number | null
  billedNetCents: number
  plannedContributionCents: number | null
  actualContributionCents: number
  costs: ProjectCostDto[]
  /** Positions with assigned times or costs: Soll vs Ist hours, labor and other costs. */
  positions: {
    id: string
    oz: string | null
    shortText: string
    /** False: no longer among the Soll positions. */
    planned: boolean
    plannedHours: string
    actualHours: string
    plannedLaborCents: number
    actualLaborCents: number
    /** Material, equipment, subcontract and other costs of the Kalkulation. */
    plannedOtherCents: number
    /** Incoming invoices and costs by hand assigned to the position. */
    actualOtherCents: number
  }[]
  /** Approved hours without a position. */
  unassignedHours: string
}

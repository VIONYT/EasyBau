import { z } from 'zod'
import { id, isoDate, optionalText } from './common.js'

/** Plantafel Stufe 2: Einsätze – a person planned on a project for a period of days. */

const period = z
  .object({ startDate: isoDate, endDate: isoDate })
  .refine((v) => v.startDate <= v.endDate, {
    path: ['endDate'],
    message: 'Das Ende liegt vor dem Beginn.',
  })

export const assignmentRequest = z
  .object({
    /** Client id: repeating the request with the same id returns the assignment. */
    id: id.optional(),
    userId: id,
    projectId: id,
    startDate: isoDate,
    endDate: isoDate,
    note: optionalText(200),
  })
  .refine((v) => v.startDate <= v.endDate, {
    path: ['endDate'],
    message: 'Das Ende liegt vor dem Beginn.',
  })
export type AssignmentRequest = z.infer<typeof assignmentRequest>

export const assignmentPatch = period
export const assignmentQuery = z
  .object({ from: isoDate, to: isoDate })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'Das Ende liegt vor dem Beginn.' })

export interface AssignmentDto {
  id: string
  user: { id: string; displayName: string }
  project: { id: string; number: string | null; name: string; color: string | null }
  startDate: string
  endDate: string
  note: string | null
}

/** Urlaubskonto of a person for one year (days; halves allowed). */
export interface VacationAccountDto {
  user: { id: string; displayName: string }
  year: number
  /** null: not entered yet. */
  entitlementDays: number | null
  /** Resturlaub from the previous year, entered by hand (may be negative). */
  carriedOverDays: number
  /** Vacation days up to today. */
  takenDays: number
  /** Vacation days after today (planned). */
  plannedDays: number
  /** Entitlement + Resturlaub − taken − planned; null without entitlement. */
  remainingDays: number | null
}

export const vacationQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) })
const halfDays = (min: number) =>
  z
    .number()
    .min(min)
    .max(100)
    .refine((v) => Number.isInteger(v * 2), 'Nur ganze oder halbe Tage.')
export const vacationAccountRequest = z.object({
  entitlementDays: halfDays(0),
  carriedOverDays: halfDays(-100).default(0),
})

export const ABSENCE_KINDS = ['vacation', 'sick', 'school', 'other'] as const
export type AbsenceKind = (typeof ABSENCE_KINDS)[number]

/** Abwesenheit (Urlaub, Krank …), entered by the office. */
export const absenceRequest = z
  .object({
    id: id.optional(),
    userId: id,
    kind: z.enum(ABSENCE_KINDS, 'Unbekannte Art.'),
    startDate: isoDate,
    endDate: isoDate,
    /** Only for one day: counts 0.5 in the Urlaubskonto. */
    halfDay: z.boolean().default(false),
    note: optionalText(200),
  })
  .refine((v) => v.startDate <= v.endDate, {
    path: ['endDate'],
    message: 'Das Ende liegt vor dem Beginn.',
  })
  .refine((v) => !v.halfDay || v.startDate === v.endDate, {
    path: ['halfDay'],
    message: 'Ein halber Tag geht nur für einen einzelnen Tag.',
  })
export type AbsenceRequest = z.infer<typeof absenceRequest>
export const absencePatch = period

export interface AbsenceDto {
  id: string
  user: { id: string; displayName: string }
  /** null: the reason is only shown to the office and the person (health data). */
  kind: AbsenceKind | null
  startDate: string
  endDate: string
  halfDay: boolean
  note: string | null
}

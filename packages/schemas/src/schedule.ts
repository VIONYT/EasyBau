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

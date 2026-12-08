import { z } from 'zod'
import { id, isoDate, optionalText } from './common.js'

/** Zeiterfassung (Phase 2): times recorded afterwards per person, project and day. */

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit im Format HH:MM erwartet.')

export const timeEntryRequest = z
  .object({
    /** Client id (offline): repeating the request with the same id returns the entry. */
    id: id.optional(),
    /** Persons the entry is for (Kolonne); default: oneself. */
    userIds: z.array(id).min(1).max(50).optional(),
    projectId: id,
    workDate: isoDate,
    start: clock,
    end: clock,
    breakMinutes: z.coerce.number().int().min(0).max(720).default(0),
    note: optionalText(500),
    /** Contract position worked on (Nachkalkulation je Position), optional. */
    documentItemId: id.optional(),
  })
  .refine((v) => v.end > v.start, {
    path: ['end'],
    message: 'Das Ende muss nach dem Beginn liegen (über Mitternacht bitte zwei Einträge).',
  })
  .refine((v) => !(v.id && (v.userIds?.length ?? 0) > 1), {
    path: ['id'],
    message: 'Eine eigene ID nur für einen Eintrag.',
  })
export type TimeEntryRequest = z.infer<typeof timeEntryRequest>

export const timeEntryQuery = z
  .object({
    from: isoDate,
    to: isoDate,
    userId: id.optional(),
    projectId: id.optional(),
  })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'Das Ende liegt vor dem Beginn.' })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000, {
    path: ['to'],
    message: 'Höchstens ein Jahr auf einmal.',
  })

export const timeApproveRequest = z.object({ ids: z.array(id).min(1).max(500) })

/** ArbZG hints, plus `absent`: the person has an Abwesenheit (Urlaub, krank …) that day. */
export type WorkingTimeHintKey = 'over_10_hours' | 'break_30' | 'break_45' | 'absent'

/** A position of the contract (AB + beauftragte Nachträge) times can be assigned to. */
export interface TimePosition {
  id: string
  oz: string | null
  shortText: string
}

export interface TimeEntryDto {
  id: string
  user: { id: string; displayName: string }
  project: { id: string; number: string | null; name: string }
  workDate: string
  start: string
  end: string
  breakMinutes: number
  /** Worked minutes; a reversal counts negatively in sums. */
  minutes: number
  note: string | null
  /** Contract position worked on, if assigned. */
  position: TimePosition | null
  approvedAt: string | null
  /** This entry is a reversal (Gegenbuchung) of another one. */
  reversesEntryId: string | null
  /** This entry was reversed. */
  reversed: boolean
  canDelete: boolean
}

export interface TimeEntryList {
  items: TimeEntryDto[]
  /** Per person and day (without reversed entries): totals and hints by the Arbeitszeitgesetz. */
  days: {
    userId: string
    workDate: string
    workedMinutes: number
    breakMinutes: number
    hints: WorkingTimeHintKey[]
  }[]
}

/**
 * Zeiterfassung: Hinweise nach dem Arbeitszeitgesetz für einen Tag einer Person (nur Hinweise,
 * nichts wird abgezogen – Entscheidung Nutzer):
 * - § 3 ArbZG: höchstens 10 Stunden Arbeitszeit am Tag.
 * - § 4 ArbZG: bei mehr als 6 Stunden mindestens 30 Minuten Pause, bei mehr als 9 Stunden 45 Minuten;
 *   als Pause zählen die erfasste Pause und Lücken von mindestens 15 Minuten zwischen zwei Einträgen.
 * shortcut: "nicht länger als 6 Stunden hintereinander ohne Pause" (§ 4 Satz 3) is not checked,
 * until someone asks for it. Keine Rechtsberatung.
 */

export interface WorkSlice {
  /** HH:MM */
  start: string
  /** HH:MM, after start */
  end: string
  breakMinutes: number
}

export type WorkingTimeHint = 'over_10_hours' | 'break_30' | 'break_45'

export interface WorkingDay {
  workedMinutes: number
  breakMinutes: number
  hints: WorkingTimeHint[]
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Minimum pause block that counts as Ruhepause (§ 4 Satz 2 ArbZG). */
const MIN_PAUSE_BLOCK = 15

export function workingDay(slices: readonly WorkSlice[]): WorkingDay {
  const sorted = [...slices].sort((a, b) => toMinutes(a.start) - toMinutes(b.start))
  let workedMinutes = 0
  let breakMinutes = 0
  let lastEnd: number | null = null
  for (const s of sorted) {
    const start = toMinutes(s.start)
    const end = toMinutes(s.end)
    workedMinutes += end - start - s.breakMinutes
    breakMinutes += s.breakMinutes
    if (lastEnd !== null && start - lastEnd >= MIN_PAUSE_BLOCK) breakMinutes += start - lastEnd
    lastEnd = lastEnd === null ? end : Math.max(lastEnd, end)
  }
  const hints: WorkingTimeHint[] = []
  if (workedMinutes > 600) hints.push('over_10_hours')
  if (workedMinutes > 540 && breakMinutes < 45) hints.push('break_45')
  else if (workedMinutes > 360 && breakMinutes < 30) hints.push('break_30')
  return { workedMinutes, breakMinutes, hints }
}

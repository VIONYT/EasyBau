/**
 * Urlaubskonto (Entscheidung Nutzer: Anspruch je Person und Jahr, Resturlaub von Hand): a vacation
 * absence counts its working days in the year – weekdays with working hours, without public
 * holidays; a half day counts 0.5.
 */
export interface VacationPeriod {
  startDate: string
  endDate: string
  halfDay: boolean
}

const DAY = 86_400_000

export function vacationDays(
  periods: readonly VacationPeriod[],
  year: number,
  /** ISO weekdays with working hours (1 = Monday). */
  workingWeekdays: ReadonlySet<number>,
  holidays: ReadonlySet<string>,
): number {
  // Half days per date; overlapping absences count a date once (a full day wins).
  const halfDays = new Map<number, number>()
  for (const p of periods) {
    const from = Math.max(Date.parse(`${p.startDate}T00:00:00Z`), Date.UTC(year, 0, 1))
    const to = Math.min(Date.parse(`${p.endDate}T00:00:00Z`), Date.UTC(year, 11, 31))
    for (let t = from; t <= to; t += DAY) {
      const date = new Date(t)
      const weekday = date.getUTCDay() || 7
      if (!workingWeekdays.has(weekday) || holidays.has(date.toISOString().slice(0, 10))) continue
      halfDays.set(t, Math.max(halfDays.get(t) ?? 0, p.halfDay ? 1 : 2))
    }
  }
  let sum = 0
  for (const n of halfDays.values()) sum += n
  return sum / 2
}

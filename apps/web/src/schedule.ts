/**
 * Plantafel (DESIGN.md §2, Phase 2): date arithmetic for the timeline of project periods.
 * Dates are ISO strings (YYYY-MM-DD) computed in UTC, so time zones and summer time never shift a day.
 */

const DAY = 86_400_000
const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
const toIso = (time: number) => new Date(time).toISOString().slice(0, 10)

export const addDays = (iso: string, days: number): string => toIso(toTime(iso) + days * DAY)
export const daysBetween = (from: string, to: string): number =>
  Math.round((toTime(to) - toTime(from)) / DAY)

/** 0 = Monday … 6 = Sunday */
export const weekdayOf = (iso: string): number => (new Date(toTime(iso)).getUTCDay() + 6) % 7

export const mondayOf = (iso: string): string => addDays(iso, -weekdayOf(iso))

/** Kalenderwoche nach ISO 8601 (the week with the year's first Thursday is week 1). */
export function isoWeek(iso: string): number {
  const thursday = addDays(iso, 3 - weekdayOf(iso))
  const jan1 = `${thursday.slice(0, 4)}-01-01`
  return Math.floor(daysBetween(jan1, thursday) / 7) + 1
}

export interface ScheduleDay {
  date: string
  week: number
  weekend: boolean
}

/** The days of `weeks` weeks starting on the Monday of `start`. */
export function scheduleDays(start: string, weeks: number): ScheduleDay[] {
  const monday = mondayOf(start)
  return Array.from({ length: weeks * 7 }, (_, i) => {
    const date = addDays(monday, i)
    return { date, week: isoWeek(date), weekend: weekdayOf(date) >= 5 }
  })
}

export interface Bar {
  /** Index of the first and last visible day. */
  from: number
  to: number
  /** The period goes on before / after the visible window (or has no start / end). */
  cutStart: boolean
  cutEnd: boolean
}

/** Where a period lies in the window; null without dates or outside the window. */
export function barOf(
  period: { startDate: string | null; endDate: string | null },
  days: readonly ScheduleDay[],
): Bar | null {
  const first = days[0]?.date
  const last = days.at(-1)?.date
  if (!first || !last || (!period.startDate && !period.endDate)) return null
  const start = period.startDate ?? first
  const end = period.endDate ?? last
  if (end < first || start > last) return null
  return {
    from: Math.max(0, daysBetween(first, start)),
    to: Math.min(days.length - 1, daysBetween(first, end)),
    cutStart: !period.startDate || start < first,
    cutEnd: !period.endDate || end > last,
  }
}

export interface Period {
  startDate: string | null
  endDate: string | null
}

/** Moves the whole period; a missing start or end stays missing. */
export function movePeriod(period: Period, days: number): Period {
  return {
    startDate: period.startDate && addDays(period.startDate, days),
    endDate: period.endDate && addDays(period.endDate, days),
  }
}

/** Moves only the end (never before the start); a period without end keeps none. */
export function resizePeriodEnd(period: Period, days: number): Period {
  if (!period.endDate) return period
  const end = addDays(period.endDate, days)
  return {
    startDate: period.startDate,
    endDate: period.startDate && end < period.startDate ? period.startDate : end,
  }
}

/**
 * Lanes for bars in one row: overlapping bars (e.g. one person on two sites at once) get their
 * own lane instead of hiding each other. Returns the lane per bar, in input order.
 */
export function lanesOf(bars: readonly { from: number; to: number }[]): number[] {
  const order = bars.map((_, i) => i).sort((a, b) => (bars[a]?.from ?? 0) - (bars[b]?.from ?? 0))
  const laneEnds: number[] = []
  const lanes: number[] = new Array(bars.length).fill(0)
  for (const i of order) {
    const bar = bars[i] as { from: number; to: number }
    let lane = laneEnds.findIndex((end) => end < bar.from)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = bar.to
    lanes[i] = lane
  }
  return lanes
}

/** Ids of assignments that share at least one day with another assignment of the same person. */
export function doubleBooked(
  assignments: readonly { id: string; userId: string; startDate: string; endDate: string }[],
): Set<string> {
  const ids = new Set<string>()
  for (const a of assignments)
    for (const b of assignments)
      if (
        a.id !== b.id &&
        a.userId === b.userId &&
        a.startDate <= b.endDate &&
        b.startDate <= a.endDate
      )
        ids.add(a.id)
  return ids
}

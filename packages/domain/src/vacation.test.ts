import { describe, expect, it } from 'vitest'
import { vacationDays } from './vacation.js'

const MO_FR = new Set([1, 2, 3, 4, 5])

describe('vacationDays', () => {
  it('counts working days without weekends and public holidays', () => {
    // Mon 2026-12-21 … Sun 2027-01-03: 25./26.12. and 1.1. are holidays.
    const period = { startDate: '2026-12-21', endDate: '2027-01-03', halfDay: false }
    const holidays = new Set(['2026-12-25', '2026-12-26', '2027-01-01'])
    // 2026: Mo 21 – Fr 25 (without 25.) = 4, Mo 28 – Do 31 = 4.
    expect(vacationDays([period], 2026, MO_FR, holidays)).toBe(8)
    // 2027: Fr 1.1. is a holiday, then weekend.
    expect(vacationDays([period], 2027, MO_FR, holidays)).toBe(0)
  })

  it('counts a half day as 0.5 and uses the working week of the company', () => {
    const periods = [
      { startDate: '2026-06-05', endDate: '2026-06-05', halfDay: true },
      { startDate: '2026-06-06', endDate: '2026-06-06', halfDay: false },
    ]
    expect(vacationDays(periods, 2026, MO_FR, new Set())).toBe(0.5)
    expect(vacationDays(periods, 2026, new Set([1, 2, 3, 4, 5, 6]), new Set())).toBe(1.5)
    expect(vacationDays(periods, 2025, MO_FR, new Set())).toBe(0)
  })

  it('counts a date once when absences overlap', () => {
    const full = { startDate: '2026-06-01', endDate: '2026-06-02', halfDay: false }
    const half = { startDate: '2026-06-01', endDate: '2026-06-01', halfDay: true }
    expect(vacationDays([full, full], 2026, MO_FR, new Set())).toBe(2)
    expect(vacationDays([half, full], 2026, MO_FR, new Set())).toBe(2)
    expect(vacationDays([half, half], 2026, MO_FR, new Set())).toBe(0.5)
  })
})

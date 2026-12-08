import { describe, expect, it } from 'vitest'
import {
  addDays,
  barOf,
  doubleBooked,
  isoWeek,
  lanesOf,
  mondayOf,
  movePeriod,
  resizePeriodEnd,
  scheduleDays,
  weekdayOf,
} from './schedule'

describe('Plantafel dates', () => {
  it('computes ISO weeks across year boundaries', () => {
    expect(isoWeek('2026-12-07')).toBe(50)
    expect(isoWeek('2026-12-31')).toBe(53) // 2026 has 53 weeks (starts on a Thursday)
    expect(isoWeek('2027-01-03')).toBe(53)
    expect(isoWeek('2027-01-04')).toBe(1)
    expect(isoWeek('2025-12-29')).toBe(1) // belongs to 2026
  })

  it('finds weekdays and Mondays', () => {
    expect(weekdayOf('2026-12-07')).toBe(0)
    expect(weekdayOf('2026-12-13')).toBe(6)
    expect(mondayOf('2026-12-13')).toBe('2026-12-07')
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30') // across summer time
  })

  it('lays out weeks from Monday with weekends marked', () => {
    const days = scheduleDays('2026-12-09', 2)
    expect(days).toHaveLength(14)
    expect(days[0]).toEqual({ date: '2026-12-07', week: 50, weekend: false })
    expect(days.filter((d) => d.weekend).map((d) => d.date)).toEqual([
      '2026-12-12',
      '2026-12-13',
      '2026-12-19',
      '2026-12-20',
    ])
  })

  it('places a period in the window and cuts it at the edges', () => {
    const days = scheduleDays('2026-12-07', 2) // 07.12. – 20.12.
    expect(barOf({ startDate: '2026-12-09', endDate: '2026-12-11' }, days)).toEqual({
      from: 2,
      to: 4,
      cutStart: false,
      cutEnd: false,
    })
    expect(barOf({ startDate: '2026-11-01', endDate: '2027-01-31' }, days)).toEqual({
      from: 0,
      to: 13,
      cutStart: true,
      cutEnd: true,
    })
    // Without end it runs on; without dates or outside the window it is not shown.
    expect(barOf({ startDate: '2026-12-15', endDate: null }, days)).toEqual({
      from: 8,
      to: 13,
      cutStart: false,
      cutEnd: true,
    })
    expect(barOf({ startDate: null, endDate: null }, days)).toBeNull()
    expect(barOf({ startDate: '2026-12-21', endDate: '2026-12-24' }, days)).toBeNull()
  })

  it('moves and resizes periods without losing open ends', () => {
    expect(movePeriod({ startDate: '2026-12-07', endDate: '2026-12-11' }, 7)).toEqual({
      startDate: '2026-12-14',
      endDate: '2026-12-18',
    })
    expect(movePeriod({ startDate: '2026-12-07', endDate: null }, -1)).toEqual({
      startDate: '2026-12-06',
      endDate: null,
    })
    expect(resizePeriodEnd({ startDate: '2026-12-07', endDate: '2026-12-11' }, 3)).toEqual({
      startDate: '2026-12-07',
      endDate: '2026-12-14',
    })
    // Never before the start; no end stays no end.
    expect(resizePeriodEnd({ startDate: '2026-12-07', endDate: '2026-12-08' }, -5)).toEqual({
      startDate: '2026-12-07',
      endDate: '2026-12-07',
    })
    expect(resizePeriodEnd({ startDate: '2026-12-07', endDate: null }, 2)).toEqual({
      startDate: '2026-12-07',
      endDate: null,
    })
  })

  it('puts overlapping bars on separate lanes', () => {
    expect(lanesOf([])).toEqual([])
    // 0–5 and 6–9 fit one lane; 4–8 overlaps both and needs a second one.
    expect(
      lanesOf([
        { from: 6, to: 9 },
        { from: 0, to: 5 },
        { from: 4, to: 8 },
      ]),
    ).toEqual([0, 0, 1])
    // Sharing a day is an overlap (same day on two sites).
    expect(
      lanesOf([
        { from: 0, to: 3 },
        { from: 3, to: 5 },
      ]),
    ).toEqual([0, 1])
  })

  it('marks a person planned twice on the same day', () => {
    const a = (id: string, userId: string, startDate: string, endDate: string) => ({
      id,
      userId,
      startDate,
      endDate,
    })
    expect(
      doubleBooked([
        a('1', 'anna', '2026-12-07', '2026-12-09'),
        a('2', 'anna', '2026-12-09', '2026-12-09'),
        a('3', 'anna', '2026-12-10', '2026-12-11'),
        a('4', 'ben', '2026-12-07', '2026-12-11'),
      ]),
    ).toEqual(new Set(['1', '2']))
  })
})

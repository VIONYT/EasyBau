import { describe, expect, it } from 'vitest'
import { workingDay } from './working-time.js'

describe('workingDay (ArbZG §§ 3, 4)', () => {
  it('sums work and pauses of a day', () => {
    expect(workingDay([])).toEqual({ workedMinutes: 0, breakMinutes: 0, hints: [] })
    expect(workingDay([{ start: '07:00', end: '15:45', breakMinutes: 45 }])).toEqual({
      workedMinutes: 480,
      breakMinutes: 45,
      hints: [],
    })
  })

  it('asks for 30 minutes after 6 hours and 45 after 9', () => {
    expect(workingDay([{ start: '07:00', end: '13:00', breakMinutes: 0 }]).hints).toEqual([])
    expect(workingDay([{ start: '07:00', end: '13:30', breakMinutes: 15 }]).hints).toEqual([
      'break_30',
    ])
    expect(workingDay([{ start: '07:00', end: '16:45', breakMinutes: 30 }]).hints).toEqual([
      'break_45',
    ])
  })

  it('counts gaps of at least 15 minutes between entries as pause, in any order', () => {
    const day = workingDay([
      { start: '12:30', end: '16:00', breakMinutes: 0 },
      { start: '07:00', end: '12:00', breakMinutes: 0 },
    ])
    expect(day).toEqual({ workedMinutes: 510, breakMinutes: 30, hints: [] })
    // 10 minutes between two sites is no Ruhepause.
    expect(
      workingDay([
        { start: '07:00', end: '11:00', breakMinutes: 0 },
        { start: '11:10', end: '14:00', breakMinutes: 0 },
      ]).hints,
    ).toEqual(['break_30'])
  })

  it('warns above 10 hours', () => {
    expect(workingDay([{ start: '06:00', end: '17:30', breakMinutes: 45 }]).hints).toEqual([
      'over_10_hours',
    ])
  })
})

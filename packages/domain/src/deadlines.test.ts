import { describe, expect, it } from 'vitest'
import { addYears, offerFollowUp, remindOfDeadline, withdrawalEnd } from './deadlines.js'

const none = new Set<string>()

describe('Fristenwächter', () => {
  it('adds years for Gewährleistung and Einbehalt (29 February → 28 February)', () => {
    expect(addYears('2026-03-15', 5)).toBe('2031-03-15')
    expect(addYears('2028-02-29', 4)).toBe('2032-02-29')
    expect(addYears('2028-02-29', 5)).toBe('2033-02-28')
  })

  it('follows an offer up after 14 days, earlier when the Bindefrist ends first', () => {
    expect(offerFollowUp({ sentOn: '2026-12-01', validUntil: null })).toBe('2026-12-15')
    expect(offerFollowUp({ sentOn: '2026-12-01', validUntil: '2027-01-31' })).toBe('2026-12-15')
    expect(offerFollowUp({ sentOn: '2026-12-01', validUntil: '2026-12-10' })).toBe('2026-12-07')
    // Bindefrist of two days: the next day, not before the offer was sent.
    expect(offerFollowUp({ sentOn: '2026-12-01', validUntil: '2026-12-03' })).toBe('2026-12-02')
  })

  it('reminds from the lead time until a week after the deadline', () => {
    const due = (date: string) => remindOfDeadline(date, '2026-12-27', 30)
    expect(due('2027-01-26')).toBe(true)
    expect(due('2027-01-27')).toBe(false)
    expect(due('2026-12-20')).toBe(true)
    expect(due('2026-12-19')).toBe(false)
  })

  it('ends the Widerrufsfrist after 14 days, on a working day (§ 193 BGB)', () => {
    // Accepted on Monday 2026-12-28 → Monday 2027-01-11.
    expect(withdrawalEnd('2026-12-28', none)).toBe('2027-01-11')
    // Friday 2026-12-11 → Friday 2026-12-25, holiday → Monday 2026-12-28.
    expect(withdrawalEnd('2026-12-11', new Set(['2026-12-25', '2026-12-26']))).toBe('2026-12-28')
    // Saturday 2026-12-05 → Saturday 2026-12-19 → Monday 2026-12-21.
    expect(withdrawalEnd('2026-12-05', none)).toBe('2026-12-21')
  })
})

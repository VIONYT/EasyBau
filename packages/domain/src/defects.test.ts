import { describe, expect, it } from 'vitest'
import { type DefectStep, defectNumber, defectStep, defectsFromText } from './defects.js'

const step = (from: DefectStep, to: DefectStep, twoStep: boolean, canReview: boolean) =>
  defectStep({ from, to, twoStep, canReview })

describe('Mängel', () => {
  it('two steps: site reports „behoben“, the project lead closes or opens again', () => {
    expect(step('open', 'fixed', true, false)).toBe('fixed')
    expect(step('fixed', 'open', true, false)).toBe('open')
    expect(step('fixed', 'done', true, false)).toBeNull()
    expect(step('open', 'done', true, false)).toBeNull()
    expect(step('done', 'open', true, false)).toBeNull()
    expect(step('fixed', 'done', true, true)).toBe('done')
    expect(step('open', 'done', true, true)).toBe('done')
    expect(step('done', 'open', true, true)).toBe('open')
  })

  it('one step: whoever fixes it closes it', () => {
    expect(step('open', 'done', false, false)).toBe('done')
    expect(step('done', 'open', false, false)).toBe('open')
    // Reported as fixed before the company switched to one step.
    expect(step('fixed', 'done', false, false)).toBe('done')
  })

  it('takes late reports from the offline outbox without an error', () => {
    expect(step('fixed', 'fixed', true, false)).toBe('fixed')
    // Checked and closed meanwhile: stays done, also for people who may close.
    expect(step('done', 'fixed', true, false)).toBe('done')
    expect(step('done', 'fixed', true, true)).toBe('done')
    // One step meanwhile: „behoben“ closes it.
    expect(step('open', 'fixed', false, false)).toBe('done')
  })

  it('numbers defects and splits the text of a protocol into lines', () => {
    expect(defectNumber(7)).toBe('M-007')
    expect(defectNumber(1234)).toBe('M-1234')
    expect(
      defectsFromText('- Fenster klemmt\r\n\n Fuge offen \n2. OG Bad: Kratzer\n• Tür\n10 mm Spalt'),
    ).toEqual(['Fenster klemmt', 'Fuge offen', '2. OG Bad: Kratzer', 'Tür', '10 mm Spalt'])
    expect(defectsFromText('  \n')).toEqual([])
  })
})

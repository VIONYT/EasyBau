import { describe, expect, it } from 'vitest'
import { rateCents } from './payment-plan.js'

describe('rateCents', () => {
  it('takes a percentage of the net sum, rounded half up, or the fixed amount', () => {
    expect(rateCents(1_000_000n, { percent: '30', amountCents: null })).toBe(300_000n)
    expect(rateCents(333_335n, { percent: '33.3333', amountCents: null })).toBe(111_112n)
    expect(rateCents(100_001n, { percent: '50', amountCents: null })).toBe(50_001n)
    expect(rateCents(1_000_000n, { percent: null, amountCents: 250_000n })).toBe(250_000n)
    expect(rateCents(1_000_000n, { percent: null, amountCents: null })).toBe(0n)
  })
})

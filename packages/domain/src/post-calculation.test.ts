import { describe, expect, it } from 'vitest'
import { calculateItem } from './calculation/item.js'
import { postCalculation } from './post-calculation.js'

describe('postCalculation', () => {
  it('compares Soll and Ist per cost kind with a reference project', () => {
    // 10 m² à (0,5 Std × 40 € + 12 € Material), 20 % Zuschlag → Soll 200 € Lohn, 120 € Material.
    const calc = calculateItem({
      quantity: '10',
      costLines: [
        { kind: 'labor', quantity: '0.5', unit: 'Std', unitCostCents: 4000, markupPercent: 20 },
        { kind: 'material', quantity: '1', unitCostCents: 1200, markupPercent: 20 },
      ],
    })
    const result = postCalculation({
      planned: [
        { byKind: calc.byKind, totalCents: calc.totalCents, laborHours: calc.laborHours },
        { byKind: null, totalCents: 5000n, laborHours: '0' },
      ],
      times: [
        { minutes: 330, costPerHourCents: 4000n }, // 5,5 Std → 220 €
        { minutes: 60, costPerHourCents: 4000n },
        { minutes: -60, costPerHourCents: 4000n }, // Gegenbuchung
        { minutes: 30, costPerHourCents: null },
      ],
      costs: [
        { kind: 'material', netCents: 15000n, source: 'incoming' },
        { kind: 'material', netCents: -1000n, source: 'incoming' },
        { kind: 'equipment', netCents: 3333n, source: 'manual' },
      ],
      plannedRevenueCents: 43400n,
      billedNetCents: 40000n,
    })
    expect(
      result.rows.map((r) => [r.kind, r.plannedCents, r.actualCents, r.differenceCents]),
    ).toEqual([
      ['labor', 20000n, 22000n, 2000n],
      ['material', 12000n, 14000n, 2000n],
      ['equipment', 0n, 3333n, 3333n],
      ['subcontract', 0n, 0n, 0n],
      ['other', 0n, 0n, 0n],
    ])
    expect(result).toMatchObject({
      uncalculatedCents: 5000n,
      uncalculatedCount: 1,
      plannedTotalCents: 37000n,
      actualTotalCents: 39333n,
      incomingCents: 14000n,
      manualCents: 3333n,
      timesCents: 22000n,
      plannedHours: '5.00',
      actualHours: '6.00',
      unratedHours: '0.50',
      plannedContributionCents: 6400n,
      actualContributionCents: 667n,
    })
  })

  it('has no planned contribution without Hauptauftrag and rounds labor once', () => {
    const result = postCalculation({
      planned: [],
      times: [
        { minutes: 1, costPerHourCents: 3333n },
        { minutes: 1, costPerHourCents: 3333n },
      ],
      costs: [],
      plannedRevenueCents: null,
      billedNetCents: 0n,
    })
    expect(result.plannedContributionCents).toBeNull()
    expect(result.timesCents).toBe(111n) // 2 × 55,55 ct, rounded once
    expect(result.actualContributionCents).toBe(-111n)
  })

  it('compares Soll and Ist per position with assigned times', () => {
    const calc = calculateItem({
      quantity: '10',
      costLines: [{ kind: 'labor', quantity: '0.5', unit: 'Std', unitCostCents: 4000 }],
    })
    const result = postCalculation({
      planned: [
        { id: 'a', byKind: calc.byKind, totalCents: calc.totalCents, laborHours: calc.laborHours },
        { id: 'b', byKind: null, totalCents: 5000n, laborHours: '0' },
        { id: 'c', byKind: calc.byKind, totalCents: calc.totalCents, laborHours: calc.laborHours },
      ],
      times: [
        { minutes: 360, costPerHourCents: 4000n, itemId: 'a' },
        { minutes: -60, costPerHourCents: 4000n, itemId: 'a' }, // Gegenbuchung
        { minutes: 30, costPerHourCents: null, itemId: 'b' },
        { minutes: 60, costPerHourCents: 3000n, itemId: 'gone' },
        { minutes: 45, costPerHourCents: 4000n },
      ],
      costs: [],
      plannedRevenueCents: null,
      billedNetCents: 0n,
    })
    expect(result.positions).toEqual([
      {
        id: 'a',
        planned: true,
        plannedHours: '5.00',
        actualHours: '5.00',
        plannedLaborCents: 20000n,
        actualLaborCents: 20000n,
        plannedOtherCents: 0n,
        actualOtherCents: 0n,
      },
      {
        id: 'b',
        planned: true,
        plannedHours: '0.00',
        actualHours: '0.50',
        plannedLaborCents: 0n,
        actualLaborCents: 0n,
        plannedOtherCents: 0n,
        actualOtherCents: 0n,
      },
      {
        id: 'gone',
        planned: false,
        plannedHours: '0.00',
        actualHours: '1.00',
        plannedLaborCents: 0n,
        actualLaborCents: 3000n,
        plannedOtherCents: 0n,
        actualOtherCents: 0n,
      },
    ])
    expect(result.unassignedHours).toBe('0.75')
  })

  it('adds assigned costs to their position', () => {
    const calc = calculateItem({
      quantity: '10',
      costLines: [
        { kind: 'labor', quantity: '0.5', unit: 'Std', unitCostCents: 4000 },
        { kind: 'material', quantity: '2', unit: 'kg', unitCostCents: 150 },
      ],
    })
    const result = postCalculation({
      planned: [
        { id: 'a', byKind: calc.byKind, totalCents: calc.totalCents, laborHours: calc.laborHours },
      ],
      times: [],
      costs: [
        { kind: 'material', netCents: 2500n, source: 'incoming', itemId: 'a' },
        { kind: 'material', netCents: -500n, source: 'manual', itemId: 'a' },
        { kind: 'labor', netCents: 1000n, source: 'incoming', itemId: 'a' },
        { kind: 'equipment', netCents: 700n, source: 'manual' },
      ],
      plannedRevenueCents: null,
      billedNetCents: 0n,
    })
    expect(result.positions).toEqual([
      {
        id: 'a',
        planned: true,
        plannedHours: '5.00',
        actualHours: '0.00',
        plannedLaborCents: 20000n,
        actualLaborCents: 1000n,
        plannedOtherCents: 3000n,
        actualOtherCents: 2000n,
      },
    ])
    expect(result.unassignedHours).toBe('0.00')
  })
})

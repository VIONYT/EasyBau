import { COST_KINDS, type CostKind } from './calculation/item.js'
import { Decimal, toCents } from './decimal.js'

/**
 * Nachkalkulation (DESIGN.md §2, Entscheidung Nutzer): Soll from the Kalkulation of the contract
 * documents vs Ist from approved working times, confirmed incoming invoices and costs recorded by
 * hand – per project and cost kind. A position without Kalkulation counts with its VK (Soll) and is
 * shown separately.
 */

export interface PlannedPosition {
  /** Position id: times can be assigned to it (Ist per position). */
  id?: string
  /** Cost of the whole position per kind (calculateItem().byKind); null without Kalkulation. */
  byKind: Record<CostKind, { costCents: string }> | null
  /** VK of the position: the Soll of a position without Kalkulation. */
  totalCents: bigint
  /** Soll-Stunden of the position. */
  laborHours: string
}

export interface ApprovedTime {
  /** Negative for a reversal (Gegenbuchung). */
  minutes: number
  /** Kostensatz of the person's Lohngruppe; null = no Lohngruppe (hours unrated). */
  costPerHourCents: bigint | null
  /** Contract position the time was worked on, if assigned. */
  itemId?: string | null
}

/** Soll vs Ist of a position that has times assigned. */
export interface PositionCalculation {
  id: string
  /** False: the position is not among the Soll positions (e.g. a change order no longer counted). */
  planned: boolean
  plannedHours: string
  actualHours: string
  plannedLaborCents: bigint
  actualLaborCents: bigint
}

export interface RecordedCost {
  kind: CostKind
  /** Net; a supplier's credit note is negative. */
  netCents: bigint
  source: 'incoming' | 'manual'
}

export interface PostCalculationInput {
  planned: readonly PlannedPosition[]
  times: readonly ApprovedTime[]
  costs: readonly RecordedCost[]
  /** Auftragssumme netto; null without Hauptauftrag. */
  plannedRevenueCents: bigint | null
  billedNetCents: bigint
}

export interface PostCalculationRow {
  kind: CostKind
  plannedCents: bigint
  actualCents: bigint
  /** Ist − Soll: positive = more expensive than planned. */
  differenceCents: bigint
}

export interface PostCalculation {
  rows: PostCalculationRow[]
  /** Soll of the positions without Kalkulation (at VK). */
  uncalculatedCents: bigint
  uncalculatedCount: number
  plannedTotalCents: bigint
  actualTotalCents: bigint
  /** Ist by source. */
  incomingCents: bigint
  manualCents: bigint
  timesCents: bigint
  plannedHours: string
  /** Approved hours (Gegenbuchungen subtracted). */
  actualHours: string
  /** Approved hours of people without Lohngruppe: not in the labor costs. */
  unratedHours: string
  /** Auftragssumme − Soll-Kosten; null without Hauptauftrag. */
  plannedContributionCents: bigint | null
  /** Abgerechnet netto − Ist-Kosten. */
  actualContributionCents: bigint
  /** Positions with assigned times, in the order of the Soll positions. */
  positions: PositionCalculation[]
  /** Approved hours without a position. */
  unassignedHours: string
}

const hours = (minutes: number) => new Decimal(minutes).div(60).toFixed(2)

export function postCalculation(input: PostCalculationInput): PostCalculation {
  const planned = Object.fromEntries(COST_KINDS.map((k) => [k, new Decimal(0)])) as Record<
    CostKind,
    Decimal
  >
  let uncalculatedCents = 0n
  let uncalculatedCount = 0
  let plannedHours = new Decimal(0)
  for (const position of input.planned) {
    plannedHours = plannedHours.plus(position.laborHours)
    if (!position.byKind) {
      uncalculatedCents += position.totalCents
      uncalculatedCount += 1
      continue
    }
    for (const k of COST_KINDS) planned[k] = planned[k].plus(position.byKind[k].costCents)
  }

  const actual = Object.fromEntries(COST_KINDS.map((k) => [k, 0n])) as Record<CostKind, bigint>
  let incomingCents = 0n
  let manualCents = 0n
  for (const cost of input.costs) {
    actual[cost.kind] += cost.netCents
    if (cost.source === 'incoming') incomingCents += cost.netCents
    else manualCents += cost.netCents
  }
  let labor = new Decimal(0)
  let minutes = 0
  let unrated = 0
  for (const time of input.times) {
    minutes += time.minutes
    if (time.costPerHourCents === null) unrated += time.minutes
    else labor = labor.plus(new Decimal(time.minutes).mul(time.costPerHourCents.toString()).div(60))
  }
  const timesCents = toCents(labor)

  const byItem = new Map<string, { minutes: number; labor: Decimal }>()
  for (const time of input.times) {
    if (!time.itemId) continue
    const item = byItem.get(time.itemId) ?? { minutes: 0, labor: new Decimal(0) }
    item.minutes += time.minutes
    if (time.costPerHourCents !== null)
      item.labor = item.labor.plus(
        new Decimal(time.minutes).mul(time.costPerHourCents.toString()).div(60),
      )
    byItem.set(time.itemId, item)
  }
  const plannedById = new Map(input.planned.filter((p) => p.id).map((p) => [p.id as string, p]))
  const order = [...plannedById.keys(), ...byItem.keys()]
  const positions = [...new Set(order)]
    .filter((id) => byItem.has(id))
    .map((id) => {
      const position = plannedById.get(id)
      const item = byItem.get(id) as { minutes: number; labor: Decimal }
      return {
        id,
        planned: position !== undefined,
        plannedHours: new Decimal(position?.laborHours ?? 0).toFixed(2),
        actualHours: hours(item.minutes),
        plannedLaborCents: toCents(new Decimal(position?.byKind?.labor.costCents ?? 0)),
        actualLaborCents: toCents(item.labor),
      }
    })
  const assigned = [...byItem.values()].reduce((sum, i) => sum + i.minutes, 0)
  actual.labor += timesCents

  const rows = COST_KINDS.map((kind) => {
    const plannedCents = toCents(planned[kind])
    return {
      kind,
      plannedCents,
      actualCents: actual[kind],
      differenceCents: actual[kind] - plannedCents,
    }
  })
  const plannedTotalCents = rows.reduce((s, r) => s + r.plannedCents, uncalculatedCents)
  const actualTotalCents = rows.reduce((s, r) => s + r.actualCents, 0n)
  return {
    rows,
    uncalculatedCents,
    uncalculatedCount,
    plannedTotalCents,
    actualTotalCents,
    incomingCents,
    manualCents,
    timesCents,
    plannedHours: plannedHours.toFixed(2),
    actualHours: hours(minutes),
    unratedHours: hours(unrated),
    plannedContributionCents:
      input.plannedRevenueCents === null ? null : input.plannedRevenueCents - plannedTotalCents,
    actualContributionCents: input.billedNetCents - actualTotalCents,
    positions,
    unassignedHours: hours(minutes - assigned),
  }
}

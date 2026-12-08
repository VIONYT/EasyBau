import { percentToFactor, toCents, toDecimal } from './decimal.js'

/**
 * Zahlungsplan im Auftrag: a rate is a percentage of the order's net sum or a fixed net amount.
 * Percentages are rounded per rate (kaufmännisch), so the rates may differ from the sum by a cent.
 */
export interface PlanRateInput {
  percent: string | null
  amountCents: bigint | null
}

export function rateCents(contractNetCents: bigint, rate: PlanRateInput): bigint {
  if (rate.amountCents !== null) return rate.amountCents
  return toCents(toDecimal(contractNetCents).mul(percentToFactor(rate.percent ?? 0)))
}

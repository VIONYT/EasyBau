import { addDays } from './calculation/billing.js'
import { deadlineEnd } from './daywork-deadlines.js'

/**
 * Fristenwächter: Gewährleistung, Sicherheitseinbehalt, Freistellungsbescheinigung, offene Angebote
 * and the Widerrufsfrist of an offer accepted online. Hints, no legal advice: what the contract says
 * comes first, so the dates can always be changed by hand.
 */

/** Days without an answer after which an offer is followed up. */
const FOLLOW_UP_DAYS = 14
/** … or this many days before its Bindefrist ends, whichever comes first. */
const FOLLOW_UP_BEFORE_EXPIRY_DAYS = 3
/** Reminders stop this many days after the deadline (the list keeps showing it). */
const REMIND_AFTER_DAYS = 7
/** Widerrufsfrist for consumers (§ 355 Abs. 2 BGB). */
const WITHDRAWAL_DAYS = 14

/** The same day `years` later; 29 February becomes 28 February (§ 188 Abs. 3 BGB). */
export function addYears(iso: string, years: number): string {
  const date = new Date(`${iso}T00:00:00Z`)
  const month = date.getUTCMonth()
  date.setUTCFullYear(date.getUTCFullYear() + years)
  if (date.getUTCMonth() !== month) date.setUTCDate(0)
  return date.toISOString().slice(0, 10)
}

/** When to ask the customer about an unanswered offer; never on the day it was sent. */
export function offerFollowUp(input: { sentOn: string; validUntil: string | null }): string {
  // ISO dates sort like text: the earlier of the two, but not before the day after sending.
  const after = addDays(input.sentOn, FOLLOW_UP_DAYS)
  const beforeExpiry = input.validUntil
    ? addDays(input.validUntil, -FOLLOW_UP_BEFORE_EXPIRY_DAYS)
    : after
  const [first] = [after, beforeExpiry].sort() as [string, string]
  const [, date] = [first, addDays(input.sentOn, 1)].sort() as [string, string]
  return date
}

/** Time to remind: from `leadDays` before the deadline until a week after it. */
export function remindOfDeadline(date: string, today: string, leadDays: number): boolean {
  return date <= addDays(today, leadDays) && date >= addDays(today, -REMIND_AFTER_DAYS)
}

/**
 * Last day of the Widerrufsfrist: 14 days, the day of the contract not counted (§ 187 BGB); an end
 * on a Saturday, Sunday or holiday moves to the next working day (§ 193 BGB).
 */
export function withdrawalEnd(concludedOn: string, holidays: ReadonlySet<string>): string {
  return deadlineEnd(addDays(concludedOn, WITHDRAWAL_DAYS), holidays)
}

/** Fristenwächter (GET /deadlines): dates nobody may forget, only what the person may see. */

export type DeadlineKind =
  | 'warranty_end'
  | 'retention_due'
  | 'exemption_expiring'
  | 'offer_followup'
  | 'defect_due'

export interface DeadlineItem {
  kind: DeadlineKind
  /** Project, contact, company, document or defect the date belongs to. */
  id: string
  /** Null: a date is missing and should be entered. */
  date: string | null
  title: string
  detail: string | null
  /** Sicherheitseinbehalt still held by the customer. */
  amountCents: number | null
  /** Path in the app where it can be settled. */
  route: string
}

export interface DeadlineList {
  today: string
  items: DeadlineItem[]
}

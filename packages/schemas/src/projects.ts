import { z } from 'zod'
import { countryCode, id, isoDate, listQuery, optionalText, text } from './common.js'

export const projectSite = z.object({
  street: optionalText(200),
  streetExtra: optionalText(200),
  postalCode: optionalText(20),
  city: optionalText(100),
  countryCode: countryCode.default('DE'),
  /** Koordinaten der Baustelle (WGS 84), von Hand oder vom Handy; für das Wetter. */
  lat: z.number('Breitengrad als Zahl.').min(-90).max(90).nullable().optional(),
  lon: z.number('Längengrad als Zahl.').min(-180).max(180).nullable().optional(),
})

const projectFields = {
  name: text(300),
  description: optionalText(5000),
  statusId: id.nullish(),
  customerId: id.nullish(),
  site: projectSite.optional(),
  startDate: isoDate.nullish(),
  endDate: isoDate.nullish(),
  memberIds: z.array(id).max(200).optional(),
  /** Abnahme, end of the Gewährleistung and due date of the Sicherheitseinbehalt (Fristenwächter). */
  acceptedOn: isoDate.nullish(),
  warrantyUntil: isoDate.nullish(),
  retentionDueOn: isoDate.nullish(),
}

function checkDates(
  value: {
    startDate?: string | null | undefined
    endDate?: string | null | undefined
    acceptedOn?: string | null | undefined
    warrantyUntil?: string | null | undefined
    retentionDueOn?: string | null | undefined
  },
  ctx: z.RefinementCtx,
) {
  for (const field of ['warrantyUntil', 'retentionDueOn'] as const) {
    const date = value[field]
    if (value.acceptedOn && date && date < value.acceptedOn) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: 'Das Datum darf nicht vor der Abnahme liegen.',
      })
    }
  }
  if (value.startDate && value.endDate && value.endDate < value.startDate) {
    ctx.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'Das Ende darf nicht vor dem Beginn liegen.',
    })
  }
}

export const createProjectRequest = z
  .object({
    ...projectFields,
    /** Manual project number; if omitted, P-… is drawn from the number sequence. */
    number: optionalText(50),
  })
  .superRefine(checkDates)
export type CreateProjectRequest = z.infer<typeof createProjectRequest>

export const updateProjectRequest = z
  .object({ ...projectFields, number: optionalText(50) })
  .partial()
  .superRefine(checkDates)
export type UpdateProjectRequest = z.infer<typeof updateProjectRequest>

export const projectListQuery = listQuery.extend({
  statusId: id.optional(),
  memberId: id.optional(),
  customerId: id.optional(),
  archived: z.enum(['true', 'false']).default('false'),
  /** Zeitraum: projects whose period (start–end) overlaps from–to; projects without dates are left out. */
  from: isoDate.optional(),
  to: isoDate.optional(),
})

export interface ProjectStatus {
  id: string
  key: string
  label: string
  color: string | null
  sort: number
  isClosed: boolean
}

export interface ProjectSummary {
  id: string
  number: string | null
  name: string
  status: Pick<ProjectStatus, 'id' | 'label' | 'color'> | null
  customer: { id: string; displayName: string } | null
  siteCity: string | null
  startDate: string | null
  endDate: string | null
  members: { id: string; displayName: string }[]
  archived: boolean
  updatedAt: string
}

export interface ProjectDetail extends ProjectSummary {
  description: string | null
  site: z.infer<typeof projectSite>
  acceptedOn: string | null
  warrantyUntil: string | null
  retentionDueOn: string | null
  createdAt: string
}

/** Projektkennzahlen (GET /projects/:id/figures, P2.7); amounts in cents. */
export interface ProjectFiguresDto {
  /** Soll-Stunden from the Kalkulation of the contract (or, without contract, of the latest quote). */
  plannedHours: string
  /** Where the Soll-Stunden come from; null when there is no document to compute them from. */
  hoursBasis: { kind: 'contract' | 'quote'; label: string } | null
  /** Counted positions without Kalkulation (their hours are unknown). */
  uncalculatedCount: number
  /** Ist-Stunden from the Zeiterfassung (all recorded times, reversals deducted). */
  actualHours: string
  /** Auftragssumme = Vertragssumme netto (Hauptauftrag + beauftragte Nachträge). */
  contractNetCents: number | null
  billedNetCents: number
  billedGrossCents: number
  paidCents: number
  openReceivableCents: number
  unbilledNetCents: number | null
  overbilledNetCents: number
  billedPercent: string | null
  invoiceCount: number
  /**
   * Projektkosten aus bestätigten Eingangsrechnungen (net, by cost type) and the preliminary
   * Deckungsbeitrag; null without the right to read incoming invoices.
   */
  costs: {
    totalCents: number
    byType: Record<'material' | 'labor' | 'equipment' | 'subcontract' | 'other', number>
    contributionCents: number
    invoiceCount: number
  } | null
}

/** Kennzahlen as columns of the project list (GET /projects/figures?ids=…), up to 30 projects. */
export const projectFiguresListQuery = z.object({
  ids: z
    .string()
    .transform((v) => [...new Set(v.split(',').filter(Boolean))])
    .pipe(z.array(z.uuid('Ungültige ID.')).min(1).max(30, 'Höchstens 30 Projekte.')),
})

export type ProjectFigureColumns = Pick<
  ProjectFiguresDto,
  | 'contractNetCents'
  | 'billedNetCents'
  | 'billedPercent'
  | 'openReceivableCents'
  | 'unbilledNetCents'
>

/** Person of the company for project teams and filters (GET /team: names only). */
export interface TeamMember {
  id: string
  displayName: string
}

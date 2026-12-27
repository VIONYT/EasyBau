import { z } from 'zod'
import { id, isoDate, optionalText, text } from './common.js'
import { DEFECT_STATUSES } from './constants.js'

/** Mängelliste: defects of a project (GET /projects/:id/defects, /defects/:id). */

export type DefectStatus = (typeof DEFECT_STATUSES)[number]

const defectFields = {
  title: text(200),
  description: optionalText(5000),
  /** Ort, e.g. „EG Bad, Fenster links“. */
  location: optionalText(200),
  dueOn: isoDate.nullish(),
  /** Zuständig: a person of the project team or a Nachunternehmer (contact), not both. */
  assigneeUserId: id.nullish(),
  assigneeContactId: id.nullish(),
}

function oneAssignee(
  value: {
    assigneeUserId?: string | null | undefined
    assigneeContactId?: string | null | undefined
  },
  ctx: z.RefinementCtx,
) {
  if (value.assigneeUserId && value.assigneeContactId) {
    ctx.addIssue({
      code: 'custom',
      path: ['assigneeContactId'],
      message: 'Zuständig ist entweder eine Person oder ein Nachunternehmer.',
    })
  }
}

export const createDefectRequest = z
  .object({
    /** Made on the device (offline); the same id again changes nothing. */
    id: id.optional(),
    ...defectFields,
  })
  .superRefine(oneAssignee)
export type CreateDefectRequest = z.infer<typeof createDefectRequest>

export const updateDefectRequest = z.object(defectFields).partial().superRefine(oneAssignee)
export type UpdateDefectRequest = z.infer<typeof updateDefectRequest>

export const defectStatusRequest = z.object({
  status: z.enum(DEFECT_STATUSES),
  /** Rückmeldung: what was done, or why it is open again. */
  note: optionalText(1000),
})

export const uploadDefectPhotoQuery = z.object({
  filename: z.string().trim().min(1, 'Dateiname fehlt.').max(500),
})

/** Mängelliste as PDF: everything, or what one person or Nachunternehmer has to fix. */
export const defectPdfQuery = z.object({
  userId: id.optional(),
  contactId: id.optional(),
  /** Leave out what is done. */
  open: z.enum(['true', 'false']).default('true'),
})

export interface DefectSummary {
  id: string
  projectId: string
  /** Fortlaufend je Projekt (M-001); null while it waits on the device. */
  number: number | null
  title: string
  location: string | null
  status: DefectStatus
  dueOn: string | null
  assignee: { kind: 'user' | 'contact'; id: string; name: string } | null
  photoCount: number
  createdBy: { id: string; displayName: string } | null
  createdAt: string
  updatedAt: string
}

export interface DefectList {
  /** Zweistufig: „behoben“ is checked before it is „erledigt“ (Einstellungen › Dokumente). */
  twoStep: boolean
  items: DefectSummary[]
}

export interface DefectDetail extends DefectSummary {
  twoStep: boolean
  project: { id: string; number: string | null; name: string }
  description: string | null
  note: string | null
  photos: { fileId: string; filename: string }[]
  fixed: { at: string; by: string | null } | null
  done: { at: string; by: string | null } | null
  /** Abnahmeprotokoll the defect was taken from. */
  sourceReport: { id: string; label: string } | null
}

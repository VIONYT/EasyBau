export type DefectStep = 'open' | 'fixed' | 'done'

/**
 * Next status of a Mangel, or null when the person may not do that. Two steps (company setting):
 * anyone on site reports „behoben“; „erledigt“ and opening a closed one again need the check
 * (`canReview`). One step: whoever fixes it closes it.
 *
 * A „behoben“ from the offline outbox may arrive late: a defect that is done by then stays done, and
 * after the company switched to one step it closes the defect.
 */
export function defectStep(input: {
  from: DefectStep
  to: DefectStep
  twoStep: boolean
  canReview: boolean
}): DefectStep | null {
  const { from, to, twoStep, canReview } = input
  if (from === to) return from
  if (to === 'fixed') return from === 'done' || !twoStep ? 'done' : 'fixed'
  // Taking back „behoben“ (reported by mistake) needs no check.
  if (!twoStep || canReview || (to === 'open' && from === 'fixed')) return to
  return null
}

/** M-007: number of a Mangel within its project. */
export const defectNumber = (n: number) => `M-${String(n).padStart(3, '0')}`

/**
 * Mängel written as text in an Abnahmeprotokoll: one per line, without bullets. Numbers stay: „2. OG
 * Bad“ is a floor, not the second entry of a list.
 */
export function defectsFromText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-–•*]\s+/, '').trim())
    .filter((line) => line.length > 0)
}

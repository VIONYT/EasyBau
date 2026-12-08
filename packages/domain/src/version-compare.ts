/**
 * Versionsvergleich (Angebot, Kostenvoranschlag, Nachtrag): positions of two versions are matched by
 * their origin (`key`, the first position of the copy chain), so a renumbered position is still the
 * same one. Pure, no I/O.
 */

export interface VersionItem {
  /** Origin of the position (document_item_root); equal in both versions = same position. */
  key: string
  oz: string | null
  positionType: string
  shortText: string
  quantity: string | null
  unitPriceCents: bigint | null
  totalCents: bigint | null
}

export type VersionField = 'type' | 'text' | 'quantity' | 'unitPrice' | 'total'

export interface VersionChange {
  key: string
  change: 'added' | 'removed' | 'changed'
  /** Only for `changed`. */
  fields: VersionField[]
  before: VersionItem | null
  after: VersionItem | null
}

const numeric = (value: string | null) => (value === null ? null : Number(value))

/** Changes from `before` to `after`, in the order of `after`; removed positions last. */
export function compareVersions(
  before: readonly VersionItem[],
  after: readonly VersionItem[],
): VersionChange[] {
  const old = new Map(before.map((i) => [i.key, i]))
  const kept = new Set<string>()
  const changes: VersionChange[] = []
  for (const item of after) {
    const previous = old.get(item.key)
    if (!previous) {
      changes.push({ key: item.key, change: 'added', fields: [], before: null, after: item })
      continue
    }
    kept.add(item.key)
    const fields: VersionField[] = []
    if (previous.positionType !== item.positionType) fields.push('type')
    if (previous.shortText !== item.shortText) fields.push('text')
    if (numeric(previous.quantity) !== numeric(item.quantity)) fields.push('quantity')
    if (previous.unitPriceCents !== item.unitPriceCents) fields.push('unitPrice')
    if (previous.totalCents !== item.totalCents) fields.push('total')
    if (fields.length)
      changes.push({ key: item.key, change: 'changed', fields, before: previous, after: item })
  }
  for (const item of before) {
    if (!kept.has(item.key))
      changes.push({ key: item.key, change: 'removed', fields: [], before: item, after: null })
  }
  return changes
}

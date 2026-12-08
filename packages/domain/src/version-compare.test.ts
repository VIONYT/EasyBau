import { describe, expect, it } from 'vitest'
import { compareVersions, type VersionItem } from './version-compare.js'

const item = (key: string, extra: Partial<VersionItem> = {}): VersionItem => ({
  key,
  oz: '1',
  positionType: 'item',
  shortText: `Position ${key}`,
  quantity: '10',
  unitPriceCents: 1000n,
  totalCents: 10000n,
  ...extra,
})

describe('compareVersions', () => {
  it('finds added, removed and changed positions by origin', () => {
    const before = [
      item('a'),
      item('b'),
      item('c'),
      item('t', { positionType: 'title', quantity: null }),
    ]
    const after = [
      item('t', { positionType: 'title', quantity: null }),
      item('a', { oz: '2', quantity: '10.000' }), // renumbered only: no change
      item('b', { quantity: '12', totalCents: 12000n }),
      item('c', { positionType: 'optional', shortText: 'Neu', unitPriceCents: 900n }),
      item('d'),
    ]
    expect(compareVersions(before, after).map((c) => [c.key, c.change, c.fields])).toEqual([
      ['b', 'changed', ['quantity', 'total']],
      ['c', 'changed', ['type', 'text', 'unitPrice']],
      ['d', 'added', []],
    ])
    const removed = compareVersions(after, before.slice(0, 2))
    expect(removed.map((c) => [c.key, c.change])).toEqual([
      ['b', 'changed'],
      ['t', 'removed'],
      ['c', 'removed'],
      ['d', 'removed'],
    ])
    expect(removed[1]).toMatchObject({ before: { key: 't' }, after: null })
  })
})

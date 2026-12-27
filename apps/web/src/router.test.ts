import { describe, expect, it } from 'vitest'
import { parseRoute, pathOf } from './router'

const ID = '0195f3c4-0000-7000-8000-000000000003'

describe('router', () => {
  it('gives a contact its own URL and keeps the list URL', () => {
    expect(parseRoute(`/kontakte/${ID}`)).toEqual({ view: 'contacts', id: ID })
    expect(parseRoute('/kontakte')).toEqual({ view: 'contacts' })
    expect(parseRoute('/kontakte/kein-uuid')).toEqual({ view: 'contacts' })
    expect(pathOf({ view: 'contacts', id: ID })).toBe(`/kontakte/${ID}`)
    expect(pathOf({ view: 'contacts' })).toBe('/kontakte')
  })

  it('has a URL for the Plantafel', () => {
    expect(parseRoute('/plantafel')).toEqual({ view: 'schedule' })
    expect(pathOf({ view: 'schedule' })).toBe('/plantafel')
    expect(parseRoute('/zeiten')).toEqual({ view: 'time' })
    expect(pathOf({ view: 'time' })).toBe('/zeiten')
  })

  it('opens Mängel and Fristen, also from a notification', () => {
    const list = { view: 'project', id: ID, section: 'defects' } as const
    expect(parseRoute(`/projekte/${ID}/maengel`)).toEqual(list)
    expect(pathOf(list)).toBe(`/projekte/${ID}/maengel`)
    expect(parseRoute(`/maengel/${ID}`)).toEqual({ view: 'defect', id: ID })
    expect(pathOf({ view: 'defect', id: ID })).toBe(`/maengel/${ID}`)
    expect(parseRoute('/fristen')).toEqual({ view: 'deadlines' })
    expect(pathOf({ view: 'deadlines' })).toBe('/fristen')
  })
})

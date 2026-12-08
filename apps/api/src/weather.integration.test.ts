import type { DashboardWeatherDto } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/** Wetter auf der Übersicht (opt-in): today's sites with coordinates, rounded, cached, fail-soft. */
describe.skipIf(!process.env.DATABASE_URL)('Wetter (integration)', () => {
  let h: Harness
  let office: Client
  const requests: string[] = []
  let fail = false
  const fakeFetch = (async (input: string | URL | Request) => {
    requests.push(String(input))
    if (fail) return new Response('down', { status: 503 })
    return Response.json({
      weather: [
        {
          timestamp: '2026-12-08T09:00:00+01:00',
          temperature: 3.2,
          precipitation: 0.4,
          wind_speed: 18,
          condition: 'rain',
        },
      ],
    })
  }) as typeof fetch

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false, weather: fakeFetch })
    h.clock.now = Date.parse('2026-12-08T08:00:00Z')
    office = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Wetter Bau GmbH' },
      admin: {
        email: 'chef@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Chef',
      },
    })
    const me = (await office.get('/api/v1/auth/me')).json()
    const project = async (name: string, site: object) =>
      office.post('/api/v1/projects', {
        name,
        startDate: '2026-12-01',
        memberIds: [me.user.id],
        site,
      })
    const withCoords = await project('Lindenweg', {
      city: 'Hannover',
      lat: 52.374478,
      lon: 9.738553,
    })
    expect(withCoords.statusCode, withCoords.body).toBe(201)
    await project('Ohne Koordinaten', { city: 'Hannover' })
    expect((await project('Falsch', { lat: 95, lon: 9 })).statusCode).toBe(400)
  })
  afterAll(async () => {
    await h?.close()
  })

  it('stores the coordinates at the project', async () => {
    const list = (await office.get('/api/v1/projects?q=Lindenweg')).json()
    const detail = (await office.get(`/api/v1/projects/${list.items[0].id}`)).json()
    expect(detail.site).toMatchObject({ lat: 52.374478, lon: 9.738553 })
  })

  it('reports the weather of today’s sites with coordinates, rounded and cached', async () => {
    const first = (await office.get('/api/v1/dashboard/weather')).json() as DashboardWeatherDto
    expect(first.enabled).toBe(true)
    expect(first.sites).toHaveLength(1)
    expect(first.sites[0]?.weather).toEqual({
      minTemperature: 3.2,
      maxTemperature: 3.2,
      precipitationMm: 0.4,
      maxWindKmh: 18,
      condition: 'rain',
    })
    expect(requests).toEqual([
      'https://weather.test/weather?lat=52.37&lon=9.74&date=2026-12-08&last_date=2026-12-08&tz=Europe%2FBerlin',
    ])
    await office.get('/api/v1/dashboard/weather')
    expect(requests).toHaveLength(1)
  })

  it('hides the weather when the service fails', async () => {
    h.clock.now = Date.parse('2026-12-08T10:00:00Z')
    fail = true
    const body = (await office.get('/api/v1/dashboard/weather')).json() as DashboardWeatherDto
    expect(body.sites[0]?.weather).toBeNull()
  })
})

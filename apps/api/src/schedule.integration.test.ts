import { withTenant } from '@easybau/db'
import type { AssignmentDto } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Plantafel Stufe 2: Einsätze planen (project.write), verschieben, löschen; geplante Person wird
 * Projektmitglied; „Heute auf der Baustelle“ folgt den Einsätzen; RLS.
 */
describe.skipIf(!process.env.DATABASE_URL)('Plantafel-Einsätze (integration)', () => {
  let h: Harness
  let office: Client
  let worker: Client
  let workerId: string
  let siteA: string
  let siteB: string

  const plan = (body: Record<string, unknown>) =>
    office.post('/api/v1/assignments', { userId: workerId, projectId: siteA, ...body })

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    h.clock.now = Date.parse('2026-12-08T10:00:00Z')
    office = new Client(h.app)
    await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Plan Bau GmbH' },
      admin: {
        email: 'buero@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Büro',
      },
    })
    const invite = await office.post('/api/v1/invitations', {
      email: 'monteur@example.test',
      roleKey: 'team_member',
    })
    worker = new Client(h.app)
    const accepted = await worker.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName: 'Monteur',
      password: 'monteur-passwort-1',
    })
    workerId = accepted.json().me.user.id
    const project = async (name: string) =>
      (
        await office.post('/api/v1/projects', {
          name,
          startDate: '2026-12-01',
          endDate: '2026-12-31',
        })
      ).json().id as string
    siteA = await project('Sanierung Lindenweg')
    siteB = await project('Schulhof Nord')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('plans a person, makes them a member and shows the site today', async () => {
    // Not planned and not a member yet: nothing today.
    expect((await worker.get('/api/v1/dashboard/site')).json().todaysSites).toEqual([])

    const res = await plan({ startDate: '2026-12-07', endDate: '2026-12-09', note: 'Estrich' })
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json()).toMatchObject({
      user: { id: workerId },
      project: { id: siteA },
      startDate: '2026-12-07',
      endDate: '2026-12-09',
    })
    // Second site the same day is allowed (only marked in the UI).
    expect(
      (await plan({ projectId: siteB, startDate: '2026-12-09', endDate: '2026-12-09' })).statusCode,
    ).toBe(201)

    // Member of A now; today (08.12.) only the planned site A shows, not B (member, running, unplanned).
    const site = (await worker.get('/api/v1/dashboard/site')).json()
    expect(site.todaysSites.map((s: { id: string }) => s.id)).toEqual([siteA])
    const seen = (
      await worker.get('/api/v1/assignments?from=2026-12-07&to=2026-12-13')
    ).json() as AssignmentDto[]
    expect(seen).toHaveLength(2)
  })

  it('moves and deletes an assignment, only with project.write', async () => {
    const [first] = (
      await office.get('/api/v1/assignments?from=2026-12-07&to=2026-12-07')
    ).json() as AssignmentDto[]
    const id = first?.id as string
    const body = { startDate: '2026-12-14', endDate: '2026-12-16' }
    expect((await worker.patch(`/api/v1/assignments/${id}`, body)).statusCode).toBe(403)
    expect(
      (await worker.post('/api/v1/assignments', { userId: workerId, projectId: siteA, ...body }))
        .statusCode,
    ).toBe(403)
    const moved = await office.patch(`/api/v1/assignments/${id}`, body)
    expect(moved.statusCode, moved.body).toBe(200)
    expect(moved.json()).toMatchObject(body)
    expect(
      (
        await office.patch(`/api/v1/assignments/${id}`, {
          startDate: '2026-12-16',
          endDate: '2026-12-14',
        })
      ).statusCode,
    ).toBe(400)

    expect((await worker.delete(`/api/v1/assignments/${id}`)).statusCode).toBe(403)
    expect((await office.delete(`/api/v1/assignments/${id}`)).statusCode).toBe(204)
    expect((await office.delete(`/api/v1/assignments/${id}`)).statusCode).toBe(404)
  })

  it('answers a repeated request with the same id and rejects strangers', async () => {
    const id = '0195f3c4-0000-7000-8000-00000000cccc'
    const body = { id, startDate: '2026-12-21', endDate: '2026-12-22' }
    expect((await plan(body)).statusCode).toBe(201)
    const again = await plan(body)
    expect(again.statusCode).toBe(200)
    expect(again.json().id).toBe(id)
    expect(
      (
        await plan({
          userId: '0195f3c4-0000-7000-8000-00000000dddd',
          startDate: '2026-12-21',
          endDate: '2026-12-21',
        })
      ).statusCode,
    ).toBe(400)
  })

  it('tells the planned person about a new or moved assignment', async () => {
    const created = (await plan({ startDate: '2026-12-14', endDate: '2026-12-15' })).json()
    const mine = async () =>
      (
        (await worker.get('/api/v1/notifications')).json() as {
          items: { kind: string; title: string; body: string; readAt: string | null }[]
        }
      ).items.filter((n) => n.kind === 'assignment_planned')
    expect((await mine()).find((n) => n.body === '14.12.2026–15.12.2026')?.title).toMatch(
      /^Eingeplant: /,
    )
    await office.patch(`/api/v1/assignments/${created.id}`, {
      startDate: '2026-12-16',
      endDate: '2026-12-16',
    })
    expect((await mine()).map((n) => n.body)).toContain('16.12.2026')
    expect((await mine()).map((n) => n.body)).not.toContain('14.12.2026–15.12.2026')
    await office.delete(`/api/v1/assignments/${created.id}`)
    expect((await mine()).map((n) => n.body)).not.toContain('16.12.2026')
  })

  it('records absences; only the office and the person see the reason', async () => {
    const absence = await office.post('/api/v1/absences', {
      userId: workerId,
      kind: 'sick',
      startDate: '2026-12-21',
      endDate: '2026-12-22',
    })
    expect(absence.statusCode, absence.body).toBe(201)
    expect(
      (
        await worker.post('/api/v1/absences', {
          userId: workerId,
          kind: 'vacation',
          startDate: '2026-12-23',
          endDate: '2026-12-23',
        })
      ).statusCode,
    ).toBe(403)
    const range = '?from=2026-12-21&to=2026-12-27'
    expect((await office.get(`/api/v1/absences${range}`)).json()[0]).toMatchObject({ kind: 'sick' })
    expect((await worker.get(`/api/v1/absences${range}`)).json()[0]).toMatchObject({ kind: 'sick' })
    const third = new Client(h.app)
    const invite = await office.post('/api/v1/invitations', {
      email: 'drei@example.test',
      roleKey: 'team_member',
    })
    await third.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName: 'Dritte',
      password: 'dritte-passwort-1',
    })
    expect((await third.get(`/api/v1/absences${range}`)).json()[0]).toMatchObject({
      kind: null,
      user: { id: workerId },
    })
    const report = JSON.parse((await worker.get('/api/v1/auth/privacy-report')).body)
    expect(report.Abwesenheiten).toEqual([
      { Art: 'Krank', Von: '2026-12-21', Bis: '2026-12-22', Notiz: null },
    ])
    expect((await office.delete(`/api/v1/absences/${absence.json().id}`)).statusCode).toBe(204)
  })

  it('keeps other companies out (RLS)', async () => {
    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`
        select (select count(*) from schedule_assignment) + (select count(*) from absence) as n`,
    )
    expect(Number(seen[0]?.n)).toBe(0)
  })

  it('lists the own assignments in the privacy report', async () => {
    const report = JSON.parse((await worker.get('/api/v1/auth/privacy-report')).body)
    expect(report['Einsätze (Plantafel)'].length).toBeGreaterThan(0)
  })
})

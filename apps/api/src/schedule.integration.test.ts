import { withTenant } from '@easybau/db'
import type { AssignmentDto, TimeEntryList, VacationAccountDto } from '@easybau/schemas'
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

  it('drops the running Einsätze of a person removed from the project and hides the site', async () => {
    const ids = async () =>
      (await worker.get('/api/v1/dashboard/site'))
        .json()
        .todaysSites.map((s: { id: string }) => s.id)
    expect((await office.patch(`/api/v1/projects/${siteA}`, { memberIds: [] })).statusCode).toBe(
      200,
    )
    expect((await worker.get(`/api/v1/projects/${siteA}`)).statusCode).toBe(404)
    // The Einsatz on A (07.–09.12.) is gone; B (member, running today) shows instead.
    expect(await ids()).toEqual([siteB])
    const left = (
      await office.get('/api/v1/assignments?from=2026-12-07&to=2026-12-13')
    ).json() as AssignmentDto[]
    expect(left.map((a) => a.project.id)).toEqual([siteB])
    // Replanned on A: member again, A shows.
    const again = await plan({ startDate: '2026-12-07', endDate: '2026-12-09', note: 'Estrich' })
    expect(again.statusCode, again.body).toBe(201)
    expect(await ids()).toEqual([siteA])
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
    // The same id on another project reveals nothing: the id is taken.
    expect((await plan({ ...body, projectId: siteB })).statusCode).toBe(409)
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
    // Only working members of the company (same rule as for Einsätze).
    expect(
      (
        await office.post('/api/v1/absences', {
          userId: '0195f3c4-0000-7000-8000-00000000dddd',
          kind: 'sick',
          startDate: '2026-12-21',
          endDate: '2026-12-21',
        })
      ).statusCode,
    ).toBe(400)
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

  it('keeps a vacation account with half days and hints at times on absence days', async () => {
    const account = (body: Record<string, unknown>, client = office) =>
      client.put(`/api/v1/vacation/${workerId}/2026`, body)
    expect((await account({ entitlementDays: 30 }, worker)).statusCode).toBe(403)
    expect((await account({ entitlementDays: 30.25 })).statusCode).toBe(400)
    expect((await account({ entitlementDays: 30, carriedOverDays: 2.5 })).statusCode).toBe(204)
    const away = (startDate: string, endDate: string, halfDay = false) =>
      office.post('/api/v1/absences', {
        userId: workerId,
        kind: 'vacation',
        startDate,
        endDate,
        halfDay,
      })
    expect((await away('2026-12-23', '2026-12-24', true)).statusCode).toBe(400)
    expect((await away('2026-12-01', '2026-12-04')).statusCode).toBe(201) // Di–Fr: 4
    const half = await away('2026-12-07', '2026-12-07', true) // Mo: 0,5
    expect(half.json()).toMatchObject({ halfDay: true })
    expect((await away('2026-12-12', '2026-12-18')).statusCode).toBe(201) // Sa–Fr: 5 Arbeitstage

    const own = (await worker.get('/api/v1/vacation?year=2026')).json() as VacationAccountDto[]
    expect(own).toEqual([
      {
        user: { id: workerId, displayName: 'Monteur' },
        year: 2026,
        entitlementDays: 30,
        carriedOverDays: 2.5,
        takenDays: 4.5,
        plannedDays: 5,
        remainingDays: 23,
      },
    ])
    const all = (await office.get('/api/v1/vacation?year=2026')).json() as VacationAccountDto[]
    expect(all.find((a) => a.user.displayName === 'Büro')).toMatchObject({
      entitlementDays: null,
      remainingDays: null,
    })
    // Moving a half day onto two days makes it a whole absence again.
    const moved = await office.patch(`/api/v1/absences/${half.json().id}`, {
      startDate: '2026-12-07',
      endDate: '2026-12-08',
    })
    expect(moved.json()).toMatchObject({ halfDay: false })

    const time = await worker.post('/api/v1/time-entries', {
      projectId: siteA,
      workDate: '2026-12-07',
      start: '07:00',
      end: '11:00',
    })
    expect(time.statusCode, time.body).toBe(201)
    const list = (
      await worker.get('/api/v1/time-entries?from=2026-12-07&to=2026-12-13')
    ).json() as TimeEntryList
    expect(list.days[0]?.hints).toEqual(['absent'])
    const report = JSON.parse((await worker.get('/api/v1/auth/privacy-report')).body)
    expect(report.Urlaubskonten).toEqual([
      { Jahr: 2026, 'Anspruch (Tage)': 30, 'Rest Vorjahr (Tage)': 2.5 },
    ])
  })

  it('keeps other companies out (RLS)', async () => {
    const seen = await withTenant(
      h.sql,
      { tenantId: '0195f3c4-0000-7000-8000-00000000bbbb' },
      (tx) => tx<{ n: number }[]>`
        select (select count(*) from schedule_assignment) + (select count(*) from absence)
               + (select count(*) from vacation_account) as n`,
    )
    expect(Number(seen[0]?.n)).toBe(0)
  })

  it('lists the own assignments in the privacy report', async () => {
    const report = JSON.parse((await worker.get('/api/v1/auth/privacy-report')).body)
    expect(report['Einsätze (Plantafel)'].length).toBeGreaterThan(0)
  })
})

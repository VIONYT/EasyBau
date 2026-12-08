import { withTenant } from '@easybau/db'
import type { TimeEntryDto, TimeEntryList } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, createHarness, type Harness } from './testing/harness.js'

/**
 * Zeiterfassung: Nachtragen für sich (time.own), für die Kolonne (time.team) und für alle
 * (time.others, Büro); Freigabe sperrt (DB-Trigger), Korrektur per Gegenbuchung; Hinweise nach ArbZG.
 */
describe.skipIf(!process.env.DATABASE_URL)('Zeiterfassung (integration)', () => {
  let h: Harness
  let tenantId: string
  let office: Client
  let lead: Client
  let worker: Client
  let ids: { lead: string; worker: string }
  let projectId: string
  let otherProjectId: string

  const join = async (email: string, roleKey: string, displayName: string) => {
    const invite = await office.post('/api/v1/invitations', { email, roleKey })
    const client = new Client(h.app)
    const accepted = await client.post('/api/v1/invitations/accept', {
      token: new URL(invite.json().acceptUrl).hash.slice(1),
      displayName,
      password: `${displayName.toLowerCase()}-passwort-1`,
    })
    expect(accepted.statusCode, accepted.body).toBe(200)
    return { client, id: accepted.json().me.user.id as string }
  }
  const entry = (client: Client, body: Record<string, unknown>) =>
    client.post('/api/v1/time-entries', { projectId, workDate: '2026-12-07', ...body })
  const list = async (client: Client, query = 'from=2026-12-07&to=2026-12-13') =>
    (await client.get(`/api/v1/time-entries?${query}`)).json() as TimeEntryList

  beforeAll(async () => {
    h = await createHarness({ requireAdminMfa: false })
    h.clock.now = Date.parse('2026-12-08T10:00:00Z')
    office = new Client(h.app)
    const setup = await office.post('/api/v1/setup', {
      setupToken: h.setupToken,
      company: { name: 'Zeiten Bau GmbH' },
      admin: {
        email: 'buero@example.test',
        password: 'ein-sehr-langes-passwort',
        displayName: 'Büro',
      },
    })
    tenantId = setup.json().tenant.id
    const l = await join('vorarbeiter@example.test', 'team_lead', 'Vorarbeiter')
    const w = await join('monteur@example.test', 'team_member', 'Monteur')
    lead = l.client
    worker = w.client
    ids = { lead: l.id, worker: w.id }
    const project = async (name: string, memberIds: string[]) =>
      (await office.post('/api/v1/projects', { name, memberIds })).json().id as string
    projectId = await project('Sanierung Lindenweg', [ids.lead, ids.worker])
    otherProjectId = await project('Schulhof Nord', [ids.worker])
  })
  afterAll(async () => {
    await h?.close()
  })

  it('records own times and computes minutes and ArbZG hints', async () => {
    const res = await entry(worker, { start: '07:00', end: '15:45', breakMinutes: 45 })
    expect(res.statusCode, res.body).toBe(201)
    const [created] = res.json() as TimeEntryDto[]
    expect(created).toMatchObject({ minutes: 480, user: { id: ids.worker }, canDelete: true })

    // A long day without enough pause: hints, nothing blocked.
    expect(
      (
        await entry(worker, {
          workDate: '2026-12-08',
          start: '06:00',
          end: '16:30',
          breakMinutes: 15,
        })
      ).statusCode,
    ).toBe(201)
    const mine = await list(worker)
    expect(mine.days.find((d) => d.workDate === '2026-12-08')).toMatchObject({
      workedMinutes: 615,
      hints: ['over_10_hours', 'break_45'],
    })
    expect(mine.days.find((d) => d.workDate === '2026-12-07')?.hints).toEqual([])
  })

  it('rejects overlapping times and times for others without the right', async () => {
    const overlap = await entry(worker, { start: '15:00', end: '17:00' })
    expect(overlap.statusCode).toBe(409)
    expect(overlap.json().detail).toContain('überschneidet')
    expect(
      (await entry(worker, { userIds: [ids.lead], start: '07:00', end: '08:00' })).statusCode,
    ).toBe(403)
    expect((await entry(worker, { start: '18:00', end: '17:00' })).statusCode).toBe(400)
  })

  it('accepts only one of two overlapping times saved at the same moment', async () => {
    const both = await Promise.all([
      entry(worker, { workDate: '2026-12-21', start: '07:00', end: '12:00' }),
      entry(worker, { workDate: '2026-12-21', start: '10:00', end: '15:00' }),
    ])
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409])
    const saved = both.find((r) => r.statusCode === 201)?.json()[0].id
    expect((await worker.delete(`/api/v1/time-entries/${saved}`)).statusCode).toBe(204)
  })

  it('lets the team lead record for the Kolonne of an own project only', async () => {
    const both = await entry(lead, {
      workDate: '2026-12-09',
      userIds: [ids.lead, ids.worker],
      start: '07:00',
      end: '12:00',
    })
    expect(both.statusCode, both.body).toBe(201)
    expect((both.json() as TimeEntryDto[]).map((e) => e.user.displayName)).toEqual([
      'Monteur',
      'Vorarbeiter',
    ])
    // Not a member of the other project: no times there, not even for the worker.
    const foreign = await lead.post('/api/v1/time-entries', {
      projectId: otherProjectId,
      workDate: '2026-12-09',
      userIds: [ids.worker],
      start: '13:00',
      end: '14:00',
    })
    expect(foreign.statusCode).toBe(404)
    // The worker sees only own times, the lead those of the own project.
    expect((await list(worker)).items.every((e) => e.user.id === ids.worker)).toBe(true)
    expect((await list(lead)).items.map((e) => e.user.displayName).sort()).toContain('Monteur')
  })

  it('answers a repeated offline request with the same entry', async () => {
    const id = '0195f3c4-0000-7000-8000-00000000aaaa'
    const body = { id, workDate: '2026-12-10', start: '07:00', end: '09:00' }
    expect((await entry(worker, body)).statusCode).toBe(201)
    const again = await entry(worker, body)
    expect(again.statusCode).toBe(200)
    expect((again.json() as TimeEntryDto[])[0]?.id).toBe(id)
    expect((await list(worker)).items.filter((e) => e.id === id)).toHaveLength(1)
  })

  it('locks approved times and corrects them by a reversal', async () => {
    const day = (await list(office)).items.find(
      (e) => e.user.id === ids.worker && e.workDate === '2026-12-07',
    ) as TimeEntryDto
    expect((await worker.post('/api/v1/time-entries/approve', { ids: [day.id] })).statusCode).toBe(
      403,
    )
    expect((await office.post('/api/v1/time-entries/approve', { ids: [day.id] })).json()).toEqual({
      approved: 1,
    })

    expect((await worker.delete(`/api/v1/time-entries/${day.id}`)).statusCode).toBe(409)
    // The database refuses changes, too (last line of defence).
    await expect(
      withTenant(
        h.sql,
        { tenantId },
        (tx) => tx`update time_entry set note = 'x' where id = ${day.id}`,
      ),
    ).rejects.toThrow(/cannot be changed/)

    const reversal = await office.post(`/api/v1/time-entries/${day.id}/reverse`, {})
    expect(reversal.statusCode, reversal.body).toBe(201)
    expect(reversal.json()).toMatchObject({ reversesEntryId: day.id, minutes: 480 })
    expect((await office.post(`/api/v1/time-entries/${day.id}/reverse`, {})).statusCode).toBe(409)
    // Reversed: the day no longer counts, and the slot is free again.
    expect((await list(worker)).days.find((d) => d.workDate === '2026-12-07')).toBeUndefined()
    expect(
      (await entry(worker, { start: '07:00', end: '15:00', breakMinutes: 30 })).statusCode,
    ).toBe(201)

    const csv = await office.get('/api/v1/time-entries/export.csv?from=2026-12-07&to=2026-12-07')
    expect(csv.statusCode).toBe(200)
    expect(csv.body).toContain('-8,00;Gegenbuchung')
    expect(
      (await worker.get('/api/v1/time-entries/export.csv?from=2026-12-07&to=2026-12-07'))
        .statusCode,
    ).toBe(403)
  })

  it('deletes unapproved own entries and keeps other companies out (RLS)', async () => {
    const [own] = (
      await entry(worker, { workDate: '2026-12-11', start: '07:00', end: '08:00' })
    ).json() as TimeEntryDto[]
    expect((await lead.delete(`/api/v1/time-entries/${own?.id}`)).statusCode).toBe(403)
    expect((await worker.delete(`/api/v1/time-entries/${own?.id}`)).statusCode).toBe(204)

    const otherTenant = '0195f3c4-0000-7000-8000-00000000bbbb'
    const seen = await withTenant(
      h.sql,
      { tenantId: otherTenant },
      (tx) => tx<{ n: number }[]>`select count(*)::int as n from time_entry`,
    )
    expect(seen[0]?.n).toBe(0)
  })

  it('shows the Ist-Stunden in the project figures', async () => {
    // 7,5 h (new 07.12.) + 10,25 h (08.12.) + 2 × 5 h Kolonne + 2 h offline; the reversed day cancels out.
    const figures = (await office.get(`/api/v1/projects/${projectId}/figures`)).json()
    expect(figures.actualHours).toBe('29.75')
  })

  it('needs a second person to approve own times, except for the owner', async () => {
    const pl = await join('projektleitung@example.test', 'project_lead', 'Projektleitung')
    const site = (
      await office.post('/api/v1/projects', { name: 'Büro', memberIds: [pl.id] })
    ).json()
    const [own] = (
      await entry(pl.client, {
        projectId: site.id,
        workDate: '2026-12-10',
        start: '07:00',
        end: '09:00',
      })
    ).json() as TimeEntryDto[]
    expect(
      (await pl.client.post('/api/v1/time-entries/approve', { ids: [own?.id] })).json(),
    ).toEqual({ approved: 0 })
    expect((await office.post('/api/v1/time-entries/approve', { ids: [own?.id] })).json()).toEqual({
      approved: 1,
    })
    // At most one year per list or export.
    expect(
      (await office.get('/api/v1/time-entries/export.csv?from=2024-01-01&to=2026-12-31'))
        .statusCode,
    ).toBe(400)
  })

  it('lists the own working times in the privacy report (Art. 15 DSGVO)', async () => {
    const report = JSON.parse((await worker.get('/api/v1/auth/privacy-report')).body)
    const times = report.Arbeitszeiten as { Tag: string; Status: string }[]
    expect(times.length).toBeGreaterThan(3)
    expect(times.map((t) => t.Status)).toContain('Gegenbuchung')
  })
})

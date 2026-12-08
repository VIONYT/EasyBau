import type { Tx } from '@easybau/db'
import {
  type AssignmentDto,
  assignmentPatch,
  assignmentQuery,
  assignmentRequest,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  inTenant,
  projectVisibility,
  requireAuth,
  requirePermission,
  requireVisibleProject,
  type Services,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'

/**
 * Plantafel Stufe 2 (Entscheidung Nutzer): Einsätze = person + project + period of days, planned by
 * whoever may edit projects (project.write). Two sites on one day are allowed and only marked in
 * the UI. Everyone sees the Einsätze of the projects they can see.
 */

const MAX_RANGE_DAYS = 200
const idParam = z.object({ id: z.uuid('Ungültige ID.') })

const COLUMNS = (tx: Tx) => tx`
  a.id, json_build_object('id', u.id, 'displayName', u.display_name) as "user",
  json_build_object('id', p.id, 'number', p.number, 'name', p.name, 'color', s.color) as project,
  to_char(a.start_date, 'YYYY-MM-DD') as "startDate", to_char(a.end_date, 'YYYY-MM-DD') as "endDate",
  a.note`
const FROM = (tx: Tx) => tx`
  schedule_assignment a join app_user u on u.id = a.user_id join project p on p.id = a.project_id
  left join project_status s on s.id = p.status_id`

const one = async (tx: Tx, id: string) =>
  (await tx<AssignmentDto[]>`select ${COLUMNS(tx)} from ${FROM(tx)} where a.id = ${id}`)[0]

export function registerScheduleRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/assignments', async (request): Promise<AssignmentDto[]> => {
    const auth = requireAuth(request)
    const query = parse(assignmentQuery, request.query)
    if (Date.parse(query.to) - Date.parse(query.from) > MAX_RANGE_DAYS * 86_400_000)
      throw new HttpError(400, `Höchstens ${MAX_RANGE_DAYS} Tage auf einmal.`, { to: 'Zu lang' })
    return inTenant(
      services,
      auth,
      (tx) => tx<AssignmentDto[]>`
        select ${COLUMNS(tx)} from ${FROM(tx)}
        where a.start_date <= ${query.to} and a.end_date >= ${query.from}
          and ${projectVisibility(tx, auth)}
        order by lower(u.display_name), a.start_date, a.id`,
    )
  })

  app.post('/api/v1/assignments', async (request, reply) => {
    const auth = requirePermission(request, 'project.write')
    const input = parse(assignmentRequest, request.body)
    const result = await inTenant(services, auth, async (tx) => {
      if (input.id) {
        const existing = await one(tx, input.id)
        if (existing) return { status: 200, item: existing }
        const [taken] = await tx`select 1 from schedule_assignment where id = ${input.id}`
        if (taken) throw new HttpError(409, 'Die ID ist vergeben.')
      }
      await requireVisibleProject(tx, auth, input.projectId)
      const [member] = await tx`
        select 1 from membership m join role r on r.id = m.role_id
        where m.user_id = ${input.userId} and r.key <> 'auditor'
          and (m.valid_until is null or m.valid_until >= current_date)`
      if (!member)
        throw new HttpError(400, 'Diese Person gehört nicht zur Firma.', { userId: 'Unbekannt' })
      // Planned on a project = works there: make the person a member, so the project shows up for them.
      await tx`
        insert into project_member (tenant_id, project_id, user_id)
        values (current_tenant_id(), ${input.projectId}, ${input.userId})
        on conflict do nothing`
      const [row] = await tx<{ id: string }[]>`
        insert into schedule_assignment (id, tenant_id, user_id, project_id, start_date, end_date, note, created_by)
        values (coalesce(${input.id ?? null}::uuid, uuid_v7()), current_tenant_id(), ${input.userId},
                ${input.projectId}, ${input.startDate}, ${input.endDate}, ${input.note ?? null}, ${auth.userId})
        returning id`
      return { status: 201, item: await one(tx, row?.id as string) }
    })
    return reply.code(result.status).send(result.item)
  })

  // shortcut: no If-Match – last change wins on the planning board; add ETags if two planners collide.
  app.patch('/api/v1/assignments/:id', async (request): Promise<AssignmentDto> => {
    const auth = requirePermission(request, 'project.write')
    const { id } = parse(idParam, request.params)
    const input = parse(assignmentPatch, request.body)
    return inTenant(services, auth, async (tx) => {
      const updated = await tx`
        update schedule_assignment a set start_date = ${input.startDate}, end_date = ${input.endDate}
        from project p where p.id = a.project_id and a.id = ${id} and ${projectVisibility(tx, auth)}`
      if (!updated.count) throw notFound('Der Einsatz')
      return one(tx, id) as Promise<AssignmentDto>
    })
  })

  app.delete('/api/v1/assignments/:id', async (request, reply) => {
    const auth = requirePermission(request, 'project.write')
    const { id } = parse(idParam, request.params)
    await inTenant(services, auth, async (tx) => {
      const deleted = await tx`
        delete from schedule_assignment a using project p
        where p.id = a.project_id and a.id = ${id} and ${projectVisibility(tx, auth)}`
      if (!deleted.count) throw notFound('Der Einsatz')
    })
    return reply.code(204).send()
  })
}

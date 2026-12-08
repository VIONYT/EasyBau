import type { Tx } from '@easybau/db'
import { type CostKind, postCalculation } from '@easybau/domain'
import {
  type PostCalculationDto,
  type ProjectCostDto,
  projectCostPatch,
  projectCostRequest,
} from '@easybau/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  requirePermission,
  requireVisibleProject,
  type Services,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import { plannedPositions } from './documents.js'
import { loadProjectFigures, plannedDocuments } from './project-figures.js'
import { timePositions } from './time-entries.js'

/**
 * Nachkalkulation (Entscheidung Nutzer): per project and cost kind, Soll from the Soll documents (like
 * the Soll-Stunden) vs Ist = approved times × Kostensatz of the Lohngruppe + confirmed incoming
 * invoices + costs recorded by hand. Purchase prices: only with price.view.
 */

const idParam = z.object({ id: z.uuid('Ungültige ID.') })
const COST_COLUMNS = (tx: Tx) => tx`
  c.id, to_char(c.cost_date, 'YYYY-MM-DD') as "costDate", c.cost_type as "costType",
  c.description, c.net_cents::float8 as "netCents", c.document_item_id as "documentItemId",
  u.display_name as "createdBy"`

function requireCostWrite(request: Parameters<typeof requirePermission>[0]): AuthContext {
  const auth = requirePermission(request, 'price.view')
  if (!auth.permissions.has('project.write'))
    throw new HttpError(403, 'Keine Berechtigung für diese Aktion.')
  return auth
}

async function writableProject(tx: Tx, auth: AuthContext, projectId: string) {
  const project = await requireVisibleProject(tx, auth, projectId)
  if (project.archived)
    throw new HttpError(409, 'Das Projekt ist archiviert. Bitte zuerst wiederherstellen.')
}

/** Only positions of the fertige AB and beauftragte Nachträge, like for times (0060). */
async function checkPosition(tx: Tx, projectId: string, itemId: string | null | undefined) {
  if (itemId && !(await timePositions(tx, projectId)).some((p) => p.id === itemId))
    throw new HttpError(400, 'Diese Position gehört nicht zum Auftrag des Projekts.', {
      documentItemId: 'Unbekannte Position',
    })
}

async function costOf(tx: Tx, id: string) {
  const [row] = await tx<(ProjectCostDto & { projectId: string })[]>`
    select ${COST_COLUMNS(tx)}, c.project_id as "projectId"
    from project_cost c join app_user u on u.id = c.created_by where c.id = ${id}`
  if (!row) throw notFound('Die Kosten')
  return row
}

async function loadPostCalculation(
  tx: Tx,
  auth: AuthContext,
  projectId: string,
): Promise<PostCalculationDto> {
  const { docs, basis } = await plannedDocuments(tx, projectId)
  const planned = (
    await Promise.all(docs.map((d) => plannedPositions(tx, d.id, d.onlyItems)))
  ).flat()
  // Approved times (a reversal counts negatively) rated with the person's Lohngruppe, otherwise
  // the first active one.
  // The rate frozen at approval (0060); entries approved before that with today's rate.
  const times = await tx<{ minutes: number; rate: string | null; itemId: string | null }[]>`
    select case when t.reverses_entry_id is null then t.minutes else -t.minutes end as minutes,
           coalesce(t.cost_per_hour_cents, w.cost_per_hour_cents,
                    (select cost_per_hour_cents from wage_group where is_active
                     order by sort, name limit 1))::text as rate,
           t.document_item_id as "itemId"
    from time_entry t
    left join membership m on m.user_id = t.user_id
    left join wage_group w on w.id = m.wage_group_id
    where t.project_id = ${projectId} and t.approved_at is not null`
  const [open] = await tx<{ hours: string }[]>`
    select round(coalesce(sum(minutes), 0) / 60.0, 2)::text as hours
    from time_entry where project_id = ${projectId} and approved_at is null`
  const incoming = auth.permissions.has('incoming_invoice.read')
    ? await tx<{ kind: CostKind; net: string; itemId: string | null }[]>`
        select a.cost_type as kind, a.document_item_id as "itemId",
               (case when i.document_kind = 'credit_note' then -a.net_cents else a.net_cents end)::text as net
        from incoming_invoice_allocation a join incoming_invoice i on i.id = a.incoming_invoice_id
        where a.project_id = ${projectId} and i.status = 'confirmed'`
    : []
  const costs = await tx<ProjectCostDto[]>`
    select ${COST_COLUMNS(tx)} from project_cost c join app_user u on u.id = c.created_by
    where c.project_id = ${projectId} order by c.cost_date desc, c.created_at desc`
  const figures = await loadProjectFigures(tx, auth, projectId)
  const result = postCalculation({
    planned,
    times: times.map((t) => ({
      minutes: t.minutes,
      costPerHourCents: t.rate === null ? null : BigInt(t.rate),
      itemId: t.itemId,
    })),
    costs: [
      ...incoming.map((c) => ({
        kind: c.kind,
        netCents: BigInt(c.net),
        source: 'incoming' as const,
        itemId: c.itemId,
      })),
      ...costs.map((c) => ({
        kind: c.costType,
        netCents: BigInt(c.netCents),
        source: 'manual' as const,
        itemId: c.documentItemId,
      })),
    ],
    plannedRevenueCents:
      figures.contractNetCents === null ? null : BigInt(figures.contractNetCents),
    billedNetCents: BigInt(figures.billedNetCents),
  })
  const n = Number
  const ids = result.positions.map((p) => p.id)
  const labels = new Map(
    (ids.length
      ? await tx<{ id: string; oz: string | null; shortText: string }[]>`
          select id, oz, short_text as "shortText" from document_item where id in ${tx(ids)}`
      : []
    ).map((l) => [l.id, l]),
  )
  return {
    basis,
    rows: result.rows.map((r) => ({
      kind: r.kind,
      plannedCents: n(r.plannedCents),
      actualCents: n(r.actualCents),
      differenceCents: n(r.differenceCents),
    })),
    uncalculatedCents: n(result.uncalculatedCents),
    uncalculatedCount: result.uncalculatedCount,
    plannedTotalCents: n(result.plannedTotalCents),
    actualTotalCents: n(result.actualTotalCents),
    incomingCents: n(result.incomingCents),
    manualCents: n(result.manualCents),
    timesCents: n(result.timesCents),
    plannedHours: result.plannedHours,
    actualHours: result.actualHours,
    unratedHours: result.unratedHours,
    openHours: open?.hours ?? '0.00',
    contractNetCents: figures.contractNetCents,
    billedNetCents: figures.billedNetCents,
    plannedContributionCents:
      result.plannedContributionCents === null ? null : n(result.plannedContributionCents),
    actualContributionCents: n(result.actualContributionCents),
    costs,
    positions: result.positions.map((p) => ({
      id: p.id,
      oz: labels.get(p.id)?.oz ?? null,
      shortText: labels.get(p.id)?.shortText ?? '',
      planned: p.planned,
      plannedHours: p.plannedHours,
      actualHours: p.actualHours,
      plannedLaborCents: n(p.plannedLaborCents),
      actualLaborCents: n(p.actualLaborCents),
      plannedOtherCents: n(p.plannedOtherCents),
      actualOtherCents: n(p.actualOtherCents),
    })),
    unassignedHours: result.unassignedHours,
  }
}

export function registerPostCalculationRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/projects/:id/post-calculation', async (request): Promise<PostCalculationDto> => {
    const auth = requirePermission(request, 'price.view')
    const { id } = parse(idParam, request.params)
    return inTenant(services, auth, async (tx) => {
      await requireVisibleProject(tx, auth, id)
      return loadPostCalculation(tx, auth, id)
    })
  })

  app.post('/api/v1/projects/:id/costs', async (request, reply) => {
    const auth = requireCostWrite(request)
    const { id } = parse(idParam, request.params)
    const input = parse(projectCostRequest, request.body)
    const cost = await inTenant(services, auth, async (tx) => {
      await writableProject(tx, auth, id)
      await checkPosition(tx, id, input.documentItemId)
      const [row] = await tx<{ id: string }[]>`
        insert into project_cost ${tx({
          tenant_id: auth.tenantId,
          project_id: id,
          cost_date: input.costDate,
          cost_type: input.costType,
          description: input.description,
          net_cents: input.netCents,
          document_item_id: input.documentItemId ?? null,
          created_by: auth.userId,
        })} returning id`
      return costOf(tx, row?.id as string)
    })
    const { projectId: _, ...dto } = cost
    return reply.code(201).send(dto)
  })

  app.patch('/api/v1/project-costs/:id', async (request): Promise<ProjectCostDto> => {
    const auth = requireCostWrite(request)
    const { id } = parse(idParam, request.params)
    const input = parse(projectCostPatch, request.body)
    const cost = await inTenant(services, auth, async (tx) => {
      const { projectId } = await costOf(tx, id)
      await writableProject(tx, auth, projectId)
      await checkPosition(tx, projectId, input.documentItemId)
      const changes = {
        ...(input.costDate ? { cost_date: input.costDate } : {}),
        ...(input.costType ? { cost_type: input.costType } : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.netCents ? { net_cents: input.netCents } : {}),
        ...(input.documentItemId !== undefined ? { document_item_id: input.documentItemId } : {}),
      }
      if (Object.keys(changes).length)
        await tx`update project_cost set ${tx(changes)} where id = ${id}`
      return costOf(tx, id)
    })
    const { projectId: _, ...dto } = cost
    return dto
  })

  app.delete('/api/v1/project-costs/:id', async (request, reply) => {
    const auth = requireCostWrite(request)
    const { id } = parse(idParam, request.params)
    await inTenant(services, auth, async (tx) => {
      await writableProject(tx, auth, (await costOf(tx, id)).projectId)
      await tx`delete from project_cost where id = ${id}`
    })
    return reply.code(204).send()
  })
}

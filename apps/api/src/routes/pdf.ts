import { Readable } from 'node:stream'
import type { Tx } from '@easybau/db'
import type { LetterheadValues } from '@easybau/domain'
import { addFacturXMetadata } from '@easybau/einvoice'
import {
  defectLetter,
  documentLetter,
  isUsableImage,
  type LogoPosition,
  renderLetterPdf,
  reportLetter,
  type SiteLetterContext,
  sheetLetter,
} from '@easybau/pdf-templates'
import {
  type DefectDetail,
  type DocumentDetail,
  defectPdfQuery,
  type MeasurementSheetDetail,
} from '@easybau/schemas'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { assertNotPurged, openArtifact, readArtifact, storeArtifact } from '../artifacts.js'
import {
  type AuthContext,
  inTenant,
  projectVisibility,
  requireAuth,
  requirePermission,
  type Services,
} from '../context.js'
import { notFound, parse } from '../http.js'
import { listDefects, loadDefect } from './defects.js'
import { documentFileName, patternFileName } from './document-settings.js'
import { liveRecipient, loadDocument } from './documents.js'
import { liveIssuer } from './letterhead.js'
import { loadSheet } from './measurements.js'
import { todayOf } from './receivable-state.js'
import { loadReport } from './reports.js'

const documentParam = z.object({ id: z.uuid('Ungültige ID.') })

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

export async function logoFor(
  tx: Tx,
  services: Services,
  logoPosition: LogoPosition | null,
): Promise<LetterLogo | null> {
  if (!logoPosition) return null
  const [asset] = await tx<{ key: string; mime: string }[]>`
    select storage_key as key, mime_type as mime from tenant_asset where id = ${logoPosition.assetId}`
  if (!asset) return null
  const { assetId: _, ...position } = logoPosition
  return { ...position, data: await readAll(services.storage.read(asset.key)), mime: asset.mime }
}

type LetterLogo = NonNullable<Parameters<typeof renderLetterPdf>[0]['logo']>

/**
 * Renders a document as PDF/A-3b (letter per DIN 5008 Form B, A4, letterhead of the snapshot).
 * With `einvoiceXml` it becomes a ZUGFeRD/Factur-X invoice: XML attached, Factur-X XMP added.
 */
async function render(
  tx: Tx,
  services: Services,
  doc: DocumentDetail,
  watermark: string | null,
  einvoiceXml?: Buffer,
): Promise<Buffer> {
  // Bild-Positionen (P2.12): images of the Ablage; unreadable ones are left out.
  const images = new Map<string, string>()
  const assets: { path: string; data: Buffer }[] = []
  const pictures = doc.items.filter((i) => i.positionType === 'image' && i.image)
  const files = pictures.length
    ? await tx<{ id: string; key: string; mime: string }[]>`
        select id, storage_key as key, mime_type as mime from file
        where id in ${tx(pictures.map((p) => p.image?.fileId as string))}`
    : []
  for (const [index, item] of pictures.entries()) {
    const file = files.find((f) => f.id === item.image?.fileId)
    const extension = file ? PHOTO_TYPES[file.mime] : undefined
    if (!file || !extension) continue
    const path = `/item-${index + 1}.${extension}`
    const data = await readAll(services.storage.read(file.key))
    if (!isUsableImage(path, data)) continue
    assets.push({ path, data })
    images.set(item.id, path)
  }
  const signatures = await signatureAssets(tx, services, [
    doc.deliveryNote?.receipt?.signatureAssetId ?? null,
  ])
  assets.push(...signatures.assets)
  const { logoPosition, ...letter } = documentLetter(doc, {
    watermark,
    images,
    signatures: signatures.images,
  })
  const pdf = renderLetterPdf(
    { ...letter, logo: await logoFor(tx, services, logoPosition) },
    {
      assets,
      ...(doc.finalizedAt ? { createdAt: new Date(doc.finalizedAt) } : {}),
      ...(einvoiceXml ? { einvoiceXml } : {}),
    },
  )
  return einvoiceXml ? addFacturXMetadata(pdf, 'EN 16931') : pdf
}

/** Company frame of Aufmaßblatt, Berichte and Mängelliste: live letterhead, addressed to the
 * customer of the project or to `contactId` (Nachunternehmer). */
async function siteContext(
  tx: Tx,
  projectId: string,
  contactId?: string,
): Promise<SiteLetterContext> {
  const issuer = await liveIssuer(tx)
  const [project] = await tx<{ customerId: string | null }[]>`
    select customer_id as "customerId" from project where id = ${projectId}`
  const recipient = await liveRecipient(tx, contactId ?? project?.customerId ?? null)
  return {
    issuerName: issuer.name,
    layout: issuer.letterhead,
    values: (issuer.values ?? {}) as LetterheadValues,
    recipient: recipient ? [recipient.name, ...recipient.lines] : [],
  }
}

/** Handwritten signatures as template assets (/sig-N.png); unreadable images are left out. */
async function signatureAssets(
  tx: Tx,
  services: Services,
  assetIds: (string | null)[],
): Promise<{ images: Map<string, string>; assets: { path: string; data: Buffer }[] }> {
  const ids = [...new Set(assetIds.filter((id): id is string => Boolean(id)))]
  const images = new Map<string, string>()
  const assets: { path: string; data: Buffer }[] = []
  if (!ids.length) return { images, assets }
  const rows = await tx<{ id: string; key: string }[]>`
    select id, storage_key as key from tenant_asset
    where id in ${tx(ids)} and kind = 'signature' and mime_type = 'image/png'`
  for (const [index, row] of rows.entries()) {
    const path = `/sig-${index + 1}.png`
    const data = await readAll(services.storage.read(row.key))
    if (!isUsableImage(path, data)) continue
    images.set(row.id, path)
    assets.push({ path, data })
  }
  return { images, assets }
}

const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
const MAX_PHOTOS = 24

/** Aufmaßblatt as PDF/A (rendered on request from the current, for signed sheets locked data). */
export async function sheetPdf(services: Services, auth: AuthContext, id: string) {
  return inTenant(services, auth, async (tx) => {
    const sheet = await loadSheet(tx, auth, id)
    if (!sheet) return null
    const signatures = await signatureAssets(tx, services, [
      sheet.contractorSignatureAssetId,
      sheet.clientSignatureAssetId,
    ])
    const site = await siteContext(tx, sheet.projectId)
    const { logoPosition, ...letter } = sheetLetter(sheet, {
      ...site,
      signatureImages: signatures.images,
    })
    const pdf = renderLetterPdf(
      { ...letter, logo: await logoFor(tx, services, logoPosition) },
      { assets: signatures.assets },
    )
    return {
      data: pdf,
      filename: await patternFileName(tx, {
        Typ: 'Aufmass',
        Nummer: sheet.title,
        Kunde: site.recipient[0] ?? null,
        Projekt: sheet.project.name,
        Datum: sheet.measuredOn,
        Jahr: sheet.measuredOn.slice(0, 4),
      }),
    }
  })
}

/** Bericht (Bautagebuch, Regiebericht …) as PDF/A with its photos. */
export async function reportPdf(services: Services, auth: AuthContext, id: string) {
  return inTenant(services, auth, async (tx) => {
    const report = await loadReport(tx, auth, id)
    if (!report) return null
    const units = new Map(
      (
        await tx<{ id: string; symbol: string; decimals: number }[]>`
          select id, symbol, decimals from unit`
      ).map((u) => [u.id, { symbol: u.symbol, decimals: u.decimals }]),
    )
    const photos: { path: string; caption: string | null }[] = []
    const assets: { path: string; data: Buffer }[] = []
    const ids = report.photos.slice(0, MAX_PHOTOS).map((p) => p.fileId)
    const files = ids.length
      ? await tx<{ id: string; key: string; mime: string }[]>`
          select id, storage_key as key, mime_type as mime from file where id in ${tx(ids)}`
      : []
    for (const [index, photo] of report.photos.slice(0, MAX_PHOTOS).entries()) {
      const file = files.find((f) => f.id === photo.fileId)
      const extension = file ? PHOTO_TYPES[file.mime] : undefined
      // e.g. HEIC or damaged files: not in the PDF, the original stays in the Ablage
      if (!file || !extension) continue
      const path = `/photo-${index + 1}.${extension}`
      const data = await readAll(services.storage.read(file.key))
      if (!isUsableImage(path, data)) continue
      assets.push({ path, data })
      photos.push({ path, caption: photo.caption })
    }
    const signatures = await signatureAssets(
      tx,
      services,
      report.signatures.map((s) => s.imageAssetId),
    )
    assets.push(...signatures.assets)
    const sheets = new Map<string, MeasurementSheetDetail>()
    for (const linked of report.linkedSheets) {
      const sheet = await loadSheet(tx, auth, linked.id)
      if (sheet) sheets.set(sheet.id, sheet)
    }
    const { logoPosition, ...letter } = reportLetter(report, {
      ...(await siteContext(tx, report.projectId)),
      signatureImages: signatures.images,
      units,
      photos,
      skippedPhotos: Math.min(report.photos.length, MAX_PHOTOS) - photos.length,
      sheets,
    })
    const pdf = renderLetterPdf(
      { ...letter, logo: await logoFor(tx, services, logoPosition) },
      { assets },
    )
    return {
      data: pdf,
      filename: await patternFileName(tx, {
        Typ: report.template.name,
        Nummer: report.reportDate,
        Kunde: report.header.client,
        Projekt: report.project.name,
        Datum: report.reportDate,
        Jahr: report.reportDate.slice(0, 4),
      }),
    }
  })
}

/** Mängelliste as PDF/A: all defects of the project, or those of one person or Nachunternehmer. */
export async function defectsPdf(
  services: Services,
  auth: AuthContext,
  projectId: string,
  query: z.output<typeof defectPdfQuery>,
) {
  return inTenant(services, auth, async (tx) => {
    const [project] = await tx<{ number: string | null; name: string; site: string | null }[]>`
      select p.number, p.name,
             nullif(concat_ws(', ', p.site_street, nullif(concat_ws(' ', p.site_postal_code, p.site_city), '')), '') as site
      from project p where p.id = ${projectId} and ${projectVisibility(tx, auth)}`
    if (!project) return null
    const assigneeId = query.contactId ?? query.userId
    const wanted = (await listDefects(tx, projectId)).filter(
      (d) =>
        (query.open === 'false' || d.status !== 'done') &&
        (!assigneeId || d.assignee?.id === assigneeId),
    )
    const defects: (DefectDetail & { photoPaths: string[] })[] = []
    for (const { id } of wanted) {
      const defect = await loadDefect(tx, auth, id)
      if (defect) defects.push({ ...defect, photoPaths: [] })
    }
    // The first photo of every defect before the second one of any, so a long list shows each.
    const queue = defects
      .flatMap((d) => d.photos.map((photo, index) => ({ d, photo, index })))
      .sort((a, b) => a.index - b.index)
      .slice(0, MAX_PHOTOS)
    const files = queue.length
      ? await tx<{ id: string; key: string; mime: string }[]>`
          select id, storage_key as key, mime_type as mime from file
          where id in ${tx(queue.map((q) => q.photo.fileId))}`
      : []
    const assets: { path: string; data: Buffer }[] = []
    for (const [index, { d, photo }] of queue.entries()) {
      const file = files.find((f) => f.id === photo.fileId)
      const extension = file ? PHOTO_TYPES[file.mime] : undefined
      if (!file || !extension) continue
      const path = `/photo-${index + 1}.${extension}`
      const data = await readAll(services.storage.read(file.key))
      if (!isUsableImage(path, data)) continue
      assets.push({ path, data })
      d.photoPaths.push(path)
    }
    const site = await siteContext(tx, projectId, query.contactId)
    const today = todayOf(tx)
    const assignee = assigneeId ? (defects[0]?.assignee?.name ?? null) : null
    const { logoPosition, ...letter } = defectLetter(
      { project, assignee, today, defects },
      // For someone of the team, not for the customer.
      query.userId ? { ...site, recipient: assignee ? [assignee] : [] } : site,
    )
    return {
      data: renderLetterPdf(
        { ...letter, logo: await logoFor(tx, services, logoPosition) },
        { assets },
      ),
      filename: await patternFileName(tx, {
        Typ: 'Maengelliste',
        Nummer: project.number,
        Kunde: site.recipient[0] ?? null,
        Projekt: project.name,
        Datum: today,
        Jahr: today.slice(0, 4),
      }),
    }
  })
}

/**
 * PDF of a document. Drafts are rendered on every request (watermark „ENTWURF“). A finalized
 * document is rendered once and archived as document_artifact (insert-only, SHA-256, locked for
 * the retention period); every later request returns exactly that original (GoBD).
 */
export async function documentPdf(
  services: Services,
  auth: AuthContext,
  id: string,
): Promise<{ data: Buffer | Readable; filename: string } | null> {
  return inTenant(services, auth, async (tx) => {
    const doc = await loadDocument(tx, auth, id)
    if (!doc) return null
    const filename = await documentFileName(tx, doc)
    if (!doc.finalizedAt) {
      return { data: await render(tx, services, doc, 'ENTWURF'), filename }
    }
    await assertNotPurged(tx, id)
    // Serialise the first rendering of the archived original.
    await tx`select id from document where id = ${id} for update`
    const [archived] = await tx<{ key: string }[]>`
      select storage_key as key from document_artifact
      where document_id = ${id} and kind in ('pdf', 'zugferd_pdf') order by created_at limit 1`
    if (archived) {
      const original = await openArtifact(services, archived.key)
      if (original) return { data: original, filename }
    }

    // Invoices: the KoSIT-validated ZUGFeRD XML (archived at Festschreiben) goes into the PDF/A-3.
    const [xml] = await tx<{ key: string; validatedAt: string }[]>`
      select storage_key as key, validated_at::text as "validatedAt" from document_artifact
      where document_id = ${id} and kind = 'zugferd_xml' and validated_at is not null
      order by created_at limit 1`
    const einvoiceXml = xml ? await readArtifact(services, xml.key) : undefined
    const pdf = await render(tx, services, doc, null, einvoiceXml)
    await storeArtifact(tx, services, auth, id, {
      kind: xml ? 'zugferd_pdf' : 'pdf',
      data: pdf,
      mime: 'application/pdf',
      ...(xml ? { format: 'zugferd', validatedAt: xml.validatedAt } : {}),
    })
    return { data: pdf, filename }
  })
}

/** Archives the PDF right after finalizing (best effort; a later download archives as well). */
export async function archiveDocumentPdf(
  services: Services,
  auth: AuthContext,
  id: string,
): Promise<void> {
  const result = await documentPdf(services, auth, id)
  if (result?.data instanceof Readable) result.data.resume()
}

/** RFC 6266 file name: ASCII fallback plus UTF-8 version. */
export function contentDisposition(filename: string): string {
  const ascii = filename
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["\\]/g, '')
    .replace(/\s+/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename.replace(/\s+/g, '_'))}`
}

export function registerPdfRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/documents/:id/pdf', async (request, reply) => {
    const auth = requirePermission(request, 'document.read')
    const { id } = parse(documentParam, request.params)
    const result = await documentPdf(services, auth, id)
    if (!result) throw notFound('Das Dokument')
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', contentDisposition(result.filename))
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(result.data)
  })

  const sendPdf = (
    reply: FastifyReply,
    result: { data: Buffer; filename: string } | null,
    what: string,
  ) => {
    if (!result) throw notFound(what)
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', contentDisposition(result.filename))
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(result.data)
  }

  app.get('/api/v1/measurement-sheets/:id/pdf', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(documentParam, request.params)
    return sendPdf(reply, await sheetPdf(services, auth, id), 'Das Aufmaßblatt')
  })

  app.get('/api/v1/reports/:id/pdf', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(documentParam, request.params)
    return sendPdf(reply, await reportPdf(services, auth, id), 'Der Bericht')
  })

  app.get('/api/v1/projects/:id/defects/pdf', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(documentParam, request.params)
    const query = parse(defectPdfQuery, request.query)
    return sendPdf(reply, await defectsPdf(services, auth, id, query), 'Das Projekt')
  })
}

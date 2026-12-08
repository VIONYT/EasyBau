import { Readable } from 'node:stream'
import type { Tx } from '@easybau/db'
import { defaultLetterhead, formatIban, type LetterheadValues } from '@easybau/domain'
import {
  type DocumentDetail,
  type LetterheadLayout,
  type LetterheadSettings,
  letterheadRequest,
} from '@easybau/schemas'
import { TooLargeError } from '@easybau/storage'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  type AuthContext,
  inTenant,
  projectVisibility,
  requireAuth,
  requirePermission,
  type Services,
  servicesOf,
} from '../context.js'
import { HttpError, notFound, parse } from '../http.js'

const LOGO_MAX_BYTES = 2 * 1024 * 1024

/** Values of the letterhead placeholders from Einstellungen › Firma (IBAN decrypted). */
export async function companyValues(tx: Tx): Promise<LetterheadValues> {
  const [t] = await tx<
    {
      name: string
      street: string | null
      postalCode: string | null
      city: string | null
      phone: string | null
      email: string | null
      website: string | null
      vatId: string | null
      taxNumber: string | null
      registerCourt: string | null
      registerNumber: string | null
      managerName: string | null
      bankName: string | null
      ibanEnc: Buffer | null
      bic: string | null
    }[]
  >`
    select name, street, postal_code as "postalCode", city, phone, email, website, vat_id as "vatId",
           tax_number as "taxNumber", register_court as "registerCourt", register_number as "registerNumber",
           manager_name as "managerName", bank_name as "bankName", iban_enc as "ibanEnc", bic
    from tenant where id = current_tenant_id()`
  if (!t) return {}
  const cipher = servicesOf(tx)?.cipher
  const iban = t.ibanEnc && cipher ? cipher.decrypt(t.ibanEnc, 'tenant.iban') : null
  return {
    Firma: t.name,
    Straße: t.street,
    PLZ: t.postalCode,
    Ort: t.city,
    Telefon: t.phone,
    'E-Mail': t.email,
    Web: t.website,
    'USt-IdNr': t.vatId,
    Steuernummer: t.taxNumber,
    Registergericht: t.registerCourt,
    Registernummer: t.registerNumber,
    Geschäftsführung: t.managerName,
    Bank: t.bankName,
    IBAN: iban ? formatIban(iban) : null,
    BIC: t.bic,
  }
}

export async function loadLetterhead(tx: Tx): Promise<LetterheadLayout> {
  const [row] = await tx<{ layout: LetterheadLayout }[]>`select layout from letterhead`
  return row?.layout ?? defaultLetterhead()
}

/** Image type by content (magic numbers); SVG is not accepted (scripts). */
type Issuer = DocumentDetail['issuer']

/** Live issuer block (company data + letterhead); frozen into `issuer_snapshot` on finalize. */
export async function liveIssuer(tx: Tx): Promise<Issuer> {
  const [t] = await tx<
    {
      name: string
      street: string | null
      postalCode: string | null
      city: string | null
      email: string | null
      phone: string | null
      website: string | null
      vatId: string | null
      taxNumber: string | null
      registerCourt: string | null
      registerNumber: string | null
      managerTitle: string | null
      managerName: string | null
      ibanEnc: Buffer | null
      bic: string | null
      countryCode: string
    }[]
  >`
    select name, street, postal_code as "postalCode", city, email, phone, website, vat_id as "vatId",
           tax_number as "taxNumber", register_court as "registerCourt", register_number as "registerNumber",
           manager_title as "managerTitle", manager_name as "managerName", iban_enc as "ibanEnc", bic,
           country_code as "countryCode"
    from tenant where id = current_tenant_id()`
  if (!t) return { name: '', lines: [], contact: [], legal: [] }
  const cipher = servicesOf(tx)?.cipher
  const iban =
    t.ibanEnc && cipher
      ? cipher.decrypt(t.ibanEnc, 'tenant.iban').replace(/\s+/g, '').toUpperCase()
      : null
  const place = [t.postalCode, t.city].filter(Boolean).join(' ')
  return {
    // Briefpapier and its placeholder values; frozen with the document (rule 4).
    letterhead: await loadLetterhead(tx),
    values: (await companyValues(tx)) as Record<string, string | null>,
    name: t.name,
    lines: [t.street, place].filter((v): v is string => !!v),
    contact: [t.phone ? `Tel. ${t.phone}` : null, t.email, t.website].filter(
      (v): v is string => !!v,
    ),
    legal: [
      t.managerName ? `${t.managerTitle ?? 'Geschäftsführung'}: ${t.managerName}` : null,
      t.registerCourt && t.registerNumber ? `${t.registerCourt} ${t.registerNumber}` : null,
      t.vatId ? `USt-IdNr. ${t.vatId}` : null,
      t.taxNumber ? `Steuernummer ${t.taxNumber}` : null,
    ].filter((v): v is string => !!v),
    // Structured data for the e-invoice (EN 16931), frozen with the document (rule 4).
    address: {
      street: t.street,
      streetExtra: null,
      postalCode: t.postalCode,
      city: t.city,
      countryCode: t.countryCode.trim().toUpperCase(),
    },
    einvoice: {
      vatId: t.vatId,
      taxNumber: t.taxNumber,
      email: t.email,
      phone: t.phone,
      contactName: t.managerName,
      iban,
      bic: t.bic,
    },
  }
}

function imageType(head: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

/**
 * Stores an uploaded image (raw bytes, PNG/JPEG/WebP, at most 2 MB) as a `tenant_asset` of `kind`;
 * the same picture uploaded again is the same asset. `what` names it in messages („Logo“, „Bild“).
 */
export async function receiveImage(
  request: FastifyRequest,
  services: Services,
  auth: AuthContext,
  kind: 'logo' | 'catalog_image',
  what: string,
): Promise<string> {
  const body = request.body
  if (!(body instanceof Readable)) {
    throw new HttpError(415, 'Bitte das Bild als application/octet-stream senden.')
  }
  const tooLarge = () => new HttpError(413, `Das ${what} ist zu groß (höchstens 2 MB).`)
  if (Number(request.headers['content-length'] ?? 0) > LOGO_MAX_BYTES) {
    body.resume()
    throw tooLarge()
  }
  let pending: Awaited<ReturnType<typeof services.storage.receive>>
  try {
    pending = await services.storage.receive(body, { maxBytes: LOGO_MAX_BYTES })
  } catch (error) {
    body.resume()
    if (error instanceof TooLargeError) throw tooLarge()
    throw error
  }
  try {
    const mime = imageType(pending.head)
    if (!mime) throw new HttpError(415, `Als ${what} sind PNG, JPEG oder WebP erlaubt.`)
    const upload = pending
    return await inTenant(services, auth, async (tx) => {
      const [existing] = await tx<{ id: string; kind: string }[]>`
        select id, kind from tenant_asset where sha256 = ${upload.sha256}`
      if (existing?.kind === kind) return existing.id
      if (existing) throw new HttpError(409, `Dieses Bild kann nicht als ${what} verwendet werden.`)
      const [ids] = await tx<{ id: string }[]>`select uuid_v7() as id`
      const assetId = (ids as { id: string }).id
      const key = `${auth.tenantId}/assets/${assetId}`
      await tx`
        insert into tenant_asset (id, tenant_id, kind, storage_key, sha256, mime_type, size_bytes, created_by)
        values (${assetId}, ${auth.tenantId}, ${kind}, ${key}, ${upload.sha256}, ${mime},
                ${upload.sizeBytes}, ${auth.userId})`
      await upload.commit(key)
      return assetId
    })
  } finally {
    await pending.discard()
  }
}

const assetParam = z.object({ id: z.uuid('Ungültige ID.') })

export function registerLetterheadRoutes(app: FastifyInstance, services: Services) {
  app.get('/api/v1/settings/letterhead', async (request): Promise<LetterheadSettings> => {
    const auth = requirePermission(request, 'settings.read')
    return inTenant(services, auth, async (tx) => ({
      layout: await loadLetterhead(tx),
      values: (await companyValues(tx)) as Record<string, string | null>,
    }))
  })

  app.put('/api/v1/settings/letterhead', async (request): Promise<LetterheadSettings> => {
    const auth = requirePermission(request, 'settings.write')
    const layout = parse(letterheadRequest, request.body)
    return inTenant(services, auth, async (tx) => {
      if (layout.logo) {
        const [asset] = await tx`select 1 from tenant_asset where id = ${layout.logo.assetId}`
        if (!asset) {
          throw new HttpError(400, 'Die Eingaben sind unvollständig oder ungültig.', {
            logo: 'Das Logo wurde nicht gefunden. Bitte erneut hochladen.',
          })
        }
      }
      await tx`
        insert into letterhead (tenant_id, layout, updated_by)
        values (current_tenant_id(), ${tx.json(layout as never)}, ${auth.userId})
        on conflict (tenant_id) do update set layout = excluded.layout, updated_by = excluded.updated_by`
      return {
        layout: await loadLetterhead(tx),
        values: (await companyValues(tx)) as Record<string, string | null>,
      }
    })
  })

  // Logo upload: raw bytes (application/octet-stream), PNG, JPEG or WebP, at most 2 MB.
  app.post('/api/v1/settings/letterhead/logo', async (request, reply) => {
    const auth = requirePermission(request, 'settings.write')
    const assetId = await receiveImage(request, services, auth, 'logo', 'Logo')
    return reply.status(201).send({ assetId, url: `/api/v1/assets/${assetId}` })
  })

  // Company assets: the logo and attachments for every member. A handwritten signature only for
  // the person who drew it and for people who can see a report, Aufmaßblatt or Lieferschein signed with it
  // (security audit run-1: before, every member could download every signature).
  app.get('/api/v1/assets/:id', async (request, reply) => {
    const auth = requireAuth(request)
    const { id } = parse(assetParam, request.params)
    const asset = await inTenant(services, auth, async (tx) => {
      const [row] = await tx<{ key: string; mime: string; size: string }[]>`
        select a.storage_key as key, a.mime_type as mime, a.size_bytes::text as size
        from tenant_asset a
        where a.id = ${id}
          and (a.kind <> 'signature' or a.created_by = ${auth.userId}
               or exists (select 1 from report_signature s join report r on r.id = s.report_id
                          join project p on p.id = r.project_id
                          where s.image_asset_id = a.id and ${projectVisibility(tx, auth)})
               or exists (select 1 from measurement_sheet m join project p on p.id = m.project_id
                          where a.id in (m.contractor_signature_asset_id, m.client_signature_asset_id)
                            and ${projectVisibility(tx, auth)})
               or ${auth.permissions.has('document.read')} and exists (
                          select 1 from delivery_receipt s join document d on d.id = s.document_id
                          join project p on p.id = d.project_id
                          where s.signature_asset_id = a.id and ${projectVisibility(tx, auth)}))`
      return row
    })
    if (!asset) throw notFound('Das Bild')
    return reply
      .header('content-type', asset.mime)
      .header('content-length', asset.size)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(services.storage.read(asset.key))
  })
}

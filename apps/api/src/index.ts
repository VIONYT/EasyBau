import { type Config, webPushKeys } from '@easybau/config'
import type { Sql } from '@easybau/db'
import {
  type ArchiveStore,
  archiveStoreFromSettings,
  FsObjectStore,
  type ObjectStore,
} from '@easybau/storage'
import cookie from '@fastify/cookie'
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify'
import type { Services } from './context.js'
import { registerEinvoiceRoutes } from './einvoice.js'
import { HttpError, problem, sendProblem } from './http.js'
import { idempotencyHooks } from './idempotency.js'
import { type EinvoiceValidator, kositValidator } from './kosit.js'
import { registerAccountRoutes } from './routes/account.js'
import { registerAuditRoutes } from './routes/audit.js'
import { authHook, mfaEnforcementHook, registerAuthRoutes } from './routes/auth.js'
import { registerCatalogRoutes } from './routes/catalog.js'
import { registerCatalogCsvRoutes } from './routes/catalog-csv.js'
import { registerChangeOrderRoutes } from './routes/change-orders.js'
import { registerContactCsvRoutes } from './routes/contact-csv.js'
import { registerContactRoutes } from './routes/contacts.js'
import { registerDashboardRoutes } from './routes/dashboard.js'
import { registerDeadlineRoutes } from './routes/deadlines.js'
import { registerDefectRoutes } from './routes/defects.js'
import { registerDeliveryNoteRoutes } from './routes/delivery-notes.js'
import { registerDocumentEmailRoutes } from './routes/document-email.js'
import { registerDocumentFinalizeRoutes } from './routes/document-finalize.js'
import { registerDocumentSettingsRoutes } from './routes/document-settings.js'
import { registerDocumentRoutes } from './routes/documents.js'
import { registerDunningRoutes } from './routes/dunning.js'
import { registerEmailRoutes } from './routes/email.js'
import { registerExportRoutes } from './routes/exports.js'
import { registerFileRoutes } from './routes/files.js'
import { registerGaebRoutes } from './routes/gaeb.js'
import { registerIncomingInvoiceRoutes } from './routes/incoming-invoices.js'
import { type MailboxConnector, registerIncomingMailboxRoutes } from './routes/incoming-mailbox.js'
import { registerInvoiceRoutes } from './routes/invoices.js'
import { registerLetterheadRoutes } from './routes/letterhead.js'
import { registerMeasurementRoutes } from './routes/measurements.js'
import { registerNotificationRoutes } from './routes/notifications.js'
import { registerOfferAcceptanceRoutes } from './routes/offer-acceptance.js'
import { registerOfferToolRoutes } from './routes/offer-tools.js'
import { registerOidcRoutes } from './routes/oidc.js'
import { registerOperationsRoutes } from './routes/operations.js'
import { registerPaymentPlanRoutes } from './routes/payment-plan.js'
import { registerPdfRoutes } from './routes/pdf.js'
import { registerPostCalculationRoutes } from './routes/post-calculation.js'
import { registerPrivacyRoutes } from './routes/privacy.js'
import { registerProjectFigureRoutes } from './routes/project-figures.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerReceivableRoutes } from './routes/receivables.js'
import { registerReportBillingRoutes } from './routes/report-billing.js'
import { registerReportRoutes } from './routes/reports.js'
import { registerRetentionRoutes } from './routes/retention.js'
import { registerScheduleRoutes } from './routes/schedule.js'
import { registerSettingsRoutes } from './routes/settings.js'
import { registerSignatureRoutes } from './routes/signatures.js'
import { registerTimeEntryRoutes } from './routes/time-entries.js'
import { registerUserRoutes } from './routes/users.js'
import { registerWebauthnRoutes } from './routes/webauthn.js'
import { FieldCipher } from './security/crypto.js'
import { PasswordHasher, unusablePasswordHashes } from './security/passwords.js'

export { HttpError } from './http.js'
export { PasswordHasher } from './security/passwords.js'
export { reencryptLegacyFields } from './security/reencrypt.js'

export interface ApiDeps {
  config: Pick<Config, 'APP_NAME' | 'APP_VERSION' | 'APP_ROLE' | 'PROFILE'> &
    Partial<
      Pick<
        Config,
        | 'APP_SECRET'
        | 'PASSWORD_PEPPER'
        | 'PASSWORD_PEPPER_PREVIOUS'
        | 'SESSION_TTL_DAYS'
        | 'SESSION_IDLE_HOURS'
        | 'COOKIE_SECURE'
        | 'PUBLIC_URL'
        | 'TRUST_PROXY'
        | 'REQUIRE_ADMIN_MFA'
        | 'STORAGE_DIR'
        | 'UPLOAD_MAX_MB'
        | 'SMTP_HOST'
        | 'SMTP_FROM'
        | 'INCOMING_MAIL_ENABLED'
        | 'PUSH_ENABLED'
        | 'WEATHER_ENABLED'
        | 'WEATHER_URL'
        | 'OIDC_ISSUER'
        | 'OIDC_CLIENT_ID'
        | 'OIDC_CLIENT_SECRET'
        | 'OIDC_NAME'
        | 'OIDC_TRUST_MFA'
        | 'INCOMING_MAIL_INTERVAL_MINUTES'
        | 'KOSIT_URL'
        | 'KOSIT_TIMEOUT_MS'
        | 'ARCHIVE_S3_ENDPOINT'
        | 'ARCHIVE_S3_REGION'
        | 'ARCHIVE_S3_BUCKET'
        | 'ARCHIVE_S3_ACCESS_KEY'
        | 'ARCHIVE_S3_SECRET_KEY'
        | 'ARCHIVE_S3_PATH_STYLE'
        | 'ARCHIVE_RETENTION_MODE'
      >
    >
  /** Returns true when all hard dependencies (database) are reachable. */
  isReady: () => Promise<boolean>
  logger?: FastifyServerOptions['logger']
  /** Runtime database pool (role opc_app). Without it only health and meta routes exist. */
  sql?: Sql
  /** One-time setup code (Ersteinrichtung). Required together with `sql`. */
  setupToken?: string
  /** Object store for uploads; defaults to the file system at STORAGE_DIR. */
  storage?: ObjectStore
  /** Clock for TOTP; injectable for tests. */
  now?: () => number
  /** E-invoice validation; defaults to the KoSIT daemon at KOSIT_URL (none without it). */
  einvoiceValidator?: EinvoiceValidator | null
  /** WORM archive (ADR 0008); defaults to the S3 bucket from ARCHIVE_S3_* (none without it). */
  archive?: ArchiveStore | null
  /** Periodic tasks of the API process: invoice mailboxes and the daily reminders. */
  pollMailboxes?: boolean
  /** Tests: replaces the IMAP connection. */
  mailboxConnector?: MailboxConnector
  /** Tests: replaces the requests to the weather service. */
  weatherFetch?: typeof fetch
  /** Tests: replaces the requests to the OIDC provider. */
  oidcFetch?: typeof fetch
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function buildApi({
  config,
  isReady,
  logger = false,
  sql,
  setupToken,
  storage,
  now = Date.now,
  einvoiceValidator,
  archive,
  pollMailboxes = false,
  mailboxConnector,
  weatherFetch = fetch,
  oidcFetch,
}: ApiDeps): FastifyInstance {
  // Only the configured proxies may set X-Forwarded-* (default: loopback and private networks,
  // i.e. the bundled Caddy); trusting every hop made IP rate limits forgeable (security audit).
  const app = Fastify({
    logger,
    trustProxy: config.TRUST_PROXY ?? 'loopback,linklocal,uniquelocal',
    bodyLimit: 1024 * 1024,
  })

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    if (error instanceof HttpError)
      return sendProblem(reply, error.statusCode, error.message, error.errors)
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500
    if (status >= 500) {
      request.log.error({ err: error }, 'request failed')
      return sendProblem(
        reply,
        500,
        'Es ist ein interner Fehler aufgetreten. Bitte versuchen Sie es später erneut.',
      )
    }
    if (status === 415)
      return sendProblem(
        reply,
        415,
        'Bitte Daten als JSON senden (Content-Type: application/json).',
      )
    if (status === 400)
      return sendProblem(reply, 400, 'Die Anfrage konnte nicht gelesen werden (ungültiges JSON).')
    return sendProblem(reply, status, error.message)
  })

  app.setNotFoundHandler((_request, reply) =>
    reply
      .status(404)
      .type('application/problem+json')
      .send(problem(404, 'Die angeforderte Ressource wurde nicht gefunden.')),
  )

  // Liveness: the process is up. Never touches dependencies.
  app.get('/healthz', { logLevel: 'silent' }, async () => ({ status: 'ok' }))

  // Readiness: dependencies are reachable; used by Docker healthchecks and the proxy.
  app.get('/readyz', { logLevel: 'silent' }, async (_request, reply) => {
    if (await isReady()) return { status: 'ready' }
    return sendProblem(reply, 503, 'Die Datenbank ist derzeit nicht erreichbar.')
  })

  const oidc =
    config.OIDC_ISSUER && config.OIDC_CLIENT_ID && config.OIDC_CLIENT_SECRET
      ? {
          issuer: config.OIDC_ISSUER,
          clientId: config.OIDC_CLIENT_ID,
          clientSecret: config.OIDC_CLIENT_SECRET,
          name: config.OIDC_NAME ?? 'SSO',
          trustMfa: config.OIDC_TRUST_MFA ?? false,
        }
      : null

  app.get('/api/v1/meta', async () => ({
    name: config.APP_NAME,
    version: config.APP_VERSION,
    profile: config.PROFILE,
    role: config.APP_ROLE,
    /** Name of the OIDC provider for the button on the login screen; null = none. */
    oidcName: oidc?.name ?? null,
  }))

  if (!sql) return app
  if (!config.APP_SECRET || !setupToken)
    throw new Error('APP_SECRET and setupToken are required with a database')

  const services: Services = {
    sql,
    cipher: new FieldCipher(config.APP_SECRET),
    passwords: new PasswordHasher({
      pepper: config.PASSWORD_PEPPER,
      previousPepper: config.PASSWORD_PEPPER_PREVIOUS,
    }),
    config: {
      APP_NAME: config.APP_NAME,
      SESSION_TTL_DAYS: config.SESSION_TTL_DAYS ?? 30,
      SESSION_IDLE_HOURS: config.SESSION_IDLE_HOURS ?? 24 * 7,
      COOKIE_SECURE: config.COOKIE_SECURE ?? true,
      PUBLIC_URL: config.PUBLIC_URL,
      REQUIRE_ADMIN_MFA: config.REQUIRE_ADMIN_MFA ?? true,
      UPLOAD_MAX_MB: config.UPLOAD_MAX_MB ?? 50,
      SMTP_ENABLED: Boolean(config.SMTP_HOST && config.SMTP_FROM),
      SMTP_FROM: config.SMTP_FROM,
      INCOMING_MAIL_ENABLED: config.INCOMING_MAIL_ENABLED ?? false,
      PUSH_PUBLIC_KEY: config.PUSH_ENABLED ? webPushKeys(config.APP_SECRET).publicKey : undefined,
      KOSIT_URL: config.KOSIT_URL,
    },
    oidc,
    storage: storage ?? new FsObjectStore(config.STORAGE_DIR ?? '/data/files'),
    einvoiceValidator:
      einvoiceValidator !== undefined
        ? einvoiceValidator
        : config.KOSIT_URL
          ? kositValidator(config.KOSIT_URL, config.KOSIT_TIMEOUT_MS ?? 20000)
          : null,
    archive:
      archive !== undefined
        ? archive
        : config.ARCHIVE_S3_ENDPOINT
          ? archiveStoreFromSettings({
              ARCHIVE_S3_ENDPOINT: config.ARCHIVE_S3_ENDPOINT,
              ARCHIVE_S3_REGION: config.ARCHIVE_S3_REGION ?? 'us-east-1',
              ARCHIVE_S3_BUCKET: config.ARCHIVE_S3_BUCKET ?? 'belegarchiv',
              ARCHIVE_S3_ACCESS_KEY: config.ARCHIVE_S3_ACCESS_KEY,
              ARCHIVE_S3_SECRET_KEY: config.ARCHIVE_S3_SECRET_KEY,
              ARCHIVE_S3_PATH_STYLE: config.ARCHIVE_S3_PATH_STYLE ?? true,
              ARCHIVE_RETENTION_MODE: config.ARCHIVE_RETENTION_MODE ?? 'COMPLIANCE',
            })
          : null,
    setupToken,
    now,
  }

  app.register(cookie)

  // CSRF protection: session cookies are SameSite=Lax; additionally reject cross-site
  // state-changing requests (Fetch Metadata and Origin check). Bodies must be JSON.
  app.addHook('onRequest', async (request, reply) => {
    if (!MUTATING.has(request.method)) return
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      return sendProblem(reply, 403, 'Anfragen von fremden Websites sind nicht erlaubt.')
    }
    const origin = request.headers.origin
    if (origin && origin !== 'null') {
      let host: string | undefined
      try {
        host = new URL(origin).host
      } catch {
        host = undefined
      }
      if (host !== request.headers.host) {
        return sendProblem(reply, 403, 'Anfragen von fremden Websites sind nicht erlaubt.')
      }
    }
  })

  app.addHook('onReady', async () => {
    const stale = await unusablePasswordHashes(services)
    if (stale > 0)
      app.log.warn(
        { logins: stale },
        'Password hashes use a pepper that is not configured (PASSWORD_PEPPER/PASSWORD_PEPPER_PREVIOUS): these logins cannot sign in until their password is reset',
      )
  })
  app.addHook('preHandler', authHook(services))
  app.addHook('preHandler', mfaEnforcementHook(services))
  const idempotency = idempotencyHooks(services)
  app.addHook('preHandler', idempotency.preHandler)
  app.addHook('onSend', idempotency.onSend)

  registerAuthRoutes(app, services)
  registerContactRoutes(app, services)
  registerProjectRoutes(app, services)
  registerFileRoutes(app, services)
  registerDocumentRoutes(app, services)
  registerDocumentFinalizeRoutes(app, services)
  registerInvoiceRoutes(app, services)
  registerLetterheadRoutes(app, services)
  registerPdfRoutes(app, services)
  registerEinvoiceRoutes(app, services)
  registerReceivableRoutes(app, services)
  registerDunningRoutes(app, services)
  registerDocumentEmailRoutes(app, services)
  registerDocumentSettingsRoutes(app, services)
  registerOfferToolRoutes(app, services)
  registerOfferAcceptanceRoutes(app, services)
  registerCatalogCsvRoutes(app, services)
  registerIncomingInvoiceRoutes(app, services)
  registerIncomingMailboxRoutes(app, services, {
    poll: pollMailboxes,
    intervalMinutes: config.INCOMING_MAIL_INTERVAL_MINUTES ?? 5,
    ...(mailboxConnector ? { connector: mailboxConnector } : {}),
  })
  registerAuditRoutes(app, services)
  registerSignatureRoutes(app, services)
  registerMeasurementRoutes(app, services)
  registerReportRoutes(app, services)
  registerReportBillingRoutes(app, services)
  registerDefectRoutes(app, services)
  registerDeadlineRoutes(app, services)
  registerDeliveryNoteRoutes(app, services)
  registerPaymentPlanRoutes(app, services)
  registerTimeEntryRoutes(app, services)
  registerScheduleRoutes(app, services)
  registerGaebRoutes(app, services)
  registerPostCalculationRoutes(app, services)
  registerChangeOrderRoutes(app, services)
  registerAccountRoutes(app, services)
  registerContactCsvRoutes(app, services)
  registerPrivacyRoutes(app, services)
  registerRetentionRoutes(app, services)
  registerProjectFigureRoutes(app, services)
  registerDashboardRoutes(app, services, {
    weatherUrl: config.WEATHER_ENABLED ? (config.WEATHER_URL ?? 'https://api.brightsky.dev') : null,
    fetch: weatherFetch,
  })
  registerNotificationRoutes(app, services, { remind: pollMailboxes })
  registerCatalogRoutes(app, services)
  registerSettingsRoutes(app, services)
  registerEmailRoutes(app, services)
  registerExportRoutes(app, services)
  registerOperationsRoutes(app, services)
  registerUserRoutes(app, services)
  registerWebauthnRoutes(app, services)
  registerOidcRoutes(app, services, oidcFetch)
  return app
}

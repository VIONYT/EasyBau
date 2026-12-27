import { type OidcCallbackResponse, oidcCallbackRequest } from '@easybau/schemas'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import * as client from 'openid-client'
import { publicOrigin, requireAuth, type Services } from '../context.js'
import { HttpError, notFound, parse } from '../http.js'
import {
  audit,
  clearChallengeCookie,
  createChallenge,
  deleteChallenge,
  finishLogin,
  mfaMethodsOf,
  rateLimit,
  requireRecentLogin,
  useChallenge,
} from './auth-common.js'
import { secondFactorNotice } from './security-notices.js'

/**
 * Anmeldung über einen OIDC-Anbieter (ADR 0014): Authorization Code Flow with PKCE, state and
 * nonce. The provider sends the browser back to the app page /anmelden/oidc, which posts the
 * query string here. Only a login linked before under „Sicherheit“ may sign in: the link is the
 * pair (issuer, sub); e-mail addresses of the provider are neither requested nor compared.
 */
export function registerOidcRoutes(
  app: FastifyInstance,
  services: Services,
  /** Tests: replaces the requests to the provider. */
  fetch?: typeof globalThis.fetch,
) {
  const provider = services.oidc
  if (!provider) return
  const { sql } = services

  // As a URL (normalised, e.g. without :443): the provider compares it in both steps.
  const redirectUri = (request: FastifyRequest) =>
    new URL(`${publicOrigin(services, request)}/anmelden/oidc`)

  // Loaded on first use, so the app also starts while the provider is down; kept until restart.
  let configuration: Promise<client.Configuration> | undefined
  const discover = async (request: FastifyRequest) => {
    configuration ??= client.discovery(
      new URL(provider.issuer),
      provider.clientId,
      undefined,
      client.ClientSecretBasic(provider.clientSecret),
      {
        timeout: 10,
        execute: [client.enableNonRepudiationChecks],
        ...(fetch ? { [client.customFetch]: fetch as client.CustomFetch } : {}),
      },
    )
    try {
      return await configuration
    } catch (err) {
      configuration = undefined
      logFailure(request, err)
      throw new HttpError(
        503,
        `${provider.name} ist gerade nicht erreichbar oder falsch eingerichtet. Bitte mit Passwort anmelden.`,
      )
    }
  }

  /** Stores the pending request and returns the address of the provider for the browser. */
  const start = async (
    request: FastifyRequest,
    reply: FastifyReply,
    pending: { purpose: 'oidc_login' } | { purpose: 'oidc_link'; userId: string },
  ) => {
    const config = await discover(request)
    const state = client.randomState()
    const nonce = client.randomNonce()
    const verifier = client.randomPKCECodeVerifier()
    await createChallenge(services, reply, {
      ...pending,
      challenge: JSON.stringify({ state, nonce, verifier }),
    })
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri(request).href,
      scope: 'openid',
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      // A link needs a visible sign-in there: on a shared browser a colleague may still be signed in.
      // max_age makes the provider tell when the person signed in (auth_time).
      ...(pending.purpose === 'oidc_link'
        ? { prompt: 'login' }
        : { max_age: String(services.config.SESSION_TTL_DAYS * 24 * 3600) }),
    })
    return { url: url.href }
  }

  app.post('/api/v1/auth/oidc/login', async (request, reply): Promise<{ url: string }> => {
    await rateLimit(services, `oidc:ip:${request.ip}`, 50)
    return start(request, reply, { purpose: 'oidc_login' })
  })

  app.post('/api/v1/auth/oidc/link', async (request, reply): Promise<{ url: string }> => {
    const auth = requireAuth(request)
    await requireRecentLogin(services, auth.sessionId)
    return start(request, reply, { purpose: 'oidc_link', userId: auth.userId })
  })

  // Back from the provider, for sign-in and link alike (the pending request knows which).
  app.post('/api/v1/auth/oidc/callback', async (request, reply): Promise<OidcCallbackResponse> => {
    const { search } = parse(oidcCallbackRequest, request.body)
    const pending = await useChallenge(services, request, 'oidc_login', 'oidc_link')
    await deleteChallenge(services, pending.id)
    clearChallengeCookie(reply, services)
    const { state, nonce, verifier } = JSON.parse(pending.challenge as string)
    const config = await discover(request)
    const url = redirectUri(request)
    url.search = search
    let claims: client.IDToken
    try {
      const tokens = await client.authorizationCodeGrant(config, url, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      })
      claims = tokens.claims() as client.IDToken
    } catch (err) {
      logFailure(request, err)
      throw new HttpError(401, `Die Anmeldung bei ${provider.name} wurde nicht bestätigt.`)
    }

    if (pending.purpose === 'oidc_link') {
      const { auth } = request
      // The session may have ended or changed while the person was at the provider.
      if (!auth || auth.userId !== pending.userId) {
        throw new HttpError(403, 'Bitte neu anmelden und die Verknüpfung noch einmal starten.')
      }
      await sql`
        insert into oidc_identity (user_id, issuer, subject)
        values (${auth.userId}, ${provider.issuer}, ${claims.sub})
        on conflict (user_id) do update
          set issuer = excluded.issuer, subject = excluded.subject, created_at = now()`.catch(
        (error: { code?: string }) => {
          if (error.code !== '23505') throw error
          throw new HttpError(
            409,
            `Dieses Konto bei ${provider.name} ist schon mit einem anderen Zugang verknüpft.`,
          )
        },
      )
      await audit(services, auth.tenantId, auth.userId, 'oidc_linked')
      await secondFactorNotice(
        services,
        auth.userId,
        `Anmeldung über ${provider.name} eingerichtet`,
        `Ihre Anmeldung wurde mit einem Konto bei ${provider.name} verknüpft; damit kann man sich jetzt auch ohne Passwort anmelden`,
      )
      return { status: 'linked' }
    }

    const [user] = await sql<{ id: string }[]>`
      select u.id from oidc_identity i join app_user u on u.id = i.user_id
      where i.issuer = ${provider.issuer} and i.subject = ${claims.sub} and u.is_active`
    if (!user) {
      throw new HttpError(
        403,
        `Dieses Konto bei ${provider.name} ist mit keinem Zugang verknüpft. Bitte mit Passwort anmelden und es unter „Sicherheit“ verknüpfen.`,
      )
    }
    const methods = provider.trustMfa ? [] : await mfaMethodsOf(services, user.id)
    if (methods.length) {
      await createChallenge(services, reply, { purpose: 'mfa_login', userId: user.id })
      return { status: 'mfa_required', methods }
    }
    return finishLogin(services, request, reply, {
      userId: user.id,
      mfaVerified: provider.trustMfa,
      method: 'oidc',
      // Unknown counts as long ago.
      providerAuthTime: claims.auth_time ?? 0,
    })
  })

  app.delete('/api/v1/auth/oidc/link', async (request, reply) => {
    const auth = requireAuth(request)
    await requireRecentLogin(services, auth.sessionId)
    const removed = await sql`delete from oidc_identity where user_id = ${auth.userId}`
    if (!removed.count) throw notFound('Die Verknüpfung')
    await audit(services, auth.tenantId, auth.userId, 'oidc_unlinked')
    await secondFactorNotice(
      services,
      auth.userId,
      `Anmeldung über ${provider.name} entfernt`,
      `die Verknüpfung Ihrer Anmeldung mit ${provider.name} wurde entfernt`,
    )
    return reply.status(204).send()
  })
}

/**
 * For the operator: codes and fixed messages of the library, never tokens or claims (rule 9). The
 * reason often sits in the cause: a network error (ENOTFOUND, certificate) or invalid_client from the
 * WWW-Authenticate header. Causes without a code can hold parts of the answer and are left out.
 */
function logFailure(request: FastifyRequest, err: unknown) {
  // biome-ignore lint/suspicious/noExplicitAny: error shapes of fetch and the library
  const { code, error, message, cause } = err as any
  const detail = Array.isArray(cause)
    ? cause[0]?.parameters?.error
    : cause?.code && `${cause.code} ${cause.message}`
  request.log.warn({ code, error, reason: message, detail }, 'OIDC request failed')
}

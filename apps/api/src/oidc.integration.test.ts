import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto'
import type { MemberSummary, SecurityOverview } from '@easybau/schemas'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { base32Decode, hotp, totpStep } from './security/crypto.js'
import { Client, createHarness, type Harness } from './testing/harness.js'

const ISSUER = 'https://auth.test/oidc'

/** Minimal OpenID provider behind `fetch`: checks client secret, redirect URL and PKCE like VoidAuth. */
class FakeProvider {
  /** Account signed in at the provider in „the browser“. */
  subject = 'void-anna'
  down = false
  /** Changes the ID token before it is signed, for forged answers. */
  tamper: (claims: Record<string, unknown>) => Record<string, unknown> = (c) => c
  signWithForeignKey = false
  /** When the person signed in at the provider; undefined = the provider does not say. */
  authTime: number | undefined = Math.floor(Date.now() / 1000)
  private readonly key = generateKeyPairSync('rsa', { modulusLength: 2048 })
  private readonly foreign = generateKeyPairSync('rsa', { modulusLength: 2048 })
  private readonly codes = new Map<string, URLSearchParams & { sub?: string }>()

  /** What the browser does: opens the address, signs in, returns with this query string. */
  authorize(address: string): string {
    const url = new URL(address)
    expect(url.href.startsWith(`${ISSUER}/auth?`)).toBe(true)
    const q = url.searchParams
    expect(q.get('client_id')).toBe('easybau')
    expect(q.get('scope')).toBe('openid')
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(new URL(q.get('redirect_uri') as string).pathname).toBe('/anmelden/oidc')
    const code = randomUUID()
    this.codes.set(code, Object.assign(q, { sub: this.subject }))
    return `?${new URLSearchParams({ code, state: q.get('state') as string, iss: ISSUER })}`
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (this.down) throw new TypeError('fetch failed')
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/auth`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        id_token_signing_alg_values_supported: ['RS256'],
        authorization_response_iss_parameter_supported: true,
      })
    }
    if (url === `${ISSUER}/jwks`) {
      const jwk = this.key.publicKey.export({ format: 'jwk' })
      return Response.json({ keys: [{ ...jwk, kid: 'k1', use: 'sig', alg: 'RS256' }] })
    }
    if (url === `${ISSUER}/token`) return this.token(init as RequestInit)
    return new Response(null, { status: 404 })
  }) as typeof fetch

  private token(init: RequestInit): Response {
    const body = new URLSearchParams(String(init.body))
    const [user, secret] = Buffer.from(
      (new Headers(init.headers).get('authorization') ?? '').replace('Basic ', ''),
      'base64',
    )
      .toString()
      .split(':')
      .map((v) => decodeURIComponent(v))
    const request = this.codes.get(body.get('code') as string)
    this.codes.delete(body.get('code') as string)
    const challenge = createHash('sha256')
      .update(body.get('code_verifier') ?? '')
      .digest('base64url')
    if (user !== 'easybau' || secret !== 'geheim+geheim')
      return Response.json({ error: 'invalid_client' }, { status: 401 })
    if (
      !request ||
      request.get('redirect_uri') !== body.get('redirect_uri') ||
      request.get('code_challenge') !== challenge
    )
      return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const now = Math.floor(Date.now() / 1000)
    const claims = this.tamper({
      iss: ISSUER,
      aud: 'easybau',
      sub: request.sub,
      nonce: request.get('nonce'),
      iat: now,
      exp: now + 300,
      ...(request.has('max_age') && this.authTime ? { auth_time: this.authTime } : {}),
    })
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const data = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`
    const key = (this.signWithForeignKey ? this.foreign : this.key).privateKey
    const signature = createSign('sha256').update(data).sign(key, 'base64url')
    return Response.json({
      access_token: 'unused',
      token_type: 'Bearer',
      id_token: `${data}.${signature}`,
    })
  }
}

const COMPANY = { name: 'SSO Bau GmbH' }
const ADMIN = {
  email: 'chef@example.test',
  password: 'ein-sehr-langes-passwort',
  displayName: 'Chef',
}
const ANNA = { email: 'anna@example.test', password: 'anna-langes-passwort-1' }

/** Company with an admin (TOTP as second factor) and the team member Anna. */
async function company(h: Harness) {
  const admin = new Client(h.app)
  const created = await admin.post('/api/v1/setup', {
    setupToken: h.setupToken,
    company: COMPANY,
    admin: ADMIN,
  })
  expect(created.statusCode, created.body).toBe(201)
  const secret = (await admin.post('/api/v1/auth/totp/setup')).json().secret as string
  const code = () => hotp(base32Decode(secret), totpStep(h.clock.now))
  expect((await admin.post('/api/v1/auth/totp/enable', { code: code() })).statusCode).toBe(204)
  const invite = await admin.post('/api/v1/invitations', {
    email: ANNA.email,
    roleKey: 'team_member',
  })
  const anna = new Client(h.app)
  const accepted = await anna.post('/api/v1/invitations/accept', {
    token: new URL(invite.json().acceptUrl).hash.slice(1),
    displayName: 'Anna',
    password: ANNA.password,
  })
  expect(accepted.statusCode, accepted.body).toBe(200)
  return { admin, anna, code }
}

describe.skipIf(!process.env.DATABASE_URL)('Anmeldung über OIDC (integration)', () => {
  const provider = new FakeProvider()
  let h: Harness
  let admin: Client
  let anna: Client
  let code: () => string

  /** Start and return in the same browser; `purpose` login or link. */
  const roundTrip = async (client: Client, purpose: 'login' | 'link' = 'login') => {
    const start = await client.post(`/api/v1/auth/oidc/${purpose}`)
    expect(start.statusCode, start.body).toBe(200)
    return client.post('/api/v1/auth/oidc/callback', {
      search: provider.authorize(start.json().url),
    })
  }
  const overview = async (client: Client) =>
    (await client.get('/api/v1/auth/security')).json() as SecurityOverview

  beforeAll(async () => {
    h = await createHarness({ oidc: { fetch: provider.fetch } })
    ;({ admin, anna, code } = await company(h))
  })
  afterAll(async () => {
    await h?.close()
  })

  it('says so while the provider is down and works again afterwards', async () => {
    expect((await new Client(h.app).get('/api/v1/meta')).json().oidcName).toBe('VoidAuth')
    provider.down = true
    const failed = await new Client(h.app).post('/api/v1/auth/oidc/login')
    expect(failed.statusCode).toBe(503)
    expect(failed.json().detail).toMatch(/VoidAuth ist gerade nicht erreichbar/)
    provider.down = false
    expect((await new Client(h.app).post('/api/v1/auth/oidc/login')).statusCode).toBe(200)
  })

  it('refuses an account that nobody linked and creates no login', async () => {
    const before = await h.adminSql`select 1 from app_user`
    const res = await roundTrip(new Client(h.app))
    expect(res.statusCode).toBe(403)
    expect(res.json().detail).toMatch(/mit keinem Zugang verknüpft/)
    expect(await h.adminSql`select 1 from app_user`).toHaveLength(before.length)
  })

  it('links only a signed-in person after a recent sign-in', async () => {
    expect((await new Client(h.app).post('/api/v1/auth/oidc/link')).statusCode).toBe(401)
    expect((await overview(anna)).oidc).toEqual({ name: 'VoidAuth', linkedAt: null })
    await h.adminSql`update user_session set created_at = created_at - interval '1 hour'`
    expect((await anna.post('/api/v1/auth/oidc/link')).statusCode).toBe(403)
    await h.adminSql`update user_session set created_at = created_at + interval '1 hour'`

    // Whoever is still signed in at the provider in a shared browser must not be linked silently.
    const { url } = (await anna.post('/api/v1/auth/oidc/link')).json()
    expect(new URL(url).searchParams.get('prompt')).toBe('login')
    const res = await roundTrip(anna, 'link')
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual({ status: 'linked' })
    expect((await overview(anna)).oidc?.linkedAt).toMatch(/Z$/)
    const members = (await admin.get('/api/v1/users')).json() as MemberSummary[]
    expect(members.map((m) => [m.displayName, m.oidcLinked])).toEqual([
      ['Anna', true],
      ['Chef', false],
    ])
  })

  it('signs the linked person in without password', async () => {
    const browser = new Client(h.app)
    const res = await roundTrip(browser)
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toMatchObject({ status: 'ok', me: { user: { email: ANNA.email } } })
    expect((await browser.get('/api/v1/auth/me')).statusCode).toBe(200)
    const [entry] = await h.adminSql`select 1 from audit_event where action = 'login:oidc'`
    expect(entry).toBeDefined()
  })

  it('does not take a silent single sign-on for a fresh sign-in', async () => {
    const now = Math.floor(Date.now() / 1000)
    for (const [authTime, status] of [
      [now - 60, 200],
      [now - 3600, 403],
      [undefined, 403],
    ] as const) {
      provider.authTime = authTime
      const browser = new Client(h.app)
      expect((await roundTrip(browser)).statusCode).toBe(200)
      // e.g. somebody at a forgotten browser wants to add an own passkey
      const res = await browser.post('/api/v1/auth/webauthn/register/options')
      expect(res.statusCode, String(authTime)).toBe(status)
    }
    provider.authTime = now
  })

  it('links one provider account to one login only', async () => {
    const res = await roundTrip(admin, 'link')
    expect(res.statusCode).toBe(409)
    expect((await overview(admin)).oidc?.linkedAt).toBeNull()
  })

  it('still asks for the own second factor', async () => {
    provider.subject = 'void-chef'
    expect((await roundTrip(admin, 'link')).statusCode).toBe(200)
    const browser = new Client(h.app)
    const res = await roundTrip(browser)
    expect(res.json()).toEqual({ status: 'mfa_required', methods: ['totp'] })
    expect((await browser.get('/api/v1/auth/me')).statusCode).toBe(401)
    h.clock.now += 60_000
    const second = await browser.post('/api/v1/auth/login/totp', { code: code() })
    expect(second.json()).toMatchObject({ status: 'ok', me: { user: { email: ADMIN.email } } })
  })

  it('accepts an answer once and only in the browser that asked for it', async () => {
    provider.subject = 'void-anna'
    const browser = new Client(h.app)
    const start = await browser.post('/api/v1/auth/oidc/login')
    const search = provider.authorize(start.json().url)
    // Another browser without the pending request, and one with a request of its own (state).
    const other = new Client(h.app)
    expect((await other.post('/api/v1/auth/oidc/callback', { search })).statusCode).toBe(401)
    await other.post('/api/v1/auth/oidc/login')
    expect((await other.post('/api/v1/auth/oidc/callback', { search })).statusCode).toBe(401)
    expect((await browser.post('/api/v1/auth/oidc/callback', { search })).statusCode).toBe(200)
    expect((await browser.post('/api/v1/auth/oidc/callback', { search })).statusCode).toBe(401)
    // Cancelled at the provider.
    const { url } = (await browser.post('/api/v1/auth/oidc/login')).json()
    const state = new URL(url).searchParams.get('state')
    const cancelled = await browser.post('/api/v1/auth/oidc/callback', {
      search: `?error=access_denied&state=${state}&iss=${encodeURIComponent(ISSUER)}`,
    })
    expect(cancelled.statusCode).toBe(401)
  })

  it('refuses forged ID tokens', async () => {
    for (const change of [
      { aud: 'andere-app' },
      { iss: 'https://evil.test' },
      { nonce: 'alt' },
      { exp: Math.floor(Date.now() / 1000) - 3600 },
      { sub: undefined },
    ]) {
      provider.tamper = (claims) => ({ ...claims, ...change })
      const res = await roundTrip(new Client(h.app))
      expect(res.statusCode, JSON.stringify(change)).toBe(401)
    }
    provider.tamper = (claims) => claims
    provider.signWithForeignKey = true
    expect((await roundTrip(new Client(h.app))).statusCode).toBe(401)
    provider.signWithForeignKey = false
    expect((await roundTrip(new Client(h.app))).statusCode).toBe(200)
  })

  it('does not link when somebody else signed in meanwhile', async () => {
    provider.subject = 'void-neu'
    const browser = new Client(h.app)
    await browser.post('/api/v1/auth/login', ANNA)
    const start = await browser.post('/api/v1/auth/oidc/link')
    const search = provider.authorize(start.json().url)
    await h.adminSql`
      update user_session set user_id = (select id from app_user where email = ${ADMIN.email})
      where id = (select id from user_session order by created_at desc limit 1)`
    expect((await browser.post('/api/v1/auth/oidc/callback', { search })).statusCode).toBe(403)
    expect(await h.adminSql`select 1 from oidc_identity where subject = 'void-neu'`).toHaveLength(0)
    provider.subject = 'void-anna'
  })

  it('shows the link in the Auskunft, removes it on request and with the 2FA reset', async () => {
    const report = (await anna.get('/api/v1/auth/privacy-report')).json()
    expect(report['Anmeldung über OIDC-Anbieter']).toMatchObject([
      { Anbieter: ISSUER, 'Kennung beim Anbieter': 'void-anna' },
    ])
    expect((await anna.delete('/api/v1/auth/oidc/link')).statusCode).toBe(204)
    expect((await anna.delete('/api/v1/auth/oidc/link')).statusCode).toBe(404)
    expect((await roundTrip(new Client(h.app))).statusCode).toBe(403)

    expect((await roundTrip(anna, 'link')).statusCode).toBe(200)
    const [user] = await h.adminSql<{ id: string }[]>`
      select id from app_user where email = ${ANNA.email}`
    expect((await admin.post(`/api/v1/users/${user?.id}/reset-mfa`)).statusCode).toBe(204)
    expect((await roundTrip(new Client(h.app))).statusCode).toBe(403)

    // Removed from the company: nothing of the link stays.
    const again = new Client(h.app)
    await again.post('/api/v1/auth/login', ANNA)
    expect((await roundTrip(again, 'link')).statusCode).toBe(200)
    expect((await admin.delete(`/api/v1/users/${user?.id}`)).statusCode).toBe(204)
    expect(
      await h.adminSql`select 1 from oidc_identity where user_id = ${user?.id as string}`,
    ).toHaveLength(0)
  })
})

describe.skipIf(!process.env.DATABASE_URL)('OIDC mit OIDC_TRUST_MFA (integration)', () => {
  it('skips the own second factor, but admins still need to have one', async () => {
    const provider = new FakeProvider()
    const h = await createHarness({ oidc: { fetch: provider.fetch, trustMfa: true } })
    try {
      const { admin, anna } = await company(h)
      const link = (await admin.post('/api/v1/auth/oidc/link')).json()
      await admin.post('/api/v1/auth/oidc/callback', { search: provider.authorize(link.url) })
      const browser = new Client(h.app)
      const login = (await browser.post('/api/v1/auth/oidc/login')).json()
      const search = provider.authorize(login.url)
      const res = await browser.post('/api/v1/auth/oidc/callback', { search })
      expect(res.json()).toMatchObject({ status: 'ok', me: { twoFactorSetupRequired: false } })

      // The password still works beside the provider, so an admin without own factor must set one up.
      await h.adminSql`update app_user set totp_enabled_at = null, totp_secret_enc = null`
      expect((await browser.get('/api/v1/auth/me')).json().twoFactorSetupRequired).toBe(true)
      expect((await browser.get('/api/v1/users')).statusCode).toBe(403)
      expect((await anna.get('/api/v1/auth/me')).statusCode).toBe(200)
    } finally {
      await h.close()
    }
  })
})

describe.skipIf(!process.env.DATABASE_URL)('ohne OIDC (integration)', () => {
  it('offers nothing', async () => {
    const h = await createHarness()
    try {
      const client = new Client(h.app)
      expect((await client.get('/api/v1/meta')).json().oidcName).toBeNull()
      expect((await client.post('/api/v1/auth/oidc/login')).statusCode).toBe(404)
    } finally {
      await h.close()
    }
  })
})

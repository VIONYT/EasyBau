import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { webPushKeys } from '@easybau/config'
import { createTenant, openTestDb, type TestDb, testDatabaseUrl } from '@easybau/db/test-support'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dispatchPush } from './push.js'

/** The browser's side of RFC 8291: decrypts what the push service delivers. */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): unknown {
  const salt = body.subarray(0, 16)
  const asPublic = body.subarray(21, 21 + body.readUInt8(20))
  const ikm = hkdfSync(
    'sha256',
    ua.computeSecret(asPublic),
    auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]),
    32,
  )
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
  const data = body.subarray(21 + asPublic.length)
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()])
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString())
}

describe.skipIf(!testDatabaseUrl)('Push-Benachrichtigungen (integration)', () => {
  let db: TestDb
  beforeAll(async () => {
    db = await openTestDb({ isolated: true })
  })
  afterAll(async () => {
    await db?.close()
  })

  it('pushes chosen kinds once, encrypted, and drops subscriptions the browser gave up', async () => {
    const tenant = await createTenant(db, 'Push')
    const other = await createTenant(db, 'Andere')
    const ua = createECDH('prime256v1')
    ua.generateKeys()
    const auth = randomBytes(16)
    const endpoint = 'https://fcm.googleapis.com/fcm/send/geraet-1'
    const [session] = await db.admin<[{ id: string }]>`
      insert into user_session (user_id, token_hash, active_tenant_id, expires_at)
      values (${tenant.userId}, ${randomBytes(32)}, ${tenant.tenantId}, now() + interval '1 day')
      returning id`
    await tenant.run(async (tx) => {
      await tx`update membership set notify_push = '{report_signed}' where user_id = ${tenant.userId}`
      await tx`insert into push_subscription (tenant_id, user_id, session_id, endpoint, p256dh, auth)
        values (${tenant.tenantId}, ${tenant.userId}, ${session.id}, ${endpoint}, ${ua.getPublicKey('base64url')},
                ${auth.toString('base64url')})`
      await tx`insert into notification (tenant_id, user_id, kind, ref_id, title, body, route, created_at)
        values (${tenant.tenantId}, ${tenant.userId}, 'report_signed', uuid_v7(), 'Bericht unterschrieben', 'Bad', '/berichte/1', now()),
               (${tenant.tenantId}, ${tenant.userId}, 'invoice_overdue', uuid_v7(), 'Nicht gewählt', null, '/', now()),
               (${tenant.tenantId}, ${tenant.userId}, 'report_signed', uuid_v7(), 'Zu alt', null, '/', now() - interval '2 days')`
    })
    // RLS: the other company sees no subscription.
    expect(await other.run((tx) => tx`select id from push_subscription`)).toHaveLength(0)

    const calls: { url: string; init: RequestInit }[] = []
    let status = 201
    const send = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(null, { status })
    }) as unknown as typeof fetch
    const keys = webPushKeys('x'.repeat(32))
    const log = { warn: () => undefined }
    expect(await dispatchPush(db.app, keys, 'https://bau.example', log, send)).toBe(1)
    expect(calls).toHaveLength(1)
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(calls[0]?.url).toBe(endpoint)
    expect(headers['Content-Encoding']).toBe('aes128gcm')
    expect(headers.Authorization).toMatch(new RegExp(`^vapid t=.+, k=${keys.publicKey}$`))
    expect(decrypt(Buffer.from(calls[0]?.init.body as Uint8Array), ua, auth)).toEqual({
      title: 'Bericht unterschrieben',
      body: 'Bad',
      route: '/berichte/1',
    })
    // Each notification is looked at once.
    expect(await dispatchPush(db.app, keys, 'https://bau.example', log, send)).toBe(0)
    expect(calls).toHaveLength(1)

    // An expired login gets nothing on its device.
    const another = (title: string) =>
      tenant.run(
        (tx) => tx`insert into notification (tenant_id, user_id, kind, ref_id, title, route)
          values (${tenant.tenantId}, ${tenant.userId}, 'report_signed', uuid_v7(), ${title}, '/')`,
      )
    await db.admin`update user_session set expires_at = now() - interval '1 minute' where id = ${session.id}`
    await another('Abgelaufen')
    expect(await dispatchPush(db.app, keys, 'https://bau.example', log, send)).toBe(0)
    expect(calls).toHaveLength(1)
    await db.admin`update user_session set expires_at = now() + interval '1 day' where id = ${session.id}`

    // 410 Gone: the browser unsubscribed – the row is removed.
    status = 410
    await another('Noch einer')
    expect(await dispatchPush(db.app, keys, 'https://bau.example', log, send)).toBe(0)
    expect(await tenant.run((tx) => tx`select id from push_subscription`)).toHaveLength(0)
  })
})

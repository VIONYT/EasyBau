import { createECDH, createPublicKey, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { encryptPush, isPushEndpoint, vapidAuthorization, webPushKeys } from './web-push.js'

describe('Web Push', () => {
  it('encrypts like the example in RFC 8291 section 5', () => {
    const serverKey = createECDH('prime256v1')
    serverKey.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'))
    const body = encryptPush(
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), serverKey },
    )
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })

  it('derives a stable key pair and signs the VAPID token with it', () => {
    const keys = webPushKeys('x'.repeat(32))
    expect(webPushKeys('x'.repeat(32))).toEqual(keys)
    expect(webPushKeys('y'.repeat(32)).publicKey).not.toBe(keys.publicKey)
    const header = vapidAuthorization(
      'https://fcm.googleapis.com/fcm/send/abc',
      keys,
      'https://bau.example',
      Date.UTC(2026, 11, 8),
    )
    const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/) ?? []
    expect(k).toBe(keys.publicKey)
    const [h, p, s] = (token as string).split('.')
    expect(JSON.parse(Buffer.from(p as string, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: Date.UTC(2026, 11, 8) / 1000 + 12 * 3600,
      sub: 'https://bau.example',
    })
    const point = Buffer.from(keys.publicKey, 'base64url')
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${h}.${p}`),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(s as string, 'base64url'),
      ),
    ).toBe(true)
  })

  it('only accepts the push services of the browser vendors', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true)
    expect(isPushEndpoint('https://web.push.apple.com/QG')).toBe(true)
    expect(isPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=1')).toBe(true)
    expect(isPushEndpoint('http://fcm.googleapis.com/x')).toBe(false)
    expect(isPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false)
    expect(isPushEndpoint('https://db.internal/x')).toBe(false)
    expect(isPushEndpoint('https://push.apple.com.evil.example/x')).toBe(false)
    expect(isPushEndpoint('kein url')).toBe(false)
  })
})

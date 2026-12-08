import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  type ECDH,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'

/**
 * Web Push (RFC 8030/8291/8292) without a library: the VAPID key pair is derived from APP_SECRET,
 * so operators configure nothing but PUSH_ENABLED. Payloads are encrypted for the browser
 * (aes128gcm); the push service of the browser vendor only sees ciphertext.
 */
export interface WebPushKeys {
  /** Uncompressed P-256 point, base64url – the browser's `applicationServerKey`. */
  publicKey: string
  privateKey: string
}

export function webPushKeys(appSecret: string): WebPushKeys {
  const d = Buffer.from(hkdfSync('sha256', appSecret, '', 'easybau-web-push-vapid', 32))
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(d)
  return { publicKey: ecdh.getPublicKey('base64url'), privateKey: d.toString('base64url') }
}

/** Push services of the browser vendors; no other host is ever contacted (no SSRF). */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
]

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((h) => h.test(url.hostname))
  } catch {
    return false
  }
}

/** `Authorization` header (VAPID, RFC 8292), valid 12 hours. */
export function vapidAuthorization(
  endpoint: string,
  keys: WebPushKeys,
  subject: string,
  now = Date.now(),
): string {
  const point = Buffer.from(keys.publicKey, 'base64url')
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: keys.privateKey,
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33, 65).toString('base64url'),
    },
  })
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: subject,
  })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${keys.publicKey}`
}

/** Encrypts one message for a subscription (RFC 8291, single aes128gcm record). */
export function encryptPush(
  payload: Buffer,
  subscription: { p256dh: string; auth: string },
  /** Tests only: fixed salt and sender key (RFC 8291 example). */
  fixed?: { salt: Buffer; serverKey: ECDH },
): Buffer {
  const salt = fixed?.salt ?? randomBytes(16)
  const serverKey = fixed?.serverKey ?? createECDH('prime256v1')
  if (!fixed) serverKey.generateKeys()
  const uaPublic = Buffer.from(subscription.p256dh, 'base64url')
  const asPublic = serverKey.getPublicKey()
  const secret = serverKey.computeSecret(uaPublic)
  const ikm = Buffer.from(
    hkdfSync(
      'sha256',
      secret,
      Buffer.from(subscription.auth, 'base64url'),
      Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]),
      32,
    ),
  )
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  // 0x02 marks the last (and only) record.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([payload, Buffer.from([2])])),
    cipher.final(),
  ])
  const header = Buffer.alloc(21)
  salt.copy(header, 0)
  header.writeUInt32BE(4096, 16)
  header.writeUInt8(asPublic.length, 20)
  return Buffer.concat([header, asPublic, body, cipher.getAuthTag()])
}

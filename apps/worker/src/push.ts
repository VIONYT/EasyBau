import { encryptPush, vapidAuthorization, type WebPushKeys } from '@easybau/config'
import type { Sql } from '@easybau/db'
import type { Logger } from 'pino'

interface PushMessage {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  title: string
  body: string | null
  route: string
}

/**
 * Push-Benachrichtigungen (Web Push): sends new notifications once, best effort – no retries, a
 * missed push is still in the app. Subscriptions the push service no longer knows are removed.
 * Returns the number of messages accepted.
 */
export async function dispatchPush(
  sql: Sql,
  keys: WebPushKeys,
  subject: string,
  logger: Pick<Logger, 'warn'>,
  send: typeof fetch = fetch,
  limit = 50,
): Promise<number> {
  const messages = await sql<PushMessage[]>`select * from claim_push_messages(${limit})`
  let sent = 0
  for (const m of messages) {
    // Push services accept about 4 KB; titles and bodies are short, the body is cut to be safe.
    const payload = Buffer.from(
      JSON.stringify({ title: m.title, body: m.body?.slice(0, 1000) ?? null, route: m.route }),
    )
    try {
      const res = await send(m.endpoint, {
        method: 'POST',
        headers: {
          Authorization: vapidAuthorization(m.endpoint, keys, subject),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
        },
        body: new Uint8Array(encryptPush(payload, m)),
        // The endpoint was checked when subscribing; a redirect could lead anywhere.
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
      if (res.status === 404 || res.status === 410) {
        await sql`select drop_push_subscription(${m.id})`
      } else if (res.ok) {
        sent++
      } else {
        logger.warn({ status: res.status, host: new URL(m.endpoint).host }, 'push rejected')
      }
    } catch (err) {
      logger.warn({ err, host: new URL(m.endpoint).host }, 'push failed')
    }
  }
  return sent
}

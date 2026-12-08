/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core'
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { OfflineDb } from './offline/db'
import {
  BACKGROUND_SYNC_TAG,
  exclusive,
  type FlushResult,
  flushOutbox,
  sendEntry,
  storedOwner,
} from './offline/outbox'

/**
 * Service worker (ADR 0010): the app shell for offline use and – where the browser supports
 * Background Sync – sending the outbox while the app is closed. API answers are never cached
 * here; the app keeps its site data itself (src/offline).
 */

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[]
}

/** Background Sync (not in the TypeScript DOM/WebWorker types). */
interface SyncEvent extends ExtendableEvent {
  readonly tag: string
  readonly lastChance: boolean
}

// registerType „autoUpdate“: a new version takes over at once.
self.skipWaiting()
clientsClaim()

precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/healthz/, /^\/readyz/],
  }),
)

/**
 * Sends the outbox of the signed-in account (the one the app stored; none after logout). An
 * interruption (still offline, server busy) rejects, so the browser tries again later.
 */
async function backgroundFlush(): Promise<void> {
  const db = new OfflineDb()
  let result: FlushResult | null = null
  try {
    result = await exclusive(async () => {
      const owner = await storedOwner(db)
      return owner ? flushOutbox(db, owner, sendEntry) : null
    })
  } finally {
    db.close()
  }
  if (result?.sent || result?.failed) {
    for (const client of await self.clients.matchAll({ type: 'window' })) {
      client.postMessage({ type: 'outbox-synced' })
    }
  }
  if (result?.interrupted) throw new Error('outbox: still offline, retry later')
}

self.addEventListener('sync', (event) => {
  const sync = event as SyncEvent
  if (sync.tag === BACKGROUND_SYNC_TAG) sync.waitUntil(backgroundFlush())
})

/** Push-Benachrichtigungen: the worker sends `{ title, body, route }`, encrypted for this device. */
self.addEventListener('push', (event) => {
  const data = (event.data?.json() ?? {}) as {
    title?: string
    body?: string | null
    route?: string
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'EasyBau', {
      ...(data.body ? { body: data.body } : {}),
      icon: '/icon-192.png',
      data: { route: data.route ?? '/benachrichtigungen' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const route = (event.notification.data as { route?: string } | null)?.route ?? '/'
  // Only paths of this app (never a foreign address from a payload).
  const target = new URL(
    route.startsWith('/') && !route.startsWith('//') ? route : '/',
    self.location.origin,
  )
  // `/\\host` resolves to another origin; such a link opens the start page.
  const url = target.origin === self.location.origin ? target : new URL('/', self.location.origin)
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows[0]
      if (open) {
        await open.focus()
        await open.navigate(url.href)
      } else {
        await self.clients.openWindow(url.href)
      }
    })(),
  )
})

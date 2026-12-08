import { api } from './api'

/** Push-Benachrichtigungen on this device (Web Push via the service worker). */
export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

async function subscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

export const pushActive = async () => Boolean(await subscription())

/** Asks for permission, subscribes with the server's key and registers the device. */
export async function enablePush(key: string): Promise<void> {
  // No service worker (development server, private mode in some browsers): no push.
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) throw new Error('unsupported')
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('denied')
  const sub = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0),
    ),
  })
  await api('POST', '/api/v1/push/subscriptions', sub.toJSON())
}

/** After a login: the server binds push to the session, so an allowed device registers again. */
export async function registerPush(): Promise<void> {
  const sub = await subscription()
  if (sub) await api('POST', '/api/v1/push/subscriptions', sub.toJSON())
}

/** Turns push off on this device (also on logout, so the next person gets nothing). */
export async function disablePush(): Promise<void> {
  const sub = await subscription()
  if (!sub) return
  await api('DELETE', `/api/v1/push/subscriptions?endpoint=${encodeURIComponent(sub.endpoint)}`)
  await sub.unsubscribe()
}

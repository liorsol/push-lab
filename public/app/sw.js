import { handleClick, handlePush } from './sw-core.js'
import { addReceived, kvGet } from './db.js'

// only PWA windows: an open /admin tab must not be messaged or navigated away
async function appWindows() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return all.filter((c) => new URL(c.url).pathname.startsWith('/app/'))
}

async function post(message) {
  for (const c of await appWindows()) c.postMessage(message)
}

async function report(event) {
  // an unreadable push carries no install ID
  const installId = event.installId ?? (await kvGet('installId'))
  await fetch('/api/app/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...event, installId }),
    keepalive: true,
  })
}

async function openUrl(path) {
  const [win] = await appWindows()
  if (win) {
    try {
      await win.focus()
      await win.navigate(path)
      return
    } catch {
      // navigate() rejects for a window this worker does not control
    }
  }
  await self.clients.openWindow(path)
}

const replacesByTag = 'renotify' in Notification.prototype
const deps = {
  // Safari sets `tag` but does not replace by it, and has no `renotify` (webkit.org/b/258922)
  replacesByTag,
  // WebKit's Notification::close() silently does nothing for about the first 30 seconds
  closeMinAge: replacesByTag ? 0 : 30000,
  report,
  openUrl,
  setBadge: (n) => self.navigator.setAppBadge?.(n),
  saveReceived: async (entry) => {
    await addReceived(entry)
    await post({ type: 'received' })
  },
  playSound: (n) => post({ type: 'sound', n }),
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data.json()
  } catch {}
  event.waitUntil(handlePush(self.registration, payload, deps))
})

self.addEventListener('notificationclick', (event) => {
  event.waitUntil(handleClick(event.notification, event.action, deps))
})

self.addEventListener('notificationclose', (event) => {
  const { id, installId, rev } = event.notification.data || {}
  event.waitUntil(report({ installId, messageId: id, rev, kind: 'closed' }).catch(() => {}))
})

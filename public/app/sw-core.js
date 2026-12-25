const ICON = '/app/icons/icon-192.png'
const BADGE = '/app/icons/badge-96.png'
const KINDS = { show: 'shown', edit: 'edited', delete: 'deleted' }
const PASSED = ['image', 'silent', 'actions', 'requireInteraction', 'renotify']

// swallows sync throws and rejections: a helper must never cost us the notification
const safe = async (fn) => {
  try {
    await fn()
  } catch {}
}

// returns how many are younger than minAge, which close() leaves on screen without an error
async function closeMatches(reg, id, minAge = 0) {
  let left = 0
  await safe(async () => {
    for (const n of await reg.getNotifications()) {
      if (n.data?.id ? n.data.id !== id : n.tag !== id) continue
      if (Date.now() - n.data?.at < minAge) left++
      await safe(() => n.close())
    }
  })
  return left
}

// tries each [title, options] until one shows; returns the first error
async function show(reg, ...attempts) {
  let error
  for (const [title, options] of attempts) {
    try {
      await reg.showNotification(title, options)
      break
    } catch (e) {
      error ??= e
    }
  }
  return error
}

export async function handlePush(reg, payload, { report, setBadge, saveReceived, playSound, replacesByTag, closeMinAge }) {
  const { op, mode, id, installId, rev, title, body, options = {} } = payload || {}
  const ids = { installId, messageId: id, rev }
  const fail = (e) => safe(() => report({ ...ids, kind: 'error', detail: String(e?.message ?? e).slice(0, 200) }))
  const generic = ['Push lab', { body: 'A notification arrived', icon: ICON }]

  if (!Object.hasOwn(KINDS, op) || !id) {
    await show(reg, generic)
    return fail('unreadable payload')
  }

  // where the tag replaces, closing first would make every edit alert as if it were new
  const left = op === 'delete' || (op === 'edit' && !replacesByTag) ? await closeMatches(reg, id, closeMinAge) : 0

  let error
  const data = { id, installId, rev, url: options?.url, at: Date.now() }
  const base = { tag: id, data, icon: ICON, badge: BADGE }
  if (op !== 'delete') {
    const extra = Object.fromEntries(PASSED.filter((k) => options?.[k] !== undefined).map((k) => [k, options[k]]))
    if (options?.appSound != null) extra.silent = true
    error = await show(reg, [title, { body, ...base, ...extra }], [title, { body, tag: id, data }], generic)
  } else if (mode !== 'quiet') {
    error = await show(reg, ['Message withdrawn', { ...base, silent: true }], ['Message withdrawn', { tag: id, data }], generic)
  }

  await Promise.all([
    error ? fail(error) : safe(() => report({ ...ids, kind: KINDS[op], ...(left && { detail: `${left} old ${left > 1 ? 'copies' : 'copy'} too new to close` }) })),
    safe(() => saveReceived({ id, rev, op, title, body, at: Date.now() })),
    op !== 'delete' && options?.badge != null && safe(() => setBadge(options.badge)),
    op !== 'delete' && options?.appSound != null && safe(() => playSound(options.appSound)),
  ])
}

function samePath(url) {
  const base = 'https://x.invalid'
  if (typeof url === 'string' && url.startsWith('/')) {
    try {
      const u = new URL(url, base)
      if (u.origin === base && !u.pathname.startsWith('//')) return u.pathname + u.search + u.hash
    } catch {}
  }
  return '/app/'
}

export async function handleClick(notification, action, { report, openUrl }) {
  notification.close()
  const { id, installId, rev, url } = notification.data || {}
  // openUrl starts first: opening a window needs the tap's activation, which a slow report would use up
  await Promise.all([
    safe(() => openUrl(samePath(url))),
    safe(() => report({ installId, messageId: id, rev, kind: 'clicked', ...(action && { detail: action }) })),
  ])
}

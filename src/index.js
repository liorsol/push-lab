import { handleCallback, logout, protect } from './auth-client.js'
import { EXPERIMENTS } from './experiments.js'
import { sendPush } from './push/send.js'
import * as store from './store.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// same limit as push/send.js, checked here so that a batch is refused before its first send
const MAX_PAYLOAD = 3000

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const noContent = () => new Response(null, { status: 204 })
const bad = () => json(400, { error: 'bad_request' })
const notFound = () => json(404, { error: 'not_found' })
const readBody = async (request) => {
  const body = await request.json().catch(() => null)
  return body && typeof body === 'object' ? body : {}
}

const isUuid = (v) => typeof v === 'string' && UUID.test(v)
const isText = (v, min, max) => typeof v === 'string' && [...v].length >= min && [...v].length <= max
const isKey = (v) => typeof v === 'string' && /^[A-Za-z0-9_+/=-]{1,200}$/.test(v)
const isBool = (v) => typeof v === 'boolean'
const isInt = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
const isHttps = (v) => isText(v, 1, 1000) && URL.parse(v)?.protocol === 'https:'
const isExperiment = (v) => EXPERIMENTS.some((e) => e.id === v)

const OPTIONS = {
  // no backslash or control character: a browser would read some of them as another host
  url: (v) => isText(v, 1, 500) && /^\/(?!\/)[^\\\x00-\x20]*$/.test(v),
  image: (v) => isHttps(v) || (isText(v, 1, 500) && v.startsWith('/app/img/')),
  silent: isBool,
  actions: (v) => Array.isArray(v) && v.length <= 2 && v.every((a) => a && Object.keys(a).length === 2 && isText(a.action, 1, 40) && isText(a.title, 1, 40)),
  requireInteraction: isBool,
  renotify: isBool,
  badge: (v) => isInt(v, Number.MAX_SAFE_INTEGER),
  appSound: (v) => isInt(v, 2),
  ttl: (v) => isInt(v, 2419200),
  urgency: (v) => ['very-low', 'low', 'normal', 'high'].includes(v),
  topic: (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v),
}

const isMessage = ({ title, body, options }) =>
  isText(title, 1, 200) && isText(body, 0, 1000) && !!options && typeof options === 'object' && !Array.isArray(options) &&
  Object.entries(options).every(([key, value]) => Object.hasOwn(OPTIONS, key) && OPTIONS[key](value))

async function register(request, env, now) {
  const { id, nickname, platform, subscription } = await readBody(request)
  const name = typeof nickname === 'string' ? nickname.trim() : ''
  if (!isUuid(id) || !isText(name, 1, 40) || !['ios', 'android', 'desktop'].includes(platform)) return bad()
  if (!isHttps(subscription?.endpoint) || !isKey(subscription.keys?.p256dh) || !isKey(subscription.keys?.auth)) return bad()
  const userAgent = request.headers.get('user-agent')?.slice(0, 300)
  await store.saveInstall(env, { id, nickname: name, platform, userAgent, subscription }, now)
  return json(200, { id, status: 'active' })
}

async function event(request, env, now) {
  const { installId, messageId, rev, kind, detail } = await readBody(request)
  if (!isUuid(installId) || !['shown', 'edited', 'deleted', 'clicked', 'closed', 'error'].includes(kind)) return bad()
  if (messageId == null ? kind !== 'error' : !isUuid(messageId)) return bad()
  if (rev !== undefined && !isInt(rev, Number.MAX_SAFE_INTEGER)) return bad()
  try {
    await store.logEvents(env, [{ kind, installId, messageId, detail: { rev, detail: typeof detail === 'string' ? detail.slice(0, 200) : undefined } }], now)
  } catch (e) {
    // a phone has nothing to do about the cap
    if (!(e instanceof store.DailyLimit)) throw e
  }
  return noContent()
}

async function deliver(request, env, id, now) {
  const { op, mode, installIds } = await readBody(request)
  if (!['show', 'edit', 'delete'].includes(op) || (mode !== undefined && !['quiet', 'replace'].includes(mode))) return bad()
  if (!Array.isArray(installIds) || installIds.length < 1 || installIds.length > 10 || !installIds.every(isUuid)) return bad()
  if (!env.VAPID_PRIVATE_JWK) return json(503, { error: 'not_configured' })
  // the events below are logged by force, so the cap has to stop a send here
  await store.assertBudget(env, now)
  const message = await store.getMessage(env, id)
  if (!message) return notFound()

  const installs = new Map((await store.getInstalls(env, installIds)).map((i) => [i.id, i]))
  const { ttl, urgency, topic, ...options } = message.options
  const batch = [...new Set(installIds)].map((installId) => {
    const install = installs.get(installId)
    if (install?.status !== 'active') return { installId }
    const vars = { nickname: install.nickname, id: installId.slice(0, 6) }
    // one pass with a function replacer: `$&` or `{id}` inside a nickname stays as typed
    const fill = (text) => text.replace(/\{(nickname|id)\}/g, (_, key) => vars[key])
    const payload = { op, mode, id, installId, rev: message.rev, title: fill(message.title), body: fill(message.body), options }
    return { installId, install, payload }
  })
  if (batch.some(({ payload }) => payload && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD)) {
    return json(400, { error: 'payload_too_large' })
  }

  const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateJwk: env.VAPID_PRIVATE_JWK, subject: env.VAPID_SUBJECT }
  const results = await Promise.all(batch.map(async ({ installId, install, payload }) => ({
    installId,
    ...(install ? await sendPush(vapid, install, payload, { ttl, urgency, topic }) : { kind: 'failed', status: 0, reason: 'not_active' }),
  })))
  await store.logEvents(env, results.map(({ installId, kind, status, reason }) => ({ kind, messageId: id, installId, detail: { op, rev: message.rev, status, reason } })), now, { force: true })
  const gone = results.filter((r) => r.kind === 'gone').map((r) => r.installId)
  if (gone.length) await store.markGone(env, gone, now, { force: true })
  return json(200, { results })
}

async function appApi(request, env, path, now) {
  const { method } = request
  if (path === '/config' && method === 'GET') return json(200, { vapidPublicKey: env.VAPID_PUBLIC_KEY })
  if (path === '/installs' && method === 'POST') return register(request, env, now)
  if (path === '/events' && method === 'POST') return event(request, env, now)
  const id = path.match(/^\/installs\/([^/]+)$/)?.[1]
  if (id && method === 'GET') {
    const install = await store.getInstall(env, id)
    return install ? json(200, { id, status: install.status, endpoint: install.endpoint, nickname: install.nickname }) : notFound()
  }
  return notFound()
}

async function adminApi(request, env, url, path, now) {
  const [, resource, id, action, extra] = path.split('/')
  if (extra !== undefined) return notFound()
  const route = `${request.method} ${resource}${id === undefined ? '' : '/:id'}${action === undefined ? '' : `/${action}`}`
  switch (route) {
    case 'GET experiments':
      return json(200, EXPERIMENTS)
    case 'GET installs':
      return json(200, await store.listInstalls(env))
    case 'DELETE installs/:id':
      await store.removeInstall(env, id, now)
      return noContent()
    case 'GET messages':
      return json(200, await store.listMessages(env))
    case 'POST messages': {
      const body = await readBody(request)
      if (!isExperiment(body.experiment) || !isMessage(body)) return bad()
      return json(200, await store.createMessage(env, body, now))
    }
    case 'PUT messages/:id': {
      const body = await readBody(request)
      if (!isMessage(body)) return bad()
      const updated = await store.updateMessage(env, id, body, now)
      return updated ? json(200, updated) : notFound()
    }
    case 'POST messages/:id/deliver':
      return deliver(request, env, id, now)
    case 'GET events': {
      const q = url.searchParams
      return json(200, await store.listEvents(env, { message: q.get('message'), install: q.get('install'), before: q.get('before') }))
    }
    case 'GET results':
      return json(200, await store.listResults(env))
    case 'PUT results': {
      const { experiment, installId, verdict, note } = await readBody(request)
      if (!isExperiment(experiment) || !isUuid(installId) || !['', 'worked', 'partly', 'didnt'].includes(verdict) || !isText(note, 0, 1000)) return bad()
      await store.saveResult(env, { experiment, installId, verdict, note }, now)
      return noContent()
    }
    default:
      return notFound()
  }
}

async function route(request, env) {
  const url = new URL(request.url)
  const { pathname } = url
  const opts = { service: env.SERVICE_ID, authOrigin: env.AUTH_ORIGIN }
  const now = Date.now()
  if (pathname === '/_auth/callback' && request.method === 'GET') return handleCallback(request, env, opts)
  if (pathname === '/_auth/logout' && request.method === 'POST') return logout(request, env)
  if (pathname.startsWith('/api/app/')) return appApi(request, env, pathname.slice('/api/app'.length), now)

  if (pathname.startsWith('/api/admin/')) {
    if ((await protect(request, env, opts)) instanceof Response) return json(401, { error: 'signed_out' })
    // the cookie is SameSite=Lax, which still lets sibling subdomains post
    const site = request.headers.get('sec-fetch-site')
    if (request.method !== 'GET' && site && site !== 'same-origin') return json(403, { error: 'bad_origin' })
    return adminApi(request, env, url, pathname.slice('/api/admin'.length), now)
  }

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    const guard = await protect(request, env, opts)
    if (guard instanceof Response) return guard
    if (pathname === '/admin') return new Response(null, { status: 302, headers: { location: '/admin/' } })
    const asset = await env.ASSETS.fetch(request)
    const res = new Response(asset.body, asset)
    res.headers.set('cache-control', 'no-store')
    return res
  }
  return notFound()
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env)
    } catch (e) {
      if (e instanceof store.DailyLimit) return json(429, { error: 'daily_limit' })
      console.error('unhandled', e?.name, e?.message)
      return json(500, { error: 'internal' })
    }
  },
}

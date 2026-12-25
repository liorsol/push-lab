import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import migration from '../migrations/0001_push_init.sql?raw'
import worker from '../src/index.js'
import { EXPERIMENTS } from '../src/experiments.js'

const ORIGIN = 'https://push.test'
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const text = (s) => new TextEncoder().encode(s)
const concat = (...parts) => new Uint8Array(parts.flatMap((p) => [...new Uint8Array(p)]))

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8)
}

// the phone's side of RFC 8291
async function receiver() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const decrypt = async (body) => {
    const bytes = new Uint8Array(body)
    const salt = bytes.slice(0, 16)
    const sender = bytes.slice(21, 21 + bytes[20])
    const senderKey = await crypto.subtle.importKey('raw', sender, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
    const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, keys.privateKey, 256)
    const ikm = await hkdf(auth, secret, concat(text('WebPush: info\0'), publicKey, sender), 32)
    const cek = await hkdf(salt, ikm, text('Content-Encoding: aes128gcm\0'), 16)
    const iv = await hkdf(salt, ikm, text('Content-Encoding: nonce\0'), 12)
    const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, bytes.slice(21 + bytes[20])))
    return JSON.parse(new TextDecoder().decode(plain.slice(0, plain.lastIndexOf(2))))
  }
  return { keys: { p256dh: b64(publicKey), auth: b64(auth) }, decrypt }
}

const signer = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const VAPID = JSON.stringify(await crypto.subtle.exportKey('jwk', signer.privateKey))

const AUTH = {
  verify: async (token) => (token === 'good' ? { user: { id: 'u' }, resources: ['*'] } : null),
  exchange: async (code) => (code === 'c' ? { token: 'good' } : null),
  revoke: async () => {},
}
const ASSETS = { fetch: async (request) => new Response(`asset ${new URL(request.url).pathname}`) }

let testEnv
let pushes
let statuses

beforeEach(async () => {
  for (const table of ['installs', 'messages', 'events', 'results', 'write_budget']) {
    await env.DB.prepare(`DROP TABLE IF EXISTS push_${table}`).run()
  }
  for (const sql of migration.split(';').filter((s) => s.trim())) await env.DB.prepare(sql).run()
  testEnv = { ...env, AUTH, ASSETS, VAPID_PRIVATE_JWK: VAPID }
  pushes = []
  statuses = {}
  vi.stubGlobal('fetch', async (url, init) => {
    pushes.push({ url, ...init })
    const status = statuses[url] ?? 201
    if (status === 'throw') throw new TypeError('network')
    return new Response(status === 201 ? null : 'nope', { status })
  })
})

const call = (method, path, body, { signedIn = true, headers = {}, e = testEnv } = {}) =>
  worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { ...(signedIn && { cookie: '__Host-s=good' }), ...headers },
    body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
  }), e)

async function register(nickname = 'Lior', id = crypto.randomUUID()) {
  const phone = await receiver()
  const endpoint = `https://push.example/${id}`
  const body = { id, nickname, platform: 'ios', subscription: { endpoint, keys: phone.keys } }
  const res = await call('POST', '/api/app/installs', body, { signedIn: false })
  expect(res.status).toBe(200)
  return { ...phone, id, endpoint, body }
}

const message = async (extra = {}) => (await call('POST', '/api/admin/messages', { experiment: 'edit', title: 'Hi {nickname}', body: 'id {id}', options: {}, ...extra })).json()
const deliver = async (id, installIds, op = 'show', extra = {}) => (await call('POST', `/api/admin/messages/${id}/deliver`, { op, installIds, ...extra })).json()
const events = async (query = '') => (await call('GET', `/api/admin/events${query}`)).json()

const ADMIN_API = [
  ['GET', '/api/admin/experiments'], ['GET', '/api/admin/installs'], ['DELETE', '/api/admin/installs/x'],
  ['GET', '/api/admin/messages'], ['POST', '/api/admin/messages'], ['PUT', '/api/admin/messages/x'],
  ['POST', '/api/admin/messages/x/deliver'], ['GET', '/api/admin/events'], ['GET', '/api/admin/results'],
  ['PUT', '/api/admin/results'], ['GET', '/api/admin/nope'],
]

describe('sign-in', () => {
  test('signed out: admin pages redirect to auth, admin API is 401', async () => {
    for (const path of ['/admin', '/admin/', '/admin/index.html', '/admin/admin.js']) {
      const res = await call('GET', path, undefined, { signedIn: false })
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe(`http://auth.localhost:8791/authorize?service=push&return=${encodeURIComponent(path)}`)
    }
    for (const [method, path] of ADMIN_API) {
      const res = await call(method, path, undefined, { signedIn: false })
      expect([path, res.status, await res.json()]).toEqual([path, 401, { error: 'signed_out' }])
    }
  })

  test('a missing or failing AUTH counts as signed out', async () => {
    for (const AUTH of [undefined, { verify: async () => { throw new Error('rpc') } }]) {
      expect((await call('GET', '/api/admin/installs', undefined, { e: { ...testEnv, AUTH } })).status).toBe(401)
    }
  })

  test('signed in: /admin goes to /admin/, which is served from ASSETS', async () => {
    expect((await call('GET', '/admin')).headers.get('location')).toBe('/admin/')
    const res = await call('GET', '/admin/')
    expect(await res.text()).toBe('asset /admin/')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  test('callback sets the cookie, logout clears it', async () => {
    const back = await call('GET', '/_auth/callback?code=c&return=/admin/', undefined, { signedIn: false })
    expect(back.headers.get('location')).toBe('/admin/')
    expect(back.headers.get('set-cookie')).toMatch(/^__Host-s=good; HttpOnly; Secure/)
    const out = await call('POST', '/_auth/logout')
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  test('a cross-site browser request cannot change admin data', async () => {
    const res = await call('POST', '/api/admin/messages', { experiment: 'edit', title: 't', body: '', options: {} }, { headers: { 'sec-fetch-site': 'same-site' } })
    expect(res.status).toBe(403)
  })
})

describe('flow', () => {
  test('register, send, edit, delete', async () => {
    expect(await (await call('GET', '/api/app/config')).json()).toEqual({ vapidPublicKey: testEnv.VAPID_PUBLIC_KEY })
    const phone = await register()
    expect(await (await call('GET', `/api/app/installs/${phone.id}`)).json()).toEqual({ id: phone.id, status: 'active', endpoint: phone.endpoint, nickname: 'Lior' })

    const { id, rev } = await message({ options: { url: '/app/?from=x', ttl: 60, urgency: 'high', topic: 'news' } })
    expect(rev).toBe(1)
    expect(await deliver(id, [phone.id])).toEqual({ results: [{ installId: phone.id, kind: 'accepted', status: 201 }] })
    expect(pushes[0].headers).toMatchObject({ TTL: '60', Urgency: 'high', Topic: 'news' })
    expect(await phone.decrypt(pushes[0].body)).toEqual({ op: 'show', id, installId: phone.id, rev: 1, title: 'Hi Lior', body: `id ${phone.id.slice(0, 6)}`, options: { url: '/app/?from=x' } })

    expect(await (await call('PUT', `/api/admin/messages/${id}`, { title: 'v2', body: '', options: {} })).json()).toEqual({ id, rev: 2 })
    await deliver(id, [phone.id], 'edit')
    expect(await phone.decrypt(pushes[1].body)).toMatchObject({ op: 'edit', rev: 2, title: 'v2' })
    await deliver(id, [phone.id], 'delete', { mode: 'quiet' })
    expect(await phone.decrypt(pushes[2].body)).toMatchObject({ op: 'delete', mode: 'quiet' })

    expect((await call('POST', '/api/app/events', { installId: phone.id, messageId: id, rev: 2, kind: 'shown' }, { signedIn: false })).status).toBe(204)
    const log = await events(`?message=${id}&install=${phone.id}`)
    expect(log.map((e) => e.kind)).toEqual(['shown', 'accepted', 'accepted', 'accepted'])
    expect(JSON.parse(log[0].detail)).toEqual({ rev: 2 })
    const [listed] = await (await call('GET', '/api/admin/messages')).json()
    expect(listed).toMatchObject({ id, rev: 2, recipients: [phone.id] })

    expect((await call('PUT', '/api/admin/results', { experiment: 'edit', installId: phone.id, verdict: 'worked', note: 'ok' })).status).toBe(204)
    expect(await (await call('GET', '/api/admin/results')).json()).toMatchObject([{ experiment: 'edit', verdict: 'worked' }])
    expect(await (await call('GET', '/api/admin/experiments')).json()).toEqual(EXPERIMENTS)
  })

  test('201, 410, 500 and a throw in one batch; gone and unknown installs get no request', async () => {
    const [ok, gone, broken, dead] = [await register(), await register(), await register(), await register()]
    statuses = { [gone.endpoint]: 410, [broken.endpoint]: 500, [dead.endpoint]: 'throw' }
    const unknown = crypto.randomUUID()
    const { id } = await message()
    const { results } = await deliver(id, [ok.id, gone.id, broken.id, dead.id, unknown])
    expect(results).toEqual([
      { installId: ok.id, kind: 'accepted', status: 201 },
      { installId: gone.id, kind: 'gone', status: 410, reason: 'nope' },
      { installId: broken.id, kind: 'failed', status: 500, reason: 'nope' },
      { installId: dead.id, kind: 'failed', status: 0 },
      { installId: unknown, kind: 'failed', status: 0, reason: 'not_active' },
    ])
    expect(pushes).toHaveLength(4)
    const logged = (await events(`?message=${id}`)).filter((e) => e.kind !== 'created')
    expect(Object.fromEntries(logged.map((e) => [e.install_id, e.kind]))).toEqual({ [ok.id]: 'accepted', [gone.id]: 'gone', [broken.id]: 'failed', [dead.id]: 'failed', [unknown]: 'failed' })
    expect(JSON.parse(logged.find((e) => e.install_id === gone.id).detail)).toEqual({ op: 'show', rev: 1, status: 410, reason: 'nope' })
    expect((await (await call('GET', `/api/app/installs/${gone.id}`)).json()).status).toBe('gone')

    pushes = []
    expect((await deliver(id, [gone.id])).results[0]).toMatchObject({ kind: 'failed', reason: 'not_active' })
    expect(pushes).toHaveLength(0)
  })

  test('a nickname arrives literally', async () => {
    const nickname = '$& <b> שלום 🎉 {id}'
    const phone = await register(`  ${nickname} `)
    const { id } = await message({ body: '{nickname}' })
    await deliver(id, [phone.id])
    expect(await phone.decrypt(pushes[0].body)).toMatchObject({ title: `Hi ${nickname}`, body: nickname })
  })

  test('a removed install is 404, then registers again', async () => {
    const phone = await register()
    expect((await call('DELETE', `/api/admin/installs/${phone.id}`)).status).toBe(204)
    expect((await call('GET', `/api/app/installs/${phone.id}`)).status).toBe(404)
    expect((await call('POST', '/api/app/installs', phone.body)).status).toBe(200)
    expect(await (await call('GET', '/api/admin/installs')).json()).toMatchObject([{ id: phone.id, status: 'active' }])
  })
})

describe('refusals', () => {
  test('bad input is 400', async () => {
    const phone = await register()
    const b = phone.body
    for (const bad of [
      '{', 'null', { ...b, id: 'x' }, { ...b, nickname: '   ' }, { ...b, nickname: 'a'.repeat(41) }, { ...b, platform: 'tv' },
      { ...b, subscription: { ...b.subscription, endpoint: 'http://push.example/x' } }, { ...b, subscription: { endpoint: b.subscription.endpoint } },
    ]) expect([bad, (await call('POST', '/api/app/installs', bad)).status]).toEqual([bad, 400])

    const msg = { experiment: 'edit', title: 't', body: '', options: {} }
    for (const bad of [
      { ...msg, experiment: 'x' }, { ...msg, title: '' }, { ...msg, title: 'a'.repeat(201) }, { ...msg, body: 'a'.repeat(1001) }, { ...msg, options: [] },
      ...[{ nope: 1 }, { url: '//evil.test' }, { url: '/\\evil.test' }, { url: 'https://evil.test' }, { image: 'http://x/y.png' }, { silent: 1 }, { badge: -1 }, { appSound: 3 },
        { ttl: 1.5 }, { urgency: 'x' }, { topic: 'a b' }, { topic: 'a'.repeat(33) }, { actions: [{ action: 'a' }] }, { actions: Array(3).fill({ action: 'a', title: 'A' }) },
      ].map((options) => ({ ...msg, options })),
    ]) expect([bad, (await call('POST', '/api/admin/messages', bad)).status]).toEqual([bad, 400])

    const { id } = await message()
    for (const bad of [
      { op: 'show', installIds: [] }, { op: 'show', installIds: Array.from({ length: 11 }, () => crypto.randomUUID()) },
      { op: 'nope', installIds: [phone.id] }, { op: 'delete', mode: 'x', installIds: [phone.id] }, { op: 'show', installIds: [1] },
    ]) expect((await call('POST', `/api/admin/messages/${id}/deliver`, bad)).status).toBe(400)

    for (const bad of [{ installId: phone.id, kind: 'shown' }, { installId: phone.id, kind: 'shown', messageId: id, rev: 'x' }, { installId: phone.id, kind: 'accepted', messageId: id }, { kind: 'error' }]) {
      expect((await call('POST', '/api/app/events', bad)).status).toBe(400)
    }
    expect((await call('POST', '/api/app/events', { installId: phone.id, kind: 'error', detail: 'x' })).status).toBe(204)
    expect((await call('PUT', '/api/admin/results', { experiment: 'edit', installId: phone.id, verdict: 'maybe', note: '' })).status).toBe(400)
    expect(pushes).toHaveLength(0)
  })

  test('unknown message and route are 404', async () => {
    const id = crypto.randomUUID()
    expect((await call('POST', `/api/admin/messages/${id}/deliver`, { op: 'show', installIds: [id] })).status).toBe(404)
    expect((await call('PUT', `/api/admin/messages/${id}`, { title: 't', body: '', options: {} })).status).toBe(404)
    expect((await call('GET', '/api/app/nope')).status).toBe(404)
  })

  test('one oversized payload refuses the whole batch: nothing sent or logged', async () => {
    const phone = await register('א'.repeat(40))
    const short = await register('a')
    const { id } = await message({ title: 't', body: '{nickname}'.repeat(50) })
    const before = (await events()).length
    const res = await call('POST', `/api/admin/messages/${id}/deliver`, { op: 'show', installIds: [short.id, phone.id] })
    expect([res.status, await res.json()]).toEqual([400, { error: 'payload_too_large' }])
    expect(pushes).toHaveLength(0)
    expect(await events()).toHaveLength(before)
  })

  test('over budget: 429 for admin writes and registration, 204 for events', async () => {
    const phone = await register()
    const { id } = await message()
    const full = { e: { ...testEnv, WRITE_BUDGET: '1' } }
    for (const [method, path, body] of [
      ['POST', '/api/admin/messages', { experiment: 'edit', title: 't', body: '', options: {} }],
      ['POST', `/api/admin/messages/${id}/deliver`, { op: 'show', installIds: [phone.id] }],
      ['DELETE', `/api/admin/installs/${phone.id}`],
      ['POST', '/api/app/installs', { ...phone.body, nickname: 'new' }],
    ]) {
      const res = await call(method, path, body, full)
      expect([path, res.status, await res.json()]).toEqual([path, 429, { error: 'daily_limit' }])
    }
    expect((await call('POST', '/api/app/events', { installId: phone.id, messageId: id, kind: 'shown' }, full)).status).toBe(204)
    expect(pushes).toHaveLength(0)
  })

  test('no VAPID secret is 503', async () => {
    const res = await call('POST', `/api/admin/messages/x/deliver`, { op: 'show', installIds: [crypto.randomUUID()] }, { e: { ...testEnv, VAPID_PRIVATE_JWK: undefined } })
    expect([res.status, await res.json()]).toEqual([503, { error: 'not_configured' }])
  })

  test('an unexpected error is 500 and logs only name and message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call('GET', '/api/admin/installs', undefined, { e: { ...testEnv, DB: { prepare: () => { throw new RangeError('boom') } } } })
    expect([res.status, await res.json()]).toEqual([500, { error: 'internal' }])
    expect(log.mock.calls).toEqual([['unhandled', 'RangeError', 'boom']])
    log.mockRestore()
  })
})

test('16 experiments in the design order', () => {
  expect(EXPERIMENTS.map((e) => e.id)).toEqual(['send-one', 'send-all', 'personal', 'edit', 'delete-quiet', 'delete-replace', 'image', 'silent', 'app-sound', 'badge', 'open-url', 'actions', 'sticky', 'ttl', 'urgency', 'topic'])
})

test('every preset is accepted', async () => {
  for (const { id, name, look, preset } of EXPERIMENTS) {
    expect(name && look).toBeTruthy()
    const { title, body, options, editTitle = title, editBody = body } = preset
    for (const [t, b] of [[title, body], [editTitle, editBody]]) {
      expect([id, (await call('POST', '/api/admin/messages', { experiment: id, title: t, body: b, options })).status]).toEqual([id, 200])
    }
  }
})

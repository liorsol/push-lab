import { afterEach, describe, expect, it, vi } from 'vitest'
import { encrypt } from '../src/push/encrypt.js'
import { vapidAuth } from '../src/push/vapid.js'
import { sendPush } from '../src/push/send.js'

const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const enc = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const EC = { name: 'ECDSA', namedCurve: 'P-256' }

// RFC 8291 section 5 and Appendix A
const sub = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
}
const asPrivate = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'
const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
const expected =
  'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'

async function vapidKeys(subject = 'https://push.example.com') {
  const pair = await crypto.subtle.generateKey(EC, true, ['sign', 'verify'])
  const vapid = {
    publicKey: enc(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    subject,
  }
  return { vapid, verifyKey: pair.publicKey }
}

describe('encrypt', () => {
  it('matches the RFC 8291 vector', async () => {
    const pub = dec(asPublic)
    const jwk = { kty: 'EC', crv: 'P-256', x: enc(pub.slice(1, 33)), y: enc(pub.slice(33)) }
    const alg = { name: 'ECDH', namedCurve: 'P-256' }
    const keys = {
      publicKey: await crypto.subtle.importKey('jwk', jwk, alg, true, []),
      privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: asPrivate }, alg, false, ['deriveBits']),
    }
    const body = await encrypt('When I grow up, I want to be a watermelon', sub, { salt: dec('DGv6ra1nlYgDCS1FRnbzlw'), keys })
    expect(enc(body)).toBe(expected)
  })

  it('uses a fresh salt and key each time', async () => {
    expect(enc(await encrypt('x', sub))).not.toBe(enc(await encrypt('x', sub)))
  })
})

describe('vapidAuth', () => {
  const now = 1_800_000_000_000

  it('signs a verifiable JWT for the endpoint origin and caches it', async () => {
    const { vapid, verifyKey } = await vapidKeys()
    const auth = await vapidAuth(vapid, 'https://a.example.net/send/abc', now)
    const [, h, p, s, k] = auth.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)
    expect(k).toBe(vapid.publicKey)
    expect(JSON.parse(new TextDecoder().decode(dec(p)))).toEqual({
      aud: 'https://a.example.net',
      exp: now / 1000 + 12 * 3600,
      sub: vapid.subject,
    })
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, dec(s), new TextEncoder().encode(`${h}.${p}`))
    expect(ok).toBe(true)
    expect(await vapidAuth(vapid, 'https://a.example.net/other', now + 1000)).toBe(auth)
    expect(await vapidAuth(vapid, 'https://a.example.net/other', now + 11.5 * 3600_000)).not.toBe(auth)
    const other = await vapidKeys()
    expect(await vapidAuth(other.vapid, 'https://a.example.net/x', now)).toContain(`k=${other.vapid.publicKey}`)
  })

  it('does not cache a failure', async () => {
    const { vapid } = await vapidKeys()
    await expect(vapidAuth({ ...vapid, privateJwk: 'nope' }, 'https://b.example.net/x', now)).rejects.toThrow()
    await expect(vapidAuth(vapid, 'https://b.example.net/x', now)).resolves.toMatch(/^vapid t=/)
  })
})

describe('sendPush', () => {
  afterEach(() => vi.unstubAllGlobals())

  const target = { ...sub, endpoint: 'https://push.example.net/send/1' }
  const stub = (impl) => {
    const fetch = vi.fn(impl)
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('posts an encrypted body with the push headers', async () => {
    const { vapid } = await vapidKeys()
    const fetch = stub(async () => new Response(null, { status: 201 }))
    expect(await sendPush(vapid, target, { op: 'show' })).toEqual({ kind: 'accepted', status: 201 })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(target.endpoint)
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
    const h = new Headers(init.headers)
    expect(h.get('TTL')).toBe('3600')
    expect(h.get('Urgency')).toBe('normal')
    expect(h.get('Content-Encoding')).toBe('aes128gcm')
    expect(h.get('Content-Type')).toBe('application/octet-stream')
    expect(h.get('Authorization')).toMatch(/^vapid t=/)
    expect(h.has('Topic')).toBe(false)
    expect(init.body.length).toBeGreaterThan(86)
  })

  it('sends the given ttl, urgency and topic', async () => {
    const { vapid } = await vapidKeys()
    const fetch = stub(async () => new Response(null, { status: 200 }))
    await sendPush(vapid, target, {}, { ttl: 0, urgency: 'high', topic: 'abc' })
    const h = new Headers(fetch.mock.calls[0][1].headers)
    expect([h.get('TTL'), h.get('Urgency'), h.get('Topic')]).toEqual(['0', 'high', 'abc'])
  })

  it.each([
    [410, 'gone'],
    [404, 'gone'],
    [500, 'failed'],
    [302, 'failed'],
  ])('maps %i to %s', async (status, kind) => {
    const { vapid } = await vapidKeys()
    stub(async () => new Response('x', { status }))
    expect(await sendPush(vapid, target, {})).toEqual({ kind, status, reason: 'x' })
  })

  it('maps a network throw and bad subscription keys to failed, status 0', async () => {
    const { vapid } = await vapidKeys()
    stub(async () => {
      throw new TypeError('network')
    })
    expect(await sendPush(vapid, target, {})).toEqual({ kind: 'failed', status: 0 })
    expect(await sendPush(vapid, { ...target, p256dh: 'AAAA' }, {})).toEqual({ kind: 'failed', status: 0 })
  })

  it('rejects a payload over 3000 bytes without sending', async () => {
    const { vapid } = await vapidKeys()
    const fetch = stub(async () => new Response(null, { status: 201 }))
    // {"b":""} is 8 bytes; each é is 2
    await expect(sendPush(vapid, target, { b: 'é'.repeat(1497) })).rejects.toThrow(new RangeError('payload_too_large'))
    expect(fetch).not.toHaveBeenCalled()
    expect((await sendPush(vapid, target, { b: 'é'.repeat(1496) })).kind).toBe('accepted')
  })
})

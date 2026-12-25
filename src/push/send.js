import { encrypt } from './encrypt.js'
import { vapidAuth } from './vapid.js'

const MAX_PAYLOAD = 3000

export async function sendPush(vapid, sub, payload, { ttl = 3600, urgency = 'normal', topic } = {}, nowMs = Date.now()) {
  const json = JSON.stringify(payload)
  if (new TextEncoder().encode(json).length > MAX_PAYLOAD) throw new RangeError('payload_too_large')
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      // a push service never redirects, and following one would post on to an unchecked host
      redirect: 'manual',
      headers: {
        Authorization: await vapidAuth(vapid, sub.endpoint, nowMs),
        TTL: String(ttl),
        Urgency: urgency,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        ...(topic && { Topic: topic }),
      },
      body: await encrypt(json, sub),
    })
    if (res.ok) {
      await res.body?.cancel() // a Worker has only 6 connections open at once
      return { kind: 'accepted', status: res.status }
    }
    const reason = (await res.text().catch(() => '')).slice(0, 200)
    return { kind: res.status === 404 || res.status === 410 ? 'gone' : 'failed', status: res.status, reason }
  } catch (e) {
    // the name only: a message may echo key material
    console.error('push: send failed', e?.name)
    return { kind: 'failed', status: 0 }
  }
}

// RFC 8292: `Authorization: vapid t=<JWT>, k=<public key>`; JWT exp 12 h, re-signed when < 1 h is left
import { toB64u } from './encrypt.js'

const te = new TextEncoder()
// one signature per key and push-service origin per ~11 h per isolate; promises, so concurrent sends share it
const jwts = new Map()

async function sign(privateJwk, data) {
  const alg = { name: 'ECDSA', namedCurve: 'P-256' }
  const key = await crypto.subtle.importKey('jwk', JSON.parse(privateJwk), alg, false, ['sign'])
  return crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data)
}

export async function vapidAuth({ publicKey, privateJwk, subject }, endpoint, nowMs) {
  const aud = new URL(endpoint).origin
  const now = Math.floor(nowMs / 1000)
  const id = `${publicKey} ${aud}`
  const hit = jwts.get(id)
  if (hit && hit.exp - now > 3600) return hit.auth
  const exp = now + 12 * 3600
  const h = toB64u(te.encode('{"typ":"JWT","alg":"ES256"}'))
  const p = toB64u(te.encode(JSON.stringify({ aud, exp, sub: subject })))
  const auth = sign(privateJwk, te.encode(`${h}.${p}`)).then((s) => `vapid t=${h}.${p}.${toB64u(s)}, k=${publicKey}`)
  jwts.set(id, { auth, exp })
  auth.catch(() => jwts.delete(id))
  return auth
}

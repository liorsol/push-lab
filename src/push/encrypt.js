// RFC 8291 message encryption, aes128gcm, one record
const te = new TextEncoder()
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }

export const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
export const toB64u = (b) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const concat = (...parts) => new Uint8Array(parts.flatMap((p) => [...p]))

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8))
}

// `test` fixes the salt and sender keys for the RFC vector
export async function encrypt(plaintext, { p256dh, auth }, test) {
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const keys = test?.keys ?? (await crypto.subtle.generateKey(ECDH, false, ['deriveBits']))
  const uaPublic = fromB64u(p256dh)
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, ECDH, false, [])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, keys.privateKey, 256))

  const ikm = await hkdf(fromB64u(auth), shared, concat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32)
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 2 is the last-record delimiter
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(te.encode(plaintext), [2]))

  // header: salt, record size 4096, key id length, sender public key
  return concat(salt, [0, 0, 16, 0, asPublic.length], asPublic, new Uint8Array(sealed))
}

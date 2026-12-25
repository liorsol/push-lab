// Copy of authenticationSol/packages/auth-client (this repo is public, so it cannot import it), without the machine callers
const NAME = '__Host-s'
const ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/'

function readCookie(request) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const p = part.trim()
    if (p.startsWith(NAME + '=')) return p.slice(NAME.length + 1)
  }
  return null
}

const sessionCookie = (token) => `${NAME}=${token}; ${ATTRS}; Max-Age=34560000`
const clearCookie = () => `${NAME}=; ${ATTRS}; Max-Age=0`

function safeReturnPath(v) {
  if (typeof v !== 'string' || v.length > 512 || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return '/'
  return /[\x00-\x1f\x7f]/.test(v) ? '/' : v
}

const redirect = (location, headers = {}) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', ...headers } })
const authorizeUrl = (authOrigin, service, ret) => `${authOrigin}/authorize?service=${encodeURIComponent(service)}&return=${encodeURIComponent(ret)}`

// Fail closed: any missing binding or RPC error is treated as signed out.
export async function protect(request, env, { service, authOrigin }) {
  const token = readCookie(request)
  const url = new URL(request.url)
  if (token) {
    try {
      const v = await env.AUTH.verify(token, service)
      if (v) return v
    } catch {}
  }
  return redirect(authorizeUrl(authOrigin, service, url.pathname + url.search))
}

export async function handleCallback(request, env, { service, authOrigin }) {
  const url = new URL(request.url)
  const code = url.searchParams.get('code')
  const ret = safeReturnPath(url.searchParams.get('return'))
  try {
    const s = code && (await env.AUTH.exchange(code, service, request.headers.get('user-agent'), request.headers.get('cf-ipcountry')))
    if (s) return redirect(ret, { 'set-cookie': sessionCookie(s.token) })
  } catch {}
  return redirect(authorizeUrl(authOrigin, service, ret))
}

export async function logout(request, env) {
  const token = readCookie(request)
  if (token) try { await env.AUTH.revoke(token) } catch {}
  return redirect('/', { 'set-cookie': clearCookie() })
}

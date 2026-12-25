// Local stand-in for authenticationSol's `auth` Worker. Never deployed: it signs in anyone who asks.
import { WorkerEntrypoint } from 'cloudflare:workers'

const APP = 'http://push.localhost:8790'

export class AuthService extends WorkerEntrypoint {
  async verify(token) {
    return token === 'stub-session' ? { user: { id: 'local', email: 'local@example.test', name: 'Local', role: 'admin' }, resources: ['*'] } : null
  }

  async exchange(code) {
    return code === 'stub-code' ? { token: 'stub-session', maxAge: 34560000 } : null
  }

  async revoke() {}
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname !== '/authorize') return new Response('Not found', { status: 404 })
    const back = new URL('/_auth/callback', APP)
    back.searchParams.set('code', 'stub-code')
    back.searchParams.set('return', url.searchParams.get('return') ?? '/')
    return Response.redirect(back.href, 302)
  },
}

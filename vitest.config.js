import { defineConfig } from 'vitest/config'
import { cloudflareTest } from '@cloudflare/vitest-plugin'

const dir = import.meta.dirname

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: `${dir}/src/index.js`,
      miniflare: {
        compatibilityDate: '2026-11-01',
        d1Databases: { DB: 'push-lab-test' },
        bindings: {
          AUTH_ORIGIN: 'http://auth.localhost:8791',
          SERVICE_ID: 'push',
          VAPID_SUBJECT: 'https://push.liorsolomon.com',
          VAPID_PUBLIC_KEY: 'BPbqRZMxqMHYJD59W9phE7Fw-Ts7Vvb_wblJOS_GIwnYw8mwLD9mgMdEbUDRTErHgfd_A9AlWE_nQUSo4p5zlAQ',
          WRITE_BUDGET: '3000',
        },
      },
    }),
  ],
})

import { expect, test } from 'vitest'
import wranglerText from '../wrangler.jsonc?raw'
import stubText from './auth-stub/wrangler.jsonc?raw'
import notFound from '../public/404.html?raw'

const config = JSON.parse(wranglerText.replace(/^\s*\/\/.*$/gm, ''))

test('404 page is served by config, not by the Worker', () => {
  expect(config.assets.not_found_handling).toBe('404-page')
  expect(notFound).toContain('Nothing out here')
})

test('only admin and API paths run the Worker first', () => {
  expect(config.assets.run_worker_first).toEqual(['/admin', '/admin/*', '/api/*', '/_auth/*'])
})

test('sign-in is bound to the auth Worker', () => {
  expect(config.services).toEqual([{ binding: 'AUTH', service: 'auth', entrypoint: 'AuthService' }])
})

test('the fake sign-in Worker cannot be deployed', () => {
  expect(stubText).toContain('"account_id": "00000000000000000000000000000000"')
})

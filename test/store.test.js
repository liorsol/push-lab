import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, test } from 'vitest'
import migration from '../migrations/0001_push_init.sql?raw'
import * as store from '../src/store.js'

const NOW = Date.UTC(2026, 11, 25, 12)
const DAY = 86400000
const install = (id = 'i1', extra = {}) => ({
  id,
  nickname: 'Lior',
  platform: 'ios',
  userAgent: 'ua',
  subscription: { endpoint: `https://push.example/${id}`, keys: { p256dh: 'p', auth: 'a' } },
  ...extra,
})
const message = { experiment: 'edit', title: 'T', body: 'B', options: { silent: true } }

const counted = async () => (await env.DB.prepare('SELECT SUM(rows) AS n FROM push_write_budget').first()).n ?? 0
const kinds = async () => (await store.listEvents(env, {})).map((e) => e.kind).reverse()

beforeEach(async () => {
  for (const table of ['installs', 'messages', 'events', 'results', 'write_budget']) {
    await env.DB.prepare(`DROP TABLE IF EXISTS push_${table}`).run()
  }
  for (const sql of migration.split(';').filter((s) => s.trim())) await env.DB.prepare(sql).run()
})

describe('installs', () => {
  test('saveInstall inserts, updates, and writes nothing when unchanged', async () => {
    await store.saveInstall(env, install(), NOW)
    expect(await store.getInstall(env, 'i1')).toMatchObject({ nickname: 'Lior', endpoint: 'https://push.example/i1', p256dh: 'p', auth: 'a', user_agent: 'ua', status: 'active', created_at: NOW })

    const before = await counted()
    await store.saveInstall(env, install(), NOW + 1)
    expect(await counted()).toBe(before)
    expect((await store.getInstall(env, 'i1')).updated_at).toBe(NOW)

    await store.saveInstall(env, install('i1', { nickname: 'שלום 🎉' }), NOW + 2)
    expect(await store.getInstall(env, 'i1')).toMatchObject({ nickname: 'שלום 🎉', created_at: NOW, updated_at: NOW + 2 })
    expect(await kinds()).toEqual(['registered', 'updated'])
  })

  test('a gone install becomes active on save', async () => {
    await store.saveInstall(env, install(), NOW)
    await store.markGone(env, ['i1', 'missing'], NOW + 1)
    expect((await store.getInstall(env, 'i1')).status).toBe('gone')
    await store.saveInstall(env, install(), NOW + 2)
    expect((await store.getInstall(env, 'i1')).status).toBe('active')
  })

  test('getInstalls takes more than 100 ids; listInstalls hides keys; removeInstall logs once', async () => {
    await store.saveInstall(env, install('a'), NOW)
    await store.saveInstall(env, install('b'), NOW + 1)
    const ids = ['a', 'b', ...Array.from({ length: 150 }, (_, i) => `x${i}`)]
    expect((await store.getInstalls(env, ids)).map((r) => r.id).sort()).toEqual(['a', 'b'])
    expect(Object.keys((await store.listInstalls(env))[0]).sort()).toEqual(['created_at', 'id', 'nickname', 'platform', 'status', 'updated_at'])

    await store.removeInstall(env, 'a', NOW + 2)
    await store.removeInstall(env, 'a', NOW + 3)
    expect(await store.getInstall(env, 'a')).toBeNull()
    expect((await kinds()).filter((k) => k === 'removed')).toHaveLength(1)
  })
})

describe('messages and events', () => {
  test('create, update, recipients from distinct accepted events', async () => {
    const { id, rev } = await store.createMessage(env, message, NOW)
    expect(rev).toBe(1)
    expect(await store.updateMessage(env, id, { title: 'T2', body: '', options: {} }, NOW + 1)).toEqual({ id, rev: 2 })
    expect(await store.updateMessage(env, 'nope', message, NOW)).toBeNull()
    expect(await store.getMessage(env, 'nope')).toBeNull()
    expect(await store.getMessage(env, id)).toMatchObject({ title: 'T2', rev: 2, options: {} })

    await store.logEvents(env, [
      { kind: 'accepted', messageId: id, installId: 'a', detail: { op: 'show', rev: 1, status: 201 } },
      { kind: 'accepted', messageId: id, installId: 'a' },
      { kind: 'accepted', messageId: id, installId: 'b' },
      { kind: 'failed', messageId: id, installId: 'c' },
    ], NOW + 2)
    const [listed] = await store.listMessages(env)
    expect(listed.recipients.sort()).toEqual(['a', 'b'])
    expect(listed.options).toEqual({})
    expect(JSON.parse((await store.listEvents(env, { install: 'a' })).at(-1).detail)).toEqual({ op: 'show', rev: 1, status: 201 })

    await store.createMessage(env, message, NOW + 3)
    expect((await store.listMessages(env))[0].recipients).toEqual([])
  })

  test('events page by before and filter by message and install', async () => {
    await store.logEvents(env, Array.from({ length: 130 }, (_, i) => ({ kind: 'shown', messageId: 'm', installId: i % 2 ? 'a' : 'b' })), NOW)
    const first = await store.listEvents(env, {})
    expect(first).toHaveLength(100)
    expect(first[0].id).toBeGreaterThan(first[99].id)
    expect(await store.listEvents(env, { before: String(first[99].id) })).toHaveLength(30)
    expect(await store.listEvents(env, { message: 'm', install: 'a' })).toHaveLength(65)
    expect(await store.listEvents(env, { message: 'other' })).toEqual([])
  })
})

describe('results', () => {
  const result = { experiment: 'edit', installId: 'a', verdict: 'worked', note: 'ok' }

  test('upsert, no-op resend, delete when empty', async () => {
    await store.saveResult(env, result, NOW)
    const before = await counted()
    await store.saveResult(env, result, NOW + 1)
    expect(await counted()).toBe(before)
    expect(await store.listResults(env)).toEqual([{ experiment: 'edit', install_id: 'a', verdict: 'worked', note: 'ok', updated_at: NOW }])
    await store.saveResult(env, { ...result, verdict: '', note: '' }, NOW + 2)
    expect(await store.listResults(env)).toEqual([])
    expect(await kinds()).toEqual(['verdict', 'verdict'])
  })
})

describe('write budget', () => {
  test('counts written rows including the counter row', async () => {
    await store.logEvents(env, [{ kind: 'shown', messageId: 'm' }], NOW)
    // table row + index row + counter row
    expect(await counted()).toBe(3)
  })

  test('throws at the cap and resets the next UTC day', async () => {
    const small = { ...env, WRITE_BUDGET: '3' }
    await store.logEvents(small, [{ kind: 'shown' }], NOW)
    await expect(store.assertBudget(small, NOW)).rejects.toThrow(store.DailyLimit)
    await expect(store.assertBudget(small, NOW + DAY)).resolves.toBeUndefined()
    for (const write of [
      () => store.saveInstall(small, install(), NOW),
      () => store.removeInstall(small, 'i1', NOW),
      () => store.markGone(small, ['i1'], NOW),
      () => store.createMessage(small, message, NOW),
      () => store.updateMessage(small, 'm', message, NOW),
      () => store.logEvents(small, [{ kind: 'shown' }], NOW),
      () => store.saveResult(small, { experiment: 'e', installId: 'a', verdict: 'worked', note: '' }, NOW),
    ]) await expect(write()).rejects.toThrow(store.DailyLimit)
  })

  test('forced logging and markGone work past the cap and are still counted', async () => {
    await store.saveInstall(env, install(), NOW)
    const full = { ...env, WRITE_BUDGET: '1' }
    const before = await counted()
    await store.logEvents(full, [{ kind: 'gone', installId: 'i1' }], NOW, { force: true })
    await store.markGone(full, ['i1'], NOW, { force: true })
    expect((await store.getInstall(env, 'i1')).status).toBe('gone')
    expect(await counted()).toBeGreaterThan(before)
  })
})

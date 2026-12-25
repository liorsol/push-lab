import { describe, expect, test, vi } from 'vitest'
import { handleClick, handlePush } from '../public/app/sw-core.js'

// shown: what is on screen; close() removes it
function fakeReg(initial = []) {
  const shown = []
  const add = (title, opts = {}) => {
    const n = { title, ...opts, tag: opts.tag ?? '', close: () => shown.splice(shown.indexOf(n), 1) }
    shown.push(n)
  }
  initial.forEach((o) => add(o.title, o))
  return {
    shown,
    getNotifications: vi.fn(async () => [...shown]),
    showNotification: vi.fn(async (title, opts) => add(title, opts)),
  }
}
const fakeDeps = () => ({
  report: vi.fn(async () => {}),
  setBadge: vi.fn(async () => {}),
  saveReceived: vi.fn(async () => {}),
  playSound: vi.fn(async () => {}),
})
const msg = (extra) => ({ op: 'show', id: 'm1', installId: 'i1', rev: 1, title: 'Hi', body: 'B', options: {}, ...extra })
const old = { title: 'Old', tag: 'm1', data: { id: 'm1' } }
const other = { title: 'Other', tag: 'm2', data: { id: 'm2' } }
const titles = (reg) => reg.shown.map((n) => n.title)
const kinds = (deps) => deps.report.mock.calls.map((c) => c[0].kind)
const boom = () => { throw new Error('boom') }
const reject = async () => boom()

describe('handlePush', () => {
  test('show', async () => {
    const reg = fakeReg()
    const deps = fakeDeps()
    await handlePush(reg, msg({ options: { url: '/app/x', badge: 3, image: '/app/img/sample-1.png', renotify: true } }), deps)
    expect(reg.showNotification).toHaveBeenCalledWith('Hi', {
      body: 'B',
      tag: 'm1',
      data: { id: 'm1', installId: 'i1', rev: 1, url: '/app/x', at: expect.any(Number) },
      icon: '/app/icons/icon-192.png',
      badge: '/app/icons/badge-96.png',
      image: '/app/img/sample-1.png',
      renotify: true,
    })
    expect(deps.report).toHaveBeenCalledWith({ installId: 'i1', messageId: 'm1', rev: 1, kind: 'shown' })
    expect(deps.setBadge).toHaveBeenCalledWith(3)
    expect(deps.saveReceived).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1', op: 'show', title: 'Hi', body: 'B' }))
    expect(deps.playSound).not.toHaveBeenCalled()
  })

  test('appSound shows silently and plays the tone', async () => {
    const reg = fakeReg()
    const deps = fakeDeps()
    await handlePush(reg, msg({ options: { appSound: 0 } }), deps)
    expect(reg.shown[0].silent).toBe(true)
    expect(deps.playSound).toHaveBeenCalledWith(0)
  })

  test('edit closes matches by data.id or tag, then shows', async () => {
    const reg = fakeReg([old, { title: 'TagOnly', tag: 'm1' }, other])
    const deps = fakeDeps()
    await handlePush(reg, msg({ op: 'edit', rev: 2, title: 'New' }), deps)
    expect(titles(reg)).toEqual(['Other', 'New'])
    expect(kinds(deps)).toEqual(['edited'])
  })

  test.each([['edit', 5, 1], ['edit', 40, 0], ['delete', 5, 1], ['delete', 40, 0]])('%s of a copy shown %ds ago reports %d left behind', async (op, age, left) => {
    const deps = fakeDeps()
    const copy = { ...old, data: { id: 'm1', at: Date.now() - age * 1000 }, close: vi.fn() }
    await handlePush(fakeReg([copy, other]), msg({ op, rev: 2 }), { ...deps, closeMinAge: 30000 })
    const { kind, detail } = deps.report.mock.calls[0][0]
    expect(kind).toBe(op === 'edit' ? 'edited' : 'deleted')
    expect(detail).toBe(left ? '1 old copy too new to close' : undefined)
  })

  test('edit leaves the old one to the tag where the browser replaces by it', async () => {
    const note = { ...old, close: vi.fn() }
    const reg = { getNotifications: vi.fn(async () => [note]), showNotification: vi.fn(async () => {}) }
    await handlePush(reg, msg({ op: 'edit', rev: 2 }), { ...fakeDeps(), replacesByTag: true })
    expect(note.close).not.toHaveBeenCalled()
    expect(reg.showNotification).toHaveBeenCalledWith('Hi', expect.objectContaining({ tag: 'm1' }))
    await handlePush(reg, msg({ op: 'delete', mode: 'quiet' }), { ...fakeDeps(), replacesByTag: true })
    expect(note.close).toHaveBeenCalled()
  })

  test('edit after the user dismissed the original still shows', async () => {
    const reg = fakeReg()
    await handlePush(reg, msg({ op: 'edit' }), fakeDeps())
    expect(titles(reg)).toEqual(['Hi'])
  })

  test('delete quiet closes and shows nothing', async () => {
    const reg = fakeReg([old, other])
    const deps = fakeDeps()
    await handlePush(reg, msg({ op: 'delete', mode: 'quiet' }), deps)
    expect(titles(reg)).toEqual(['Other'])
    expect(reg.showNotification).not.toHaveBeenCalled()
    expect(kinds(deps)).toEqual(['deleted'])
  })

  test('delete replace shows a silent notice with the same tag', async () => {
    const reg = fakeReg([old, other])
    const deps = fakeDeps()
    await handlePush(reg, msg({ op: 'delete', mode: 'replace' }), deps)
    expect(titles(reg)).toEqual(['Other', 'Message withdrawn'])
    expect(reg.shown[1]).toMatchObject({ tag: 'm1', silent: true })
    expect(kinds(deps)).toEqual(['deleted'])
  })

  test.each([['rejects', reject], ['throws', boom]])('helpers: one that %s never blocks showing', async (_, fail) => {
    const reg = fakeReg()
    const deps = { report: fail, setBadge: fail, saveReceived: fail, playSound: fail }
    await handlePush(reg, msg({ options: { badge: 1, appSound: 1 } }), deps)
    expect(titles(reg)).toEqual(['Hi'])
  })

  test('the notification is up before a hanging report', async () => {
    const reg = fakeReg()
    handlePush(reg, msg(), { ...fakeDeps(), report: () => new Promise(() => {}) })
    await vi.waitFor(() => expect(titles(reg)).toEqual(['Hi']))
  })

  test.each(['show', 'edit', 'delete'])('%s still shows when getNotifications and close fail', async (op) => {
    const reg = fakeReg()
    reg.getNotifications = reject
    await handlePush(reg, msg({ op, mode: 'replace' }), fakeDeps())
    expect(reg.shown).toHaveLength(1)
    reg.getNotifications = async () => [{ tag: 'm1', close: boom }]
    await handlePush(reg, msg({ op, mode: 'replace' }), fakeDeps())
    expect(reg.shown).toHaveLength(2)
  })

  test.each(['show', 'edit', 'delete'])('%s: showNotification throwing reports error and falls back', async (op) => {
    const reg = fakeReg([old])
    reg.showNotification.mockRejectedValueOnce(new TypeError('bad options'))
    const deps = fakeDeps()
    await handlePush(reg, msg({ op, mode: 'replace' }), deps)
    expect(reg.showNotification).toHaveBeenCalledTimes(2)
    expect(reg.shown.at(-1).tag).toBe('m1')
    expect(deps.report).toHaveBeenCalledWith({ installId: 'i1', messageId: 'm1', rev: 1, kind: 'error', detail: 'bad options' })
    expect(kinds(deps)).toEqual(['error'])
  })

  test('showNotification always failing still resolves and reports error', async () => {
    const reg = fakeReg()
    reg.showNotification.mockImplementation(reject)
    const deps = fakeDeps()
    await handlePush(reg, msg(), deps)
    expect(kinds(deps)).toEqual(['error'])
  })

  test.each([null, undefined, 'junk', {}, { op: 'nope', id: 'm1' }])('unusable payload %j shows a generic notification', async (payload) => {
    const reg = fakeReg()
    const deps = fakeDeps()
    await handlePush(reg, payload, deps)
    expect(titles(reg)).toEqual(['Push lab'])
    expect(kinds(deps)).toEqual(['error'])
  })
})

describe('handleClick', () => {
  const click = async (url, action = '') => {
    const n = { data: { id: 'm1', installId: 'i1', rev: 2, url }, close: vi.fn() }
    const deps = { report: vi.fn(reject), openUrl: vi.fn(async () => {}) }
    await handleClick(n, action, deps)
    expect(n.close).toHaveBeenCalled()
    return deps
  }

  test('reports the action and opens the URL', async () => {
    const deps = await click('/app/?a=1#b', 'yes')
    expect(deps.report).toHaveBeenCalledWith({ installId: 'i1', messageId: 'm1', rev: 2, kind: 'clicked', detail: 'yes' })
    expect(deps.openUrl).toHaveBeenCalledWith('/app/?a=1#b')
  })

  test.each([undefined, '//evil.test', '/\\evil.test', '/\t/evil.test', '/.//evil.test', 'https://evil.test/', 'app'])('%j falls back to /app/', async (url) => {
    const deps = await click(url)
    expect(deps.openUrl).toHaveBeenCalledWith('/app/')
  })
})

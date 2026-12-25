import { kvGet, kvSet, listReceived } from './db.js'

const $ = (id) => document.getElementById(id)
const sw = () => navigator.serviceWorker

// iPadOS reports itself as a Mac with touch
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
const isInstalled = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const platform = () => (isIos() ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'desktop')

let nickname = localStorage.getItem('nickname') || ''
let id = localStorage.getItem('installId')
let known = false
let connected = false
let busy = false
let problem = ''
let installPrompt
let audio
let vapidKey

function pickState() {
  // first: an iPhone tab has no PushManager, and must never ask for permission
  if (isIos() && !isInstalled()) return 'install'
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return Notification.permission === 'granted' && nickname ? 'registered' : 'new'
}

const UNBLOCK = {
  ios: 'Open Settings, then Notifications, then Push lab, turn on Allow Notifications and come back here.',
  android: 'In Chrome, tap the icon left of the address and allow Notifications. For the installed app, long-press its icon, then App info, then Notifications.',
  desktop: 'Click the icon left of the address, set Notifications to Allow, then check again.',
}

function render() {
  const state = pickState()
  for (const el of document.querySelectorAll('[data-state]')) el.hidden = !el.dataset.state.split(' ').includes(state)
  if (!$('received').childElementCount) $('history').hidden = true
  if (!installPrompt) $('install').hidden = true
  if (audio?.state === 'running') $('sounds').hidden = true

  $('unblock').textContent = UNBLOCK[platform()]
  $('short-id').textContent = id?.slice(0, 6) ?? ''
  $('status').textContent = busy ? 'Checking…' : connected ? 'Notifications are on' : 'Not connected'
  $('status').classList.toggle('ready', connected && !busy)
  if (document.activeElement !== $('rename-name')) $('rename-name').value = nickname
  if (!$('join-name').value) $('join-name').value = nickname

  const showProblem = !!problem && (state === 'new' || state === 'registered')
  $('problem').textContent = problem
  $('problem').hidden = !showProblem
  $('retry').hidden = !(showProblem && state === 'registered')
  for (const b of document.querySelectorAll('button')) b.disabled = busy
}

async function api(method, path, body) {
  let res
  try {
    res = await fetch(`/api/app${path}`, {
      method,
      headers: body && { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new Error("Can't reach the server. Check your connection, then try again.")
  }
  const data = await res.json().catch(() => null)
  if (res.ok && data) return data
  const message = data?.error === 'daily_limit'
    ? "The lab has reached today's limit. Try again after 00:00 UTC."
    : `The server answered with an error (${data?.error ?? res.status}). Try again in a minute.`
  throw Object.assign(new Error(message), { status: res.status })
}

// IDs live in both stores, whichever survives wins; the worker can read only IndexedDB
async function loadId() {
  const stored = await kvGet('installId').catch(() => undefined)
  // only an install that tried to register is worth asking the server about
  known = !!(stored || nickname)
  id ||= stored || crypto.randomUUID()
  localStorage.setItem('installId', id)
}
// an iPhone tab never registers: an ID made there could be copied into every install
const idReady = pickState() === 'install' ? null : loadId()

async function worker() {
  try {
    await sw().register('/app/sw.js', { type: 'module', scope: '/app/' })
    return await sw().ready
  } catch (e) {
    throw new Error(`The background worker did not start (${e.message}). Reload and try again.`)
  }
}

const base64url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function subscribe({ fresh } = {}) {
  const reg = await worker()
  vapidKey ||= (await api('GET', '/config')).vapidPublicKey
  try {
    let sub = await reg.pushManager.getSubscription()
    const key = sub?.options.applicationServerKey
    if (sub && (fresh || (key && base64url(key) !== vapidKey))) {
      await sub.unsubscribe()
      sub = null
    }
    const applicationServerKey = Uint8Array.from(atob(vapidKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    return sub || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }))
  } catch (e) {
    throw new Error(`Subscribing to push failed (${e.message}). Try again.`)
  }
}

async function register(name, sub) {
  await kvSet('installId', id).catch(() => {})
  await api('POST', '/installs', { id, nickname: name, platform: platform(), subscription: sub.toJSON() })
  nickname = name
  known = true
  localStorage.setItem('nickname', name)
}

// one action at a time; every failure ends up on screen
async function run(action) {
  if (busy) return
  busy = true
  problem = ''
  render()
  try {
    await idReady
    await action()
  } catch (e) {
    problem = e.message
  }
  busy = false
  render()
}

// on every open: a read, and a write only if the server lost or retired this install
function sync() {
  if (!['new', 'registered'].includes(pickState())) return render()
  return run(async () => {
    if (!known) return
    connected = false
    const server = await api('GET', `/installs/${id}`).catch((e) => {
      if (e.status !== 404) throw e
    })
    nickname ||= server?.nickname ?? ''
    if (!nickname || Notification.permission !== 'granted') return
    // a retired endpoint is dead: registering it again would not help
    const sub = await subscribe({ fresh: server?.status === 'gone' })
    if (server?.status !== 'active' || server.endpoint !== sub.endpoint) await register(nickname, sub)
    localStorage.setItem('nickname', nickname)
    connected = true
  })
}

function save(form, permission) {
  // read now: run() redraws the form with the saved name
  const name = form.nickname.value.trim()
  return run(async () => {
    const answer = await permission
    if (answer === 'denied') return
    if (answer !== 'granted') throw new Error('No answer was given. Tap the button to be asked again.')
    if (!name) throw new Error('Type a nickname first.')
    await register(name, await subscribe())
    connected = true
    form.nickname.blur()
  })
}

$('join').addEventListener('submit', (e) => {
  e.preventDefault()
  // must be asked straight from the tap, before any await
  save(e.target, Notification.requestPermission())
})
$('rename').addEventListener('submit', (e) => {
  e.preventDefault()
  save(e.target, Notification.permission)
})
$('retry').addEventListener('click', sync)
$('recheck').addEventListener('click', sync)

addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  installPrompt = e
  render()
})
addEventListener('appinstalled', () => {
  installPrompt = null
  render()
})
$('install').addEventListener('click', () => {
  installPrompt.prompt()
  installPrompt = null
  render()
})

const TONES = [[880, 1175], [523, 659, 784], [220, 165, 220]]

function play(n) {
  if (audio?.state !== 'running') return
  TONES[n]?.forEach((frequency, i) => {
    const at = audio.currentTime + i * 0.18
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.frequency.value = frequency
    gain.gain.setValueAtTime(0.3, at)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.17)
    osc.connect(gain).connect(audio.destination)
    osc.start(at)
    osc.stop(at + 0.17)
  })
}

$('sounds').addEventListener('click', async () => {
  audio ||= new AudioContext()
  await audio.resume()
  play(0)
  render()
})

async function showReceived() {
  const entries = await listReceived().catch(() => [])
  $('received').replaceChildren(...entries.map((entry) => {
    const li = document.createElement('li')
    const line = (tag, text) => {
      const el = document.createElement(tag)
      el.dir = 'auto'
      el.textContent = text ?? ''
      li.append(el)
    }
    const what = { edit: ' · edited', delete: ' · deleted' }[entry.op] ?? ''
    line('b', entry.title)
    line('span', entry.body)
    line('small', new Date(entry.at).toLocaleString('en-GB') + what)
    return li
  }))
  render()
}

function opened() {
  navigator.clearAppBadge?.().catch(() => {})
  showReceived()
  sync()
}

sw()?.addEventListener('message', ({ data }) => {
  if (data?.type === 'sound') play(data.n)
  if (data?.type === 'received') showReceived()
})
sw()?.startMessages()
// registered on every open so that a changed worker is picked up
if (pickState() !== 'unsupported' && pickState() !== 'install') worker().catch(() => {})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') return opened()
  // an iPhone mutes audio in the background: ask again on return
  if (isIos()) {
    audio?.close()
    audio = null
  }
})
addEventListener('online', sync)
$('from-push').hidden = new URLSearchParams(location.search).get('from') !== 'notification'
render()
opened()

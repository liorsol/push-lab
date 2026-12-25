const $ = (id) => document.getElementById(id)
const PLATFORM = { ios: 'iPhone', android: 'Android', desktop: 'Desktop' }
const VERDICTS = ['', 'worked', 'partly', 'didnt']
const WORD = { '': '–', worked: 'worked', partly: 'partly', didnt: "didn't" }
const ACK = { show: 'shown', edit: 'edited', delete: 'deleted' }
const DELIVERY = ['accepted', 'failed', 'gone']
const ERRORS = {
  daily_limit: 'Daily write limit reached. Try again after 00:00 UTC.',
  not_configured: "Sending isn't set up: the server has no VAPID private key.",
  payload_too_large: 'The message is too large to push. Shorten it.',
  bad_request: 'The server refused these values. Check the image address, the page to open (starts with /), the buttons and the topic.',
  not_found: 'That no longer exists. Refresh.',
}

let experiments = []
let installs = []
let messages = []

// strings become text nodes, so user text is never parsed as HTML
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((c) => c !== false && c != null))
  return node
}
const userText = (text, tag = 'span') => el(tag, { dir: 'auto' }, text)

function notice(text) {
  $('notice').textContent = text
  $('notice').hidden = !text
}

async function api(path, method = 'GET', body) {
  let res
  try {
    res = await fetch(`/api/admin/${path}`, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  } catch {
    throw new Error('No connection to the server.')
  }
  if (res.status === 401) {
    location.reload()
    return new Promise(() => {})
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) throw new Error(ERRORS[data?.error] ?? `Request failed (${res.status}).`)
  return data
}

// every user action runs through this, so a failure is always shown
async function run(fn) {
  notice('')
  try {
    await fn()
  } catch (e) {
    notice(e.message)
  }
}

// Unicode isolates, so a Hebrew nickname doesn't reorder the text around it (also inside <option>)
const isolate = (text) => `\u2068${text}\u2069`
const plain = (text) => text.replace(/[\u2068\u2069]/g, '')
const who = (i) => {
  const name = `${isolate(i.nickname)}, ${PLATFORM[i.platform] ?? i.platform}`
  const twin = installs.some((o) => o !== i && o.nickname === i.nickname && o.platform === i.platform)
  return twin ? `${name}, ${i.id.slice(0, 6)}` : name
}
const nameOf = (id) => {
  const i = installs.find((x) => x.id === id)
  return i ? who(i) : `${String(id).slice(0, 6)} (removed)`
}
const experimentName = (id) => experiments.find((e) => e.id === id)?.name ?? id

function when(at) {
  const date = new Date(at)
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  const ago = s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`
  const full = date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return el('time', { dateTime: date.toISOString(), title: date.toString() }, `${ago} · ${full}`)
}

const parse = (detail) => {
  try {
    return JSON.parse(detail) ?? {}
  } catch {
    return {}
  }
}

async function loadInstalls() {
  installs = await api('installs')
  drawInstalls()
}

// recipients

const saved = () => {
  const to = parse(localStorage.getItem('pushlab-to'))
  return { all: to.all !== false, ids: Array.isArray(to.ids) ? to.ids : [] }
}
let to = saved()
const remember = () => localStorage.setItem('pushlab-to', JSON.stringify(to))

function drawInstalls() {
  document.querySelector(`[name=to][value=${to.all ? 'all' : 'some'}]`).checked = true
  $('active-count').textContent = installs.filter((i) => i.status === 'active').length
  $('installs').replaceChildren(...installs.map((i) => {
    const active = i.status === 'active'
    const box = el('input', { type: 'checkbox', value: i.id, disabled: !active, checked: active && !to.all && to.ids.includes(i.id) })
    box.onchange = () => {
      const ids = new Set(to.all ? [] : to.ids)
      box.checked ? ids.add(i.id) : ids.delete(i.id)
      to = { all: false, ids: [...ids] }
      remember()
      document.querySelector('[name=to][value=some]').checked = true
    }
    const remove = el('button', { type: 'button', 'aria-label': plain(`Remove ${who(i)}`) }, 'Remove')
    remove.onclick = () => run(async () => {
      if (!confirm(`Remove ${who(i)}? It comes back when its user opens the app again.`)) return
      await api(`installs/${i.id}`, 'DELETE')
      await loadInstalls()
    })
    return el('li', {},
      el('label', { className: 'pick' }, box, el('span', {}, userText(i.nickname), ` · ${PLATFORM[i.platform] ?? i.platform} · ${i.id.slice(0, 6)}`, !active && ' · ', !active && el('em', {}, 'gone'))),
      remove)
  }))
  if (!installs.length) $('installs').append(el('li', { className: 'dim' }, 'No devices yet. Open /app/ on a phone and turn on notifications.'))
}

for (const radio of document.querySelectorAll('[name=to]')) {
  radio.onchange = () => {
    to = { all: radio.value === 'all', ids: to.ids }
    remember()
    drawInstalls()
  }
}

// send form

function fill(id) {
  const { look, preset } = experiments.find((e) => e.id === id)
  const o = preset.options
  $('look').textContent = look
  $('title').value = preset.title
  $('body').value = preset.body
  for (const key of ['image', 'url', 'badge', 'appSound', 'ttl', 'urgency', 'topic']) $(key).value = o[key] ?? ''
  for (const key of ['silent', 'requireInteraction', 'renotify']) $(key).checked = !!o[key]
  for (const n of [1, 2]) {
    $(`action${n}`).value = o.actions?.[n - 1]?.action ?? ''
    $(`actionTitle${n}`).value = o.actions?.[n - 1]?.title ?? ''
  }
  $('more').open = Object.keys(o).length > 0
}

function readOptions() {
  const o = {}
  for (const key of ['image', 'url', 'urgency', 'topic']) if ($(key).value.trim()) o[key] = $(key).value.trim()
  for (const key of ['badge', 'appSound', 'ttl']) if ($(key).value !== '') o[key] = Number($(key).value)
  for (const key of ['silent', 'requireInteraction', 'renotify']) if ($(key).checked) o[key] = true
  const actions = [1, 2].map((n) => ({ action: $(`action${n}`).value.trim(), title: $(`actionTitle${n}`).value.trim() })).filter((a) => a.action || a.title)
  if (actions.some((a) => !a.action || !a.title)) throw new Error('Each button needs both an ID and a text.')
  if (actions.length) o.actions = actions
  return o
}

$('experiment').onchange = () => fill($('experiment').value)
// a closed section would hide the field the browser wants to point at
$('form').addEventListener('invalid', (e) => {
  if ($('more').contains(e.target)) $('more').open = true
}, true)

let timer
function countdown(seconds) {
  return new Promise((resolve) => {
    let left = seconds
    const done = (go) => {
      clearInterval(timer)
      $('cancel').hidden = true
      $('countdown').textContent = go ? '' : 'Cancelled. Nothing was sent.'
      resolve(go)
    }
    if (!left) return done(true)
    const tick = () => { $('countdown').textContent = `Sending in ${left}s. Keep this page open.` }
    $('cancel').hidden = false
    $('cancel').onclick = () => done(false)
    tick()
    timer = setInterval(() => (--left ? tick() : done(true)), 1000)
  })
}

$('form').onsubmit = (event) => {
  event.preventDefault()
  run(async () => {
    const message = { experiment: $('experiment').value, title: $('title').value, body: $('body').value, options: readOptions() }
    const target = { all: to.all, ids: [...to.ids] }
    const delay = Number(document.querySelector('[name=when]:checked').value)
    if (!target.all && !installs.some((i) => i.status === 'active' && target.ids.includes(i.id))) throw new Error('Choose at least one active device.')
    $('submit').disabled = true
    try {
      if (!(await countdown(delay))) return
      await loadInstalls()
      const ids = installs.filter((i) => i.status === 'active' && (target.all || target.ids.includes(i.id))).map((i) => i.id)
      if (!ids.length) throw new Error('No active device to send to.')
      const { id, rev } = await api('messages', 'POST', message)
      const open = el('button', { type: 'button' }, 'Edit or delete it')
      open.onclick = () => show('messages')
      const box = el('div', {})
      $('sent').replaceChildren(el('div', { className: 'panel' }, el('strong', {}, userText(message.title)), box, open))
      await deliver(box, id, rev, 'show', [{ ids }])
    } finally {
      $('submit').disabled = false
    }
  })
}

// delivery and live progress

let watching = 0

async function allEvents(message) {
  const events = []
  // newest first, 100 a page; five pages is far more than one send produces
  for (let page = 0, before = ''; page < 5; page++) {
    const rows = await api(`events?message=${message}${before}`)
    events.push(...rows)
    if (rows.length < 100) break
    before = `&before=${rows.at(-1).id}`
  }
  return events.reverse()
}

// what happened to one install for this op and revision
function outcome(events, installId, op, rev) {
  const mine = events.filter((e) => e.install_id === installId).map((e) => ({ ...e, detail: '', ...parse(e.detail) })).filter((e) => e.rev === rev)
  const sent = mine.findLast((e) => DELIVERY.includes(e.kind) && e.op === op)
  if (!sent) return null
  // a delete keeps the revision of the message it removes, so its taps belong to the show or edit
  const kinds = op === 'delete' ? ['deleted', 'error'] : [ACK[op], 'clicked', 'closed', 'error']
  return { ...sent, reports: Object.fromEntries(mine.filter((e) => kinds.includes(e.kind)).map((e) => [e.kind, e])) }
}

function line(installId, op, result, note) {
  const parts = [el('strong', {}, nameOf(installId))]
  if (!result) return el('li', {}, ...parts, ' ', el('span', { className: 'dim' }, note))
  const { kind, status, reason, reports = {} } = result
  const add = (text, dim) => parts.push(' ', el('span', dim ? { className: 'dim' } : {}, text))
  if (kind === 'accepted') add(`accepted ✓ ${status}`)
  else if (kind === 'gone') add(`gone ✗ ${status}: the device unsubscribed`)
  else add(`failed ✗ ${status}${reason ? `: ${reason}` : ''}`)
  const ack = ACK[op]
  if (reports[ack]) add(`${ack} ✓${reports[ack].detail ? ` (${reports[ack].detail})` : ''}`)
  else if (kind === 'accepted') add(`${ack} …`, true)
  if (reports.clicked) add(`tapped ✓ (${reports.clicked.detail || 'body'})`)
  else if (kind === 'accepted' && op !== 'delete') add('tapped –', true)
  if (reports.closed) add('closed ✓')
  if (reports.error) add(`error ✗ ${reports.error.detail ?? ''}`)
  return el('li', {}, ...parts)
}

// groups: [{ids, mode?}], one per delete mode; the server takes 10 installs a call
async function deliver(box, id, rev, op, groups) {
  const current = ++watching
  const ids = groups.flatMap((g) => g.ids)
  const results = new Map()
  const notes = new Map(ids.map((i) => [i, 'sending…']))
  const list = el('ul', { className: 'progress' })
  const status = el('p', { className: 'hint', role: 'status' }, 'Sending…')
  const again = el('button', { type: 'button', hidden: true }, 'Check again')
  box.replaceChildren(el('p', { className: 'hint' }, `${op}, revision ${rev}`), list, status, again)
  const draw = () => list.replaceChildren(...ids.map((i) => line(i, op, results.get(i), notes.get(i))))
  draw()

  let failure
  for (const { ids: group, mode } of groups) {
    for (let at = 0; at < group.length && !failure; at += 10) {
      try {
        const answer = await api(`messages/${id}/deliver`, 'POST', { op, mode, installIds: group.slice(at, at + 10) })
        for (const r of answer.results) results.set(r.installId, r)
      } catch (e) {
        failure = e
      }
      draw()
    }
  }
  if (failure) {
    for (const i of ids) notes.set(i, 'not sent')
    draw()
    notice(failure.message)
  }
  if (results.size) await run(loadInstalls)

  const watch = async () => {
    const until = Date.now() + 60000
    again.hidden = true
    status.textContent = 'Watching for reports from the devices…'
    while (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      if (current !== watching || !box.isConnected) break
      try {
        const events = await allEvents(id)
        for (const i of ids) {
          const found = outcome(events, i, op, rev)
          if (found) results.set(i, found)
        }
        draw()
      } catch (e) {
        status.textContent = e.message
      }
    }
    status.textContent = 'Stopped watching. The Log has anything later.'
    again.hidden = false
  }
  again.onclick = () => {
    watching = current
    watch()
  }
  if (results.size) watch()
  else status.textContent = ''
  if (failure) notice(failure.message)
}

// messages

async function loadMessages() {
  ;[messages] = await Promise.all([api('messages'), loadInstalls()])
  $('message-list').replaceChildren(...messages.map(card))
  if (!messages.length) $('message-list').append(el('li', { className: 'dim' }, 'Nothing sent yet.'))
}

function card(message) {
  const got = installs.filter((i) => message.recipients.includes(i.id))
  const live = got.filter((i) => i.status === 'active')
  const panel = el('div', {})
  const box = el('div', {})
  const heading = el('h2', { dir: 'auto' }, message.title)
  const text = userText(message.body, 'p')
  const meta = el('p', { className: 'hint' }, `${experimentName(message.experiment)} · revision ${message.rev} · `, when(message.updated_at))

  const target = () => el('select', {},
    el('option', { value: '' }, `Everyone who got it (${live.length})`),
    ...got.map((i) => el('option', { value: i.id, disabled: i.status !== 'active' }, i.status === 'active' ? who(i) : `${who(i)} (gone)`)))
  // Safari ignores close() on a notification younger than about 30 seconds
  const tooSoon = (list) => {
    const age = Math.round((Date.now() - message.updated_at) / 1000)
    return age < 32 && list.some((i) => i.platform === 'ios') && !confirm(`An iPhone got this ${age}s ago. For the first 30 seconds it keeps the old copy on screen too. Send anyway?`)
  }
  const chosen = (select) => (select.value ? live.filter((i) => i.id === select.value) : live)

  const editButton = el('button', { type: 'button', disabled: !live.length }, 'Edit')
  editButton.onclick = () => {
    const preset = experiments.find((e) => e.id === message.experiment)?.preset
    const title = el('input', { dir: 'auto', required: true, maxLength: 200, value: message.title })
    const body = el('textarea', { dir: 'auto', rows: 2, maxLength: 1000, value: message.body })
    const renotify = el('input', { type: 'checkbox', checked: !!message.options.renotify })
    const select = target()
    const offer = preset?.editTitle && el('button', { type: 'button' }, "Use the experiment's edit text")
    if (offer) {
      offer.onclick = () => {
        title.value = preset.editTitle
        body.value = preset.editBody ?? ''
      }
    }
    const submit = el('button', { className: 'go' }, 'Send edit')
    const form = el('form', {},
      el('label', {}, 'New title', title),
      el('label', {}, 'New body', body),
      offer,
      el('label', { className: 'pick' }, renotify, el('span', {}, 'Alert again ', el('em', {}, 'iPhone ignores this'))),
      el('label', {}, 'To', select),
      el('div', { className: 'actions' }, submit))
    form.onsubmit = (event) => {
      event.preventDefault()
      if (tooSoon(chosen(select))) return
      run(async () => {
        submit.disabled = true
        try {
          const options = { ...message.options }
          delete options.renotify
          if (renotify.checked) options.renotify = true
          const changed = { title: title.value, body: body.value, options }
          const { rev } = await api(`messages/${message.id}`, 'PUT', changed)
          Object.assign(message, changed, { rev, updated_at: Date.now() })
          heading.textContent = message.title
          text.textContent = message.body
          meta.replaceChildren(`${experimentName(message.experiment)} · revision ${rev} · `, when(message.updated_at))
          await deliver(box, message.id, rev, 'edit', [{ ids: chosen(select).map((i) => i.id) }])
        } finally {
          submit.disabled = false
        }
      })
    }
    panel.replaceChildren(form)
  }

  const deleteButton = el('button', { type: 'button', disabled: !live.length }, 'Delete')
  deleteButton.onclick = () => {
    const select = target()
    const mode = el('select', {},
      el('option', { value: '' }, 'By platform: iPhone notice, others quiet'),
      el('option', { value: 'quiet' }, 'Quiet: it just vanishes'),
      el('option', { value: 'replace' }, 'Replace with "Message withdrawn"'))
    const warning = el('p', { className: 'warn', role: 'alert' }, 'Quiet on an iPhone: Safari may revoke permission, and that phone would have to turn notifications on again.')
    const check = () => { warning.hidden = !(mode.value === 'quiet' && chosen(select).some((i) => i.platform === 'ios')) }
    mode.onchange = select.onchange = check
    check()
    const submit = el('button', { type: 'button' }, 'Delete from devices')
    submit.onclick = () => run(async () => {
      const list = chosen(select)
      if (tooSoon(list)) return
      const groups = ['quiet', 'replace']
        .map((m) => ({ mode: m, ids: list.filter((i) => (mode.value || (i.platform === 'ios' ? 'replace' : 'quiet')) === m).map((i) => i.id) }))
        .filter((g) => g.ids.length)
      submit.disabled = true
      try {
        await deliver(box, message.id, message.rev, 'delete', groups)
      } finally {
        submit.disabled = false
      }
    })
    panel.replaceChildren(el('label', {}, 'From', select), el('label', {}, 'How', mode), warning, el('div', { className: 'actions' }, submit))
  }

  return el('li', { className: 'panel' },
    heading, text, meta,
    el('p', { className: 'hint' }, got.length ? 'Got it: ' : 'No device accepted it.', got.map(who).join('; ')),
    editButton, deleteButton, panel, box)
}

// log

let oldest = 0
let logRequest = 0

function eventRow(e) {
  const d = parse(e.detail)
  let detail = [d.rev && `r${d.rev}`, d.detail].filter(Boolean).join(' · ')
  if (DELIVERY.includes(e.kind)) detail = `${d.op} r${d.rev} · ${d.status}${d.reason ? ` · ${d.reason}` : ''}`
  if (e.kind === 'verdict') detail = `${experimentName(d.experiment)}: ${WORD[d.verdict] ?? d.verdict}`
  if (e.kind === 'clicked') detail = `r${d.rev} · ${d.detail ? `button: ${d.detail}` : 'on the body'}`
  const message = messages.find((m) => m.id === e.message_id)
  return el('li', {},
    el('span', { className: 'kind' }, e.kind),
    ...[e.install_id && nameOf(e.install_id), message && userText(message.title), detail && userText(detail)]
      .filter(Boolean)
      .flatMap((part, i) => (i ? [' · ', part] : [part])),
    when(e.at))
}

async function loadEvents(more) {
  const current = ++logRequest
  const query = new URLSearchParams()
  if ($('log-install').value) query.set('install', $('log-install').value)
  if ($('log-message').value) query.set('message', $('log-message').value)
  if (more) query.set('before', oldest)
  const rows = await api(`events?${query}`)
  if (current !== logRequest) return
  if (!more) $('events').replaceChildren()
  $('events').append(...rows.map(eventRow))
  if (!$('events').children.length) $('events').append(el('li', { className: 'dim' }, 'No events.'))
  oldest = rows.at(-1)?.id ?? oldest
  $('older').hidden = rows.length < 100
}

function options(select, all, entries) {
  const value = select.value
  select.replaceChildren(el('option', { value: '' }, all), ...entries.map(([v, label]) => el('option', { value: v }, label)))
  select.value = entries.some(([v]) => v === value) ? value : ''
}

async function loadLog() {
  ;[messages] = await Promise.all([api('messages'), loadInstalls()])
  options($('log-install'), 'All devices', installs.map((i) => [i.id, who(i)]))
  options($('log-message'), 'All messages', messages.map((m) => [m.id, `${isolate(m.title)} (${new Date(m.created_at).toLocaleTimeString('en-GB')})`]))
  await loadEvents()
}

$('log-install').onchange = $('log-message').onchange = () => run(() => loadEvents())
$('older').onclick = () => run(() => loadEvents(true))

// results

let results = new Map()
const cellKey = (experiment, installId) => `${experiment} ${installId}`
const cellValue = (experiment, installId) => results.get(cellKey(experiment, installId)) ?? { verdict: '', note: '' }
let saving = Promise.resolve()

// one save at a time, so that quick taps reach the server in order
function save(experiment, installId, value) {
  const key = cellKey(experiment, installId)
  const before = cellValue(experiment, installId)
  results.set(key, value)
  saving = saving.then(() => run(async () => {
    try {
      await api('results', 'PUT', { experiment, installId, ...value })
    } catch (e) {
      if (results.get(key) === value) results.set(key, before)
      drawTable()
      throw e
    }
  }))
}

function cell(e, i) {
  const { verdict, note } = cellValue(e.id, i.id)
  const name = plain(`${e.name} on ${who(i)}`)
  const cycle = el('button', { type: 'button', 'aria-label': `${name}: ${verdict ? WORD[verdict] : 'empty'}` }, WORD[verdict])
  const write = el('button', { type: 'button', className: note ? 'has-note' : '', 'aria-label': `Note for ${name}` }, '✎')
  const td = el('td', {}, el('div', { className: 'cell' }, cycle, write), note && el('span', { className: 'note-text', dir: 'auto' }, note))
  const redraw = (focus) => {
    const fresh = cell(e, i)
    td.replaceWith(fresh)
    fresh.querySelectorAll('button')[focus].focus()
  }
  cycle.onclick = () => {
    save(e.id, i.id, { note, verdict: VERDICTS[(VERDICTS.indexOf(verdict) + 1) % VERDICTS.length] })
    redraw(0)
  }
  write.onclick = () => {
    $('note-label').textContent = `Note for ${name}`
    $('note-text').value = note
    // on submit, not on the dialog's close event, which can arrive seconds late in a background tab
    $('note').firstElementChild.onsubmit = (event) => {
      if (event.submitter.value !== 'save') return
      event.preventDefault()
      $('note').close()
      save(e.id, i.id, { verdict: cellValue(e.id, i.id).verdict, note: $('note-text').value.trim() })
      redraw(1)
    }
    $('note').showModal()
  }
  return td
}

function drawTable() {
  $('table').replaceChildren(installs.length
    ? el('table', {},
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Experiment'), ...installs.map((i) => el('th', { scope: 'col' }, who(i), i.status === 'gone' && ' ', i.status === 'gone' && el('em', {}, 'gone'))))),
      el('tbody', {}, ...experiments.map((e) => el('tr', {}, el('th', { scope: 'row' }, e.name), ...installs.map((i) => cell(e, i))))))
    : el('p', { className: 'panel' }, 'No devices yet.'))
}

async function loadResults() {
  await saving
  const [rows] = await Promise.all([api('results'), loadInstalls()])
  results = new Map(rows.map((r) => [cellKey(r.experiment, r.install_id), { verdict: r.verdict, note: r.note }]))
  $('copied').textContent = ''
  $('markdown').hidden = true
  drawTable()
}

function markdown() {
  const safe = (text) => text.replace(/[\\|`*_[\]]/g, '\\$&').replace(/</g, '&lt;').replace(/\s+/g, ' ')
  const row = (cells) => `| ${cells.join(' | ')} |`
  return [
    row(['Experiment', ...installs.map((i) => safe(plain(who(i))))]),
    row(['---', ...installs.map(() => '---')]),
    ...experiments.map((e) => row([e.name, ...installs.map((i) => {
      const { verdict, note } = cellValue(e.id, i.id)
      return [verdict && WORD[verdict], safe(note)].filter(Boolean).join(': ')
    })])),
  ].join('\n')
}

$('copy').onclick = async () => {
  const text = markdown()
  try {
    await navigator.clipboard.writeText(text)
    $('copied').textContent = 'Copied.'
    $('markdown').hidden = true
  } catch {
    $('copied').textContent = "Couldn't reach the clipboard. Copy it from the box."
    $('markdown').value = text
    $('markdown').hidden = false
    $('markdown').select()
  }
}

// tabs

const LOAD = { send: loadInstalls, messages: loadMessages, log: loadLog, results: loadResults }
let tab = 'send'

function show(name) {
  tab = name
  for (const b of document.querySelectorAll('nav button')) b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== name
  run(LOAD[name])
}

for (const b of document.querySelectorAll('nav button')) b.onclick = () => show(b.dataset.tab)
for (const b of document.querySelectorAll('[data-refresh]')) b.onclick = () => run(LOAD[tab])

run(async () => {
  experiments = await api('experiments')
  $('experiment').replaceChildren(...experiments.map((e) => el('option', { value: e.id }, e.name)))
  fill(experiments[0].id)
  await loadInstalls()
})

export class DailyLimit extends Error {}

const day = (now) => new Date(now).toISOString().slice(0, 10)

export async function assertBudget(env, now) {
  const row = await env.DB.prepare('SELECT rows FROM push_write_budget WHERE day = ?').bind(day(now)).first()
  if (row && row.rows >= Number(env.WRITE_BUDGET)) throw new DailyLimit('daily_limit')
}

// Only real changes are counted: data and index rows written plus the counter row itself.
async function bump(env, now, ...results) {
  if (!results.some((r) => r.meta.changes > 0)) return
  const n = results.reduce((sum, r) => sum + r.meta.rows_written, 1)
  await env.DB.prepare('INSERT INTO push_write_budget (day, rows) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET rows = rows + excluded.rows').bind(day(now), n).run()
}

const insertEvents = (env, events, now) =>
  env.DB.prepare(`INSERT INTO push_events (at, kind, message_id, install_id, detail)
    SELECT ?, value ->> 'kind', value ->> 'messageId', value ->> 'installId', value ->> 'detail' FROM json_each(?)`)
    .bind(now, JSON.stringify(events))
    .run()

const parseMessage = (row) => ({ ...row, options: JSON.parse(row.options) })

export const getInstall = (env, id) => env.DB.prepare('SELECT * FROM push_installs WHERE id = ?').bind(id).first()

export async function getInstalls(env, ids) {
  const { results } = await env.DB.prepare('SELECT * FROM push_installs WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all()
  return results
}

export async function listInstalls(env) {
  const { results } = await env.DB.prepare('SELECT id, nickname, platform, status, created_at, updated_at FROM push_installs ORDER BY created_at DESC').all()
  return results
}

export async function saveInstall(env, { id, nickname, platform, userAgent, subscription }, now) {
  await assertBudget(env, now)
  const existed = await getInstall(env, id)
  const saved = await env.DB.prepare(`INSERT INTO push_installs (id, nickname, platform, user_agent, endpoint, p256dh, auth, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    ON CONFLICT(id) DO UPDATE SET nickname = excluded.nickname, platform = excluded.platform, user_agent = excluded.user_agent,
      endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, status = 'active', updated_at = excluded.updated_at
    WHERE nickname <> excluded.nickname OR platform <> excluded.platform OR user_agent IS NOT excluded.user_agent
      OR endpoint <> excluded.endpoint OR p256dh <> excluded.p256dh OR auth <> excluded.auth OR status <> 'active'`)
    .bind(id, nickname, platform, userAgent ?? null, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, now, now)
    .run()
  if (!saved.meta.changes) return
  const logged = await insertEvents(env, [{ kind: existed ? 'updated' : 'registered', installId: id }], now)
  await bump(env, now, saved, logged)
}

export async function removeInstall(env, id, now) {
  await assertBudget(env, now)
  const removed = await env.DB.prepare('DELETE FROM push_installs WHERE id = ?').bind(id).run()
  if (!removed.meta.changes) return
  const logged = await insertEvents(env, [{ kind: 'removed', installId: id }], now)
  await bump(env, now, removed, logged)
}

export async function markGone(env, ids, now, { force } = {}) {
  if (!force) await assertBudget(env, now)
  const marked = await env.DB.prepare("UPDATE push_installs SET status = 'gone', updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND status <> 'gone'")
    .bind(now, JSON.stringify(ids))
    .run()
  await bump(env, now, marked)
}

export async function createMessage(env, { experiment, title, body, options }, now) {
  await assertBudget(env, now)
  const id = crypto.randomUUID()
  const created = await env.DB.prepare('INSERT INTO push_messages (id, experiment, title, body, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, experiment, title, body, JSON.stringify(options), now, now)
    .run()
  const logged = await insertEvents(env, [{ kind: 'created', messageId: id }], now)
  await bump(env, now, created, logged)
  return { id, rev: 1 }
}

export async function updateMessage(env, id, { title, body, options }, now) {
  await assertBudget(env, now)
  const updated = await env.DB.prepare('UPDATE push_messages SET title = ?, body = ?, options = ?, rev = rev + 1, updated_at = ? WHERE id = ? RETURNING rev')
    .bind(title, body, JSON.stringify(options), now, id)
    .all()
  const row = updated.results[0]
  if (!row) return null
  const logged = await insertEvents(env, [{ kind: 'updated', messageId: id }], now)
  await bump(env, now, updated, logged)
  return { id, rev: row.rev }
}

export async function getMessage(env, id) {
  const row = await env.DB.prepare('SELECT * FROM push_messages WHERE id = ?').bind(id).first()
  return row && parseMessage(row)
}

export async function listMessages(env) {
  const { results } = await env.DB.prepare(`SELECT *, (SELECT json_group_array(DISTINCT install_id) FROM push_events
      WHERE message_id = push_messages.id AND kind = 'accepted') AS recipients
    FROM push_messages ORDER BY created_at DESC LIMIT 50`).all()
  return results.map((row) => ({ ...parseMessage(row), recipients: JSON.parse(row.recipients) }))
}

export async function logEvents(env, events, now, { force } = {}) {
  if (!force) await assertBudget(env, now)
  if (!events.length) return
  await bump(env, now, await insertEvents(env, events, now))
}

export async function listEvents(env, { message, install, before }) {
  // only the filters in use, so the message_id index applies while the admin polls
  const filters = [['message_id = ?', message], ['install_id = ?', install], ['id < ?', before]].filter(([, value]) => value)
  const where = filters.length ? `WHERE ${filters.map(([sql]) => sql).join(' AND ')}` : ''
  const { results } = await env.DB.prepare(`SELECT id, at, kind, message_id, install_id, detail FROM push_events ${where} ORDER BY id DESC LIMIT 100`)
    .bind(...filters.map(([, value]) => value))
    .all()
  return results
}

export async function listResults(env) {
  const { results } = await env.DB.prepare('SELECT experiment, install_id, verdict, note, updated_at FROM push_results').all()
  return results
}

export async function saveResult(env, { experiment, installId, verdict, note }, now) {
  await assertBudget(env, now)
  const statement = verdict || note
    ? env.DB.prepare(`INSERT INTO push_results (experiment, install_id, verdict, note, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(experiment, install_id) DO UPDATE SET verdict = excluded.verdict, note = excluded.note, updated_at = excluded.updated_at
        WHERE verdict <> excluded.verdict OR note <> excluded.note`).bind(experiment, installId, verdict, note, now)
    : env.DB.prepare('DELETE FROM push_results WHERE experiment = ? AND install_id = ?').bind(experiment, installId)
  const saved = await statement.run()
  if (!saved.meta.changes) return
  const logged = await insertEvents(env, [{ kind: 'verdict', installId, detail: { experiment, verdict } }], now)
  await bump(env, now, saved, logged)
}

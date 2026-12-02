// Duplicate-submit protection for ConnectWise writes.
//
// Every save from the app sends an Idempotency-Key header (one key per draft submit). The first
// request with a key runs; a second one while it's running gets 409 "already saving"; one after it
// finished gets the same answer again without writing a second time. Requests without a key get a
// fingerprint key (user + operation + ticket + body) that blocks exact repeats for 2 minutes.
//
// Durable when DISPATCH_DB is set (table dispatchidem, conditional insert = one winner across
// instances and restarts); otherwise in memory for this API instance.
const crypto = require('node:crypto');
const tables = require('./tables');

const TTL = 24 * 3600000, FP_TTL = 2 * 60000, PENDING_STALE = 2 * 60000;
const mem = new Map(); // key -> { state, status, body, at, exp }
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 40);

function keyFor(request, user, op, ticketId, body) {
  const h = String(request.headers?.get?.('idempotency-key') || '').trim();
  if (/^[\w-]{8,80}$/.test(h)) return { key: hash(`${String(user).toLowerCase()}|${op}|${h}`), ttl: TTL, explicit: true };
  return { key: hash(`${String(user).toLowerCase()}|${op}|${ticketId}|${JSON.stringify(body || {})}`), ttl: FP_TTL, explicit: false };
}

async function claim(key, ttl) {
  const now = Date.now();
  const c = await tables.table('dispatchidem'); // a broken database throws: refuse (503) rather than risk a duplicate
  if (c) {
    try {
      await c.createEntity({ partitionKey: key.slice(0, 2), rowKey: key, state: 'pending', at: now, exp: now + ttl });
      return { won: true };
    } catch (err) {
      if (err.statusCode !== 409) throw err;
      const e = await c.getEntity(key.slice(0, 2), key);
      if (e.exp < now || (e.state === 'pending' && now - e.at > PENDING_STALE && e.outcome !== 'unknown')) {
        await c.updateEntity({ partitionKey: e.partitionKey, rowKey: key, state: 'pending', at: now, exp: now + ttl }, 'Replace', { etag: e.etag });
        return { won: true };
      }
      return { won: false, prev: e.state === 'done' ? { status: e.status, body: JSON.parse(e.body || 'null') } : null, outcome: e.outcome };
    }
  }
  const e = mem.get(key);
  if (e && e.exp > now && !(e.state === 'pending' && now - e.at > PENDING_STALE && e.outcome !== 'unknown')) {
    return { won: false, prev: e.state === 'done' ? { status: e.status, body: e.body } : null, outcome: e.outcome };
  }
  mem.set(key, { state: 'pending', at: now, exp: now + ttl });
  if (mem.size > 5000) for (const [k, v] of mem) if (v.exp < now) mem.delete(k);
  return { won: true };
}

async function finish(key, ttl, { status, body, release, outcome }) {
  const c = await Promise.resolve(tables.table('dispatchidem')).catch(() => null);
  if (release) { // failed before anything was written: let the user try again
    if (c) await c.deleteEntity(key.slice(0, 2), key).catch(() => {}); else mem.delete(key);
    return;
  }
  const now = Date.now();
  if (c) await c.upsertEntity({ partitionKey: key.slice(0, 2), rowKey: key, state: outcome === 'unknown' ? 'pending' : 'done', outcome: outcome || 'ok', status, body: JSON.stringify(body).slice(0, 30000), at: now, exp: now + ttl }, 'Replace').catch(() => {});
  else mem.set(key, { state: outcome === 'unknown' ? 'pending' : 'done', outcome: outcome || 'ok', status, body, at: now, exp: now + ttl });
}

// Runs fn once per key. fn returns { status, jsonBody }. Errors that mean "nothing was written"
// (validation, denied, rate-limited, unreachable before sending) release the key so a retry works;
// "outcome unknown" (a write that timed out) keeps it blocked so it can't be saved twice.
async function once(request, user, op, ticketId, body, fn) {
  const { key, ttl } = keyFor(request, user, op, ticketId, body);
  let c;
  try { c = await claim(key, ttl); } catch { return { status: 503, jsonBody: { error: 'Couldn’t check for a duplicate save. Nothing was saved; try again in a minute.', code: 'idem-unavailable' } }; }
  if (!c.won) {
    if (c.prev) return { status: c.prev.status, jsonBody: c.prev.body, headers: { 'Idempotent-Replay': 'true' } };
    if (c.outcome === 'unknown') return { status: 409, jsonBody: { error: 'Your last save didn’t get an answer from ConnectWise. Check the ticket: if it isn’t there, change the note slightly and save again.', code: 'outcome-unknown' } };
    return { status: 409, jsonBody: { error: 'This is already being saved. Wait a moment.', code: 'in-progress' } };
  }
  try {
    const res = await fn();
    const okish = res.status < 400;
    await finish(key, ttl, okish ? { status: res.status, body: res.jsonBody } : { release: true });
    return res;
  } catch (err) {
    if (err.code === 'outcome-unknown') await finish(key, ttl, { status: 504, body: null, outcome: 'unknown' });
    else await finish(key, ttl, { release: true });
    throw err;
  }
}

module.exports = { once, keyFor, _mem: mem };

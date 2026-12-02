// Helpdesk check-ins: a tech checks in when they're taking helpdesk chats and calls, and
// everyone sees their name (green) on the Helpdesk board until they check out. Check-ins
// older than 12 hours drop off on their own in case someone forgets.
// Saved in the database (table dispatchteam, partition "helpdesk"), else in memory.
const tables = require('./tables');

const TABLE = 'dispatchteam';
const PART = 'helpdesk';
const STALE = 12 * 3600000;
const lc = (e) => String(e || '').trim().toLowerCase();
const mem = new Map();

// S7: each instance keeps the list for a few seconds (every board refresh asks for it); writes on
// this instance drop the copy at once. Other instances catch up within SHORT.
const SHORT = 4000;
let allCache = null;
async function all() {
  if (allCache && Date.now() - allCache.at < SHORT) return allCache.rows;
  const rows = await readAll();
  allCache = { at: Date.now(), rows };
  return rows;
}
async function get(email) {
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) return mem.get(e) || null;
  try { return JSON.parse((await c.getEntity(PART, encodeURIComponent(e))).json || 'null'); } catch { return null; }
}
async function readAll() {
  const c = await tables.table(TABLE);
  const rows = [];
  if (!c) rows.push(...mem.values());
  else for await (const e of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${PART}'` } })) { try { rows.push(JSON.parse(e.json || '{}')); } catch { /* skip */ } }
  const now = Date.now();
  return rows.filter((r) => r.on && now - new Date(r.since).getTime() < STALE)
    .sort((a, b) => new Date(a.since) - new Date(b.since));
}
async function put(rec) {
  allCache = null;
  const c = await tables.table(TABLE);
  if (!c) mem.set(rec.email, rec);
  else await c.upsertEntity({ partitionKey: PART, rowKey: encodeURIComponent(rec.email), json: JSON.stringify(rec) }, 'Replace');
  return rec;
}
// The ticket you're working on (📍 "Working on this"): { id, summary, company } or null.
function cleanCurrent(c) {
  if (!c || typeof c !== 'object') return null;
  const id = Number(c.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, summary: String(c.summary || '').slice(0, 200), company: String(c.company || '').slice(0, 120), at: new Date().toISOString() };
}
// since: lets a browser put back its check-in if this server copy lost it.
// current: undefined = keep what's there, null = clear, object = working on that ticket.
async function set(email, name, on, since, current) {
  const e = lc(email);
  const now = Date.now();
  const s = since && !isNaN(new Date(since)) && now - new Date(since).getTime() < STALE && new Date(since).getTime() <= now ? new Date(since).toISOString() : new Date(now).toISOString();
  let cur = null;
  if (on) {
    if (current === undefined) { const prev = await get(e); cur = prev?.on && now - new Date(prev.since).getTime() < STALE ? prev.current || null : null; } // S7: read just this person's row
    else cur = cleanCurrent(current);
  }
  return put({ email: e, name: name || e, on: !!on, since: on ? s : null, current: cur, updated: new Date(now).toISOString() });
}

module.exports = { all, set };

// Onsite visits (2026-11-25 redesign): a tech checks in once per site (a company's location).
// The Onsite screen then lists every open ticket for that site; one of them is their active
// ticket ("Working on this"). Heading to another site ends the visit and shows "En route to …"
// until they tap I'm here. Record:
//   { email, name, on, since, updated,
//     site: { company, at } | null,             where they are now
//     current: { id, summary, company, at } | null, the ticket they're working on
//     enRoute: { company, ticket, at } | null,  where they're heading next
//     tickets: [...] }                           tickets touched this day (newest first)
// Check-ins older than 16 hours drop off on their own in case someone forgets.
// Saved in the database (table dispatchteam, partition "onsite"), else in memory.
const quality = require('./quality');
const tables = require('./tables');

const TABLE = 'dispatchteam';
const STALE = 16 * 3600000;
const lc = (e) => String(e || '').trim().toLowerCase();
const mem = new Map();

// S7: a few seconds per instance; any write on this instance drops it.
let allCache = null;
async function all() {
  if (allCache && Date.now() - allCache.at < 4000) return allCache.rows;
  const rows = await readAll();
  allCache = { at: Date.now(), rows };
  return rows;
}
async function readAll() {
  const c = await tables.table(TABLE);
  const rows = [];
  if (!c) rows.push(...mem.values());
  else for await (const e of c.listEntities({ queryOptions: { filter: "PartitionKey eq 'onsite'" } })) { try { rows.push(JSON.parse(e.json || '{}')); } catch { /* skip */ } }
  const now = Date.now();
  return rows.filter((r) => r.on && now - new Date(r.updated || r.since).getTime() < STALE)
    .sort((a, b) => new Date(b.updated) - new Date(a.updated));
}
async function get(email) {
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) return mem.get(e) || null;
  try { return JSON.parse((await c.getEntity('onsite', encodeURIComponent(e))).json || 'null'); } catch { return null; }
}
async function put(rec) {
  allCache = null;
  const c = await tables.table(TABLE);
  if (!c) mem.set(rec.email, rec);
  else await c.upsertEntity({ partitionKey: 'onsite', rowKey: encodeURIComponent(rec.email), json: JSON.stringify(rec) }, 'Replace');
  return rec;
}

async function setOn(email, name, on) {
  const e = lc(email);
  const now = new Date().toISOString();
  if (!on) { const cur = await get(e); if (cur) await put({ ...cur, on: false, updated: now }); return null; }
  const cur = await get(e);
  if (cur?.on && Date.now() - new Date(cur.updated || cur.since).getTime() < STALE) return cur;
  return put({ email: e, name: name || e, on: true, since: now, updated: now, site: null, enRoute: null, current: null, tickets: [] });
}

// ticket: { id, summary, company }
async function setTicket(email, ticket) {
  const cur = await get(email);
  if (!cur?.on) return null;
  const t = { id: Number(ticket.id), summary: String(ticket.summary || '').slice(0, 140), company: String(ticket.company || '').slice(0, 120), at: new Date().toISOString() };
  const tickets = [t, ...(cur.tickets || []).filter((x) => x.id !== t.id)].slice(0, 12);
  const site = cur.site || (t.company ? { company: t.company, at: t.at } : null);
  return put({ ...cur, site, enRoute: null, current: t, tickets, updated: t.at });
}

// Put back a check-in the browser still has (this server copy lost it, or has an older one).
const cleanT = (t) => (t && /^\d{1,10}$/.test(String(t.id)) ? { id: Number(t.id), summary: String(t.summary || '').slice(0, 140), company: String(t.company || '').slice(0, 120), at: String(t.at || new Date().toISOString()).slice(0, 40) } : null);
const cleanTime = (v) => (v && !isNaN(new Date(v)) && Math.abs(Date.now() - new Date(v).getTime()) < STALE ? new Date(v).toISOString() : new Date().toISOString());
const cleanCo = (v) => String(v || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
const cleanSite = (s) => (s && cleanCo(s.company) ? { company: cleanCo(s.company), at: cleanTime(s.at) } : null);
const cleanRoute = (r) => (r && cleanCo(r.company) ? { company: cleanCo(r.company), ticket: cleanT(r.ticket), at: cleanTime(r.at) } : null);
// The browser sends my whole visit (check in, Assign & start, head to the next site, I'm here).
async function restore(email, name, rec) {
  const e = lc(email);
  const now = new Date().toISOString();
  const since = rec && !isNaN(new Date(rec.since)) && Date.now() - new Date(rec.since).getTime() < STALE ? new Date(rec.since).toISOString() : now;
  const tickets = (Array.isArray(rec?.tickets) ? rec.tickets : []).map(cleanT).filter(Boolean).slice(0, 12);
  const enRoute = cleanRoute(rec?.enRoute);
  const site = enRoute ? null : cleanSite(rec?.site);
  return put({ email: e, name: name || e, on: true, since, updated: now, site, enRoute, current: site ? cleanT(rec?.current) : null, tickets });
}

async function clearCurrent(email) {
  const cur = await get(email);
  if (!cur?.on) return null;
  return put({ ...cur, current: null, updated: new Date().toISOString() });
}

// Short ticket info for the check-in list (private boards stay hidden).
async function ticketInfo(id) {
  const cw = require('./connectwise');
  const sample = require('./sample');
  const { isPrivateBoard } = require('./guard');
  if (!cw.isConfigured()) { const t = sample.find(id); return t ? { id: t.id, summary: t.summary, company: t.company?.name || '', companyId: t.company?.id || null } : null; }
  const t = await quality.soft(cw.get(`/service/tickets/${Number(id)}`, { fields: 'id,summary,company,board' }), '/service/tickets/', null);
  if (!t || !require('./boardscope').visible(t)) return null;
  return { id: t.id, summary: t.summary, company: t.company?.name || '', companyId: t.company?.id || null };
}
// After a note or time entry: remember the ticket in today's list. It does NOT change the
// active ticket or the site: only the labeled buttons on the Onsite screen do that.
async function touch(email, ticketId) {
  const cur = await get(email);
  if (!cur?.on) return;
  const t = await ticketInfo(ticketId);
  if (!t) return;
  const at = new Date().toISOString();
  const tickets = [{ ...t, at }, ...(cur.tickets || []).filter((x) => x.id !== t.id)].slice(0, 12);
  await put({ ...cur, tickets, updated: at });
}

module.exports = { all, get, setOn, setTicket, clearCurrent, restore, ticketInfo, touch };

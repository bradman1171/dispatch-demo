// Links incident notices (Blackpoint, Barracuda) to ConnectWise tickets, and creates a ticket when
// there isn't one yet. Settings: the "incident" queue in config/queues.json (ticketBoard).
//
// Company identity is canonical, never guessed:
//   1. config/incident-companies.json maps "<source>:<tenantId>" -> ConnectWise company id, or
//   2. exactly one active ConnectWise company has the tenant's exact name.
// Otherwise the incident has no company: it isn't linked to any ticket and a ticket can't be created
// from it (the tech is told to add the mapping). Tickets only ever match incidents of the SAME
// company id, so one client's notice can never attach to another client's ticket.
//
// Durable idempotency: one ticket per (source, tenant, company, incident). A conditional insert in
// the dispatchincidents table (DISPATCH_DB) decides the single winner across concurrent requests,
// instances and restarts; ConnectWise is also searched for the "IR <id>" reference before creating.
const cw = require('./connectwise');
const sample = require('./sample');
const tables = require('./tables');
const queues = require('../config/queues.json');

const cfg = () => queues.queues.find((q) => q.id === 'incident') || {};
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ref = (incident) => `IR ${incident.id}`; // put in the ticket summary so it matches next time
let mapping = {};
try { mapping = require('../config/incident-companies.json').map || {}; } catch { mapping = {}; }

function words(s) {
  return norm(s).split(' ').filter((w) => w.length > 3 && !['email', 'from', 'alert', 'alerts', 'your'].includes(w));
}

// ---- company resolution ----
const companyCache = new Map(); // name -> { at, company|null }
async function companyByExactName(name) {
  const key = norm(name);
  if (!key) return null;
  const hit = companyCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.company;
  let company = null;
  if (!cw.isConfigured()) {
    const list = sample.companies().filter((c) => norm(c.name) === key);
    company = list.length === 1 ? { id: list[0].id, name: list[0].name } : null;
  } else {
    const rows = await cw.get('/company/companies', { conditions: `name="${String(name).replace(/["\\]/g, '')}" and deletedFlag=false`, fields: 'id,name', pageSize: 5 });
    const exact = (rows || []).filter((c) => norm(c.name) === key);
    company = exact.length === 1 ? { id: exact[0].id, name: exact[0].name } : null; // 0 or 2+ = not canonical
  }
  companyCache.set(key, { at: Date.now(), company });
  return company;
}
async function resolveCompany(incident) {
  const mapped = mapping[`${incident.source}:${incident.tenantId}`];
  if (mapped && /^\d+$/.test(String(mapped.companyId ?? mapped))) return { id: Number(mapped.companyId ?? mapped), name: mapped.name || incident.client, via: 'mapping' };
  const c = await companyByExactName(incident.client);
  return c ? { ...c, via: 'name' } : null;
}

// A ticket matches when it's for the SAME company id and either carries our IR reference, or
// mentions the source or most of the incident's key words, and was opened around or after it.
function matches(incident, companyId, t) {
  if (companyId == null || Number(t.company?.id) !== Number(companyId)) return false;
  const summary = norm(t.summary);
  if (summary.includes(norm(ref(incident)))) return true;
  const opened = new Date(t.dateEntered || t._info?.dateEntered).getTime();
  if (incident.created && opened < new Date(incident.created).getTime() - 2 * 86400000) return false;
  if (summary.includes(norm(incident.source))) return true;
  const w = words(incident.title);
  return w.length > 0 && w.filter((x) => summary.includes(x)).length >= Math.ceil(w.length * 0.6);
}

// Adds { companyId, companyKnown, ticket } to each incident.
async function attachTickets(incidents) {
  if (!incidents.length) return incidents;
  for (const i of incidents) {
    const c = await resolveCompany(i).catch(() => null);
    i.companyId = c?.id ?? null; i.companyKnown = !!c;
  }
  let tickets = [];
  if (!cw.isConfigured()) {
    tickets = sample.snapshot(sample.BOARDS.map((b) => b.name)).open.map((t) => ({ ...t, company: { ...t.company, id: t.company?.id ?? sample.companies().find((c) => c.name === t.company?.name)?.id } }));
  } else {
    const oldest = Math.min(...incidents.map((i) => new Date(i.created || Date.now()).getTime()));
    const since = new Date(oldest - 2 * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    tickets = await cw.getAll('/service/tickets', {
      conditions: `dateEntered>=[${since}]${require('./boardscope').excludeCondition()}`,
      fields: 'id,summary,company,dateEntered,closedFlag,status',
      orderBy: 'dateEntered desc',
    }, 5);
  }
  for (const i of incidents) {
    const t = tickets.find((x) => matches(i, i.companyId, x)) || (createdMem.get(keyOf(i, i.companyId))?.ticket ?? null);
    i.ticket = t ? { id: t.id, summary: t.summary, closed: !!t.closedFlag, link: cw.isConfigured() ? cw.ticketUrl(t.id) : null } : null;
  }
  return incidents;
}

// ---- durable "one ticket per incident" ----
const keyOf = (incident, companyId) => `${incident.source}|${incident.tenantId || '-'}|${companyId}|${incident.id}`.toLowerCase();
const rowKey = (k) => encodeURIComponent(k).slice(0, 500);
const createdMem = new Map(); // key -> { state, at, ticket }
const STALE = 3 * 60000;

async function claim(k) {
  const c = await tables.table('dispatchincidents');
  const now = Date.now();
  if (c) {
    try { await c.createEntity({ partitionKey: 'ir', rowKey: rowKey(k), state: 'pending', at: now }); return { won: true }; }
    catch (err) {
      if (err.statusCode !== 409) throw err;
      const e = await c.getEntity('ir', rowKey(k));
      if (e.state === 'done') return { won: false, ticket: JSON.parse(e.ticket || 'null') };
      if (now - e.at < STALE) return { won: false };
      await c.updateEntity({ partitionKey: 'ir', rowKey: rowKey(k), state: 'pending', at: now }, 'Replace', { etag: e.etag }); // stale claim (crash): take it over
      return { won: true, recovered: true };
    }
  }
  const e = createdMem.get(k);
  if (e?.state === 'done') return { won: false, ticket: e.ticket };
  if (e && now - e.at < STALE) return { won: false };
  createdMem.set(k, { state: 'pending', at: now });
  return { won: true, recovered: !!e };
}
async function settle(k, ticket) {
  const c = await tables.table('dispatchincidents');
  if (c) {
    if (ticket) await c.upsertEntity({ partitionKey: 'ir', rowKey: rowKey(k), state: 'done', at: Date.now(), ticket: JSON.stringify(ticket) }, 'Replace');
    else await c.deleteEntity('ir', rowKey(k)).catch(() => {});
  }
  if (ticket) createdMem.set(k, { state: 'done', at: Date.now(), ticket }); else createdMem.delete(k);
}
// A ticket already in ConnectWise with this incident's reference, for the same company.
async function findExisting(incident, companyId) {
  if (!cw.isConfigured()) return null;
  const rows = await cw.get('/service/tickets', { conditions: `company/id=${Number(companyId)} and summary like "%${ref(incident).replace(/["\\%]/g, '')}%"`, fields: 'id,summary,company,closedFlag', pageSize: 5 });
  const t = (rows || []).find((x) => Number(x.company?.id) === Number(companyId));
  return t ? { id: t.id, summary: t.summary, closed: !!t.closedFlag, link: cw.ticketUrl(t.id) } : null;
}

const fail = (status, message, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

async function createTicket(incident, userEmail) {
  const board = cfg().ticketBoard || 'Helpdesk';
  if (require('./boardscope').isPrivateBoard(board)) throw fail(400, 'The incident ticket board is a private board. Change ticketBoard in queues.json.', 'private-board');
  const company = await resolveCompany(incident);
  if (!company) throw fail(400, `“${incident.client}” isn’t linked to exactly one ConnectWise company, so Dispatch won’t guess. Add it to config/incident-companies.json (${incident.source}:${incident.tenantId || '?'}) or create the ticket in ConnectWise.`, 'company-unresolved');
  const k = keyOf(incident, company.id);
  const c = await claim(k);
  if (!c.won) {
    if (c.ticket) throw fail(409, `Ticket #${c.ticket.id} already exists for this incident.`, 'exists', { ticket: c.ticket });
    throw fail(409, 'Someone is creating the ticket for this incident right now.', 'in-progress');
  }
  try {
    // After a crash mid-create, ConnectWise may already have it: look before creating again.
    const existing = await findExisting(incident, company.id);
    if (existing) { await settle(k, existing); throw fail(409, `Ticket #${existing.id} already exists for this incident.`, 'exists', { ticket: existing }); }
    const summary = `${incident.source}: ${incident.title}`.slice(0, 100 - ref(incident).length - 3) + ` (${ref(incident)})`;
    const description = [
      `${incident.source} incident notice`,
      `Client: ${incident.client}`,
      `What happened: ${incident.title}`,
      incident.detail ? `Details: ${incident.detail}` : '',
      incident.created ? `Opened in ${incident.source}: ${new Date(incident.created).toLocaleString('en-US', { timeZone: process.env.DASHBOARD_TZ || 'America/Boise' })}` : '',
      `Status in ${incident.source}: ${incident.status}`,
      '',
      `Created from Acme Dispatch by ${userEmail}.`,
    ].join('\n');
    let t;
    if (!cw.isConfigured()) {
      t = { id: 452000 + Math.floor(Math.random() * 900), summary, company: { id: company.id } };
    } else {
      t = await cw.post('/service/tickets', { summary, board: { name: board }, company: { id: company.id }, initialDescription: description });
    }
    if (!t?.id || (t.company?.id != null && Number(t.company.id) !== Number(company.id))) throw fail(502, 'ConnectWise didn’t confirm the new ticket. Check ConnectWise before trying again.', 'outcome-unknown');
    const ticket = { id: t.id, summary: t.summary, closed: false, link: cw.isConfigured() ? cw.ticketUrl(t.id) : null };
    await settle(k, ticket);
    return { ...ticket, board, companyId: company.id };
  } catch (err) {
    // Nothing written (or we know the existing ticket): free or settle the claim. Unknown outcome: keep it
    // claimed so a second click can't make a duplicate; it expires after a few minutes and is re-checked.
    if (err.code !== 'exists' && err.code !== 'outcome-unknown') await settle(k, null);
    throw err;
  }
}

module.exports = { attachTickets, createTicket, resolveCompany, matches, ticketBoard: () => cfg().ticketBoard || 'Helpdesk', _reset: () => { createdMem.clear(); companyCache.clear(); } };

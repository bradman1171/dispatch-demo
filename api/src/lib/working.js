// "Working on This": one active ticket per technician (section 3).
//
// One record per technician: { email, name, ticketId, summary, company, board, since }.
// Helpdesk, Onsite, technician activity and the green indicator all read this record, so they
// can never disagree.
//
//   start(B)  Assign me (reusing an existing assignment), set B to its board's In Progress, make B
//             my active ticket. If I was working A, A is turned off only after B succeeds.
//   stop      Clear my indicator and remove only my undated assignment. The ticket's status, other
//             technicians and my dated bookings are left alone (decision 4).
//
// Concurrency: one change at a time per technician on this instance, plus a version check on the
// database row across instances, so two tabs or two clicks can't leave two active tickets.
// Every activation is also logged for "Worked on Today" (section 7).
const tables = require('./tables');
const schedule = require('./schedule');
const workflows = require('./workflows');
const locks = require('./locks');

const TABLE = 'dispatchteam';
const PART = 'working';
const ACT = 'activity';
const lc = (e) => String(e || '').trim().toLowerCase();
const mem = new Map();
const memLog = [];

const fail = (status, msg, code, extra = {}) => Object.assign(new Error(msg), { status, code, ...extra });

async function read(email) {
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) return { rec: mem.get(e) || null, etag: null };
  try {
    const row = await c.getEntity(PART, encodeURIComponent(e));
    return { rec: JSON.parse(row.json || 'null'), etag: row.etag };
  } catch (err) { if (err?.statusCode === 404) return { rec: null, etag: null }; throw err; }
}

// Write only if nobody else changed the row since we read it (412 = someone did).
async function write(email, rec, etag) {
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) { if (rec) mem.set(e, rec); else mem.delete(e); return; }
  const entity = { partitionKey: PART, rowKey: encodeURIComponent(e), json: JSON.stringify(rec) };
  try {
    if (etag) await c.updateEntity(entity, 'Replace', { etag });
    else await c.createEntity(entity);
  } catch (err) {
    if (err?.statusCode === 412 || err?.statusCode === 409) throw fail(409, 'Your working ticket changed in another tab a moment ago. Refresh and try again.', 'working-conflict');
    throw err;
  }
}

async function all() {
  const c = await tables.table(TABLE);
  const out = [];
  if (!c) out.push(...mem.values());
  else for await (const e of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${PART}'` } })) { try { const r = JSON.parse(e.json || 'null'); if (r?.ticketId) out.push(r); } catch { /* skip */ } }
  return out.filter((r) => r && r.ticketId);
}
async function get(email) { return (await read(email)).rec; }

// Activity log for Worked on Today: saved time, saved note, or explicit working activation.
async function logActivity({ email, name, ticketId, kind, at = new Date().toISOString(), summary = '' }) {
  const row = { email: lc(email), name: name || lc(email), ticketId: Number(ticketId), kind, at, summary: String(summary || '').slice(0, 140) };
  const c = await tables.table(TABLE);
  if (!c) { memLog.push(row); if (memLog.length > 2000) memLog.splice(0, memLog.length - 2000); return row; }
  const rk = `${at}-${Math.random().toString(36).slice(2, 8)}`;
  // Two copies: by ticket (Worked on Today) and by person (Untracked Today suggestions).
  await c.createEntity({ partitionKey: `${ACT}-${Number(ticketId)}`, rowKey: rk, json: JSON.stringify(row) }).catch(() => {});
  await c.createEntity({ partitionKey: `${ACT}-u-${encodeURIComponent(lc(email))}`, rowKey: rk, json: JSON.stringify(row) }).catch(() => {});
  return row;
}
// This technician's own activity since a time: tickets started, notes, time entries (newest last).
async function myActivity(email, sinceIso) {
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) return memLog.filter((r) => r.email === e && r.at >= sinceIso);
  const out = [];
  for await (const x of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${ACT}-u-${encodeURIComponent(e).replace(/'/g, "''")}' and RowKey ge '${sinceIso}'` } })) { try { out.push(JSON.parse(x.json)); } catch { /* skip */ } }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
async function activityFor(ticketId, sinceIso) {
  const c = await tables.table(TABLE);
  if (!c) return memLog.filter((r) => r.ticketId === Number(ticketId) && r.at >= sinceIso);
  const out = [];
  for await (const e of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${ACT}-${Number(ticketId)}' and RowKey ge '${sinceIso}'` } })) { try { out.push(JSON.parse(e.json)); } catch { /* skip */ } }
  return out;
}

// Remove only this technician's undated assignment(s). Dated bookings stay (reported back).
async function removeMine(ticketId, me) {
  const mine = (await schedule.loadResources(ticketId)).filter((r) => lc(r.member) === lc(me.identifier) && !r.done);
  const undated = mine.filter((r) => !r.start);
  const kept = mine.filter((r) => r.start && Date.parse(r.end || r.start) > Date.now());
  for (const r of undated) await schedule.removeResource(ticketId, r.id);
  return { removed: undated.length, keptBookings: kept.length };
}

// Turn off: clear the indicator; optionally remove my assignment. Status is never touched.
async function stop(email, me, { removeAssignment = true, onlyTicketId = null } = {}) {
  return locks.withTicket(`work:${lc(email)}`, async () => {
    const { rec, etag } = await read(email);
    if (!rec?.ticketId || (onlyTicketId && Number(onlyTicketId) !== Number(rec.ticketId))) {
      // Not my active ticket: leaving it may still take me off it.
      if (onlyTicketId && removeAssignment) return { stopped: null, ...(await locks.withTicket(onlyTicketId, () => removeMine(onlyTicketId, me))) };
      return { stopped: null, removed: 0, keptBookings: 0 };
    }
    let res = { removed: 0, keptBookings: 0 };
    if (removeAssignment) res = await locks.withTicket(rec.ticketId, () => removeMine(rec.ticketId, me));
    await write(email, null, etag);
    return { stopped: rec.ticketId, ...res };
  });
}

// Turn on (or switch). Returns { ok, ticketId, steps, status, previous }.
async function start(email, me, ticket, { force = false } = {}) {
  const id = Number(ticket.id);
  return locks.withTicket(`work:${lc(email)}`, async () => {
    const { rec, etag } = await read(email);
    if (rec?.ticketId === id) return { ok: true, ticketId: id, steps: [{ step: 'working', ok: true, skipped: true }], status: null, previous: null, record: rec };
    const taken = await locks.withTicket(id, () => workflows.take(id, me, { force }));
    if (!taken.ok) return { ...taken, ticketId: id, previous: rec?.ticketId || null };
    const next = { email: lc(email), name: me.name || lc(email), ticketId: id, summary: String(ticket.summary || '').slice(0, 200), company: String(ticket.company || '').slice(0, 120), board: String(ticket.board || '').slice(0, 80), since: new Date().toISOString() };
    await write(email, next, etag);
    // Only now that B is mine and In Progress: turn A off (my assignment only; its status stays).
    let previous = null;
    if (rec?.ticketId && rec.ticketId !== id) {
      try { previous = { ticketId: rec.ticketId, ...(await locks.withTicket(rec.ticketId, () => removeMine(rec.ticketId, me))) }; }
      catch (err) { previous = { ticketId: rec.ticketId, error: err.message }; }
    }
    await logActivity({ email, name: me.name, ticketId: id, kind: 'working', summary: ticket.summary });
    return { ...taken, ticketId: id, previous, record: next };
  });
}

module.exports = { myActivity, get, all, start, stop, removeMine, logActivity, activityFor, _reset: () => { mem.clear(); memLog.length = 0; } };

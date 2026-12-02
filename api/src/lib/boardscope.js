// Board-level authorization: ConnectWise boards Dispatch must never show or change.
// One place decides it, and every list, search, aggregate, cache and write uses it.
//
// Private boards = queues.json "privateBoards" + the PRIVATE_BOARDS app setting (comma-separated).
// Their tickets are "not found" everywhere: ticket views, writes, search, boards, counts, gauges,
// time and calendar entries (shown as "Private ticket" without a summary).
//
// Fails closed: when private boards are set and we can't tell which board a ticket is on (row has
// no board, or ConnectWise didn't answer), the ticket is treated as private.
const cw = require('./connectwise');

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
function privateNames() {
  const fromCfg = require('../config/queues.json').privateBoards || [];
  const fromEnv = String(process.env.PRIVATE_BOARDS || '').split(',');
  const seen = new Map();
  for (const n of [...fromCfg, ...fromEnv]) { const k = norm(n); if (k && !seen.has(k)) seen.set(k, String(n).replace(/\s+/g, ' ').trim()); }
  return seen; // normalized -> name as written
}
const privateSet = () => new Set(privateNames().keys());
const any = () => privateSet().size > 0;
const isPrivateBoard = (name) => privateSet().has(norm(name));
const boardOf = (t) => t?.board?.name ?? t?.board ?? null;

// Visible = not on a private board. Rows with no board are hidden while private boards are set.
function visible(t) {
  if (!any()) return true;
  const b = boardOf(t);
  if (b == null || b === '') return false;
  return !isPrivateBoard(typeof b === 'string' ? b : b?.name);
}
const filterTickets = (rows) => (rows || []).filter(visible);

// Extra ConnectWise condition that keeps private boards out of the query itself (so they never
// reach counts or caches). Empty when there are no private boards.
const esc = (v) => String(v).replace(/["\\]/g, '');
function excludeCondition() {
  const list = [...privateNames().values()];
  if (!list.length) return '';
  return ` and board/name not in (${list.map((n) => `"${esc(n)}"`).join(',')})`;
}
// Board names list without private ones (board pickers, queue config).
const filterBoardNames = (names) => (names || []).filter((n) => !isPrivateBoard(typeof n === 'string' ? n : n?.name));

// Ticket ids on private boards (open, or updated in the last 120 days), for things that only carry a
// ticket id: time entries and calendar entries. Cached 5 minutes; a failure throws (fail closed).
let idsCache = null;
async function privateTicketIds() {
  if (!any() || !cw.isConfigured()) return new Set();
  if (idsCache && Date.now() - idsCache.at < 5 * 60000) return idsCache.ids;
  const list = [...privateNames().values()];
  const since = new Date(Date.now() - 120 * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rows = await cw.getAll('/service/tickets', {
    conditions: `board/name in (${list.map((n) => `"${esc(n)}"`).join(',')}) and (closedFlag=false or lastUpdated>=[${since}])`,
    fields: 'id',
  }, 20);
  idsCache = { at: Date.now(), ids: new Set(rows.map((r) => Number(r.id))) };
  return idsCache.ids;
}
// Hide what time/calendar entries say about private tickets (keeps the time itself, so hours add up).
async function redactEntries(entries, idOf = (e) => e.ticketId) {
  if (!any()) return entries;
  const ids = await privateTicketIds();
  return entries.map((e) => (ids.has(Number(idOf(e))) ? { ...e, summary: 'Private ticket', company: '', notes: '', ticketId: null, private: true } : e));
}

// Single-ticket check before reading or changing it: null when allowed, else an HTTP response.
// Sample mode uses the sample ticket's board. ConnectWise errors fail closed (503, not "allowed").
async function checkTicketBoard(ticketId) {
  if (!any()) return null;
  let t;
  try {
    if (!cw.isConfigured()) t = require('./sample').find(ticketId);
    else t = await cw.get(`/service/tickets/${Number(ticketId)}`, { fields: 'id,board' });
  } catch (err) {
    if (err.status === 404) return { status: 404, jsonBody: { error: 'Ticket not found' } };
    return { status: 503, jsonBody: { error: 'Couldn’t check this ticket’s board in ConnectWise, so it stays hidden. Try again in a minute.' } };
  }
  if (!t || !visible(t)) return { status: 404, jsonBody: { error: 'Ticket not found' } };
  return null;
}

module.exports = { isPrivateBoard, visible, filterTickets, excludeCondition, filterBoardNames, privateTicketIds, redactEntries, checkTicketBoard, any, _reset: () => { idsCache = null; } };

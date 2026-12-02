// Short in-memory cache of board responses (functions/servicedesk.js), keyed "<live>|<queueId>", so
// many viewers don't hammer the ConnectWise API.
//
// S2: a save no longer throws away every board for everyone. invalidateTicket() drops only the boards
// that could have changed: any board whose cached copy has that ticket, any board that shows the
// ticket's (new) board, and My Tickets. clear() stays for board configuration changes.
const CACHE_MS = Number(process.env.CACHE_SECONDS || 60) * 1000;
const store = new Map();

function queueOf(key) {
  const id = String(key).split('|').slice(1).join('|');
  try { const cfg = require('../config/queues.json'); return (cfg.queues || cfg).find((q) => q.id === id) || null; } catch { return null; }
}

function invalidateTicket(ticketId, { boards = [] } = {}) {
  const id = Number(ticketId), names = new Set(boards.filter(Boolean).map((b) => String(b).toLowerCase()));
  let n = 0;
  for (const [k, v] of store) {
    const q = queueOf(k);
    const has = (v.body?.tickets || []).some((t) => Number(t.id) === id);
    const covers = q && (q.type === 'mine' || (names.size && (q.boards || []).some((b) => names.has(String(b).toLowerCase()))));
    if (has || covers) { store.delete(k); n++; }
  }
  return n;
}

module.exports = {
  get: (k) => store.get(k),
  set: (k, body) => store.set(k, { at: Date.now(), body }),
  fresh: (hit, ms = CACHE_MS) => Date.now() - hit.at < Math.min(ms, CACHE_MS),
  invalidateTicket,
  clear: () => store.clear(), // board configuration changed
  keys: () => [...store.keys()],
};

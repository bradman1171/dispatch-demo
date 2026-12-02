// Structured audit log for every change Dispatch makes (or tries to make) in ConnectWise.
// One JSON line per operation, written to the Functions log (Application Insights: search for
// "dispatch.audit"), and kept in the dispatchaudit table when DISPATCH_DB is set.
//
// Recorded: technician email, operation, ticket id, outcome (ok | partial | failed | denied |
// duplicate | conflict), timestamp, duration, a short error code, and safe ids (status id, entry id).
// Never recorded: note text, descriptions, contact details, file contents, keys or tokens.
const tables = require('./tables');

const SAFE = new Set(['statusId', 'entryId', 'memberId', 'boardId', 'companyId', 'hours', 'steps', 'feature', 'incident', 'source', 'replaced', 'key']);
function safeDetail(d) {
  const out = {};
  for (const [k, v] of Object.entries(d || {})) {
    if (!SAFE.has(k) || v == null) continue;
    out[k] = typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : String(v).slice(0, 120);
  }
  return out;
}

async function record(context, { user, op, ticketId = null, outcome, error, started, ...detail }) {
  const entry = {
    type: 'dispatch.audit',
    at: new Date().toISOString(),
    user: String(user || '').toLowerCase().slice(0, 120),
    op,
    ticketId: ticketId != null ? Number(ticketId) || null : null,
    outcome,
    ms: started ? Date.now() - started : undefined,
    error: error ? String(error.code || error.status || 'error').slice(0, 40) : undefined,
    attribution: require('./attribution').method(op), // section 32: how ConnectWise will show who did it
    ...safeDetail(detail),
  };
  try { (outcome === 'failed' ? context?.warn || context?.log : context?.log)?.call(context, JSON.stringify(entry)); } catch { /* logging must never break a save */ }
  try {
    const c = await tables.table('dispatchaudit');
    if (c) await c.createEntity({ partitionKey: entry.at.slice(0, 7), rowKey: `${entry.at}-${Math.random().toString(36).slice(2, 8)}`, json: JSON.stringify(entry) });
  } catch { /* best effort */ }
  return entry;
}

// Wraps one write: records ok / failed with timing. fn returns { outcome?, ...detail } or throws.
async function run(context, base, fn) {
  const started = Date.now();
  try {
    const r = await fn();
    await record(context, { ...base, started, outcome: r?.outcome || (r?.status >= 400 ? 'rejected' : 'ok'), ...(r?.audit || {}) });
    return r;
  } catch (err) {
    await record(context, { ...base, started, outcome: err.outcome || 'failed', error: err });
    throw err;
  }
}

module.exports = { record, run };

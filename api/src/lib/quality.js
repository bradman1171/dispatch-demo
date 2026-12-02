// Data quality for one API request: was everything we show complete, or did part of it fail?
//   complete     every ConnectWise call worked and every list was read to the end
//   partial      something optional failed, or a list was cut off at its page limit
//   stale        ConnectWise failed and an earlier copy (from the cache) is shown
//   unavailable  ConnectWise failed and there's nothing to show
//   sample       ConnectWise isn't connected: made-up demo data
// Handlers wrap their work in quality.track(); library code calls quality.note() / quality.soft()
// and doesn't need to pass anything around (AsyncLocalStorage follows the request).
const { AsyncLocalStorage } = require('node:async_hooks');

const als = new AsyncLocalStorage();

function track(fn) {
  const store = { issues: [] };
  return als.run(store, async () => {
    const result = await fn();
    return { result, quality: summarize(store) };
  });
}

function summarize(store) {
  const issues = [...new Set((store?.issues || []).map((i) => `${i.kind}: ${i.what}`))].slice(0, 10);
  return { status: issues.length ? 'partial' : 'complete', issues };
}

// kind: 'failed' (a call failed and was skipped) | 'truncated' (hit the page limit)
function note(kind, what) {
  const s = als.getStore();
  if (s) s.issues.push({ kind, what: String(what).slice(0, 120) });
}

// An optional piece of data: on failure record it and use the fallback instead of failing the request.
async function soft(promise, what, fallback = []) {
  try { return await (typeof promise === 'function' ? promise() : promise); }
  catch (err) {
    if (err?.status === 404) return fallback; // "not there" is an answer, not a failure
    note('failed', `${what}${err?.code ? ` (${err.code})` : ''}`); return fallback;
  }
}

// The quality block an API response carries.
function block(q, { live, stale, at } = {}) {
  if (live === false) return { status: 'sample', issues: [] };
  if (stale) return { status: 'stale', issues: q?.issues || [], asOf: at ? new Date(at).toISOString() : null };
  return q || { status: 'complete', issues: [] };
}

module.exports = { track, note, soft, block };

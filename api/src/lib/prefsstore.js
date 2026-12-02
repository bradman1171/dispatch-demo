// Per-person preferences (default board, hidden boards, columns, pod, sort, theme...),
// saved in Azure Table Storage, one row per signed-in email.
// Set DISPATCH_DB to the storage account's connection string.
// Without it: kept in memory (lost when the API restarts; each browser keeps a backup and puts it back).
const TABLE = process.env.GAUGES_PREFS_TABLE || 'dispatchprefs';
const MAX_BYTES = 30000; // Table Storage allows 64 KB per property (UTF-16)

const tables = require('./tables');
const client = () => tables.table(TABLE);
const isConfigured = tables.isConfigured;
const rowKey = (email) => encodeURIComponent(String(email).toLowerCase()).replace(/[%'.]/g, '_');

const memory = new Map(); // until the database is connected: rowKey -> { prefs, updatedAt }

async function get(email) {
  const c = await client();
  if (!c) { const m = memory.get(rowKey(email)); return { prefs: { ...(m?.prefs || {}) }, updatedAt: m?.updatedAt || null, storage: 'memory' }; }
  try {
    const e = await c.getEntity('user', rowKey(email));
    return { prefs: JSON.parse(e.prefs || '{}'), updatedAt: e.timestamp || null, storage: 'table' };
  } catch (err) {
    if (err.statusCode === 404) return { prefs: {}, updatedAt: null, storage: 'table' };
    throw err;
  }
}

// changes: { key: value } to set, value null = remove the key.
async function update(email, changes) {
  const cur = (await get(email)).prefs;
  for (const [k, v] of Object.entries(changes || {})) {
    if (!/^[a-zA-Z][\w.-]{0,40}$/.test(k)) continue;
    if (v === null || v === undefined) delete cur[k]; else cur[k] = v;
  }
  const json = JSON.stringify(cur);
  if (json.length > MAX_BYTES) throw Object.assign(new Error('Preferences are too large'), { status: 413 });
  const c = await client();
  if (!c) { const updatedAt = new Date().toISOString(); memory.set(rowKey(email), { prefs: cur, updatedAt }); return { prefs: cur, updatedAt, storage: 'memory' }; }
  await c.upsertEntity({ partitionKey: 'user', rowKey: rowKey(email), email: String(email).toLowerCase(), prefs: json }, 'Replace');
  return { prefs: cur, storage: 'table' };
}

module.exports = { get, update, isConfigured };

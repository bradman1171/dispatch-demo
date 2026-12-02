// Database for users, roles, preferences, templates, team settings and on-site check-ins.
// Azure Cosmos DB for Table (recommended) or Azure Table Storage: both use the same Tables API,
// so only the connection string differs. Set DISPATCH_DB (or the older GAUGES_STORAGE).
// Tables: dispatchprefs, dispatchteam, dispatchtemplates (created on first use).
const clients = new Map();
const connection = () => process.env.DISPATCH_DB || process.env.GAUGES_STORAGE || process.env.AZURE_STORAGE_CONNECTION_STRING || '';
const kind = () => (/\.table\.cosmos\.azure\.com|\.documents\.azure\.com/i.test(connection()) ? 'Azure Cosmos DB for Table' : 'Azure Table Storage');
const isConfigured = () => !!connection();

// Returns a TableClient for `name` (created on first use), or null when no database is set up.
function table(name) {
  if (!isConfigured()) return null;
  if (!clients.has(name)) {
    const p = (async () => {
      const { TableClient } = require('@azure/data-tables');
      const c = TableClient.fromConnectionString(connection(), name);
      await c.createTable().catch((e) => { if (e.statusCode !== 409) throw e; });
      return c;
    })().catch((e) => { clients.delete(name); throw e; });
    clients.set(name, p);
  }
  return clients.get(name);
}

module.exports = { table, isConfigured, kind };

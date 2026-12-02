// GET /api/prefs — the signed-in person's saved preferences.
// PATCH /api/prefs { changes: { key: value|null } } — save changes (null removes a key).
const { app } = require('@azure/functions');
const store = require('../lib/prefsstore');
const { requireUser } = require('../lib/guard');

app.http('prefs', {
  methods: ['GET', 'PATCH'], authLevel: 'anonymous', route: 'prefs',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    // Without the database connected, preferences are kept in the API's memory so phone and
    // desktop still share them; each browser keeps a backup and puts it back after a restart.
    try {
      if (request.method === 'GET') {
        const r = await store.get(user.userDetails);
        return { jsonBody: { ...r, user: user.userDetails } };
      }
      const body = await request.json().catch(() => ({}));
      const r = await store.update(user.userDetails, body.changes);
      return { jsonBody: { ok: true, storage: r.storage, updatedAt: r.updatedAt || null } };
    } catch (err) {
      context.error(err);
      return { status: err.status || 502, jsonBody: { error: err.message } };
    }
  },
});

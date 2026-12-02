// GET /api/team — team gauges: billed hours, late time entries, SmileBack.
// Each part works on its own: if SmileBack isn't set up, the rest still loads.
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const time = require('../lib/timeentries');
const smileback = require('../lib/smileback');
const sampleTeam = require('../lib/sampleteam');
const { requireUser } = require('../lib/guard');

const CACHE_MS = 5 * 60 * 1000;
let cache = null; // { at, body }

async function build() {
  const now = Date.now();
  const weekStart = time.weekStart(now);
  const out = { generatedAt: new Date(now).toISOString(), errors: {} };

  if (cw.isConfigured()) {
    try { out.time = { source: 'connectwise', ...(await time.loadLive(now)) }; } catch (err) { out.errors.time = err.message; }
  } else {
    out.time = { source: 'sample', ...sampleTeam.sampleTime(now) };
  }

  if (smileback.isConfigured()) {
    try { out.smileback = { source: 'smileback', ...(await smileback.loadLive(weekStart, now)) }; } catch (err) { out.errors.smileback = err.message; }
  } else {
    out.smileback = { source: 'sample', ...sampleTeam.sampleSmile(weekStart, now) };
  }
  return out;
}

app.http('team', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'team',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    if (cache && Date.now() - cache.at < CACHE_MS && request.query.get('fresh') !== '1') return { jsonBody: cache.body };
    try {
      const body = await build();
      // Keep the last good part if a refresh of it failed.
      if (cache) {
        if (body.errors.time && cache.body.time) body.time = { ...cache.body.time, stale: true };
        if (body.errors.smileback && cache.body.smileback) body.smileback = { ...cache.body.smileback, stale: true };
      }
      Object.values(body.errors).forEach((m) => context.error(m));
      cache = { at: Date.now(), body };
      return { jsonBody: body };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

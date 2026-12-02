// GET /api/company-tickets?company=<name> — every open ticket for one company, on every
// board (except private boards). Used by the company filter at the top of Gauges.
// GET /api/company-tickets?all=1 — every open ticket on every board (Onsite tab, All companies).
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const { loadOpen } = require('../lib/opentickets');
const { addResolveBy } = require('../lib/sla');
const { slim } = require('../lib/metrics');
const quality = require('../lib/quality');
const { requireUser } = require('../lib/guard');
const scope = require('../lib/boardscope');

const cache = new Map(); // name -> { at, body }

app.http('companyTickets', {
  methods: ['GET'], authLevel: 'anonymous', route: 'company-tickets',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const all = request.query.get('all') === '1';
    const name = all ? '' : String(request.query.get('company') || '').trim();
    if (!all && (!name || name.length > 120)) return { status: 400, jsonBody: { error: 'Pick a company' } };
    const key = all ? '*all*' : name.toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60000 && request.query.get('fresh') !== '1') return { jsonBody: hit.body };
    try {
      const { result: rows, quality: q } = await quality.track(async () => {
      let rows;
      if (cw.isConfigured()) {
        rows = await loadOpen(all ? 'closedFlag=false' : `closedFlag=false and company/name="${name.replace(/["\\]/g, '')}"`, all ? 10 : 3);
      } else {
        rows = sample.all().filter((t) => !t.closedFlag && (all || (t.company?.name || '').toLowerCase() === key));
        await addResolveBy(rows);
      }
      return rows;
      });
      const now = Date.now();
      const tickets = scope.filterTickets(rows).map((t) => slim(t, now))
        .sort((a, b) => (a.minsToResolve ?? Infinity) - (b.minsToResolve ?? Infinity));
      const body = { company: name, all, generatedAt: new Date(now).toISOString(), tickets, quality: quality.block(q, { live: cw.isConfigured() }) };
      cache.set(key, { at: Date.now(), body });
      if (cache.size > 100) cache.delete(cache.keys().next().value);
      return { jsonBody: body };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

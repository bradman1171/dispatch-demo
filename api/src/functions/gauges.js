// GET /api/gauges?board=service|onsite — gauge widgets for the Service Board and Onsite tabs.
const { app } = require('@azure/functions');
const boards = require('../lib/gaugeboards');
const { requireUser, writesEnabled } = require('../lib/guard');
const quality = require('../lib/quality');
const cw = require('../lib/connectwise');
const { publicQueues, defaultQueueId } = require('../lib/pods');

const CACHE_MS = 2 * 60 * 1000;
const cache = new Map();

app.http('gauges', {
  methods: ['GET'], authLevel: 'anonymous', route: 'gauges',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    await require('../lib/admin').getSettings().catch(() => null); // board edits
    const board = request.query.get('board');
    const fn = { service: boards.serviceBoard, onsite: boards.onsiteBoard }[board];
    if (!fn) return { status: 400, jsonBody: { error: 'Unknown board' } };
    const hit = cache.get(board);
    const extras = () => ({ queues: publicQueues(), defaultQueue: defaultQueueId, writes: writesEnabled(), ticketLink: cw.isConfigured() ? cw.ticketUrl('{id}') : null, source: cw.isConfigured() ? 'live' : 'sample' });
    if (hit && Date.now() - hit.at < CACHE_MS && request.query.get('fresh') !== '1') return { jsonBody: { ...hit.body, ...extras() } };
    try {
      const { result, quality: q } = await quality.track(fn);
      const body = { ...result, ...extras(), quality: quality.block(q, { live: cw.isConfigured() }) };
      cache.set(board, { at: Date.now(), body });
      return { jsonBody: body };
    } catch (err) {
      context.error(err);
      if (hit) return { jsonBody: { ...hit.body, stale: true, quality: quality.block(hit.body.quality, { stale: true, at: hit.at }) } };
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

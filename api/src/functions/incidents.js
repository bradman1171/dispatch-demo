// Incident Response — open notices pulled only from the Blackpoint and Barracuda
// Email Protection APIs (no ConnectWise boards, no sample data in production).
//   GET  /api/incidents          one list, each linked to its ConnectWise ticket if one exists
//   POST /api/incidents/ticket   { id } — create a ConnectWise ticket for an incident
// For local development only, DEV_SAMPLE_INCIDENTS=true shows made-up notices for
// sources without keys.
const { app } = require('@azure/functions');
const blackpoint = require('../lib/blackpoint');
const barracuda = require('../lib/barracuda');
const { sampleIncidents } = require('../lib/sampleincidents');
const { attachTickets, createTicket, ticketBoard } = require('../lib/irtickets');
const { requireUser, requireTech, memberFor, memberOrNull, writesEnabled } = require('../lib/guard');
const { publicQueues, defaultQueueId } = require('../lib/pods');
const cw = require('../lib/connectwise');

const CACHE_MS = 2 * 60 * 1000;
let cache = null;
const devSample = () => process.env.DEV_SAMPLE_INCIDENTS === 'true';

async function loadSource(name, mod, now) {
  if (!mod.isConfigured()) {
    if (devSample()) return { name, source: 'sample', incidents: sampleIncidents(name, now) };
    return { name, source: 'missing', incidents: [] };
  }
  try {
    const r = await mod.loadOpen(now);
    return { name, source: 'live', incidents: r.incidents, tenantCount: r.tenantCount, warnings: r.errors.slice(0, 5) };
  } catch (err) {
    const old = cache?.body.sources.find((s) => s.name === name);
    if (old && old.source === 'live') return { ...old, stale: true, error: err.message };
    return { name, source: 'error', incidents: [], error: err.message };
  }
}

async function build(context) {
  const now = Date.now();
  const sources = await Promise.all([loadSource('Blackpoint', blackpoint, now), loadSource('Barracuda', barracuda, now)]);
  sources.forEach((s) => s.error && context.error(`${s.name}: ${s.error}`));
  const incidents = sources.flatMap((s) => s.incidents).sort((a, b) => new Date(b.created || 0) - new Date(a.created || 0));
  let ticketLookup = 'ok';
  try { await attachTickets(incidents); } catch (err) { ticketLookup = err.message; context.error(err); }
  return {
    generatedAt: new Date(now).toISOString(),
    queue: { id: 'incident', name: 'Incident Response', pods: false, type: 'incidents' },
    sources: sources.map(({ incidents: list, ...s }) => ({ ...s, count: list.length })),
    ticketLookup,
    ticketBoard: ticketBoard(),
    incidents,
  };
}

app.http('incidents', {
  methods: ['GET'], authLevel: 'anonymous', route: 'incidents',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    await require('../lib/admin').getSettings().catch(() => null); // board edits
    const me = await memberOrNull(user.userDetails);
    const extras = { me, queues: publicQueues(), defaultQueue: defaultQueueId, writes: writesEnabled(), connectwise: cw.isConfigured() };
    if (cache && Date.now() - cache.at < CACHE_MS && request.query.get('fresh') !== '1') return { jsonBody: { ...cache.body, ...extras } };
    const body = await build(context);
    cache = { at: Date.now(), body };
    return { jsonBody: { ...body, ...extras } };
  },
});

app.http('incidentTicket', {
  methods: ['POST'], authLevel: 'anonymous', route: 'incidents/ticket',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'incidents');
    if (error) return error;
    await require('../lib/admin').getSettings().catch(() => null); // board edits
    const { id } = await request.json().catch(() => ({}));
    if (!cache) cache = { at: Date.now(), body: await build(context) };
    const incident = cache.body.incidents.find((i) => i.id === id);
    if (!incident) return { status: 404, jsonBody: { error: 'That incident is no longer open. Refresh and try again.' } };
    if (incident.ticket && !incident.ticket.closed) return { status: 409, jsonBody: { error: `Ticket #${incident.ticket.id} already exists for this incident.`, code: 'exists', ticket: incident.ticket } };
    try {
      const t = await require('../lib/audit').run(context, { user: user.userDetails, op: 'incident.ticket', incident: incident.id, source: incident.source }, async () => {
        const x = await createTicket(incident, user.userDetails);
        return { ...x, audit: { entryId: x.id, companyId: x.companyId } };
      });
      incident.ticket = { id: t.id, summary: t.summary, closed: false, link: t.link };
      return { status: 201, jsonBody: { ok: true, ticket: incident.ticket, board: t.board } };
    } catch (err) {
      if (err.ticket) incident.ticket = err.ticket;
      return { status: err.status && err.status < 600 ? err.status : 502, jsonBody: { error: err.message, code: err.code || null, ticket: err.ticket || null } };
    }
  },
});

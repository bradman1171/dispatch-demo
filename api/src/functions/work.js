// "Working on This" (section 3) and "Worked on Today" (section 7).
//   GET  /api/work                                  my active ticket (or null)
//   POST /api/work { action: 'start', ticketId, force? }      assign me (reuse), In Progress, my active ticket;
//                                                             switching turns the previous one off after this succeeds
//   POST /api/work { action: 'stop', ticketId?, removeAssignment? }   clear my indicator; remove only my undated assignment
//   GET  /api/tickets/{id}/today                    other technicians who worked this ticket during today's Helpdesk day
const { app } = require('@azure/functions');
const { requireUser, requireTech, checkTicketBoard } = require('../lib/guard');
const working = require('../lib/working');
const workflows = require('../lib/workflows');
const audit = require('../lib/audit');
const cache = require('../lib/cache');
const { zoned, fromLocal } = require('../lib/sla');

const bad = (status, error, code) => ({ status, jsonBody: { error, code: code || null } });
const validId = (v) => /^\d{1,10}$/.test(String(v));
const failed = (err) => ({ status: err.status || 502, jsonBody: { error: err.message, code: err.code || null } });

app.http('work', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'work',
  handler: async (request, context) => {
    if (request.method === 'GET') {
      const { user, error } = await requireUser(request);
      if (error) return error;
      try { return { jsonBody: { working: await working.get(user.userDetails) } }; } catch (err) { return failed(err); }
    }
    const body = await request.json().catch(() => ({}));
    const { user, me, error } = await requireTech(request, 'assign');
    if (error) return error;
    try {
      if (body.action === 'start') {
        if (!validId(body.ticketId)) return bad(400, 'Bad ticket id');
        const hidden = await checkTicketBoard(body.ticketId); if (hidden) return hidden;
        const t = await workflows.readTicket(body.ticketId);
        if (t.closedFlag) return bad(409, 'This ticket is closed', 'closed');
        const r = await audit.run(context, { user: user.userDetails, op: 'work.start', ticketId: body.ticketId }, async () => {
          const x = await working.start(user.userDetails, me, { id: t.id, summary: t.summary, company: t.company?.name || '', board: t.board?.name || '' }, { force: body.force === true });
          return { ...x, outcome: x.ok ? 'ok' : x.partial ? 'partial' : 'failed' };
        });
        cache.invalidateTicket(body.ticketId, { boards: [t.board?.name] });
        if (r.previous) cache.invalidateTicket(r.previous); // my assignment came off the previous one
        return { status: r.ok ? 200 : r.partial ? 207 : 502, jsonBody: { ok: r.ok, partial: !!r.partial, steps: r.steps, status: r.status, previous: r.previous, working: r.ok ? r.record : await working.get(user.userDetails) } };
      }
      if (body.action === 'stop') {
        if (body.ticketId != null && !validId(body.ticketId)) return bad(400, 'Bad ticket id');
        const r = await audit.run(context, { user: user.userDetails, op: 'work.stop', ticketId: body.ticketId || null }, async () => ({ ...(await working.stop(user.userDetails, me, { removeAssignment: body.removeAssignment !== false, onlyTicketId: body.ticketId || null })), outcome: 'ok' }));
        cache.invalidateTicket(r.stopped || body.ticketId || 0);
        return { jsonBody: { ok: true, stopped: r.stopped, removed: r.removed, keptBookings: r.keptBookings, working: await working.get(user.userDetails) } };
      }
      return bad(400, 'Unknown action');
    } catch (err) { return failed(err); }
  },
});

// Start of today's Helpdesk day in the configured Helpdesk time zone (DASHBOARD_TZ).
function helpdeskDayStart(now = new Date()) {
  const z = zoned(now.getTime());
  return new Date(fromLocal(z.y, z.m, z.d, 0));
}

app.http('ticketToday', {
  methods: ['GET'], authLevel: 'anonymous', route: 'tickets/{id}/today',
  handler: async (request) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    try {
      const since = helpdeskDayStart().toISOString();
      const rows = await working.activityFor(id, since);
      const mine = String(user.userDetails).toLowerCase();
      const latest = new Map();
      for (const r of rows) { if (r.email === mine) continue; const p = latest.get(r.email); if (!p || r.at >= p.at) latest.set(r.email, r); }
      const people = [...latest.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).map((r) => ({ email: r.email, name: r.name, kind: r.kind, at: r.at }));
      return { jsonBody: { ticketId: Number(id), since, people } };
    } catch (err) { return failed(err); }
  },
});

// GET /api/work/today?since=ISO — my own activity today (Untracked Today suggestions, section 29).
app.http('workToday', {
  methods: ['GET'], authLevel: 'anonymous', route: 'work/today',
  handler: async (request) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const since = String(request.query.get('since') || '');
    if (isNaN(Date.parse(since)) || Date.now() - Date.parse(since) > 2 * 86400000) return { status: 400, jsonBody: { error: 'Bad since' } };
    return { jsonBody: { activity: await working.myActivity(user.userDetails, new Date(since).toISOString()) } };
  },
});

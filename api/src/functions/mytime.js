// GET /api/mytime?from=<ISO>&to=<ISO> — the signed-in tech's time entries and schedule.
// Range is capped at 14 days.
const { app } = require('@azure/functions');
const mytime = require('../lib/mytime');
const { requireUser, requireTech, memberFor } = require('../lib/guard');
const chargecodes = require('../lib/chargecodes');

app.http('mytime', {
  methods: ['GET'], authLevel: 'anonymous', route: 'mytime',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const from = new Date(request.query.get('from'));
    const to = new Date(request.query.get('to'));
    if (isNaN(from) || isNaN(to) || to <= from) return { status: 400, jsonBody: { error: 'Bad date range' } };
    if (to - from > 14 * 86400000) return { status: 400, jsonBody: { error: 'Pick 14 days or fewer' } };
    let me;
    try { me = await memberFor(user.userDetails); } catch { return { status: 503, jsonBody: { error: 'ConnectWise didn’t answer, so your member record couldn’t be checked. Try again in a minute.', quality: { status: 'unavailable', issues: [] } } }; }
    if (!me) return { status: 400, jsonBody: { error: 'Your sign-in email didn’t match a ConnectWise member' } };
    try {
      return { jsonBody: { me: { identifier: me.identifier, name: me.name }, ...(await mytime.load(me, from, to)) } };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

// GET /api/time/codes — Acme's internal time codes (ConnectWise charge codes: Break, Proactive Improvements…).
app.http('timeCodes', {
  methods: ['GET'], authLevel: 'anonymous', route: 'time/codes',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try { return { jsonBody: { company: 'Acme', codes: await chargecodes.list() } }; } catch (err) { context.error(err); return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } }; }
  },
});

// POST /api/time/internal { codeId, start, end, notes } — log internal time (not on a ticket).
app.http('timeInternal', {
  methods: ['POST'], authLevel: 'anonymous', route: 'time/internal',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'time');
    if (error) return error;
    const body = await request.json().catch(() => ({}));
    try {
      return await require('../lib/idempotency').once(request, user.userDetails, 'time.internal', 0, body, () =>
        require('../lib/audit').run(context, { user: user.userDetails, op: 'time.internal' }, async () => {
          const r = await chargecodes.add(me, body);
          return { status: 201, jsonBody: { ok: true, code: r.code, hours: Math.round(r.hours * 100) / 100 }, audit: { hours: r.hours.toFixed(2) } };
        }));
    } catch (err) { return { status: err.status && err.status < 600 ? err.status : 502, jsonBody: { error: err.message, code: err.code || null } }; }
  },
});

// Section 31: My Scorecard. The signed-in technician's own week, from the same calculation as
// Admin › Billable % By Tech (lib/teamtime.summarize), so the two always agree. No member parameter:
// a technician can only ever get their own row.
app.http('myScorecard', {
  methods: ['GET'], authLevel: 'anonymous', route: 'mytime/scorecard',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    if (request.query.get('member')) return { status: 403, jsonBody: { error: 'You can only see your own scorecard' } };
    const week = request.query.get('week') || '';
    if (week && !/^\d{4}-\d{2}-\d{2}$/.test(week)) return { status: 400, jsonBody: { error: 'Bad week' } };
    let me;
    try { me = await memberFor(user.userDetails); } catch { return { status: 503, jsonBody: { error: 'ConnectWise didn’t answer. Try again in a minute.' } }; }
    if (!me) return { status: 400, jsonBody: { error: 'Your sign-in email didn’t match a ConnectWise member' } };
    try {
      const settings = await require('../lib/admin').getSettings();
      const all = await require('../lib/teamtime').load(week, { ...settings, showEveryone: true }, {});
      const id = String(me.identifier).toLowerCase();
      const row = all.techs.find((t) => String(t.member).toLowerCase() === id) || null;
      return { jsonBody: {
        weekStart: all.weekStart, weekEnd: all.weekEnd, days: all.days, metric: all.metric, goal: settings.billableGoal, isCurrentWeek: all.isCurrentWeek, source: all.source,
        trendWeeks: all.trend.map((w) => w.weekStart),
        me: row ? { name: row.name, logged: row.logged, billable: row.billable, pto: row.pto, pct: row.pct, noTime: row.noTime, late: row.late, entries: row.entries, daily: row.daily, trend: row.trend, missing: row.missing } : { name: me.name, logged: 0, billable: 0, pto: 0, pct: null, noTime: true, late: 0, entries: 0, daily: all.days.map(() => ({ hours: 0, billable: 0 })), trend: [null, null, null, null], missing: 0 },
      } };
    } catch (err) { context.error(err); return { status: 502, jsonBody: { error: err.message } }; }
  },
});

// Section 17: company holidays in a date range (for shading calendars; nothing else changes).
app.http('holidays', {
  methods: ['GET'], authLevel: 'anonymous', route: 'holidays',
  handler: async (request) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const from = String(request.query.get('from') || ''), to = String(request.query.get('to') || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from || Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 2) return { status: 400, jsonBody: { error: 'Bad date range' } };
    const region = request.query.get('region') === 'other' ? 'other' : 'utah';
    return { jsonBody: { region, holidays: require('../lib/holidays').between(from, to, { region }) } };
  },
});

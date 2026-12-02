// Who's checked in, for the strip on the Helpdesk board.
//   GET /api/presence                      helpdesk check-ins (green) + onsite techs (orange)
//   PUT /api/presence { helpdesk, since, current }  check in to / out of the Helpdesk; current = ticket you're working on (null clears)
const { app } = require('@azure/functions');
const presence = require('../lib/presence');
const onsite = require('../lib/onsite');
const cw = require('../lib/connectwise');
const teams = require('../lib/teams');
const users = require('../lib/users');
const working = require('../lib/working');
const { requireUser, memberFor, memberOrNull } = require('../lib/guard');

// Sample mode: a few teammates so the strip shows every pill type.
function samplePeople() {
  const since = new Date(Date.now() - 95 * 60000).toISOString();
  const call = { availability: 'Busy', activity: 'InACall', inCall: true };
  return {
    helpdesk: [{ email: 'vverton@sample', name: 'Vera Verton', since, sample: true, current: { id: 449312, summary: 'DMARC and DKIM setup', company: 'Lennox Dental' } }, { email: 'hralcrest@sample', name: 'Hayden Ralcrest', since, sample: true, call }],
    onsite: [{ email: 'zpreswood@sample', name: 'Zeke Preswood', company: 'Northgate Cedarline Ski Resort', ticket: null, since, sample: true }, { email: 'anorton@sample', name: 'Aurora Norton', company: 'Summitline Capital', ticket: null, since, sample: true, call }],
    calls: [{ email: 'ukinridge@sample', name: 'Ursula Kinridge', sample: true, call }],
  };
}

// Everyone whose Teams status we look at: Dispatch users, main admins, TEAMS_WATCH_EMAILS, and you.
async function teamEmails(myEmail) {
  const out = new Map(); // email -> name
  const snap = await users.load().catch(() => null);
  for (const [e, u] of snap?.users || []) out.set(e, u.name || '');
  for (const e of users.owners()) if (!out.has(e)) out.set(e, '');
  for (const e of String(process.env.TEAMS_WATCH_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) if (!out.has(e)) out.set(e, '');
  if (!out.has(myEmail)) out.set(myEmail, '');
  return out;
}
const nameFromEmail = (e) => e.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

app.http('presence', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'presence',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    try {
      const myEmail = String(user.userDetails).toLowerCase();
      if (request.method === 'PUT') {
        const body = await request.json().catch(() => ({}));
        const me = await memberOrNull(user.userDetails);
        // The working ticket comes from the working record (POST /api/work), never from here.
        await presence.set(user.userDetails, me?.name || user.userDetails, !!body.helpdesk, body.since, null);
        context.log(`Helpdesk check-${body.helpdesk ? 'in' : 'out'}: ${user.userDetails}`);
      }
      // Green indicator: one working record per technician (section 3).
      const work = new Map((await working.all()).map((w) => [w.email, { id: w.ticketId, summary: w.summary, company: w.company, board: w.board, since: w.since }]));
      const hd = (await presence.all()).map((p) => ({ email: p.email, name: p.name, since: p.since, current: work.get(p.email) || null, me: p.email === myEmail }));
      const os = (await onsite.all()).map((p) => ({ email: p.email, name: p.name, company: p.site?.company || (p.enRoute ? `En route to ${p.enRoute.company}` : '') || p.current?.company || '', enRoute: !!p.enRoute, ticket: p.current?.id || null, since: p.since, me: p.email === myEmail }));
      const extra = cw.isConfigured() ? { helpdesk: [], onsite: [], calls: [] } : samplePeople();
      // On a Teams call? (Microsoft Graph presence; only when the Teams app settings are there.)
      // Checked-in people get a split pill; anyone else on the team who's on a call gets a red pill.
      let calls = new Map();
      const team = teams.isConfigured() ? await teamEmails(myEmail) : new Map();
      if (teams.isConfigured()) {
        const all = new Set([...hd, ...os].map((p) => p.email).concat([...team.keys()]));
        try { calls = await teams.presenceFor([...all]); } catch (err) { context.warn(`Teams presence: ${err.message}`); }
      }
      const withCall = (p) => { const c = calls.get(p.email); return c?.inCall ? { ...p, call: c } : p; };
      const checkedIn = new Set([...hd, ...os].map((p) => p.email));
      const onCalls = [];
      for (const [email, c] of calls) {
        if (!c.inCall || checkedIn.has(email)) continue;
        let name = team.get(email) || '';
        if (!name) { const m = await memberFor(email).catch(() => null); name = m?.name && m.name !== email.split('@')[0] ? m.name : nameFromEmail(email); }
        onCalls.push({ email, name, call: c, me: email === myEmail });
      }
      onCalls.sort((a, b) => a.name.localeCompare(b.name));
      return { jsonBody: {
        helpdesk: [...hd.map(withCall), ...extra.helpdesk],
        onsite: [...os.map(withCall), ...extra.onsite],
        calls: [...onCalls, ...extra.calls],
        teams: teams.isConfigured(),
        me: { helpdesk: hd.find((p) => p.me) || null, working: work.get(myEmail) || null },
        working: [...work.entries()].map(([email, w]) => ({ email, ...w })),
      } };
    } catch (err) { context.error(err?.message || err); return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message } }; }
  },
});

// On-site check-ins (see lib/onsite.js).
//   GET  /api/onsite              who is on site now, and my check-in
//   PUT  /api/onsite { on }       turn On site on or off
//   POST /api/onsite/ticket { id } the ticket I'm on now (adds it to my list)
const { app } = require('@azure/functions');
const onsite = require('../lib/onsite');
const { requireUser, memberFor, memberOrNull } = require('../lib/guard');

const bad = (status, error) => ({ status, jsonBody: { error } });

app.http('onsiteList', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'onsite',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    try {
      if (request.method === 'PUT') {
        const body = await request.json().catch(() => ({}));
        const me = await memberOrNull(user.userDetails);
        if (body.on && body.restore) await onsite.restore(user.userDetails, me?.name || user.userDetails, body.restore);
        else await onsite.setOn(user.userDetails, me?.name || user.userDetails, !!body.on);
        context.log(`On site ${body.on ? 'on' : 'off'}: ${user.userDetails}`);
      }
      const people = await onsite.all();
      const mine = people.find((p) => p.email === String(user.userDetails).toLowerCase()) || null;
      return { jsonBody: { people, me: mine } };
    } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

app.http('onsiteTicket', {
  methods: ['POST'], authLevel: 'anonymous', route: 'onsite/ticket',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const body = await request.json().catch(() => ({}));
    if (body.clear) { // unpin: still on site, no current ticket
      const rec = await onsite.clearCurrent(user.userDetails);
      return { jsonBody: { me: rec, people: await onsite.all() } };
    }
    if (!/^\d{1,10}$/.test(String(body.id))) return bad(400, 'Bad ticket id');
    try {
      const t = await onsite.ticketInfo(body.id);
      if (!t) return bad(404, 'Ticket not found');
      const rec = await onsite.setTicket(user.userDetails, t);
      if (!rec) return bad(400, 'Turn Onsite on first');
      // Section 9: a check-in at a monthly client counts as this month's visit.
      if (t.company) await require('../lib/visits').markVisited(t.company).catch(() => {});
      return { jsonBody: { me: rec, people: await onsite.all() } };
    } catch (err) { context.error(err); return bad(502, err.message); }
  },
});


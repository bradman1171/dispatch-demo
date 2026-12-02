// GET /api/tickets/{id}/escalation-team: who to escalate this ticket to (lib/escalationteam.js).
const { app } = require('@azure/functions');
const { requireUser, checkTicketBoard } = require('../lib/guard');
const onsite = require('../lib/onsite');
const team = require('../lib/escalationteam');
const cw = require('../lib/connectwise');

app.http('ticketEscalationTeam', {
  methods: ['GET'], authLevel: 'anonymous', route: 'tickets/{id}/escalation-team',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!/^\d{1,10}$/.test(id)) return { status: 400, jsonBody: { error: 'Bad ticket id' } };
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    try {
      const t = await onsite.ticketInfo(id);
      if (!t) return { status: 404, jsonBody: { error: 'Ticket not found' } };
      const r = await team.forCompany({ companyId: t.companyId, companyName: t.company });
      return { jsonBody: { ...r, ticketId: Number(id), summary: t.summary, ticketUrl: cw.isConfigured() ? cw.ticketUrl(Number(id)) : null } };
    } catch (err) { context.error(err); return { status: 502, jsonBody: { error: err.message } }; }
  },
});

// Site info for ticket Details: contacts, approvers, Hudu link.
//   GET    /api/site?company=<name>&companyId=<id>
//   PUT    /api/site { company, huduUrl }            save (or clear) the Hudu link for a company
//   POST   /api/site/approvers { company, name, email, phone, order }
//   DELETE /api/site/approvers { company, key }       remove an added approver / hide one from the Hudu list
//   POST   /api/tickets/{id}/contact { contactId }    change the ticket's contact
const { app } = require('@azure/functions');
const sites = require('../lib/sites');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const cache = require('../lib/cache');
const { requireUser, requireTech, checkTicketBoard } = require('../lib/guard');

const bad = (status, error) => ({ status, jsonBody: { error } });
const validId = (v) => /^\d{1,10}$/.test(String(v));
const companyOf = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 200);

app.http('site', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'site',
  handler: async (request, context) => {
    if (request.method === 'GET') {
      const { error } = await requireUser(request);
      if (error) return error;
      const company = companyOf(request.query.get('company'));
      if (!company) return bad(400, 'Which company?');
      const cid = request.query.get('companyId');
      try { return { jsonBody: await sites.info(company, validId(cid) ? Number(cid) : null) }; } catch (err) { context.error(err); return bad(502, err.message); }
    }
    const { user, error } = await requireTech(request);
    if (error) return error;
    const b = await request.json().catch(() => ({}));
    const company = companyOf(b.company);
    if (!company) return bad(400, 'Which company?');
    try { await sites.setHuduUrl(company, b.huduUrl ? String(b.huduUrl).trim().slice(0, 500) : '', user.userDetails); context.log(`Hudu link for ${company} ${b.huduUrl ? 'saved' : 'cleared'} by ${user.userDetails}`); return { jsonBody: { ok: true } }; }
    catch (err) { return bad(err.status || 502, err.message); }
  },
});

app.http('siteApprovers', {
  methods: ['POST', 'DELETE'], authLevel: 'anonymous', route: 'site/approvers',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request);
    if (error) return error;
    const b = await request.json().catch(() => ({}));
    const company = companyOf(b.company);
    if (!company) return bad(400, 'Which company?');
    try {
      if (request.method === 'POST') await sites.addApprover(company, b, user.userDetails);
      else await sites.removeApprover(company, String(b.key || '').slice(0, 120), user.userDetails);
      context.log(`Approvers for ${company}: ${request.method === 'POST' ? `added ${b.name}` : `removed ${b.key}`} by ${user.userDetails}`);
      return { jsonBody: { ok: true } };
    } catch (err) { return bad(err.status || 502, err.message); }
  },
});

app.http('ticketContact', {
  methods: ['POST'], authLevel: 'anonymous', route: 'tickets/{id}/contact',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'contacts');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const b = await request.json().catch(() => ({}));
    if (!validId(b.contactId)) return bad(400, 'Pick a contact');
    try {
      let name;
      if (!cw.isConfigured()) {
        const t = sample.find(id); if (!t) return bad(404, 'Ticket not found');
        const people = await sites.contacts(t.company?.name || '');
        const c = people.find((x) => x.id === Number(b.contactId)); if (!c) return bad(400, 'That contact isn’t at this company');
        t.contactName = c.name; t.contactEmailAddress = c.email; t.contactPhoneNumber = c.phone; t.contact = { id: c.id, name: c.name };
        t._info.lastUpdated = new Date().toISOString(); name = c.name;
      } else {
        const t = await cw.get(`/service/tickets/${id}`, { fields: 'id,company' });
        const c = await cw.get(`/company/contacts/${Number(b.contactId)}`, { fields: 'id,firstName,lastName,company' });
        if (!c || Number(c.company?.id) !== Number(t.company?.id)) return bad(400, 'That contact isn’t at this company');
        const res = await require('../lib/locks').withTicket(id, () => cw.patch(`/service/tickets/${id}`, [{ op: 'replace', path: 'contact', value: { id: Number(b.contactId) } }]));
        if (Number(res?.contact?.id) !== Number(b.contactId)) throw Object.assign(new Error('ConnectWise didn’t confirm the new contact. Refresh the ticket to check.'), { status: 502, code: 'unverified' });
        name = `${c.firstName || ''} ${c.lastName || ''}`.trim();
      }
      await require('../lib/audit').record(context, { user: user.userDetails, op: 'ticket.contact', ticketId: id, outcome: 'ok' });
      cache.invalidateTicket(id);
      return { jsonBody: { ok: true, contact: name } };
    } catch (err) {
      await require('../lib/audit').record(context, { user: user.userDetails, op: 'ticket.contact', ticketId: id, outcome: 'failed', error: err });
      return bad(err.status && err.status < 600 ? err.status : 502, err.message);
    }
  },
});

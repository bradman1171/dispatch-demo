// Quick create: new tickets from the + New panel (notes reuse /tickets/{id}/notes and /time).
//   GET  /api/quick/options                boards (not private) and priorities
//   GET  /api/companies?q=                 active companies matching a name
//   GET  /api/companies/{id}/contacts      that company's active contacts
//   POST /api/tickets                      { companyId, contactId?, boardId, priorityId?, summary, description?, assignMe? }
const quality = require('../lib/quality');
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const cache = require('../lib/cache');
const { requireUser, requireTech, isPrivateBoard } = require('../lib/guard');

const bad = (status, error) => ({ status, jsonBody: { error } });
const validId = (v) => /^\d{1,10}$/.test(String(v));
const q = (s) => String(s || '').replace(/["\\%_]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

let optionsCache = null;
async function options() {
  if (optionsCache && Date.now() - optionsCache.at < 60 * 60000) return optionsCache.body;
  let boards, priorities;
  if (!cw.isConfigured()) { boards = sample.BOARDS.map(({ id, name }) => ({ id, name })); priorities = sample.priorities(); }
  else {
    const [b, p] = await Promise.all([
      cw.getAll('/service/boards', { conditions: 'inactiveFlag=false', fields: 'id,name', orderBy: 'name' }),
      quality.soft(cw.getAll('/service/priorities', { fields: 'id,name,sortOrder,defaultFlag', orderBy: 'sortOrder' }), '/service/priorities', []),
    ]);
    boards = b.map(({ id, name }) => ({ id, name }));
    priorities = p.map(({ id, name, defaultFlag }) => ({ id, name, default: !!defaultFlag }));
  }
  const body = { boards: boards.filter((x) => !isPrivateBoard(x.name)), priorities };
  optionsCache = { at: Date.now(), body };
  return body;
}

app.http('quickOptions', {
  methods: ['GET'], authLevel: 'anonymous', route: 'quick/options',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try { return { jsonBody: await options() }; } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

app.http('companies', {
  methods: ['GET'], authLevel: 'anonymous', route: 'companies',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const term = q(request.query.get('q'));
    if (term.length < 2) return { jsonBody: [] };
    try {
      if (!cw.isConfigured()) return { jsonBody: sample.companies().filter((c) => c.name.toLowerCase().includes(term.toLowerCase())).slice(0, 15) };
      const rows = await cw.get('/company/companies', { conditions: `name like "%${term}%" and deletedFlag=false`, fields: 'id,name,identifier', orderBy: 'name', pageSize: 15 });
      // names that start with the search first
      const lt = term.toLowerCase();
      return { jsonBody: rows.map(({ id, name }) => ({ id, name })).sort((a, b) => (b.name.toLowerCase().startsWith(lt) - a.name.toLowerCase().startsWith(lt)) || a.name.localeCompare(b.name)) };
    } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

app.http('companyContacts', {
  methods: ['GET'], authLevel: 'anonymous', route: 'companies/{id}/contacts',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad company id');
    try {
      if (!cw.isConfigured()) return { jsonBody: sample.contactsFor(Number(id)) };
      const rows = await cw.getAll('/company/contacts', { conditions: `company/id=${Number(id)} and inactiveFlag=false`, fields: 'id,firstName,lastName,communicationItems', orderBy: 'firstName' }, 2);
      return {
        jsonBody: rows.map((c) => ({
          id: c.id,
          name: `${c.firstName || ''} ${c.lastName || ''}`.trim(),
          email: (c.communicationItems || []).find((x) => x.communicationType === 'Email' && x.defaultFlag)?.value || (c.communicationItems || []).find((x) => x.communicationType === 'Email')?.value || '',
        })),
      };
    } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

app.http('ticketCreate', {
  methods: ['POST'], authLevel: 'anonymous', route: 'tickets',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'tickets');
    if (error) return error;
    const b = await request.json().catch(() => ({}));
    const summary = String(b.summary || '').replace(/\s+/g, ' ').trim();
    const description = String(b.description || '').replace(/\r\n/g, '\n').trim();
    if (!summary) return bad(400, 'Give the ticket a summary');
    if (summary.length > 100) return bad(400, 'Summary can be 100 characters at most');
    if (description.length > 8000) return bad(400, 'Description is too long');
    const nextSteps = String(b.nextSteps || '').replace(/\r\n/g, '\n').trim();
    if (!nextSteps) return bad(400, 'Add the next steps');
    if (nextSteps.length > 1000) return bad(400, 'Next steps can be 1,000 characters at most');
    const fullDescription = `${description || summary}\n\nNext steps: ${nextSteps}`;
    if (!validId(b.companyId)) return bad(400, 'Pick a company');
    if (!validId(b.boardId)) return bad(400, 'Pick a board');
    if (b.contactId != null && b.contactId !== '' && !validId(b.contactId)) return bad(400, 'Bad contact');
    if (b.priorityId != null && b.priorityId !== '' && !validId(b.priorityId)) return bad(400, 'Bad priority');
    // A contact not in the directory: the tech typed the name in full.
    const contactName = !b.contactId && b.contactName ? String(b.contactName).replace(/\s+/g, ' ').trim().slice(0, 62) : '';
    // One ticket per submit, even if the button is pressed twice or two requests race.
    try {
      return await require('../lib/idempotency').once(request, user.userDetails, 'ticket.create', 0, b, () => require('../lib/audit').run(context, { user: user.userDetails, op: 'ticket.create', companyId: b.companyId, boardId: b.boardId }, async () => {
      const opts = await options();
      const board = opts.boards.find((x) => x.id === Number(b.boardId));
      if (!board) return bad(400, 'That board isn’t available');
      let t;
      if (!cw.isConfigured()) {
        const company = sample.companies().find((c) => c.id === Number(b.companyId));
        if (!company) return bad(400, 'Company not found');
        const contact = b.contactId ? sample.contactsFor(company.id).find((c) => c.id === Number(b.contactId)) : null;
        t = sample.create({ summary, companyName: company.name, contactName: contact?.name || contactName || undefined, board, priorityId: Number(b.priorityId) || null, description: fullDescription, owner: b.assignMe ? me.identifier : null });
      } else {
        // Section 32: ConnectWise shows the shared API member as the creator, so say who it was.
        const by = `\n\n${require('../lib/attribution').stamp(me?.name || user.userDetails)}.`;
        t = await cw.post('/service/tickets', {
          summary,
          board: { id: board.id },
          company: { id: Number(b.companyId) },
          contact: b.contactId ? { id: Number(b.contactId) } : undefined,
          contactName: contactName || undefined,
          priority: b.priorityId ? { id: Number(b.priorityId) } : undefined,
          initialDescription: fullDescription + by,
          owner: b.assignMe && me?.id ? { id: me.id } : undefined,
        });
      }
      // Readback: ConnectWise must answer with the new ticket's id.
      if (!t?.id) throw Object.assign(new Error('ConnectWise didn’t confirm the new ticket. Search for it before creating it again.'), { status: 502, code: 'outcome-unknown' });
      cache.invalidateTicket(t.id, { boards: [board.name] });
      return { status: 201, jsonBody: { id: t.id, summary: t.summary, board: board.name, link: cw.isConfigured() ? cw.ticketUrl(t.id) : null }, audit: { entryId: t.id } };
      }));
    } catch (err) {
      return bad(err.status && err.status < 600 ? err.status : 502, err.message);
    }
  },
});

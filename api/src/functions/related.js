// GET /api/tickets/{id}/related — the client's other tickets for the ticket panel:
//   open tickets for the same company, tickets updated in the last 30 days, the latest note on the
//   most recently updated ones, and likely duplicates (same contact or a very similar summary,
//   opened within 2 days of this one).
const quality = require('../lib/quality');
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const { requireUser } = require('../lib/guard');
const scope = require('../lib/boardscope');

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const STOP = new Set(['with', 'from', 'that', 'this', 'have', 'need', 'help', 'issue', 'please', 'ticket', 'user', 'onsite', 'cannot']);
const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w.length > 3 && !STOP.has(w)));
function similar(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let n = 0; A.forEach((w) => { if (B.has(w)) n++; });
  return n / Math.min(A.size, B.size) >= 0.6;
}

const shape = (t) => ({
  id: t.id, summary: t.summary || '', board: t.board?.name || '', status: t.status?.name || '',
  closed: !!t.closedFlag, contact: t.contactName || t.contact?.name || '',
  contactId: t.contact?.id ?? null, entered: t.dateEntered || t._info?.dateEntered || null,
  updated: t._info?.lastUpdated || t.dateEntered || null,
  updatedBy: t._info?.updatedBy || '', resources: t.resources || '',
});

function annotate(me, list) {
  const enteredMe = new Date(me.entered || 0).getTime();
  return list.map((t) => {
    const near = Math.abs(new Date(t.entered || 0).getTime() - enteredMe) <= 2 * DAY;
    const sameContact = me.contactId != null ? t.contactId === me.contactId : (me.contact && t.contact === me.contact);
    const dupe = !t.closed && near && (sameContact || similar(me.summary, t.summary));
    return { ...t, duplicate: dupe, sameContact: !!sameContact };
  });
}

async function live(id) {
  const full = await cw.get(`/service/tickets/${id}`, { fields: 'id,summary,board,status,closedFlag,company,contact,contactName,dateEntered,_info' });
  if (!scope.visible(full)) throw Object.assign(new Error('Ticket not found'), { status: 404 });
  const me = shape(full);
  const companyId = full.company?.id;
  if (!companyId) return { company: '', open: [], recent: [] };
  const since = iso(Date.now() - 30 * DAY);
  const rows = await cw.getAll('/service/tickets', {
    conditions: `company/id=${Number(companyId)} and id!=${Number(id)} and (closedFlag=false or lastUpdated>=[${since}])${scope.excludeCondition()}`,
    fields: 'id,summary,board,status,closedFlag,contact,contactName,dateEntered,resources,_info',
    orderBy: 'lastUpdated desc',
  }, 2);
  const list = annotate(me, scope.filterTickets(rows).map(shape));
  // Latest note on the 5 most recently updated tickets.
  await Promise.all(list.slice(0, 5).map(async (t) => {
    const n = await quality.soft(cw.get(`/service/tickets/${t.id}/allNotes`, { orderBy: 'dateCreated desc', pageSize: 1 }), '/service/tickets/', []);
    if (n[0]) t.lastNote = { text: String(n[0].text || n[0].notes || '').slice(0, 280), by: n[0].member?.name || n[0].createdBy || '', at: n[0].dateCreated || n[0]._info?.dateCreated || null };
  }));
  return { company: full.company?.name || '', list };
}

function fromSample(id) {
  const me0 = sample.find(id);
  if (!me0) throw Object.assign(new Error('Ticket not found'), { status: 404 });
  const me = shape(me0);
  const all = sample.snapshot(sample.BOARDS.map((b) => b.name)).open;
  const rows = all.filter((t) => t.id !== me0.id && t.company?.name === me0.company?.name).map(shape)
    .sort((a, b) => new Date(b.updated) - new Date(a.updated));
  const list = annotate(me, rows);
  list.slice(0, 5).forEach((t) => {
    const src = sample.find(t.id);
    const n = src?.notes?.[src.notes.length - 1];
    if (n) t.lastNote = { text: String(n.text || '').slice(0, 280), by: n.member?.name || n.by || 'Tech', at: n.created };
  });
  return { company: me0.company?.name || '', list };
}

app.http('ticketRelated', {
  methods: ['GET'], authLevel: 'anonymous', route: 'tickets/{id}/related',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!/^\d{1,10}$/.test(String(id))) return { status: 400, jsonBody: { error: 'Bad ticket id' } };
    try {
      const r = cw.isConfigured() ? await live(id) : fromSample(id);
      const open = r.list.filter((t) => !t.closed);
      return { jsonBody: { company: r.company, open, recent: r.list.slice(0, 15), duplicates: open.filter((t) => t.duplicate).map((t) => t.id) } };
    } catch (err) {
      context.error(err);
      return { status: err.status || 502, jsonBody: { error: err.message } };
    }
  },
});

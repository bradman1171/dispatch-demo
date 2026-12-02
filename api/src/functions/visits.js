// Onsite routine visits and company matching (sections 9, 10, 28, 33). See lib/visits.js, lib/companies.js.
//   GET    /api/visits?state=Utah&date=YYYY-MM-DD   the week's routes for a state (default: this week)
//   GET    /api/visits/search?q=glen&from=YYYY-MM-DD next occurrence of matching companies
//   POST   /api/visits/book { routeId, name, from?, to?, time?, floater? }  move a visit or book a floater
//   GET    /api/tickets/{id}/visit                  the ticket's linked visit, or the company's next one
//   POST   /api/tickets/{id}/visit { routeId, name, date }   Add to Next Visit
//   DELETE /api/tickets/{id}/visit                  remove it from the visit
//   GET    /api/manage/companies                    (admin) every client name in the app's files and its match
//   PUT    /api/manage/companies { name, companyId, site? }  (admin) save a match as an alias
const { app } = require('@azure/functions');
const visits = require('../lib/visits');
const companies = require('../lib/companies');
const onsite = require('../lib/onsite');
const admin = require('../lib/admin');
const { requireUser } = require('../lib/guard');

const bad = (status, error) => ({ status, jsonBody: { error } });
const fail = (context, err) => { if (err.status) return bad(err.status, err.message); context.error(err); return bad(502, err.message); };
const idOk = (id) => /^\d{1,10}$/.test(String(id));

app.http('visitsWeek', {
  methods: ['GET'], authLevel: 'anonymous', route: 'visits',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try {
      const state = String(request.query.get('state') || 'Utah').slice(0, 40);
      return { jsonBody: { states: visits.cfg.states, ...(await visits.week(state, request.query.get('date'))) } };
    } catch (err) { return fail(context, err); }
  },
});

app.http('visitsSearch', {
  methods: ['GET'], authLevel: 'anonymous', route: 'visits/search',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try { return { jsonBody: { results: await visits.search(String(request.query.get('q') || '').slice(0, 80), request.query.get('from')) } }; }
    catch (err) { return fail(context, err); }
  },
});

app.http('visitsBook', {
  methods: ['POST'], authLevel: 'anonymous', route: 'visits/book',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const b = await request.json().catch(() => ({}));
    if (!b.routeId || !b.name) return bad(400, 'Pick a visit');
    try { return { jsonBody: { booking: await visits.book(b, user.userDetails) } }; }
    catch (err) { return fail(context, err); }
  },
});

app.http('ticketVisit', {
  methods: ['GET', 'POST', 'DELETE'], authLevel: 'anonymous', route: 'tickets/{id}/visit',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!idOk(id)) return bad(400, 'Bad ticket id');
    try {
      if (request.method === 'DELETE') { await visits.unlink(id); return { jsonBody: { linked: null } }; }
      if (request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        if (!b.routeId || !b.name || !visits.validYmd(b.date)) return bad(400, 'Pick a visit with a date');
        return { jsonBody: { linked: await visits.link({ ticketId: id, routeId: b.routeId, name: b.name, date: b.date }, user.userDetails) } };
      }
      const linked = await visits.linkFor(id);
      if (linked) {
        // That visit has passed: the ticket rides along to the company's next visit (Carried Over).
        if (linked.date < visits.todayIn('America/Denver')) {
          const nx = await visits.nextVisit({ companyName: linked.name });
          return { jsonBody: { linked: { ...linked, from: linked.date, date: nx?.date || linked.date, area: nx?.area || null, carried: true }, next: null } };
        }
        return { jsonBody: { linked, next: null } };
      }
      const t = await onsite.ticketInfo(id);
      if (!t) return bad(404, 'Ticket not found');
      const next = t.company ? await visits.nextVisit({ companyId: t.companyId, companyName: t.company }) : null;
      return { jsonBody: { linked: null, next, company: t.company || '' } };
    } catch (err) { return fail(context, err); }
  },
});

// Every client name the app's files use, so an admin can match each to one ConnectWise company.
function namesInFiles() {
  const names = new Set();
  for (const r of visits.cfg.routes) {
    for (const w of Object.values(r.weeks || {})) for (const d of Object.values(w)) for (const s of d.stops || []) names.add(typeof s === 'string' ? s : s.name);
    for (const f of r.floaters || []) if (!f.notCompany) names.add(f.name);
  }
  try { for (const k of Object.keys(require('../config/pods.json').clients || {})) names.add(k); } catch { /* none */ }
  return [...names].sort((a, b) => a.localeCompare(b));
}

app.http('adminCompanies', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'manage/companies',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    try {
      if (request.method === 'PUT') {
        const b = await request.json().catch(() => ({}));
        const list = await companies.directory();
        const co = list.find((c) => Number(c.id) === Number(b.companyId));
        if (!b.name || !co) return bad(400, 'Pick a ConnectWise company');
        await companies.saveAlias(b.name, co, b.site, user.userDetails);
      }
      const rows = await companies.matchAll(namesInFiles());
      const order = { review: 0, unmatched: 1, matched: 2 };
      rows.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
      return { jsonBody: { rows, sample: !require('../lib/connectwise').isConfigured(), directory: (await companies.directory()).map((c) => ({ id: c.id, name: c.name })) } };
    } catch (err) { return fail(context, err); }
  },
});

// Section 19: Company Services for a ConnectWise company id (lib/services.js).
app.http('companyServices', {
  methods: ['GET'], authLevel: 'anonymous', route: 'companies/{id}/services',
  handler: async (request) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (id !== '0' && !idOk(id)) return bad(400, 'Bad company id');
    let cid = Number(id) || null, matched = null;
    // No id on the ticket: find the company by name in the directory (exact / normalized / alias only).
    if (!cid && request.query.get('name')) { const m = await companies.match(String(request.query.get('name')).slice(0, 120)).catch(() => null); if (m?.status === 'matched') { cid = m.company.id; matched = m.company.name; } }
    return { jsonBody: { companyId: cid, company: matched, ...(await require('../lib/services').forCompany(cid)) } };
  },
});

// Ticket rail › Agreements: the company's ConnectWise agreements (lib/agreements.js). ?name finds the
// company when the ticket has no id; ?agreement marks the one this ticket is on.
app.http('companyAgreements', {
  methods: ['GET'], authLevel: 'anonymous', route: 'companies/{id}/agreements',
  handler: async (request) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (id !== '0' && !idOk(id)) return bad(400, 'Bad company id');
    const name = String(request.query.get('name') || '').slice(0, 120);
    const ag = request.query.get('agreement');
    let cid = Number(id) || null, matched = null;
    if (!cid && name) { const m = await companies.match(name).catch(() => null); if (m?.status === 'matched') { cid = m.company.id; matched = m.company.name; } }
    const r = await require('../lib/agreements').forCompany({ companyId: cid, name, ticketAgreementId: ag && idOk(ag) ? Number(ag) : null });
    return { headers: { 'cache-control': 'private, max-age=60' }, jsonBody: { companyId: cid, company: matched, ...r } };
  },
});

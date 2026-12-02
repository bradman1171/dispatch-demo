// GET /api/search?q=... — find tickets by number, title, company, contact, or text in the ticket.
// Active (open) tickets only, unless closed=1, which adds closed tickets. Private boards never show. Read-only.
const quality = require('../lib/quality');
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const { requireUser } = require('../lib/guard');
const scope = require('../lib/boardscope');

const FIELDS = 'id,summary,board,status,company,contactName,closedFlag,dateEntered,_info/lastUpdated';
const LIMIT = 25;

// ConnectWise conditions are quoted strings; strip characters that could break out of them.
const clean = (q) => String(q || '').replace(/["\\%_]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

function snippet(text, q) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return s.slice(0, 140) + (s.length > 140 ? '…' : '');
  const from = Math.max(0, i - 50);
  return (from ? '…' : '') + s.slice(from, i + q.length + 90) + (i + q.length + 90 < s.length ? '…' : '');
}

function shape(t, match, text, q) {
  return {
    id: t.id,
    summary: t.summary || '',
    company: t.company?.name || '',
    contact: t.contactName || '',
    board: t.board?.name || '',
    status: t.status?.name || '',
    closed: !!t.closedFlag,
    updated: t._info?.lastUpdated || t.dateEntered || null,
    match,
    snippet: match === 'description' || match === 'note' ? snippet(text, q) : '',
  };
}

// Number first, then open before closed, then most recently updated.
function rank(list) {
  const order = { number: 0, title: 1, company: 2, contact: 2, description: 3, note: 3 };
  return list.sort((a, b) => (order[a.match] - order[b.match]) || (a.closed - b.closed) || (new Date(b.updated) - new Date(a.updated)));
}

function searchSample(q, withClosed) {
  const needle = q.toLowerCase();
  const out = [];
  const pool = sample.all().filter((t) => withClosed || !t.closedFlag);
  if (withClosed) pool.push(...sample.closedTickets());
  for (const t of pool) {
    if (String(t.id) === q.replace(/^#/, '')) { out.push(shape(t, 'number')); continue; }
    if (String(t.id).startsWith(q.replace(/^#/, '')) && /^#?\d{3,}$/.test(q)) { out.push(shape(t, 'number')); continue; }
    if ((t.summary || '').toLowerCase().includes(needle)) { out.push(shape(t, 'title')); continue; }
    if ((t.company?.name || '').toLowerCase().includes(needle)) { out.push(shape(t, 'company')); continue; }
    if ((t.contactName || '').toLowerCase().includes(needle)) { out.push(shape(t, 'contact')); continue; }
    const note = (t.notes || []).find((n) => (n.text || '').toLowerCase().includes(needle));
    if (note) out.push(shape(t, 'note', note.text, q));
  }
  return rank(out).slice(0, LIMIT);
}

async function searchCw(q, withClosed) {
  const results = new Map();
  const add = (rows, match, textOf) => {
    for (const t of rows || []) {
      if (results.has(t.id) || !scope.visible(t)) continue;
      results.set(t.id, shape(t, match, textOf ? textOf(t) : '', q));
    }
  };
  const open = withClosed ? '' : ' and closedFlag=false';
  const list = (conditions, fields = FIELDS) =>
    quality.soft(cw.get('/service/tickets', { conditions: conditions + open + scope.excludeCondition(), fields, orderBy: '_info/lastUpdated desc', pageSize: LIMIT }), '/service/tickets', []);

  const num = q.replace(/^#/, '');
  if (/^\d{1,10}$/.test(num)) {
    const t = await quality.soft(cw.get(`/service/tickets/${num}`, { fields: FIELDS }), '/service/tickets/', null);
    if (t && (withClosed || !t.closedFlag)) add([t], 'number');
    if (num.length < 4) return rank([...results.values()]);
  }

  const like = `like "%${q}%"`;
  const [title, company, contact, desc] = await Promise.all([
    list(`summary ${like}`),
    list(`company/name ${like}`),
    list(`contactName ${like}`),
    // Text in the ticket (the original description). Not every ConnectWise version allows
    // filtering on it; if it doesn't, this part just returns nothing.
    list(`initialDescription ${like}`, FIELDS + ',initialDescription'),
  ]);
  add(title, 'title');
  add(company, 'company');
  add(contact, 'contact');
  add(desc, 'description', (t) => t.initialDescription);
  return rank([...results.values()]).slice(0, LIMIT);
}

app.http('search', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'search',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const q = clean(request.query.get('q'));
    const withClosed = request.query.get('closed') === '1';
    if (q.replace(/^#/, '').length < 2) return { jsonBody: { q, results: [] } };
    try {
      const { result: results, quality: qq } = await quality.track(async () => (cw.isConfigured() ? searchCw(q, withClosed) : searchSample(q, withClosed)));
      return { jsonBody: { q, closed: withClosed, results, quality: quality.block(qq, { live: cw.isConfigured() }) } };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

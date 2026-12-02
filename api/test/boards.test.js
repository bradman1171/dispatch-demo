// Private boards never show anywhere: lists, search, counts, gauges, ticket views and writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';
const PRIVATE = 'Tier 2 Reactive';

test('sample mode: a private board is hidden from every endpoint and aggregate', async () => {
  // Same data without and with the board marked private.
  const open = loadApp();
  const all = (await open.call('GET', 'company-tickets?all=1', { user: OWNER })).body.tickets;
  const hiddenIds = all.filter((t) => t.board === PRIVATE).map((t) => t.id);
  assert.ok(hiddenIds.length > 0, 'sample data has tickets on the board');
  const svcBefore = (await open.call('GET', 'gauges?board=service', { user: OWNER })).body;

  const { call } = loadApp({ PRIVATE_BOARDS: PRIVATE });
  const tickets = (await call('GET', 'company-tickets?all=1', { user: OWNER })).body.tickets;
  assert.equal(tickets.filter((t) => t.board === PRIVATE).length, 0, 'company-tickets');
  assert.equal(tickets.length, all.length - hiddenIds.length);

  const mine = (await call('GET', 'mytickets', { user: OWNER })).body.tickets;
  assert.equal(mine.filter((t) => t.board === PRIVATE).length, 0, 'mytickets');

  const sd = (await call('GET', 'servicedesk?queue=tier2', { user: OWNER })).body;
  assert.equal((sd.tickets || []).filter((t) => t.board === PRIVATE).length, 0, 'servicedesk list');

  const svc = (await call('GET', 'gauges?board=service', { user: OWNER })).body;
  const items = svc.widgets.flatMap((w) => w.items || []);
  assert.equal(items.filter((i) => i.board === PRIVATE || hiddenIds.includes(i.id)).length, 0, 'gauge drill-downs');
  const total = (b) => b.widgets.filter((w) => w.kind === 'number').reduce((n, w) => n + w.value, 0);
  assert.ok(total(svc) <= total(svcBefore), 'gauge counts do not include the private board');

  const id = hiddenIds[0];
  assert.equal((await call('GET', `tickets/${id}`, { user: OWNER })).status, 404, 'ticket view');
  assert.equal((await call('GET', `tickets/${id}/related`, { user: OWNER })).status, 404, 'related');
  const note = await call('POST', `tickets/${id}/notes`, { user: OWNER, body: { text: 'x', nextSteps: 'y' } });
  assert.equal(note.status, 404, 'writes');
  const s = await call('GET', `search?q=${id}`, { user: OWNER });
  assert.equal(s.body.results.filter((r) => r.id === id).length, 0, 'search by number');
});

test('live mode: queries exclude private boards, rows without a board are dropped, errors fail closed', async (t) => {
  const mock = cwMock([
    { method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } },
    { method: 'GET', path: /^\/service\/tickets\/calculateSla$/, reply: { json: [
      { id: 1, summary: "ok", board: { name: "Helpdesk" }, status: { name: "New" }, company: { name: "A" }, dateEntered: "2026-11-20T10:00:00Z" },
      { id: 2, summary: "secret", board: { name: "HR" }, status: { name: "New" }, company: { name: "A" }, dateEntered: "2026-11-20T10:00:00Z" },
      { id: 3, summary: "no board", dateEntered: "2026-11-20T10:00:00Z" },
    ] } },
    { method: 'GET', path: /^\/service\/tickets\/55$/, reply: { status: 500, json: { message: 'boom' } } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp({ ...LIVE, PRIVATE_BOARDS: 'HR', CW_MAX_RETRIES: '0' });
  const r = await call('GET', 'company-tickets?all=1', { user: OWNER });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.tickets.map((x) => x.id), [1]);
  const q = mock.calls.find((c) => /calculateSla/.test(c.path)).query.conditions;
  assert.match(q, /board\/name not in \("HR"\)/);
  // ConnectWise error while checking a ticket's board: refused, not allowed through.
  const d = await call('GET', 'tickets/55/files', { user: OWNER });
  assert.equal(d.status, 503);
});

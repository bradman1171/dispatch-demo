// Concurrent and duplicate submissions create exactly one ticket / note.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';

test('five simultaneous "Create ticket" submits with the same key → one ticket', async () => {
  const { call, lib } = loadApp();
  const before = lib('sample').all().length;
  const body = { summary: 'Laptop won’t boot', description: 'Black screen after update', nextSteps: 'Remote in at 2', companyId: 1000, boardId: 1 };
  const res = await Promise.all(Array.from({ length: 5 }, () => call('POST', 'tickets', { user: OWNER, body, headers: { 'idempotency-key': 'newticket-0001' } })));
  const created = res.filter((r) => r.status === 201);
  assert.ok(created.length >= 1);
  assert.equal(new Set(created.map((r) => r.body.id)).size, 1, 'every success points at the same ticket');
  assert.ok(res.every((r) => r.status === 201 || r.status === 409), res.map((r) => r.status).join(','));
  assert.equal(lib('sample').all().length, before + 1);
  // A retry after it finished replays the answer instead of creating another.
  const again = await call('POST', 'tickets', { user: OWNER, body, headers: { 'idempotency-key': 'newticket-0001' } });
  assert.equal(again.status, 201); assert.equal(again.body.id, created[0].body.id);
  assert.equal(lib('sample').all().length, before + 1);
});

test('live: concurrent ticket creation sends one POST to ConnectWise', async (t) => {
  let posts = 0;
  const mock = cwMock([
    { method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } },
    { method: 'GET', path: /^\/service\/boards$/, reply: { json: [{ id: 1, name: 'Helpdesk' }] } },
    { method: 'GET', path: /^\/service\/priorities$/, reply: { json: [] } },
    { method: 'POST', path: /^\/service\/tickets$/, reply: () => { posts++; return { delay: 30, json: { id: 777, summary: 'x' } }; } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp({ ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'tickets' });
  const body = { summary: 'x', nextSteps: 'y', companyId: 5, boardId: 1 };
  const res = await Promise.all(Array.from({ length: 4 }, () => call('POST', 'tickets', { user: OWNER, body, headers: { 'idempotency-key': 'live-create-01' } })));
  assert.equal(posts, 1);
  assert.equal(res.filter((r) => r.status === 201).length, 1);
});

test('double-clicked note without a key is saved once (fingerprint)', async () => {
  const { call, lib } = loadApp();
  const t = lib('sample').find(450144); const n0 = t.notes.length;
  const body = { text: 'Replaced toner', nextSteps: 'Check Friday' };
  const [a, b] = await Promise.all([call('POST', 'tickets/450144/notes', { user: OWNER, body }), call('POST', 'tickets/450144/notes', { user: OWNER, body })]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(t.notes.length, n0 + 1);
});

// ConnectWise writes: failed and partly successful writes, readback, conflicts, duplicates.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';
const ON = { ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'all', CW_MAX_RETRIES: '2' };
const member = { method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } };
const ticketGet = (over = {}) => ({ method: 'GET', path: /^\/service\/tickets\/101$/, reply: { json: { id: 101, summary: 'Printer', board: { id: 1, name: 'Helpdesk' }, status: { id: 10, name: 'New' }, closedFlag: false, owner: null, resources: '', _info: {}, ...over } } });
const statuses = { method: 'GET', path: /^\/service\/boards\/1\/statuses$/, reply: { json: [{ id: 10, name: 'New' }, { id: 20, name: 'In Progress' }, { id: 30, name: 'Waiting' }] } };

test('Start next: assign works but the status change fails → partial result, ticket not reported as taken', async (t) => {
  const mock = cwMock([member, ticketGet(), statuses,
    { method: 'GET', path: /^\/schedule\/entries$/, reply: { json: [] } },
    { method: 'POST', path: /^\/schedule\/entries$/, reply: { json: { id: 900 } } },
    { method: 'PATCH', path: /^\/service\/tickets\/101$/, reply: { status: 500, json: { message: 'oops' } } },
  ]);
  t.after(mock.restore);
  const { call, logs } = loadApp(ON);
  const r = await call('POST', 'tickets/101/take', { user: OWNER, body: {} });
  assert.equal(r.status, 207);
  assert.equal(r.body.ok, false); assert.equal(r.body.partial, true);
  assert.deepEqual(r.body.steps.map((s) => [s.step, s.ok]), [['assign', true], ['status', false]]);
  assert.equal(mock.count('PATCH', /tickets\/101/), 1, 'the status PATCH is not retried');
  const a = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((x) => x?.type === 'dispatch.audit' && x.op === 'ticket.take');
  assert.equal(a.outcome, 'partial'); assert.equal(a.user, OWNER); assert.equal(a.ticketId, 101); assert.ok(a.at);
});

test('Start next: someone else already started it → 409, nothing written', async (t) => {
  const mock = cwMock([member, ticketGet({ status: { id: 20, name: 'In Progress' }, owner: { identifier: 'jsmith' }, resources: 'jsmith' }), statuses]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const r = await call('POST', 'tickets/101/take', { user: OWNER, body: {} });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'taken');
  assert.equal(mock.calls.filter((c) => c.method !== 'GET').length, 0);
});

test('status change: refused when someone changed it first; verified by reading it back', async (t) => {
  let patched = false;
  const mock = cwMock([member, statuses,
    { method: 'GET', path: /^\/service\/tickets\/101$/, reply: () => ({ json: { id: 101, board: { id: 1, name: 'Helpdesk' }, status: { id: 10, name: 'New' }, _info: {} } }) },
    { method: 'PATCH', path: /^\/service\/tickets\/101$/, reply: () => { patched = true; return { json: { id: 101, status: { id: 10, name: 'New' } } }; } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const conflict = await call('PATCH', 'tickets/101/status', { user: OWNER, body: { statusId: 30, expectedStatusId: 20 } });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.code, 'conflict'); assert.equal(patched, false);
  // ConnectWise answers but the status didn't change: reported, not claimed as saved.
  const unverified = await call('PATCH', 'tickets/101/status', { user: OWNER, body: { statusId: 30, expectedStatusId: 10 } });
  assert.equal(unverified.status, 502); assert.equal(unverified.body.code, 'unverified');
});

test('note: a ConnectWise timeout is not retried, and the same note can’t be sent again blindly', async (t) => {
  const mock = cwMock([member, ticketGet(), { method: 'POST', path: /^\/service\/tickets\/101\/notes$/, reply: { hang: true } }]);
  t.after(mock.restore);
  const { call } = loadApp({ ...ON, CW_TIMEOUT_MS: '40' });
  const body = { text: 'Rebuilt the profile', nextSteps: 'Call Monday' };
  const r1 = await call('POST', 'tickets/101/notes', { user: OWNER, body, headers: { 'idempotency-key': 'draft-abc-123' } });
  assert.equal(r1.status, 504); assert.equal(r1.body.code, 'outcome-unknown');
  const r2 = await call('POST', 'tickets/101/notes', { user: OWNER, body, headers: { 'idempotency-key': 'draft-abc-123' } });
  assert.equal(r2.status, 409); assert.equal(r2.body.code, 'outcome-unknown');
  assert.equal(mock.count('POST', /notes/), 1);
});

test('time entry: rate-limited write is retried (nothing was saved), then verified', async (t) => {
  const mock = cwMock([member, ticketGet(),
    { method: 'POST', path: /^\/time\/entries$/, reply: ({ n, body }) => (n === 1 ? { status: 429, headers: { 'Retry-After': '0' }, json: {} } : { json: { id: 5001, chargeToId: body.chargeToId, member: { id: 7 } } }) },
  ]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const start = new Date(Date.now() - 3600000).toISOString(), end = new Date(Date.now() - 1800000).toISOString();
  const r = await call('POST', 'tickets/101/time', { user: OWNER, body: { start, end, notes: 'x', nextSteps: 'y', workTypeId: 1 } });
  assert.equal(r.status, 201); assert.equal(r.body.id, 5001); assert.equal(r.body.ticketId, 101);
  assert.equal(mock.count('POST', /time\/entries/), 2);
});

test('time entry: ConnectWise answers without an id → reported as not confirmed', async (t) => {
  const mock = cwMock([member, ticketGet(), { method: 'POST', path: /^\/time\/entries$/, reply: { json: {} } }]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const start = new Date(Date.now() - 3600000).toISOString(), end = new Date(Date.now() - 1800000).toISOString();
  const r = await call('POST', 'tickets/101/time', { user: OWNER, body: { start, end, notes: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 502); assert.equal(r.body.code, 'outcome-unknown');
});

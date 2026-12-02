// Ticket Details dropdowns: PATCH /api/tickets/{id}/fields (priority and board, like ConnectWise).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';
const ON = { ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'details', PRIVATE_BOARDS: 'HR', CW_MAX_RETRIES: '0' };
const member = { method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } };
const boards = { method: 'GET', path: /^\/service\/boards$/, reply: { json: [{ id: 1, name: 'Helpdesk' }, { id: 2, name: 'Onsite' }, { id: 9, name: 'HR' }] } };
const st2 = { method: 'GET', path: /^\/service\/boards\/2\/statuses$/, reply: { json: [{ id: 50, name: 'New Ticket' }, { id: 51, name: 'In Progress' }, { id: 59, name: 'Closed', closedStatus: true }] } };

test('fields: board move takes the same-named status on the new board, priority changes, both read back', async (t) => {
  let cur = { id: 101, board: { id: 1, name: 'Helpdesk' }, status: { id: 20, name: 'In Progress' }, priority: { id: 4, name: 'P4' }, _info: {} };
  let ops = null;
  const mock = cwMock([member, boards, st2,
    { method: 'GET', path: /^\/service\/tickets\/101$/, reply: () => ({ json: cur }) },
    { method: 'PATCH', path: /^\/service\/tickets\/101$/, reply: ({ body }) => { ops = body; cur = { ...cur, board: { id: 2, name: 'Onsite' }, status: { id: 51, name: 'In Progress' }, priority: { id: 3, name: 'P3' } }; return { json: cur }; } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const r = await call('PATCH', 'tickets/101/fields', { user: OWNER, body: { priorityId: 3, boardId: 2, expectedPriorityId: 4, expectedBoardId: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.board, 'Onsite'); assert.equal(r.body.status, 'In Progress'); assert.equal(r.body.priority, 'P3');
  const o = typeof ops === 'string' ? JSON.parse(ops) : ops;
  assert.deepEqual(o.map((x) => [x.path, x.value.id]), [['priority', 3], ['board', 2], ['status', 51]]);
});

test('fields: refused when someone changed it first, onto a private board, or with writes off', async (t) => {
  const mock = cwMock([member, boards, st2,
    { method: 'GET', path: /^\/service\/tickets\/101$/, reply: { json: { id: 101, board: { id: 1, name: 'Helpdesk' }, status: { id: 20, name: 'In Progress' }, priority: { id: 3, name: 'P3' }, _info: {} } } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp(ON);
  const conflict = await call('PATCH', 'tickets/101/fields', { user: OWNER, body: { priorityId: 2, expectedPriorityId: 4 } });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.code, 'conflict');
  const priv = await call('PATCH', 'tickets/101/fields', { user: OWNER, body: { boardId: 9 } });
  assert.equal(priv.status, 403);
  assert.equal(mock.calls.filter((c) => c.method === 'PATCH').length, 0, 'nothing written');
  const off = loadApp({ ...LIVE, ALLOW_TICKET_UPDATES: 'false' });
  assert.equal((await off.call('PATCH', 'tickets/101/fields', { user: OWNER, body: { priorityId: 2 } })).status, 403);
});

test('fields: sample mode moves the ticket and keeps a valid status', async () => {
  const { call } = loadApp({});
  const t0 = require('../src/lib/sample').all()[0];
  const r = await call('PATCH', `tickets/${t0.id}/fields`, { user: OWNER, body: { boardId: 5, priorityId: 2 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.board, 'Onsite'); assert.ok(r.body.priority.startsWith('Priority 2'));
  const after = await call('GET', `tickets/${t0.id}`, { user: OWNER });
  assert.equal(after.body.board, 'Onsite'); assert.equal(after.body.priorityId, 2);
});

// Escalation (section 21): one action, each step remembered, retry skips what worked, never closes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const DELLA = 'dblackholt@acme.example';
const T = 449234;
const ago = (m) => new Date(Date.now() - m * 60000).toISOString();

test('escalate: Resolution time entry, board move, assign the receiving tech; a retry replays and adds nothing', async () => {
  const { call, lib } = loadApp();
  const before = (await call('GET', `tickets/${T}`, { user: DELLA })).body;
  const boards = lib('sample').BOARDS;
  const dest = boards.find((b) => b.id !== before.boardId && !/private/i.test(b.name) && /tier|engineer|senior/i.test(b.name)) || boards.find((b) => b.name !== before.board);
  const body = { issue: 'Printer offline', work: 'Reset spooler, replaced driver', next: 'Client Engineer to check the print server', start: ago(45), end: ago(5), boardId: dest.id, assignTo: 'hralcrest' };
  const r = await call('POST', `tickets/${T}/escalate`, { user: DELLA, body, headers: { 'Idempotency-Key': 'esc-test-0001' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.steps.map((s) => s.step), ['time', 'board', 'assign']);
  const after = (await call('GET', `tickets/${T}`, { user: DELLA })).body;
  assert.equal(after.board, dest.name);
  assert.ok(!after.closed, 'never closed');
  assert.ok((after.resources || []).some((x) => String(x.member).toLowerCase() === 'hralcrest'));
  const res = after.notes.filter((n) => /Issue: Printer offline/.test(n.text || ''));
  assert.equal(res.length, 1);
  assert.ok(res[0].resolution, 'a Resolution entry');
  assert.match(res[0].text, /Work Performed: Reset spooler/);
  const again = await call('POST', `tickets/${T}/escalate`, { user: DELLA, body, headers: { 'Idempotency-Key': 'esc-test-0001' } });
  assert.equal(again.status, 200);
  assert.ok(again.body.steps.every((s) => s.replay || s.skipped));
  const after2 = (await call('GET', `tickets/${T}`, { user: DELLA })).body;
  assert.equal(after2.notes.filter((n) => /Issue: Printer offline/.test(n.text || '')).length, 1, 'no second entry');
});

test('escalate needs the three notes, a destination and a key', async () => {
  const { call } = loadApp();
  const r = await call('POST', `tickets/${T}/escalate`, { user: DELLA, body: { issue: 'x', work: '', next: 'y', start: ago(30), end: ago(1), assignTo: 'hralcrest' }, headers: { 'Idempotency-Key': 'esc-test-0002' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Work Performed/);
  const k = await call('POST', `tickets/${T}/escalate`, { user: DELLA, body: { issue: 'x', work: 'y', next: 'z', start: ago(30), end: ago(1), assignTo: 'hralcrest' } });
  assert.equal(k.status, 400);
});

test('attribution: every audit line says how ConnectWise will show who did it', async () => {
  const { lib } = loadApp();
  const a = lib('attribution');
  assert.equal(a.method('ticket.note'), 'member');
  assert.equal(a.method('ticket.create'), 'stamp');
  assert.equal(a.method('ticket.status'), 'audit-only');
  assert.equal(a.stamp('Della Blackholt'), 'By Della Blackholt Via Acme Dispatch');
  const logs = [];
  await lib('audit').record({ log: (x) => logs.push(x) }, { user: 'dblackholt@acme.example', op: 'ticket.status', ticketId: 1, outcome: 'ok' });
  assert.equal(JSON.parse(logs[0]).attribution, 'audit-only');
});

test('escalation team: the company’s escalation techs and Senior Help Desk (all when none assigned)', async () => {
  const { call, lib } = loadApp();
  const team = lib('escalationteam');
  const r = await team.forCompany({ companyName: 'Calder & Orwell Bayside' });
  assert.equal(r.sheetName, 'Calder and Orwell Bayside', '& and "and" match');
  assert.deepEqual(r.primary.map((x) => x.username), ['zhalmore']);
  assert.deepEqual(r.secondary.map((x) => x.username), ['alangbrook']);
  assert.equal(r.seniorAssigned, false);
  assert.deepEqual(r.senior.map((x) => x.name), ['Della Blackholt', 'Hayden Ralcrest', 'Vera Verton']);
  assert.equal(team.roleOf('Escalation Primary'), 'primary');
  assert.equal(team.roleOf('Sr. Help-Desk'), 'senior');
  const none = await team.forCompany({ companyName: 'Nobody At All LLC' });
  assert.equal(none.source, 'none'); assert.deepEqual(none.primary, []);
  const ep = await call('GET', `tickets/${T}/escalation-team`, { user: DELLA });
  assert.equal(ep.status, 200);
  assert.ok(Array.isArray(ep.body.senior) && ep.body.senior.length >= 3);
});

test('escalate to the company’s escalation tech (a sheet username) assigns them', async () => {
  const { call } = loadApp();
  const r = await call('POST', `tickets/${T}/escalate`, { user: DELLA, body: { issue: 'Server down', work: 'Rebooted', next: 'Escalation tech to check RAID', start: ago(30), end: ago(2), assignTo: 'zhalmore' }, headers: { 'Idempotency-Key': 'esc-test-0003' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = (await call('GET', `tickets/${T}`, { user: DELLA })).body;
  assert.ok((after.resources || []).some((x) => String(x.member).toLowerCase() === 'zhalmore'));
});

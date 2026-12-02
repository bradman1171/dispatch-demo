// One active ticket per technician (section 3) and Worked on Today (section 7).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const DELLA = 'dblackholt@acme.example';
const A = 449078; // New Ticket, assigned to hralcrest
const B = 449234; // New Ticket, unassigned
const WAITING = 15; // Waiting Client Response - 24 Hours (Email)

const ticket = async (call, id) => (await call('GET', `tickets/${id}`, { user: DELLA })).body;
const who = (t) => (t.resources || []).map((r) => String(r.member).toLowerCase());

test('activate A, set it to waiting, activate B: A keeps waiting and loses only my assignment; B is In Progress', async () => {
  const { call } = loadApp();
  const s1 = await call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: A } });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  let a = await ticket(call, A);
  assert.match(a.status, /in progress/i);
  assert.ok(who(a).includes('dblackholt') && who(a).includes('hralcrest'));
  assert.equal((await call('GET', 'work', { user: DELLA })).body.working.ticketId, A);
  // Technician picks a waiting status while completing an entry.
  const st = await call('PATCH', `tickets/${A}/status`, { user: DELLA, body: { statusId: WAITING } });
  assert.equal(st.status, 200, JSON.stringify(st.body));
  const s2 = await call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: B } });
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  assert.equal(s2.body.previous.ticketId, A);
  a = await ticket(call, A);
  const b = await ticket(call, B);
  assert.match(a.status, /waiting client/i, 'A keeps the waiting status');
  assert.deepEqual(who(a), ['hralcrest'], 'only my assignment came off A; the other technician stays');
  assert.match(b.status, /in progress/i);
  assert.ok(who(b).includes('dblackholt'));
  assert.equal((await call('GET', 'work', { user: DELLA })).body.working.ticketId, B);
});

test('turn off: indicator cleared, only my assignment removed, status preserved', async () => {
  const { call } = loadApp();
  await call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: A } });
  const r = await call('POST', 'work', { user: DELLA, body: { action: 'stop' } });
  assert.equal(r.status, 200); assert.equal(r.body.stopped, A); assert.equal(r.body.working, null);
  const a = await ticket(call, A);
  assert.match(a.status, /in progress/i, 'status unchanged');
  assert.deepEqual(who(a), ['hralcrest']);
});

test('rapid clicks and two tabs: no duplicate assignment, never two active tickets', async () => {
  const { call } = loadApp();
  const same = await Promise.all([1, 2, 3].map(() => call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: B } })));
  assert.ok(same.every((r) => r.status === 200));
  assert.equal(who(await ticket(call, B)).filter((x) => x === 'dblackholt').length, 1);
  // Two tabs pick different tickets at once: exactly one ends active and I'm assigned only there.
  await Promise.all([call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: A } }), call('POST', 'work', { user: DELLA, body: { action: 'start', ticketId: B } })]);
  const active = (await call('GET', 'work', { user: DELLA })).body.working.ticketId;
  const onA = who(await ticket(call, A)).includes('dblackholt'), onB = who(await ticket(call, B)).includes('dblackholt');
  assert.equal(onA + onB, 1, 'assigned to exactly one');
  assert.equal(active === A ? onA : onB, true);
});

test('worked on today: another technician\'s saved time, note or activation shows; viewing does not', async () => {
  const { call, lib } = loadApp();
  const users = lib('users');
  const { token } = await users.invite({ email: 'vverton@acme.example', name: 'Vera Verton', roles: ['tech'] }, DELLA, () => true);
  await users.confirmInvite(token, 'vverton@acme.example');
  await call('GET', `tickets/${B}`, { user: 'vverton@acme.example' }); // viewing only
  assert.deepEqual((await call('GET', `tickets/${B}/today`, { user: DELLA })).body.people, []);
  await call('POST', `tickets/${B}/notes`, { user: 'vverton@acme.example', body: { text: 'Checked the mailbox', nextSteps: 'Call Dana' } });
  await call('POST', 'work', { user: 'vverton@acme.example', body: { action: 'start', ticketId: B } });
  const r = await call('GET', `tickets/${B}/today`, { user: DELLA });
  assert.equal(r.body.people.length, 1, 'each technician once');
  assert.equal(r.body.people[0].kind, 'working', 'their latest action');
  // Still shown after they stop.
  await call('POST', 'work', { user: 'vverton@acme.example', body: { action: 'stop' } });
  assert.equal((await call('GET', `tickets/${B}/today`, { user: DELLA })).body.people.length, 1);
  // Your own activity is not listed for you.
  assert.equal((await call('GET', `tickets/${B}/today`, { user: 'vverton@acme.example' })).body.people.length, 0);
});

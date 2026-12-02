// Invite-only access (section 1) and email verification (section 2).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const DELLA = 'dblackholt@acme.example', KAI = 'dwexwick@acme.example';
const get = (call, user) => call('GET', 'servicedesk?queue=helpdesk', { user });

test('the two approved accounts start active; an unlisted employee in the same tenant is refused', async () => {
  const { call } = loadApp();
  assert.equal((await get(call, DELLA)).status, 200);
  assert.equal((await get(call, KAI)).status, 200);
  const r = await get(call, 'someone@acme.example');
  assert.equal(r.status, 403); assert.equal(r.body.code, 'not-invited');
  // Direct ticket links and other protected APIs too.
  for (const p of ['tickets/450144', 'mytickets', 'presence', 'onsite', 'search?q=mail', 'manage/time', 'prefs']) {
    const x = await call('GET', p, { user: 'someone@acme.example' });
    assert.equal(x.status, 403, p);
  }
});

test('deactivation and removal block the very next request, even from an open session', async () => {
  const { call } = loadApp();
  assert.equal((await get(call, KAI)).status, 200);
  const d = await call('PATCH', `manage/users/${encodeURIComponent(KAI)}`, { user: DELLA, body: { status: 'inactive' } });
  assert.equal(d.status, 200);
  const r = await get(call, KAI);
  assert.equal(r.status, 403); assert.equal(r.body.code, 'inactive');
  assert.equal((await call('PATCH', `manage/users/${encodeURIComponent(KAI)}`, { user: DELLA, body: { status: 'active' } })).status, 200);
  assert.equal((await get(call, KAI)).status, 200);
  assert.equal((await call('DELETE', `manage/users/${encodeURIComponent(KAI)}`, { user: DELLA })).status, 200);
  assert.equal((await get(call, KAI)).body.code, 'not-invited');
});

test('seeded once: a removed starting account does not come back on the next read', async () => {
  const { call, lib } = loadApp();
  await call('DELETE', `manage/users/${encodeURIComponent(KAI)}`, { user: DELLA });
  await lib('users').load(true);
  assert.equal((await get(call, KAI)).body.code, 'not-invited');
});

test('the last active admin cannot be removed or deactivated', async () => {
  const { call, lib } = loadApp();
  await call('DELETE', `manage/users/${encodeURIComponent(KAI)}`, { user: DELLA });
  const u = lib('users');
  await assert.rejects(u.update(DELLA, { roles: ['tech'] }, 'x'), (e) => e.code === 'last-admin');
  await assert.rejects(u.update(DELLA, { status: 'inactive' }, 'x'), (e) => e.code === 'last-admin');
  await assert.rejects(u.remove(DELLA), (e) => e.code === 'last-admin');
  // Through the API, an admin can't lock themselves out either.
  assert.equal((await call('PATCH', `manage/users/${encodeURIComponent(DELLA)}`, { user: DELLA, body: { status: 'inactive' } })).status, 400);
});

test('ordinary technicians cannot manage users', async () => {
  const { call, lib } = loadApp();
  const { token } = await lib('users').invite({ email: 'tech@acme.example', roles: ['tech'] }, DELLA, () => true);
  await lib('users').confirmInvite(token, 'tech@acme.example');
  for (const [m, p, body] of [['GET', 'manage/users'], ['POST', 'manage/users', { email: 'x@acme.example', roles: [] }], ['GET', 'manage/time'], ['GET', 'manage/settings'], ['GET', 'manage/status'], ['DELETE', `manage/users/${encodeURIComponent(KAI)}`]]) {
    const r = await call(m, p, { user: 'tech@acme.example', body });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
});

test('the user list cannot be read: protected data stays blocked', async () => {
  const { call } = loadApp({ DISPATCH_DB: 'DefaultEndpointsProtocol=http;AccountName=x;AccountKey=eA==;TableEndpoint=http://127.0.0.1:9/x;' });
  const r = await get(call, DELLA);
  assert.equal(r.status, 503); assert.equal(r.body.code, 'users-unavailable');
});

test('invitation: pending until confirmed; preview changes nothing; wrong account refused; single use', async () => {
  const { call } = loadApp();
  const add = await call('POST', 'manage/users', { user: DELLA, body: { email: 'New.Hire@acme.example', roles: ['tech'] } });
  assert.equal(add.status, 200);
  const token = add.body.token;
  assert.ok(token && token.length >= 40);
  assert.equal(add.body.users.find((u) => u.email === 'new.hire@acme.example').status, 'pending');
  assert.ok(add.body.invited.invite.expiresAt);
  // Pending: no protected data.
  assert.equal((await get(call, 'new.hire@acme.example')).body.code, 'pending-verification');
  // Opening or previewing the link (even many times) leaves it pending.
  for (let i = 0; i < 3; i++) {
    const p = await call('GET', `invite/${token}`, { user: 'new.hire@acme.example' });
    assert.equal(p.status, 200); assert.equal(p.body.state, 'valid'); assert.equal(p.body.matches, true);
  }
  assert.equal((await get(call, 'new.hire@acme.example')).body.code, 'pending-verification');
  // Signed in with the wrong account: told which account, nothing changes.
  const pw = await call('GET', `invite/${token}`, { user: DELLA });
  assert.equal(pw.body.matches, false);
  const w = await call('POST', `invite/${token}/confirm`, { user: DELLA, body: {} });
  assert.equal(w.status, 403); assert.equal(w.body.code, 'wrong-account');
  // Confirm Access with the right account.
  const c = await call('POST', `invite/${token}/confirm`, { user: 'new.hire@acme.example', body: {} });
  assert.equal(c.status, 200);
  assert.equal((await get(call, 'new.hire@acme.example')).status, 200);
  // Single use.
  const again = await call('POST', `invite/${token}/confirm`, { user: 'new.hire@acme.example', body: {} });
  assert.equal(again.status, 404);
});

test('resend invalidates the previous link; revoke and removal invalidate outstanding links', async () => {
  const { call } = loadApp();
  const first = (await call('POST', 'manage/users', { user: DELLA, body: { email: 'a@acme.example', roles: ['tech'] } })).body.token;
  const second = (await call('POST', `manage/users/${encodeURIComponent('a@acme.example')}/resend`, { user: DELLA, body: {} })).body.token;
  assert.notEqual(first, second);
  assert.equal((await call('GET', `invite/${first}`, { user: 'a@acme.example' })).body.state, 'invalid');
  assert.equal((await call('GET', `invite/${second}`, { user: 'a@acme.example' })).body.state, 'valid');
  assert.equal((await call('POST', `manage/users/${encodeURIComponent('a@acme.example')}/revoke`, { user: DELLA, body: {} })).status, 200);
  assert.equal((await call('GET', `invite/${second}`, { user: 'a@acme.example' })).body.state, 'invalid');
  const third = (await call('POST', 'manage/users', { user: DELLA, body: { email: 'b@acme.example', roles: [] } })).body.token;
  await call('DELETE', `manage/users/${encodeURIComponent('b@acme.example')}`, { user: DELLA });
  assert.equal((await call('POST', `invite/${third}/confirm`, { user: 'b@acme.example', body: {} })).status, 404);
});

test('expired invitations cannot be confirmed', async () => {
  const { call } = loadApp({ INVITE_HOURS: '-1' });
  const t = (await call('POST', 'manage/users', { user: DELLA, body: { email: 'late@acme.example', roles: [] } })).body.token;
  assert.equal((await call('GET', `invite/${t}`, { user: 'late@acme.example' })).body.state, 'expired');
  const r = await call('POST', `invite/${t}/confirm`, { user: 'late@acme.example', body: {} });
  assert.equal(r.status, 410);
});

test('pending invitees reach only the invitation endpoints', async () => {
  const { call } = loadApp();
  const t = (await call('POST', 'manage/users', { user: DELLA, body: { email: 'p@acme.example', roles: ['tech', 'admin'] } })).body.token;
  assert.equal((await call('GET', 'me', { user: 'p@acme.example' })).status, 403);
  assert.equal((await call('GET', 'manage/users', { user: 'p@acme.example' })).status, 403);
  assert.equal((await call('GET', `invite/${t}`, { user: 'p@acme.example' })).status, 200);
});

test('names follow ConnectWise: a member name replaces the typed one, marked as from ConnectWise', async () => {
  const { lib } = loadApp();
  const users = lib('users');
  await users.invite({ email: 'adayton@acme.example', name: 'ada', roles: ['tech'] }, 'dblackholt@acme.example', () => true);
  const r = await users.syncName('adayton@acme.example', 'Remy Dayton');
  assert.equal(r.name, 'Remy Dayton'); assert.equal(r.nameFrom, 'connectwise');
  assert.equal(await users.syncName('adayton@acme.example', 'Remy Dayton'), null, 'no write when nothing changed');
  const row = (await users.list()).users.find((u) => u.email === 'adayton@acme.example');
  assert.equal(row.name, 'Remy Dayton'); assert.equal(row.status, 'pending', 'the name sync leaves the invitation alone');
});

test('for now, with no database: any Acme account gets in as Technician + Admin; other domains still refused; a DB turns it off', async () => {
  const { call, lib } = loadApp({ DOMAIN_ACCESS: 'on' });
  const r = await get(call, 'adayton@acme.example');
  assert.equal(r.status, 200);
  assert.deepEqual(await lib('users').roles('adayton@acme.example'), ['tech', 'admin']);
  const list = await call('GET', 'manage/users', { user: 'adayton@acme.example' });
  assert.equal(list.status, 200, 'an auto-added Acme account can open User Access');
  assert.ok(list.body.users.some((u) => u.email === 'adayton@acme.example' && u.status === 'active'));
  assert.equal((await get(call, 'someone@gmail.com')).status, 403);
  // Deactivating still blocks them for the life of the server.
  await call('PATCH', `manage/users/${encodeURIComponent('adayton@acme.example')}`, { user: DELLA, body: { status: 'inactive' } });
  assert.equal((await get(call, 'adayton@acme.example')).status, 403);
  const withDb = loadApp({ DOMAIN_ACCESS: 'on', DISPATCH_DB: 'UseDevelopmentStorage=true' });
  assert.equal(withDb.lib('users').openDomain(), false, 'connecting the database makes it invite-only again');
});

// Authentication and authorization: sign-in, tenant, approved users, roles, write switches.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, principal, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';

test('no sign-in is 401, other providers and domains are 403', async () => {
  const { call } = loadApp();
  assert.equal((await call('GET', 'mytickets')).status, 401);
  assert.equal((await call('GET', 'mytickets', { user: principal(OWNER, { provider: 'github' }) })).status, 403);
  assert.equal((await call('GET', 'mytickets', { user: 'someone@gmail.com' })).status, 403);
  assert.equal((await call('GET', 'mytickets', { user: OWNER })).status, 200);
});

test('tenant restriction: missing or different tenant id is refused when ENTRA_TENANT_ID is set', async () => {
  const { call } = loadApp({ ENTRA_TENANT_ID: '11111111-2222-3333-4444-555555555555' });
  const no = await call('GET', 'mytickets', { user: principal(OWNER) });
  assert.equal(no.status, 403); assert.equal(no.body.code, 'wrong-tenant');
  const other = await call('GET', 'mytickets', { user: principal(OWNER, { tid: '99999999-0000-0000-0000-000000000000' }) });
  assert.equal(other.status, 403);
  const ok = await call('GET', 'mytickets', { user: principal(OWNER, { tid: '11111111-2222-3333-4444-555555555555' }) });
  assert.equal(ok.status, 200);
});

test('approved users only: a Acme account that was not invited is refused', async () => {
  const { call, lib } = loadApp();
  const r = await call('GET', 'servicedesk?queue=helpdesk', { user: 'newhire@acme.example' });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'not-invited');
  const { token } = await lib('users').invite({ email: 'newhire@acme.example', roles: [] }, OWNER, () => true);
  assert.equal((await call('GET', 'servicedesk?queue=helpdesk', { user: 'newhire@acme.example' })).body.code, 'pending-verification');
  await lib('users').confirmInvite(token, 'newhire@acme.example');
  assert.equal((await call('GET', 'servicedesk?queue=helpdesk', { user: 'newhire@acme.example' })).status, 200);
});

test('fails closed when the user list cannot be read', async () => {
  // A database that refuses connections: the user list can't load, so nobody but main admins gets in.
  const { call } = loadApp({ DISPATCH_DB: 'DefaultEndpointsProtocol=http;AccountName=x;AccountKey=eA==;TableEndpoint=http://127.0.0.1:9/x;' });
  const r = await call('GET', 'servicedesk?queue=helpdesk', { user: 'tech@acme.example' });
  assert.equal(r.status, 503); assert.equal(r.body.code, 'users-unavailable');
});

test('changes need the Technician role', async () => {
  const { call, lib } = loadApp();
  const { token } = await lib('users').invite({ email: 'viewer@acme.example', roles: [] }, OWNER, () => true);
  await lib('users').confirmInvite(token, 'viewer@acme.example');
  const r = await call('POST', 'tickets/450144/notes', { user: 'viewer@acme.example', body: { text: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'not-tech');
});

test('cross-site and non-JSON writes are blocked', async () => {
  const { call } = loadApp();
  const r1 = await call('POST', 'tickets/450144/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(r1.status, 403);
  const r2 = await call('POST', 'tickets/450144/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' }, headers: { 'content-type': 'text/plain' } });
  assert.equal(r2.status, 403);
});

test('live mode is read-only unless ALLOW_TICKET_UPDATES=true AND the workflow is in WRITE_FEATURES', async (t) => {
  const mock = cwMock([{ method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } }]);
  t.after(mock.restore);
  let app = loadApp({ ...LIVE });
  let r = await app.call('POST', 'tickets/1/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 403); assert.equal(r.body.code, 'writes-off');
  app = loadApp({ ...LIVE, ALLOW_TICKET_UPDATES: 'true' });
  r = await app.call('POST', 'tickets/1/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 403, 'no WRITE_FEATURES = nothing allowed');
  app = loadApp({ ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'time' });
  r = await app.call('POST', 'tickets/1/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 403, 'notes not listed');
  assert.equal(mock.count('POST', /notes/), 0, 'nothing was sent to ConnectWise');
  // The ticket view tells the app which workflows are on.
  assert.deepEqual(app.lib('writes').enabledFeatures(), ['time']);
});

test('ALLOW_TICKET_UPDATES=false turns off demo writes too', async () => {
  const { call } = loadApp({ ALLOW_TICKET_UPDATES: 'false' });
  const r = await call('POST', 'tickets/450144/notes', { user: OWNER, body: { text: 'x', nextSteps: 'y' } });
  assert.equal(r.status, 403);
});

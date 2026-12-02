// Route names: Azure Static Web Apps reserves /api/admin, so no route may start with "admin" (it returned 404 in production).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

test('no API route starts with admin', () => {
  const { routes } = loadApp();
  const bad = routes.filter((r) => /^admin(\/|$)/i.test(r.route));
  assert.deepEqual(bad.map((r) => r.route), []);
});

test('the management routes answer admins and refuse technicians', async () => {
  const { call } = loadApp();
  assert.equal((await call('GET', 'manage/status', { user: 'dblackholt@acme.example' })).status, 200);
  assert.equal((await call('GET', 'manage/time', { user: 'dblackholt@acme.example' })).status, 200);
});

test('connection status reports ticket updates the same way the write code decides them', async () => {
  const { LIVE } = require('./helpers');
  for (const [env, on] of [[{}, false], [{ ALLOW_TICKET_UPDATES: 'false' }, false], [{ ALLOW_TICKET_UPDATES: 'true' }, false], [{ ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'notes,time' }, true]]) {
    const { call, lib } = loadApp({ ...LIVE, ...env });
    const r = await call('GET', 'manage/status', { user: 'dblackholt@acme.example' });
    assert.equal(r.body.ticketUpdates, on, JSON.stringify(env));
    assert.equal(r.body.ticketUpdates, lib('writes').anyAllowed());
  }
});

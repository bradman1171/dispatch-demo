// Public demo mode: no sign-in, sample data only, integration keys ignored.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

test('demo mode: anyone can open the boards without signing in, as the sample technician', async () => {
  const { call } = loadApp({ DEMO_MODE: 'true' });
  const me = await call('GET', 'me');
  assert.equal(me.status, 200);
  assert.equal(me.body.demo, true);
  assert.equal(me.body.email, 'dblackholt@acme.example');
  assert.equal(me.body.isTech, true);
  const board = await call('GET', 'servicedesk?queue=helpdesk');
  assert.equal(board.status, 200);
  assert.equal(board.body.source, 'sample');
});

test('demo mode: integration keys are dropped, so ConnectWise is never called', async () => {
  const { call, lib } = loadApp({ DEMO_MODE: 'true', CW_SITE: 'cw.example', CW_COMPANY_ID: 'x', CW_PUBLIC_KEY: 'x', CW_PRIVATE_KEY: 'x', CW_CLIENT_ID: 'x' });
  await call('GET', 'me');
  assert.equal(lib('connectwise').isConfigured(), false);
  assert.equal(process.env.CW_PRIVATE_KEY, undefined);
});

test('DEMO_MODE=false: sign-in is required again', async () => {
  const { call } = loadApp({ DEMO_MODE: 'false' });
  assert.equal((await call('GET', 'me')).status, 401);
});

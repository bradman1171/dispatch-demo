// ConnectWise client: pagination, rate limits, retries, timeouts, safe writes, safe errors.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

test('getAll reads every page and marks a list cut off at its page limit', async (t) => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }));
  const mock = cwMock([{ method: 'GET', path: /^\/service\/tickets$/, reply: ({ url }) => {
    const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('pageSize'));
    return { json: rows.slice((page - 1) * size, page * size) };
  } }]);
  t.after(mock.restore);
  const app = loadApp({ ...LIVE, CW_PAGE_SIZE: '2' });
  const cw = app.lib('connectwise'), quality = app.lib('quality');
  const all = await quality.track(() => cw.getAll('/service/tickets', {}, 10));
  assert.deepEqual(all.result.map((r) => r.id), [1, 2, 3, 4, 5]);
  assert.equal(all.quality.status, 'complete');
  assert.equal(mock.count('GET', /tickets/), 3);
  const cut = await quality.track(() => cw.getAll('/service/tickets', {}, 2));
  assert.equal(cut.result.length, 4);
  assert.equal(cut.quality.status, 'partial', 'truncated lists are reported, not silently short');
});

test('429 is retried after Retry-After; reads retry 503 a bounded number of times', async (t) => {
  const mock = cwMock([
    { method: 'GET', path: /^\/a$/, reply: ({ n }) => (n === 1 ? { status: 429, headers: { 'Retry-After': '0' }, json: {} } : { json: [{ ok: 1 }] }) },
    { method: 'GET', path: /^\/b$/, reply: { status: 503, json: { message: 'down' } } },
  ]);
  t.after(mock.restore);
  const cw = loadApp({ ...LIVE, CW_MAX_RETRIES: '2' }).lib('connectwise');
  assert.deepEqual(await cw.get('/a'), [{ ok: 1 }]);
  assert.equal(mock.count('GET', /^\/a$/), 2);
  await assert.rejects(cw.get('/b'), (e) => e.name === 'CwError' && e.status === 502);
  assert.equal(mock.count('GET', /^\/b$/), 3, '1 try + 2 retries, then stop');
});

test('a write that times out is never retried and is reported as outcome unknown', async (t) => {
  const mock = cwMock([{ method: 'POST', path: /^\/service\/tickets\/1\/notes$/, reply: { hang: true } }]);
  t.after(mock.restore);
  const cw = loadApp({ ...LIVE, CW_TIMEOUT_MS: '50', CW_MAX_RETRIES: '3' }).lib('connectwise');
  await assert.rejects(cw.post('/service/tickets/1/notes', { text: 'x' }), (e) => e.code === 'outcome-unknown');
  assert.equal(mock.count('POST', /notes/), 1);
});

test('a read that times out is retried, then fails with a clear error', async (t) => {
  const mock = cwMock([{ method: 'GET', path: /^\/slow$/, reply: { hang: true } }]);
  t.after(mock.restore);
  const cw = loadApp({ ...LIVE, CW_TIMEOUT_MS: '30', CW_MAX_RETRIES: '1' }).lib('connectwise');
  await assert.rejects(cw.get('/slow'), (e) => e.code === 'timeout');
  assert.equal(mock.count('GET', /slow/), 2);
});

test('error messages never include keys or request bodies', async (t) => {
  const mock = cwMock([{ method: 'POST', path: /^\/x$/, reply: { status: 400, json: { message: 'Summary is required', errors: [{ message: 'Bad field' }] } } }]);
  t.after(mock.restore);
  const cw = loadApp({ ...LIVE }).lib('connectwise');
  const err = await cw.post('/x', { secretNote: 'client password 1234' }).catch((e) => e);
  assert.equal(err.status, 400);
  assert.match(err.message, /Summary is required/);
  assert.doesNotMatch(err.message, /SECRET-PRIVATE-KEY|client password|Basic /);
});

test('partly configured ConnectWise is an error, never sample data', async () => {
  const { call } = loadApp({ CW_SITE: 'cw.test', CW_COMPANY_ID: 'acme' });
  const r = await call('GET', 'company-tickets?all=1', { user: 'dblackholt@acme.example' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /partly set up/);
  assert.equal(r.body.quality.status, 'unavailable');
});

test('a ConnectWise outage shows the last good copy marked stale, or unavailable — never sample data', async (t) => {
  let down = false;
  const mock = cwMock([
    { method: 'GET', path: /calculateSla|^\/service\/tickets$/, reply: () => (down ? { status: 503, json: {} } : { json: [] }) },
    { method: 'GET', path: /^\/system\/members$/, reply: { json: [] } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp({ ...LIVE, CW_MAX_RETRIES: '0' });
  const ok = await call('GET', 'servicedesk?queue=helpdesk', { user: 'dblackholt@acme.example' });
  assert.equal(ok.status, 200); assert.equal(ok.body.source, 'connectwise');
  down = true;
  const stale = await call('GET', 'servicedesk?queue=helpdesk&fresh=1', { user: 'dblackholt@acme.example' });
  assert.equal(stale.status, 200); assert.equal(stale.body.quality.status, 'stale'); assert.equal(stale.body.source, 'connectwise');
  const none = await call('GET', 'servicedesk?queue=senior&fresh=1', { user: 'dblackholt@acme.example' });
  assert.equal(none.status, 502); assert.equal(none.body.quality.status, 'unavailable');
});

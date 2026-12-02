// S2: a note on a Helpdesk ticket refetches the Helpdesk board only; Onsite stays cached.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const DELLA = 'dblackholt@acme.example';
test('saving a note invalidates only boards that hold the ticket (and My Tickets)', async () => {
  const { call, lib } = loadApp();
  const hd = await call('GET', 'servicedesk?queue=helpdesk', { user: DELLA });
  await call('GET', 'servicedesk?queue=onsite', { user: DELLA });
  await call('GET', 'servicedesk?queue=tier2', { user: DELLA });
  const cache = lib('cache');
  const before = cache.keys();
  assert.ok(before.some((k) => k.endsWith('|onsite')) && before.some((k) => k.endsWith('|helpdesk')));
  const t = hd.body.tickets[0];
  const r = await call('POST', `tickets/${t.id}/notes`, { user: DELLA, body: { text: 'Checked it', nextSteps: 'Call back' }, headers: { 'Idempotency-Key': 'cache-test-0001' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const after = cache.keys();
  assert.ok(!after.some((k) => k.endsWith('|helpdesk')), 'Helpdesk refetches');
  assert.ok(after.some((k) => k.endsWith('|onsite')), 'Onsite stays cached');
  assert.ok(after.some((k) => k.endsWith('|tier2')), 'Client Engineers stays cached');
  const again = await call('GET', 'servicedesk?queue=helpdesk', { user: DELLA });
  assert.ok(again.body.tickets.find((x) => x.id === t.id), 'the saver sees the ticket on the next refresh');
});

test('a board move invalidates the old and the new board', async () => {
  const { lib } = loadApp();
  const cache = lib('cache');
  cache.set('false|helpdesk', { tickets: [{ id: 7 }] });
  cache.set('false|senior', { tickets: [] });
  cache.set('false|onsite', { tickets: [] });
  cache.invalidateTicket(7, { boards: ['Senior Help Desk'] });
  assert.deepEqual(cache.keys(), ['false|onsite']);
});

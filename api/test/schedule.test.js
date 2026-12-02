// Scheduling: availability across all calendar entries, server-side re-check, time zones.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const OWNER = 'dblackholt@acme.example';
const iso = (ms) => new Date(ms).toISOString();

function busySlot(lib) {
  // Put a known calendar entry on a sample ticket for dblackholt 40 days out, 16:00–17:00 UTC (clear of sample bookings).
  const t = lib('sample').all().find((x) => x.id !== 450144);
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 40); d.setUTCHours(16, 0, 0, 0);
  t.schedule = [...(t.schedule || []), { id: 99001, member: { identifier: 'dblackholt', name: 'Della Blackholt' }, dateStart: iso(d), dateEnd: iso(+d + 3600000) }];
  return { start: +d, ticket: t.id };
}

test('overlapping slot → 409 with the conflicts; back-to-back is fine; "schedule anyway" works', async () => {
  const { call, lib } = loadApp();
  const b = busySlot(lib);
  const over = await call('POST', 'tickets/450144/schedule', { user: OWNER, body: { start: iso(b.start + 1800000), end: iso(b.start + 5400000) } });
  assert.equal(over.status, 409); assert.equal(over.body.code, 'schedule-conflict');
  assert.equal(over.body.conflicts[0].ticketId, b.ticket);
  const after = await call('POST', 'tickets/450144/schedule', { user: OWNER, body: { start: iso(b.start + 3600000), end: iso(b.start + 7200000) } });
  assert.equal(after.status, 201, 'starting exactly when the other ends is not a conflict');
  const anyway = await call('POST', 'tickets/450144/schedule', { user: OWNER, body: { start: iso(b.start), end: iso(b.start + 1800000), allowConflicts: true } });
  assert.equal(anyway.status, 201);
  const av = await call('GET', `schedule/availability?start=${encodeURIComponent(iso(b.start))}&end=${encodeURIComponent(iso(b.start + 600000))}`, { user: OWNER });
  assert.equal(av.status, 200); assert.ok(av.body.conflicts.length >= 1);
});

test('times without a time zone are refused', async () => {
  const { call } = loadApp();
  const r = await call('POST', 'tickets/450144/schedule', { user: OWNER, body: { start: '2026-12-01T09:00', end: '2026-12-01T10:00' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /time zone/);
});

test('live: availability looks at every entry type, private tickets show only as Busy, ConnectWise also refuses conflicts', async (t) => {
  const start = Date.now() + 86400000;
  const mock = cwMock([
    { method: 'GET', path: /^\/system\/members$/, reply: { json: [{ id: 7, identifier: 'dblackholt', firstName: 'Della', lastName: 'Blackholt' }] } },
    { method: 'GET', path: /^\/service\/tickets\/101$/, reply: { json: { id: 101, board: { name: 'Helpdesk' } } } },
    { method: 'GET', path: /^\/service\/tickets$/, reply: { json: [{ id: 8080 }] } }, // ids on private boards
    { method: 'GET', path: /^\/schedule\/entries$/, reply: ({ url }) => ({ json: /member\/id=7/.test(url.searchParams.get('conditions') || '') ? [
      { id: 1, objectId: 8080, name: 'HR: salary review', type: { identifier: 'S' }, dateStart: iso(start), dateEnd: iso(start + 3600000) },
      { id: 2, objectId: 0, name: 'Team meeting', type: { identifier: 'C' }, dateStart: iso(start), dateEnd: iso(start + 1800000) },
    ] : [] }) },
    { method: 'POST', path: /^\/schedule\/entries$/, reply: { json: { id: 3 } } },
  ]);
  t.after(mock.restore);
  const { call } = loadApp({ ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'schedule', PRIVATE_BOARDS: 'HR' });
  const r = await call('POST', 'tickets/101/schedule', { user: OWNER, body: { start: iso(start), end: iso(start + 3600000) } });
  assert.equal(r.status, 409);
  const names = r.body.conflicts.map((c) => `${c.kind}:${c.name}`).sort();
  assert.deepEqual(names, ['Meeting / activity:Team meeting', 'Ticket:Busy']);
  assert.ok(!JSON.stringify(r.body).includes('salary'), 'nothing from the private ticket leaks');
  assert.equal(mock.count('POST', /schedule\/entries/), 0);
  const ok = await call('POST', 'tickets/101/schedule', { user: OWNER, body: { start: iso(start), end: iso(start + 3600000), allowConflicts: true } });
  assert.equal(ok.status, 201);
  // Only when the tech chose "schedule anyway" is ConnectWise told to allow the overlap.
  assert.equal(mock.calls.find((c) => c.method === 'POST').body.allowScheduleConflictsFlag, true);
});

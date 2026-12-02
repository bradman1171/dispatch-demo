// Work hours and time zones (section 16), scheduling for yourself or someone else (section 13), B4.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const BOISE = { tz: 'America/Boise', days: { 1: ['08:00', '17:30'], 2: ['08:00', '17:30'], 3: ['08:00', '17:30'], 4: ['08:00', '17:30'], 5: ['08:00', '17:30'] } };
const SUNDAY_EVENING = Date.parse('2026-11-29T20:00:00-07:00'); // Sun Nov 29, 8 PM Boise

test('Boise 8:00 AM–5:30 PM: a free Monday offers 8:00 AM for 30 minutes, 9:00 AM if 8–9 is booked', () => {
  const { lib } = loadApp();
  const wh = lib('workhours');
  const w = wh.clean(BOISE);
  assert.equal(wh.nextOpen(w, 30, [], { from: SUNDAY_EVENING }).start, new Date('2026-11-30T08:00:00-07:00').toISOString());
  const busy = [{ start: '2026-11-30T15:00:00Z', end: '2026-11-30T16:00:00Z' }]; // 8:00–9:00 Boise
  assert.equal(wh.nextOpen(w, 30, busy, { from: SUNDAY_EVENING }).start, new Date('2026-11-30T09:00:00-07:00').toISOString());
});

test('an earlier shift gets the earlier slot; the whole visit must fit inside one shift', () => {
  const { lib } = loadApp();
  const wh = lib('workhours');
  const early = wh.clean({ tz: 'America/Boise', days: { 1: ['06:00', '15:00'] } });
  assert.equal(wh.nextOpen(early, 30, [], { from: SUNDAY_EVENING }).start, new Date('2026-11-30T06:00:00-07:00').toISOString());
  // 2-hour visit, shift ends 15:00, busy until 13:30: does not fit Monday, rolls to the next Monday.
  const r = wh.nextOpen(early, 120, [{ start: '2026-11-30T13:00:00Z', end: '2026-11-30T20:30:00Z' }], { from: SUNDAY_EVENING });
  assert.equal(r.start, new Date('2026-12-07T06:00:00-07:00').toISOString());
});

test('a different time zone: an Eastern technician is judged on Eastern hours', () => {
  const { lib } = loadApp();
  const wh = lib('workhours');
  const east = wh.clean({ tz: 'America/New_York', days: { 1: ['08:00', '17:00'] } });
  assert.equal(wh.nextOpen(east, 30, [], { from: SUNDAY_EVENING }).start, new Date('2026-11-30T08:00:00-05:00').toISOString());
  assert.equal(wh.withinShift(east, Date.parse('2026-11-30T07:00:00-07:00'), Date.parse('2026-11-30T07:30:00-07:00')), true, '7 AM Boise is 9 AM Eastern');
});

test('no saved hours: Next Open says Work Schedule Not Set instead of assuming 6:00 AM', async () => {
  const { call } = loadApp();
  const r = await call('GET', 'schedule/next-open?member=hralcrest&minutes=30', { user: 'dblackholt@acme.example' });
  assert.equal(r.status, 200); assert.equal(r.body.notSet, true);
  const save = await call('PATCH', 'prefs', { user: 'dblackholt@acme.example', body: { changes: { workSchedule: JSON.stringify(BOISE) } } });
  assert.equal(save.status, 200);
  const mine = await call('GET', 'schedule/next-open?member=dblackholt&minutes=30', { user: 'dwexwick@acme.example' });
  assert.equal(mine.body.tz, 'America/Boise'); assert.ok(mine.body.slot);
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', hour: 'numeric', hourCycle: 'h23' }).format(new Date(mine.body.slot.start));
  assert.ok(Number(hour) >= 8 && Number(hour) < 18, `inside Della's hours, got ${hour}`);
});

test('B4: "today" is the local day, so yesterday afternoon is past at 9 PM Mountain', () => {
  const { lib } = loadApp();
  const wh = lib('workhours');
  const nine = Date.parse('2026-11-30T21:00:00-07:00');
  const start = wh.localDayStart('America/Boise', nine);
  assert.equal(new Date(start).toISOString(), new Date('2026-11-30T00:00:00-07:00').toISOString());
  assert.ok(Date.parse('2026-11-29T17:30:00-07:00') < start, 'yesterday 5:30 PM is before today began');
});

test('section 13: move one booking, keep the other technician, add a third; a refused move keeps the old booking', async () => {
  const { call, lib } = loadApp();
  const T = 449234;
  const put = (memberId, start, end, extra = {}) => call('POST', `tickets/${T}/schedule`, { user: 'dblackholt@acme.example', body: { memberId, start, end, allowConflicts: true, ...extra } });
  const members = (await call('GET', 'members', { user: 'dblackholt@acme.example' })).body;
  const id = (ident) => members.find((m) => m.identifier === ident).id;
  const a = await put(id('dblackholt'), '2026-12-07T16:00:00Z', '2026-12-07T17:00:00Z'); // Mon 9:00 Boise
  const b = await put(id('hralcrest'), '2026-12-07T18:00:00Z', '2026-12-07T19:00:00Z');
  assert.equal(a.status, 201); assert.equal(b.status, 201);
  // Move Della's Monday 9:00 to Wednesday 2:00 PM.
  const mv = await put(id('dblackholt'), '2026-12-09T21:00:00Z', '2026-12-09T22:00:00Z', { entryId: a.body.entryId });
  assert.equal(mv.status, 201); assert.equal(mv.body.mode, 'moved');
  let res = await lib('schedule').loadResources(T);
  const della = res.filter((r) => r.member === 'dblackholt' && r.start);
  assert.equal(della.length, 1, 'one active appointment for Della');
  assert.equal(new Date(della[0].start).toISOString(), '2026-12-09T21:00:00.000Z');
  assert.ok(res.some((r) => r.member === 'hralcrest' && r.start), 'the other technician keeps theirs');
  // A third technician: assignment and appointment together.
  const c = await put(id('vverton'), '2026-12-10T16:00:00Z', '2026-12-10T17:00:00Z');
  assert.equal(c.body.mode, 'added');
  // A refused move (conflict, not accepted) leaves the old booking where it was.
  const clash = await call('POST', `tickets/${T}/schedule`, { user: 'dblackholt@acme.example', body: { memberId: id('dblackholt'), entryId: della[0].id, start: '2026-12-07T18:00:00Z', end: '2026-12-07T19:00:00Z' } });
  res = await lib('schedule').loadResources(T);
  if (clash.status === 409) assert.equal(new Date(res.find((r) => r.id === della[0].id).start).toISOString(), '2026-12-09T21:00:00.000Z');
  assert.equal(res.filter((r) => r.start).length, 3);
});

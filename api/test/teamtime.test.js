// Admin reporting (section 23): roster first, Billable % Of Logged Time, team % from summed hours.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

function entry(member, startMs, hours, billable, extra = {}) {
  return { id: Math.random(), member, name: member, start: startMs, end: startMs + hours * 3600000, hours, billable, pto: false, ticketId: 1, summary: 'x', company: extra.company || 'Acme', workType: 'Remote', entered: startMs + hours * 3600000 };
}

test('30 billable of 40 = 75%; adding 5 of 10 gives a team 35 of 50 = 70%; a technician with no entries still appears', () => {
  const { lib } = loadApp();
  const tt = lib('teamtime');
  const wk = tt.weekBounds('2026-11-18');
  const mon = wk.days[1].start + 9 * 3600000;
  const rows = [entry('alice', mon, 30, true), entry('alice', mon + 86400000, 10, false), entry('bob', mon, 5, true), entry('bob', mon + 86400000, 5, false)];
  const r = tt.summarize(rows, wk, { billableGoal: 75, hoursPerDay: 8 }, wk.end, [{ member: 'alice', name: 'Alice' }, { member: 'bob', name: 'Bob' }, { member: 'cara', name: 'Cara' }]);
  const by = Object.fromEntries(r.techs.map((t) => [t.member, t]));
  assert.equal(by.alice.pct, 75);
  assert.equal(by.bob.pct, 50);
  assert.equal(r.totals.logged, 50); assert.equal(r.totals.billable, 35); assert.equal(r.totals.pct, 70);
  assert.ok(by.cara, 'rostered technician with no entries is listed');
  assert.equal(by.cara.noTime, true); assert.equal(by.cara.pct, null);
  assert.equal(r.metric.label, 'Billable % Of Logged Time');
});

test('logged time with none billable is 0%, not "no time"', () => {
  const { lib } = loadApp();
  const tt = lib('teamtime');
  const wk = tt.weekBounds('2026-11-18');
  const r = tt.summarize([entry('dan', wk.days[2].start + 9 * 3600000, 3, false)], wk, { billableGoal: 75, hoursPerDay: 8 }, wk.end, []);
  assert.equal(r.techs[0].pct, 0); assert.equal(r.techs[0].noTime, false);
});

test('daily hours reconcile with the weekly total; the 4-week trend does not depend on this week', () => {
  const { lib } = loadApp();
  const tt = lib('teamtime');
  const wk = tt.weekBounds('2026-11-18');
  const prev = wk.start - 7 * 86400000 + 2 * 86400000 + 9 * 3600000;
  const rows = [entry('alice', prev, 4, true), entry('alice', wk.days[3].start + 9 * 3600000, 2, true), entry('alice', wk.days[4].start + 9 * 3600000, 2, false)];
  const r = tt.summarize(rows, wk, { billableGoal: 75, hoursPerDay: 8 }, wk.end, [{ member: 'alice', name: 'Alice' }]);
  assert.equal(r.totals.daily.reduce((n, d) => n + d.hours, 0), r.totals.logged);
  assert.equal(r.trend[2].pct, 100, 'last week is in the trend');
  // Empty current week: trend still shows earlier weeks.
  const empty = tt.summarize([rows[0]], wk, { billableGoal: 75, hoursPerDay: 8 }, wk.end, [{ member: 'alice', name: 'Alice' }]);
  assert.equal(empty.trend[2].pct, 100);
  assert.equal(empty.techs.length, 1);
});

test('the team time endpoint lists the whole roster in sample mode and filters by company', async () => {
  const { call } = loadApp();
  const r = await call('GET', 'manage/time?week=2026-11-18', { user: 'dblackholt@acme.example' });
  assert.equal(r.status, 200);
  assert.ok(r.body.techs.length >= 5);
  assert.ok(r.body.trend.every((w) => w.pct != null));
  const co = r.body.byCompany[0]?.name;
  const f = await call('GET', `manage/time?week=2026-11-18&company=${encodeURIComponent(co)}`, { user: 'dblackholt@acme.example' });
  assert.equal(f.status, 200);
  assert.ok(f.body.byCompany.every((c) => c.name === co));
});

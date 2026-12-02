// Acme holidays (company holiday policy): weekend rule, Pioneer Day by location, half days.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

test('the holiday list: nine full days and two half days, nothing else', () => {
  const { lib } = loadApp();
  const h = lib('holidays');
  const y = h.forYear(2026);
  assert.deepEqual(y.filter((x) => !x.half).map((x) => x.name), ['New Year\'s Day', 'Memorial Day', 'Juneteenth', 'Independence Day', 'Pioneer Day', 'Labor Day', 'Thanksgiving Day', 'Day After Thanksgiving', 'Christmas Day']);
  assert.equal(y.filter((x) => x.half).length, 2);
  assert.equal(h.isHoliday('2026-01-19'), null, 'no Martin Luther King Jr. Day');
  assert.equal(h.isHoliday('2026-02-16'), null, 'no Presidents\' Day');
});

test('weekend rule: Saturday → Friday, Sunday → Monday, across the year end', () => {
  const { lib } = loadApp();
  const h = lib('holidays');
  assert.equal(h.isHoliday('2026-07-03')?.name, 'Independence Day', 'July 4 2026 is a Saturday');
  assert.equal(h.isHoliday('2027-07-05')?.name, 'Independence Day', 'July 4 2027 is a Sunday');
  assert.equal(h.isHoliday('2027-12-31')?.name, "New Year's Day", 'Jan 1 2028 is a Saturday');
  assert.equal(h.isHoliday('2026-06-19')?.name, 'Juneteenth');
  assert.equal(h.isHoliday('2026-11-27')?.name, 'Day After Thanksgiving');
});

test('Pioneer Day: July 24 in Utah, July 17 outside Utah, with the weekend rule', () => {
  const { lib } = loadApp();
  const h = lib('holidays');
  assert.equal(h.isHoliday('2026-07-24')?.name, 'Pioneer Day');
  assert.equal(h.isHoliday('2026-07-17'), null);
  assert.equal(h.isHoliday('2026-07-17', { region: 'other' })?.name, 'Pioneer Day');
  assert.equal(h.isHoliday('2026-07-24', { region: 'other' }), null);
  assert.equal(h.isHoliday('2027-07-23')?.name, 'Pioneer Day', 'July 24 2027 is a Saturday');
  assert.equal(h.isHoliday('2027-07-16', { region: 'other' })?.name, 'Pioneer Day', 'July 17 2027 is a Saturday');
});

test('half days move to the prior business day on a weekend or an observed holiday', () => {
  const { lib } = loadApp();
  const h = lib('holidays');
  assert.deepEqual([h.isHoliday('2026-12-24')?.half, h.isHoliday('2026-12-31')?.half], [true, true]);
  // 2027: Christmas (Sat) is observed Fri Dec 24, so Christmas Eve's half day is Thu Dec 23;
  // New Year's Day 2028 (Sat) is observed Fri Dec 31, so New Year's Eve's half day is Thu Dec 30.
  assert.equal(h.isHoliday('2027-12-24')?.name, 'Christmas Day');
  assert.equal(h.isHoliday('2027-12-23')?.name, 'Christmas Eve');
  assert.equal(h.isHoliday('2027-12-30')?.name, "New Year's Eve");
  // 2028: Dec 24 is a Sunday → half day Fri Dec 22; Dec 31 is a Sunday → Fri Dec 29.
  assert.equal(h.isHoliday('2028-12-22')?.name, 'Christmas Eve');
  assert.equal(h.isHoliday('2028-12-29')?.name, "New Year's Eve");
});

test('GET /api/holidays lists a range, Utah or outside Utah', async () => {
  const { call } = loadApp();
  const r = await call('GET', 'holidays?from=2026-11-01&to=2027-01-31', { user: 'dblackholt@acme.example' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.holidays.map((x) => x.date), ['2026-11-26', '2026-11-27', '2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01']);
  const o = await call('GET', 'holidays?from=2026-07-01&to=2026-07-31&region=other', { user: 'dblackholt@acme.example' });
  assert.deepEqual(o.body.holidays.map((x) => x.date), ['2026-07-03', '2026-07-17']);
});

// My Scorecard (section 31): the technician's own row, equal to Admin's; never anyone else's.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

test('scorecard equals the technician’s row in Admin › Billable % By Tech', async () => {
  const { call } = loadApp({ ADMIN_EMAILS: 'dblackholt@acme.example,hralcrest@acme.example' });
  const mine = await call('GET', 'mytime/scorecard', { user: 'hralcrest@acme.example' });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const adm = await call('GET', 'manage/time?all=1', { user: 'dblackholt@acme.example' });
  const row = adm.body.techs.find((t) => t.member === 'hralcrest');
  if (row) { assert.equal(mine.body.me.pct, row.pct); assert.equal(mine.body.me.logged, row.logged); }
  else assert.equal(mine.body.me.noTime, true);
  assert.equal(mine.body.metric.label, 'Billable % Of Logged Time');
});

test('a technician asking for another member is refused', async () => {
  const { call } = loadApp({ ADMIN_EMAILS: 'dblackholt@acme.example,hralcrest@acme.example' });
  const r = await call('GET', 'mytime/scorecard?member=dblackholt', { user: 'hralcrest@acme.example' });
  assert.equal(r.status, 403);
});

test('an empty week says No time logged', async () => {
  const { call } = loadApp({ ADMIN_EMAILS: 'dblackholt@acme.example,hralcrest@acme.example' });
  const r = await call('GET', 'mytime/scorecard?week=2027-06-06', { user: 'hralcrest@acme.example' });
  assert.equal(r.status, 200);
  assert.equal(r.body.me.noTime, true);
  assert.equal(r.body.me.pct, null);
});

// Onsite routine visits (sections 9, 10, 28) and company matching (section 33).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers');

const ME = 'dblackholt@acme.example';
const idaho = (body) => body.routes.find((r) => r.id === 'lone-pine');
const names = (day) => day.stops.map((s) => s.name);

test('rotation: Nov 30 is Week 2 (Elkhorn), then alternates every Monday across the new year', async () => {
  const { lib } = loadApp();
  const v = lib('visits');
  const r = v.cfg.routes.find((x) => x.id === 'lone-pine');
  assert.equal(v.rotationWeek(r, '2026-11-30'), '2');
  assert.equal(v.rotationWeek(r, '2026-12-07'), '1');
  assert.equal(v.rotationWeek(r, '2026-12-28'), '2');
  assert.equal(v.rotationWeek(r, '2027-01-04'), '1');
  assert.equal(v.rotationWeek(r, '2026-11-23'), '1', 'the week before the anchor');
});

test('board: Monday Nov 30 in Idaho shows the Elkhorn stops, never the words Week 1 / Week 2', async () => {
  const { call } = loadApp();
  const res = await call('GET', 'visits?state=Idaho&date=2026-11-30', { user: ME });
  assert.equal(res.status, 200);
  const mon = idaho(res.body).days[0];
  assert.equal(mon.date, '2026-11-30');
  assert.equal(mon.area, 'Elkhorn');
  assert.deepEqual(names(mon), ['Ives Stillwater Dental', 'Fenwick Bellwether and Associates Mallory', 'Willowby Consulting Services', 'Jasperton Snacks']);
  assert.ok(!/Week [12]/.test(JSON.stringify(res.body)), 'rotation labels never reach the page');
  // Matched by ConnectWise company (alias for the Elkhorn site), never by guess.
  const sk = mon.stops.find((s) => s.name === 'Fenwick Bellwether and Associates Mallory');
  assert.equal(sk.company.name, 'Fenwick Bellwether and Associates');
  assert.equal(sk.company.site, 'Elkhorn');
  const dec7 = await call('GET', 'visits?state=Idaho&date=2026-12-09', { user: ME });
  assert.equal(dec7.body.weekStart, '2026-12-07');
  assert.deepEqual(names(idaho(dec7.body).days[0]), ['Greystone Nash Smiles', 'Fenwick Bellwether and Associates', 'Keystone Build Solutions Company']);
});

test('weekends open the board on the upcoming Monday', async () => {
  const { lib } = loadApp();
  const v = lib('visits');
  assert.equal(v.defaultDay('America/Boise', Date.parse('2026-12-05T12:00:00-07:00')), '2026-12-07');
  assert.equal(v.defaultDay('America/Boise', Date.parse('2026-12-06T12:00:00-07:00')), '2026-12-07');
  assert.equal(v.defaultDay('America/Boise', Date.parse('2026-12-02T12:00:00-07:00')), '2026-12-02');
});

test('Find Company: Jasperton from Dec 1 is next on Monday Dec 14', async () => {
  const { call } = loadApp();
  const res = await call('GET', 'visits/search?q=jasp&from=2026-12-01', { user: ME });
  assert.equal(res.status, 200);
  const g = res.body.results.find((x) => x.name === 'Jasperton Snacks');
  assert.equal(g.date, '2026-12-14');
  assert.equal(g.label, 'Time flexible');
});

test('monthly floaters: rule days land on their date; open floaters say Date Not Set', async () => {
  const { call } = loadApp();
  const ut = await call('GET', 'visits?state=Utah&date=2026-12-01', { user: ME });
  const tue = ut.body.routes[0].days.find((d) => d.date === '2026-12-01');
  assert.ok(names(tue).includes('Lennox Dental'), '1st Tuesday');
  assert.ok(names(tue).includes('Joslin CPAs'));
  const s = await call('GET', 'visits/search?q=wynford&from=2026-12-01', { user: ME });
  assert.equal(s.body.results[0].label, 'Monthly Floater · Date Not Set');
  const w = await call('GET', 'visits/search?q=wexford&from=2026-12-01', { user: ME });
  assert.equal(w.body.results[0].label, 'Coordinated With Client · Date Not Set');
});

test('monthly window: Alcott Electric shows until visited that month, then hides for the month', async () => {
  const { call, lib } = loadApp();
  const before = await call('GET', 'visits?state=Idaho&date=2026-12-02', { user: ME });
  assert.ok(names(idaho(before.body).days[2]).includes('Alcott Electric'));
  await lib('visits').markVisited('Alcott Electric', Date.parse('2026-12-01T18:00:00Z'));
  const after = await call('GET', 'visits?state=Idaho&date=2026-12-02', { user: ME });
  assert.ok(!names(idaho(after.body).days[2]).includes('Alcott Electric'));
  const jan = await call('GET', 'visits?state=Idaho&date=2027-01-06', { user: ME });
  assert.ok(names(idaho(jan.body).days[2]).includes('Alcott Electric'), 'back next month');
});

test('booking a floater shows it once, on the booked day; moving a visit moves its tickets too', async () => {
  const { call } = loadApp();
  let r = await call('POST', 'visits/book', { user: ME, body: { routeId: 'lone-pine', name: 'International Wynford Inc', to: '2026-12-17', floater: true } });
  assert.equal(r.status, 200);
  r = await call('GET', 'visits?state=Idaho&date=2026-12-17', { user: ME });
  const all = idaho(r.body).days.flatMap((d) => d.stops.map((s) => `${d.date} ${s.name}`)).filter((x) => x.includes('Wynford'));
  assert.deepEqual(all, ['2026-12-17 International Wynford Inc']);
  // Add a ticket to Jasperton on Dec 14, then move that visit to Dec 15.
  const add = await call('POST', 'tickets/5001/visit', { user: ME, body: { routeId: 'lone-pine', name: 'Jasperton Snacks', date: '2026-12-14' } });
  assert.equal(add.status, 200);
  await call('POST', 'visits/book', { user: ME, body: { routeId: 'lone-pine', name: 'Jasperton Snacks', from: '2026-12-14', to: '2026-12-15' } });
  r = await call('GET', 'visits?state=Idaho&date=2026-12-14', { user: ME });
  const days = idaho(r.body).days;
  assert.ok(!names(days[0]).includes('Jasperton Snacks'), 'not on Monday any more');
  const moved = days[1].stops.find((s) => s.name === 'Jasperton Snacks');
  assert.equal(moved.label, 'Moved');
  assert.deepEqual(moved.tickets, [5001]);
  const link = await call('GET', 'tickets/5001/visit', { user: ME });
  assert.equal(link.body.linked.date, '2026-12-15');
  const off = await call('DELETE', 'tickets/5001/visit', { user: ME });
  assert.equal(off.body.linked, null);
});

test('company matching: admins see unmatched names and can save a match; techs cannot', async () => {
  const { call } = loadApp({ ADMIN_EMAILS: ME });
  const tech = await call('GET', 'manage/companies', { user: 'hralcrest@acme.example' });
  assert.equal(tech.status, 403);
  const r = await call('GET', 'manage/companies', { user: ME });
  assert.equal(r.status, 200);
  assert.ok(r.body.sample);
  const sk = r.body.rows.find((x) => x.name === 'Fenwick Bellwether and Associates Mallory');
  assert.equal(sk.status, 'matched'); assert.equal(sk.by, 'alias');
  assert.ok(!r.body.rows.some((x) => x.name === 'Ashby / Owl Creek'), 'areas are not companies');
  const syn = r.body.rows.find((x) => x.name === 'Fernhill/Merrick Aspenridge');
  assert.equal(syn.status, 'matched', 'punctuation differences match after normalising');
  const target = r.body.directory.find((c) => c.name === 'Abernathy FMH');
  const save = await call('PUT', 'manage/companies', { user: ME, body: { name: 'Abernathy', companyId: target.id } });
  assert.equal(save.status, 200);
});

test('the company matcher never guesses: a near name is left for review with suggestions', async () => {
  const { lib } = loadApp();
  const c = lib('companies');
  const m = await c.match('Jasperton Snack Company Elkhorn');
  assert.notEqual(m.status, 'matched');
  assert.ok(m.candidates.some((x) => x.name === 'Jasperton Snacks'));
  const exact = await c.match('jasperton snacks, inc.');
  assert.equal(exact.status, 'matched'); assert.equal(exact.by, 'normalized');
});

test('Company Services: grouped, labelled sample; not linked and none are different states', async () => {
  const { call, lib } = loadApp();
  const svc = lib('services');
  assert.equal(svc.groupOf('Blackpoint MDR'), 'Security Services');
  assert.equal(svc.groupOf('Datto BCDR Siris'), 'Backup & Recovery');
  assert.equal(svc.groupOf('Microsoft 365 Business Premium'), 'Microsoft Services');
  assert.equal(svc.groupOf('Managed Workstation'), 'Other Services');
  const r = await call('GET', 'companies/0/services?name=Jasperton%20Snacks', { user: ME });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'sample');
  assert.ok(['ok', 'none'].includes(r.body.status));
  const nl = await call('GET', 'companies/0/services?name=Nobody%20At%20All%20LLC', { user: ME });
  assert.equal(nl.body.status, 'not-linked');
  const none = await svc.forCompany(3); // sample: id % 4 === 3 has nothing
  assert.equal(none.status, 'none');
  const bad = await svc.forCompany(5, { provider: 'live' }); // ConnectWise not configured: a failure, not "none"
  assert.equal(bad.status, 'failed');
});

test('Carried Over: a ticket on a visit that passed rides to the company’s next visit', async () => {
  const { call } = loadApp();
  const today = require('../src/lib/visits').todayIn('America/Boise');
  // Jasperton is a Week 2 Monday stop; the Monday two weeks before the next one has passed.
  const nx = (await call('GET', `visits/search?q=jasperton&from=${today}`, { user: ME })).body.results[0];
  const d = new Date(`${nx.date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 14);
  const past = d.toISOString().slice(0, 10);
  await call('POST', 'tickets/5002/visit', { user: ME, body: { routeId: 'lone-pine', name: 'Jasperton Snacks', date: past } });
  const wk = await call('GET', `visits?state=Idaho&date=${nx.date}`, { user: ME });
  const stop = idaho(wk.body).days.find((x) => x.date === nx.date).stops.find((s) => s.name === 'Jasperton Snacks');
  assert.deepEqual(stop.carried, [5002]);
  assert.ok(stop.tickets.includes(5002));
  const tv = await call('GET', 'tickets/5002/visit', { user: ME });
  assert.equal(tv.body.linked.carried, true);
  assert.equal(tv.body.linked.date, nx.date);
  assert.equal(tv.body.linked.from, past);
});

test('Agreements: labelled sample by company name, ticket agreement first, not linked and failures are their own states', async () => {
  const { call, lib } = loadApp();
  const ag = lib('agreements');
  const r = await call('GET', 'companies/0/agreements?name=Calder%20%26%20Orwell%20Bayside', { user: ME });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'sample');
  assert.ok(['ok', 'none'].includes(r.body.status));
  if (r.body.status === 'ok') assert.ok(r.body.agreements.every((a) => /\(sample\)/.test(a.name)), 'sample agreements are labelled');
  const marked = await ag.forCompany({ name: 'Jasperton Snacks', ticketAgreementId: 9102 });
  if (marked.agreements.some((a) => a.id === 9102)) assert.equal(marked.agreements[0].id, 9102);
  const nl = await ag.forCompany({}, { provider: 'sample' });
  assert.equal(nl.status, 'not-linked');
  const bad = await ag.forCompany({ companyId: 5 }, { provider: 'live' });
  assert.equal(bad.status, 'failed');
  const s = ag.shape({ id: 1, name: 'Block', agreementStatus: 'Expired', applicationLimit: 10, applicationUnits: 'Hours', applicationCycle: 'CalendarMonth', coverAgreementTime: true }, []);
  assert.equal(s.allowance, '10 hours a month');
  assert.deepEqual(s.coverage, ['Labor']);
  assert.equal(s.active, false);
  const none = await call('GET', 'companies/abc/agreements', { user: ME });
  assert.equal(none.status, 400);
});

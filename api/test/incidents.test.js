// Incident Response: company isolation and one ticket per incident.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, cwMock, LIVE } = require('./helpers');

const ON = { ...LIVE, ALLOW_TICKET_UPDATES: 'true', WRITE_FEATURES: 'incidents' };
const incident = (over = {}) => ({ source: 'Blackpoint', id: 'bp-42', tenantId: 't-acme', client: 'Acme Dental', title: 'Impossible travel', detail: '', status: 'Open', created: new Date(Date.now() - 3600000).toISOString(), ...over });

test('a ticket for another company never matches, even with the same IR reference', async (t) => {
  const mock = cwMock([
    { method: 'GET', path: /^\/company\/companies$/, reply: { json: [{ id: 11, name: 'Acme Dental' }] } },
    { method: 'GET', path: /^\/service\/tickets$/, reply: { json: [
      { id: 500, summary: 'Blackpoint: Impossible travel (IR bp-42)', company: { id: 99, name: 'Other Client' }, dateEntered: new Date().toISOString() },
    ] } },
  ]);
  t.after(mock.restore);
  const ir = loadApp(ON).lib('irtickets');
  const list = await ir.attachTickets([incident()]);
  assert.equal(list[0].companyId, 11);
  assert.equal(list[0].ticket, null, 'Other Client’s ticket is not linked to Acme’s incident');
  assert.equal(ir.matches(incident(), 11, { summary: 'x (IR bp-42)', company: { id: 11 } }), true);
  assert.equal(ir.matches(incident(), 11, { summary: 'x (IR bp-42)', company: { id: 12 } }), false);
  assert.equal(ir.matches(incident(), null, { summary: 'x (IR bp-42)', company: { id: 11 } }), false);
});

test('no canonical company (none, or two with the same name) → no link and no ticket', async (t) => {
  const mock = cwMock([{ method: 'GET', path: /^\/company\/companies$/, reply: { json: [{ id: 11, name: 'Acme Dental' }, { id: 12, name: 'Acme Dental' }] } }]);
  t.after(mock.restore);
  const ir = loadApp(ON).lib('irtickets');
  assert.equal(await ir.resolveCompany(incident()), null);
  await assert.rejects(ir.createTicket(incident(), 'dblackholt@acme.example'), (e) => e.status === 400 && e.code === 'company-unresolved');
  assert.equal(mock.count('POST', /tickets/), 0);
});

test('concurrent creates for one incident → exactly one ConnectWise ticket', async (t) => {
  let posts = 0;
  const mock = cwMock([
    { method: 'GET', path: /^\/company\/companies$/, reply: { json: [{ id: 11, name: 'Acme Dental' }] } },
    { method: 'GET', path: /^\/service\/tickets$/, reply: { json: [] } },
    { method: 'POST', path: /^\/service\/tickets$/, reply: ({ body }) => { posts++; return { delay: 25, json: { id: 600 + posts, summary: body.summary, company: { id: body.company.id } } }; } },
  ]);
  t.after(mock.restore);
  const ir = loadApp(ON).lib('irtickets');
  const res = await Promise.allSettled(Array.from({ length: 6 }, () => ir.createTicket(incident(), 'dblackholt@acme.example')));
  assert.equal(posts, 1);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(res.filter((r) => r.status === 'rejected').every((r) => r.reason.status === 409));
  const created = res.find((r) => r.status === 'fulfilled').value;
  assert.equal(created.companyId, 11);
  assert.match(mock.calls.find((c) => c.method === 'POST').body.summary, /\(IR bp-42\)$/);
});

test('after a restart, a ticket already in ConnectWise is found instead of creating a second one', async (t) => {
  const mock = cwMock([
    { method: 'GET', path: /^\/company\/companies$/, reply: { json: [{ id: 11, name: 'Acme Dental' }] } },
    { method: 'GET', path: /^\/service\/tickets$/, reply: ({ url }) => ({ json: /summary like/.test(url.searchParams.get('conditions') || '') ? [{ id: 650, summary: 'Blackpoint: Impossible travel (IR bp-42)', company: { id: 11 } }] : [] }) },
    { method: 'POST', path: /^\/service\/tickets$/, reply: { json: { id: 651 } } },
  ]);
  t.after(mock.restore);
  const ir = loadApp(ON).lib('irtickets'); // fresh process state = "restart"
  await assert.rejects(ir.createTicket(incident(), 'dblackholt@acme.example'), (e) => e.status === 409 && e.ticket?.id === 650);
  assert.equal(mock.count('POST', /tickets/), 0);
});

test('the same incident id from two tenants is two different incidents', async (t) => {
  let posts = 0;
  const mock = cwMock([
    { method: 'GET', path: /^\/company\/companies$/, reply: ({ url }) => ({ json: /Acme/.test(url.searchParams.get('conditions')) ? [{ id: 11, name: 'Acme Dental' }] : [{ id: 22, name: 'Birch Law' }] }) },
    { method: 'GET', path: /^\/service\/tickets$/, reply: { json: [] } },
    { method: 'POST', path: /^\/service\/tickets$/, reply: ({ body }) => { posts++; return { json: { id: 700 + posts, company: { id: body.company.id } } }; } },
  ]);
  t.after(mock.restore);
  const ir = loadApp(ON).lib('irtickets');
  const a = await ir.createTicket(incident(), 'x@acme.example');
  const b = await ir.createTicket(incident({ tenantId: 't-birch', client: 'Birch Law' }), 'x@acme.example');
  assert.equal(posts, 2);
  assert.deepEqual([a.companyId, b.companyId], [11, 22]);
});

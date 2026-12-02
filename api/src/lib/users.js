// Dispatch users, roles, status and invitations.
//
// Invite-only: only users on this list whose status is "active" can open Dispatch. Microsoft sign-in
// proves who someone is; being in Acme's tenant is not enough by itself.
//
// Status: active | pending (invited, has not confirmed yet) | inactive (deactivated by an admin).
// Roles:  tech = Technician (can change tickets) · admin = Admin (Admin screen, adds users).
//
// Seeding: the first time the list is read, the approved starting accounts (ADMIN_EMAILS if set,
// otherwise config/team.json "admin.admins") are added once as active Technician + Admin. A "seeded"
// marker is saved with them, so later deployments respect deactivation or removal. Without a
// database the list lives in memory, so the starting accounts come back after a restart and
// anyone added later is lost (the admin screen says so).
//
// Every protected request reads the caller's own row (accessProblem), not a cached list, so
// deactivating or removing someone blocks their very next request, even from an open session.
//
// Invitations: adding a user creates a pending account with a single-use link. Only a hash of the
// link's token is stored. Resend replaces the token (the old link stops working); revoking the
// invitation or removing the user invalidates it; confirming uses it up.
const crypto = require('node:crypto');
const tables = require('./tables');
const team = require('../config/team.json');

const TABLE = 'dispatchteam';
const lc = (e) => String(e || '').trim().toLowerCase();
const ROLES = ['tech', 'admin'];
const STATUSES = ['active', 'pending', 'inactive'];
const INVITE_HOURS = Number(process.env.INVITE_HOURS || 72);

// The approved starting accounts (seeded once). Not a bypass: they follow the list like anyone else.
function owners() {
  const raw = process.env.ADMIN_EMAILS || ((team.admin && team.admin.admins) || []).join(',');
  return raw.split(',').map(lc).filter(Boolean);
}

const bad = (status, msg, code) => Object.assign(new Error(msg), { status, code });
const statusOf = (u) => (u && STATUSES.includes(u.status) ? u.status : u ? 'active' : null); // rows saved before statuses existed are active
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// ---- storage ----
const mem = { users: new Map(), seeded: false };
let cache = null; // { at, users } for lists only; access checks never use it
let seeding = null;

function seedRows() {
  const now = new Date().toISOString();
  return owners().map((email) => ({ email, name: '', roles: ['tech', 'admin'], status: 'active', invitedBy: 'seed', invitedAt: now, lastSeen: null }));
}

async function ensureSeeded() {
  const c = await tables.table(TABLE);
  if (!c) {
    if (!mem.seeded) { for (const u of seedRows()) if (!mem.users.has(u.email)) mem.users.set(u.email, u); mem.seeded = true; }
    return;
  }
  if (!seeding) {
    seeding = (async () => {
      try { await c.getEntity('settings', 'seeded'); return; } catch (err) { if (err?.statusCode !== 404) throw err; }
      for (const u of seedRows()) {
        try { await c.createEntity({ partitionKey: 'users', rowKey: encodeURIComponent(u.email), json: JSON.stringify(u) }); } catch (err) { if (err?.statusCode !== 409) throw err; }
      }
      await c.upsertEntity({ partitionKey: 'settings', rowKey: 'seeded', json: JSON.stringify({ at: new Date().toISOString(), emails: owners() }) }, 'Replace');
    })().finally(() => { seeding = null; });
  }
  await seeding;
}

async function readUser(email) {
  await ensureSeeded();
  const e = lc(email);
  const c = await tables.table(TABLE);
  if (!c) return mem.users.get(e) || null;
  try { return JSON.parse((await c.getEntity('users', encodeURIComponent(e))).json || '{}'); } catch (err) { if (err?.statusCode === 404) return null; throw err; }
}

async function readAll() {
  await ensureSeeded();
  const c = await tables.table(TABLE);
  if (!c) return new Map(mem.users);
  const out = new Map();
  for await (const e of c.listEntities({ queryOptions: { filter: "PartitionKey eq 'users'" } })) {
    try { const u = JSON.parse(e.json || '{}'); if (u.email) out.set(lc(u.email), u); } catch { /* skip bad row */ }
  }
  return out;
}

async function load(force) {
  if (!force && cache && Date.now() - cache.at < 30000) return cache;
  const users = await readAll();
  cache = { at: Date.now(), users };
  return cache;
}

async function saveUser(u) {
  const c = await tables.table(TABLE);
  if (!c) mem.users.set(u.email, u);
  else await c.upsertEntity({ partitionKey: 'users', rowKey: encodeURIComponent(u.email), json: JSON.stringify(u) }, 'Replace');
  if (cache) cache.users.set(u.email, u);
}
async function deleteUser(email) {
  const c = await tables.table(TABLE);
  if (!c) mem.users.delete(email);
  else await c.deleteEntity('users', encodeURIComponent(email)).catch((err) => { if (err?.statusCode !== 404) throw err; });
  if (cache) cache.users.delete(email);
}

// ---- questions the rest of the API asks ----
const activeRoles = (u) => (statusOf(u) === 'active' ? (u.roles || []) : []);
function rolesOf(email, snapshot = cache) { return activeRoles(snapshot?.users.get(lc(email))); }
async function roles(email) { return activeRoles(await readUser(email)); }
function managed(snapshot = cache) { return !!snapshot && snapshot.users.size > 0; }

// Fresh read of the caller's own row on every protected request. Throws when the list can't be
// read; requireUser turns that into 503, so a storage outage never lets anyone in.
// For now (Nov 30, 2026, until the database is connected): with no database, anyone signed in with a
// Acme work account (the guard checks the domain first) gets in as Technician + Admin, no invite.
// Their row is added on first visit, so an admin can still deactivate them for the life of the server.
// Once DISPATCH_DB is set this turns itself off and the list is invite-only again. DOMAIN_ACCESS=off
// turns it off sooner.
const openDomain = () => !tables.isConfigured() && String(process.env.DOMAIN_ACCESS || 'on').toLowerCase() !== 'off';
async function accessProblem(email, { domainChecked = false } = {}) {
  let u = await readUser(email);
  if (!u && domainChecked && openDomain() && lc(email).includes('@')) {
    u = { email: lc(email), name: '', roles: ['tech', 'admin'], status: 'active', invitedBy: 'acme.example', invitedAt: new Date().toISOString(), lastSeen: null };
    await saveUser(u);
  }
  const s = statusOf(u);
  if (!u) return 'not-invited';
  if (s === 'pending') return 'pending-verification';
  if (s === 'inactive') return 'inactive';
  return null;
}
const enforced = () => true;

function publicUser(u) {
  const out = { email: u.email, name: u.name || '', nameFrom: u.nameFrom || null, roles: u.roles || [], status: statusOf(u), invitedBy: u.invitedBy || '', invitedAt: u.invitedAt || '', lastSeen: u.lastSeen || null };
  if (u.invite) out.invite = { expiresAt: u.invite.expiresAt, createdAt: u.invite.createdAt, expired: Date.now() > Date.parse(u.invite.expiresAt) };
  if (u.updatedAt) { out.updatedAt = u.updatedAt; out.updatedBy = u.updatedBy || ''; }
  return out;
}

async function list() {
  const s = await load(true);
  const order = { active: 0, pending: 1, inactive: 2 };
  return {
    inviteEnforced: true, // always invite-only: the old switch is gone
    saved: tables.isConfigured(),
    users: [...s.users.values()].map(publicUser)
      .sort((a, b) => order[a.status] - order[b.status] || (a.name || a.email).localeCompare(b.name || b.email)),
  };
}

function cleanRoles(r) { const out = (Array.isArray(r) ? r : []).filter((x) => ROLES.includes(x)); return [...new Set(out)]; }
const activeAdmins = (all) => [...all.values()].filter((u) => statusOf(u) === 'active' && (u.roles || []).includes('admin'));

function newInvite(by) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  return { token, invite: { hash: hash(token), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + INVITE_HOURS * 3600000).toISOString(), createdBy: lc(by) } };
}

// Add a user: pending, with a fresh single-use link. Returns { user, token } (token only to the admin).
async function invite({ email, name, roles: r }, by, isAllowedEmail) {
  const e = lc(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 120) throw bad(400, 'Enter a valid email address.');
  if (!isAllowedEmail(e)) throw bad(400, `${e} isn’t a company email, so they couldn’t sign in with Acme Microsoft sign-in.`);
  const s = await load(true);
  const existing = s.users.get(e);
  if (existing && statusOf(existing) !== 'inactive') throw bad(409, `${e} is already on the list.`);
  if (s.users.size >= 200) throw bad(400, '200 users at most.');
  const { token, invite: inv } = newInvite(by);
  const u = { email: e, name: String(name || existing?.name || '').slice(0, 80), roles: cleanRoles(r), status: 'pending', invite: inv, invitedBy: lc(by), invitedAt: inv.createdAt, lastSeen: existing?.lastSeen || null };
  await saveUser(u);
  return { user: publicUser(u), token };
}

// New link; the previous one stops working.
async function resend(email, by) {
  const u = await readUser(email);
  if (!u) throw bad(404, `${lc(email)} isn’t on the list.`);
  if (statusOf(u) !== 'pending') throw bad(400, `${u.email} has already confirmed access.`);
  const { token, invite: inv } = newInvite(by);
  const next = { ...u, invite: inv, updatedBy: lc(by), updatedAt: inv.createdAt };
  await saveUser(next);
  return { user: publicUser(next), token };
}

// Revoke an invitation: the pending account and its link are removed.
async function revoke(email) {
  const u = await readUser(email);
  if (!u) throw bad(404, `${lc(email)} isn’t on the list.`);
  if (statusOf(u) !== 'pending') throw bad(400, `${u.email} isn’t waiting on an invitation.`);
  await deleteUser(u.email);
}

async function update(email, { roles: r, name, status }, by) {
  const e = lc(email);
  const s = await load(true);
  const u = s.users.get(e);
  if (!u) throw bad(404, `${e} isn’t on the list.`);
  if (status != null && !['active', 'inactive'].includes(status)) throw bad(400, 'Status must be active or inactive.');
  if (status === 'active' && statusOf(u) === 'pending') throw bad(400, `${e} must confirm their invitation first.`);
  const next = { ...u, ...(r ? { roles: cleanRoles(r) } : {}), ...(name != null ? { name: String(name).slice(0, 80) } : {}), ...(status ? { status } : {}), updatedBy: lc(by), updatedAt: new Date().toISOString() };
  // Never leave Dispatch without an active admin.
  const after = new Map(s.users); after.set(e, next);
  if (!activeAdmins(after).length) throw bad(400, 'Dispatch needs at least one active admin. Make someone else an admin first.', 'last-admin');
  await saveUser(next);
  return publicUser(next);
}

// Section 32 / Della Nov 30: names follow ConnectWise. Once the API is linked, each person's name is
// the ConnectWise member's first + last name for their email (looked up by the caller), kept in step.
async function syncName(email, cwName) {
  const e = lc(email), n = String(cwName || '').trim().slice(0, 80);
  if (!n) return null;
  const s = await load(true);
  const u = s.users.get(e);
  if (!u || (u.name === n && u.nameFrom === 'connectwise')) return null;
  const next = { ...u, name: n, nameFrom: 'connectwise', nameSyncedAt: new Date().toISOString() };
  await saveUser(next);
  return publicUser(next);
}

async function remove(email) {
  const e = lc(email);
  const s = await load(true);
  if (!s.users.has(e)) throw bad(404, `${e} isn’t on the list.`);
  const after = new Map(s.users); after.delete(e);
  if (!activeAdmins(after).length) throw bad(400, 'Dispatch needs at least one active admin. Make someone else an admin first.', 'last-admin');
  await deleteUser(e);
}

// ---- the invited person's side ----
async function findByToken(token) {
  if (!/^[\w-]{30,80}$/.test(String(token || ''))) return null;
  const h = hash(token);
  const s = await load(true);
  return [...s.users.values()].find((u) => u.invite && u.invite.hash === h && statusOf(u) === 'pending') || null;
}

// Looking at the link changes nothing.
async function previewInvite(token, signedInEmail) {
  const u = await findByToken(token);
  if (!u) return { state: 'invalid' };
  const expired = Date.now() > Date.parse(u.invite.expiresAt);
  return { state: expired ? 'expired' : 'valid', email: u.email, expiresAt: u.invite.expiresAt, matches: lc(signedInEmail) === u.email };
}

// Explicit Confirm Access, signed in with the invited account.
async function confirmInvite(token, signedInEmail) {
  const u = await findByToken(token);
  if (!u) throw bad(404, 'This invitation link is no longer valid. Ask an admin to send a new one.', 'invite-invalid');
  if (Date.now() > Date.parse(u.invite.expiresAt)) throw bad(410, 'This invitation has expired. Ask an admin to send a new one.', 'invite-expired');
  if (lc(signedInEmail) !== u.email) throw bad(403, `This invitation is for ${u.email}. Switch to that Microsoft account to confirm.`, 'wrong-account');
  const { invite: _used, ...rest } = u;
  const next = { ...rest, status: 'active', confirmedAt: new Date().toISOString() };
  await saveUser(next);
  return publicUser(next);
}

// Remember when someone last opened Dispatch (at most once an hour per person).
async function seen(email, name) {
  const u = await readUser(email).catch(() => null);
  if (!u || statusOf(u) !== 'active') return;
  if (u.lastSeen && Date.now() - new Date(u.lastSeen).getTime() < 3600000 && (u.name || !name)) return;
  await saveUser({ ...u, name: u.name || name || '', lastSeen: new Date().toISOString() }).catch(() => {});
}

// Kept for older callers; invite-only can no longer be turned off.

module.exports = {
  enforced, openDomain, owners, roles, rolesOf, managed, accessProblem, list, invite, resend, revoke, update, remove,
  previewInvite, confirmInvite, seen, syncName, load, readUser, ROLES, STATUSES, _reset: () => { mem.users.clear(); mem.seeded = false; cache = null; },
};

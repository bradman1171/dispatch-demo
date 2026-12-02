// Admin API. Only admins (lib/admin.js) get past requireAdmin.
//   GET  /api/me                              who am I: roles (tech / admin)
//   GET  /api/manage/time?week=YYYY-MM-DD      team time for that Sunday–Saturday week (&member=x, &all=1)
//   GET/PUT /api/manage/settings               billable goal %, hours per work day, Senior Help Desk people
//   GET  /api/manage/members                   active ConnectWise members with emails (to pick people)
//   GET/POST /api/manage/users                 users, roles, status · PATCH/DELETE /api/manage/users/{email}
//   POST /api/manage/users/{email}/resend|revoke   new invitation link · revoke a pending invitation
//   GET  /api/manage/status                    which connections are set up
//   GET/PUT /api/manage/boards                 edit, remove, restore and add boards
const quality = require('../lib/quality');
const { app } = require('@azure/functions');
const admin = require('../lib/admin');
const teamtime = require('../lib/teamtime');
const { requireUser } = require('../lib/guard');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const users = require('../lib/users');
const tables = require('../lib/tables');
const claude = require('../lib/claude');
const writes = require('../lib/writes');
const { isAllowed } = require('../lib/auth');
const { memberFor } = require('../lib/guard');

app.http('me', {
  methods: ['GET'], authLevel: 'anonymous', route: 'me',
  handler: async (request) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const roles = await users.roles(user.userDetails);
    const me = await memberFor(user.userDetails).catch(() => null);
    users.seen(user.userDetails, me?.name).catch(() => {});
    return { jsonBody: { demo: require('../lib/demo').on(), email: user.userDetails, name: me?.name || '', identifier: me?.identifier || '', roles, isAdmin: roles.includes('admin'), isTech: roles.includes('tech'), rolesInUse: true, writeFeatures: require('../lib/writes').enabledFeatures() } };
  },
});

app.http('adminTime', {
  methods: ['GET'], authLevel: 'anonymous', route: 'manage/time',
  handler: async (request, context) => {
    const { error } = await admin.requireAdmin(request);
    if (error) return error;
    const week = request.query.get('week') || '';
    const member = request.query.get('member') || '';
    const company = String(request.query.get('company') || '').slice(0, 120);
    if (week && !/^\d{4}-\d{2}-\d{2}$/.test(week)) return { status: 400, jsonBody: { error: 'Bad week' } };
    if (member && !/^[\w.@-]{1,60}$/.test(member)) return { status: 400, jsonBody: { error: 'Bad member' } };
    try {
      const settings = await admin.getSettings();
      const showEveryone = request.query.get('all') === '1';
      return { jsonBody: await teamtime.load(week, { ...settings, showEveryone }, { member, company, fresh: request.query.get('fresh') === '1' }) };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

app.http('adminSettings', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'manage/settings',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    try {
      if (request.method === 'GET') return { jsonBody: { ...(await admin.getSettings()), saved: tables.isConfigured() } };
      const body = await request.json().catch(() => ({}));
      const s = await admin.saveSettings(body, user.userDetails);
      context.log(`Admin settings changed by ${user.userDetails}: ${JSON.stringify(s)}`);
      return { jsonBody: s };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

// Active ConnectWise members with an email, for the "Add admin" picker.
let membersCache = null;
app.http('adminMembers', {
  methods: ['GET'], authLevel: 'anonymous', route: 'manage/members',
  handler: async (request, context) => {
    const { error } = await admin.requireAdmin(request);
    if (error) return error;
    try {
      if (!membersCache || Date.now() - membersCache.at > 30 * 60000) {
        let list;
        if (!cw.isConfigured()) list = [...sample.MEMBERS, ['dwexwick', 'R Langson']].map(([id, name]) => ({ identifier: id, name, email: `${id}@acme.example` }));
        else {
          const rows = await cw.getAll('/system/members', { conditions: 'inactiveFlag=false', fields: 'identifier,firstName,lastName,primaryEmail', orderBy: 'firstName' }, 3);
          list = rows.filter((m) => m.primaryEmail).map((m) => ({ identifier: m.identifier, name: `${m.firstName || ''} ${m.lastName || ''}`.trim() || m.identifier, email: String(m.primaryEmail).toLowerCase() }));
        }
        membersCache = { at: Date.now(), list: list.sort((a, b) => a.name.localeCompare(b.name)) };
      }
      return { jsonBody: membersCache.list };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

const lc = (e) => String(e || '').trim().toLowerCase();
const allowedEmail = (e) => isAllowed({ userDetails: e, identityProvider: 'aad' });
const errOut = (context, err) => { if (!err.status) context.error(err); return { status: err.status || 502, jsonBody: { error: err.message, code: err.code || null } }; };

// Users: list, add (pending + single-use link), change roles or status, remove.
app.http('adminUsers', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'manage/users',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    try {
      let added = null;
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        added = await users.invite(body, user.userDetails, allowedEmail);
        context.log(`User invited: ${added.user.email} (${added.user.roles.join('+') || 'no roles'}) by ${user.userDetails}`);
      }
      await syncNames(context);
      return { jsonBody: { ...(await users.list()), nameSync: require('../lib/connectwise').isConfigured(), openDomain: users.openDomain(), ...(added ? { invited: added.user, token: added.token } : {}) } };
    } catch (err) { return errOut(context, err); }
  },
});

// Names follow ConnectWise once the API is linked: each person's ConnectWise member name (by email)
// replaces what was typed when they were added. A lookup that fails leaves the name as it is.
async function syncNames(context) {
  if (!require('../lib/connectwise').isConfigured()) return;
  const { memberFor } = require('../lib/guard');
  const { users: list } = await users.list();
  await Promise.all(list.map(async (u) => {
    try { const m = await memberFor(u.email); if (m?.name) await users.syncName(u.email, m.name); }
    catch (err) { context.log(`Name sync skipped for ${u.email}: ${err.message}`); }
  }));
}

app.http('adminUser', {
  methods: ['PATCH', 'DELETE'], authLevel: 'anonymous', route: 'manage/users/{email}',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    const email = lc(decodeURIComponent(request.params.email || ''));
    try {
      if (request.method === 'PATCH') {
        const body = await request.json().catch(() => ({}));
        // Don't let an admin lock themselves out by accident.
        if (email === lc(user.userDetails) && Array.isArray(body.roles) && !body.roles.includes('admin')) return { status: 400, jsonBody: { error: 'You can’t remove your own Admin role. Ask another admin.' } };
        if (email === lc(user.userDetails) && body.status === 'inactive') return { status: 400, jsonBody: { error: 'You can’t deactivate yourself. Ask another admin.' } };
        const u = await users.update(email, body, user.userDetails);
        context.log(`User changed: ${email} roles=${u.roles.join('+')} status=${u.status} by ${user.userDetails}`);
      } else {
        if (email === lc(user.userDetails)) return { status: 400, jsonBody: { error: 'You can’t remove yourself. Ask another admin.' } };
        await users.remove(email);
        context.log(`User removed: ${email} by ${user.userDetails}`);
      }
      return { jsonBody: await users.list() };
    } catch (err) { return errOut(context, err); }
  },
});

// Resend Verification (new link; the old one stops working) and Revoke Invitation.
app.http('adminUserInvite', {
  methods: ['POST'], authLevel: 'anonymous', route: 'manage/users/{email}/{action}',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    const email = lc(decodeURIComponent(request.params.email || ''));
    const action = request.params.action;
    try {
      if (action === 'resend') {
        const r = await users.resend(email, user.userDetails);
        context.log(`Invitation resent: ${email} by ${user.userDetails}`);
        return { jsonBody: { ...(await users.list()), invited: r.user, token: r.token } };
      }
      if (action === 'revoke') {
        await users.revoke(email);
        context.log(`Invitation revoked: ${email} by ${user.userDetails}`);
        return { jsonBody: await users.list() };
      }
      return { status: 404, jsonBody: { error: 'Unknown action' } };
    } catch (err) { return errOut(context, err); }
  },
});

// Which connections are set up (names of settings only, never their values).
app.http('adminStatus', {
  methods: ['GET'], authLevel: 'anonymous', route: 'manage/status',
  handler: async (request) => {
    const { error } = await admin.requireAdmin(request);
    if (error) return error;
    const has = (...k) => k.every((x) => !!process.env[x]);
    return {
      jsonBody: {
        connections: [
          { name: 'ConnectWise PSA', ok: cw.isConfigured(), need: 'CW_SITE, CW_COMPANY_ID, CW_PUBLIC_KEY, CW_PRIVATE_KEY, CW_CLIENT_ID', what: 'Tickets, time, schedules' },
          { name: `Database${tables.isConfigured() ? ` (${tables.kind()})` : ' (Azure Cosmos DB for Table)'}`, ok: tables.isConfigured(), need: 'DISPATCH_DB (Cosmos DB for Table connection string)', what: 'Users, roles, preferences, templates, team settings, check-ins' },
          // Optional: not planned, so only listed once someone sets them up.
          ...(claude.isConfigured() ? [{ name: 'Claude summaries', ok: true, need: '', what: 'Ticket summary and next steps' }] : []),
          ...(has('SMILEBACK_CLIENT_ID', 'SMILEBACK_CLIENT_SECRET') ? [{ name: 'SmileBack', ok: true, need: '', what: 'Smiles' }] : []),
          { name: 'Blackpoint', ok: has('BLACKPOINT_API_TOKEN'), need: 'BLACKPOINT_API_TOKEN', what: 'Incident Response' },
          { name: 'Barracuda Email Protection', ok: has('BARRACUDA_CLIENT_ID', 'BARRACUDA_CLIENT_SECRET'), need: 'BARRACUDA_CLIENT_ID, BARRACUDA_CLIENT_SECRET', what: 'Incident Response' },
        ],
        // Same answer the write code uses (unset = off in live mode), so the page never says On while saves are refused.
        ticketUpdates: writes.anyAllowed(),
        writeFeatures: writes.enabledFeatures().map((f) => writes.FEATURES[f] || f),
      },
    };
  },
});

app.http('adminBoards', {
  methods: ['GET', 'PUT'], authLevel: 'anonymous', route: 'manage/boards',
  handler: async (request, context) => {
    const { user, error } = await admin.requireAdmin(request);
    if (error) return error;
    const pods = require('../lib/pods');
    try {
      if (request.method === 'PUT') {
        const body = await request.json().catch(() => ({}));
        const edits = body.boards || {};
        // Keep at least one board showing.
        const base = pods.allQueues();
        const showing = [...base.filter((q) => !edits[q.id]?.hidden), ...Object.entries(edits).filter(([id, o]) => o?.custom && !o.hidden && !base.some((q) => q.id === id))];
        if (!showing.length) return { status: 400, jsonBody: { error: 'Keep at least one board' } };
        const s = await admin.saveSettings({ boards: edits }, user.userDetails);
        require('../lib/cache').clear();
        context.log(`Boards changed by ${user.userDetails}: ${JSON.stringify(s.boards)}`);
      }
      const s = await admin.getSettings();
      let cwBoards = [];
      if (!cw.isConfigured()) cwBoards = sample.BOARDS.map((b) => b.name);
      else cwBoards = (await quality.soft(cw.getAll('/service/boards', { conditions: 'inactiveFlag=false', fields: 'id,name', orderBy: 'name' }), '/service/boards', [])).map((b) => b.name);
      const { isPrivateBoard } = require('../lib/guard');
      return { jsonBody: { base: pods.allQueues(), edits: s.boards || {}, layouts: pods.LAYOUTS, cwBoards: cwBoards.filter((n) => !isPrivateBoard(n)), saved: tables.isConfigured() } };
    } catch (err) { context.error(err); return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } }; }
  },
});

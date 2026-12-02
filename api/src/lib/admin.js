// Admin checks and team-wide admin settings (billable goal %, hours per day, Senior Help Desk people).
// Users and roles live in lib/users.js.
const tables = require('./tables');
const team = require('../config/team.json');
const { requireUser } = require('./guard');
const users = require('./users');

const TABLE = 'dispatchteam';
const cfg = team.admin || {};

const owners = () => users.owners();
// Admin = main admin (ADMIN_EMAILS / team.json) or anyone with the Admin role in Settings > Admin.
async function isAdmin(email) { return (await users.roles(email)).includes('admin'); }

async function requireAdmin(request) {
  const r = await requireUser(request);
  if (r.error) return r;
  if (!(await isAdmin(r.user.userDetails))) return { error: { status: 403, jsonBody: { error: 'Only admins can see this' } } };
  return r;
}

// ---- team settings ----
// Senior Help Desk columns: one per person, tickets assigned to them (queues.json "people" by default).
const SENIOR_DEFAULT = ((require('../config/queues.json').queues || []).find((q) => q.id === 'senior') || {}).people || [];
const DEFAULTS = { billableGoal: cfg.billableGoal ?? 75, hoursPerDay: cfg.hoursPerDay ?? 8, seniorPeople: SENIOR_DEFAULT };
let memory = null; // local testing without a database

function cleanPeople(list) {
  if (!Array.isArray(list)) return DEFAULTS.seniorPeople;
  return list.slice(0, 6).map((p) => ({
    name: String(p?.name || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    ids: (Array.isArray(p?.ids) ? p.ids : String(p?.ids || '').split(','))
      .map((x) => String(x).trim().toLowerCase()).filter((x) => /^[\w.@-]{1,40}$/.test(x)).slice(0, 5),
  })).filter((p) => p.name);
}
// Board edits: { [boardId]: { name?, boards?: [ConnectWise board names], layout?, hidden?, custom? } }
function cleanBoards(b) {
  const out = {};
  if (!b || typeof b !== 'object') return out;
  const { LAYOUTS } = require('./pods');
  for (const [id, o] of Object.entries(b).slice(0, 30)) {
    if (!/^[\w-]{1,40}$/.test(id) || !o || typeof o !== 'object') continue;
    const x = {};
    const name = String(o.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (name) x.name = name;
    if (Array.isArray(o.boards)) x.boards = o.boards.map((n) => String(n).replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).slice(0, 12);
    if (LAYOUTS.includes(o.layout)) x.layout = o.layout;
    if (o.hidden) x.hidden = true;
    if (o.custom) { x.custom = true; if (!x.name) x.name = 'New board'; }
    out[id] = x;
  }
  return out;
}
function clean(s) {
  const goal = Math.round(Number(s.billableGoal));
  const hrs = Number(s.hoursPerDay);
  return {
    billableGoal: Number.isFinite(goal) ? Math.min(100, Math.max(1, goal)) : DEFAULTS.billableGoal,
    hoursPerDay: Number.isFinite(hrs) ? Math.min(12, Math.max(1, Math.round(hrs * 4) / 4)) : DEFAULTS.hoursPerDay,
    seniorPeople: cleanPeople(s.seniorPeople),
    boards: cleanBoards(s.boards),
  };
}

// Cached for 30 s; also applies the board edits to the board list.
let settingsCache = null;
async function getSettings() {
  if (settingsCache && Date.now() - settingsCache.at < 30000) return settingsCache.s;
  const c = await tables.table(TABLE);
  let s;
  if (!c) s = clean({ ...DEFAULTS, ...(memory || {}) });
  else {
    try { s = clean({ ...DEFAULTS, ...JSON.parse((await c.getEntity('settings', 'admin')).json || '{}') }); }
    catch { s = clean({ ...DEFAULTS }); }
  }
  require('./pods').applyBoards(s.boards);
  settingsCache = { at: Date.now(), s };
  return s;
}

async function saveSettings(input, who) {
  const s = clean({ ...(await getSettings()), ...input });
  const c = await tables.table(TABLE);
  if (!c) memory = s;
  else await c.upsertEntity({ partitionKey: 'settings', rowKey: 'admin', json: JSON.stringify(s), updatedBy: who }, 'Replace');
  settingsCache = { at: Date.now(), s };
  require('./pods').applyBoards(s.boards);
  return s;
}

module.exports = { isAdmin, requireAdmin, owners, getSettings, saveSettings };

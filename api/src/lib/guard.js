// Sign-in, approved users, roles and board access for every API endpoint.
//
//   await requireUser(request)            signed in + allowed tenant/domain + approved user
//   await requireTech(request, feature)   + Technician role + active ConnectWise member
//                                         + the ConnectWise write workflow is switched on (lib/writes.js)
//                                         feature = null for Dispatch-only changes
//
// Everything fails closed: if the user list, ConnectWise member lookup or board check can't be
// read, the request is refused (503) instead of being let through.
const demo = require('./demo');
demo.prepare(); // public demo: drop integration keys before anything reads them (see lib/demo.js)
const cw = require('./connectwise');
const { getUser, isAllowed, authBypass, tenantProblem } = require('./auth');
const users = require('./users');
const writes = require('./writes');
const scope = require('./boardscope');

const memberCache = new Map(); // email -> { member, at }: found members kept 30 min, not-found 2 min, failures not kept
const deny = (status, error, extra = {}) => ({ error: { status, jsonBody: { error, ...extra } } });
// Signed in, but not with an Acme work account (a personal or other organisation's Microsoft account).
const allowedDomains = () => (process.env.ALLOWED_DOMAINS || 'acme.example').split(',').map((d) => d.trim()).filter(Boolean);
const notAcme = (user) => `You’re signed in to Microsoft as ${user.userDetails || 'an account with no email'}, which isn’t a ${allowedDomains().map((d) => `@${d}`).join(' or ')} work account. Sign out, then sign in with your Acme work account.`;

// Blocks cross-site requests that try to change things using a signed-in person's cookie (CSRF).
// Changes must come from this site, and bodies must be JSON (a plain HTML form can't send that
// cross-site without the browser asking first, which this API never allows).
function crossSite(request) {
  const method = String(request.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  const h = (k) => (request.headers?.get ? request.headers.get(k) : null) || '';
  if ((method === 'POST' || method === 'PATCH' || method === 'PUT') && !/^application\/json\b/i.test(h('content-type'))) return 'JSON body required';
  // Browsers set Sec-Fetch-Site themselves (pages can't fake it): trust it when it's there.
  const site = h('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none' ? null : 'cross-site request';
  // Older browsers: the Origin must be one of this site's own names.
  const origin = h('origin');
  if (!origin) return null; // not a browser form/fetch from another page
  let oh;
  try { oh = new URL(origin).host.toLowerCase(); } catch { return 'bad origin'; }
  const hosts = new Set();
  for (const k of ['x-forwarded-host', 'host', 'x-original-host', 'disguised-host']) h(k).split(',').forEach((x) => x.trim() && hosts.add(x.trim().toLowerCase()));
  try { if (h('x-ms-original-url')) hosts.add(new URL(h('x-ms-original-url')).host.toLowerCase()); } catch { /* ignore */ }
  String(process.env.SITE_HOSTS || '').split(',').forEach((x) => x.trim() && hosts.add(x.trim().toLowerCase()));
  return hosts.has(oh) ? null : 'request from another site';
}

// Signed in with an allowed Microsoft account (identity only, no list check). Used by the
// invitation endpoints, which pending invitees must be able to reach.
function requireSignedIn(request) {
  const blocked = crossSite(request);
  if (blocked) return deny(403, `Blocked: ${blocked}`);
  if (demo.on()) return { user: demo.principal() }; // public demo: no sign-in, everyone is the sample tech
  if (authBypass()) return { user: { userDetails: process.env.DEV_USER_EMAIL || 'dblackholt@acme.example', identityProvider: 'aad' } };
  const user = getUser(request);
  if (!user) return deny(401, 'Sign in required');
  if (!isAllowed(user)) return deny(403, notAcme(user), { code: 'wrong-account' });
  const t = tenantProblem(user);
  if (t) return deny(403, t, { code: 'wrong-tenant' });
  return { user };
}

const ACCESS_MESSAGES = {
  'not-invited': (e) => `${e} hasn’t been added to Dispatch. Ask a Dispatch admin to add you.`,
  'pending-verification': (e) => `${e} has been invited but hasn’t confirmed yet. Open the link in your invitation email.`,
  inactive: (e) => `${e} no longer has access to Dispatch. Ask a Dispatch admin if this is a mistake.`,
};

async function requireUser(request) {
  const r = requireSignedIn(request);
  if (r.error) return r;
  const { user } = r;
  // Active users on the list only. Read fresh on every request; fail closed.
  let problem;
  try { problem = await users.accessProblem(user.userDetails, { domainChecked: true }); } catch { return deny(503, 'Couldn’t check the Dispatch user list. Try again in a minute.', { code: 'users-unavailable' }); }
  if (problem) return deny(403, ACCESS_MESSAGES[problem](user.userDetails), { code: problem });
  return { user };
}

// Match the signed-in Microsoft 365 email to a ConnectWise member. Throws when ConnectWise can't be
// asked (so callers fail closed); returns null when there's no such active member.
async function memberFor(email) {
  const key = String(email || '').toLowerCase();
  if (!key) return null;
  const hit = memberCache.get(key);
  if (hit && Date.now() - hit.at < (hit.member ? 30 : 2) * 60000) return hit.member;
  let member = null;
  if (!cw.isConfigured()) {
    // Sample mode: use the sample member's real name when there is one (live mode gets it from ConnectWise).
    const id = key.split('@')[0];
    const known = require('./sample').MEMBERS.find((m) => m[0] === id);
    const name = known ? known[1] : id;
    member = { identifier: id, name, firstName: process.env.DEV_USER_FIRST_NAME || name.split(' ')[0] };
  } else {
    const rows = await cw.get('/system/members', {
      conditions: `primaryEmail="${key.replace(/["\\]/g, '')}" and inactiveFlag=false`,
      fields: 'id,identifier,firstName,lastName',
    });
    if (rows[0]) member = { id: rows[0].id, identifier: rows[0].identifier, firstName: rows[0].firstName, name: `${rows[0].firstName} ${rows[0].lastName}`.trim() };
  }
  memberCache.set(key, { member, at: Date.now() });
  return member;
}
// Read-only pages: who am I, without failing the page when ConnectWise hiccups.
const memberOrNull = (email) => memberFor(email).catch(() => null);

const writesEnabled = () => writes.anyAllowed();

// Changing tickets needs an approved user with the Technician role who is also an active
// ConnectWise member, so every change in ConnectWise is tied to a real technician.
async function requireTech(request, feature = null) {
  const r = await requireUser(request);
  if (r.error) return r;
  const { user } = r;
  if (feature && !writes.allowed(feature)) return deny(403, writes.why(feature), { code: 'writes-off', feature });
  let roles;
  try { roles = await users.roles(user.userDetails); } catch { return deny(503, 'Couldn’t check your Dispatch role. Try again in a minute.', { code: 'users-unavailable' }); }
  if (!roles.includes('tech')) return deny(403, 'You don’t have the Technician role in Dispatch. Ask an admin to give it to you.', { code: 'not-tech' });
  let me;
  try { me = await memberFor(user.userDetails); } catch { return deny(503, 'Couldn’t reach ConnectWise to check your member record. Nothing was changed; try again in a minute.', { code: 'member-unavailable' }); }
  if (!me || (cw.isConfigured() && !me.id)) return deny(403, `${user.userDetails} isn’t an active ConnectWise member, so changes aren’t allowed`, { code: 'not-member' });
  return { user, me };
}

module.exports = {
  requireSignedIn, requireUser, requireTech, memberFor, memberOrNull, writesEnabled,
  isPrivateBoard: scope.isPrivateBoard, checkTicketBoard: scope.checkTicketBoard,
  _clearMembers: () => memberCache.clear(),
};

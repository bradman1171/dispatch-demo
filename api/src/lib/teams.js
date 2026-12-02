// Microsoft Teams presence (who's on a call) through Microsoft Graph, for the Helpdesk
// "Checked in" row. Needs an Azure app registration with APPLICATION permissions
// Presence.Read.All and User.Read.All (admin consent), and these app settings:
//   TEAMS_TENANT_ID, TEAMS_CLIENT_ID, TEAMS_CLIENT_SECRET
// Without them nothing is looked up and nobody shows as on a call.
const TENANT = () => process.env.TEAMS_TENANT_ID || process.env.AZURE_TENANT_ID || '';
const isConfigured = () => !!(TENANT() && process.env.TEAMS_CLIENT_ID && process.env.TEAMS_CLIENT_SECRET);

let token = null; // { value, exp }
async function getToken() {
  if (token && Date.now() < token.exp - 60000) return token.value;
  const body = new URLSearchParams({ client_id: process.env.TEAMS_CLIENT_ID, client_secret: process.env.TEAMS_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' });
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(TENANT())}/oauth2/v2.0/token`, { method: 'POST', body });
  if (!r.ok) throw new Error(`Teams sign-in failed (${r.status})`);
  const j = await r.json();
  token = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return token.value;
}
async function graph(path, opts = {}) {
  const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, { ...opts, headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw Object.assign(new Error(`Graph ${r.status}`), { status: r.status });
  return r.json();
}

const ids = new Map(); // email -> { id, at }
async function userId(email) {
  const e = String(email || '').toLowerCase();
  const hit = ids.get(e);
  if (hit && Date.now() - hit.at < 24 * 3600000) return hit.id;
  let id = null;
  try { id = (await graph(`/users/${encodeURIComponent(e)}?$select=id`)).id || null; } catch (err) { if (err.status !== 404) throw err; }
  ids.set(e, { id, at: Date.now() });
  return id;
}

// Teams "activity" values that mean an active call.
const CALL = new Set(['InACall', 'InAConferenceCall', 'Presenting']);
let cache = { at: 0, key: '', map: new Map() };
// emails -> Map(email -> { availability, activity, inCall })
async function presenceFor(emails) {
  const list = [...new Set(emails.map((e) => String(e || '').toLowerCase()).filter((e) => e.includes('@')))].slice(0, 200);
  const key = list.sort().join(',');
  if (!isConfigured() || !list.length) return new Map();
  if (cache.key === key && Date.now() - cache.at < 20000) return cache.map;
  const pairs = (await Promise.all(list.map(async (e) => [e, await userId(e).catch(() => null)]))).filter(([, id]) => id);
  const out = new Map();
  if (pairs.length) {
    const res = await graph('/communications/getPresencesByUserId', { method: 'POST', body: JSON.stringify({ ids: pairs.map(([, id]) => id) }) });
    const byId = new Map((res.value || []).map((p) => [p.id, p]));
    for (const [e, id] of pairs) { const p = byId.get(id); if (p) out.set(e, { availability: p.availability, activity: p.activity, inCall: CALL.has(p.activity) }); }
  }
  cache = { at: Date.now(), key, map: out };
  return out;
}

module.exports = { isConfigured, presenceFor };

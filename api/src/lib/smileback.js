// SmileBack CSAT reviews (read-only Data Replication API v3).
// Docs: https://app.smileback.io/api/docs/
//
// App settings (SmileBack > Account > API Credentials):
//   SMILEBACK_CLIENT_ID, SMILEBACK_CLIENT_SECRET
//   SMILEBACK_USERNAME, SMILEBACK_PASSWORD  (a SmileBack login with API access)
const team = require('../config/team.json');

const BASE = 'https://app.smileback.io';
let token = null; // { value, expires }

function isConfigured() {
  return ['SMILEBACK_CLIENT_ID', 'SMILEBACK_CLIENT_SECRET', 'SMILEBACK_USERNAME', 'SMILEBACK_PASSWORD'].every((k) => !!process.env[k]);
}

async function getToken() {
  if (token && Date.now() < token.expires) return token.value;
  const basic = Buffer.from(`${process.env.SMILEBACK_CLIENT_ID}:${process.env.SMILEBACK_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(`${BASE}/api/token/`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      scope: 'read read_recent',
      username: process.env.SMILEBACK_USERNAME,
      password: process.env.SMILEBACK_PASSWORD,
    }),
  });
  if (!res.ok) throw new Error(`SmileBack sign-in failed (${res.status})`);
  const body = await res.json();
  token = { value: body.access_token, expires: Date.now() + ((Number(body.expires_in) || 3600) - 60) * 1000 };
  return token.value;
}

// All reviews changed since `since` (follows the `next` links).
async function fetchReviews(since) {
  const auth = { Authorization: `Bearer ${await getToken()}` };
  let url = `${BASE}/api/v3/reviews/?limit=500&modified_since=${encodeURIComponent(since)}`;
  const out = [];
  for (let page = 0; url && page < 40; page++) {
    const res = await fetch(url, { headers: auth });
    if (!res.ok) throw new Error(`SmileBack reviews ${res.status}`);
    const body = await res.json();
    out.push(...(body.results || body.data || []));
    url = body.next || null;
  }
  return out;
}

// SmileBack ratings may come as words or numbers.
function reaction(r) {
  const v = r.rating ?? r.reaction;
  if (v == null || v === '') return null;
  const s = String(v).toLowerCase();
  if (s.startsWith('pos') || s === '1' || s === 'happy') return 'positive';
  if (s.startsWith('neu') || s === '0') return 'neutral';
  if (s.startsWith('neg') || s === '-1' || s === 'unhappy') return 'negative';
  return null;
}

function summarize(reviews, weekStartMs, now = Date.now()) {
  const cfg = team.smileback;
  const rated = reviews
    .map((r) => ({
      reaction: reaction(r),
      comment: String(r.comment || '').trim(),
      contact: r.contact?.name || '',
      company: r.company?.name || '',
      agents: Array.isArray(r.ticket?.agents) ? r.ticket.agents : [],
      ticket: r.ticket?.id || null,
      ratedOn: r.rated_on || null,
      viewedOn: r.viewed_on || r.rated_on || null,
    }))
    .filter((r) => r.reaction);

  const skip = new Set(cfg.streakExcludeCompanies.map((c) => c.toLowerCase()));
  const lastNegative = rated
    .filter((r) => r.reaction === 'negative' && r.ratedOn && !skip.has(r.company.toLowerCase()))
    .map((r) => new Date(r.ratedOn).getTime())
    .sort((a, b) => b - a)[0];

  const byAgent = new Map();
  for (const r of rated) {
    if (!r.viewedOn || new Date(r.viewedOn).getTime() < weekStartMs) continue;
    for (const a of r.agents.length ? r.agents : ['(no agent)']) {
      const x = byAgent.get(a) || { agent: a, total: 0, positive: 0, neutral: 0, negative: 0 };
      x.total++; x[r.reaction]++;
      byAgent.set(a, x);
    }
  }

  return {
    streakDays: lastNegative ? Math.floor((now - lastNegative) / 86400000) : null,
    recentPositive: rated
      .filter((r) => r.reaction === 'positive' && r.comment)
      .sort((a, b) => new Date(b.ratedOn) - new Date(a.ratedOn))
      .slice(0, cfg.recentComments),
    // Only smiles are shown on the dashboard, so only smiles are sent.
    byAgent: [...byAgent.values()]
      .filter((x) => x.positive > 0)
      .map((x) => ({ agent: x.agent, positive: x.positive }))
      .sort((a, b) => b.positive - a.positive),
  };
}

async function loadLive(weekStartMs, now = Date.now()) {
  const since = new Date(now - 365 * 86400000).toISOString();
  return summarize(await fetchReviews(since), weekStartMs, now);
}

module.exports = { isConfigured, loadLive, summarize };

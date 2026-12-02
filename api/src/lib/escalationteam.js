// Who to escalate to for a client (brought in from the Teams Escalation Template / cw-escalation-proxy).
//   primary / secondary  Client Engineer escalation techs for the company
//   onsite               the company's onsite tech
//   senior               Senior Help Desk: the company's own (ConnectWise team role or member title
//                        "Senior Help Desk") when it has one, otherwise everyone on Senior Help Desk
// Live: the company's ConnectWise team (Company › Team, role names containing "Primary Escalation",
// "Secondary Escalation", "Onsite", "Senior Help Desk") wins where it has that role; the spreadsheet in
// config/escalation-team.json fills the gaps. Sample: the spreadsheet only. No new keys: this uses the
// same ConnectWise API member as the rest of Dispatch.
const cw = require('./connectwise');
const companies = require('./companies');
const cfg = require('../config/escalation-team.json');

const lc = (s) => String(s || '').trim().toLowerCase();
const roleOf = (r) => {
  const x = lc(r).replace(/[\s\-_.]/g, '');
  if (x.includes('primaryescalation') || x.includes('escalationprimary')) return 'primary';
  if (x.includes('secondaryescalation') || x.includes('escalationsecondary')) return 'secondary';
  if (x.includes('seniorhelpdesk') || x.includes('srhelpdesk')) return 'senior';
  if (x.includes('onsite')) return 'onsite';
  return null;
};

// The spreadsheet row for a company name (same normalising as Company Matching: punctuation, "&", Inc…).
function sheetFor(name) {
  const n = companies.norm(name);
  if (!n) return null;
  const stem = (x) => companies.norm(x).split(' ').map((w) => w.replace(/s$/, '')).join(' '); // "Structures" = "Structure"
  const key = Object.keys(cfg.companies).find((k) => companies.norm(k) === n)
    || Object.keys(cfg.companies).find((k) => stem(k) === stem(name))
    // "Fenwick Bellwether" vs "Fenwick Bellwether and Associates": accept a prefix match only when it's unique
    || (() => { const hits = Object.keys(cfg.companies).filter((k) => { const m = companies.norm(k); return n.startsWith(`${m} `) || m.startsWith(`${n} `); }); return hits.length === 1 ? hits[0] : null; })();
  return key ? { key, ...cfg.companies[key] } : null;
}

const person = (t, source) => ({ name: t.name, username: lc(t.username || t.identifier) || null, source });

async function cwTeam(companyId) {
  if (!companyId || !cw.isConfigured()) return [];
  try {
    const rows = await cw.get(`/company/companies/${Number(companyId)}/teams`, { pageSize: 100, fields: 'id,member,teamRole' });
    return rows.filter((t) => t.member?.name).map((t) => ({ name: t.member.name, identifier: t.member.identifier, role: t.teamRole?.name || '' }));
  } catch { return []; }
}
async function seniorTitled() {
  if (!cw.isConfigured()) return [];
  try {
    const rows = await cw.getAll('/system/members', { conditions: 'inactiveFlag=false', fields: 'identifier,firstName,lastName,title' });
    return rows.filter((m) => roleOf(m.title) === 'senior').map((m) => ({ name: `${m.firstName} ${m.lastName}`.trim(), identifier: m.identifier }));
  } catch { return []; }
}

async function forCompany({ companyId, companyName }) {
  const sheet = sheetFor(companyName);
  const team = await cwTeam(companyId);
  const pick = (role) => {
    const fromCw = team.filter((t) => roleOf(t.role) === role).map((t) => person(t, 'connectwise'));
    if (fromCw.length) return fromCw;
    const label = { primary: 'Primary Escalation', secondary: 'Secondary Escalation', onsite: 'Onsite', senior: 'Senior Help Desk' }[role];
    return (sheet?.techs || []).filter((t) => t.role === label).map((t) => person(t, 'sheet'));
  };
  const assignedSenior = pick('senior');
  const allSenior = [...cfg.seniorHelpDesk.map((t) => person(t, 'list')), ...(await seniorTitled()).map((t) => person(t, 'connectwise'))];
  const seen = new Set();
  const senior = (assignedSenior.length ? assignedSenior : allSenior).filter((t) => { const k = lc(t.name); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    company: companyName || '', sheetName: sheet?.key || null, location: sheet?.location || '',
    primary: pick('primary'), secondary: pick('secondary'), onsite: pick('onsite'),
    senior, seniorAssigned: assignedSenior.length > 0,
    source: team.length ? 'connectwise' : sheet ? 'sheet' : 'none',
  };
}

// Every username the spreadsheet knows (lets sample mode assign them like ConnectWise members).
function knownPeople() {
  const m = new Map();
  for (const c of Object.values(cfg.companies)) for (const t of c.techs || []) if (t.username) m.set(lc(t.username), t.name);
  for (const t of cfg.seniorHelpDesk) m.set(lc(t.username), t.name);
  return m;
}

module.exports = { forCompany, sheetFor, roleOf, knownPeople };

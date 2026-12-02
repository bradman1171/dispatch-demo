// Company directory and matching by ConnectWise company ID (section 33).
//
// Files that name clients (routine visits, pods, Hudu links, site addresses, incident mapping) are
// matched to one directory of ConnectWise companies: { id, name, identifier }. Accepted automatically,
// in this order: exact name, exact after normalising (case, punctuation, Inc/LLC/The...), or a saved
// alias. Anything else is listed in Admin › Company Matching with suggestions, and nothing guesses:
// an unmatched name stays unlinked until an admin picks the company. The choice is saved as an alias.
//
// Sample mode: the directory is the sample companies plus the names already in the app's files, with
// stable made-up ids, so the screens work. Real ids replace them on the first ConnectWise sync.
const crypto = require('node:crypto');
const cw = require('./connectwise');
const tables = require('./tables');

const TABLE = 'dispatchteam';
const PART = 'companyalias';
const HOUR = 3600000;

const norm = (x) => String(x || '').toLowerCase().replace(/&/g, ' and ').replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ')
  .replace(/\b(inc|llc|pllc|pc|co|corp|corporation|company|the|ltd|lp)\b/g, ' ').replace(/\s+/g, ' ').trim();
const words = (x) => new Set(norm(x).split(' ').filter((w) => w.length > 2).map((w) => w.replace(/s$/, '')));

let dir = null; // { at, list }
async function directory() {
  if (dir && Date.now() - dir.at < HOUR) return dir.list;
  let list;
  if (!cw.isConfigured()) {
    const names = new Set([...require('./sample').companies().map((c) => c.name)]);
    try { for (const k of Object.keys(require('../config/pods.json').clients || {})) names.add(k); } catch { /* none */ }
    try { for (const s of require('../data/hudu-sites.json').sites || []) if (s.name) names.add(s.name); } catch { /* none */ }
    // The sample directory knows the routine-visit clients under their ConnectWise-style names.
    ['Ives Stillwater Dental Care', 'Fenwick Bellwether and Associates', 'Willowby Consulting Services', 'Jasperton Snacks', 'Fernhill Merrick Aspenridge', 'The Fenwick Group', 'Prairie', 'Fenwick Hollowell', 'Fairmont Larkspur', 'Oakmont Bramble and Sparrow', 'Greystone Nash Smiles', 'Keystone Build Solutions Company', 'Fenwick Dovetail', 'Oswin Dental', 'Alcott Electric', 'Vireo Nyland Financial', 'RHJW Greystone Mercantile Distillers', 'Fenwick RV', 'International Wynford Inc', 'Summitline Capital', 'Elmstead Timberline', 'Jadestone Connection', 'Fairbanks Dental', 'Corvid Polaris Motor Company', 'Upton Ashgrove', 'Corvid Ember Family Medicine', 'Bayside and Associates', 'Lennox Dental', 'Joslin CPAs', 'Corvid Eldridge', 'Fenwick Diesel Performance', 'Carrow County Solid Waste', 'Wexford Inlet', 'Hawthorne Kestrel', 'Tolland Therapeutics', 'Abernathy FMH']
      .forEach((n) => names.add(n));
    list = [...names].map((name) => ({ id: 100000 + (parseInt(crypto.createHash('sha1').update(norm(name)).digest('hex').slice(0, 6), 16) % 800000), name, sample: true }));
  } else {
    const rows = await cw.getAll('/company/companies', { conditions: 'deletedFlag=false', fields: 'id,name,identifier', orderBy: 'name asc' });
    list = rows.map((c) => ({ id: c.id, name: c.name, identifier: c.identifier }));
  }
  dir = { at: Date.now(), list };
  return list;
}

const memAlias = new Map();
async function aliases() {
  const c = await tables.table(TABLE);
  const out = new Map();
  if (!cw.isConfigured()) {
    // Sample mode only: the labelled proposed matches (never used in live mode).
    const list = await directory();
    for (const a of require('../config/company-aliases.sample.json').aliases) {
      const co = list.find((x) => x.name === a.companyName);
      if (co) out.set(norm(a.name), { name: a.name, companyId: co.id, companyName: co.name, site: a.site || null, by: 'sample file' });
    }
  }
  if (!c) { for (const [k, v] of memAlias) out.set(k, v); return out; }
  for await (const e of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${PART}'` } })) { try { const a = JSON.parse(e.json); out.set(norm(a.name), a); } catch { /* skip */ } }
  return out;
}
async function saveAlias(name, company, site, by) {
  const a = { name: String(name).slice(0, 120), companyId: Number(company.id), companyName: company.name, site: site ? String(site).slice(0, 80) : null, by: String(by || ''), at: new Date().toISOString() };
  const c = await tables.table(TABLE);
  if (!c) memAlias.set(norm(name), a);
  else await c.upsertEntity({ partitionKey: PART, rowKey: encodeURIComponent(norm(name)), json: JSON.stringify(a) }, 'Replace');
  return a;
}

// Suggestions: shared words, best first. Never used automatically.
function candidates(name, list, n = 4) {
  const w = words(name);
  if (!w.size) return [];
  return list.map((c) => { const cw2 = words(c.name); let k = 0; for (const x of w) if (cw2.has(x)) k++; return { c, score: k / Math.max(w.size, cw2.size) }; })
    .filter((x) => x.score >= 0.34).sort((a, b) => b.score - a.score).slice(0, n).map((x) => ({ id: x.c.id, name: x.c.name, score: Math.round(x.score * 100) / 100 }));
}

// { status: 'matched', by, company, site } or { status: 'unmatched', candidates }
async function match(name, { list, alias } = {}) {
  list = list || await directory();
  alias = alias || await aliases();
  const exact = list.filter((c) => c.name === name);
  if (exact.length === 1) return { status: 'matched', by: 'exact', company: exact[0] };
  const n = norm(name);
  const a = alias.get(n);
  if (a) { const co = list.find((c) => Number(c.id) === Number(a.companyId)); if (co) return { status: 'matched', by: 'alias', company: co, site: a.site }; return { status: 'review', reason: 'The saved company no longer exists in ConnectWise.', candidates: candidates(name, list) }; }
  const normed = list.filter((c) => norm(c.name) === n);
  if (normed.length === 1) return { status: 'matched', by: 'normalized', company: normed[0] };
  if (normed.length > 1) return { status: 'review', reason: 'More than one company has this name.', candidates: normed.map((c) => ({ id: c.id, name: c.name })) };
  return { status: 'unmatched', candidates: candidates(name, list) };
}

async function matchAll(names) {
  const list = await directory(), alias = await aliases();
  const out = [];
  for (const nm of names) out.push({ name: nm, ...(await match(nm, { list, alias })) });
  return out;
}

module.exports = { directory, match, matchAll, saveAlias, aliases, norm, candidates, _reset: () => { dir = null; memAlias.clear(); } };

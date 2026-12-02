// Site info for a client company (ticket Details): contacts, site approvers and the Hudu link.
//  - Contacts: ConnectWise /company/contacts (email + phone), sample contacts in sample mode.
//  - Approvers: the Hudu "Active Sites Approved Users" export (data/hudu-sites.json, by approver order)
//    plus approvers techs add here; techs can hide ones that are out of date.
//  - Hudu link: HUDU_URL + HUDU_API_KEY look up the company page (by the Hudu company id from the export,
//    else by name); without the key, a link someone pasted once for that company.
// Team edits live in the dispatchteam table (partition "site"), or server memory without a database.
const quality = require('./quality');
const cw = require('./connectwise');
const sample = require('./sample');
const tables = require('./tables');
const huduData = require('../data/hudu-sites.json');

const TABLE = 'dispatchteam';
const DAY = 86400000;
const memory = new Map();
const linkCache = new Map();

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ')
  .replace(/\b(inc|llc|pllc|pc|co|corp|corporation|company|the|ltd)\b/g, ' ').replace(/\s+/g, ' ').trim();
const key = (company) => norm(company).replace(/ /g, '-').slice(0, 120) || 'unknown';
// Hudu keeps a company's original name in its link after a rename (".../c/brennan-holt-inc-e75e…" is now
// Draycott Sales Tax), and ConnectWise may still use that older name — so the link's words count as a name too.
const slugName = (url) => { const m = String(url || '').match(/\/c\/(.+?)-?[0-9a-f]{12}\/?$/i); return m && m[1] ? m[1].replace(/-/g, ' ') : ''; };
const loose = (n) => n.split(' ').map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' '); // Communication(s), Contractor(s)
const byName = new Map();
for (const s of huduData.sites) for (const n of [norm(s.company), norm(slugName(s.url))]) if (n && !byName.has(n)) byName.set(n, s);
const byLoose = new Map();
for (const [n, s] of byName) { const l = loose(n); byLoose.set(l, byLoose.has(l) && byLoose.get(l) !== s ? null : s); }
function huduSite(company) {
  const n = norm(company);
  if (!n) return null;
  if (byName.has(n)) return byName.get(n);
  if (byLoose.get(loose(n))) return byLoose.get(loose(n));
  // "Tolland (Helpdesk)" vs "Tolland Therapeutics Inc": only an unambiguous prefix match counts.
  let hits = huduData.sites.filter((s) => { const m = norm(s.company); return m.startsWith(n + ' ') || n.startsWith(m + ' '); });
  if (hits.length === 1) return hits[0];
  // "Garrick Ravenna General Contractors" vs "Garrick Ravenna Contractors": every word of one name is in the other (2+ words), one match only.
  const words = new Set(loose(n).split(' '));
  hits = huduData.sites.filter((s) => { const w = loose(norm(s.company)).split(' '); return w.length >= 2 && w.every((x) => words.has(x)); });
  return hits.length === 1 ? hits[0] : null;
}

async function getExtra(company) {
  const k = key(company);
  const c = await tables.table(TABLE);
  if (!c) return memory.get(k) || {};
  try { return JSON.parse((await c.getEntity('site', k)).json || '{}'); } catch { return {}; }
}
async function putExtra(company, x, who) {
  const k = key(company);
  const c = await tables.table(TABLE);
  if (!c) { memory.set(k, x); return; }
  await c.upsertEntity({ partitionKey: 'site', rowKey: k, json: JSON.stringify(x), company: String(company).slice(0, 200), updatedBy: who }, 'Replace');
}

// ---- contacts ----
const commOf = (c, re) => (c.communicationItems || []).filter((x) => re.test(x.communicationType || x.type?.name || ''));
async function companyIdFor(name) {
  if (!cw.isConfigured()) return sample.companies().find((c) => c.name === name)?.id || null;
  const rows = await quality.soft(cw.get('/company/companies', { conditions: `name="${String(name).replace(/"/g, '')}" and deletedFlag=false`, fields: 'id,name', pageSize: 2 }), '/company/companies', []);
  return rows[0]?.id || null;
}
async function contacts(companyName, companyId) {
  const id = companyId || await companyIdFor(companyName);
  if (!cw.isConfigured()) {
    return sample.contactsFor(id || 1).map((c, i) => ({ ...c, title: ['Office manager', 'Owner', '', 'Front desk', 'Accounting', ''][i] || '', phone: `(555) 555-01${String(10 + i * 7).padStart(2, '0')}`, mobile: i % 2 ? `(555) 555-02${String(20 + i * 3).padStart(2, '0')}` : '' }));
  }
  if (!id) return [];
  const rows = await cw.getAll('/company/contacts', { conditions: `company/id=${Number(id)} and inactiveFlag=false`, fields: 'id,firstName,lastName,title,communicationItems,defaultPhoneNbr,defaultPhoneType', orderBy: 'firstName' }, 2);
  return rows.map((c) => {
    const emails = commOf(c, /email/i), phones = commOf(c, /phone|direct|cell|mobile|office/i);
    const email = (emails.find((x) => x.defaultFlag) || emails[0])?.value || '';
    const mobile = phones.find((x) => /cell|mobile/i.test(x.communicationType || x.type?.name || ''))?.value || '';
    const phone = c.defaultPhoneNbr || (phones.find((x) => x.defaultFlag) || phones.find((x) => x.value !== mobile) || {}).value || '';
    return { id: c.id, name: `${c.firstName || ''} ${c.lastName || ''}`.trim(), title: c.title || '', email, phone, mobile: mobile !== phone ? mobile : '' };
  }).filter((c) => c.name);
}

// ---- approvers ----
function approversOf(site, extra) {
  const hidden = new Set((extra.hidden || []).map((x) => String(x).toLowerCase()));
  const base = (site?.approvers || []).map((a) => ({ ...a, source: 'hudu', key: `h:${a.name.toLowerCase()}` }));
  const added = (extra.added || []).map((a) => ({ ...a, source: 'added', key: `a:${a.id}` }));
  return [...base, ...added].filter((a) => !hidden.has(a.key)).sort((x, y) => (x.order || 99) - (y.order || 99) || x.name.localeCompare(y.name));
}

// ---- Hudu ----
const huduBase = () => String(process.env.HUDU_URL || huduData.huduBase || '').trim().replace(/\/+$/, '');
const huduApi = () => !!(huduBase() && process.env.HUDU_API_KEY);
async function huduFetch(path) {
  const r = await fetch(`${huduBase()}/api/v1${path}`, { headers: { 'x-api-key': process.env.HUDU_API_KEY, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Hudu ${r.status}`);
  return r.json();
}
const absUrl = (u) => (!u ? '' : /^https?:\/\//i.test(u) ? u : `${huduBase()}${u.startsWith('/') ? '' : '/'}${u}`);
async function huduLink(company, site, extra) {
  // The Hudu company list comes first, so a wrong link someone pasted once can't hide the right one.
  if (site?.url) return { url: site.url, from: 'list' }; // the company links from Hudu (data/hudu-sites.json)
  if (extra.huduUrl) return { url: extra.huduUrl, from: 'saved' };
  if (!huduApi()) return { url: '', from: 'none' };
  const k = key(company);
  const hit = linkCache.get(k);
  if (hit && Date.now() - hit.at < DAY) return { url: hit.url, from: 'hudu' };
  let url = '';
  try {
    if (site?.huduId) { const j = await huduFetch(`/companies/${Number(site.huduId)}`); url = absUrl(j.company?.full_url || j.company?.url || j.full_url || j.url); }
    if (!url) { const j = await huduFetch(`/companies?name=${encodeURIComponent(site?.company || company)}&page_size=5`); const c = (j.companies || [])[0]; url = absUrl(c?.full_url || c?.url); }
  } catch { /* fall through: no link */ }
  if (url) linkCache.set(k, { at: Date.now(), url });
  return { url, from: url ? 'hudu' : 'none' };
}

async function info(company, companyId) {
  const site = huduSite(company);
  const extra = await getExtra(company);
  const [people, link] = await Promise.all([contacts(company, companyId).catch(() => []), huduLink(company, site, extra)]);
  return {
    company,
    contacts: people,
    sampleContacts: !cw.isConfigured(),
    approvers: approversOf(site, extra),
    approversMissing: !!site?.missing && !(extra.added || []).length,
    hudu: { id: site?.huduId || null, name: site?.company || null, url: link.url, from: link.from, api: huduApi(), base: huduBase() },
  };
}

function checkHuduUrl(u) {
  let x; try { x = new URL(String(u)); } catch { return 'Paste the full Hudu link (https://…)'; }
  if (x.protocol !== 'https:') return 'The Hudu link must start with https://';
  const base = huduBase();
  if (base) { try { if (new URL(base).host !== x.host) return `That isn’t a link to your Hudu (${new URL(base).host})`; } catch { /* ignore */ } }
  else if (!/hudu/i.test(x.host)) return 'That doesn’t look like a Hudu link';
  return null;
}
async function setHuduUrl(company, url, who) {
  const extra = await getExtra(company);
  if (url) { const e = checkHuduUrl(url); if (e) throw Object.assign(new Error(e), { status: 400 }); extra.huduUrl = new URL(url).toString(); }
  else delete extra.huduUrl;
  await putExtra(company, extra, who);
}
async function addApprover(company, a, who) {
  const name = String(a.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw Object.assign(new Error('Enter the approver’s name'), { status: 400 });
  const email = String(a.email || '').trim().slice(0, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('That email doesn’t look right'), { status: 400 });
  const phone = String(a.phone || '').replace(/[^\d+()\-. x]/g, '').trim().slice(0, 30);
  const extra = await getExtra(company);
  extra.added = (extra.added || []).slice(0, 40);
  const order = Math.min(Math.max(Number(a.order) || 0, 0), 20) || (approversOf(huduSite(company), extra).length + 1);
  extra.added.push({ id: Date.now().toString(36), name, email, phone, order, by: who, at: new Date().toISOString() });
  await putExtra(company, extra, who);
}
async function removeApprover(company, k, who) {
  const extra = await getExtra(company);
  if (String(k).startsWith('a:')) extra.added = (extra.added || []).filter((x) => `a:${x.id}` !== k);
  else if (String(k).startsWith('h:')) extra.hidden = [...new Set([...(extra.hidden || []), String(k).toLowerCase()])].slice(0, 60);
  else throw Object.assign(new Error('Unknown approver'), { status: 400 });
  await putExtra(company, extra, who);
}

module.exports = { info, setHuduUrl, addApprover, removeApprover, huduSite, contacts };

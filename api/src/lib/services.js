// Company Services (section 19): what a client pays Acme for, grouped Backup & Recovery, Security
// Services, Microsoft Services (config/services-map.json). One provider per mode behind the same shape,
// so the source can be replaced without touching the page:
//   { status: 'ok' | 'none' | 'not-linked' | 'failed', source, groups: [{ name, items: [{ name, qty, agreement }] }] }
// Live: active ConnectWise agreements and their additions (needs Inquire on Finance › Agreements).
// Sample: made-up, labelled services so the screens work.
const cw = require('./connectwise');
const map = require('../config/services-map.json');

const rules = map.groups.map((g) => ({ name: g.name, res: g.patterns.map((p) => new RegExp(p, 'i')) }));
const groupOf = (text) => rules.find((r) => r.res.some((re) => re.test(text)))?.name || 'Other Services';
const ORDER = [...map.groups.map((g) => g.name), 'Other Services'];

function group(items) {
  const by = new Map();
  for (const it of items) { const g = groupOf(`${it.name} ${it.description || ''}`); if (!by.has(g)) by.set(g, []); by.get(g).push(it); }
  return ORDER.filter((g) => by.has(g)).map((name) => ({ name, items: by.get(name).sort((a, b) => a.name.localeCompare(b.name)) }));
}

const SAMPLE = [
  ['Datto BCDR Siris', 1], ['Microsoft 365 Business Premium', 18], ['Blackpoint MDR', 22], ['Barracuda Email Protection', 18],
  ['Exchange Online Plan 1', 4], ['Managed Firewall', 1], ['Managed Workstation', 22],
];
const sampleFor = (id) => {
  const n = Number(id) % 4; // some companies have none, to show that state
  if (n === 3) return [];
  return SAMPLE.filter((_, i) => (i + n) % 3 !== 0).map(([name, qty]) => ({ name, qty: Math.max(1, qty - n * 3), agreement: 'Managed Services (sample)' }));
};

const providers = {
  sample: async (companyId) => sampleFor(companyId),
  live: async (companyId) => {
    const ags = await cw.getAll('/finance/agreements', { conditions: `company/id=${Number(companyId)} and cancelledFlag=false and agreementStatus="Active"`, fields: 'id,name,type' });
    const out = [];
    for (const a of ags) {
      const adds = await cw.getAll(`/finance/agreements/${a.id}/additions`, { conditions: 'cancelledDate=null', fields: 'id,product,description,quantity' });
      for (const x of adds) out.push({ name: x.product?.identifier || x.description || 'Product', description: x.description || '', qty: Number(x.quantity) || null, agreement: a.name, agreementId: a.id });
    }
    return out;
  },
};

async function forCompany(companyId, { provider } = {}) {
  if (!companyId) return { status: 'not-linked', groups: [] };
  const source = provider || (cw.isConfigured() ? 'live' : 'sample');
  try {
    const items = await providers[source](companyId);
    return { status: items.length ? 'ok' : 'none', source, groups: group(items) };
  } catch (err) {
    return { status: 'failed', source, groups: [], error: err.status === 403 ? 'ConnectWise didn’t allow reading agreements. An admin needs to give the API member Inquire on Finance › Agreements.' : 'Couldn’t load services from ConnectWise. Try again in a minute.' };
  }
}

module.exports = { forCompany, group, groupOf, providers };

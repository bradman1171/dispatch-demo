// Agreements (ticket rail): what a client has with Acme, read straight from ConnectWise
// (Finance › Agreements and their additions). Dispatch only shows them; ConnectWise stays the source.
//   { status: 'ok' | 'none' | 'not-linked' | 'failed', source: 'live' | 'sample',
//     agreements: [{ id, name, type, status, active, start, end, coverage: [..], allowance, additions: [{ name, description, qty }], url, onTicket }] }
// Live needs the API member to have Inquire on Finance › Agreements. Sample is made up and labelled.
const cw = require('./connectwise');

const day = (s) => (s ? String(s).slice(0, 10) : null);
const CYCLE = { CalendarWeek: 'a week', CalendarMonth: 'a month', CalendarQuarter: 'a quarter', CalendarYear: 'a year', Contract2Weeks: 'every 2 weeks', Contract4Weeks: 'every 4 weeks', ContractQuarter: 'a quarter', ContractYear: 'a year' };
const ACTIVE = (s) => !s || /^active$/i.test(String(s));

function agreementUrl(id) {
  const host = process.env.CW_WEB_URL || String(process.env.CW_SITE || 'na.myconnectwise.net').replace(/^api-/, '');
  const company = encodeURIComponent(process.env.CW_COMPANY_ID || '');
  return `https://${host}/${process.env.CW_CODEBASE || 'v4_6_release'}/services/system_io/router/openrecord.rails?recordType=AgreementFV&recid=${Number(id)}&companyName=${company}`;
}

function shape(a, additions) {
  const coverage = [a.coverAgreementTime && 'Labor', a.coverAgreementProduct && 'Products', a.coverAgreementExpense && 'Expenses'].filter(Boolean);
  const cycle = CYCLE[a.applicationCycle] || '';
  const units = { Hours: 'hours', Incidents: 'incidents', Amount: 'dollars' }[a.applicationUnits] || String(a.applicationUnits || '').toLowerCase();
  const allowance = a.applicationUnlimitedFlag ? 'Unlimited' : Number(a.applicationLimit) > 0 ? `${Number(a.applicationLimit)} ${units}${cycle ? ` ${cycle}` : ''}`.trim() : null;
  return {
    id: a.id, name: a.name || 'Agreement', type: a.type?.name || '', status: a.agreementStatus || 'Active', active: ACTIVE(a.agreementStatus),
    start: day(a.startDate), end: a.noEndingDateFlag ? null : day(a.endDate), coverage, allowance,
    additions: additions.map((x) => ({ name: x.product?.identifier || x.description || 'Product', description: x.product?.identifier && x.description !== x.product.identifier ? (x.description || '') : '', qty: Number(x.quantity) || null }))
      .sort((p, q) => p.name.localeCompare(q.name)),
  };
}

// Sample: a few believable agreements so the screens work. Some companies have none, to show that state.
const SAMPLE = [
  { id: 9101, name: 'Managed Services – All Inclusive (sample)', type: { name: 'Managed Services' }, agreementStatus: 'Active', startDate: '2025-01-01', noEndingDateFlag: true, coverAgreementTime: true, coverAgreementProduct: false, applicationUnlimitedFlag: true,
    adds: [['Managed Workstation', 22], ['Managed Server', 2], ['Microsoft 365 Business Premium', 18], ['Blackpoint MDR', 22], ['Barracuda Email Protection', 18]] },
  { id: 9102, name: 'Backup & Disaster Recovery (sample)', type: { name: 'BDR' }, agreementStatus: 'Active', startDate: '2025-06-01', endDate: '2027-05-31', coverAgreementTime: true, applicationLimit: 0,
    adds: [['Datto BCDR Siris', 1], ['Offsite Cloud Retention 1yr', 1]] },
  { id: 9103, name: 'Block Hours – 10 hrs (sample)', type: { name: 'Block Time' }, agreementStatus: 'Active', startDate: '2026-07-01', endDate: '2027-06-30', coverAgreementTime: true, applicationLimit: 10, applicationUnits: 'Hours', applicationCycle: 'Contract2Weeks',
    adds: [] },
];
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
function sampleFor(key) {
  const n = hash(key) % 4;
  if (n === 3) return [];
  return SAMPLE.filter((_, i) => i === 0 || (i + n) % 2 === 0).map((a) => ({ ...a, additions: a.adds.map(([name, qty]) => ({ product: { identifier: name }, description: name, quantity: Math.max(1, qty - n * 2) })) }));
}

const providers = {
  sample: async (companyId, name) => sampleFor(companyId || name),
  live: async (companyId) => {
    const list = await cw.getAll('/finance/agreements', {
      conditions: `company/id=${Number(companyId)} and cancelledFlag=false`,
      fields: 'id,name,type,agreementStatus,startDate,endDate,noEndingDateFlag,coverAgreementTime,coverAgreementProduct,coverAgreementExpense,applicationUnits,applicationLimit,applicationCycle,applicationUnlimitedFlag',
      orderBy: 'name',
    });
    // Additions only for the ones still running (fewer calls; expired ones list their name and dates).
    return Promise.all(list.map(async (a) => ({ ...a, additions: ACTIVE(a.agreementStatus) ? await cw.getAll(`/finance/agreements/${a.id}/additions`, { conditions: 'cancelledDate=null', fields: 'id,product,description,quantity' }) : [] })));
  },
};

async function forCompany({ companyId, name, ticketAgreementId } = {}, { provider } = {}) {
  const source = provider || (cw.isConfigured() ? 'live' : 'sample');
  if (!companyId && !(source === 'sample' && name)) return { status: 'not-linked', source, agreements: [] };
  try {
    const raw = await providers[source](companyId, name);
    const agreements = raw.map((a) => ({ ...shape(a, a.additions || []), url: source === 'live' ? agreementUrl(a.id) : null, onTicket: !!ticketAgreementId && Number(ticketAgreementId) === a.id }))
      .sort((p, q) => Number(q.onTicket) - Number(p.onTicket) || Number(q.active) - Number(p.active) || p.name.localeCompare(q.name));
    return { status: agreements.length ? 'ok' : 'none', source, agreements };
  } catch (err) {
    return { status: 'failed', source, agreements: [], error: err.status === 403 ? 'ConnectWise didn’t allow reading agreements. An admin needs to give the API member Inquire on Finance › Agreements.' : 'Couldn’t load agreements from ConnectWise. Try again in a minute.' };
  }
}

module.exports = { forCompany, shape, agreementUrl, providers };

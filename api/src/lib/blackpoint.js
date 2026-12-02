// Blackpoint CompassOne — open alert groups (the SOC's incidents) for every client tenant.
// API: https://api.blackpointcyber.com/v1, header "Authorization: Bearer <token>".
// Alert groups are per tenant (x-tenant-id header), paged with skip/take, status OPEN/RESOLVED.
//
// App setting: BLACKPOINT_API_TOKEN (CompassOne > settings > API tokens; read-only is enough).
// Optional:    BLACKPOINT_BASE_URL (default https://api.blackpointcyber.com/v1)

const BASE = () => (process.env.BLACKPOINT_BASE_URL || 'https://api.blackpointcyber.com/v1').replace(/\/$/, '');

const isConfigured = () => !!process.env.BLACKPOINT_API_TOKEN;

async function get(path, params = {}, tenantId) {
  const url = new URL(BASE() + path);
  Object.entries(params).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const headers = { Authorization: `Bearer ${process.env.BLACKPOINT_API_TOKEN}`, Accept: 'application/json' };
  if (tenantId) headers['x-tenant-id'] = tenantId;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Blackpoint ${res.status} on ${path}`);
  return res.json();
}

async function tenants() {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const body = await get('/tenants', { page, pageSize: 100 });
    const rows = body.data || body.items || [];
    out.push(...rows);
    const totalPages = body.meta?.totalPages;
    if (!rows.length || (totalPages && page >= totalPages) || rows.length < 100) break;
  }
  return out.filter((t) => !t.status || String(t.status).toLowerCase() === 'active');
}

async function openAlertGroups(tenantId) {
  const out = [];
  for (let skip = 0; skip < 1000; skip += 100) {
    const body = await get('/alert-groups', { status: 'OPEN', skip, take: 100, sortByColumn: 'created', sortDirection: 'DESC' }, tenantId);
    const rows = body.data || [];
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

// Run fn over items, a few at a time.
async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const item = items[i++]; out.push(await fn(item)); }
  }));
  return out;
}

function normalize(g, tenant) {
  const types = Array.isArray(g.alertTypes) ? g.alertTypes.filter(Boolean) : [];
  const who = [g.hostname, g.username].filter(Boolean).join(' · ');
  return {
    source: 'Blackpoint',
    id: `bp-${g.id}`,
    tenantId: String(tenant.id || ''),
    client: tenant.name || '',
    title: types.length ? types.join(', ') : (g.type === 'CR' ? 'Cloud response alert' : 'MDR alert'),
    detail: [who, g.alertCount ? `${g.alertCount} alert${g.alertCount === 1 ? '' : 's'}` : '', g.type || ''].filter(Boolean).join(' · '),
    status: 'Open',
    created: g.created || null,
    updated: g.updated || g.created || null,
  };
}

async function loadOpen() {
  const ts = await tenants();
  const errors = [];
  const lists = await pool(ts, 6, async (t) => {
    try { return (await openAlertGroups(t.id)).map((g) => normalize(g, t)); } catch (err) { errors.push(`${t.name}: ${err.message}`); return []; }
  });
  return { incidents: lists.flat(), tenantCount: ts.length, errors };
}

module.exports = { isConfigured, loadOpen };

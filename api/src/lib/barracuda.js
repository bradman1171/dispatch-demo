// Barracuda Email Protection — Incident Response incidents for every connected tenant.
// Token: POST https://login.bts.barracudanetworks.com/token (client_credentials,
//        scope forensics:account:read), Basic auth with Client ID/Secret.
// API:   https://api.barracudanetworks.com/beta
//        GET /accounts/forensics                         -> accounts
//        GET /accounts/{accountId}/forensics/tenants     -> Microsoft 365 / Google tenants
//        GET /accounts/{accountId}/forensics/{tenantId}/incidents?page=&size=
// Barracuda incidents have no open/closed flag, so "open" means remediation isn't
// Completed yet, or continuous remediation is still running.
//
// App settings (Barracuda Token Service > Add application, scope Incident Response read):
//   BARRACUDA_CLIENT_ID, BARRACUDA_CLIENT_SECRET
// Optional: BARRACUDA_REGION = us (default) or uk

const host = () => (String(process.env.BARRACUDA_REGION || 'us').toLowerCase() === 'uk'
  ? { token: 'https://uk.login.bts.barracudanetworks.com/token', api: 'https://uk.api.barracudanetworks.com/beta' }
  : { token: 'https://login.bts.barracudanetworks.com/token', api: 'https://api.barracudanetworks.com/beta' });

let token = null;
const isConfigured = () => !!(process.env.BARRACUDA_CLIENT_ID && process.env.BARRACUDA_CLIENT_SECRET);

async function getToken() {
  if (token && Date.now() < token.expires) return token.value;
  const basic = Buffer.from(`${process.env.BARRACUDA_CLIENT_ID}:${process.env.BARRACUDA_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(host().token, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'forensics:account:read' }),
  });
  if (!res.ok) throw new Error(`Barracuda sign-in failed (${res.status})`);
  const body = await res.json();
  token = { value: body.access_token, expires: Date.now() + ((Number(body.expires_in) || 3600) - 60) * 1000 };
  return token.value;
}

async function get(path, params = {}) {
  const url = new URL(host().api + path);
  Object.entries(params).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await getToken()}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Barracuda ${res.status} on ${path}`);
  return res.json();
}

function isOpen(i, now) {
  const until = i.continuousRemediationUntil ? new Date(i.continuousRemediationUntil).getTime() : 0;
  return String(i.remediationStatus || '').toLowerCase() !== 'completed' || until > now;
}

function normalize(i, tenantName, now, tenantId = '') {
  const sender = i.sender?.displayName || i.sender?.email || '';
  const users = Number(i.distinctRecipientCount) || 0;
  const continuous = i.continuousRemediationUntil && new Date(i.continuousRemediationUntil).getTime() > now;
  return {
    source: 'Barracuda',
    id: `bc-${i.id}`,
    tenantId: String(tenantId || ''),
    client: tenantName,
    title: i.subject ? `Email: ${i.subject}` : sender ? `Email from ${sender}` : 'Email incident',
    detail: [
      sender && i.subject ? `From ${sender}` : '',
      users ? `${users} user${users === 1 ? '' : 's'} received it` : '',
      i.remediatedEmailCount ? `${i.remediatedEmailCount} removed` : '',
      i.incidentDetails?.source ? i.incidentDetails.source.replace(/-/g, ' ') : '',
    ].filter(Boolean).join(' · '),
    status: continuous && String(i.remediationStatus) === 'Completed' ? 'Continuous remediation' : (i.remediationStatus || 'Open'),
    created: i.created || null,
    updated: i.created || null,
  };
}

async function loadOpen(now = Date.now()) {
  const accounts = (await get('/accounts/forensics')).results || [];
  const errors = [];
  const out = [];
  let tenantCount = 0;
  for (const a of accounts) {
    const tenants = (await get(`/accounts/${encodeURIComponent(a.accountId)}/forensics/tenants`)).results || [];
    tenantCount += tenants.length;
    for (const t of tenants) {
      try {
        // Newest first; stop paging once a full page has nothing open (older incidents are done).
        for (let page = 0; page < 10; page++) {
          const body = await get(`/accounts/${encodeURIComponent(a.accountId)}/forensics/${encodeURIComponent(t.tenantId)}/incidents`, { page, size: 50 });
          const rows = body.results || [];
          const open = rows.filter((i) => isOpen(i, now));
          out.push(...open.map((i) => normalize(i, t.tenantName || a.accountName || '', now, t.tenantId)));
          if (!rows.length || page + 1 >= (body.pagesTotal || 1) || !open.length) break;
        }
      } catch (err) { errors.push(`${t.tenantName}: ${err.message}`); }
    }
  }
  return { incidents: out, tenantCount, errors };
}

module.exports = { isConfigured, loadOpen };

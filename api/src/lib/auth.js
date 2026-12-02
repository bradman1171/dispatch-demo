// Reads the signed-in user that Azure Static Web Apps passes to the API
// and checks they belong to an allowed email domain.
//
// ALLOWED_DOMAINS app setting: comma-separated, default "acme.example".

function getUser(request) {
  const header = request.headers.get('x-ms-client-principal');
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function isAllowed(user) {
  if (!user || !user.userDetails) return false;
  // Only Microsoft sign-in (GitHub etc. are also blocked in staticwebapp.config.json).
  if (user.identityProvider && user.identityProvider !== 'aad') return false;
  const domains = (process.env.ALLOWED_DOMAINS || 'acme.example')
    .split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  const email = String(user.userDetails).toLowerCase();
  return domains.some((d) => email.endsWith('@' + d));
}

// Acme's Microsoft Entra tenant only. ENTRA_TENANT_ID = the tenant id (GUID). When it's set, the
// sign-in must carry that tenant id (the "tid" claim, sent when the site uses its own Entra app
// registration — Static Web Apps Standard plan, see docs/GO-LIVE.md). Missing or different = refused.
const TID_CLAIMS = ['tid', 'http://schemas.microsoft.com/identity/claims/tenantid'];
function tenantOf(user) {
  const c = (Array.isArray(user?.claims) ? user.claims : []).find((x) => TID_CLAIMS.includes(String(x.typ || x.type || '').toLowerCase()));
  return c ? String(c.val || c.value || '').toLowerCase() : null;
}
function tenantProblem(user) {
  const want = String(process.env.ENTRA_TENANT_ID || '').trim().toLowerCase();
  if (!want) return null;
  const tid = tenantOf(user);
  if (!tid) return 'Your sign-in didn’t say which Microsoft organization it came from, so it can’t be checked. Sign in with your Acme account.';
  return tid === want ? null : 'Only Acme Microsoft accounts can use Dispatch.';
}

// Running in Azure (not on a developer's machine)?
const inAzure = () => !!(process.env.WEBSITE_INSTANCE_ID || process.env.WEBSITE_SITE_NAME || process.env.WEBSITE_HOSTNAME || process.env.CONTAINER_NAME);

// Local development (func start / swa start without auth) can skip the check.
// Never honored in Azure, so copying local settings into the site can't turn sign-in off.
function authBypass() {
  return process.env.DEV_SKIP_AUTH === 'true' && !inAzure();
}

module.exports = { getUser, isAllowed, authBypass, inAzure, tenantProblem, tenantOf };

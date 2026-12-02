// Public demo mode — ON unless DEMO_MODE=false.
//
// In demo mode anyone can open Dispatch without signing in. Every visitor is the sample technician
// (DEMO_USER_EMAIL, default dblackholt@acme.example) with Technician + Admin, and every screen runs on the
// built-in sample data. All integration keys are removed from the environment when the API starts,
// so a demo deployment can never reach ConnectWise, Blackpoint, Barracuda, SmileBack, Hudu, Teams,
// Anthropic or a database, even if someone sets those keys by mistake. Changes made in the demo
// live in memory only and disappear when the API restarts.
//
// Set DEMO_MODE=false (and the keys in README › Configuration) to run it for real behind Microsoft sign-in.

const on = () => String(process.env.DEMO_MODE ?? 'true').trim().toLowerCase() !== 'false';
const email = () => String(process.env.DEMO_USER_EMAIL || 'dblackholt@acme.example').trim().toLowerCase();
const principal = () => ({ identityProvider: 'aad', userDetails: email(), userId: 'demo', userRoles: ['anonymous', 'authenticated'], claims: [] });

const INTEGRATION_KEYS = [
  'CW_SITE', 'CW_COMPANY_ID', 'CW_PUBLIC_KEY', 'CW_PRIVATE_KEY', 'CW_CLIENT_ID', 'CW_WEB_URL', 'CW_CODEBASE',
  'BLACKPOINT_API_TOKEN', 'BLACKPOINT_BASE_URL', 'BARRACUDA_CLIENT_ID', 'BARRACUDA_CLIENT_SECRET',
  'SMILEBACK_USERNAME', 'SMILEBACK_PASSWORD', 'SMILEBACK_CLIENT_ID', 'SMILEBACK_CLIENT_SECRET',
  'HUDU_URL', 'HUDU_API_KEY', 'TEAMS_TENANT_ID', 'TEAMS_CLIENT_ID', 'TEAMS_CLIENT_SECRET', 'TEAMS_WATCH_EMAILS',
  'AZURE_TENANT_ID', 'ENTRA_TENANT_ID', 'ANTHROPIC_API_KEY', 'DISPATCH_DB', 'GAUGES_STORAGE',
  'AZURE_STORAGE_CONNECTION_STRING', 'ADMIN_EMAILS',
];

// Called once when the API loads (lib/guard.js requires this first).
function prepare() {
  if (!on()) return;
  for (const k of INTEGRATION_KEYS) delete process.env[k];
  process.env.DEV_SAMPLE_INCIDENTS = 'true';
  process.env.ALLOWED_DOMAINS = email().split('@')[1];
  process.env.DOMAIN_ACCESS = 'on';
  if (process.env.ALLOW_TICKET_UPDATES === 'false') delete process.env.ALLOW_TICKET_UPDATES;
}

module.exports = { on, email, principal, prepare };

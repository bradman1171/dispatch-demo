// Test harness: loads the real Azure Functions handlers without the Functions host, and fakes
// ConnectWise with a scripted fetch. No extra dependencies: runs with `node --test` (Node 20+).
const path = require('node:path');
const Module = require('node:module');

const SRC = path.join(__dirname, '..', 'src');
const ENV_KEYS = ['CW_SITE', 'CW_COMPANY_ID', 'CW_PUBLIC_KEY', 'CW_PRIVATE_KEY', 'CW_CLIENT_ID', 'ALLOW_TICKET_UPDATES', 'WRITE_FEATURES',
  'PRIVATE_BOARDS', 'ENTRA_TENANT_ID', 'DEV_SKIP_AUTH', 'DEV_USER_EMAIL', 'OPEN_ACCESS', 'ADMIN_EMAILS', 'DISPATCH_DB', 'GAUGES_STORAGE',
  'AZURE_STORAGE_CONNECTION_STRING', 'CW_TIMEOUT_MS', 'CW_MAX_RETRIES', 'CW_PAGE_SIZE', 'CW_RETRY_BASE_MS', 'DEV_SAMPLE_INCIDENTS', 'ALLOWED_DOMAINS', 'INVITE_HOURS', 'DOMAIN_ACCESS', 'DEMO_MODE', 'DEMO_USER_EMAIL'];

// Fresh copy of the API (all module state reset) with this environment.
function loadApp(env = {}) {
  for (const k of ENV_KEYS) delete process.env[k];
  // Tests check the invite-only list (how it works once the database is connected) unless they turn
  // the temporary Acme-domain access on themselves.
  Object.assign(process.env, { CW_RETRY_BASE_MS: '1', DOMAIN_ACCESS: 'off', DEMO_MODE: 'false', ...env });
  for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k];
  const routes = [];
  const orig = Module._load;
  Module._load = function (r, ...a) { if (r === '@azure/functions') return { app: { http: (n, o) => routes.push({ n, ...o }) } }; return orig.call(this, r, ...a); };
  try { for (const f of require('node:fs').readdirSync(path.join(SRC, 'functions'))) require(path.join(SRC, 'functions', f)); }
  finally { Module._load = orig; }

  const match = (tpl, p) => {
    const t = tpl.split('/'), s = p.split('/'), params = {};
    if (s.length > t.length || s.length < t.filter((x) => !x.endsWith('?}')).length) return null;
    for (let i = 0; i < t.length; i++) {
      const m = /^\{(\w+)\??\}$/.exec(t[i]);
      if (m) { if (s[i] != null) params[m[1]] = decodeURIComponent(s[i]); } else if (t[i] !== s[i]) return null;
    }
    return params;
  };
  const logs = [];
  const context = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: (m) => logs.push(String(m?.message || m)) };

  // call('POST', 'tickets/1/notes', { body, user, headers })
  async function call(method, url, { body, user, headers = {}, query } = {}) {
    const u = new URL(url, 'http://x/');
    const p = u.pathname.replace(/^\//, '');
    if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    const h = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), 'sec-fetch-site': 'same-origin', ...headers };
    if (user !== undefined && user !== null) h['x-ms-client-principal'] = Buffer.from(JSON.stringify(typeof user === 'string' ? principal(user) : user)).toString('base64');
    for (const r of routes) {
      if (!r.methods.includes(method)) continue;
      const params = match(r.route, p); if (!params) continue;
      const hm = new Map(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
      const req = { method, query: u.searchParams, params, headers: { get: (k) => hm.get(k.toLowerCase()) ?? null }, json: async () => (body === undefined ? {} : JSON.parse(JSON.stringify(body))) };
      const out = await r.handler(req, context);
      return { status: out.status || 200, body: out.jsonBody, headers: out.headers || {} };
    }
    throw new Error(`no route for ${method} ${url}`);
  }
  const lib = (name) => require(path.join(SRC, 'lib', name));
  return { call, lib, logs, routes };
}

function principal(email, { provider = 'aad', tid } = {}) {
  return { identityProvider: provider, userDetails: email, userId: 'u1', userRoles: ['authenticated'], claims: tid ? [{ typ: 'tid', val: tid }] : [] };
}

const LIVE = { CW_SITE: 'cw.test', CW_COMPANY_ID: 'acme', CW_PUBLIC_KEY: 'pub', CW_PRIVATE_KEY: 'SECRET-PRIVATE-KEY', CW_CLIENT_ID: 'client' };

// Scripted ConnectWise. routes: [{ method, path: RegExp, reply: (ctx) => ({ status, json, headers, delay, abort }) }]
// ctx = { url, method, body, n (how many times this route was hit, from 1) }. Unmatched calls get 404.
function cwMock(routes) {
  const calls = [];
  const counts = new Map();
  const orig = global.fetch;
  global.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    const p = url.pathname.replace(/^\/v4_6_release\/apis\/3\.0/, '');
    calls.push({ method, path: p, query: Object.fromEntries(url.searchParams), body, headers: init.headers });
    const r = routes.find((x) => (x.method || 'GET') === method && x.path.test(p));
    if (!r) return new Response(JSON.stringify({ message: 'not found' }), { status: 404 });
    const n = (counts.get(r) || 0) + 1; counts.set(r, n);
    const out = (typeof r.reply === 'function' ? await r.reply({ url, method, body, n, path: p }) : r.reply) || {};
    if (out.hang) {
      return new Promise((_, rej) => { init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
    }
    if (out.delay) await new Promise((res) => setTimeout(res, out.delay));
    return new Response(out.json === undefined ? '' : JSON.stringify(out.json), { status: out.status || 200, headers: out.headers || {} });
  };
  return { calls, restore: () => { global.fetch = orig; }, count: (method, re) => calls.filter((c) => c.method === method && re.test(c.path)).length };
}

module.exports = { loadApp, principal, cwMock, LIVE };

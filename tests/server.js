// Local server: serves src/ and runs the real Azure Functions handlers on sample data.
//   node tests/server.js          UI-test mode (sign-in simulated with the as=<email> cookie)
//   node tests/server.js --demo   public demo mode (no sign-in; see api/src/lib/demo.js)
// PORT=<n> changes the port (default 8099).
const http = require('http'), fs = require('fs'), path = require('path'), Module = require('module');
const ROOT = require('path').resolve(__dirname, '..'), routes = [];
const orig = Module._load;
Module._load = function (r, ...a) { if (r === '@azure/functions') return { app: { http: (n, o) => routes.push({ n, ...o }) } }; return orig.call(this, r, ...a); };
// Signed-in user: cookie as=<email> (default dblackholt@acme.example); as=none = signed out. Sent the way Azure does.
process.env.DEV_SKIP_AUTH = 'false';
process.env.DEMO_MODE = process.argv.includes('--demo') ? 'true' : (process.env.DEMO_MODE || 'false');
const whoOf = (req) => { const m = /(?:^|;\s*)as=([^;]+)/.exec(req.headers.cookie || ''); const v = m ? decodeURIComponent(m[1]) : 'dblackholt@acme.example'; return v === 'none' ? null : v; };
for (const f of fs.readdirSync(ROOT + '/api/src/functions')) require(ROOT + '/api/src/functions/' + f);
const match = (tpl, p) => {
  const t = tpl.split('/'), s = p.split('/'), params = {};
  if (s.length > t.length || s.length < t.filter((x) => !x.endsWith('?}')).length) return null;
  for (let i = 0; i < t.length; i++) {
    const m = /^\{(\w+)\??\}$/.exec(t[i]);
    if (m) { if (s[i] != null) params[m[1]] = decodeURIComponent(s[i]); } else if (t[i] !== s[i]) return null;
  }
  return params;
};
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const who = whoOf(req);
  if (u.pathname === '/.auth/me') { res.end(JSON.stringify({ clientPrincipal: who && process.env.DEMO_MODE !== 'true' ? { userDetails: who, identityProvider: 'aad' } : null })); return; } // demo: no sign-in, like the hosted site
  if (u.pathname.startsWith('/.auth/')) { res.writeHead(302, { Location: u.searchParams.get('post_login_redirect_uri') || u.searchParams.get('post_logout_redirect_uri') || '/' }); res.end(); return; }
  if (/^\/invite\/[\w-]+\/?$/.test(u.pathname)) u.pathname = '/invite.html';
  if (u.pathname.startsWith('/api/')) {
    const p = u.pathname.slice(5);
    let body = ''; for await (const c of req) body += c;
    for (const r of routes) {
      if (!r.methods.includes(req.method)) continue;
      const params = match(r.route, p); if (!params) continue;
      const hdr = { ...req.headers, 'sec-fetch-site': req.headers['sec-fetch-site'] || 'same-origin' };
      if (who) hdr['x-ms-client-principal'] = Buffer.from(JSON.stringify({ identityProvider: 'aad', userDetails: who, userRoles: ['authenticated'] })).toString('base64');
      const headers = new Map(Object.entries(hdr)); headers.get = (k) => hdr[k.toLowerCase()];
      const out = await r.handler({ method: req.method, query: u.searchParams, params, headers, json: async () => JSON.parse(body || '{}') }, { log() {}, error: console.error, warn() {} });
      if (out.body !== undefined) { res.writeHead(out.status || 200, out.headers || {}); res.end(out.body); return; }
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out.jsonBody ?? null)); return;
    }
    res.writeHead(404); res.end('{}'); return;
  }
  const f = path.join(ROOT, 'src', u.pathname === '/' ? 'index.html' : u.pathname);
  if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': ({ '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }[path.extname(f)] || 'application/octet-stream') });
  res.end(fs.readFileSync(f));
}).listen(Number(process.env.PORT) || 8099, () => console.log(process.env.DEMO_MODE === 'true' ? `Dispatch demo running at http://localhost:${Number(process.env.PORT) || 8099}` : 'up'));

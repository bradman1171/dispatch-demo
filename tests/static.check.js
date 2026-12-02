// Page checks that need no browser. Run: node tests/static.check.js
// 1. Every script and stylesheet the page loads carries ?v=<version>, because those files are cached for a year.
// 2. Every long-cached route in staticwebapp.config.json is a file the page loads with ?v=, or a font.
const fs = require('node:fs');
const path = require('node:path');
const SRC = path.join(__dirname, '..', 'src');
const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const cfg = JSON.parse(fs.readFileSync(path.join(SRC, 'staticwebapp.config.json'), 'utf8'));
const fail = [];
const refs = [...html.matchAll(/<(?:script[^>]*\ssrc|link[^>]*rel="stylesheet"[^>]*\shref)="([^"]+)"/g)].map((m) => m[1]);
for (const r of refs) if (!/\?v=\d+$/.test(r)) fail.push(`${r} is loaded without ?v=<version>`);
const versions = new Set(refs.map((r) => r.split('?v=')[1]));
if (versions.size > 1) fail.push(`assets use different versions: ${[...versions].join(', ')}`);
for (const r of cfg.routes) {
  const cc = r.headers?.['Cache-Control'] || '';
  if (!/immutable|max-age=[1-9]/.test(cc)) continue;
  if (r.route === '/fonts/*') continue;
  if (!refs.some((x) => x.split('?')[0].replace(/^\//, '') === r.route.replace(/^\//, ''))) fail.push(`${r.route} is cached long but the page does not load it with ?v=`);
  if (!(r.allowedRoles || []).includes('authenticated')) fail.push(`${r.route} must stay behind sign-in`);
}
for (const m of html.matchAll(/<script[^>]*src="([^"?]+)/g)) if (!fs.existsSync(path.join(SRC, m[1].replace(/^\//, '')))) fail.push(`${m[1]} does not exist`);
if (fail.length) { console.error(fail.join('\n')); process.exit(1); }
console.log(`ok: ${refs.length} versioned assets (v${[...versions][0]})`);

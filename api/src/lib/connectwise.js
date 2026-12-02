// ConnectWise PSA (Manage) REST client. Every ConnectWise call in the API goes through here.
// Docs: https://developer.connectwise.com/Products/ConnectWise_PSA/REST
//
// Required app settings (Azure Static Web App > Settings > Environment variables):
//   CW_SITE         API host, e.g. api-na.myconnectwise.net (cloud) or your on-prem host
//   CW_COMPANY_ID   the company ID you log in to ConnectWise with
//   CW_PUBLIC_KEY   API member public key
//   CW_PRIVATE_KEY  API member private key
//   CW_CLIENT_ID    clientId GUID from developer.connectwise.com
// Optional:
//   CW_CODEBASE        default "v4_6_release"
//   CW_WEB_URL         host staff use in the browser (for "Open in ConnectWise" links)
//   CW_TIMEOUT_MS      per request, default 20000
//   CW_MAX_RETRIES     retries for reads (and for writes ConnectWise rejected with 429), default 3
//   CW_MAX_CONCURRENCY ConnectWise calls in flight at once per API instance, default 6
//   CW_PAGE_SIZE       rows per page for list reads, default 1000 (ConnectWise's maximum)
//
// Reliability rules
//   - Reads (GET) are retried on timeouts, network errors, 429 and 502/503/504, with exponential
//     backoff plus jitter (Retry-After is honoured), at most CW_MAX_RETRIES times.
//   - Writes (POST/PATCH/PUT/DELETE) are retried ONLY on 429 (ConnectWise refused the request, so
//     nothing was saved). A write that times out or loses its connection is NOT retried: it may
//     have saved. It fails with code "outcome-unknown" so the user checks before saving again.
//   - Every error is a CwError { status, code, retryable } with a short message that never contains
//     credentials or the request body. ConnectWise's own validation message is kept (trimmed).
//   - Partly configured (some CW_* settings missing) is an error, never a silent switch to sample data.
const quality = require('./quality');

const REQUIRED = ['CW_SITE', 'CW_COMPANY_ID', 'CW_PUBLIC_KEY', 'CW_PRIVATE_KEY', 'CW_CLIENT_ID'];
const missing = () => REQUIRED.filter((k) => !process.env[k]);
// "Configured" = any ConnectWise setting is present: from then on the API runs live and a missing
// piece is an error (see assertConfig), so production can never fall back to sample data.
function isConfigured() { return missing().length < REQUIRED.length; }
function configState() { const m = missing(); return m.length === 0 ? 'configured' : m.length === REQUIRED.length ? 'none' : 'partial'; }

class CwError extends Error {
  constructor(message, { status = 502, code = 'http', retryable = false, method, path } = {}) {
    super(message);
    this.name = 'CwError'; this.status = status; this.code = code; this.retryable = retryable; this.method = method; this.path = path;
  }
}
function assertConfig() {
  const m = missing();
  if (m.length) throw new CwError(`ConnectWise is only partly set up (missing ${m.join(', ')}). Ask an admin to finish the Azure settings.`, { status: 503, code: 'config' });
}

const num = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };
const codebase = () => process.env.CW_CODEBASE || 'v4_6_release';
const baseUrl = () => `https://${process.env.CW_SITE}/${codebase()}/apis/3.0`;

function ticketUrl(id) {
  const host = process.env.CW_WEB_URL || String(process.env.CW_SITE || 'na.myconnectwise.net').replace(/^api-/, '');
  const company = encodeURIComponent(process.env.CW_COMPANY_ID || '');
  return `https://${host}/${codebase()}/services/system_io/Service/fv_sr100_request.rails?service_recid=${id}&companyName=${company}`;
}

function headers(extra = {}) {
  const user = `${process.env.CW_COMPANY_ID}+${process.env.CW_PUBLIC_KEY}`;
  const token = Buffer.from(`${user}:${process.env.CW_PRIVATE_KEY}`).toString('base64');
  return {
    Authorization: `Basic ${token}`,
    clientId: process.env.CW_CLIENT_ID,
    Accept: 'application/vnd.connectwise.com+json; version=2022.1',
    ...extra,
  };
}

// ---- concurrency limit (keeps one busy page from tripping ConnectWise's rate limit) ----
let active = 0; const waiting = [];
async function slot() {
  const max = Math.max(1, num('CW_MAX_CONCURRENCY', 6));
  if (active < max) { active++; return; }
  await new Promise((r) => waiting.push(r));
  active++;
}
function release() { active--; const next = waiting.shift(); if (next) next(); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function backoff(attempt, retryAfter) {
  if (retryAfter != null) return Math.min(retryAfter, 30000);
  const base = num('CW_RETRY_BASE_MS', 500);
  return Math.min(base * 2 ** attempt, 8000) * (0.75 + Math.random() * 0.5);
}
function retryAfterMs(res) {
  const h = res.headers?.get?.('retry-after');
  if (!h) return null;
  const s = Number(h);
  if (Number.isFinite(s)) return s * 1000;
  const d = Date.parse(h);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}

// ConnectWise error bodies: { code, message, errors: [{ message, field }] }. Keep only the messages.
async function cwMessage(res) {
  let text = '';
  try { text = await res.text(); } catch { return ''; }
  try {
    const j = JSON.parse(text);
    const parts = [j.message, ...(Array.isArray(j.errors) ? j.errors.map((e) => e.message) : [])].filter(Boolean);
    return parts.join(' · ').replace(/\s+/g, ' ').slice(0, 200);
  } catch { return ''; }
}

const READ = new Set(['GET', 'HEAD']);
const RETRY_STATUS = new Set([429, 502, 503, 504]);

async function request(method, path, { params = {}, body, form, timeoutMs, accept } = {}) {
  assertConfig();
  const url = new URL(baseUrl() + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const isRead = READ.has(method);
  const maxRetries = num('CW_MAX_RETRIES', 3);
  const timeout = timeoutMs || num('CW_TIMEOUT_MS', 20000);
  const label = `${method} ${path}`;
  for (let attempt = 0; ; attempt++) {
    await slot();
    let res, err;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    try {
      res = await fetch(url, {
        method,
        headers: headers({ ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(accept ? { Accept: accept } : {}) }),
        body: form || (body !== undefined ? JSON.stringify(body) : undefined),
        signal: ac.signal,
      });
    } catch (e) { err = e; } finally { clearTimeout(timer); release(); }

    if (err) {
      const timedOut = err.name === 'AbortError';
      // A write that didn't come back may still have saved: never retry it.
      if (!isRead) throw new CwError(`ConnectWise didn’t answer ${timedOut ? 'in time' : '(connection lost)'}. It may or may not have saved, so check the ticket before trying again.`, { status: 504, code: 'outcome-unknown', method, path });
      if (attempt < maxRetries) { await sleep(backoff(attempt)); continue; }
      throw new CwError(`ConnectWise ${timedOut ? 'timed out' : 'couldn’t be reached'} (${label})`, { status: 504, code: timedOut ? 'timeout' : 'network', retryable: true, method, path });
    }
    if (res.ok) {
      if (accept === '*/*') return res;
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
    // 429 = refused, nothing saved: safe to retry reads and writes. 5xx gateway errors: reads only.
    const retry = res.status === 429 || (isRead && RETRY_STATUS.has(res.status));
    if (retry && attempt < maxRetries) { await sleep(backoff(attempt, retryAfterMs(res))); continue; }
    const msg = await cwMessage(res);
    const code = res.status === 429 ? 'rate-limited' : res.status === 404 ? 'not-found' : res.status === 401 || res.status === 403 ? 'denied' : 'http';
    const human = res.status === 429 ? 'ConnectWise is busy (rate limit). Try again in a minute.'
      : res.status === 401 ? 'ConnectWise rejected the API keys.'
      : res.status === 403 ? `The ConnectWise API member isn’t allowed to do this (${label}).`
      : `ConnectWise ${res.status} on ${label}${msg ? `: ${msg}` : ''}`;
    throw new CwError(human, { status: res.status === 404 ? 404 : res.status === 400 ? 400 : res.status === 409 ? 409 : 502, code, retryable: retry, method, path });
  }
}

const get = (path, params) => request('GET', path, { params });
const post = (path, body) => request('POST', path, { body });
const patch = (path, ops) => request('PATCH', path, { body: ops });
const del = (path) => request('DELETE', path);

// Every page of a list endpoint. Stops at maxPages and records that the list was cut off
// (quality "partial") instead of silently returning a short list.
async function getAll(path, params = {}, maxPages = 20) {
  const size = Math.min(1000, Math.max(1, num('CW_PAGE_SIZE', 1000)));
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const rows = await get(path, { ...params, page, pageSize: size });
    if (!Array.isArray(rows)) break;
    out.push(...rows);
    if (rows.length < size) return out;
  }
  quality.note('truncated', `${path} (first ${out.length} rows)`);
  return out;
}

// Upload a file (multipart form), e.g. POST /system/documents. Not retried except on 429.
async function upload(path, fields, file) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append('file', new Blob([file.data], { type: file.type }), file.name);
  return request('POST', path, { form });
}
// Download a file's bytes, e.g. GET /system/documents/{id}/download.
async function download(path) {
  const res = await request('GET', path, { accept: '*/*' });
  return { data: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || 'application/octet-stream' };
}

module.exports = { isConfigured, configState, assertConfig, CwError, get, post, patch, del, getAll, ticketUrl, upload, download, request };

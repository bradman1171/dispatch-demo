(() => {
  const REFRESH_MS = 2 * 60 * 1000;
  const PAGE = 50;
  const MAX_BARS = 10;
  const $ = (id) => document.getElementById(id);
  const tip = $('tooltip');

  const state = {
    data: null,
    queue: '',                       // '' = the org default from queues.json
    pod: '',                          // '' = all pods
    filters: {},                      // { tech, age, flag, status, company }
    search: '',
    sort: 'due',
    limit: PAGE,
    listView: '',           // 'next' | 'all' | 'late' | 'today' | 'unassigned' | 'idle'
    openId: null,
    team: null,
    view: 'queue',          // 'queue' or 'mytime'
  };

  const FOLLOW_UP = 'needs follow-up - previously waiting';
  const FLAGS = {
    // Same rule as the colors: past the ConnectWise resolution goal and not paused.
    pastDue: { label: 'Past SLA', test: (t) => !t.sla?.paused && t.minsToResolve != null && t.minsToResolve < 0 },
    today: { label: 'Resolve Today', test: (t) => t.resolveBy && t.resolveBy <= state.data.endOfToday },
    followUp: { label: 'Follow Up', test: (t) => t.status.toLowerCase() === FOLLOW_UP },
    idle: { label: 'Untouched 3+ Days', test: (t) => t.idleDays >= 3 },
    unassigned: { label: 'Unassigned', test: (t) => t.tech === 'Unassigned' },
  };
  const FIELD_LABEL = { tech: 'Tech', age: 'Age', flag: 'Show', status: 'Status', company: 'Company' };
  const STATUS_WORD = { good: 'On Track', warning: 'Watch', serious: 'Late', critical: 'Overdue' };

  // ---------- helpers ----------
  // ---------- preferences: saved to your profile in the database (per signed-in person) ----------
  // Every change is saved right away. If the database isn't connected, they fall back to this browser.
  const PREFS = { data: {}, mode: 'loading', pending: {}, timer: null, failed: false };
  function lsGet(k) { const v = PREFS.data[k]; return v == null ? null : v; }
  // Backup of my preferences in this browser, for when the server copy is lost (no database yet).
  const PB_KEY = 'dispatch.prefsBackup';
  function backupPrefs() { try { localStorage.setItem(PB_KEY, JSON.stringify({ data: PREFS.data, at: new Date().toISOString() })); } catch { /* ignore */ } }
  function readBackup() { try { return JSON.parse(localStorage.getItem(PB_KEY) || 'null'); } catch { return null; } }
  function prefsQueue(k, v) {
    if (PREFS.mode === 'remote' && PREFS.storage === 'memory') backupPrefs();
    if (PREFS.mode !== 'remote') { try { if (v == null) localStorage.removeItem('gauges.' + k); else localStorage.setItem('gauges.' + k, v); } catch { /* ignore */ } return; }
    PREFS.pending[k] = v;
    clearTimeout(PREFS.timer);
    PREFS.timer = setTimeout(prefsFlush, 300);
  }
  async function prefsFlush() {
    const changes = PREFS.pending; PREFS.pending = {};
    if (!Object.keys(changes).length) return;
    try {
      const r = await fetch('/api/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      if (PREFS.failed) { PREFS.failed = false; renderPrefsNote(); }
    } catch (err) {
      PREFS.pending = { ...changes, ...PREFS.pending };
      if (!PREFS.failed) { PREFS.failed = true; toast('Couldn’t save your preferences yet: ' + err.message + ' · retrying', true); renderPrefsNote(); }
      clearTimeout(PREFS.timer); PREFS.timer = setTimeout(prefsFlush, 15000);
    }
  }
  function localPrefs() {
    const out = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('gauges.')) out[k.slice(7)] = localStorage.getItem(k); } } catch { /* ignore */ }
    return out;
  }
  async function loadPrefs() {
    try {
      const r = await fetch('/api/prefs');
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(body.error || r.statusText), { none: body.storage === 'none' });
      PREFS.mode = 'remote';
      PREFS.storage = body.storage;
      PREFS.data = body.prefs || {};
      // The server lost my preferences (it restarted, no database yet), or this browser has newer
      // ones: put this browser's backup back.
      const bk = readBackup();
      if (PREFS.storage === 'memory' && bk?.data && Object.keys(bk.data).length
        && (!Object.keys(PREFS.data).length || (body.updatedAt && new Date(bk.at) > new Date(body.updatedAt)))
        && JSON.stringify(bk.data) !== JSON.stringify(PREFS.data)) {
        const changes = { ...Object.fromEntries(Object.keys(PREFS.data).map((k) => [k, null])), ...bk.data };
        PREFS.data = { ...bk.data };
        await fetch('/api/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }) }).catch(() => {});
      }
      if (PREFS.storage === 'memory') backupPrefs();
      // First visit with the database: bring over what this browser had saved, once.
      const old = localPrefs();
      if (!Object.keys(PREFS.data).length && Object.keys(old).length) {
        Object.entries(old).forEach(([k, v]) => lsSet(k, v));
        prefsFlush();
      }
      try { Object.keys(old).filter((k) => k !== 'theme').forEach((k) => localStorage.removeItem('gauges.' + k)); } catch { /* ignore */ }
    } catch (err) {
      PREFS.mode = 'local'; PREFS.data = localPrefs(); PREFS.error = err.message;
    }
    renderPrefsNote();
  }
  // Pick up changes made on another computer when you come back to this one.
  async function syncPrefs() {
    if (PREFS.mode !== 'remote' || Object.keys(PREFS.pending).length) return;
    try {
      const r = await fetch('/api/prefs'); if (!r.ok) return;
      const body = await r.json();
      if (body.storage === 'memory' && !Object.keys(body.prefs || {}).length && Object.keys(PREFS.data).length) { await loadPrefs(); applyPrefsToState(); renderAll(); return; } // server restarted
      if (JSON.stringify(body.prefs || {}) === JSON.stringify(PREFS.data)) return;
      PREFS.data = body.prefs || {};
      if (PREFS.storage === 'memory') backupPrefs();
      applyPrefsToState();
      renderAll();
    } catch { /* try again later */ }
  }
  function renderPrefsNote() {
    const el = document.getElementById('prefsNote');
    if (!el) return;
    el.textContent = PREFS.mode === 'remote'
      ? (PREFS.failed ? 'Preferences: not saved yet, retrying…' : (PREFS.storage === 'memory' ? 'Preferences shared between your phone and computer · kept for now, saved for good once the database is connected' : 'Preferences saved to your profile · same on your phone and computer'))
      : 'Preferences saved in this browser only (database not connected)';
    el.classList.toggle('warn', PREFS.mode !== 'remote' || PREFS.failed);
  }
  function lsSet(k, v) { PREFS.data[k] = String(v); prefsQueue(k, String(v)); }
  function lsDel(k) { delete PREFS.data[k]; prefsQueue(k, null); }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n).toLocaleString();
  const days = (n) => (n < 1 ? 'today' : n === 1 ? '1 day' : `${fmt(n)} days`);
  const ageStatus = (d) => (d < 3 ? 'good' : d < 7 ? 'warning' : d < 14 ? 'serious' : 'critical');
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const shortPriority = (p) => p.replace(/^Priority\s*(\d+)\s*-\s*/i, 'P$1 ').replace(/\(\s*/g, '(').trim();

  // Same color bands as BrightGauge "Overdue in (Min)".
  // BrightGauge OPEN NEXT "Overdue in (Min)" colors: below 0 yellow (past due), 0 purple,
  // 1–60 red, 61–180 orange, 181–1020 green, over 1020 blue. Driven by minutes to the
  // ConnectWise resolution goal.
  function dueBand(m) {
    if (m == null) return { cls: 'none', word: 'No SLA' };
    if (m < 0) return { cls: 'past', word: 'Past due' };
    if (m === 0) return { cls: 'zero', word: 'Due now' };
    if (m <= 60) return { cls: '60', word: 'Due within 1 hr' };
    if (m <= 180) return { cls: '180', word: 'Due in 1–3 hrs' };
    if (m <= 1020) return { cls: '1020', word: 'Due in 3–17 hrs' };
    return { cls: 'far', word: 'Due later' };
  }
  function dueText(m) {
    if (m == null) return '—';
    const a = Math.abs(m);
    const d = Math.floor(a / 1440), h = Math.floor((a % 1440) / 60), mm = a % 60;
    const s = d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
    return m < 0 ? `${s} late` : s;
  }
  // ConnectWise SLA: paused while the ticket is waiting (the clock doesn't run).
  const pausedCell = '<span class="due paused" title="SLA paused while the ticket is waiting"><span class="dot due-paused" aria-hidden="true"></span>Paused</span>';
  function dueCell(t) {
    if (t.sla?.paused) return pausedCell;
    const b = dueBand(t.minsToResolve);
    return `<span class="due ${t.minsToResolve < 0 ? 'due-text-past' : ''}" title="${esc(b.word)}"><span class="dot due-${b.cls}" aria-hidden="true"></span>${esc(dueText(t.minsToResolve))}</span>`;
  }
  // Current ConnectWise SLA step (Respond -> Plan -> Resolve) and time left on it.
  function slaCell(t) {
    const s = t.sla;
    if (!s || !s.stage) return '<span class="muted">—</span>';
    if (s.paused) return `<span class="sla-step" title="${esc(s.stage)} step · SLA paused while waiting"><span class="stage">${esc(s.stage)}</span>${pausedCell}</span>`;
    const m = t.minsToResolve; // color + time = minutes to resolution goal (BrightGauge rule); same value the sort uses
    if (m == null) return stageCell(t);
    const b = dueBand(m);
    const stepLate = s.stage !== 'Resolve' && s.mins != null && s.mins < 0;
    const tip = `${s.stage} step${stepLate ? ` (was due ${when(s.due)})` : ` due ${when(s.due)}`} · ${b.word} for resolution${s.source === 'estimate' ? ' (estimated)' : ''}`;
    return `<span class="sla-step" title="${esc(tip)}"><span class="stage${stepLate ? ' late' : ''}">${esc(s.stage)}</span><span class="due ${m < 0 ? 'due-text-past' : ''}"><span class="dot due-${b.cls}" aria-hidden="true"></span>${esc(dueText(m))}</span></span>`;
  }
  // Only past-due tickets get a row highlight (yellow); other SLA colors stay on the dot and time.
  const slaRow = (t) => (!t.sla?.paused && t.minsToResolve != null && t.minsToResolve < 0 ? 'sla-row sla-past' : '');
  function stageCell(t) {
    const s = t.sla;
    if (!s || !s.stage) return '<span class="muted">—</span>';
    const late = s.stage !== 'Resolve' && !s.paused && s.mins != null && s.mins < 0;
    return `<span class="sla-step" title="${esc(s.stage)} step ${s.paused ? '· paused while waiting' : `due ${esc(when(s.due))}`}"><span class="stage${late ? ' late' : ''}">${esc(s.stage)}</span>${s.paused ? '<span class="muted">paused</span>' : ''}</span>`;
  }
  function podChip(t) {
    if (!t.podCode) return '<span class="pod-chip"><span class="sw pod-0"></span>—</span>';
    return `<span class="pod-chip"><span class="sw pod-${t.podCode}" aria-hidden="true"></span>${esc(t.pod)}</span>`;
  }

  const apiBase = '/api';
  // ---------- Expired sign-in ----------
  // Only ONE sign-in may start: several at once (every refresh timer firing when you come back to
  // the tab) overwrite each other's sign-in check and Azure answers with a bare 401 page.
  let signingIn = false;
  function goSignIn() {
    if (signingIn) return;
    signingIn = true;
    const KEY = 'dispatch.signinAt';
    let last = 0; try { last = Number(sessionStorage.getItem(KEY)) || 0; } catch { /* ignore */ }
    const url = '/.auth/login/aad?post_login_redirect_uri=' + encodeURIComponent(location.pathname + location.hash);
    // Just tried and came straight back signed out: don't loop, offer a button instead.
    if (Date.now() - last < 20000) { showSignInBar(url); return; }
    try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ }
    location.replace(url);
  }
  function showSignInBar(url) {
    if (document.getElementById('signinBar')) return;
    const bar = document.createElement('div');
    bar.id = 'signinBar'; bar.className = 'signin-bar'; bar.setAttribute('role', 'alert');
    bar.innerHTML = '<span>Your sign-in expired.</span><a class="btn primary" href="' + url + '">Sign In Again</a>';
    bar.querySelector('a').addEventListener('click', () => { try { sessionStorage.setItem('dispatch.signinAt', String(Date.now())); } catch { /* ignore */ } });
    (document.querySelector('.viz-root') || document.body).appendChild(bar);
  }
  // Coming back after a while: check the sign-in once before the refresh timers run.
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt || Date.now() - hiddenAt < 10 * 60000 || signingIn) return;
    try {
      const r = await fetch('/.auth/me', { cache: 'no-store', redirect: 'manual' });
      const me = r.ok ? await r.json().catch(() => null) : null;
      if (!me?.clientPrincipal) goSignIn();
    } catch { /* offline: the next refresh will tell */ }
  });

  // opts.idem: an Idempotency-Key (one per draft submit) so a double-click or retry can't save twice.
  // Errors carry .status, .code and .body (e.g. schedule conflicts, partial Start next results).
  async function api(path, opts = {}) {
    if (stopped) throw Object.assign(new Error('Access denied'), { status: 403, code: 'stopped' });
    if (signingIn) throw Object.assign(new Error('Signing in…'), { code: 'signing-in' });
    const { idem, ...rest } = opts;
    const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(idem ? { 'Idempotency-Key': idem } : {}) };
    let res;
    try {
      res = await fetch('/api' + path, {
        cache: 'no-store',
        redirect: 'manual', // an expired sign-in comes back as a redirect to the login page
        headers: Object.keys(headers).length ? headers : undefined,
        ...rest,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw Object.assign(new Error('Cancelled'), { code: 'aborted' }); // a newer request replaced it
      throw Object.assign(new Error('Can’t reach Dispatch. Check your connection and try again.'), { code: 'offline', status: 0 });
    }
    if (res.status === 401 || res.type === 'opaqueredirect') { goSignIn(); throw Object.assign(new Error('Signing in…'), { code: 'signing-in' }); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = Object.assign(new Error(body.error || res.statusText || 'Something went wrong'), { status: res.status, code: body.code || null, body });
      if (res.status === 403 && DENIED[e.code] && typeof showAccessDenied === 'function') showAccessDenied(e);
      throw e;
    }
    return body;
  }
  // S8: one way to show a section's state, used everywhere:
  //   'loading'    first load: a skeleton shaped like the content (lines × height), so nothing jumps;
  //                past 3 seconds it adds "Still working…"
  //   'refreshing' content stays; a small indicator only (never blanked)
  //   'empty'      a sentence saying what's empty, plus an optional action
  //   'error'      what failed, in plain words, with Retry, inside this section only
  //   'ready'      clears the refreshing marker (the caller then draws the content)
  function sectionState(el, kind, { msg = '', retry = null, action = null, lines = 3, height = 18 } = {}) {
    if (typeof el === 'string') el = $(el);
    if (!el) return;
    clearTimeout(el._slow);
    el.classList.toggle('is-refreshing', kind === 'refreshing');
    el.setAttribute('aria-busy', String(kind === 'loading' || kind === 'refreshing'));
    if (kind === 'refreshing' || kind === 'ready') return;
    const tag = /^(UL|OL)$/.test(el.tagName) ? 'li' : 'div';
    if (kind === 'loading') {
      el.innerHTML = `<${tag} class="state-skel" aria-label="Loading">${Array.from({ length: lines }, (_, i) => `<span class="skeleton" style="height:${height}px;width:${[100, 86, 64, 92, 72][i % 5]}%"></span>`).join('')}</${tag}>`;
      el._slow = setTimeout(() => { if (el.querySelector('.state-skel') && !el.querySelector('.state-slow')) el.querySelector('.state-skel').insertAdjacentHTML('beforeend', '<span class="state-slow">Still working…</span>'); }, 3000);
      return;
    }
    el.innerHTML = `<${tag} class="state-msg ${kind === 'error' ? 'state-error' : 'state-empty'}" role="${kind === 'error' ? 'alert' : 'status'}">${esc(msg)}${retry ? ' <button type="button" class="link-btn state-retry">Retry</button>' : ''}${action ? ` <button type="button" class="link-btn state-act">${esc(action.label)}</button>` : ''}</${tag}>`;
    if (retry) el.querySelector('.state-retry').addEventListener('click', () => { sectionState(el, 'loading', { lines, height }); retry(); });
    if (action) el.querySelector('.state-act').addEventListener('click', action.fn);
  }
  const plainErr = (e, what) => (e?.status === 0 || e?.code === 'offline' ? 'Couldn’t reach Dispatch. Check your connection.' : e?.status === 503 ? `ConnectWise isn’t answering right now, so ${what} didn’t load.` : `${what[0].toUpperCase() + what.slice(1)} didn’t load: ${e?.message || 'something went wrong'}.`);

  // S6: one "is this still current" guard for every screen. latest('board') aborts the previous board
  // request and returns a signal for the new one; an answer that arrives for a replaced request is
  // dropped (api() throws { code: 'aborted' }, which callers ignore). Replaces the per-screen checks.
  const inflight = new Map();
  function latest(channel) {
    inflight.get(channel)?.abort();
    const ac = new AbortController();
    inflight.set(channel, ac);
    return ac.signal;
  }
  const aborted = (e) => e?.code === 'aborted';
  const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);

  // ---------- Offline send queue (section 34) ----------
  // A note or time entry saved with no connection waits on this device and sends itself when the
  // connection is back. Each keeps its Idempotency-Key, so a retry can never save twice. Kept in this
  // browser only (never synced), tied to the signed-in email, and never sent as somebody else.
  const OUTBOX = 'dispatch.outbox';
  const outboxAll = () => { try { return JSON.parse(localStorage.getItem(OUTBOX) || '[]'); } catch { return []; } };
  const outboxSave = (list) => { try { localStorage.setItem(OUTBOX, JSON.stringify(list)); } catch { /* storage full: nothing queued */ } renderOutbox(); };
  const offlineErr = (e) => e?.code !== 'aborted' && (e?.code === 'offline' || (e?.status === 0) || navigator.onLine === false);
  // Try now; with no connection, queue it. Returns the API body, or { queued: true }.
  async function sendOrQueue(path, { method = 'POST', idem, body }, label, ticketId) {
    try { return await api(path, { method, idem, body }); }
    catch (e) {
      if (!offlineErr(e) || !idem) throw e;
      const list = outboxAll().filter((x) => x.idem !== idem);
      list.push({ idem, path, method, body, label, ticketId: ticketId || null, email: myEmail(), at: new Date().toISOString(), error: null });
      outboxSave(list);
      return { queued: true };
    }
  }
  // Photos and files are too big for localStorage: their contents wait in IndexedDB under the same key.
  const idb = () => new Promise((res, rej) => { const r = indexedDB.open('dispatch-outbox', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function idbDo(mode, fn) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('files', mode); const req = fn(tx.objectStore('files')); tx.oncomplete = () => res(req?.result); tx.onerror = () => rej(tx.error); }); }
  const fileBodyPut = (k, body) => idbDo('readwrite', (st) => st.put(body, k));
  const fileBodyGet = (k) => idbDo('readonly', (st) => st.get(k));
  const fileBodyDel = (k) => idbDo('readwrite', (st) => st.delete(k)).catch(() => {});
  async function queueFile(t, body, idem) {
    await fileBodyPut(idem, body);
    const list = outboxAll().filter((x) => x.idem !== idem);
    list.push({ idem, path: `/tickets/${t.id}/files`, method: 'POST', fileRef: true, body: { name: body.name }, label: `${/^image\//.test(body.type) ? 'Photo' : 'File'} · #${t.id}`, ticketId: t.id, email: myEmail(), at: new Date().toISOString(), error: null });
    outboxSave(list);
  }
  let outboxBusy = false;
  async function flushOutbox() {
    if (outboxBusy || navigator.onLine === false) return;
    const me = myEmail(); if (!me) return;
    const list = outboxAll(); if (!list.some((x) => x.email === me && !x.error)) return;
    outboxBusy = true;
    let sent = 0;
    for (const item of list.filter((x) => x.email === me && !x.error)) {
      try {
        const body = item.fileRef ? await fileBodyGet(item.idem) : item.body;
        if (item.fileRef && !body) throw Object.assign(new Error('The photo is no longer on this device'), { status: 410 });
        await api(item.path, { method: item.method, idem: item.idem, body });
        sent++; outboxSave(outboxAll().filter((x) => x.idem !== item.idem)); if (item.fileRef) fileBodyDel(item.idem);
      }
      catch (e) {
        if (offlineErr(e) || e.status >= 500 || e.code === 'signing-in') break; // still offline or server trouble: try again later
        outboxSave(outboxAll().map((x) => (x.idem === item.idem ? { ...x, error: e.message } : x))); // refused: keep it so nothing is lost
      }
    }
    outboxBusy = false;
    if (sent) { toast(`Sent ${sent} saved ${sent === 1 ? 'entry' : 'entries'} from while you were offline`); mtCache?.clear?.(); try { load(true); } catch { /* not booted */ } }
  }
  function renderOutbox() {
    const me = myEmail();
    const mine = outboxAll().filter((x) => !me || x.email === me);
    let el = document.getElementById('outbox');
    if (!mine.length) { el?.remove(); return; }
    if (!el) { el = document.createElement('button'); el.type = 'button'; el.id = 'outbox'; el.className = 'outbox-pill'; el.addEventListener('click', showOutbox); document.body.appendChild(el); }
    const bad = mine.filter((x) => x.error).length;
    el.classList.toggle('bad', !!bad);
    el.textContent = bad ? `${bad} couldn’t send` : `${mine.length} waiting to send`;
    el.setAttribute('aria-label', `${el.textContent}. Show the offline queue.`);
  }
  function showOutbox() {
    const me = myEmail();
    const mine = outboxAll().filter((x) => !me || x.email === me);
    openInfo('Waiting To Send', `<p class="hint">Saved on this device while offline. They send by themselves, in the order written, when the connection is back${isAppleDevice() ? ' and Dispatch is open (iPhone doesn’t send in the background while the app is closed)' : ''}. Times stay as you entered them.</p>
      <ul class="outbox-list">${mine.map((x) => `<li><div><b>${esc(x.label)}</b><span>${esc(new Date(x.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}${x.error ? ` · <span class="err">${esc(x.error)}</span>` : ''}</span><p>${esc(x.fileRef ? x.body?.name || '' : shortText(x.body?.notes || x.body?.text || '', 140))}</p></div>
        <span class="outbox-acts">${x.fileRef ? '' : `<button type="button" class="link-btn" data-copy="${esc(x.idem)}">Copy Text</button>`}${x.error ? `<button type="button" class="link-btn" data-retry="${esc(x.idem)}">Retry</button><button type="button" class="link-btn" data-drop="${esc(x.idem)}">Discard</button>` : ''}</span></li>`).join('')}</ul>
      <div class="outbox-foot"><button type="button" class="btn primary" id="outboxNow">Send Now</button></div>`);
    document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => { const x = outboxAll().find((y) => y.idem === b.dataset.copy); const txt = x?.fileRef ? x.body?.name || '' : [x?.body?.notes || x?.body?.text, x?.body?.nextSteps ? `Next steps: ${x.body.nextSteps}` : ''].filter(Boolean).join('\n\n'); navigator.clipboard?.writeText(txt).then(() => toast('Copied')).catch(() => toast(txt)); }));
    document.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => { if (!confirm('Discard this entry? It wasn’t saved in ConnectWise.')) return; outboxSave(outboxAll().filter((y) => y.idem !== b.dataset.drop)); fileBodyDel(b.dataset.drop); closeInfo(); }));
    document.querySelectorAll('[data-retry]').forEach((b) => b.addEventListener('click', async () => { outboxSave(outboxAll().map((y) => (y.idem === b.dataset.retry ? { ...y, error: null } : y))); closeInfo(); await flushOutbox(); }));
    $('outboxNow')?.addEventListener('click', async () => { closeInfo(); outboxSave(outboxAll().map((x) => ({ ...x, error: null }))); await flushOutbox(); });
  }
  window.addEventListener('online', () => { document.body.classList.remove('is-offline'); flushOutbox(); });
  window.addEventListener('offline', () => document.body.classList.add('is-offline'));
  if (navigator.onLine === false) document.body.classList.add('is-offline');
  // Signing out with entries still waiting: warn, and clear them only if the technician agrees.
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="/.auth/logout"]'); if (!a) return;
    const me = myEmail(), n = outboxAll().filter((x) => !me || x.email === me).length;
    if (!n) return;
    if (!confirm(`${n} ${n === 1 ? 'entry hasn’t' : 'entries haven’t'} been sent yet. Signing out deletes ${n === 1 ? 'it' : 'them'} from this device. Sign out anyway?`)) { e.preventDefault(); return; }
    outboxAll().filter((x) => x.fileRef && (!me || x.email === me)).forEach((x) => fileBodyDel(x.idem));
    outboxSave(outboxAll().filter((x) => me && x.email !== me));
  }, true);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
  setInterval(() => { if (outboxAll().length) flushOutbox(); }, 60000);

  let toastTimer;
  // A toast with one button (Copy Address, Undo...). Stays a little longer so there's time to tap it.
  function toastAct(msg, label, fn) {
    const el = $('toast');
    el.textContent = msg + ' ';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-act'; b.textContent = label;
    b.addEventListener('click', () => { el.hidden = true; fn(); });
    el.appendChild(b);
    el.className = 'toast'; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
  }
  window.dispatchToast = (m, bad) => toast(m, bad); // chat.js uses Dispatch's toasts
  function toast(msg, isError) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast' + (isError ? ' error' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }

  function bindTips(root) {
    root.querySelectorAll('[data-tip]').forEach((el) => {
      el.addEventListener('mousemove', (e) => {
        tip.innerHTML = el.dataset.tip;
        tip.hidden = false;
        tip.style.left = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8) + 'px';
        tip.style.top = (e.clientY + 14) + 'px';
      });
      el.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
  }

  // ---------- derived data ----------
  const queueInfo = () => state.data?.queue || { pods: false };
  const meId = () => state.data?.me?.identifier?.toLowerCase() || '';
  const isMine = (t) => {
    const me = meId();
    return !!me && (t.tech.toLowerCase() === me || t.resources.toLowerCase().split(/\s*,\s*/).includes(me));
  };

  // Tab types: 'tickets' (a ConnectWise queue), 'incidents', 'mine' (My tickets), 'gauges' (Service Board).
  const FALLBACK_TYPE = { incident: 'incidents', mine: 'mine', service: 'gauges' };
  const qConf = (id = state.queue) => state.data?.queues?.find((q) => q.id === id) || {};
  const qType = (id = state.queue) => qConf(id).type || FALLBACK_TYPE[id] || 'tickets';
  const isIncidents = () => qType() === 'incidents';

  // Scope = queue tickets narrowed by pod and "My tickets". Boards use this.
  function scoped(opts = {}) {
    if (!state.data) return [];
    let rows = state.data.tickets;
    // A ticket tab only ever shows tickets from its own ConnectWise board(s).
    const boards = (qType() === 'tickets' ? qConf().boards : null) || [];
    if (boards.length) { const set = new Set(boards.map((b) => b.toLowerCase())); rows = rows.filter((t) => set.has(String(t.board).toLowerCase())); }
    if (queueInfo().pods && state.pod && state.pod !== '*' && !opts.allPods) rows = rows.filter((t) => t.pod === state.pod);
    if (company.name) rows = rows.filter(isCompany);
    return rows;
  }

  // Lists = scope + clicked filters + search.
  function filtered(rows) {
    const f = state.filters;
    const q = state.search.trim().toLowerCase();
    return rows.filter((t) =>
      (!f.tech || t.tech === f.tech) &&
      (!f.age || t.age === f.age) &&
      (!f.status || t.status === f.status) &&
      (!f.company || t.company === f.company) &&
      (!f.flag || FLAGS[f.flag].test(t)) &&
      (!q || `${t.id} ${t.summary} ${t.company} ${t.contact} ${t.tech} ${t.status} ${t.pod}`.toLowerCase().includes(q)));
  }

  // Sort by exactly the deadline every row shows: minutes to the resolution goal. Paused SLAs show
  // "paused" and sort after every running deadline; tickets with no deadline sort last, oldest first.
  const dueKey = (t) => (t.sla?.paused ? 1e9 : t.minsToResolve ?? 2e9);
  const byDue = (a, b) => dueKey(a) - dueKey(b) || b.ageDays - a.ageDays;
  const bySla = byDue;
  const SORTS = {
    due: bySla,
    age: (a, b) => b.ageDays - a.ageDays,
    idle: (a, b) => b.idleDays - a.idleDays,
    priority: (a, b) => a.priority.localeCompare(b.priority) || byDue(a, b),
  };

  // ---------- render: header ----------
  // Boards each person has hidden from the tab row (saved per browser).
  const hiddenTabs = () => {
    try {
      let v = JSON.parse(lsGet('hiddenTabs') || '[]');
      if (typeof v === 'string') v = JSON.parse(v); // older double-saved value
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch { return []; }
  };
  // Last good list of boards, so the board switcher never comes up empty.
  let knownQueues = [];
  // On site mode: while my On site switch is on, only the Onsite board shows.
  const onsiteQueueId = () => (state.data?.queues || []).find((q) => q.layout === 'onsite')?.id || '';
  const onsiteMode = () => { try { return !!localMe() && !!onsiteQueueId(); } catch { return false; } };
  const visibleQueues = () => {
    if (onsiteMode()) return (state.data?.queues || []).filter((q) => q.id === onsiteQueueId());
    const h = hiddenTabs(); return (state.data?.queues || []).filter((q) => !h.includes(q.id));
  };
  // Turning On site on makes Onsite my default board; turning it off puts my old default back.
  function enterOnsiteMode() {
    const id = onsiteQueueId(); if (!id) return;
    if (lsGet('preOnsiteDefault') == null || lsGet('preOnsiteDefault') === '') lsSet('preOnsiteDefault', lsGet('defaultQueue') || '-');
    lsSet('defaultQueue', id);
    document.body.classList.add('onsite-mode');
    if (state.view === 'queue' && state.queue !== id) setQueue(id); else renderQueues();
  }
  function exitOnsiteMode() {
    document.body.classList.remove('onsite-mode');
    const prev = lsGet('preOnsiteDefault');
    if (prev && prev !== '-') lsSet('defaultQueue', prev); else lsDel('defaultQueue');
    lsDel('preOnsiteDefault');
    const back = (prev && prev !== '-' ? prev : '') || state.data?.defaultQueue || visibleQueues()[0]?.id;
    renderQueues();
    if (back && back !== state.queue && state.view === 'queue') { setQueue(back); toast(`Onsite off · back to ${state.data?.queues?.find((q) => q.id === back)?.name || 'your board'}`); }
  }
  // Boards to show: the ☰ menu next to the star and Preferences › Helpdesk share one list.
  function renderBoardsMenu() {
    const h = hiddenTabs();
    const qs = state.data?.queues || [];
    document.querySelectorAll('.boards-list').forEach((box) => {
      box.innerHTML = qs.length ? qs.map((q) => `<label><input type="checkbox" data-q="${esc(q.id)}" ${h.includes(q.id) ? '' : 'checked'}>${esc(q.name)}</label>`).join('') : '<span class="hint">Loading boards…</span>';
      box.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', () => {
        let next = hiddenTabs().filter((id) => id !== cb.dataset.q);
        if (!cb.checked) next.push(cb.dataset.q);
        if (next.length >= qs.length) { cb.checked = true; toast('Keep at least one board showing', true); return; }
        lsSet('hiddenTabs', JSON.stringify(next));
        renderBoardsMenu();
        if (next.includes(state.queue) && state.view === 'queue') { const first = visibleQueues()[0]; if (first) { setQueue(first.id); return; } }
        renderQueues();
      }));
    });
  }
  // Menu icons (compact More menu, Navigation sheet).
  const svgI = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
  const MI = {
    check: svgI('<path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'),
    cal: svgI('<rect x="3" y="4.5" width="14" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 8h14M7 3v3M13 3v3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
    swap: svgI('<path d="M4 7h11l-3-3M16 13H5l3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
    cam: svgI('<path d="M3 7a1.5 1.5 0 0 1 1.5-1.5H7l1.2-2h3.6l1.2 2h2.5A1.5 1.5 0 0 1 17 7v7.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="10" cy="10.5" r="2.8" fill="none" stroke="currentColor" stroke-width="1.6"/>'),
    clip: svgI('<path d="M15 9.5l-5.6 5.6a3.4 3.4 0 0 1-4.8-4.8l6-6a2.3 2.3 0 0 1 3.2 3.2l-6 6a1.1 1.1 0 0 1-1.6-1.6l5.4-5.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
    copy: svgI('<rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="1.6"/>'),
    ext: svgI('<path d="M11 3.5h5.5V9M16.5 3.5L9 11M14 12v3.5a1 1 0 0 1-1 1H4.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
    userMinus: svgI('<circle cx="8" cy="7" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2.5 16.5a5.5 5.5 0 0 1 11 0M14 9h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
    userPlus: svgI('<circle cx="8" cy="7" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2.5 16.5a5.5 5.5 0 0 1 11 0M16 7v4M14 9h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
    closeT: svgI('<circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.8 10.2l2.2 2.2 4.2-4.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
    clock: svgI('<circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 6v4l2.6 1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
    admin: svgI('<path d="M3 16.5h14M5.5 13.5V9M10 13.5V5M14.5 13.5v-6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>'),
    gear: svgI('<circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
    out: svgI('<path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3M12 6l4 4-4 4M16 10H8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  };
  // Board icons for the sidebar (wide screens).
  const QICON = {
    mine: '<rect x="3" y="5" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 9h3.5l1 2h5l1-2H17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    onsite: '<path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 0 0-11 0c0 4.2 5.5 9.2 5.5 9.2z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10" cy="8.3" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    startNext: '<path d="M4 11V9a6 6 0 0 1 12 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="3" y="10.5" width="3.2" height="5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="13.8" y="10.5" width="3.2" height="5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    people: '<path d="M10 3l7 3.5-7 3.5-7-3.5z M3 10l7 3.5 7-3.5M3 13.5L10 17l7-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    mineAll: '<circle cx="7.5" cy="7" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2.8 16a4.7 4.7 0 0 1 9.4 0M13 4.8a2.6 2.6 0 0 1 0 4.6M14.6 11.6A4.7 4.7 0 0 1 17.2 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    incidents: '<path d="M11 2.5L4.5 11h5l-1 6.5 7-9h-5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    gauges: '<rect x="3" y="3.5" width="14" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 8h14M8 8v8.5" stroke="currentColor" stroke-width="1.6"/>',
    list: '<path d="M4 5.5h12M4 10h12M4 14.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  };
  const qIcon = (q) => `<svg viewBox="0 0 20 20" aria-hidden="true">${QICON[q.type === 'tickets' ? (q.layout || 'list') : q.type] || QICON.list}</svg>`;
  function renderSideNav(qs) {
    const box = $('sideQueues');
    if (!box) return;
    box.innerHTML = qs.map((q) => `<button type="button" class="sn-item" data-q="${q.id}" data-tip="${esc(q.name)}" aria-current="${state.view === 'queue' && q.id === state.queue ? 'page' : 'false'}">${qIcon(q)}<span>${esc(q.name)}</span>${onsiteMode() && q.layout === 'onsite' ? '<span class="dot-live"></span>' : ''}</button>`).join('')
      + (onsiteMode() ? '<p class="sn-note">Onsite · other boards come back when you turn Onsite off</p>' : '');
    box.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => $('queues').querySelector(`[data-q="${b.dataset.q}"]`)?.click()));
    $('sideTime').setAttribute('aria-current', state.view === 'mytime' ? 'page' : 'false');
    $('sideAdmin').setAttribute('aria-current', state.view === 'admin' ? 'page' : 'false');
  }
  function renderQueues() {
    const qs = visibleQueues();
    $('queues').innerHTML = qs.map((q) => `<button type="button" data-q="${q.id}" aria-current="${state.view === 'queue' && q.id === state.queue}">${esc(q.name)}</button>`).join('');
    $('queues').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (state.view !== 'queue') { const same = b.dataset.q === state.queue; state.queue = b.dataset.q; setView('queue'); if (!same) { state.filters = {}; load(); } return; }
      setQueue(b.dataset.q);
    }));
    renderDefaultBtn();
    renderSideNav(qs);
    renderPhoneBoard();
    if (!$('boardsMenu').open && $('settings').hidden) renderBoardsMenu();
  }

  // Star = this tab is my default board (saved in this browser).
  function renderDefaultBtn() {
    const b = $('defaultBtn');
    const mine = lsGet('defaultQueue');
    const isDefault = mine ? mine === state.queue : state.queue === state.data?.defaultQueue;
    const name = state.data?.queues?.find((q) => q.id === state.queue)?.name || 'this board';
    b.setAttribute('aria-pressed', String(!!mine && mine === state.queue));
    b.classList.toggle('on', isDefault);
    b.title = mine === state.queue ? `${name} is your default board · click to clear`
      : isDefault ? `${name} is the default board · click to keep it as yours`
      : `Make ${name} my default board`;
  }

  function renderPodBar() {
    // Helpdesk picks its pod on the Start next card; Senior is by person, so no pod chips on their lists.
    const show = queueInfo().pods && !['startNext', 'people'].includes(qConf().layout);
    $('pods').hidden = !show;
    if (!show) return;
    const pods = state.data.pods;
    const myPod = state.data.me?.pod;
    $('pods').innerHTML = [`<button type="button" data-p="*" aria-pressed="${!state.pod || state.pod === '*'}">All Pods</button>`]
      .concat(pods.map((p) => `<button type="button" data-p="${esc(p.name)}" aria-pressed="${state.pod === p.name}" title="${esc(`${p.name} pod: ${p.members.join(', ')}${p.supportLines?.length ? ' · ' + p.supportLines.map((l) => l.phone).join(', ') : ''}`)}"><span class="dot pod-${p.code}" aria-hidden="true"></span>${esc(p.name)}${p.name === myPod ? '<span class="pod-mine"> (Mine)</span>' : ''}</button>`)).join('');
    $('pods').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { state.pod = b.dataset.p; state.filters = {}; renderAll(); })); // temporary: Preferences sets the default
  }

  // ---------- Ticket tables: movable, resizable columns (saved to your profile) ----------
  // Drag a heading left/right to move it; drag its right edge to resize; double-click the edge to undo.
  const lsJson = (k, d) => { try { return JSON.parse(lsGet(k) || '') ?? d; } catch { return d; } };
  let resizing = false;
  function colTable({ table, pref, defs, rerender, reset }) {
    const orderKey = pref + 'ColOrder', widthKey = pref + 'ColWidths';
    // Saved widths are numbers only (they go into style attributes).
    const widths = () => { const raw = lsJson(widthKey, {}); const out = {}; for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) { const n = Math.round(Number(v)); if (/^[a-z]+$/.test(k) && n >= 48 && n <= 2000) out[k] = n; } return out; };
    const columns = () => {
      const saved = lsJson(orderKey, []);
      const keys = [...saved.filter((k) => defs.some((c) => c.key === k)), ...defs.map((c) => c.key).filter((k) => !saved.includes(k))];
      return keys.map((k) => defs.find((c) => c.key === k)).filter((c) => !c.when || c.when());
    };
    const styleFor = (k, th) => { const w = widths()[k]; return w ? ` style="width:${w}px;max-width:${w}px${th ? `;min-width:${w}px` : ''}"` : ''; };
    function head(cols) {
      const w = widths();
      const tr = $(table).querySelector('thead tr');
      tr.innerHTML = cols.map((c) => `<th class="${c.th || ''} col-move" draggable="true" data-col="${c.key}"${c.title ? ` title="${esc(c.title)}"` : ''}${styleFor(c.key, true)}><span class="col-label">${esc(c.label)}</span><span class="col-resize" data-col="${c.key}" aria-hidden="true"></span></th>`).join('');
      if (reset) $(reset).hidden = !lsGet(orderKey) && !Object.keys(w).length;
      let dragKey = null;
      const clearMarks = () => tr.querySelectorAll('th').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      tr.querySelectorAll('th').forEach((th) => {
        th.addEventListener('dragstart', (e) => { if (resizing) { e.preventDefault(); return; } dragKey = th.dataset.col; th.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKey); });
        th.addEventListener('dragend', () => { th.classList.remove('dragging'); clearMarks(); });
        th.addEventListener('dragover', (e) => {
          if (!dragKey || dragKey === th.dataset.col) return;
          e.preventDefault();
          const r = th.getBoundingClientRect();
          clearMarks(); th.classList.add(e.clientX > r.left + r.width / 2 ? 'drop-after' : 'drop-before');
        });
        th.addEventListener('drop', (e) => {
          e.preventDefault();
          if (!dragKey || dragKey === th.dataset.col) return;
          const r = th.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
          const all = (() => { const saved = lsJson(orderKey, []); return [...saved.filter((k) => defs.some((c) => c.key === k)), ...defs.map((c) => c.key).filter((k) => !saved.includes(k))]; })();
          const order = all.filter((k) => k !== dragKey);
          order.splice(order.indexOf(th.dataset.col) + (after ? 1 : 0), 0, dragKey);
          lsSet(orderKey, JSON.stringify(order));
          dragKey = null;
          rerender();
        });
      });
      tr.querySelectorAll('.col-resize').forEach((h) => {
        h.addEventListener('mousedown', (e) => e.stopPropagation());
        h.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation();
          const th = h.parentElement, key = h.dataset.col, startX = e.clientX, startW = th.getBoundingClientRect().width;
          const idx = [...tr.children].indexOf(th) + 1;
          resizing = true; th.draggable = false; document.body.classList.add('col-resizing');
          h.setPointerCapture(e.pointerId);
          const size = (ev) => Math.max(48, Math.round(startW + ev.clientX - startX));
          const move = (ev) => {
            const nw = size(ev);
            [th, ...$(table).querySelectorAll(`tbody tr td:nth-child(${idx})`)].forEach((c) => { c.style.width = nw + 'px'; c.style.maxWidth = nw + 'px'; if (c === th) c.style.minWidth = nw + 'px'; else c.classList.add('clip'); });
          };
          const up = (ev) => {
            h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up);
            resizing = false; th.draggable = true; document.body.classList.remove('col-resizing');
            const all = widths(); all[key] = size(ev);
            lsSet(widthKey, JSON.stringify(all));
            if (reset) $(reset).hidden = false;
          };
          h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
        });
        h.addEventListener('dblclick', (e) => { e.stopPropagation(); const all = widths(); delete all[h.dataset.col]; lsSet(widthKey, JSON.stringify(all)); rerender(); });
      });
    }
    const cells = (t, cols) => cols.map((c) => `<td data-col="${c.key}" class="${typeof c.td === 'function' ? c.td(t) : (c.td || '')}${widths()[c.key] ? ' clip' : ''}"${styleFor(c.key)}>${c.cell(t)}</td>`).join('');
    if (reset) $(reset).addEventListener('click', () => { lsDel(orderKey); lsDel(widthKey); rerender(); toast('Columns reset'); });
    return { columns, head, cells };
  }
  const C = {
    pod: { key: 'pod', label: 'Pod', th: 't-col', td: 't-col', cell: (t) => podChip(t), when: () => queueInfo().pods },
    id: { key: 'id', label: '#', td: 'id', cell: (t) => String(t.id) },
    summary: { key: 'summary', label: 'Summary', td: 'summary', cell: (t) => esc(t.summary) },
    company: { key: 'company', label: 'Company', cell: (t) => esc(t.company) },
    contact: { key: 'contact', label: 'Contact', cell: (t) => esc(t.contact) },
    board: { key: 'board', label: 'Board', cell: (t) => esc(t.board) },
    status: { key: 'status', label: 'Status', cell: (t) => `<span class="tag">${esc(t.status)}</span>` },
    priority: { key: 'priority', label: 'Priority', cell: (t) => esc(shortPriority(t.priority)) },
    assigned: { key: 'assigned', label: 'Assigned', td: (t) => (isMine(t) ? 'mine-tag' : ''), cell: (t) => esc(t.resources || t.tech) },
    sla: { key: 'sla', label: 'SLA', cell: (t) => slaCell(t) },
    age: { key: 'age', label: 'Age', th: 'num', td: 'num', cell: (t) => `<span class="pill"><span class="dot status-${ageStatus(t.ageDays)}" aria-hidden="true"></span>${days(t.ageDays)}</span>` },
    idle: { key: 'idle', label: 'Idle', th: 'num', td: 'num', cell: (t) => (t.idleDays >= 3 ? `<b>${days(t.idleDays)}</b>` : days(t.idleDays)) },
  };
  // One simple column set: Ticket (pod dot, number, summary), Company, Status, Assigned, Due.
  const ticketCell = (t, pods) => `${pods && t.podCode ? `<span class="pod-dot pod-${t.podCode}" title="${esc(t.pod)} pod"></span>` : ''}<span class="t-num">${t.id}</span><span class="t-sum">${esc(t.summary)}</span>`;
  const dueOrAge = { key: 'due', label: 'Due', th: 'num', td: 'num', title: 'Time left to the ConnectWise resolution goal (past due in yellow)', cell: (t) => (t.resolveBy || t.minsToResolve != null ? dueCell(t) : `<span class="hint">${days(t.ageDays)}</span>`) };
  const listT = colTable({ table: 'tickets', pref: 'tix', reset: 'listColsReset', rerender: () => renderList(scoped()), defs: [
    { key: 'ticket', label: 'Ticket', td: 'tcell', cell: (t) => ticketCell(t, queueInfo().pods) },
    C.company, { ...C.status, cell: (t) => esc(t.status) }, { ...C.assigned, cell: (t) => esc(t.resources || t.tech) || '<span class="hint">Unassigned</span>' },
    { key: 'sched', label: 'Calendar', when: () => !!qConf().scheduleCheck, cell: (t) => schedChip(t) },
    { ...dueOrAge, when: () => qConf().sla !== false }, { ...C.age, label: 'Age', when: () => qConf().sla === false, cell: (t) => days(t.ageDays) }] });
  // My tickets (Della's mockup, 2026-11-25): late = red clock + "late"; otherwise plain time left.
  const CLOCK = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 6v4l2.5 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const slaDueCell = (t) => {
    if (t.sla?.paused) return '<span class="hint">Paused</span>';
    if (t.minsToResolve == null) return `<span class="hint">${days(t.ageDays)} old</span>`;
    return t.minsToResolve < 0 ? `<span class="sla-late">${CLOCK}${esc(dueText(t.minsToResolve))}</span>` : `<span class="sla-left">${esc(dueText(t.minsToResolve))}</span>`;
  };
  const mineT = colTable({ table: 'mineTable', pref: 'mineV3', reset: 'mineColsReset', rerender: () => renderMine(), defs: [
    { key: 'ticket', label: 'Ticket', td: 'tcell', cell: (t) => `<span class="t-num">#${t.id}</span><span class="t-sum">${esc(t.summary)}</span>` }, C.company, C.board, { ...C.status, cell: (t) => esc(t.status) },
    { key: 'due', label: 'SLA Due', th: 'num', td: 'num', title: 'Time left to the ConnectWise resolution goal', cell: slaDueCell }] });

  // ---------- render: all tickets ----------
  // Views (chips with counts) replace the old separate Open next list and number tiles.
  function listViews() {
    const sla = qConf().sla !== false;
    const next = qConf().openNext !== false && sla;
    return [
      ...(next ? [{ id: 'next', label: 'Open Next', test: (t) => t.nextUp, tip: 'Not being worked or waiting, soonest due first' }] : []),
      { id: 'all', label: 'All Open', test: () => true },
      ...(sla ? [{ id: 'late', label: 'Past Due', test: FLAGS.pastDue.test, warn: true }, { id: 'today', label: 'Due Today', test: FLAGS.today.test }]
        : [{ id: 'unassigned', label: 'Unassigned', test: FLAGS.unassigned.test }, { id: 'idle', label: 'Untouched 3+ Days', test: FLAGS.idle.test, warn: true }]),
    ];
  }
  // Client Engineers (section 15): My Tickets | All Open | Unassigned | Untouched 3+ Days, My Tickets on a fresh
  // visit. Mine = owner or any assignment (shared too), scheduled or not; My Day's date doesn't limit it.
  const isCE = () => qConf().id === 'tier2' || /client engineer/i.test(qConf().name || '');
  function ceViews() {
    const me = meId();
    return [
      { id: 'mine', label: 'My Tickets', test: (t) => !!me && assignedTo(t, [me]) },
      { id: 'all', label: 'All Open', test: () => true },
      { id: 'unassigned', label: 'Unassigned', test: FLAGS.unassigned.test },
      { id: 'idle', label: 'Untouched 3+ Days', test: FLAGS.idle.test, warn: true },
    ];
  }
  // Phones: every ticket list shows two-line rows (number, title, due · company, status, assignee)
  // instead of table columns that don't fit.
  const isPhone = () => matchMedia('(max-width: 760px)').matches;
  const mDue = (t) => (t.sla?.paused ? '<span class="m-due-txt paused">Paused</span>'
    : t.minsToResolve == null ? '' : t.minsToResolve < 0 ? `<span class="m-due-txt late">${esc(durS(-t.minsToResolve * 60000))} late</span>`
      : `<span class="m-due-txt${t.minsToResolve <= 60 ? ' soon' : ''}">Due in ${esc(durS(t.minsToResolve * 60000))}</span>`);
  const phoneCell = (t, span, opts = {}) => `<td class="m-cell" colspan="${span}">
      <div class="m-1">${podDot(t)}<span class="t-num">${t.id}</span><span class="m-sum">${esc(t.summary)}</span></div>
      <div class="m-2"><span class="m-meta">${esc([t.company, opts.board ? t.board : null, t.status, opts.noAssignee ? null : (t.resources || t.tech || 'Unassigned')].filter(Boolean).join(' · '))}</span><span class="m-due">${opts.sched && t.scheduleKnown ? schedChip(t) : ''}${opts.noDue ? '' : dueChip(t)}</span></div></td>`;
  function renderList(rows) {
    const ce = isCE();
    const views = ce ? ceViews() : listViews();
    let view = views.find((v) => v.id === (ce ? state.ceView : (state.listView || lsGet('listView')))) || views[0];
    const base = filtered(rows);
    $('views').innerHTML = views.map((v) => { const n = base.filter(v.test).length; return `<button type="button" data-v="${v.id}" aria-pressed="${v.id === view.id}"${v.tip ? ` title="${esc(v.tip)}"` : ''}>${esc(v.label)} <span class="v-n${v.warn && n ? ' warn' : ''}">${fmt(n)}</span></button>`; }).join('');
    $('views').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { if (ce) state.ceView = b.dataset.v; else { state.listView = b.dataset.v; lsSet('listView', b.dataset.v); } state.limit = PAGE; renderList(scoped()); }));
    const showSla = qConf().sla !== false;
    const sortKey = view.id === 'next' ? 'due' : (!showSla && state.sort === 'due' ? 'age' : state.sort);
    const list = base.filter(view.test).sort(view.id === 'next' ? byDue : SORTS[sortKey]);
    const shown = list.slice(0, state.limit);
    const cols = listT.columns();
    listT.head(cols);
    $('sort').hidden = view.id === 'next';
    $('sort').querySelector('option[value="due"]').hidden = !showSla;
    $('sort').value = showSla ? state.sort : (state.sort === 'due' ? 'age' : state.sort);

    const chips = Object.entries(state.filters).map(([k, v]) =>
      `<button type="button" class="chip" data-k="${k}">${FIELD_LABEL[k]}: <b>${esc(k === 'age' ? state.data.aging.find((b) => b.key === v)?.label : k === 'flag' ? FLAGS[v].label : v)}</b><span aria-label="remove">×</span></button>`);
    if (chips.length > 1) chips.push('<button type="button" class="chip clear" data-k="*">Clear All</button>');
    $('chips').innerHTML = chips.join('');
    $('chips').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
      if (c.dataset.k === '*') state.filters = {}; else delete state.filters[c.dataset.k];
      renderAll();
    }));

    $('tickets').querySelector('tbody').innerHTML = shown.map((t) => `
      <tr tabindex="0" data-id="${t.id}" class="${showSla ? slaRow(t) : ''}${state.openId === t.id ? ' selected' : ''}">${isPhone() ? phoneCell(t, cols.length, { sched: qConf().scheduleCheck, noDue: !showSla }) : listT.cells(t, cols)}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="empty">${view.id === 'next' ? 'Nothing waiting to be picked up. 🎉' : view.id === 'late' ? 'Nothing past due. 🎉' : 'No tickets here.'}</td></tr>`;
    bindRows($('tickets'));
    $('more').hidden = list.length <= state.limit;
    $('more').textContent = `Show More (${fmt(Math.max(0, list.length - state.limit))} Left)`;
  }

  function bindRows(table) {
    table.querySelectorAll('[data-sched]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openSchedule(Number(b.dataset.sched), b.dataset.entry ? { entry: { id: Number(b.dataset.entry), start: b.dataset.start, end: b.dataset.end || null, member: b.dataset.member || '' } } : {}); }));
    table.querySelectorAll('tbody tr[data-id]').forEach((tr) => {
      tr.addEventListener('click', (e) => { if (e.target.closest('[data-sched]')) return; openTicket(Number(tr.dataset.id)); });
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openTicket(Number(tr.dataset.id)); });
    });
  }

  // ---------- render: team gauges (billed hours, late entries, SmileBack) ----------
  function inSelectedPod(name) {
    if (!queueInfo().pods || !state.pod || state.pod === '*' || !state.data) return true;
    const pod = state.data.pods.find((p) => p.name === state.pod);
    const first = String(name || '').trim().split(/\s+/)[0].toLowerCase();
    return !!pod && pod.members.some((m) => m.toLowerCase() === first);
  }
  const srcTag = (part) => (part?.source === 'sample' ? '<span class="src-tag">sample</span>' : part?.stale ? '<span class="src-tag">not updating</span>' : '');

  function renderTeam() {
    const tm = state.team;
    if (!tm) return;
    const podNote = queueInfo().pods && state.pod && state.pod !== '*' ? `${state.pod} pod` : 'whole team';
    $('teamNote').textContent = `Billed hours, late time entries and SmileBack · ${podNote}`;

    // Billed hours
    const tb = $('billed').querySelector('tbody');
    if (tm.time) {
      const { good, ok } = tm.time.targets;
      const band = (h) => (h >= good ? 'good' : h >= ok ? 'warning' : 'critical');
      const cell = (h, colorLow) => {
        const b = band(h);
        const show = colorLow || b !== 'critical';
        return `<span class="hrs">${show ? `<span class="dot status-${b}" aria-hidden="true"></span>` : ''}${h.toFixed(2)}</span>`;
      };
      const rows = tm.time.billed.filter((r) => inSelectedPod(r.name));
      tb.innerHTML = rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${cell(r.today, false)}</td><td class="num">${cell(r.yesterday, !tm.time.yesterdayIsWeekend)}</td><td class="num">${cell(r.avg5, true)}</td></tr>`).join('')
        || '<tr><td colspan="4" class="empty">No time entries.</td></tr>';
      $('billed').closest('.card').querySelector('h2').innerHTML = `Billed hours${srcTag(tm.time)}`;

      const lb = $('late').querySelector('tbody');
      const late = tm.time.late.filter((r) => inSelectedPod(r.name));
      lb.innerHTML = late.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${r.late ? `<b>${fmt(r.late)}</b>` : '0'}</td><td class="num">${fmt(r.total)}</td>
        <td class="num"><span class="hrs">${r.late ? `<span class="dot status-${r.pct >= 20 ? 'critical' : r.pct >= 10 ? 'serious' : 'warning'}" aria-hidden="true"></span>` : ''}${r.pct.toFixed(1)}%</span></td></tr>`).join('')
        || '<tr><td colspan="4" class="empty">No time entries.</td></tr>';
      $('late').closest('.card').querySelector('h2').innerHTML = `Late time entries${srcTag(tm.time)}`;
      $('lateHint').textContent = `Entered ${tm.time.targets.lateMinutes}+ min after the work ended · this week (Sat–Fri)`;
    } else {
      const msg = `<tr><td colspan="4" class="team-err">Couldn’t load time entries${tm.errors?.time ? ': ' + esc(tm.errors.time) : ''}</td></tr>`;
      tb.innerHTML = msg; $('late').querySelector('tbody').innerHTML = msg;
    }

    // SmileBack
    const sb = tm.smileback;
    const cb = $('csat').querySelector('tbody');
    if (sb) {
      $('csat').closest('.card').querySelector('h2').innerHTML = `SmileBack${srcTag(sb)}`;
      $('streak').innerHTML = sb.streakDays == null ? '' : `<b>${fmt(sb.streakDays)}</b><span>day smile streak</span>`;
      const agents = sb.byAgent.filter((a) => a.positive > 0 && inSelectedPod(a.agent)).sort((a, b) => b.positive - a.positive);
      cb.innerHTML = agents.map((a) => `<tr><td>${esc(a.agent)}</td><td class="num"><b>${fmt(a.positive)}</b></td></tr>`).join('')
        || '<tr><td colspan="2" class="empty">No smiles yet this week.</td></tr>';
      $('comments').innerHTML = sb.recentPositive.slice(0, 3).map((c) => `
        <div class="comment"><p>${esc(c.comment)}</p><div class="who">${esc(c.contact)}${c.company ? ' · ' + esc(c.company) : ''}${c.agents.length ? ' · for ' + esc(c.agents.join(', ')) : ''} · ${esc(when(c.ratedOn))}</div></div>`).join('')
        || '<p class="empty">No comments yet.</p>';
    } else {
      $('streak').innerHTML = '';
      cb.innerHTML = `<tr><td colspan="2" class="team-err">Couldn’t load SmileBack${tm.errors?.smileback ? ': ' + esc(tm.errors.smileback) : ''}</td></tr>`;
      $('comments').innerHTML = '';
    }
  }

  async function loadTeam(fresh) {
    try {
      state.team = await api('/team' + (fresh ? '?fresh=1' : ''));
      renderTeam();
    } catch { /* team gauges are optional; the queue still works */ }
  }

  // ---------- render: incident response (Blackpoint + Barracuda) ----------
  const incState = { source: '', search: '' };
  function ago(iso) {
    if (!iso) return '';
    const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
  }
  function renderIncidents() {
    const d = state.data;
    const all = (d.incidents || []).filter((i) => !company.name || String(i.client || '').toLowerCase() === company.name.toLowerCase());
    const day = Date.now() - 86400000;
    const bySrc = (n) => all.filter((i) => i.source === n).length;
    // Counts sit in the source buttons; new-in-24h in the subtitle (no separate number tiles).
    const new24 = all.filter((i) => new Date(i.created) >= day).length;
    document.querySelectorAll('#incFilter button').forEach((btn) => {
      const n = btn.dataset.s ? bySrc(btn.dataset.s) : all.length;
      btn.innerHTML = `${esc(btn.dataset.s || 'All')} <span class="v-n">${fmt(n)}</span>`;
    });
    $('incSub').textContent = all.length ? `${fmt(new24)} new in the last 24 hours · ${fmt(new Set(all.map((i) => i.client)).size)} clients affected` : 'Open notices from Blackpoint and Barracuda Email Protection, newest first';

    const KEYS = { Blackpoint: '<code>BLACKPOINT_API_TOKEN</code>', Barracuda: '<code>BARRACUDA_CLIENT_ID</code> and <code>BARRACUDA_CLIENT_SECRET</code>' };
    $('incSources').innerHTML = d.sources.filter((s) => s.source !== 'missing').map((s) => {
      const label = s.source === 'missing' ? 'not connected (no API key)'
        : s.source === 'sample' ? 'sample data (local testing)'
        : s.source === 'error' ? `couldn’t load: ${s.error}`
        : s.stale ? `not updating: ${s.error}` : `live · ${fmt(s.tenantCount || 0)} clients`;
      return `<span class="${['error', 'missing'].includes(s.source) || s.stale ? 'err' : ''}"><span class="src-badge src-${esc(s.name)}"><span class="sw"></span>${esc(s.name)}</span> ${esc(label)}</span>`;
    }).join('') + (d.ticketLookup && d.ticketLookup !== 'ok' ? `<span class="err">ConnectWise ticket lookup failed: ${esc(d.ticketLookup)}</span>` : '');
    const missing = d.sources.filter((s) => s.source === 'missing');
    $('incMissing').innerHTML = missing.length
      ? `<div class="inc-missing">${missing.map((s) => esc(s.name)).join(' and ')} ${missing.length > 1 ? 'aren’t' : 'isn’t'} connected yet. Add ${missing.map((s) => KEYS[s.name]).join(' and ')} in the Azure Static Web App’s environment variables to pull in ${missing.length > 1 ? 'their' : 'its'} incident notices. Nothing here is sample data.</div>`
      : '';

    const q = incState.search.trim().toLowerCase();
    const rows = all.filter((i) => (!incState.source || i.source === incState.source) && (!q || `${i.client} ${i.title} ${i.detail} ${i.status} ${i.ticket ? i.ticket.id : ''}`.toLowerCase().includes(q)));
    $('incTitle').textContent = 'Open Incidents';
    const ticketCell = (i) => {
      if (i.ticket) {
        const label = `#${i.ticket.id}`;
        return i.ticket.link
          ? `<a class="ticket-link${i.ticket.closed ? ' closed' : ''}" href="${esc(i.ticket.link)}" target="_blank" rel="noopener" title="${esc(i.ticket.summary || '')}">${label} ↗</a>`
          : `<span class="ticket-link${i.ticket.closed ? ' closed' : ''}" title="${esc(i.ticket.summary || '')}">${label}</span>`;
      }
      return d.writes ? `<button class="btn outline sm" type="button" data-create="${esc(i.id)}">+ Create Ticket</button>` : '<span class="muted">None</span>';
    };
    $('incTable').querySelector('tbody').innerHTML = rows.map((i) => `
      <tr class="${new Date(i.created) >= day ? 'inc-new' : ''}">
        <td><span class="src-badge src-${esc(i.source)}"><span class="sw" aria-hidden="true"></span>${esc(i.source)}</span></td>
        <td>${esc(i.client)}</td>
        <td class="summary">${esc(i.title)}</td>
        <td class="detail">${esc(i.detail)}</td>
        <td title="${esc(when(i.created))}">${esc(ago(i.created))}</td>
        <td><span class="tag">${esc(i.status)}</span></td>
        <td>${ticketCell(i)}</td>
      </tr>`).join('') || `<tr><td colspan="7" class="empty">${missing.length === d.sources.length ? 'No sources connected yet.' : 'No open incidents. 🎉'}</td></tr>`;
    $('incTable').querySelectorAll('button[data-create]').forEach((b) => b.addEventListener('click', () => createIncidentTicket(b)));
    document.querySelectorAll('#incFilter button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === incState.source)));
  }

  // Show only these page sections (everything else in PAGE_PARTS is hidden).
  function showParts(ids) {
    ['incidents', 'team', 'list', 'kpis', 'mytime', 'admin', 'mineView', 'gaugeBoard', 'gbToggle', 'board', 'listToggle'].forEach((id) => { $(id).hidden = !ids.includes(id); });
  }

  async function createIncidentTicket(btn) {
    const inc = state.data.incidents.find((i) => i.id === btn.dataset.create);
    if (!inc) return;
    if (!confirm(`Create a ConnectWise ticket on the ${state.data.ticketBoard} board?\n\n${inc.client}\n${inc.source}: ${inc.title}`)) return;
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const r = await api('/incidents/ticket', { method: 'POST', body: { id: inc.id } });
      inc.ticket = r.ticket;
      toast(`Created ticket #${r.ticket.id} on ${r.board}`);
      renderIncidents();
    } catch (err) {
      // Someone else (or an earlier click) already made it: show that ticket instead of a second one.
      if (err.body?.ticket) { inc.ticket = err.body.ticket; toast(err.message); renderIncidents(); return; }
      toast(err.message, true);
      btn.disabled = false; btn.textContent = '+ Create Ticket';
    }
  }

  // ---------- my time: shared helpers ----------
  const mtCache = new Map(); // key -> { at, data }
  async function fetchMyTime(from, to, fresh) {
    const key = `${from.toISOString()}|${to.toISOString()}`;
    const hit = mtCache.get(key);
    if (hit && !fresh && Date.now() - hit.at < 60000) return hit.data;
    const data = await api(`/mytime?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`);
    mtCache.set(key, { at: Date.now(), data });
    return data;
  }
  const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const tmS = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const durS = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };
  const hm2min = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };

  // Gaps = work hours on a work day with no time entry (up to now for today).
  function gapsFor(day, entries, wd) {
    if (!wd.days.includes(day.getDay())) return [];
    const ws = new Date(day.getTime() + hm2min(wd.start) * 60000);
    let we = new Date(day.getTime() + hm2min(wd.end) * 60000);
    if (we > new Date()) we = new Date();
    if (we <= ws) return [];
    const blocks = entries.map((e) => [new Date(e.start), new Date(e.end)]).filter(([a, b]) => b > ws && a < we).sort((x, y) => x[0] - y[0]);
    const gaps = [];
    let cur = ws;
    for (const [a, b] of blocks) {
      if (a > cur && a - cur >= 5 * 60000) gaps.push({ start: new Date(cur), end: new Date(Math.min(a, we)) });
      if (b > cur) cur = b;
    }
    if (we - cur >= 5 * 60000) gaps.push({ start: new Date(cur), end: we });
    return gaps;
  }
  const entryTip = (e) => `<b>${esc(tmS(e.start))}–${esc(tmS(e.end))}</b> · ${esc(durS(new Date(e.end) - new Date(e.start)))}<br>${e.ticketId ? `#${e.ticketId} ` : ''}${esc(e.summary || '')}${e.company ? `<br>${esc(e.company)}` : ''}${e.workType ? `<br>${esc(e.workType)}` : ''}`;
  const gapTip = (g) => `<b>No Time Entered</b><br>${esc(tmS(g.start))}–${esc(tmS(g.end))} · ${esc(durS(g.end - g.start))}`;

  // ---------- Time & notes: last entry + today's strip ----------
  async function renderTodayStrip(t) {
    const box = $('teToday');
    if (!box) return;
    const today = dayStart(new Date());
    let data;
    try { data = await fetchMyTime(today, addDays(today, 1)); } catch (err) { box.innerHTML = `<span class="hint">${esc(err.message)}</span>`; return; }
    if (state.openId !== t.id || !$('teToday')) return;
    const entries = data.entries.slice().sort((a, b) => new Date(a.start) - new Date(b.start));
    const last = entries.filter((e) => new Date(e.end) <= new Date()).sort((a, b) => new Date(b.end) - new Date(a.end))[0];
    const wd = myWorkday(data.workday);
    const gaps = gapsFor(today, entries, wd);
    // Strip spans the work day, widened to fit any entries outside it.
    let a = hm2min(wd.start), b = hm2min(wd.end);
    entries.forEach((e) => { const s = new Date(e.start), f = new Date(e.end); a = Math.min(a, s.getHours() * 60 + s.getMinutes()); b = Math.max(b, f.getHours() * 60 + f.getMinutes()); });
    a = Math.floor(a / 60) * 60; b = Math.ceil(b / 60) * 60;
    const span = Math.max(b - a, 60);
    const pos = (d) => { const x = new Date(d); return ((x.getHours() * 60 + x.getMinutes() - a) / span) * 100; };
    const now = new Date();
    const total = entries.reduce((n, e) => n + (new Date(e.end) - new Date(e.start)), 0);
    box.innerHTML = `
      <div class="te-last">
        ${last ? `<span class="te-last-txt" data-tip="${esc(entryTip(last))}">Last entry ended <b>${esc(tmS(last.end))}</b>${last.ticketId ? ` · #${last.ticketId}` : ''}</span>
` : '<span class="hint">No time entered yet today.</span>'}
        <span class="te-total">${esc(durS(total))} today${gaps.length ? ` · ${esc(durS(gaps.reduce((n, g) => n + (g.end - g.start), 0)))} untracked` : ''}</span>
      </div>
      <div class="te-strip" aria-label="Today’s time">
        ${gaps.map((g, i) => `<button type="button" class="seg-gap" data-gap="${i}" style="left:${pos(g.start)}%;width:${pos(g.end) - pos(g.start)}%" aria-label="No time ${esc(tmS(g.start))}–${esc(tmS(g.end))}, fill start and end"></button>`).join('')}
        ${entries.map((e) => `<span class="seg-entry${e.ticketId === t.id ? ' this' : ''}" style="left:${pos(e.start)}%;width:${Math.max(pos(e.end) - pos(e.start), 0.6)}%"></span>`).join('')}
        ${now.getHours() * 60 + now.getMinutes() < b ? `<span class="seg-now" style="left:${pos(now)}%"></span>` : ''}
      </div>
      <div class="te-axis">${Array.from({ length: span / 60 + 1 }, (_, i) => { const h = (a / 60 + i) % 24; return `<span style="left:${(i * 60 / span) * 100}%">${h % 12 || 12}${h < 12 ? 'a' : 'p'}</span>`; }).join('')}</div>
      <p class="te-strip-hint">Point at the bar to see your entries · click an empty spot, or drag across the bar, to fill the time · <span class="te-key"></span>green = your entry</p>`;
    bindTips(box);
    // Hover anywhere on the bar: every entry at that moment (stacked ones too), or the empty time there (Della, 2026-11-25).
    const strip = box.querySelector('.te-strip');
    const at = (ev) => { const r = strip.getBoundingClientRect(); const x = Math.min(Math.max(ev.clientX - r.left, 0), r.width); return { r, x, d: new Date(+today + (a + (x / r.width) * span) * 60000) }; };
    const pxMin = () => span / Math.max(strip.getBoundingClientRect().width, 1);
    const hits = (d, slop) => entries.filter((e) => +new Date(e.start) - slop * 60000 <= +d && +d < +new Date(e.end) + slop * 60000);
    const spot = (d) => {
      const g = gaps.find((x) => x.start <= d && d < x.end);
      if (g) return { start: g.start, end: g.end };
      // Not in a counted gap (e.g. outside work hours): from the end of the entry before to the start of the next, max 30 min.
      const before = entries.filter((e) => new Date(e.end) <= d).sort((x, y) => new Date(y.end) - new Date(x.end))[0];
      const after = entries.filter((e) => new Date(e.start) > d).sort((x, y) => new Date(x.start) - new Date(y.start))[0];
      const r5 = new Date(Math.floor(+d / 300000) * 300000);
      const st = before && +d - new Date(before.end) < 30 * 60000 ? new Date(before.end) : r5;
      let en = new Date(+st + 30 * 60000); if (after && new Date(after.start) < en) en = new Date(after.start);
      return { start: st, end: en };
    };
    strip.addEventListener('mousemove', (ev) => {
      if (strip.dataset.dragging) return;
      const { d } = at(ev);
      let list = hits(d, 0); if (!list.length) list = hits(d, pxMin() * 3);
      if (list.length) tip.innerHTML = (list.length > 1 ? `<b>${list.length} entries at ${esc(tmS(d))}</b><hr>` : '') + list.map(entryTip).join('<hr>');
      else { const sp = spot(d); const g = gaps.find((x) => x.start <= d && d < x.end); tip.innerHTML = `${g ? gapTip(g) : `<b>No time at ${esc(tmS(d))}</b>`}<br><i>Click or right-click to fill ${esc(tmS(sp.start))}–${esc(tmS(sp.end))}</i>`; }
      tip.hidden = false;
      tip.style.left = Math.min(ev.clientX + 14, window.innerWidth - tip.offsetWidth - 8) + 'px';
      tip.style.top = Math.min(ev.clientY + 14, window.innerHeight - tip.offsetHeight - 8) + 'px';
    });
    strip.addEventListener('mouseleave', () => { tip.hidden = true; });
    const fillSpot = (ev) => { const { d } = at(ev); if (hits(d, 0).length) return false; const sp = spot(d); fill(sp.start, sp.end); toast(`Filled ${tmS(sp.start)}–${tmS(sp.end)}`); return true; };
    strip.addEventListener('contextmenu', (ev) => { ev.preventDefault(); if (!fillSpot(ev)) toast('That time already has an entry. Right-click an empty spot.'); });
    // Click = fill that empty spot; click and drag = pick any range (5-minute steps), shown as you drag.
    const xToDate = (x, r) => new Date(Math.round((+today + (a + (Math.min(Math.max(x, 0), r.width) / r.width) * span) * 60000) / 300000) * 300000);
    const pctOf = (d) => Math.min(Math.max(pos(d), 0), 100);
    strip.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const r = strip.getBoundingClientRect();
      const x0 = ev.clientX - r.left; let x1 = x0, moved = false;
      const band = document.createElement('span'); band.className = 'seg-drag'; strip.appendChild(band);
      strip.dataset.dragging = '1';
      const draw = () => {
        const lo = xToDate(Math.min(x0, x1), r), hi = xToDate(Math.max(x0, x1), r);
        band.style.left = `${pctOf(lo)}%`; band.style.width = `${Math.max(pctOf(hi) - pctOf(lo), 0.4)}%`;
        tip.innerHTML = `<b>${esc(tmS(lo))} – ${esc(tmS(hi))}</b> · ${esc(durS(hi - lo))}<br><i>Let go to fill Start and End</i>`; tip.hidden = false;
        tip.style.left = Math.min(ev.clientX + 14, window.innerWidth - tip.offsetWidth - 8) + 'px'; tip.style.top = (r.top - tip.offsetHeight - 8) + 'px';
      };
      const move = (e2) => { x1 = e2.clientX - r.left; if (Math.abs(x1 - x0) > 4) { moved = true; band.classList.add('on'); draw(); } };
      const up = (e2) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        band.remove(); tip.hidden = true; delete strip.dataset.dragging;
        if (!moved) { const g = e2.target.closest?.('[data-gap]'); if (g) { const x = gaps[Number(g.dataset.gap)]; fill(x.start, x.end); toast(`Filled ${tmS(x.start)}–${tmS(x.end)}`); } else if (!fillSpot(e2)) toast('That time already has an entry. Drag across the bar to pick a range.'); return; }
        const lo = xToDate(Math.min(x0, x1), r), hi = xToDate(Math.max(x0, x1), r);
        if (hi - lo < 5 * 60000) return;
        fill(lo, hi); toast(`Filled ${tmS(lo)}–${tmS(hi)}`);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    // The Start–End you've set, shown on the bar (moves when you change the times).
    const cur = document.createElement('span'); cur.className = 'seg-cur'; strip.appendChild(cur);
    const showCur = () => {
      const sv = $('teStart')?.value, ev2 = $('teEnd')?.value; if (!sv || !ev2) { cur.hidden = true; return; }
      const base = $('teDate')?.value ? new Date(`${$('teDate').value}T00:00`) : today;
      if (+base !== +today) { cur.hidden = true; return; }
      const st = new Date(`${$('teDate').value}T${sv}`); let en = new Date(`${$('teDate').value}T${ev2}`); if (en < st) en = new Date(+en + 864e5);
      cur.hidden = false; cur.style.left = `${pctOf(st)}%`; cur.style.width = `${Math.max(pctOf(en) - pctOf(st), 0.4)}%`;
      cur.title = `Your entry: ${tmS(st)}–${tmS(en)}`;
    };
    ['teStart', 'teEnd', 'teDate'].forEach((id) => $(id)?.addEventListener('input', showCur));
    setTimeout(showCur, 0);
    function fill(s, e) {
      $('teDate').value = localDate(s);
      $('teStart').value = hhmm(s);
      if (e) $('teEnd').value = hhmm(e);
      ['teStart', 'teEnd'].forEach((id) => $(id).dispatchEvent(new Event('input')));
      $('teForm').querySelectorAll('#teQuick .on').forEach((x) => x.classList.remove('on'));
      const w = $('teForm').querySelector('.te-when'); if (w) { w.classList.remove('just-filled'); void w.offsetWidth; w.classList.add('just-filled'); }
    }
    // Start where your last entry ended (same minute), unless you already typed a start.
    // Section 29: a time draft from Working on This. Working this ticket: Start = when work began (or the
    // end of your last entry today, if later), End = now. Only empty fields; everything stays editable.
    // Nothing is posted until you save.
    const w = myWorking(), td = state.timeDraft?.id === Number(state.openId) ? state.timeDraft : null;
    if (td) state.timeDraft = null;
    const since = td ? new Date(td.start) : w && Number(w.id ?? w.ticketId) === Number(state.openId) && w.since ? new Date(w.since) : null;
    if (since && +since >= +today && !$('teStart').value) {
      const st = last && new Date(last.end) > since ? new Date(last.end) : since, now = td ? new Date(td.end) : new Date();
      if (now - st >= 60000) {
        $('teStart').value = hhmm(st); $('teStart').dataset.auto = '1';
        if (!$('teEnd').value) { $('teEnd').value = hhmm(now); $('teEnd').dataset.auto = '1'; }
        ['teStart', 'teEnd'].forEach((id) => $(id).dispatchEvent(new Event('input')));
        $('teDraftNote')?.remove();
        const note = document.createElement('p'); note.id = 'teDraftNote'; note.className = 'te-draft-note';
        note.textContent = `Draft from Working on This: ${tmS(st)}–${tmS(now)}. Change anything before you save.`;
        ($('teForm').querySelector('.te-when') || strip)?.after(note);
      }
    }
    if (last && !$('teStart').value) { $('teStart').value = hhmm(new Date(last.end)); $('teStart').dataset.auto = '1'; $('teStart').dispatchEvent(new Event('input')); }
    // (gap clicks are handled by the bar's pointer logic above)
  }

  // Overlapping time entries: side-by-side lanes (like Outlook) plus which entries clash and for how long.

  // ---------- My time view (calendar) — redesigned 2026-11-25 from Della's mockup ----------
  // Work hours are each tech's own, in their own time zone (default 6 AM–6 PM, Mon–Fri).
  const WH_PRESETS = [['06:00', '18:00'], ['07:00', '16:00'], ['08:00', '17:00'], ['07:00', '19:00'], ['09:00', '18:00']];
  // Work Schedule (section 16): one saved schedule per technician, with a named time zone and hours per
  // day. Scheduling uses it (server-side for other people); there is no blanket 6:00 AM default.
  const HMRE = /^([01]\d|2[0-3]):[0-5]\d$/;
  function workSched() {
    let w = null; try { w = JSON.parse(lsGet('workSchedule') || 'null'); } catch { w = null; }
    if (!w) {
      // Hours saved from My Time before Work Schedule existed: carry them over once, in this browser's zone.
      let p = null; try { p = JSON.parse(lsGet('workHours') || 'null'); } catch { p = null; }
      if (p?.start && p?.end) {
        w = { tz: myTz(), days: {} };
        for (let d = 0; d < 7; d++) w.days[d] = (p.days || [1, 2, 3, 4, 5]).includes(d) ? [p.start, p.end] : null;
        lsSet('workSchedule', JSON.stringify(w));
      }
    }
    if (!w || !w.tz || !w.days || !Object.values(w.days).some((v) => Array.isArray(v) && HMRE.test(v[0]) && HMRE.test(v[1]))) return null;
    return w;
  }
  // My Time's gap view needs one start/end: the first working day's hours (8–5 weekdays when nothing is saved).
  function myWorkday(serverWd) {
    const w = workSched();
    if (!w) return { start: '08:00', end: '17:00', days: serverWd?.days || [1, 2, 3, 4, 5], notSet: true };
    const days = Object.entries(w.days).filter(([, v]) => v).map(([d]) => Number(d));
    const first = w.days[days[0]];
    return { start: first[0], end: first[1], days, tz: w.tz };
  }
  const hmLabel = (hm) => { const m = hm2min(hm), h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  const tzName = () => { try { return new Intl.DateTimeFormat([], { timeZoneName: 'short' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName')?.value || ''; } catch { return ''; } };
  // ---------- My Time (redesign 2026-11-25 from Della's mockups: Day / 3 days / Week lists) ----------
  // Default view is Day with today selected; Preferences › Work Schedule picks another default (Day / 3 days / Week).
  // The selected day (mt.anchor) is kept when switching views: Week = Mon–Sun around it, 3 days = it and the
  // two days before. Totals = entries that START on a day (same rule in every view), so the numbers match.
  const mtDaysPref = () => { const v = Number(lsGet('mtView')); return [1, 3, 7].includes(v) ? v : 1; };
  const mt = { days: mtDaysPref(), anchor: dayStart(new Date()), sel: null };
  const mtWeekStart = (d) => addDays(dayStart(d), -((d.getDay() + 6) % 7)); // Monday
  function mtRange() {
    if (mt.days === 7) { const s = mtWeekStart(mt.anchor); return [s, addDays(s, 7)]; }
    if (mt.days === 3) return [addDays(mt.anchor, -2), addDays(mt.anchor, 1)];
    return [mt.anchor, addDays(mt.anchor, 1)];
  }
  const mtStep = () => mt.days;
  let mtLast = null; // last rendered data (entries by key, days)
  const mtState = { co: null, scroll: null, layout: lsGet('timeLayout') === 'visual' ? 'visual' : 'list' };
  const entTitle = (e) => e.code || e.summary || (e.ticketId ? `#${e.ticketId}` : 'Time entry');
  function mtSegments(entries, days) {
    const out = days.map(() => []);
    for (const e of entries) {
      const s = new Date(e.start), f = new Date(e.end);
      days.forEach((d, i) => {
        const d1 = addDays(d, 1);
        const ss = s > d ? s : d, ff = f < d1 ? f : d1;
        if (ff > ss || (+s === +f && s >= d && s < d1)) out[i].push({ e, s: ss, f: ff > ss ? ff : new Date(+ss + 60000), cut: s < d || f > d1 });
      });
    }
    return out;
  }
  // Groups of entries that overlap (strictly: touching end-to-start isn't an overlap).
  function mtClusters(segs) {
    const items = segs.slice().sort((x, y) => x.s - y.s || y.f - x.f);
    const groups = []; let cur = null, end = -Infinity;
    for (const it of items) {
      if (cur && +it.s < end) { cur.push(it); end = Math.max(end, +it.f); }
      else { cur = [it]; groups.push(cur); end = +it.f; }
    }
    return groups.map((g) => ({ items: g, s: new Date(Math.min(...g.map((x) => +x.s))), f: new Date(Math.max(...g.map((x) => +x.f))) }));
  }
  // "8:00–8:30 AM", "11:30 AM–1:00 PM", "11:00 PM–1:00 AM (+1)"
  function mtRangeS(a, b) {
    a = new Date(a); b = new Date(b);
    const p = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/ /g, ' ');
    const pa = p(a), pb = p(b), ma = pa.slice(-2), mb = pb.slice(-2);
    const next = +dayStart(b) > +dayStart(a) && +b !== +dayStart(b) ? ' (+1)' : '';
    return `${ma === mb && !next ? pa.slice(0, -3) : pa}–${pb}${next}`;
  }
  const mtDur = (ms) => durS(Math.max(0, ms));
  const mtDash = '<span class="mt2-dash" aria-label="none">—</span>';
  // Company filter: My Time's own, starting from the company picked in the top bar.
  const mtCo = () => (mtState.co == null ? (company.name || '') : mtState.co);
  const mtCoOf = (e) => (e.internal ? 'Acme' : e.company || '');
  function mtCoMatch(e) { const c = mtCo().toLowerCase(); return !c || mtCoOf(e).toLowerCase() === c; }

  // Filter control: company + work hours in one compact menu.
  function renderHoursMenu() {
    const wd = myWorkday();
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const cos = [...new Set((mtLast?.all || []).map(mtCoOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cur = mtCo(); if (cur && !cos.some((c) => c.toLowerCase() === cur.toLowerCase())) cos.unshift(cur);
    $('mtFilterLbl').textContent = cur || 'Filters';
    $('mtFilterBtn').classList.toggle('on', !!cur);
    $('mtFilterPop').innerHTML = `<div class="boards-hint">Company</div>
      <button type="button" class="menu-item${!cur ? ' on' : ''}" data-co="">All Companies</button>
      ${cos.map((c) => `<button type="button" class="menu-item${c.toLowerCase() === cur.toLowerCase() ? ' on' : ''}" data-co="${esc(c)}">${esc(c)}</button>`).join('')}
      <div class="boards-hint mt2-fh">Work hours · ${esc(tzName())} (your time zone)</div>
      ${WH_PRESETS.map(([a, b]) => `<button type="button" class="menu-item${wd.start === a && wd.end === b ? ' on' : ''}" data-wh="${a}-${b}">${hmLabel(a)} – ${hmLabel(b)}${a === '06:00' && b === '18:00' ? ' <span class="hint">· team default</span>' : ''}</button>`).join('')}
      <div class="wh-custom"><label>Start<input type="time" id="whStart" value="${esc(wd.start)}"></label><label>End<input type="time" id="whEnd" value="${esc(wd.end)}"></label></div>
      <div class="wh-days">${days.map((d, i) => `<label class="check"><input type="checkbox" data-wd="${i}" ${wd.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div>
      <p class="hint">Gaps are counted inside your work hours. Entries outside them are marked “After hours”.</p>`;
    const pop = $('mtFilterPop');
    // Same saved Work Schedule as Preferences (one source).
    const save = (start, end, dayList) => { const w = workSched() || { tz: myTz(), days: {} }; for (let d = 0; d < 7; d++) w.days[d] = dayList.includes(d) ? [start, end] : null; lsSet('workSchedule', JSON.stringify(w)); renderMyTime(); };
    const curDays = () => [...pop.querySelectorAll('[data-wd]:checked')].map((x) => Number(x.dataset.wd));
    pop.querySelectorAll('[data-co]').forEach((b) => b.addEventListener('click', () => { mtState.co = b.dataset.co; $('mtFilter').open = false; renderMyTime(); }));
    pop.querySelectorAll('[data-wh]').forEach((b) => b.addEventListener('click', () => { const [a, z] = b.dataset.wh.split('-'); save(a, z, curDays()); }));
    ['whStart', 'whEnd'].forEach((id) => $(id).addEventListener('change', () => { if ($('whStart').value && $('whEnd').value && hm2min($('whEnd').value) > hm2min($('whStart').value)) save($('whStart').value, $('whEnd').value, curDays()); }));
    pop.querySelectorAll('[data-wd]').forEach((c) => c.addEventListener('change', () => save(wd.start, wd.end, curDays())));
  }

  // Everything one day needs, from all entries (gaps/overlaps ignore the company filter: a gap is time with no entry at all).
  function mtDayInfo(d, all, wd) {
    const d1 = addDays(d, 1);
    const starts = all.filter((e) => new Date(e.start) >= d && new Date(e.start) < d1).sort((x, y) => new Date(x.start) - new Date(y.start) || new Date(x.end) - new Date(y.end));
    const shown = starts.filter(mtCoMatch);
    const segs = mtSegments(all, [d])[0];
    const gaps = gapsFor(d, segs.map((x) => ({ start: x.s.toISOString(), end: x.f.toISOString() })), wd);
    const overlaps = mtClusters(segs).filter((c) => c.items.length > 1);
    const ms = (e) => new Date(e.end) - new Date(e.start);
    const W0 = hm2min(wd.start), W1 = hm2min(wd.end), workDay = wd.days.includes(d.getDay());
    const after = (e) => { const s = (new Date(e.start) - d) / 60000, f = (new Date(e.end) - d) / 60000; return !workDay || s < W0 || f > W1; };
    return {
      d, starts, shown, gaps, overlaps, after,
      logged: shown.reduce((n, e) => n + ms(e), 0),
      billable: shown.filter((e) => e.billable).reduce((n, e) => n + ms(e), 0),
      afterN: shown.filter(after).length,
      reviewN: gaps.length + overlaps.length,
    };
  }
  const mtReviewText = (pd) => {
    const parts = [];
    if (pd.gaps.length === 1) parts.push(`${mtDur(pd.gaps[0].end - pd.gaps[0].start)} gap`);
    else if (pd.gaps.length) parts.push(`${pd.gaps.length} gaps · ${mtDur(pd.gaps.reduce((n, g) => n + (g.end - g.start), 0))}`);
    if (pd.overlaps.length) parts.push(`${pd.overlaps.length} overlap${pd.overlaps.length === 1 ? '' : 's'}`);
    return parts.join(' · ');
  };

  // A friendly answer before the full ledger: total, billable split, and the work
  // that used the most time. Groups respect the same company filter as the rows.
  function mtDaySummary(pd) {
    const byWork = new Map();
    for (const e of pd.shown) {
      const key = e.ticketId ? `ticket:${e.ticketId}` : `${e.internal ? 'internal' : 'other'}:${entTitle(e)}`;
      if (!byWork.has(key)) byWork.set(key, { title: entTitle(e), ticketId: e.ticketId, company: mtCoOf(e), ms: 0, count: 0 });
      const group = byWork.get(key);
      group.ms += Math.max(0, new Date(e.end) - new Date(e.start));
      group.count++;
    }
    const groups = [...byWork.values()].sort((a, b) => b.ms - a.ms || a.title.localeCompare(b.title));
    const nonBill = Math.max(0, pd.logged - pd.billable);
    const billPct = pd.logged ? Math.round((pd.billable / pd.logged) * 100) : 0;
    const isToday = +pd.d === +dayStart(new Date());
    const compact = mtState.layout === 'visual'; // Calendar: totals only, so the grid stays in view; the breakdown lives in List
    const workRows = groups.slice(0, 4).map((g) => {
      const pct = pd.logged ? Math.round((g.ms / pd.logged) * 100) : 0;
      const context = [g.ticketId ? `#${g.ticketId}` : '', g.company].filter(Boolean).join(' · ');
      return `<li class="mt3-work">
        <div class="mt3-work-line"><span class="mt3-work-name"><b>${esc(g.title)}</b><small>${esc(context || 'Time entry')}${g.count > 1 ? ` · ${fmt(g.count)} entries` : ''}</small></span><strong>${esc(mtDur(g.ms))}</strong></div>
        <div class="mt3-work-track" aria-hidden="true"><i style="width:${Math.max(pct, 2)}%"></i></div>
        <span class="mt3-work-pct">${pct}% of your logged time</span>
      </li>`;
    }).join('');
    return `<section class="mt3-summary${compact ? ' compact' : ''}" aria-label="${isToday ? 'Today' : 'Day'} at a glance">
      <div class="mt3-overview">
        <span class="mt3-kicker">${isToday ? 'Today' : esc(pd.d.toLocaleDateString([], { weekday: 'long' }))} at a glance</span>
        <div class="mt3-total"><strong>${esc(mtDur(pd.logged))}</strong><span>logged${isToday ? ' today' : ''}</span></div>
        <p class="mt3-entry-count">${fmt(pd.shown.length)} time ${pd.shown.length === 1 ? 'entry' : 'entries'} · ${billPct}% billable</p>
        <dl class="mt3-stats"><div><dt>Billable</dt><dd>${esc(mtDur(pd.billable))}</dd></div><div><dt>Non-billable</dt><dd>${esc(mtDur(nonBill))}</dd></div></dl>
      </div>
      ${compact ? '' : `<div class="mt3-where">
        <div class="mt3-where-head"><h4>Where Your Time Went</h4><span>${fmt(groups.length)} ${groups.length === 1 ? 'item' : 'items'}</span></div>
        ${groups.length ? `<ul class="mt3-work-list">${workRows}</ul>${groups.length > 4 ? `<p class="mt3-more">+ ${fmt(groups.length - 4)} more in your entries below</p>` : ''}` : '<p class="mt3-no-work">Your ticket breakdown will appear here as you log time.</p>'}
      </div>`}
    </section>`;
  }

  function mtCalendar(days, all, wd) {
    const segments = mtSegments(all.filter(mtCoMatch), days.map((pd) => pd.d));
    const clockMinute = (date, day) => +date >= +addDays(day, 1) ? 1440 : date.getHours() * 60 + date.getMinutes();
    const start = Math.max(0, Math.floor(Math.min(hm2min(wd.start), ...segments.flatMap((segs, i) => segs.map((s) => clockMinute(s.s, days[i].d)))) / 60) * 60);
    const end = Math.min(1440, Math.ceil(Math.max(hm2min(wd.end), start + 60, ...segments.flatMap((segs, i) => segs.map((s) => clockMinute(s.f, days[i].d)))) / 60) * 60);
    const span = end - start;
    const top = (date, day) => (clockMinute(date, day) - start) / span * 100;
    mtLast.calendarGroups = new Map();
    const headers = days.map((pd) => `<button type="button" class="btn mt5-dayhead${+pd.d === +dayStart(new Date()) ? ' today' : ''}" data-day="${+pd.d}"><b>${esc(pd.d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</b><span>${esc(mtDur(pd.logged))} logged</span></button>`).join('');
    const columns = days.map((pd, di) => {
      const slots = Array.from({ length: span / 30 }, (_, i) => {
        const time = new Date(+pd.d); time.setMinutes(start + i * 30);
        return `<button type="button" class="btn mt5-slot" data-cal-add="${+time}" aria-label="Add time ${esc(time.toLocaleDateString([], { month: 'short', day: 'numeric' }))} at ${esc(tmS(time))}" title="Add time at ${esc(tmS(time))}"><span aria-hidden="true">+</span></button>`;
      }).join('');
      const blocks = mtClusters(segments[di]).map((cluster, ci) => {
        const lanes = [];
        const placed = cluster.items.map((seg) => {
          let lane = lanes.findIndex((endAt) => endAt <= +seg.s);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = +seg.f;
          return { ...seg, lane };
        });
        if (lanes.length > 3) {
          const key = `${di}:${ci}`;
          mtLast.calendarGroups.set(key, cluster);
          return `<button type="button" class="btn mt5-event mt5-overlap" data-cal-overlap="${key}" style="top:${top(cluster.s, pd.d)}%;height:${(clockMinute(cluster.f, pd.d) - clockMinute(cluster.s, pd.d)) / span * 100}%;left:2%;width:96%" aria-label="Review ${cluster.items.length} overlapping entries"><b>${cluster.items.length} overlapping entries</b><span>${esc(mtRangeS(cluster.s, cluster.f))}</span><small>Review entries →</small></button>`;
        }
        return placed.map((seg) => {
          const e = seg.e;
          const minutes = clockMinute(seg.f, pd.d) - clockMinute(seg.s, pd.d);
          const label = `${entTitle(e)} · ${mtRangeS(e.start, e.end)} · ${mtDur(new Date(e.end) - new Date(e.start))}${mtCoOf(e) ? ' · ' + mtCoOf(e) : ''}`;
          return `<button type="button" class="btn mt5-event${!e.billable ? ' nonbill' : ''}${minutes < 25 ? ' short' : minutes < 50 ? ' mid' : ''}" data-ent="${e._k}" style="top:${top(seg.s, pd.d)}%;height:${minutes / span * 100}%;left:${seg.lane / lanes.length * 100 + 1}%;width:${100 / lanes.length - 2}%" title="${esc(label)}" aria-label="${esc(label)}"><b>${esc(entTitle(e))}</b><span>${esc(mtRangeS(e.start, e.end))} · ${esc(mtDur(new Date(e.end) - new Date(e.start)))}</span><small>${esc([e.ticketId ? '#' + e.ticketId : '', mtCoOf(e), seg.cut ? 'Continues across midnight' : ''].filter(Boolean).join(' · '))}</small></button>`;
        }).join('');
      }).join('');
      return `<div class="mt5-column" data-date="${ymdOf(pd.d)}" aria-label="${esc(pd.d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}"><div class="mt5-slots">${slots}</div>${blocks}</div>`;
    }).join('');
    const axis = Array.from({ length: span / 60 }, (_, i) => { const d = new Date(+days[0].d); d.setMinutes(start + i * 60); return `<span>${esc(tmS(d))}</span>`; }).join('');
    return `<div class="mt5-calendar" aria-label="Time calendar" data-scroll-min="${Math.max(0, Math.min(hm2min(wd.start), end - 60) - start)}"><div class="mt5-grid" style="--cal-cols:${days.length};--cal-hours:${span / 60}"><div class="mt5-corner">${esc(tzName())}</div>${headers}<div class="mt5-axis" aria-hidden="true">${axis}</div>${columns}</div></div>`;
  }

  async function renderMyTime(fresh) {
    if (!$('mtLayout')) {
      const toggle = document.createElement('div');
      toggle.id = 'mtLayout';
      toggle.className = 'mt2-seg mt4-layout';
      toggle.setAttribute('role', 'group');
      toggle.setAttribute('aria-label', 'Time layout');
      toggle.innerHTML = `<button type="button" class="btn" data-layout="list" title="List layout"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5h10M7 10h10M7 15h10M3 5h1M3 10h1M3 15h1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>List</button><button type="button" class="btn" data-layout="visual" title="Calendar layout"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 2v4M14 2v4M3 8h14M7 11h2M11 11h2M7 14h2" stroke="currentColor" stroke-width="1.5"/></svg>Calendar</button>`;
      $('mtSeg').after(toggle);
      toggle.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => {
        mtState.layout = b.dataset.layout === 'visual' ? 'visual' : 'list';
        lsSet('timeLayout', mtState.layout);
        $('mtPop').hidden = true;
        renderMyTime();
      }));
    }
    $('mytime').dataset.layout = mtState.layout;
    $('mtLayout').querySelectorAll('[data-layout]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layout === mtState.layout)));
    const today = dayStart(new Date());
    const [from, to] = mtRange();
    const wkS = mtWeekStart(mt.anchor), wkE = addDays(wkS, 7);
    const fetchFrom = new Date(Math.min(+from, +wkS)), fetchTo = new Date(Math.max(+to, +wkE));
    // Header: view switch, range, Today.
    document.querySelectorAll('#mtSeg [data-v]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === mt.days)));
    const last = addDays(to, -1);
    $('mtRangeLbl').textContent = mt.days === 1 ? from.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
      : from.getMonth() === last.getMonth() ? `${from.toLocaleDateString([], { month: 'short' })} ${from.getDate()}–${last.getDate()}, ${last.getFullYear()}`
      : `${from.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
    $('mtToday').hidden = +mt.anchor === +today;
    $('mtBody').dataset.view = String(mt.days);
    const keepY = mtState.scroll != null ? mtState.scroll : (mtLast && +mtLast.from === +fetchFrom ? window.scrollY : null);
    mtState.scroll = null;
    if (!mtLast || +mtLast.from !== +fetchFrom || +mtLast.to !== +fetchTo) sectionState('mtBody', 'loading', { lines: 6, height: 40 });
    let data, prev = null;
    try {
      [data, prev] = await Promise.all([fetchMyTime(fetchFrom, fetchTo, fresh), fetchMyTime(addDays(fetchFrom, -1), fetchFrom, fresh).catch(() => null)]);
    } catch (err) { $('mtBody').innerHTML = `<p class="empty">${esc(err.message)}</p>`; return; }
    if (state.view !== 'mytime') return;
    const wd = myWorkday(data.workday);
    // Entries from the day before that run past midnight count toward gaps/overlaps (not totals).
    const carry = (prev?.entries || []).filter((e) => new Date(e.end) > fetchFrom);
    const all = [...data.entries, ...carry];
    all.forEach((e, i) => { e._k = `k${i}`; });
    const byId = new Map(all.map((e) => [e._k, e]));
    const info = new Map();
    const dayOf = (d) => { const k = +d; if (!info.has(k)) info.set(k, mtDayInfo(d, all, wd)); return info.get(k); };
    mtLast = { from: fetchFrom, to: fetchTo, data, all, byId, dayOf, wd };
    renderHoursMenu();
    const week = Array.from({ length: 7 }, (_, i) => dayOf(addDays(wkS, i)));
    const weekLogged = week.reduce((n, x) => n + x.logged, 0), weekBill = week.reduce((n, x) => n + x.billable, 0);
    const coNote = mtCo() ? `<span class="mt2-cochip">${esc(mtCo())}<button type="button" class="mt2-cox" data-clearco aria-label="Show all companies">×</button></span>` : '';
    const sel = (d) => (+d === +mt.anchor ? ' sel' : '');
    const isToday = (d) => +d === +today;
    const afterTag = '<span class="mt2-after" title="Outside your work hours">After hours</span>';
    const idTag = (e) => (e.ticketId ? `<small class="mt2-id">#${e.ticketId}</small>` : e.internal ? '<small class="mt2-id">internal time</small>' : '');
    let html = '';

    if (mt.days === 1) {
      const pd = dayOf(mt.anchor);
      const side = week.map((x) => `<button type="button" class="mt2-wd${sel(x.d)}${isToday(x.d) ? ' today' : ''}" data-day="${+x.d}" aria-pressed="${+x.d === +mt.anchor}">
          <span class="mt2-wd-n">${esc(x.d.toLocaleDateString([], { weekday: 'short' }))} ${x.d.getDate()}</span>
          <span class="mt2-wd-t">${x.logged ? esc(mtDur(x.logged)) : '—'}</span>${x.reviewN ? '<i class="mt2-wd-dot" aria-label="needs review"></i>' : ''}</button>`).join('');
      const issues = [...pd.gaps.map((g, gi) => ({ at: g.start, html: `<button type="button" class="mt2-iss" data-gap="${+pd.d}:${gi}"><b>${esc(mtDur(g.end - g.start))} gap</b> · ${esc(mtRangeS(g.start, g.end))}</button>` })),
        ...pd.overlaps.map((c, ci) => ({ at: c.s, html: `<button type="button" class="mt2-iss" data-ov="${+pd.d}:${ci}"><b>Overlap</b> · ${esc(mtRangeS(c.s, c.f))} · ${c.items.length} entries</button>` }))].sort((a, b) => a.at - b.at);
      const review = issues.length ? `<div class="mt2-review" role="group" aria-label="Needs review"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3l8 14H2z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M10 8v4M10 14.5v.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg><div class="mt2-iss-list">${issues.map((x, i) => (i >= 4 ? x.html.replace('class="mt2-iss"', 'class="mt2-iss mt2-more-i"') : x.html)).join('<span class="mt2-sep" aria-hidden="true">·</span>')}${issues.length > 4 ? `<button type="button" class="mt2-iss mt2-moreb" data-more>+${issues.length - 4} more</button>` : ''}</div><span class="mt2-rv">Review →</span></div>` : '';
      const rows = pd.shown.map((e) => `<li><button type="button" class="mt2-row" data-ent="${e._k}">
          <span class="c-time">${esc(mtRangeS(e.start, e.end))}${pd.after(e) ? afterTag : ''}</span>
          <span class="c-title"><b>${esc(entTitle(e))}</b>${idTag(e)}</span>
          <span class="c-co">${esc(mtCoOf(e) || '—')}</span>
          <span class="c-dur">${esc(mtDur(new Date(e.end) - new Date(e.start)))}</span><span class="mt4-entry-meter" aria-hidden="true"><i style="width:${pd.logged ? Math.max(1, Math.round((new Date(e.end) - new Date(e.start)) / pd.logged * 100)) : 0}%"></i></span></button></li>`).join('');
      html = `<div class="mt2-day">
        <aside class="mt2-side" aria-label="This week"><div class="mt2-side-h">${esc(mtRangeLblWeek(wkS))}</div>${side}
          <div class="mt2-wtotal"><span>Week total</span><b>${esc(mtDur(weekLogged))}</b></div></aside>
        <section class="mt2-main">
          <div class="mt2-dhead"><h3>${esc(pd.d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</h3>${coNote}</div>
          ${pd.shown.length ? mtDaySummary(pd) : ''}
          ${review}
          ${mtState.layout === 'visual' ? mtCalendar([pd], all, wd) : pd.shown.length ? `<div class="mt3-list-head"><div><h4>Your Time Entries</h4><p>From the start of your day to the finish · select one for details</p></div><span class="mt3-list-count">${fmt(pd.shown.length)} ${pd.shown.length === 1 ? 'entry' : 'entries'}</span></div><div class="mt2-table"><div class="mt2-th" aria-hidden="true"><span>Time</span><span>Ticket / work</span><span>Company</span><span class="c-dur">Duration</span></div><ul class="mt2-rows">${rows}</ul></div>`
            : `<p class="mt2-empty">No time logged${mtCo() ? ` for ${esc(mtCo())}` : ''} on this day. <button type="button" class="link-btn" data-add-day>Add Time</button></p>`}
        </section></div>`;
    } else if (mt.days === 3) {
      const cols = [0, 1, 2].map((i) => dayOf(addDays(from, i))).map((pd) => {
        const items = [
          ...pd.shown.map((e) => ({ at: +new Date(e.start), o: 2, html: `<li><button type="button" class="mt2-ent" data-ent="${e._k}"><span class="mt2-ent-1"><b>${esc(entTitle(e))}</b><span class="c-dur">${esc(mtDur(new Date(e.end) - new Date(e.start)))}</span></span><span class="mt2-ent-2">${esc(mtRangeS(e.start, e.end))}${pd.after(e) ? afterTag : ''}</span></button></li>` })),
          ...pd.gaps.map((g, gi) => ({ at: +g.start, o: 1, html: `<li><button type="button" class="mt2-flag" data-gap="${+pd.d}:${gi}" title="${esc(mtRangeS(g.start, g.end))} · add time">${esc(mtDur(g.end - g.start))} gap · Review</button></li>` })),
          ...pd.overlaps.map((c, ci) => ({ at: +c.s, o: 0, html: `<li><button type="button" class="mt2-flag" data-ov="${+pd.d}:${ci}" title="${esc(mtRangeS(c.s, c.f))}">Overlap · ${esc(mtRangeS(c.s, c.f))} · Review</button></li>` })),
        ].sort((a, b) => a.at - b.at || a.o - b.o);
        return `<section class="mt2-col${sel(pd.d)}${isToday(pd.d) ? ' today' : ''}">
          <button type="button" class="mt2-colh" data-day="${+pd.d}" title="Open this day"><b>${esc(pd.d.toLocaleDateString([], { weekday: 'long' }))} ${pd.d.getDate()}</b><span>${pd.logged ? `${esc(mtDur(pd.logged))} logged` : 'Nothing logged'}</span></button>
          ${items.length ? `<ul class="mt2-list">${items.map((x) => x.html).join('')}</ul>` : '<p class="mt2-empty sm">No entries</p>'}</section>`;
      }).join('');
      html = `${coNote ? `<div class="mt2-filterline">${coNote}</div>` : ''}<div class="mt2-cols">${cols}</div>`;
    } else {
      const wd8 = Math.max(hm2min(wd.end) - hm2min(wd.start), 60) * 60000;
      const scale = Math.max(wd8, ...week.map((x) => x.logged));
      const rows = week.map((x) => `<li><button type="button" class="mt2-wrow${sel(x.d)}${isToday(x.d) ? ' today' : ''}" data-day="${+x.d}">
          <span class="c-day"><b class="dl">${esc(x.d.toLocaleDateString([], { weekday: 'long' }))}</b><b class="ds">${esc(x.d.toLocaleDateString([], { weekday: 'short' }))}</b> <span>${esc(x.d.toLocaleDateString([], { month: 'short', day: 'numeric' }))}</span></span>
          <span class="c-log">${x.logged ? `<b>${esc(mtDur(x.logged))}</b><span class="mt2-meter" aria-hidden="true"><i style="width:${Math.round((x.logged / scale) * 100)}%"></i></span>` : mtDash}</span>
          <span class="c-bill">${x.shown.length ? esc(mtDur(x.billable)) : mtDash}</span>
          <span class="c-n">${x.shown.length ? fmt(x.shown.length) : mtDash}</span>
          <span class="c-rev">${x.reviewN ? `<em class="rv-l">${esc(mtReviewText(x))}</em><em class="rv-s">${x.reviewN} to review</em>` : mtDash}${x.afterN ? `<small class="mt2-aftern">${x.afterN} after hours</small>` : ''}</span>
          <svg class="c-go" viewBox="0 0 20 20" aria-hidden="true"><path d="M8 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></li>`).join('');
      html = `<p class="mt2-wtot"><span><b>${esc(mtDur(weekLogged))}</b> logged</span><span class="mt2-bar-sep" aria-hidden="true"></span><span><b>${esc(mtDur(weekBill))}</b> billable</span>${coNote}</p>
        <div class="mt2-week"><div class="mt2-th" aria-hidden="true"><span>Day</span><span>Logged</span><span>Billable</span><span>Entries</span><span>Review</span><span></span></div><ul class="mt2-wrows">${rows}</ul></div>`;
    }
    if (mtState.layout === 'visual' && mt.days !== 1) {
      const days = Array.from({ length: mt.days }, (_, i) => dayOf(addDays(from, i)));
      html = `<p class="mt2-wtot"><span><b>${esc(mtDur(days.reduce((n, pd) => n + pd.logged, 0)))}</b> logged</span><span><b>${esc(mtDur(days.reduce((n, pd) => n + pd.billable, 0)))}</b> billable</span>${coNote}</p>${mtCalendar(days, all, wd)}`;
    }
    // Phones: a compact Mon–Sun picker replaces the Day sidebar (shown by CSS on phones in Day view).
    const picker = `<div class="mt2-picker" role="group" aria-label="Pick a day">${week.map((x) => `<button type="button" class="mt2-pk${sel(x.d)}${isToday(x.d) ? ' today' : ''}" data-day="${+x.d}" aria-pressed="${+x.d === +mt.anchor}"><span>${esc(x.d.toLocaleDateString([], { weekday: 'narrow' }))}</span><b>${x.d.getDate()}</b><small>${x.logged ? esc(mtDur(x.logged)) : '—'}</small>${x.reviewN ? '<i class="mt2-wd-dot" aria-hidden="true"></i>' : ''}</button>`).join('')}</div>`;
    $('mtBody').innerHTML = (mt.days === 1 ? picker : '') + html;
    // Calendar opens at the start of your work hours; earlier (overnight / early) entries are a scroll up.
    const cal = $('mtBody').querySelector('.mt5-calendar');
    if (cal) { const hourPx = (cal.querySelector('.mt5-column')?.offsetHeight || 0) / (Number(cal.querySelector('.mt5-grid').style.getPropertyValue('--cal-hours')) || 1); cal.scrollTop = Math.max(0, Number(cal.dataset.scrollMin) / 60 * hourPx - 8); }
    mtBind();
    renderMtTop(dayOf, today, fetchFrom, fetchTo);
    shadeHolidays($('mtBody'), from, to);
    if (keepY != null) window.scrollTo(0, keepY);
  }
  // ---------- My Scorecard (section 31) and Untracked Today (section 29) at the top of My Time ----------
  const sc = { week: '', data: null, key: '' };
  const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  async function renderMtTop(dayOf, today, fFrom, fTo) {
    const top = $('mtTop'); if (!top) return;
    // Untracked Today: gaps inside today's work hours, up to now. Use opens the entry pre-filled.
    let untracked = '';
    const now = new Date();
    if (+today >= +fFrom && +today < +fTo) {
      const gaps = dayOf(today).gaps.map((g) => ({ start: new Date(g.start), end: new Date(Math.min(+g.end, +now)) })).filter((g) => g.end - g.start >= 5 * 60000);
      const total = gaps.reduce((n, g) => n + (g.end - g.start), 0);
      // Suggestion per gap (section 29): the ticket you were working when the gap started (the last
      // Working on This before it), else a ticket you saved a note or time on during it.
      let acts = [];
      try { acts = (await api(`/work/today?since=${encodeURIComponent(today.toISOString())}`)).activity || []; } catch { /* no suggestions */ }
      const w = myWorking();
      const guess = (g) => {
        const on = acts.filter((a) => a.kind === 'working' && new Date(a.at) <= g.end).pop();
        const during = acts.find((a) => new Date(a.at) >= g.start && new Date(a.at) <= g.end);
        const a = on || during || (w?.since && new Date(w.since) < g.end ? { ticketId: w.id ?? w.ticketId, summary: w.summary } : null);
        return a ? { id: Number(a.ticketId), summary: a.summary || '' } : null;
      };
      const sugg = (g) => { const x = guess(g); return x ? `<small>Probably #${x.id}${x.summary ? ` · ${esc(shortText(x.summary, 40))}` : ''}</small>` : ''; };
      if (gaps.length) untracked = `<section class="mt-untracked card"><h3>Untracked Today <b>${esc(mtDur(total))}</b></h3><ul>${gaps.map((g, i) => `<li><span><b>${esc(tmS(g.start))}–${esc(tmS(g.end))}</b> · ${esc(mtDur(g.end - g.start))}${sugg(g)}</span><button type="button" class="btn ghost sm" data-ut="${i}">Use</button></li>`).join('')}</ul></section>`;
      // Last 30 minutes of the shift: one quiet banner, dismissed for the day.
      const wd = mtLast?.wd, endMin = wd ? hm2min(wd.end) : null, nowMin = now.getHours() * 60 + now.getMinutes();
      const dismissed = localStorage.getItem('dispatch.untrackedBanner') === ymdOf(today);
      if (total >= 15 * 60000 && endMin != null && wd.days.includes(today.getDay()) && nowMin >= endMin - 30 && nowMin <= endMin && !dismissed) {
        untracked = `<div class="mt-banner" role="status"><span><b>${esc(mtDur(total))} Untracked Today</b></span><button type="button" class="link-btn" id="mtBannerGo">Review</button><button type="button" class="icon-btn" id="mtBannerX" aria-label="Dismiss for today">×</button></div>` + untracked;
      }
      top._gaps = gaps.map((g) => ({ ...g, pick: guess(g) }));
    }
    top.innerHTML = `<section class="mt-score card" id="mtScore"></section>${untracked}`;
    if (sc.data && sc.key === sc.week) { /* drawn below from what we have */ } else sectionState('mtScore', 'loading', { lines: 3, height: 22 });
    top.querySelectorAll('[data-ut]').forEach((b) => b.addEventListener('click', () => { const g = top._gaps[Number(b.dataset.ut)]; openQuickTime(g.start, g.end, mtLast?.data?.entries || [], g.pick ? 'ticket' : undefined, g.pick); }));
    $('mtBannerGo')?.addEventListener('click', () => top.querySelector('.mt-untracked')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    $('mtBannerX')?.addEventListener('click', () => { localStorage.setItem('dispatch.untrackedBanner', ymdOf(today)); top.querySelector('.mt-banner')?.remove(); });
    renderScorecard();
  }
  async function renderScorecard() {
    const box = $('mtScore'); if (!box) return;
    const key = sc.week;
    if (sc.key !== key || !sc.data) {
      try { sc.data = await api(`/mytime/scorecard${sc.week ? `?week=${sc.week}` : ''}`, { signal: latest('scorecard') }); sc.key = key; }
      catch (e) { if (aborted(e)) return; sectionState('mtScore', 'error', { msg: plainErr(e, 'your scorecard'), retry: () => { sc.key = '-'; renderScorecard(); } }); return; }
    }
    const d = sc.data, m = d.me, goal = d.goal;
    const wkS = new Date(d.weekStart), label = `${wkS.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${new Date(+new Date(d.weekEnd) - 1).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
    const pct = m.noTime ? null : m.pct ?? 0;
    const maxH = Math.max(8, ...m.daily.map((x) => x.hours));
    const el = $('mtScore'); if (!el) return;
    el.innerHTML = `<header class="sc-head"><h3>My Scorecard</h3><span class="hint">${esc(label)}</span>${d.source === 'sample' ? '<span class="src-tag">sample</span>' : ''}
        <div class="sc-nav"><button type="button" class="btn ghost sm" data-scw="-7">Previous Week</button><button type="button" class="btn ghost sm" data-scw="0"${d.isCurrentWeek ? ' aria-pressed="true"' : ''}>This Week</button><button type="button" class="btn ghost sm" data-scw="7">Next Week</button></div></header>
      <div class="sc-grid">
        <div class="sc-pct ${pct == null ? '' : pct >= goal ? 'ok' : 'low'}"><b>${pct == null ? 'No time logged' : `${pct}%`}</b><span>${esc(d.metric.label)} · goal ${goal}%</span></div>
        <div class="sc-kpi"><b>${m.logged.toFixed(1)} h</b><span>Logged</span></div>
        <div class="sc-kpi"><b>${m.billable.toFixed(1)} h</b><span>Billable</span></div>
        <div class="sc-kpi"><b>${fmt(m.late)}</b><span>Late Entries</span></div>
        <div class="sc-days" aria-label="Hours by day">${m.daily.map((x, i) => `<span title="${esc(new Date(d.days[i].start).toLocaleDateString([], { weekday: 'long' }))}: ${x.hours} h, ${x.billable} billable"><i style="height:${Math.round((x.hours / maxH) * 100)}%"><i style="height:${x.hours ? Math.round((x.billable / x.hours) * 100) : 0}%"></i></i><small>${esc(new Date(d.days[i].start).toLocaleDateString([], { weekday: 'narrow' }))}</small></span>`).join('')}</div>
        <div class="sc-trend"><span>Last 4 Weeks</span>${m.trend.map((p, i) => `<b title="Week of ${esc(new Date(d.trendWeeks[i]).toLocaleDateString([], { month: 'short', day: 'numeric' }))}">${p == null ? '—' : `${p}%`}</b>`).join('')}</div>
      </div>`;
    el.querySelectorAll('[data-scw]').forEach((b) => b.addEventListener('click', () => {
      const n = Number(b.dataset.scw);
      if (!n) sc.week = ''; else { const base = new Date(sc.data.weekStart); base.setDate(base.getDate() + n + 1); sc.week = ymdOf(base); }
      sc.data = null; sectionState(el, 'loading', { lines: 3, height: 22 }); renderScorecard();
    }));
  }
  // ---------- Holiday shading (section 17): visual only ----------
  const holCache = new Map();
  async function shadeHolidays(root, from, to) {
    if (!root) return;
    const wknd = (d) => d.getDay() === 0 || d.getDay() === 6;
    root.querySelectorAll('.mt5-column[data-date]').forEach((el) => { const [y, m, dd] = el.dataset.date.split('-').map(Number); el.classList.toggle('is-weekend', wknd(new Date(y, m - 1, dd))); });
    root.querySelectorAll('.mt5-dayhead[data-day]').forEach((el) => el.classList.toggle('is-weekend', wknd(new Date(Number(el.dataset.day)))));
    const region = lsGet('holidayRegion') === 'other' ? 'other' : 'utah';
    const k = `${ymdOf(from)}|${ymdOf(to)}|${region}`;
    let list = holCache.get(k);
    if (!list) { try { list = (await api(`/holidays?from=${ymdOf(addDays(from, -7))}&to=${ymdOf(addDays(to, 7))}&region=${region}`)).holidays; holCache.set(k, list); } catch { return; } }
    const by = new Map(list.map((h) => [h.date, h]));
    root.querySelectorAll('[data-day]').forEach((el) => {
      const h = by.get(ymdOf(new Date(Number(el.dataset.day)))); if (!h) return;
      el.classList.add(h.half ? 'is-halfday' : 'is-holiday'); el.title = `${h.name}${h.half ? ' · half day' : ''}`;
    });
    root.querySelectorAll('.mt5-column[data-date], [data-ymd]').forEach((el) => {
      const h = by.get(el.dataset.date || el.dataset.ymd); if (!h) return;
      el.classList.add(h.half ? 'is-halfday' : 'is-holiday'); el.title = `${h.name}${h.half ? ' · half day' : ''}`;
    });
    // Calendar headers say which holiday it is, so the shading isn't a guess.
    root.querySelectorAll('.mt5-dayhead[data-day]').forEach((el) => {
      const h = by.get(ymdOf(new Date(Number(el.dataset.day)))); if (!h || el.querySelector('.mt5-hol')) return;
      el.insertAdjacentHTML('beforeend', `<em class="mt5-hol">${esc(h.name)}${h.half ? ' · Half Day' : ''}</em>`);
    });
  }
  const mtRangeLblWeek = (s) => { const e = addDays(s, 6); return s.getMonth() === e.getMonth() ? `${s.toLocaleDateString([], { month: 'short' })} ${s.getDate()}–${e.getDate()}` : `${s.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${e.toLocaleDateString([], { month: 'short', day: 'numeric' })}`; };
  function mtGo(days, anchor) { if (days) mt.days = days; if (anchor) mt.anchor = dayStart(anchor); $('mtPop').hidden = true; renderMyTime(); }
  function mtBind() {
    const box = $('mtBody'), L = mtLast;
    box.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => mtGo(b.closest('.mt2-picker, .mt2-side') ? null : 1, new Date(Number(b.dataset.day)))));
    box.querySelectorAll('[data-ent]').forEach((b) => b.addEventListener('click', () => { mtState.scroll = window.scrollY; showEntryPop(L.byId.get(b.dataset.ent), b); }));
    box.querySelectorAll('[data-cal-add]').forEach((b) => b.addEventListener('click', () => { const start = new Date(Number(b.dataset.calAdd)); openQuickTime(start, new Date(+start + 30 * 60000), L.data.entries); }));
    box.querySelectorAll('[data-cal-overlap]').forEach((b) => b.addEventListener('click', () => { const cluster = L.calendarGroups?.get(b.dataset.calOverlap); if (cluster) showOverlapPop(cluster, b); }));
    box.querySelectorAll('[data-gap]').forEach((b) => b.addEventListener('click', () => { const [d, gi] = b.dataset.gap.split(':').map(Number); const g = L.dayOf(new Date(d)).gaps[gi]; if (g) { mtState.scroll = window.scrollY; openQuickTime(g.start, g.end, L.data.entries); } }));
    box.querySelectorAll('[data-ov]').forEach((b) => b.addEventListener('click', () => { const [d, ci] = b.dataset.ov.split(':').map(Number); const c = L.dayOf(new Date(d)).overlaps[ci]; if (c) showOverlapPop(c, b); }));
    box.querySelector('.mt2-review .mt2-rv')?.addEventListener('click', () => box.querySelector('.mt2-review .mt2-iss')?.click());
    box.querySelector('[data-more]')?.addEventListener('click', (e) => { e.currentTarget.closest('.mt2-review').classList.add('open'); });
    box.querySelectorAll('[data-clearco]').forEach((b) => b.addEventListener('click', () => { mtState.co = ''; renderMyTime(); }));
    box.querySelector('[data-add-day]')?.addEventListener('click', () => { const s = new Date(+mt.anchor + hm2min(L.wd.start) * 60000); openQuickTime(s, new Date(+s + 30 * 60000), L.data.entries); });
  }
  // Overlap: the affected entries together; pick one to open it.
  function showOverlapPop(c, anchor) {
    const pop = $('mtPop');
    pop.innerHTML = `<div class="mtc-pop-h"><b>Overlapping Entries</b><button type="button" class="icon-btn" id="mtPopX" aria-label="Close">×</button></div>
      <p class="hint">${esc(mtRangeS(c.s, c.f))} · ${c.items.length} entries. Pick one to change its start or end.</p>
      <ul class="mt2-ovlist">${c.items.map((x) => `<li><button type="button" class="mt2-ovrow" data-ovent="${x.e._k}"><span><b>${esc(entTitle(x.e))}</b><small>${esc(mtRangeS(x.e.start, x.e.end))}${mtCoOf(x.e) ? ` · ${esc(mtCoOf(x.e))}` : ''}</small></span><span class="c-dur">${esc(mtDur(new Date(x.e.end) - new Date(x.e.start)))}</span></button></li>`).join('')}</ul>`;
    placeMtPop(anchor);
    $('mtPopX').addEventListener('click', () => { pop.hidden = true; });
    pop.querySelectorAll('[data-ovent]').forEach((b) => b.addEventListener('click', () => showEntryPop(mtLast.byId.get(b.dataset.ovent), anchor)));
  }
  function placeMtPop(anchor) {
    const pop = $('mtPop'); pop.hidden = false;
    if (isPhone()) { pop.style.left = ''; pop.style.top = ''; return; } // bottom sheet (CSS)
    const r = anchor.getBoundingClientRect(), host = $('mytime').getBoundingClientRect();
    const w = 320; let left = r.right - host.left + 8; if (r.right + w + 16 > window.innerWidth) left = Math.min(r.left - host.left, window.innerWidth - host.left - w - 12);
    pop.style.left = `${Math.max(8, left)}px`; pop.style.top = `${Math.max(8, r.bottom - host.top + 6)}px`;
  }
  // Entry details (click an entry): ticket, exact times, notes; Open ticket to change it.
  function showEntryPop(e, anchor) {
    const pop = $('mtPop'); if (!e) return;
    const s = new Date(e.start), f = new Date(e.end);
    pop.innerHTML = `<div class="mtc-pop-h"><b>${esc(entTitle(e))}</b><button type="button" class="icon-btn" id="mtPopX" aria-label="Close">×</button></div>
      <p>${esc(s.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))} · <b>${esc(tmS(s))} – ${esc(tmS(f))}</b> · ${esc(durS(f - s))}${+dayStart(s) !== +dayStart(f) ? ' <span class="hint">(past midnight)</span>' : ''}</p>
      ${e.ticketId ? `<p class="hint">#${e.ticketId}${e.company ? ` · ${esc(e.company)}` : ''}</p>` : e.internal ? '<p class="hint">Internal time</p>' : ''}
      ${e.workType ? `<p class="hint">${esc(e.workType)}${e.billable ? ' · billable' : ' · not billed'}</p>` : ''}
      ${e.notes ? `<p class="mtc-pop-notes">${esc(shortText(e.notes, 240))}</p>` : ''}
      <div class="mtc-pop-act">${e.ticketId ? `<button type="button" class="btn sm" data-open="${e.ticketId}">Open Ticket to Edit</button>` : '<span class="hint">Change internal time in ConnectWise for now.</span>'}</div>`;
    placeMtPop(anchor);
    $('mtPopX').addEventListener('click', () => { pop.hidden = true; });
    pop.querySelector('[data-open]')?.addEventListener('click', (ev) => { pop.hidden = true; openTicket(Number(ev.target.dataset.open)); });
  }
  document.addEventListener('pointerdown', (e) => { const pop = $('mtPop'); if (pop && !pop.hidden && !e.target.closest('#mtPop, [data-ent], [data-ov]')) pop.hidden = true; });

  // Views: 'queue' (a tab), 'mytime' (calendar), 'admin' (Admin dashboard, admins only).
  function setView(v) { state.lastSig = null;
    document.getElementById('osbDockFixed')?.remove(); document.getElementById('osVisitDock')?.remove(); document.body.classList.remove('os-docked', 'os-docked-site');
    if (v === 'admin' && !isAdmin) v = 'queue';
    state.view = v;
    setNewLbl();
    $('mytimeBtn').setAttribute('aria-pressed', String(v === 'mytime'));
    $('adminBtn').setAttribute('aria-pressed', String(v === 'admin'));
    if (v !== 'admin' && location.hash === '#admin') history.replaceState(null, '', location.pathname);
    if (v === 'queue') { renderAll(); return; }
    $('pageHead').hidden = true;
    renderCompanyCard();
    showParts([v]);
    $('banner').hidden = true;
    renderQueues();
    if (v === 'admin') renderAdmin(); else renderMyTime();
  }

  // Page order: the list (or gauges) first, team numbers last.
  function applyLayout() {
    const order = { incidents: 0, kpis: 1, listToggle: 2, list: 3, gbToggle: 4, gaugeBoard: 5, team: 6 };
    Object.entries(order).forEach(([id, n]) => { $(id).style.order = n; });
  }

  // ---------- My tickets: only tickets assigned to the signed-in tech, every board ----------
  let mineData = null;
  const mineState = { search: '', sort: 'sla', tab: 'all', page: 0 };
  const MINE_PAGE = 25;
  async function loadMine(fresh) {
    if (!mineData) $('mineBody').innerHTML = '<tr><td colspan="9"><div class="skeleton"></div></td></tr>';
    try {
      mineData = await api('/mytickets' + (fresh ? '?fresh=1' : ''));
      renderMine();
    } catch (err) {
      $('mineBody').innerHTML = `<tr><td colspan="9" class="empty">${esc(err.message)}</td></tr>`;
    }
  }
  // Same tests as the page header numbers.
  const mineTabs = () => [
    ['all', 'All Open', () => true],
    ['late', 'Overdue', (t) => t.minsToResolve != null && t.minsToResolve < 0 && !t.sla?.paused],
    ['today', 'Due Today', (t) => t.minsToResolve != null && t.minsToResolve >= 0 && new Date(t.resolveBy) < addDays(dayStart(new Date()), 1)],
    ['old', '7+ Days Old', (t) => t.ageDays >= 7],
  ];
  const mineScoped = () => (mineData?.tickets || []).filter((t) => !company.name || isCompany(t));
  function renderMine() {
    if (!mineData || state.view !== 'queue' || qType() !== 'mine') return;
    const q = mineState.search.trim().toLowerCase();
    // SLA due soonest: most late first, then least time left; paused and no-SLA tickets last.
    const slaMins = dueKey;
    const sorts = {
      sla: (a, b) => slaMins(a) - slaMins(b) || b.ageDays - a.ageDays,
      age: (a, b) => b.ageDays - a.ageDays,
      idle: (a, b) => b.idleDays - a.idleDays,
      board: (a, b) => a.board.localeCompare(b.board) || slaMins(a) - slaMins(b),
    };
    $('phNum').textContent = `Assigned to ${mineData.me?.name || mineData.me?.identifier || 'you'}`;
    const base = mineScoped();
    const tabs = mineTabs();
    if (!tabs.some(([k]) => k === mineState.tab)) mineState.tab = 'all';
    $('mineTabs').innerHTML = tabs.map(([k, label, test]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${mineState.tab === k}">${label}<span class="mt-n">${fmt(base.filter(test).length)}</span></button>`).join('');
    $('mineTabs').querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { mineState.tab = b.dataset.tab; mineState.page = 0; renderMine(); }));
    const test = tabs.find(([k]) => k === mineState.tab)[2];
    const rows = base.filter(test)
      .filter((t) => !q || `${t.id} ${t.summary} ${t.company} ${t.contact} ${t.status} ${t.board}`.toLowerCase().includes(q))
      .sort(sorts[mineState.sort]);
    const pages = Math.max(1, Math.ceil(rows.length / MINE_PAGE));
    mineState.page = Math.min(mineState.page, pages - 1);
    const from = mineState.page * MINE_PAGE, shown = rows.slice(from, from + MINE_PAGE);
    const mcols = mineT.columns();
    mineT.head(mcols);
    $('mineBody').innerHTML = shown.map((t) => `
      <tr tabindex="0" data-id="${t.id}" class="${state.openId === t.id ? 'selected' : ''}">${isPhone() ? phoneCell(t, mcols.length, { board: true, noAssignee: true }) : mineT.cells(t, mcols)}</tr>`).join('') || `<tr><td colspan="${mcols.length}" class="empty">${mineData.tickets.length ? (q ? 'No tickets match your search.' : 'Nothing here.') : 'Nothing assigned to you right now.'}</td></tr>`;
    $('mineFoot').hidden = !rows.length;
    $('minePageInfo').textContent = `${fmt(from + 1)}–${fmt(from + shown.length)} of ${fmt(rows.length)} ticket${rows.length === 1 ? '' : 's'}`;
    $('minePrev').disabled = mineState.page === 0;
    $('mineNext').disabled = mineState.page >= pages - 1;
    bindRows($('mineTable'));
  }
  $('minePrev').addEventListener('click', () => { mineState.page = Math.max(0, mineState.page - 1); renderMine(); $('mineView').scrollIntoView({ block: 'start', behavior: 'smooth' }); });
  $('mineNext').addEventListener('click', () => { mineState.page++; renderMine(); $('mineView').scrollIntoView({ block: 'start', behavior: 'smooth' }); });

  // ---------- My time: log time for a gap ----------
  let qtRange = null;
  // Add time: internal time (breaks, proactive work… = ConnectWise charge codes) or time on a ticket (Della, 2026-11-25).
  const qt = { kind: 'ticket', codes: null, code: null };
  function qtKind(k) {
    qt.kind = k;
    document.querySelectorAll('.qt-kind [data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === k)));
    $('qtSym').hidden = k !== 'acme';
    document.querySelectorAll('#qt .qt-tk').forEach((x) => { x.hidden = k === 'acme'; });
    $('qtHint').textContent = k === 'acme' ? 'Saved to your ConnectWise time as internal time (not billed).' : 'Saved as a ConnectWise time entry on the ticket.';
    $('qtNotes').placeholder = k === 'acme' ? 'Optional · e.g. updated the onboarding checklist' : 'What did you do?';
    qtSaveLabel();
    qtTitle();
  }
  function qtSaveLabel() { const id = Number($('qtTicket')?.value) || 0; $('qtSave').textContent = qt.kind === 'acme' ? 'Save Internal Time' : id ? `Save Time to #${id}` : 'Save Time Entry'; }
  $('qtTicket').addEventListener('change', qtSaveLabel);
  $('qt').addEventListener('input', () => { delete qt.idem; });
  function qtTitle() { const [s, e] = qtTimes(); if (!isNaN(s) && !isNaN(e)) $('qtTitle').textContent = `${qt.kind === 'acme' ? (qt.code?.name || 'Internal Time') : 'Log Time'} · ${tmS(s)}–${tmS(e)}`; $('qtWhen').textContent = isNaN(s) ? '' : s.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }); }
  // internal codes, grouped so the everyday ones are a tap away (Della, 2026-11-25). Groups go by name, so
  // codes added later in ConnectWise land in the right group (or "Other").
  const QT_GROUPS = [
    { key: 'day', label: 'Everyday', test: /break|proactive|meeting|training|travel|onsite planning/i, open: true },
    { key: 'off', label: 'Time Off', test: /vacation|sick|pto|personal time|holiday|bereavement/i },
    { key: 'admin', label: 'Admin & Internal', test: /./ },
  ];
  // "Work Break (Paid Time)" -> name "Work Break", note "paid time": the extra words go small under the name.
  const codeParts = (n) => { const m = String(n).replace(/\.$/, '').match(/^(.*?)\s*\(([^)]+)\)\s*$/); return m ? [m[1], m[2].toLowerCase()] : [String(n).replace(/\.$/, ''), '']; };
  const codeRecent = () => String(lsGet('acmeRecent') || '').split(',').map(Number).filter(Boolean);
  function codeBtn(c) {
    const [name, note] = codeParts(c.name);
    return `<button type="button" class="qt-code" role="radio" data-code="${c.id}" aria-checked="${qt.code?.id === c.id}" title="${esc(c.name)}"><span>${esc(name.replace(/\\/g, '/'))}</span>${note ? `<small>${esc(note)}</small>` : ''}</button>`;
  }
  async function loadQtCodes() {
    try { if (!qt.codes) qt.codes = (await api('/time/codes')).codes; }
    catch (err) { $('qtCodes').innerHTML = `<span class="hint">${esc(err.message)}</span>`; return; }
    if (!qt.code) { const last = Number(lsGet('acmeCode')); qt.code = qt.codes.find((c) => c.id === last) || null; }
    if (!qt.codes.length) { $('qtCodes').innerHTML = '<span class="hint">No internal codes in ConnectWise yet.</span>'; return; }
    const groups = QT_GROUPS.map((g) => ({ ...g, list: [] }));
    qt.codes.forEach((c) => groups.find((g) => g.test.test(c.name)).list.push(c));
    const recent = codeRecent().map((id) => qt.codes.find((c) => c.id === id)).filter(Boolean).slice(0, 3);
    $('qtCodes').innerHTML = (recent.length ? `<div class="qt-group qt-recent"><div class="qt-gh">Recent</div><div class="qt-grid">${recent.map(codeBtn).join('')}</div></div>` : '')
      + groups.filter((g) => g.list.length).map((g) => {
        const open = g.open || g.list.some((c) => c.id === qt.code?.id) || lsGet(`qtGroup.${g.key}`) === '1';
        return `<details class="qt-group" data-g="${g.key}"${open ? ' open' : ''}><summary class="qt-gh">${esc(g.label)} <span class="hint">${fmt(g.list.length)}</span></summary><div class="qt-grid">${g.list.map(codeBtn).join('')}</div></details>`;
      }).join('');
    $('qtCodes').querySelectorAll('details.qt-group').forEach((d) => d.addEventListener('toggle', () => lsSet(`qtGroup.${d.dataset.g}`, d.open ? '1' : '0')));
    $('qtCodes').querySelectorAll('[data-code]').forEach((b) => b.addEventListener('click', () => {
      qt.code = qt.codes.find((c) => c.id === Number(b.dataset.code));
      $('qtCodes').querySelectorAll('[data-code]').forEach((x) => x.setAttribute('aria-checked', String(Number(x.dataset.code) === qt.code.id)));
      $('qtPicked').textContent = qt.code.name; $('qtPicked').hidden = false;
      qtTitle();
    }));
    $('qtPicked').textContent = qt.code?.name || ''; $('qtPicked').hidden = !qt.code;
  }
  async function openQuickTime(start, end, recentEntries = [], kind, pick = null) {
    qtRange = { day: dayStart(start) };
    $('qtDate').value = localDate(start);
    $('qtStart').value = hhmm(start);
    $('qtEnd').value = hhmm(end);
    $('qtNotes').value = '';
    $('qtNext').value = '';
    $('qtSave').disabled = false;
    $('qt').hidden = false; $('qtScrim').hidden = false;
    qtKind(kind || lsGet('qtKind') || 'ticket');
    qtHours();
    loadQtCodes();
    (qt.kind === 'acme' ? $('qtCodes') : $('qtTicket')).focus?.();
    // Ticket choices: my open tickets, then tickets I logged time on recently.
    try {
      if (!mineData) mineData = await api('/mytickets');
      const seen = new Set();
      const opts = [];
      mineData.tickets.forEach((t) => { if (!seen.has(t.id)) { seen.add(t.id); opts.push(`<option value="${t.id}">#${t.id} · ${esc(t.summary)} (${esc(t.company)})</option>`); } });
      const recent = recentEntries.filter((e) => e.ticketId && !seen.has(e.ticketId));
      const recentOpts = [];
      recent.forEach((e) => { if (!seen.has(e.ticketId)) { seen.add(e.ticketId); recentOpts.push(`<option value="${e.ticketId}">#${e.ticketId} · ${esc(e.summary || '')}${e.company ? ` (${esc(e.company)})` : ''}</option>`); } });
      $('qtTicket').innerHTML = '<option value="">Pick a ticket…</option>'
        + (opts.length ? `<optgroup label="My open tickets">${opts.join('')}</optgroup>` : '')
        + (recentOpts.length ? `<optgroup label="Recently worked">${recentOpts.join('')}</optgroup>` : '');
      // Untracked Today › Use: the ticket you were on in that gap is picked (you can change it).
      if (pick?.id) {
        if (!seen.has(pick.id)) $('qtTicket').insertAdjacentHTML('beforeend', `<optgroup label="Worked Today"><option value="${pick.id}">#${pick.id} · ${esc(pick.summary || '')}</option></optgroup>`);
        $('qtTicket').value = String(pick.id); $('qtTicket').dispatchEvent(new Event('change'));
      }
    } catch (err) { $('qtTicket').innerHTML = `<option value="">${esc(err.message)}</option>`; }
    try {
      if (!timeOptions) timeOptions = await api('/timeoptions');
      const saved = lsGet('workType');
      $('qtWorkType').innerHTML = timeOptions.workTypes.map((w) => `<option value="${w.id}" data-bill="${esc(w.billable)}" ${String(w.id) === saved ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
      $('qtBillable').innerHTML = timeOptions.billable.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
      const b = $('qtWorkType').selectedOptions[0]?.dataset.bill; if (b) $('qtBillable').value = b;
    } catch { /* fields stay empty; ConnectWise uses defaults */ }
  }
  function qtTimes() {
    const day = $('qtDate').value ? new Date(`${$('qtDate').value}T00:00`) : qtRange.day;
    const s = new Date(day.getTime() + hm2min($('qtStart').value) * 60000);
    const e = new Date(day.getTime() + hm2min($('qtEnd').value) * 60000);
    if (e < s) e.setDate(e.getDate() + 1);
    return [s, e];
  }
  function qtHours() { const [s, e] = qtTimes(); const h = (e - s) / 3600000; $('qtHours').textContent = isNaN(h) ? '—' : h.toFixed(2); qtTitle(); }
  function closeQuickTime() { $('qt').hidden = true; $('qtScrim').hidden = true; }

  // ---------- + New: quickly create a ticket or add a note to any ticket ----------
  const qk = { tab: 'ticket', options: null, companies: [], companyId: null, ticket: null, findSeq: 0, findTimer: null, results: [] };
  // New Ticket defaults (section 4): each fresh form starts on Helpdesk with all three options off.
  // A form with a draft (closed without creating, or a failed save) keeps its draft and choices.
  qk.fresh = true;
  function qkDefaults() {
    ['qkAssign', 'qkOpenAfter', 'qkWorking'].forEach((id) => { $(id).checked = false; $(id).disabled = false; });
    delete qk.beforeWorking;
    const hd = qk.options?.boards.find((b) => /^help\s*-?\s*desk$/i.test(b.name));
    if (hd) $('qkBoard').value = String(hd.id);
    qk.fresh = false;
  }
  // I'm Working on This selects both other options; clearing it restores what they were.
  $('qkWorking').addEventListener('change', () => {
    if ($('qkWorking').checked) {
      qk.beforeWorking = { assign: $('qkAssign').checked, open: $('qkOpenAfter').checked };
      $('qkAssign').checked = true; $('qkOpenAfter').checked = true;
    } else if (qk.beforeWorking) {
      $('qkAssign').checked = qk.beforeWorking.assign; $('qkOpenAfter').checked = qk.beforeWorking.open; delete qk.beforeWorking;
    }
  });
  ['qkAssign', 'qkOpenAfter'].forEach((id) => $(id).addEventListener('change', () => { if ($('qkWorking').checked && !$(id).checked) { $('qkWorking').checked = false; delete qk.beforeWorking; } }));
  function openQuick(tab) {
    closeQuickTime();
    document.querySelector('details.menu[open]')?.removeAttribute('open');
    $('qk').hidden = false; $('qkScrim').hidden = false;
    // A ticket open in the panel? Add note goes straight to it.
    const t = tab || (state.openId ? 'note' : 'ticket');
    qkTab(t);
    loadQuickOptions();
    loadQuickTemplates();
    addMics(['qkDesc', 'qkDescNext', 'qkText', 'qkNext', 'qtNotes']);
    if (t === 'note' && state.openId && (!qk.ticket || qk.ticket.id !== state.openId)) pickQuickTicket(state.openId);
    setTimeout(() => (t === 'ticket' ? $('qkCompany') : (qk.ticket ? $('qkText') : $('qkFind'))).focus(), 30);
  }
  function closeQuick() { $('qk').hidden = true; $('qkScrim').hidden = true; }
  function qkTab(tab) {
    qk.tab = tab;
    document.querySelectorAll('.qk-tabs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    $('qkTicket').hidden = tab !== 'ticket'; $('qkNote').hidden = tab !== 'note';
    if (tab === 'note' && !qk.ticket) showQuickResults('');
    if (tab === 'note' && $('qkTime').checked !== (lsGet('qkTimeOn') === '1')) { $('qkTime').checked = lsGet('qkTimeOn') === '1'; qkTimeToggle(false); }
    else if (tab === 'note' && $('qkTime').checked) qkTimeToggle(false);
  }
  async function loadQuickOptions() {
    try {
      if (!qk.options) qk.options = await api('/quick/options');
      const o = qk.options;
      // Default board: the one you used last, else the current tab's first board.
      // Default board: Helpdesk on every fresh form (section 4); a draft keeps the board it had.
      const cur = $('qkBoard').value;
      const hd = o.boards.find((b) => /^help\s*-?\s*desk$/i.test(b.name));
      $('qkBoard').innerHTML = o.boards.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
      $('qkBoard').value = String(cur || hd?.id || o.boards[0]?.id || '');
      if (!$('qkBoard').value && o.boards[0]) $('qkBoard').value = String(o.boards[0].id);
      if (qk.fresh) qkDefaults();
      const pcur = $('qkPriority').value;
      $('qkPriority').innerHTML = '<option value="">Board Default</option>' + o.priorities.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
      $('qkPriority').value = pcur || lsGet('qkPriority') || '';
    } catch (err) { $('qkTicketHint').textContent = err.message; }
  }
  // Note templates in both tabs (same templates as Time & notes).
  async function loadQuickTemplates() {
    try {
      const d = await allTemplates();
      const hidden = hiddenTpls();
      const opts = '<option value="">Template…</option>' + d.list.filter((x) => !hidden.includes(x.id)).map((x) => `<option value="${esc(x.id)}">${esc(x.name)}${x.mine ? ' (mine)' : ''}</option>`).join('');
      $('qkDescTpl').innerHTML = opts; $('qkNoteTpl').innerHTML = opts;
      qk.tpls = d.list;
    } catch { /* templates are optional */ }
  }
  function qkInsertTpl(sel, ta, vars, onType) {
    const tpl = (qk.tpls || []).find((x) => x.id === sel.value);
    sel.value = '';
    if (!tpl) return;
    const start = ta.value.trim() ? ta.value.replace(/\s+$/, '').length + 2 : 0;
    const text = fillVars(tpl.body, vars);
    ta.value = ta.value.trim() ? `${ta.value.replace(/\s+$/, '')}\n\n${text}` : text;
    if (onType) onType(tpl.noteType);
    if (!selectNextBlank(ta, start)) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    if (ta === $('qkText')) $('qkTplTip').hidden = !/\[[^\]\n]{1,60}\]/.test(ta.value);
  }
  const qkVarsNew = () => tplVars({ id: '', company: $('qkCompany').value, contact: $('qkContactName').value.trim(), summary: $('qkSummary').value });
  $('qkDescTpl').addEventListener('change', (e) => qkInsertTpl(e.target, $('qkDesc'), qkVarsNew()));
  $('qkNoteTpl').addEventListener('change', (e) => qkInsertTpl(e.target, $('qkText'), tplVars(qk.ticket || { id: '' }), (type) => {
    $('qkDiscussion').checked = type === 'discussion'; $('qkInternal').checked = type === 'internal'; $('qkResolution').checked = type === 'resolution';
  }));
  ['qkDesc', 'qkText'].forEach((id) => $(id).addEventListener('keydown', (e) => {
    const ta = e.target;
    if (e.key === 'Tab' && !e.shiftKey && /\[[^\]\n]{1,60}\]/.test(ta.value) && selectNextBlank(ta, ta.selectionEnd)) e.preventDefault();
  }));

  // New ticket: company search -> contacts.
  let qkCoTimer = null;
  $('qkCompany').addEventListener('input', () => {
    const v = $('qkCompany').value.trim();
    const hit = qk.companies.find((c) => c.name.toLowerCase() === v.toLowerCase());
    if (hit) { setQuickCompany(hit); return; }
    if (qk.companyId) { qk.companyId = null; resetQuickContact(); }
    clearTimeout(qkCoTimer);
    if (v.length < 2) return;
    qkCoTimer = setTimeout(async () => {
      try {
        const list = await api('/companies?q=' + encodeURIComponent(v));
        if ($('qkCompany').value.trim() !== v) return;
        qk.companies = list;
        $('qkCompanies').innerHTML = list.map((c) => `<option value="${esc(c.name)}"></option>`).join('');
        const exact = list.find((c) => c.name.toLowerCase() === v.toLowerCase());
        if (exact) setQuickCompany(exact);
      } catch { /* keep typing */ }
    }, 200);
  });
  // Leaving the box with a partial name that matches just one company picks it.
  $('qkCompany').addEventListener('change', () => {
    if (qk.companyId) return;
    const v = $('qkCompany').value.trim().toLowerCase();
    const hits = qk.companies.filter((c) => c.name.toLowerCase().includes(v));
    if (v && hits.length === 1) { $('qkCompany').value = hits[0].name; setQuickCompany(hits[0]); }
  });
  async function setQuickCompany(c) {
    if (qk.companyId === c.id) return;
    qk.companyId = c.id;
    resetQuickContact('Loading contacts…');
    try {
      const list = await api(`/companies/${c.id}/contacts`);
      if (qk.companyId !== c.id) return;
      qk.contacts = list;
      $('qkContactName').disabled = false;
      $('qkContactName').placeholder = list.length ? 'Start typing a name' : 'Type the contact’s name';
    } catch (err) { qk.contacts = []; $('qkContactName').disabled = false; $('qkContactName').placeholder = 'Type the contact’s name'; }
  }
  // Contact: suggestions from the company's directory as you type; any name can still be typed in full.
  function resetQuickContact(ph = 'Pick a company first') {
    qk.contacts = []; $('qkContact').value = ''; $('qkContactName').value = '';
    $('qkContactName').disabled = true; $('qkContactName').placeholder = ph; $('qkContactList').hidden = true;
  }
  let acSel = 0;
  function showContactList() {
    const v = $('qkContactName').value.trim().toLowerCase();
    const words = v.split(/\s+/).filter(Boolean);
    const hits = (qk.contacts || []).filter((x) => words.every((w) => `${x.name} ${x.email || ''}`.toLowerCase().includes(w))).slice(0, 8);
    const box = $('qkContactList');
    if (!hits.length) { box.hidden = true; return; }
    acSel = Math.min(acSel, hits.length - 1);
    box.innerHTML = hits.map((x, i) => `<button type="button" role="option" class="ac-item" data-id="${x.id}" aria-selected="${i === acSel}"><b>${esc(x.name)}</b>${x.email ? `<span>${esc(x.email)}</span>` : ''}</button>`).join('')
      + (v ? `<div class="ac-foot">Not listed? Keep typing — “${esc($('qkContactName').value.trim())}” will be used as typed.</div>` : '');
    box.hidden = false;
    box.querySelectorAll('.ac-item').forEach((b) => {
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', () => pickContact(hits.find((x) => String(x.id) === b.dataset.id)));
    });
  }
  function pickContact(x) {
    if (!x) return;
    $('qkContact').value = x.id; $('qkContactName').value = x.name; $('qkContactList').hidden = true;
  }
  $('qkContactName').addEventListener('input', () => {
    const v = $('qkContactName').value.trim().toLowerCase();
    const exact = (qk.contacts || []).find((x) => x.name.toLowerCase() === v);
    $('qkContact').value = exact ? exact.id : '';
    acSel = 0; showContactList();
  });
  $('qkContactName').addEventListener('focus', showContactList);
  $('qkContactName').addEventListener('blur', () => setTimeout(() => { $('qkContactList').hidden = true; }, 120));
  $('qkContactName').addEventListener('keydown', (e) => {
    const items = [...$('qkContactList').querySelectorAll('.ac-item')];
    if ($('qkContactList').hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); acSel = (acSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; showContactList(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { if (e.key === 'Enter') e.preventDefault(); if (e.key === 'Enter' || $('qkContactName').value.trim()) items[acSel]?.click(); }
    else if (e.key === 'Escape') { $('qkContactList').hidden = true; }
  });
  $('qkSummary').addEventListener('input', () => { $('qkSumCount').textContent = `${$('qkSummary').value.length}/100`; });
  async function createQuickTicket() {
    if (!qk.companyId) { toast('Pick a company from the list', true); $('qkCompany').focus(); return; }
    if (!$('qkSummary').value.trim()) { toast('Give the ticket a summary', true); $('qkSummary').focus(); return; }
    if (!$('qkDescNext').value.trim()) { toast('Add the next steps', true); $('qkDescNext').focus(); return; }
    if ($('qkCreate').dataset.busy) return;
    $('qkCreate').disabled = true; $('qkCreate').dataset.busy = '1';
    const idem = qk.createIdem || (qk.createIdem = newKey()); // a retry of the same form can't make a second ticket
    try {
      const r = await api('/tickets', { method: 'POST', idem, body: {
        companyId: qk.companyId, contactId: $('qkContact').value || null, contactName: $('qkContact').value ? null : ($('qkContactName').value.trim() || null), boardId: Number($('qkBoard').value),
        priorityId: $('qkPriority').value || null, summary: $('qkSummary').value, description: $('qkDesc').value, nextSteps: $('qkDescNext').value, assignMe: $('qkAssign').checked,
      } });
      lsSet('qkPriority', $('qkPriority').value);
      const working = $('qkWorking').checked, openAfter = $('qkOpenAfter').checked;
      toast(`Ticket #${r.id} created on ${r.board}`);
      delete qk.createIdem;
      ['qkCompany', 'qkSummary', 'qkDesc', 'qkDescNext'].forEach((id) => { $(id).value = ''; });
      $('qkSumCount').textContent = '0/100';
      qk.companyId = null; resetQuickContact();
      qk.fresh = true; qkDefaults(); // the next form starts fresh
      closeQuick();
      // I'm Working on This: only now that the ticket exists, switch to it (assign, In Progress, green).
      if (working) {
        const done = await takeTicket(r.id);
        if (done.ok) { loadPresence(); toast(`Working on #${r.id}${done.prev ? ` · #${done.prev} turned off` : ''}`); }
      }
      load(true); if (qType() === 'mine') loadMine(true);
      if (openAfter) openTicket(r.id, { full: true });
      // Both off: stay where you were.
    } catch (err) { toast(err.message, true); }
    $('qkCreate').disabled = false; delete $('qkCreate').dataset.busy;
  }
  ['qkCompany', 'qkSummary', 'qkDesc', 'qkDescNext', 'qkBoard', 'qkPriority'].forEach((id) => $(id)?.addEventListener('input', () => { delete qk.createIdem; }));

  // Add note: find a ticket (my tickets first, then search everything).
  function showQuickResults(q, items) {
    let html = '';
    if (!q) {
      const mine = (mineData?.tickets || []).slice(0, 8);
      html = mine.length ? '<div class="qk-res-label">My open tickets</div>' + mine.map((t) => qkRes(t)).join('') : '';
      if (!mineData) api('/mytickets').then((d) => { mineData = d; if (!$('qkFind').value.trim() && !qk.ticket) showQuickResults(''); }).catch(() => {});
    } else if (items) html = items.length ? items.map((t) => qkRes(t)).join('') : '<div class="hint">No tickets match.</div>';
    else html = '<div class="hint">Searching…</div>';
    $('qkResults').innerHTML = html;
    $('qkResults').querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => pickQuickTicket(Number(b.dataset.id))));
  }
  const qkRes = (t) => `<button type="button" class="qk-res" data-id="${t.id}"><span class="fi-id">#${t.id}</span><span class="fi-title">${esc(t.summary)}${t.closed ? ' <span class="fi-closed">Closed</span>' : ''}</span><span class="fi-meta">${esc([t.company, t.contact, t.board, t.status].filter(Boolean).join(' · '))}</span></button>`;
  $('qkFind').addEventListener('input', () => {
    const v = $('qkFind').value.trim();
    clearTimeout(qk.findTimer);
    const seq = ++qk.findSeq;
    if (v.replace(/^#/, '').length < 2) { showQuickResults(''); return; }
    showQuickResults(v);
    qk.findTimer = setTimeout(async () => {
      try { const r = await api('/search?q=' + encodeURIComponent(v)); if (seq === qk.findSeq && !qk.ticket) showQuickResults(v, r.results.slice(0, 10)); }
      catch (err) { if (seq === qk.findSeq) $('qkResults').innerHTML = `<div class="hint">${esc(err.message)}</div>`; }
    }, 220);
  });
  $('qkFind').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const num = $('qkFind').value.trim().replace(/^#/, '');
    if (/^\d{3,10}$/.test(num)) pickQuickTicket(Number(num));
    else $('qkResults').querySelector('[data-id]')?.click();
  });
  async function pickQuickTicket(id) {
    qk.findSeq++; clearTimeout(qk.findTimer); // ignore searches still on their way
    $('qkChosen').hidden = false;
    $('qkChosen').innerHTML = `<span>Loading #${id}…</span>`;
    $('qkResults').innerHTML = ''; $('qkFind').closest('label').hidden = true;
    try {
      const t = await api('/tickets/' + id);
      qk.ticket = t; qkSaveLabel();
      $('qkChosen').innerHTML = `<span><b>#${t.id}</b> ${esc(t.summary)}<span class="hint">${esc([t.company, t.contact, t.board, t.status].filter(Boolean).join(' · '))}</span></span>
        <span><button type="button" class="link-btn" id="qkOpenT">Open</button> · <button type="button" class="link-btn" id="qkChange">Change</button></span>`;
      $('qkOpenT').addEventListener('click', () => { closeQuick(); openTicket(t.id); });
      $('qkChange').addEventListener('click', resetQuickTicket);
      $('qkStatus').disabled = true;
      $('qkStatus').innerHTML = '<option value="">No Change</option>';
      if (t.boardId != null) {
        api(`/boards/${t.boardId}/statuses`).then((list) => {
          if (qk.ticket?.id !== t.id) return;
          $('qkStatus').innerHTML = '<option value="">No Change</option>' + list.filter((x) => x.id !== t.statusId).map((x) => `<option value="${x.id}" data-closed="${x.closed}">${esc(x.name)}${x.closed ? ' (closes ticket)' : ''}</option>`).join('');
          $('qkStatus').disabled = false;
        }).catch(() => {});
      }
      if (!$('qk').hidden && qk.tab === 'note') $('qkText').focus();
    } catch (err) {
      qk.ticket = null;
      $('qkChosen').innerHTML = `<span>${esc(err.message)}</span><button type="button" class="link-btn" id="qkChange">Pick Another</button>`;
      $('qkChange').addEventListener('click', resetQuickTicket);
    }
  }
  function resetQuickTicket() {
    qk.ticket = null; qkSaveLabel();
    $('qkChosen').hidden = true; $('qkFind').closest('label').hidden = false;
    $('qkFind').value = ''; $('qkStatus').innerHTML = '<option value="">No Change</option>'; $('qkStatus').disabled = true;
    showQuickResults(''); $('qkFind').focus();
  }
  // Optional time with the note.
  function qkTimes() {
    if (!$('qkStart').value || !$('qkEnd').value) return [null, null];
    const d = $('qkDate').value ? new Date(`${$('qkDate').value}T00:00`) : dayStart(new Date());
    const s = new Date(d.getTime() + hm2min($('qkStart').value) * 60000), e = new Date(d.getTime() + hm2min($('qkEnd').value) * 60000);
    if (e < s) e.setDate(e.getDate() + 1); // past midnight
    return [s, e];
  }
  function qkHours() { const [s, e] = qkTimes(); $('qkHours').textContent = s ? Math.max(0, (e - s) / 3600000 - (Number($('qkDeduct').value) || 0)).toFixed(2) : '—'; }
  ['qkStart', 'qkEnd', 'qkDate', 'qkDeduct'].forEach((id) => $(id).addEventListener('input', qkHours));
  $('qkEndNow').addEventListener('click', () => { $('qkEnd').value = hhmm(new Date()); qkHours(); });
  $('qkFromLast').addEventListener('click', async () => {
    try {
      const day = $('qkDate').value ? new Date(`${$('qkDate').value}T00:00`) : dayStart(new Date());
      const d = await fetchMyTime(day, addDays(day, 1), true);
      const last = d.entries.filter((e) => new Date(e.end) <= new Date()).sort((a, b) => new Date(b.end) - new Date(a.end))[0];
      if (!last) { toast('No time entered yet that day'); return; }
      $('qkStart').value = hhmm(new Date(last.end)); qkHours();
    } catch (err) { toast(err.message, true); }
  });
  // Time entry on/off is remembered for next time.
  async function qkTimeToggle(remember) {
    const on = $('qkTime').checked;
    if (remember) lsSet('qkTimeOn', on ? '1' : '0');
    $('qkTimeFields').hidden = !on;
    qkSaveLabel();
    $('qkTimeHint').textContent = on ? 'Saved as your ConnectWise time entry; the note goes on it' : 'Log time on this ticket along with the note';
    if (!on) return;
    if (!$('qkDate').value) $('qkDate').value = localDate(new Date());
    if (!$('qkEnd').value) $('qkEnd').value = hhmm(new Date());
    qkHours();
    try {
      if (!timeOptions) timeOptions = await api('/timeoptions');
      const saved = lsGet('workType');
      $('qkWorkType').innerHTML = timeOptions.workTypes.map((w) => `<option value="${w.id}" data-bill="${esc(w.billable)}" ${String(w.id) === saved ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
      $('qkBillable').innerHTML = timeOptions.billable.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
      const b = $('qkWorkType').selectedOptions[0]?.dataset.bill; if (b) $('qkBillable').value = b;
    } catch { /* ConnectWise defaults */ }
  }
  $('qkTime').addEventListener('change', () => qkTimeToggle(true));
  $('qkWorkType').addEventListener('change', () => { lsSet('workType', $('qkWorkType').value); const b = $('qkWorkType').selectedOptions[0]?.dataset.bill; if (b) $('qkBillable').value = b; });
  // The Save button always names the ticket the note/time goes to.
  function qkSaveLabel() { const on = $('qkTime').checked, id = qk.ticket?.id; $('qkSave').textContent = `${on ? 'Save note & time' : 'Save note'}${id ? ` to #${id}` : ''}`; }
  $('qk').addEventListener('input', () => { delete qk.idem; });
  async function saveQuickNote() {
    const t = qk.ticket;
    if (!t) { toast('Pick a ticket first', true); $('qkFind').focus(); return; }
    const text = $('qkText').value.trim();
    const flags = { discussion: $('qkDiscussion').checked, internal: $('qkInternal').checked, resolution: $('qkResolution').checked };
    const withTime = $('qkTime').checked;
    const st = $('qkStatus').selectedOptions[0];
    if (!text && !withTime && !st?.value) { toast('Write a note, or turn on Time entry', true); $('qkText').focus(); return; }
    const nextSteps = $('qkNext').value.trim();
    if ((text || withTime) && !nextSteps) { toast('Add the next steps', true); $('qkNext').focus(); return; }
    if (/\[[^\]\n]{1,60}\]/.test(text) && !confirm('The note still has [blanks] to fill in. Save anyway?')) return;
    if ((flags.discussion || flags.resolution) && text && !confirm('This note will be visible to the client (Discussion / Resolution). Save it?')) return;
    if (st?.dataset.closed === 'true' && !confirm(`Set #${t.id} to "${st.textContent.replace(' (closes ticket)', '')}"? This closes the ticket.`)) return;
    $('qkSave').disabled = true;
    const idem = qk.idem || (qk.idem = newKey());
    try {
      if (withTime) {
        const [s, e] = qkTimes();
        if (!s) throw new Error('Enter a start and end time');
        const r = await sendOrQueue(`/tickets/${t.id}/time`, { method: 'POST', idem, body: { start: s.toISOString(), end: e.toISOString(), deduct: Number($('qkDeduct').value) || 0, workTypeId: $('qkWorkType').value || null, billable: $('qkBillable').value || 'Billable', notes: text, nextSteps, ...flags } }, `Time entry · #${t.id}`, t.id);
        mtCache.clear();
        toast(r.queued ? `Offline · the time entry on #${t.id} will send when you’re back online` : `Saved ${r.hours.toFixed(2)} h on #${t.id}`);
      } else if (text) {
        const r = await sendOrQueue(`/tickets/${t.id}/notes`, { method: 'POST', idem, body: { text, nextSteps, ...flags } }, `Note · #${t.id}`, t.id);
        toast(r.queued ? `Offline · the note on #${t.id} will send when you’re back online` : `Note added to #${t.id}`);
      }
      if (st?.value) {
        await api(`/tickets/${t.id}/status`, { method: 'PATCH', body: { statusId: Number(st.value), expectedStatusId: t.statusId ?? undefined } });
        toast(`#${t.id} set to ${st.textContent.replace(' (closes ticket)', '')}`);
      }
      delete qk.idem;
      $('qkText').value = ''; $('qkNext').value = ''; $('qkTplTip').hidden = true;
      $('qkStart').value = ''; $('qkEnd').value = ''; $('qkDate').value = ''; $('qkDeduct').value = '0';
      closeQuick();
      load(true);
      if (state.openId === t.id) openTicket(t.id);
      resetQuickTicket();
    } catch (err) { toast(err.message, true); }
    $('qkSave').disabled = false;
  }
  $('qkResolution').addEventListener('change', () => { $('qkNoteHint').textContent = 'Discussion and Resolution notes can be seen by the client.'; });
  document.querySelectorAll('.qk-tabs button').forEach((b) => b.addEventListener('click', () => { qkTab(b.dataset.tab); (b.dataset.tab === 'ticket' ? $('qkCompany') : (qk.ticket ? $('qkText') : $('qkFind'))).focus(); }));
  ['qkClose', 'qkScrim'].forEach((id) => $(id).addEventListener('click', closeQuick));
  $('newBtn').addEventListener('click', () => (state.view === 'mytime' && isPhone() ? $('mtAdd').click() : openQuick()));
  $('qk').addEventListener('submit', (e) => { e.preventDefault(); if (qk.tab === 'ticket') createQuickTicket(); else saveQuickNote(); });
  // Ctrl+Enter saves from anywhere in the panel.
  $('qk').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('qk').requestSubmit(); } });

  // ---------- gauge boards (Service Board tab, Onsite gauges) ----------
  const gaugeCache = new Map(); // board -> response (+ _at)
  async function loadGauges(board, fresh) {
    try {
      const g = await api(`/gauges?board=${board}${fresh ? '&fresh=1' : ''}`);
      g._at = Date.now();
      gaugeCache.set(board, g);
      if (state.view === 'queue' && qConf().widgets === board) renderGauges(g);
    } catch (err) {
      if (qConf().widgets === board) $('gbGroups').innerHTML = `<p class="empty">Couldn’t load gauges: ${esc(err.message)}</p>`;
    }
  }
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
  const minsText = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
  function gCell(v, w, col) {
    if (v && typeof v === 'object' && v.stage) return slaCell({ sla: v });
    if (typeof v === 'string' && ISO_RE.test(v)) return esc(when(v));
    if ((w.columns || [])[col] === '#') return esc(v ?? '');
    if (typeof v === 'number' && (w.signed || []).includes(col)) return `<span class="${v < 0 ? 'due-text-past' : ''}">${v > 0 ? '+' : ''}${esc(fmt(v))}</span>`;
    if (typeof v === 'number' && (w.minCols || []).includes(col)) return esc(minsText(v));
    if (typeof v === 'number' && !Number.isInteger(v)) return esc(v.toFixed(2));
    if (typeof v === 'number') return esc(fmt(v));
    return esc(v ?? '');
  }
  function gBars(rows, unit, ranked) {
    const max = Math.max(...rows.map((r) => r.value ?? r.count), 1);
    return `<ol class="lb${ranked ? '' : ' plain'}">${rows.map((r, i) => { const v = r.value ?? r.count; return `
      <li class="${ranked && i < 3 ? `top top${i + 1}` : ''}${ranked && r.member && r.member.toLowerCase() === meId() ? ' me' : ''}">
        ${ranked ? `<span class="rank">${i + 1}</span>` : ''}
        <span class="lb-name" title="${esc(r.name)}">${esc(r.name)}</span>
        <span class="track"><span class="bar" style="width:${(v / max) * 100}%"></span></span>
        <span class="lb-val">${esc(Number.isInteger(v) ? fmt(v) : v.toFixed(1))}${unit ? esc(unit) : ''}</span>
      </li>`; }).join('') || '<li class="empty">Nothing yet.</li>'}</ol>`;
  }
  // Service Board shows only the essentials (the rest of the BrightGauge copy was trimmed for a cleaner page).
  const SERVICE_KEEP = ['immediate', 'overdueRes', 'todayReq', 'unassigned', 'untouched7', 'total', 'closedToday', 'onTime',
    'leaderboard', 'openedClosed', 'untouchedAll', 'aging'];
  const SERVICE_LABEL = { immediate: 'Priority 1 / Urgent', overdueRes: 'Past Due', todayReq: 'Due Today', unassigned: 'Unassigned', untouched7: 'Untouched 7+ Days',
    total: 'Open Tickets', closedToday: 'Closed Today', onTime: 'On Time This Week', leaderboard: 'Resolved This Week', openedClosed: 'Opened vs. Closed, Last 7 Days',
    untouchedAll: 'Untouched 7+ Days by Board', aging: 'Open Ticket Age', byTech: 'Open Tickets per Tech' };
  function renderGauges(g) {
    if (!g || !g.widgets) return;
    if (g.title === 'Service Board') {
      g = { ...g, widgets: SERVICE_KEEP.map((id) => g.widgets.find((w) => w.id === id)).filter(Boolean)
        .map((w) => ({ ...w, title: SERVICE_LABEL[w.id] || w.title, group: '', extra: false, quiet: true, note: w.kind === 'number' ? (w.id === 'onTime' ? w.note : '') : w.note, split: undefined })) };
    }
    const nums = g.widgets.filter((w) => w.kind === 'number');
    const groups = [];
    nums.forEach((w) => { const name = w.group || ''; let grp = groups.find((x) => x.name === name); if (!grp) groups.push(grp = { name, items: [] }); grp.items.push(w); });
    const tile = (w) => {
      const click = w.items && w.items.length;
      const tag = click ? 'button' : 'div';
      const split = (w.split || []).map((x) => `<span class="gb-split">${x.status ? `<span class="dot status-${x.status}" aria-hidden="true"></span>` : ''}${esc(x.label)} <b>${fmt(x.value)}</b></span>`).join('');
      const note = w.note || (!w.quiet && w.status && typeof w.value === 'number' && w.value > 0 ? STATUS_WORD[w.status] : '');
      return `<${tag} class="kpi" ${click ? `type="button" data-w="${esc(w.id)}" title="Show these tickets"` : ''}>
        <div class="label">${w.status && (typeof w.value !== 'number' || w.value > 0 || w.status === 'good') ? `<span class="dot status-${w.status}" aria-hidden="true"></span>` : ''}${esc(w.title)}</div>
        <div class="value">${typeof w.value === 'number' ? fmt(w.value) : esc(w.value)}</div>
        ${split ? `<div class="gb-splits">${split}</div>` : `<div class="k-note">${esc(note)}</div>`}
      </${tag}>`;
    };
    $('gbGroups').innerHTML = groups.map((grp) => `<section class="gb-group">${grp.name ? `<h3 class="gb-gtitle">${esc(grp.name)}</h3>` : ''}<div class="kpis">${grp.items.map(tile).join('')}</div></section>`).join('');
    const card = (w) => {
      let body = '';
      if (w.kind === 'leaderboard') body = gBars(w.rows, '', true);
      else if (w.kind === 'bars') body = gBars(w.rows, w.unit || '', false);
      else if (w.kind === 'table' || w.kind === 'list') {
        const isList = w.kind === 'list';
        const numCol = (i) => (w.numeric || []).includes(i) || (w.minCols || []).includes(i);
        const rows = w.rows.map((r) => {
          const cells = isList ? r.cells : r;
          return `<tr ${isList && r.ticket ? `tabindex="0" data-id="${r.ticket}"` : ''}>${cells.map((c, i) => `<td class="${numCol(i) || (typeof c === 'number' && i > 0 && !isList) ? 'num' : ''}${(w.columns[i] || '') === 'Summary' ? ' summary' : ''}">${gCell(c, w, i)}</td>`).join('')}</tr>`;
        }).join('') || `<tr><td colspan="${w.columns.length}" class="empty">${esc(w.empty || 'Nothing to show.')}</td></tr>`;
        body = `<div class="table-wrap"><table class="tickets compact"><thead><tr>${w.columns.map((c, i) => `<th class="${numCol(i) || (!isList && i > 0) ? 'num' : ''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
      }
      const drill = w.items && w.items.length ? `<button class="link-btn" type="button" data-w="${esc(w.id)}">Show ${fmt(w.items.length)} Tickets</button>` : '';
      return `<article class="card${w.wide ? ' wide' : ''}"><header class="gb-chead"><h2>${esc(w.title)}${w.extra ? '<span class="gb-xtag" title="Not on the BrightGauge board">Extra</span>' : ''}</h2>${drill}</header>${body}</article>`;
    };
    $('gbCards').innerHTML = g.widgets.filter((w) => w.kind !== 'number').map(card).join('');
    $('gaugeBoard').querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => openDrill(g.widgets.find((w) => w.id === b.dataset.w))));
    $('gbCards').querySelectorAll('table').forEach(bindRows);
    if (gbDrillId) { const w = g.widgets.find((x) => x.id === gbDrillId); if (w) openDrill(w, true); else $('gbDrill').hidden = true; }
  }
  let gbDrillId = null;
  // Onsite tab: gauges fold away under one button (open/closed remembered per person).
  let gbOpen = lsGet('gbOpen') === '1';
  $('listToggle').addEventListener('click', () => {
    listOpen = !listOpen;
    renderAll();
    if (listOpen) setTimeout(() => $('list').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  });
  $('gbToggle').addEventListener('click', () => {
    gbOpen = !gbOpen; lsSet('gbOpen', gbOpen ? '1' : '0');
    $('gbToggle').setAttribute('aria-expanded', String(gbOpen));
    renderAll();
  });
  function openDrill(w, quiet) {
    if (!w || !w.items) return;
    gbDrillId = w.id;
    $('gbDrillTitle').textContent = `${w.title} · ${fmt(w.items.length)}`;
    $('gbDrillTable').querySelector('tbody').innerHTML = w.items.map((t) => `
      <tr tabindex="0" data-id="${t.id}" class="${slaRow(t)}">
        <td class="id">${t.id}</td><td class="summary">${esc(t.summary)}</td><td>${esc(t.company)}</td><td>${esc(t.board)}</td>
        <td><span class="tag">${esc(t.status)}</span></td><td>${esc(t.tech)}</td><td>${slaCell(t)}</td><td class="num">${t.ageDays == null ? '' : days(t.ageDays)}</td>
      </tr>`).join('') || '<tr><td colspan="8" class="empty">No tickets.</td></tr>';
    bindRows($('gbDrillTable'));
    $('gbDrill').hidden = false;
    if (!quiet) $('gbDrill').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('gbDrillClose').addEventListener('click', () => { gbDrillId = null; $('gbDrill').hidden = true; });

  // ---------- My time button: hold or right-click = log time up to now ----------
  // Opens Log time for the block you're in: start = end of your last entry today
  // (or the start of the work day), end = the current 15-minute slot.
  async function quickLogNow() {
    const now = new Date();
    const end = new Date(now); end.setSeconds(0, 0); end.setMinutes(Math.round(end.getMinutes() / 15) * 15);
    const day = dayStart(now);
    let start = null, entries = [];
    try {
      const data = await fetchMyTime(day, addDays(day, 1));
      entries = data.entries || [];
      const ends = entries.map((e) => new Date(e.end)).filter((d) => d <= now).sort((a, b) => b - a);
      start = ends[0] || new Date(day.getTime() + hm2min(data.workday.start) * 60000);
    } catch { start = new Date(end.getTime() - 15 * 60000); }
    if (start >= end) start = new Date(end.getTime() - 15 * 60000);
    openQuickTime(start, end, entries);
  }
  (() => {
    const btn = $('mytimeBtn');
    let timer = null, held = false;
    const cancel = () => { clearTimeout(timer); timer = null; btn.classList.remove('holding'); };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      held = false;
      btn.classList.add('holding');
      timer = setTimeout(() => { held = true; cancel(); quickLogNow(); }, 550);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); held = true; quickLogNow(); });
    // A hold shouldn't also toggle the calendar.
    btn.addEventListener('click', (e) => { if (held) { held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  })();

  // ---------- Page header (wide screens): board name, count, key numbers, and Check in on Onsite ----------
  // ---------- Who's checked in (Helpdesk board strip) ----------
  let presenceData = null, presenceAt = 0, presenceBusy = false;
  const HD_LOCAL = 'dispatch.hdMe';
  const hdLocal = () => { try { return JSON.parse(localStorage.getItem(HD_LOCAL) || 'null'); } catch { return null; } };
  const firstLast = (n) => String(n || '').replace(/@.*/, '');
  async function loadPresence(body) {
    if (presenceBusy && !body) return;
    presenceBusy = true;
    try {
      let r = await api('/presence', body ? { method: 'PUT', body } : undefined);
      // This server copy lost my check-in (it restarted): put it back from this browser.
      const loc = hdLocal();
      if (!body && loc?.on && !r.me?.helpdesk && Date.now() - new Date(loc.since).getTime() < 12 * 3600000) {
        r = await api('/presence', { method: 'PUT', body: { helpdesk: true, since: loc.since, current: loc.current || null } });
      }
      presenceData = r; presenceAt = Date.now(); renderWorkBar();
      // Acme Chat (chat.js) follows this: chats only while checked in to the Helpdesk, never onsite.
      document.dispatchEvent(new CustomEvent('dispatch-checkin', { detail: { helpdesk: !!r.me?.helpdesk, onsite: (r.onsite || []).some((p) => p.me) } }));
    } catch { /* keep the last list */ } finally { presenceBusy = false; }
    renderPresence();
    if ($('dOnsite')?.dataset.mode === 'hd') renderOnsiteDrawerBtn();
  }
  function renderPresence() {
    const box = $('phPresence');
    if (!box || box.hidden) return;
    const d = presenceData || { helpdesk: [], onsite: [], calls: [], me: {} };
    const on = !!d.me?.helpdesk;
    const pin = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 0 0-11 0c0 4.2 5.5 9.2 5.5 9.2z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="10" cy="8.3" r="2" fill="currentColor"/></svg>';
    const since = (p) => p.since ? ` · since ${tmS(p.since)}` : '';
    // Teams calls (Microsoft Graph presence): checked in + on a call = split pill (green|red or orange|red);
    // on a call but not checked in = red pill; neither = not shown (that includes you).
    const phone = '<svg class="pp-ph" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.6 3.5l1.9 3.3-1.6 1.6a10 10 0 0 0 4.7 4.7l1.6-1.6 3.3 1.9-.6 2.6a1.5 1.5 0 0 1-1.6 1.1C8.2 16.6 3.4 11.8 2.9 5.7a1.5 1.5 0 0 1 1.1-1.6z" fill="currentColor"/></svg>';
    const onCall = (p) => !!p.call?.inCall;
    const callWord = (p) => (p.call?.activity === 'Presenting' ? 'presenting' : 'on a call');
    const callTip = (p) => (onCall(p) ? ` · on a Teams call${p.call.activity === 'Presenting' ? ' (presenting)' : ''}` : '');
    const you = (p) => (p.me ? ' <small>you</small>' : '');
    const callSeg = (p) => (onCall(p) ? `<span class="pp-b">${phone}<small>${callWord(p)}</small></span>` : '');
    const pill = (kind, p, tip, inner) => `<span class="pp ${kind}${onCall(p) ? ' pp-split' : ''}${p.me ? ' pp-me' : ''}" title="${tip}${esc(callTip(p))}"><span class="pp-a">${inner}</span>${callSeg(p)}</span>`;
    const pills = d.helpdesk.map((p) => pill('pp-hd', p, `Checked in to the Helpdesk${esc(since(p))}${p.current ? esc(` · working on #${p.current.id} ${p.current.summary}${p.current.company ? ` (${p.current.company})` : ''}`) : ''}`, `<i class="pp-dot"></i>${esc(firstLast(p.name))}${you(p)}${p.current ? `<span class="pp-tk" role="button" tabindex="0" data-open="${Number(p.current.id)}" title="Open #${Number(p.current.id)} ${esc(p.current.summary || '')}">📍 #${Number(p.current.id)}${p.current.summary ? ` <span class="pp-tks">${esc(shortText(p.current.summary, 28))}</span>` : ''}</span>` : ''}`))
      .concat(d.onsite.map((p) => { const w = (d.working || []).find((x) => x.email === p.email); const tk = w?.id || p.current?.id || p.ticket;
        return pill('pp-os', p, `Onsite${tk ? ` · #${tk}` : ''}${esc(since(p))}`, `${pin}<b>${esc(firstLast(p.name))}</b>${you(p)}${p.company ? `<span class="pp-co">${esc(p.company)}</span>` : ''}${tk ? `<span class="pp-tk" role="button" tabindex="0" data-open="${Number(tk)}" title="Open #${Number(tk)}">#${Number(tk)}${w?.summary ? ` <span class="pp-tks">${esc(shortText(w.summary, 24))}</span>` : ''}</span>` : ''}`); }))
      .concat((d.calls || []).filter(onCall).map((p) => `<span class="pp pp-call${p.me ? ' pp-me' : ''}" title="Not checked in${esc(callTip(p))}">${phone}${esc(firstLast(p.name))}${you(p)}<small>${callWord(p)}</small></span>`));
    box.innerHTML = `<span class="pp-lbl">Checked in</span>
      <div class="pp-list">${pills.length ? pills.join('') : '<span class="hint">Nobody is checked in.</span>'}</div>
      <button type="button" class="pp-btn${on ? ' on' : ''}" id="ppMe">${on ? 'Check Out' : 'Check In'}</button>`;
    // Section 6: a ticket shown next to someone opens in full-screen detail; viewing changes nothing on it.
    box.querySelectorAll('.pp-tk[data-open]').forEach((x) => {
      const go = (e) => { e.stopPropagation(); openTicket(Number(x.dataset.open), { full: true }); };
      x.addEventListener('click', go);
      x.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } });
    });
    $('ppMe').addEventListener('click', async () => {
      const next = !on;
      const rec = { on: next, since: next ? new Date().toISOString() : null, current: null };
      try { localStorage.setItem(HD_LOCAL, JSON.stringify(rec)); } catch { /* ignore */ }
      await loadPresence({ helpdesk: next, since: rec.since, current: null });
      toast(next ? 'Checked in to the Helpdesk' : 'Checked out of the Helpdesk');
    });
  }
  setInterval(() => { if (!document.hidden && !$('phPresence').hidden) loadPresence(); }, 30000);

  function renderPageHead(type) {
    const el = $('pageHead');
    if (!el) return;
    const ticketsBoard = type === 'tickets' || type === 'mine';
    el.hidden = !ticketsBoard || state.view !== 'queue';
    if (el.hidden) return;
    const rows = type === 'mine' ? (mineData?.tickets || []) : scoped({ allPods: true });
    const conf = qConf();
    $('phName').textContent = type === 'mine' ? 'My Tickets' : conf.name || '';
    $('phNum').textContent = type === 'mine' ? (mineData?.me ? `Assigned to ${mineData.me.name || mineData.me.identifier}` : '') : `${fmt(rows.length)} open ticket${rows.length === 1 ? '' : 's'}`;
    el.classList.toggle('ph-mine', type === 'mine');
    el.classList.toggle('ph-osb', conf.layout === 'onsite' && type === 'tickets' && !myVisit()?.on);
    const overdue = rows.filter((t) => t.minsToResolve != null && t.minsToResolve < 0 && !t.sla?.paused).length;
    const unassigned = rows.filter((t) => !t.tech && !t.resources).length;
    const old = rows.filter((t) => t.ageDays >= 7).length;
    const dueToday = rows.filter((t) => t.minsToResolve != null && t.minsToResolve >= 0 && new Date(t.resolveBy) < addDays(dayStart(new Date()), 1)).length;
    const unsched = conf.scheduleCheck ? rows.filter((t) => t.scheduleKnown && !t.nextSchedule).length : null;
    const tiles = [
      ['Overdue', overdue, 'critical', 'late'],
      unsched != null ? ['Unscheduled', unsched, 'warning', 'unsched'] : ['Due Today', dueToday, 'warning', 'today'],
      type === 'mine' ? null : ['Unassigned', unassigned, 'warning', 'unassigned'],
      ['7+ Days Old', old, 'serious', 'idle'],
    ].filter(Boolean);
    $('phTiles').innerHTML = tiles.map(([label, n, tone, view]) => `<button type="button" class="ph-kpi" data-view="${view}"><span class="ph-lbl"><span class="dot status-${tone}"></span>${label}</span><b>${fmt(n)}</b></button>`).join('');
    $('phTiles').querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (type === 'mine') return;
      if (v === 'unsched') { const btn = document.querySelector('[data-flag="unsched"]'); if (btn) { btn.click(); btn.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; } }
      const views = listViews();
      if (views.some((x) => x.id === v)) { state.listView = v; lsSet('listView', v); if (!$('list').hidden || true) { listOpen = true; } renderAll(); $('list').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }));
    // Helpdesk: who's checked in (green) and who's onsite (orange), between the tiles and the pods.
    const showPresence = conf.layout === 'startNext' && type === 'tickets';
    $('phPresence').hidden = !showPresence;
    if (showPresence) { renderPresence(); if (!presenceData || Date.now() - presenceAt > 25000) loadPresence(); }
    // Onsite: who's on site + Check in / out
    if (conf.layout === 'onsite' && type === 'tickets') {
      const n = (onsiteData?.people || []).length, v = myVisit();
      const where = v?.enRoute ? `En route to <b>${esc(v.enRoute.company)}</b>` : v?.site ? `At <b>${esc(v.site.company)}</b>` : `Onsite now · <b>${fmt(n)}</b>`;
      $('phRight').innerHTML = `<div class="ph-onsite"><span class="ph-os-n"><span class="ov-dot ${v?.enRoute ? 'route' : v?.on ? 'on' : 'off'}"></span>${where}</span></div><button type="button" class="btn ${v?.on ? '' : 'primary'} ph-check" id="phCheck">${v?.on ? '' : PIN}${v?.on ? 'Check Out' : 'Check In'}</button>`;
      $('phCheck').addEventListener('click', () => { if (v?.on) { os.view = 'site'; saveVisit(null, 'Checked out'); } else { os.view = 'pick'; os.mode = 'checkin'; os.sel = null; os.q = ''; renderOnsiteBoard($('board')); } });
    } else $('phRight').innerHTML = '';
  }
  function renderAll() {
    document.getElementById('osbDockFixed')?.remove(); document.getElementById('osVisitDock')?.remove(); document.body.classList.remove('os-docked', 'os-docked-site'); // the Onsite board puts it back if it's showing
    renderCompanyCard();
    if (!state.data) return;
    if (state.view !== 'queue') { document.body.classList.remove('os-visit', 'os-picking'); renderQueues(); $('pageHead').hidden = true; return; }
    const type = qType();
    renderQueues();
    applyLayout();
    renderPageHead(type);
    if (type === 'incidents') { showParts(['incidents']); renderIncidents(); return; }
    syncFindScope();
    if (type === 'mine') { showParts(['mineView']); renderMine(); return; }
    // Service Board: key numbers and charts, then the team numbers (billed hours, late entries, SmileBack).
    if (type === 'gauges') { showParts(['gaugeBoard', 'team']); renderGauges(state.data); renderTeam(); return; }
    // Ticket tabs: each has its own layout (board), with the full list under it where it helps.
    const layout = qConf().layout || 'list';
    const onsite = layout === 'onsite';
    if (!onsite) document.body.classList.remove('os-visit', 'os-picking');
    // Helpdesk / Senior: the full list folds away under the board. Client Engineers: list always shown under My tickets.
    const foldList = layout === 'startNext' || layout === 'people';
    const parts = ['board'];
    if (onsite) parts.push('gbToggle', ...(gbOpen ? ['gaugeBoard'] : []));
    else if (foldList) parts.push('listToggle', ...(listOpen ? ['list'] : []));
    else parts.push('list');
    showParts(layout === 'list' ? ['list'] : parts);
    $('gbToggle').setAttribute('aria-expanded', String(gbOpen));
    $('listToggle').setAttribute('aria-expanded', String(listOpen));
    if (state.pod && state.pod !== '*' && state.data.pods && !state.data.pods.some((p) => p.name === state.pod)) state.pod = '*';
    const all = scoped({ allPods: true });
    const rows = layout === 'startNext' ? all : scoped();
    renderBoard(all);
    if (!onsite) {
      renderPodBar();
      renderList(layout === 'people' ? all : rows);
      $('listToggleLabel').textContent = layout === 'mineAll' ? 'All Tickets' : `All Open ${qConf().name || ''} Tickets`;
      if (layout !== 'mineAll') $('listToggleHint').textContent = `${fmt(rows.length)} open`;
    }
    if (onsite && gbOpen) {
      const g = gaugeCache.get('onsite');
      if (g) renderGauges(g); else { sectionState('gbGroups', 'loading', { lines: 3, height: 32 }); $('gbCards').innerHTML = ''; }
      if (!g || Date.now() - g._at > REFRESH_MS) loadGauges('onsite');
    }
  }


  // ---------- drawer ----------
  let knownPods = []; // last pods list seen; My tickets and gauges tabs don't send one
  async function openTicket(id, opts = {}) {
    setTimeout(renderWorkBar, 0);
    if (!opts.force && state.openId && state.openId !== id && teHasDraft()) { confirmLeave(() => openTicket(id, { ...opts, force: true })); return; }
    if (state.openId && state.openId !== id && state.ticket?.id === state.openId) releaseOnExit(state.ticket); // leaving one ticket for another is an exit
    // Where you were (for Save & back): only when coming from a board, not ticket → ticket.
    if (!$('drawer').classList.contains('open')) { state.backScroll = window.scrollY; state.fromLink = !!opts.fromLink; }
    state.openId = id;
    state.autoPin = opts.autoPin ? id : null;
    dropWsHead(); $('drawer').classList.remove('ws');
    // A search that led here is done: clear it so the box is ready for the next one.
    if ($('findInput').value) { $('findInput').value = ''; $('findPop').hidden = true; $('findInput').blur(); }
    const full = !!opts.full || fullByDefault();
    // Opening a ticket from a board adds a step to the browser's history, so swiping back (phones) or
    // Back closes the ticket and returns to the screen you came from (Della, Nov 30). Ticket → ticket,
    // a #t= link at load, or forward/back itself only replace the entry.
    const tHash = `#t=${id}${full ? '&full' : ''}`;
    if (!history.state?.dt && !opts.fromPop && !/^#t=/.test(location.hash)) history.pushState({ dt: id }, '', tHash);
    else history.replaceState(history.state?.dt ? { dt: id } : history.state, '', tHash);
    setFull(full);
    document.querySelectorAll('.tickets tr.selected').forEach((r) => r.classList.remove('selected'));
    document.querySelectorAll(`.tickets tr[data-id="${id}"]`).forEach((r) => r.classList.add('selected'));
    const row = state.data?.tickets?.find((t) => t.id === id) || mineData?.tickets?.find((t) => t.id === id);
    setTicketNumber(id, state.data?.ticketLink ? state.data.ticketLink.replace('{id}', id) : null);
    $('dFoot').hidden = true; closeSheet(); $('drawer').classList.remove('composing');
    document.body.classList.remove('m-search');
    $('dBody').innerHTML = `<div class="d-hero"><h2 class="d-title" id="dTitle">${esc(row ? prettyTitle(row) : 'Loading…')}</h2></div><div class="skeleton"></div><div class="skeleton" style="width:70%"></div><div class="skeleton" style="width:85%"></div>`;
    $('drawer').classList.add('open');
    $('drawer').setAttribute('aria-hidden', 'false');
    document.body.classList.toggle('docked', dockWide.matches && !$('drawer').classList.contains('full'));
    $('scrim').hidden = document.body.classList.contains('docked');
    // Overlay panel (phones, small screens): the page behind stays still while you scroll the ticket.
    document.documentElement.classList.toggle('lock-scroll', !document.body.classList.contains('docked'));
    try {
      const t = await api('/tickets/' + id, { signal: latest('ticket') });
      if (state.openId !== id) return;
      renderDrawer(t, row);
    } catch (err) {
      if (aborted(err)) return;
      $('dBody').innerHTML = `<p class="empty">Could not load ticket: ${esc(err.message)}</p>`;
    }
  }

  // Ticket number at the top of the panel; links to ConnectWise when connected.
  // The ticket number opens the ticket in ConnectWise PSA (new tab). In sample mode there's no real
  // ticket to open, so it says so instead.
  function setTicketNumber(id, link) {
    const ext = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4H4.5A1.5 1.5 0 0 0 3 5.5v10A1.5 1.5 0 0 0 4.5 17h10a1.5 1.5 0 0 0 1.5-1.5V12M11 3h6v6M17 3l-8 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    $('dId').innerHTML = link
      ? `<a class="d-id-link" href="${esc(link)}" target="_blank" rel="noopener" title="Open #${id} in ConnectWise PSA">#${id}${ext}<span class="sr">Open in ConnectWise PSA</span></a>`
      : `<button type="button" class="d-id-link" id="dIdBtn" title="Open #${id} in ConnectWise PSA">#${id}${ext}</button>`;
    $('dIdBtn')?.addEventListener('click', () => toast(`#${id} is sample data, so there’s no ConnectWise ticket to open. Once ConnectWise is connected, this opens the ticket in PSA.`));
  }


  // ---------- Speech to text for notes and next steps ----------
  // Uses the browser's speech recognition (Chrome, Edge, Safari). When you stop talking the
  // dictated words are cleaned up: by Claude when it's set up, otherwise a simple local pass.
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function localPolish(t) {
    let x = ' ' + String(t || '').trim() + ' ';
    x = x.replace(/\s+new paragraph\s+/gi, '\n\n').replace(/\s+new line\s+/gi, '\n')
      .replace(/\s+(full stop|period)\b/gi, '.').replace(/\s+comma\b/gi, ',').replace(/\s+question mark\b/gi, '?').replace(/\s+exclamation (mark|point)\b/gi, '!')
      .replace(/\s+colon\b/gi, ':').replace(/\bi\b/g, 'I').replace(/\bi'(m|ve|ll|d)\b/gi, (m) => 'I' + m.slice(1))
      .replace(/\b(outlook|teams|windows|microsoft|entra|onedrive|sharepoint|connectwise)\b/gi, (w) => ({ outlook: 'Outlook', teams: 'Teams', windows: 'Windows', microsoft: 'Microsoft', entra: 'Entra', onedrive: 'OneDrive', sharepoint: 'SharePoint', connectwise: 'ConnectWise' }[w.toLowerCase()]))
      .replace(/\b(vpn|mfa|dns|dhcp|vlan|ssid|ups|pc|ip)\b/gi, (w) => w.toUpperCase())
      .replace(/\bwi-?fi\b/gi, 'Wi-Fi').replace(/ +([.,?!:])/g, '$1').replace(/[ \t]+/g, ' ').trim();
    x = x.replace(/(^|[.?!]\s+|\n)([a-z])/g, (m, a, b) => a + b.toUpperCase());
    if (x && !/[.?!:]$/.test(x)) x += '.';
    return x;
  }
  // Only one microphone can listen at a time (iPhone allows just one). Tapping a different box's
  // mic stops the first one completely before the new one starts, so words always go into the box
  // whose mic you tapped.
  let activeRec = null, pendingMic = null;
  function addMic(ta) {
    if (!SpeechRec || !ta || ta.dataset.mic) return;
    ta.dataset.mic = '1';
    const wrap = document.createElement('span'); wrap.className = 'mic-wrap';
    ta.parentNode.insertBefore(wrap, ta); wrap.appendChild(ta);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'mic-btn'; btn.title = 'Talk instead of typing'; btn.setAttribute('aria-label', 'Dictate into this box');
    btn.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="2.5" width="6" height="10" rx="3" fill="currentColor"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg><span class="mic-lbl"></span>';
    wrap.appendChild(btn);
    // Keep the tap on the button: don't let it focus the box (iPhone would open the keyboard and dictation of its own).
    btn.addEventListener('pointerdown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (wrap.classList.contains('listening') && (!activeRec || activeRec.ta === ta) && !activeRec?.started) { activeRec?.cancel?.(); resetMic(wrap, btn); return; } // stuck starting: a tap cancels it
      if (activeRec && activeRec.ta === ta) { activeRec.stop(); return; }
      if (activeRec) { pendingMic = () => startMic(ta, wrap, btn); activeRec.abort(); return; }
      startMic(ta, wrap, btn);
    });
  }
  // One speech listener, reused for every tap: Safari asks for approval once per page instead of
  // every time. If someone says Don't Allow, it's dropped so the next tap asks again.
  let sharedRec = null, micOk = false;
  // Desktop Chrome and Edge ask for the microphone themselves when recognition starts. Asking first with
  // getUserMedia and then starting recognition after the prompt made the first Allow start nothing
  // (section 22), so only iPhone/iPad Safari asks first (there it keeps the approval for the page).
  const askFirst = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // Recovery guidance beside Talk, by what the browser reported.
  const MIC_HELP = {
    'not-allowed': 'Microphone blocked. Allow it from the lock icon in the address bar, then tap Talk.',
    'service-not-allowed': 'Microphone blocked. Allow it from the lock icon in the address bar, then tap Talk.',
    'audio-capture': 'No microphone found. Plug one in or pick one in your system sound settings, then tap Talk.',
    network: 'Speech service unavailable. Check your connection and tap Talk again. Your typing is kept.',
    'language-not-supported': 'Dictation doesn’t support this language here.',
    unsupported: 'This browser can’t do dictation. Use Edge or Chrome on a computer.',
    'no-start': 'Dictation didn’t start. Tap Talk again, or use the mic on your keyboard. On iPhone, check Settings › Safari › Microphone and that Siri & Dictation is on.',
  };
  function micHelp(wrap, code) {
    let h = wrap.querySelector('.mic-help');
    if (!code) { h?.remove(); return; }
    if (!h) { h = document.createElement('span'); h.className = 'mic-help'; h.setAttribute('role', 'alert'); wrap.appendChild(h); }
    h.textContent = MIC_HELP[code] || `Dictation stopped (${code}). Tap Talk to try again.`;
  }
  function resetMic(wrap, btn) { wrap.classList.remove('listening'); const l = btn.querySelector('.mic-lbl'); if (l) l.textContent = ''; }
  async function startMic(ta, wrap, btn, again = false) {
    pendingMic = null;
    if (!document.body.contains(ta)) return;
    const lbl = btn.querySelector('.mic-lbl');
    micHelp(wrap, null);
    if (!SpeechRec) { micHelp(wrap, 'unsupported'); return; }
    wrap.classList.add('listening'); lbl.textContent = 'Starting…';
    // Start right inside the tap (no waiting first): iPhone Safari silently ignores a start that comes
    // after an await, which left Talk stuck on "Starting…" (Della, 2026-12-01). Recognition asks for the
    // microphone itself; a block comes back as a not-allowed error with help beside Talk.
    if (!sharedRec || askFirst()) sharedRec = new SpeechRec(); // iPhone: a fresh listener each time (reusing one can hang)
    const rec = sharedRec;
    const startedAt = Date.now(); let heard = false, userStopped = false;
    rec.lang = navigator.language || 'en-US'; rec.continuous = true; rec.interimResults = true;
    const sess = { ta, done: false, started: false, restarted: again, stop() { userStopped = true; stopSession(sess); } };
    const markStarted = () => { if (sess.started || activeRec !== sess) return; sess.started = true; clearTimeout(sess.watch); lbl.textContent = 'Listening… tap to stop'; };
    sess.cancel = () => { userStopped = true; clearTimeout(sess.watch); try { rec.abort(); } catch { /* not running */ } if (sharedRec === rec) sharedRec = null; finish(sess); };
    // Watchdog: if the browser never really starts, don't sit on "Starting…".
    sess.watch = setTimeout(() => { if (!sess.started && !sess.done) { sess.cancel(); micHelp(wrap, 'no-start'); } }, 6000);
    const base = ta.value;
    const prefix = base && !/\s$/.test(base) ? base + (/[.?!]$/.test(base.trim()) ? ' ' : '\n') : base;
    let finals = '';
    const set = (v) => { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.scrollTop = ta.scrollHeight; };
    // "Listening…" only once the browser has really started (after any permission prompt).
    rec.onstart = markStarted; rec.onaudiostart = markStarted;
    rec.onresult = (e) => {
      if (activeRec !== sess) return;
      heard = true; markStarted();
      // Rebuild from every result each time (iPhone re-sends earlier results, which would repeat words).
      let f = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const txt = e.results[i][0].transcript.trim();
        if (!txt) continue;
        if (e.results[i].isFinal) f += (f ? ' ' : '') + txt; else interim += (interim ? ' ' : '') + txt;
      }
      finals = f;
      set(prefix + finals + (interim ? (finals ? ' ' : '') + interim : ''));
    };
    rec.onerror = (e) => {
      sess.error = e.error;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { sharedRec = null; micOk = false; micHelp(wrap, e.error); }
      else if (e.error !== 'no-speech' && e.error !== 'aborted') micHelp(wrap, e.error);
      finish(sess);
    };
    rec.onend = () => {
      // First use: right after Allow, some browsers end the session at once. Start it again once, so
      // the first click works without a second click or a refresh.
      if (!askFirst() && !heard && !userStopped && !sess.retried && !sess.error && Date.now() - startedAt < 2500 && activeRec === sess) { // not on iPhone: a restart outside a tap hangs there
        sess.retried = true;
        try { rec.start(); return; } catch { /* fall through */ }
      }
      finish(sess);
    };
    // Ends the session once (onend, an error, or Stop when the browser never reports back).
    sess.finish = () => {
      if (sess.done) return;
      sess.done = true; clearTimeout(sess.timer); clearTimeout(sess.watch);
      if (activeRec === sess) activeRec = null;
      wrap.classList.remove('listening'); lbl.textContent = '';
      const next = pendingMic;
      if (!finals.trim()) { if (ta.value !== base) set(base); }
      else {
        set(prefix + finals);
        wrap.classList.add('polishing'); lbl.textContent = 'Fixing…';
        const raw = finals;
        (async () => {
          let clean = null;
          try { clean = (await api('/polish', { method: 'POST', body: { text: raw } })).text; } catch { /* use the local pass */ }
          wrap.classList.remove('polishing'); if (!wrap.classList.contains('listening')) lbl.textContent = '';
          if (ta.value === prefix + raw) set(prefix + (clean || localPolish(raw))); // only if they didn't edit meanwhile
        })();
      }
      if (next) setTimeout(next, 150); // the other box's mic was tapped: start it now that this one has stopped
    };
    // Switching boxes: drop this listener so its late events can't reach the next one.
    sess.abort = () => { if (sharedRec === rec) sharedRec = null; try { rec.abort(); } catch { /* not running */ } setTimeout(() => finish(sess), 400); };
    activeRec = sess;
    try { rec.start(); } catch (err) {
      // Still running from a moment ago: stop it and try once more.
      try { rec.abort(); } catch { /* ignore */ }
      sharedRec = null;
      if (sess.restarted) { micHelp(wrap, 'no-start'); finish(sess); return; }
      try { sharedRec = new SpeechRec(); activeRec = null; clearTimeout(sess.watch); sess.done = true; return startMic(ta, wrap, btn, true); } catch { micHelp(wrap, 'unsupported'); finish(sess); return; }
    }
  }
  function finish(sess) { sess?.finish?.(); }
  // Stop: ask the browser to stop, and finish anyway if it doesn't answer (it sometimes doesn't after a permission prompt).
  function stopSession(sess) {
    if (!sess || sess.done) return;
    try { sharedRec?.stop(); } catch { /* not running */ }
    sess.timer = setTimeout(() => { try { sharedRec?.abort(); } catch { /* ignore */ } finish(sess); }, 1200);
  }
  function addMics(ids) { ids.forEach((id) => addMic($(id))); }


  // ---------- ticket panel: photos ----------
  let phList = [], fileList = [];
  const fileUrl = (t, f, dl) => `${apiBase}/tickets/${t.id}/files/${f.id}${dl ? '?download=1' : ''}`;
  const canView = (f) => /\.(pdf|txt|log|csv)$/i.test(f.name || '');
  // A document opens in its own tab when the browser can show it, otherwise it downloads.
  const fileLink = (t, f, cls = 'file-row', inner = '') => canView(f)
    ? `<a class="${cls}" href="${apiBase}/tickets/${t.id}/files/${f.id}?view=1" target="_blank" rel="noopener" title="Open ${esc(f.name)}">${inner}</a>`
    : `<a class="${cls}" href="${fileUrl(t, f, true)}" download="${esc(f.name)}" title="Download ${esc(f.name)}">${inner}</a>`;
  const kb = (n) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const fileIcon = (name) => { const x = (String(name).split('.').pop() || '').toLowerCase(); return x === 'pdf' ? 'PDF' : /^(docx?|rtf|odt)$/.test(x) ? 'DOC' : /^(xlsx?|csv|ods)$/.test(x) ? 'XLS' : /^(pptx?)$/.test(x) ? 'PPT' : /^(zip|7z|rar|gz)$/.test(x) ? 'ZIP' : /^(txt|log|json|xml|ini|cfg)$/.test(x) ? 'TXT' : /^(eml|msg)$/.test(x) ? 'MAIL' : x ? x.slice(0, 4).toUpperCase() : 'FILE'; };
  async function loadPhotos(t) {
    const grid = $('phGrid');
    if (!grid) return;
    try { const all = (await api(`/tickets/${t.id}/files`)).files || []; phList = all.filter((f) => f.image); fileList = all.filter((f) => !f.image); }
    catch (err) { if (state.openId === t.id) grid.innerHTML = `<span class="hint">Couldn’t load photos and files: ${esc(err.message)}</span>`; return; }
    if (state.openId !== t.id || !$('phGrid')) return;
    renderPhotos(t);
  }
  function renderPhotos(t, pending = 0) {
    $('phCount').textContent = fmt(phList.length + fileList.length);
    if ($('phCountTab')) $('phCountTab').textContent = phList.length + fileList.length ? fmt(phList.length + fileList.length) : '';
    $('phGrid').hidden = !(phList.length || pending || !fileList.length);
    $('phGrid').innerHTML = (phList.length || pending)
      ? Array.from({ length: pending }, () => '<span class="ph-tile ph-wait"><span class="spin"></span></span>').join('')
        + phList.map((p, i) => `<button type="button" class="ph-tile" data-i="${i}" title="${esc(p.name)}"><img src="${fileUrl(t, p)}" alt="${esc(p.name)}" loading="lazy"></button>`).join('')
      : `<span class="hint">No photos or files yet.${t.writes ? ' Add a photo, or attach a PDF, document or log.' : ''}</span>`;
    $('fileList').hidden = !fileList.length;
    const DL = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v10m0 0l-4-4m4 4l4-4M4 16h12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    $('fileList').innerHTML = fileList.map((f) => `<li class="file-li">${fileLink(t, f, 'file-row', `
        <span class="file-ic" data-x="${esc(fileIcon(f.name))}">${esc(fileIcon(f.name))}</span>
        <span class="file-txt"><b>${esc(f.name)}</b><span class="hint">${esc([canView(f) ? 'Tap to open' : 'Tap to download', kb(f.size), f.at ? when(f.at) : '', nameOf(f.by)].filter(Boolean).join(' · '))}</span></span>`)}
        <a class="file-dl" href="${fileUrl(t, f, true)}" download="${esc(f.name)}" title="Download ${esc(f.name)}" aria-label="Download ${esc(f.name)}">${DL}</a></li>`).join('');
    if (state.openId === t.id && $('npList')) renderNotes(t); // show them in the notes too
    $('phGrid').querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => openPhoto(t, Number(b.dataset.i))));
  }
  // Shrink to at most 1600 px on the long side as JPEG, so uploads are quick on a phone.
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82).split(',')[1]);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Couldn’t read ${file.name}`)); };
      img.src = url;
    });
  }
  const readB64 = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(new Error(`Couldn’t read ${file.name}`)); r.readAsDataURL(file); });
  // Photos (camera or library) are shrunk to a JPEG; any other file is attached as it is (15 MB max).
  async function uploadPhotos(t, files) {
    if (!files.length) return;
    const isPhoto = (f) => /^image\/(jpeg|png|webp|heic|heif|gif|bmp)$/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);
    let left = files.length, ok = 0, queued = 0;
    renderPhotos(t, files.filter(isPhoto).length);
    for (const f of files) {
      try {
        let body;
        if (isPhoto(f) && f.type !== 'image/gif') {
          let data;
          try { data = await shrinkPhoto(f); } catch { data = null; }
          if (data) {
            const base = f.name && !/^image\.\w+$/i.test(f.name) ? f.name.replace(/\.[^.]+$/, '') : `#${t.id} ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')}${files.length > 1 ? ` (${ok + 1})` : ''}`;
            body = { name: `${base}.jpg`.replace(/[^\w.\-#() ]+/g, ''), type: 'image/jpeg', data };
          }
        }
        if (!body) {
          if (f.size > 15 * 1024 * 1024) throw new Error(`${f.name} is too big (15 MB max)`);
          body = { name: f.name, type: f.type || 'application/octet-stream', data: await readB64(f) };
        }
        const idem = newKey();
        try {
          const r = await api(`/tickets/${t.id}/files`, { method: 'POST', body, idem });
          (r.image ? phList : fileList).unshift(r); ok++;
        } catch (err) {
          if (!offlineErr(err)) throw err;
          await queueFile(t, body, idem); queued++; // section 34: waits on this device, sends when back online
        }
      } catch (err) { toast(err.message, true); }
      left--;
      if (state.openId === t.id && $('phGrid')) renderPhotos(t, files.slice(files.length - left).filter(isPhoto).length);
    }
    if (queued) toast(`Offline · ${queued === 1 ? 'the photo' : `${queued} files`} for #${t.id} will send when you’re back online`);
    else if (ok) toast(ok === 1 ? `Added to #${t.id}` : `${ok} files added to #${t.id}`);
  }
  function openPhoto(t, i) {
    let dlg = $('phView');
    if (!dlg) {
      dlg = document.createElement('dialog'); dlg.id = 'phView'; dlg.className = 'ph-view';
      dlg.innerHTML = `<div class="pv-bar"><span class="pv-name" id="pvName"></span><a class="btn ghost sm" id="pvOpen" target="_blank" rel="noopener">Open Full Size</a><button type="button" class="icon-btn" id="pvClose" aria-label="Close">✕</button></div>
        <div class="pv-stage"><button type="button" class="pv-nav prev" id="pvPrev" aria-label="Previous photo">‹</button><img id="pvImg" alt=""><button type="button" class="pv-nav next" id="pvNext" aria-label="Next photo">›</button></div>`;
      document.querySelector('.viz-root').appendChild(dlg);
      $('pvClose').addEventListener('click', () => dlg.close());
      dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.classList.contains('pv-stage')) dlg.close(); });
      let x0 = null;
      dlg.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
      dlg.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) (dx < 0 ? $('pvNext') : $('pvPrev')).click(); });
      dlg.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') $('pvNext').click(); if (e.key === 'ArrowLeft') $('pvPrev').click(); });
    }
    const show = (j) => {
      i = (j + phList.length) % phList.length;
      const p = phList[i];
      const src = fileUrl(t, p);
      $('pvImg').src = src; $('pvImg').alt = p.name; $('pvOpen').href = src;
      $('pvName').textContent = `${p.name}${p.at ? ' · ' + when(p.at) : ''}${p.by ? ' · ' + p.by : ''}  (${i + 1} of ${phList.length})`;
      $('pvPrev').hidden = $('pvNext').hidden = phList.length < 2;
    };
    $('pvPrev').onclick = () => show(i - 1);
    $('pvNext').onclick = () => show(i + 1);
    show(i);
    dlg.showModal();
  }

  // ---------- ticket panel: Activity (timeline, Della's mockup 2026-11-25) ----------
  // Tabs All / Notes / Client replies / System; each entry is a card on a line with an icon:
  // client replies (mail), notes and time entries by techs (note; internal notes tinted yellow),
  // system events (ticket created, files added). Oldest or newest first, remembered.
  const noteKind = (n) => n.time ? 'time' : n.internal && !n.discussion && !n.resolution ? 'internal' : 'client';
  // Tabs like ConnectWise: Discussion / Internal / Resolution / All. A note shows under every flag it
  // has (as in ConnectWise); ticket-created and file entries only show under All.
  // Photos and files added on their own (not with a note) show in every tab, so they're never missed.
  const inTab = (n, f) => f === 'all' || !!n.isFiles || (!n.isSystem && !!n[f]);
  function noteHours(notes) { const h = notes.reduce((a, n) => a + (Number(n.time?.hours) || 0), 0); return h ? (Math.round(h * 100) / 100).toString() : ''; }
  let noteFilter = 'all';
  let actSort = lsGet('actSort') === 'old' ? 'old' : 'new';
  function actItems(t, groups = []) {
    const created = { isSystem: true, created: t.entered || t.notes[t.notes.length - 1]?.created, by: '', text: '' };
    return [...t.notes, ...groups, ...(t.entered ? [created] : [])];
  }
  function noteFilters(notes, t, groups) {
    const items = t ? actItems(t, groups) : notes;
    if (!['discussion', 'internal', 'resolution', 'all'].includes(noteFilter)) noteFilter = 'all';
    return [['discussion', 'Discussion'], ['internal', 'Internal'], ['resolution', 'Resolution'], ['all', 'All']]
      .map(([k, label]) => `<button type="button" role="tab" data-f="${k}" aria-selected="${noteFilter === k}" aria-pressed="${noteFilter === k}">${label} <span class="np-n">${items.filter((n) => inTab(n, k)).length}</span></button>`).join('');
  }
  const initials = (s) => String(s || '?').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  // Photos and files in the Activity feed: inside the note added around the same time by the same
  // person, otherwise as their own "Added N photos" entry. All clickable.
  const sameWho = (a, b) => { const x = String(nameOf(a) || a || '').toLowerCase(), y = String(nameOf(b) || b || '').toLowerCase(); return !x || !y || x === y; };
  function attachHtml(t, files) {
    if (!files?.length) return '';
    const imgs = files.filter((f) => f.image), docs = files.filter((f) => !f.image);
    return `<div class="note-att">${imgs.map((f) => `<button type="button" class="na-ph" data-ph="${f.id}" title="${esc(f.name)}"><img src="${fileUrl(t, f)}" alt="${esc(f.name)}" loading="lazy"></button>`).join('')}
      ${docs.map((f) => fileLink(t, f, 'na-doc', `<span class="file-ic" data-x="${esc(fileIcon(f.name))}">${esc(fileIcon(f.name))}</span><span>${esc(shortText(f.name, 34))}</span>`)).join('')}</div>`;
  }
  const AI = {
    mail: '<path d="M3 5.5h14v9H3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3.5 6l6.5 5 6.5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    note: '<rect x="4.5" y="3.5" width="11" height="13" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7.5 7.5h5M7.5 10.5h5M7.5 13.5h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    time: '<circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 6.5V10l2.4 1.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    check: '<path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    plus: '<path d="M10 4.5v11M4.5 10h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    clip: '<path d="M15 9.5l-5.6 5.6a3.4 3.4 0 0 1-4.8-4.8l6-6a2.3 2.3 0 0 1 3.2 3.2l-6 6a1.1 1.1 0 0 1-1.6-1.6l5.4-5.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  };
  const actWhen = (d) => { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleString([], { month: 'short', day: 'numeric', year: x.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined, hour: 'numeric', minute: '2-digit' }); };
  function actCard(cls, icon, title, d, body) {
    return `<article class="note act-item ${cls}"><span class="act-ic" aria-hidden="true"><svg viewBox="0 0 20 20">${icon}</svg></span>
      <div class="act-card"><header class="act-card-h"><b class="note-by">${title}</b><time datetime="${esc(d || '')}" title="${esc(d ? new Date(d).toLocaleString() : '')}">${esc(actWhen(d))}</time></header>${body}</div></article>`;
  }
  function noteHtml(n, t, files) {
    const k = noteKind(n);
    const who = nameOf(n.by) || 'Unknown';
    const m = String(n.text || '').match(/\n*Next steps:\s*([\s\S]+)$/i);
    const body = m ? n.text.slice(0, m.index).trim() : String(n.text || '').trim();
    let cls, icon, title;
    if (n.fromClient) { cls = 'nk-client'; icon = AI.mail; title = `Client reply — ${esc(who)}`; }
    else if (n.time) { cls = 'nk-time'; icon = AI.time; title = `Time entry — ${esc(who)}`; }
    else if (n.resolution) { cls = 'nk-resolution resolution'; icon = AI.check; title = `Resolution — ${esc(who)}`; }
    else if (k === 'internal') { cls = 'nk-internal'; icon = AI.note; title = `Internal note — ${esc(who)}`; }
    else { cls = 'nk-note'; icon = AI.note; title = `Note — ${esc(who)}`; }
    const flags = n.time && n.internal && !n.discussion ? ' <span class="act-flag">Internal</span>' : '';
    const sub = n.time ? `<div class="act-sub">${[n.time.hours != null ? hrsMin(n.time.hours) : '', `${new Date(n.time.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${n.time.end ? '–' + new Date(n.time.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`, n.time.workType || ''].filter(Boolean).map(esc).join(' · ')}</div>` : '';
    return actCard(cls, icon, title + flags, n.created,
      `${sub}${body ? `<div class="note-text">${esc(body)}</div><button type="button" class="link-btn note-more" hidden>Show More</button>` : ''}
       ${m ? `<div class="note-next"><b>Next Steps</b> ${esc(m[1].trim())}</div>` : ''}${attachHtml(t, files)}`);
  }
  function createdHtml(t, n) {
    return actCard('nk-system', AI.plus, 'Ticket created', n.created,
      `<div class="act-sys"><span>Opened on the ${esc(t.board || '')} board.</span><i>Subject: ${esc(t.summary || '')}</i>${t.contact ? `<i>From: ${esc(t.contact)}${t.contactEmail ? ` &lt;${esc(t.contactEmail)}&gt;` : ''}</i>` : ''}</div>`);
  }
  function fileOnlyHtml(t, g) {
    const who = nameOf(g.by) || g.by || 'Someone';
    const nI = g.files.filter((f) => f.image).length, nD = g.files.length - nI;
    const what = [nI ? `${nI} photo${nI === 1 ? '' : 's'}` : '', nD ? `${nD} file${nD === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    return actCard('nk-files', AI.clip, `${esc(who)} added ${esc(what)}`, g.at, attachHtml(t, g.files));
  }

  // S9: a note or time entry being saved, shown at the top of Activity until the server answers.
  function showPendingEntry(t, n) {
    const box = $('npList'); if (!box) return null;
    box.querySelector('p.empty')?.remove();
    const wrap = document.createElement('div');
    wrap.innerHTML = noteHtml(n, t, []);
    const el = wrap.firstElementChild; el.classList.add('act-pending');
    el.querySelector('.act-card-h time')?.insertAdjacentHTML('beforebegin', '<span class="act-saving" role="status">Saving…</span>');
    if (actSort === 'old') box.appendChild(el); else box.prepend(el);
    return { mark: (txt) => { const x = el.querySelector('.act-saving'); if (x) x.textContent = txt; el.classList.add('act-queued'); }, remove: () => el.remove() };
  }
  const NOTES_FIRST = 6;
  function renderNotes(t, showAll) {
    const box = $('npList');
    if (!box) return;
    // Match each photo/file to a note (same person, within 10 minutes), else its own entry.
    const allFiles = state.openId === t.id ? [...phList, ...fileList] : [];
    const byNote = new Map(), loose = [];
    allFiles.forEach((f) => {
      const ft = new Date(f.at || 0).getTime();
      const n = f.at && t.notes.filter((x) => Math.abs(new Date(x.created) - ft) < 10 * 60000 && sameWho(x.by, f.by)).sort((a, b) => Math.abs(new Date(a.created) - ft) - Math.abs(new Date(b.created) - ft))[0];
      if (n) { if (!byNote.has(n)) byNote.set(n, []); byNote.get(n).push(f); } else loose.push(f);
    });
    const groups = [];
    loose.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0)).forEach((f) => {
      const g = groups.find((x) => x.by === f.by && Math.abs(new Date(x.at) - new Date(f.at || 0)) < 10 * 60000);
      if (g) g.files.push(f); else groups.push({ by: f.by, at: f.at || new Date(0).toISOString(), files: [f], isFiles: true });
    });
    const when0 = (x) => new Date(x.created || x.at || 0).getTime();
    const list = actItems(t, groups).filter((n) => inTab(n, noteFilter))
      .sort((a, b) => (actSort === 'old' ? when0(a) - when0(b) : when0(b) - when0(a)));
    const tabs = $('npFilter'); if (tabs) tabs.innerHTML = noteFilters(t.notes, t, groups);
    if (!list.length) { box.innerHTML = `<p class="empty">${noteFilter === 'all' ? 'No activity yet.' : 'Nothing of this kind yet.'}</p>`; bindActTabs(t); return; }
    // Newest first: show the latest few, "Show N older" opens the rest. Oldest first: everything.
    const shown = showAll || actSort === 'old' ? list : list.slice(0, NOTES_FIRST);
    box.innerHTML = shown.map((n) => (n.isSystem ? createdHtml(t, n) : n.isFiles ? fileOnlyHtml(t, n) : noteHtml(n, t, byNote.get(n)))).join('')
      + (list.length > shown.length ? `<button type="button" class="btn ghost np-older" id="npOlder">Show ${fmt(list.length - shown.length)} Older</button>` : '');
    // Long notes fold to a few lines with Show more.
    box.querySelectorAll('.note-text').forEach((el) => {
      if (el.scrollHeight > el.clientHeight + 4) {
        const b = el.nextElementSibling; b.hidden = false;
        b.addEventListener('click', () => { const open = el.classList.toggle('open'); b.textContent = open ? 'Show less' : 'Show more'; });
      }
    });
    $('npOlder')?.addEventListener('click', () => renderNotes(t, true));
    box.querySelectorAll('[data-ph]').forEach((b) => b.addEventListener('click', () => { const i = phList.findIndex((f) => String(f.id) === b.dataset.ph); if (i >= 0) openPhoto(t, i); }));
    bindActTabs(t);
  }
  function bindActTabs(t) {
    document.querySelectorAll('.np-filter button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.f === noteFilter)); b.setAttribute('aria-selected', String(b.dataset.f === noteFilter));
      b.onclick = () => { noteFilter = b.dataset.f; renderNotes(t); };
    });
    const sel = $('actSort'); if (sel) { sel.value = actSort; sel.onchange = () => { actSort = sel.value; lsSet('actSort', actSort); renderNotes(t); }; }
  }

  // ---------- Ticket panel (phone-first layout, also used for the desktop side panel) ----------
  // Back + ticket number · status pill, title, company/contact, assignee and due · Next step card ·
  // Activity / Details / Files tabs · bottom bar with Add note / time and More.
  const memberNames = new Map();
  let membersLoading = null, membersLoaded = false;
  function loadMemberNames() {
    if (membersLoaded || membersLoading) return membersLoading;
    membersLoading = api('/members').then((list) => { membersLoaded = true; list.forEach((m) => memberNames.set(String(m.identifier).toLowerCase(), m.name)); schMembers = schMembers || list; }).catch(() => {});
    return membersLoading;
  }
  const nameOf = (x) => (x ? memberNames.get(String(x).toLowerCase()) || x : '');
  const prettyTitle = (t) => { const m = String(t.summary || '').match(/^\s*([\w &()/-]{2,30}):\s*(.+)$/); return m && (m[1].toLowerCase() === String(t.board).toLowerCase() || /^onsite$/i.test(m[1])) ? m[2].charAt(0).toUpperCase() + m[2].slice(1) : t.summary; };
  const hrsMin = (h) => { const m = Math.round(Number(h) * 60); return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };
  let dTab = 'activity';
  function dueBadge(t, row) {
    const clock = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 6v4l2.6 1.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    if (row ? row.sla?.paused : t.slaPaused) return `<span class="d-due paused">${clock}Paused</span>`;
    const mins = row?.minsToResolve ?? (t.resolveBy ? Math.round((new Date(t.resolveBy) - Date.now()) / 60000) : null);
    if (mins == null) return t.inSla ? '' : `<span class="d-due late">${clock}Out of SLA</span>`;
    if (mins < 0) return `<span class="d-due late">${clock}${esc(durS(-mins * 60000))} overdue</span>`;
    return `<span class="d-due${mins <= 60 ? ' soon' : ''}">${clock}Due in ${esc(durS(mins * 60000))}</span>`;
  }
  function renderDrawer(t, row) {
    t = { ...t, notes: Array.isArray(t.notes) ? t.notes : [], resources: Array.isArray(t.resources) ? t.resources : [], writes: t.writes && meInfo?.isTech !== false };
    const keep = teDraftGet(); // re-render (names loaded, mode switch) keeps what you typed
    dropWsHead(); $('drawer').classList.remove('ws');
    state.ticket = t; state.ticketRow = row;
    if (t.sample) document.body.classList.add('sample-mode'); // made-up ticket: labeled SAMPLE next to its number
    setTicketNumber(t.id, t.link);
    const ageD = Math.floor((Date.now() - new Date(t.entered)) / 86400000);
    const pod = row?.podCode ? (state.data?.pods || knownPods).find((p) => p.code === row.podCode) || null : null;
    const mineOn = t.resources.some((r) => r.member.toLowerCase() === meId());
    const people = [...new Set([...t.resources.map((r) => r.member), ...String(row?.resources || t.tech || '').split(/\s*,\s*/)].map((x) => String(x || '').trim()).filter(Boolean))];
    const who = people.length
      ? `<span class="d-person"><span class="d-av">${esc(initials(nameOf(people[0])))}</span><span class="d-pname">${esc(nameOf(people[0]))}${people.length > 1 ? ` <span class="hint">+${people.length - 1}</span>` : ''}</span></span>`
      : '<span class="d-person none"><span class="d-av">?</span><span class="d-pname">Unassigned</span></span>';
    const due = dueBadge(t, row);
    const nFiles = '…';
    $('dBody').innerHTML = `
      <div class="d-hero">
        <div class="d-chips">
          ${t.writes ? `<button type="button" class="d-spill" id="dStatusPill" title="Change status">${esc(t.status)}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : `<span class="d-spill ro">${esc(t.status)}</span>`}
          <span class="d-meta">${[esc(String(shortPriority(t.priority)).replace(/\s*\(.*\)$/, '')), esc(t.board), pod ? `<span class="pod-dot pod-${pod.code}"></span>${esc(pod.name)}` : ''].filter(Boolean).join(' · ')}</span>
          <span class="d-pchip">${esc(String(shortPriority(t.priority)).replace(/\s*\(.*\)$/, ''))}</span>
          ${due ? `<span class="d-duechip">${due}</span>` : ''}
        </div>
        <h2 class="d-title" id="dTitle" title="${esc(t.summary)}">${esc(prettyTitle(t))}</h2>
        <p class="d-sub">${esc([t.company, t.contact].filter(Boolean).join(' · '))}</p>
        <ul class="d-icrows">
          <li><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 17V5.5l6-2.5v14M9.5 17V8l7 2.5V17M2 17h16M6 7.5v.01M6 10.5v.01M6 13.5v.01M12.5 12v.01M12.5 14.5v.01" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>${esc(t.company) || '—'}</li>
          ${t.contact ? `<li><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="7" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4 17a6 6 0 0 1 12 0" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>${esc(t.contact)} <span class="hint">(contact)</span>${t.contactPhone ? ` · <a href="tel:${esc(t.contactPhone)}">${esc(t.contactPhone)}</a>` : ''}</li>` : ''}
          <li><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="7" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4 17a6 6 0 0 1 12 0" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>${people.length ? `${esc(nameOf(people[0]))} <span class="hint">(owner)</span>${people.length > 1 ? ` <span class="hint">+${people.length - 1}</span>` : ''}` : '<span class="hint">Unassigned</span>'}</li>
        </ul>
        <div class="d-who">${who}${due ? `<span class="d-sep" aria-hidden="true"></span>${due}` : ''}</div>
      </div>
      <section class="ai-card" id="aiCard"></section>
      <nav class="d-tabs" role="tablist" aria-label="Ticket">
        <button type="button" role="tab" data-tab="activity">Activity</button>
        <button type="button" role="tab" data-tab="details">Details</button>
        <button type="button" role="tab" data-tab="files">Files <span class="d-tabn" id="phCountTab"></span></button>
      </nav>
      <div class="d-pane" data-pane="activity" role="tabpanel">
        <section class="notes-pod" id="notesPod">
          <header class="act-head">
            <div><h3>Activity</h3>${noteHours(t.notes) ? `<p class="hint">${noteHours(t.notes)} h logged</p>` : ''}</div>
            <select id="actSort" class="act-sort" aria-label="Order"><option value="new">Newest First</option><option value="old">Oldest First</option></select>
          </header>
          <div class="np-filter act-tabs" id="npFilter" role="tablist" aria-label="Show">${noteFilters(t.notes, t)}</div>
          ${t.writes ? `
          <div id="teHome" hidden><form class="te-pod te-sheet" id="teForm" autocomplete="off" novalidate>
        <div class="seg te-mode" role="group" aria-label="What are you adding?">
          <button type="button" data-m="time" aria-pressed="true">⏱ Time Entry</button><button type="button" data-m="note" aria-pressed="false">✎ Note Only</button>
        </div>
        <input type="checkbox" id="teTime" checked hidden>
        <div class="te-notes">
          <div class="te-notes-head">
            <label for="teNotes" class="cl-lbl">What did you do?</label>
            <details class="menu tpl-menu" id="teTplMenu">
              <summary class="btn outline sm" title="Put a note template in the notes box to fill out">Template ▾</summary>
              <div class="menu-pop tpl-pop"><div id="teTplList" class="tpl-items"><span class="hint">Loading…</span></div>
                <button type="button" class="menu-item" id="teTplManage">Manage Templates…</button></div>
            </details>
          </div>
          <textarea id="teNotes" placeholder="e.g. Remoted in, rebuilt the Outlook profile, mail is syncing again." maxlength="8000"></textarea>
          <span class="hint tpl-tip" id="teTplTip" hidden>Fill in each [blank]. Press Tab to jump to the next one.</span>
        </div>
        <label class="next-field"><span class="cl-lbl">Next steps <span class="req">required</span></span>
          <textarea id="teNext" rows="2" maxlength="1000" placeholder="What happens next, and who does it?"></textarea>
        </label>
        <div class="cl-chips te-nextq" id="teNextQuick"><button type="button" class="cl-chip">Call the user to confirm it’s fixed.</button><button type="button" class="cl-chip">Waiting on the client to reply.</button><button type="button" class="cl-chip">Schedule an onsite visit.</button><button type="button" class="cl-chip">Close if no issues by tomorrow.</button></div>
        <div class="te-timebox" id="teTimeFields">
          <div class="te-when">
            <label>Start<input type="time" id="teStart" required></label>
            <span class="te-arrow" aria-hidden="true">→</span>
            <label>End<span class="te-time"><input type="time" id="teEnd"><button type="button" class="btn sm" id="teEndNow" title="Set end to now">Now</button></span></label>
            <span class="te-dur"><output id="teHours">—</output><small>hrs</small></span>
          </div>
          <div class="cl-chips te-quick" id="teQuick"><button type="button" class="cl-chip" data-min="15">15 min</button><button type="button" class="cl-chip" data-min="30">30 min</button><button type="button" class="cl-chip" data-min="45">45 min</button><button type="button" class="cl-chip" data-min="60">1 hr</button><button type="button" class="cl-chip" data-min="90">1½ hr</button><button type="button" class="cl-chip" data-min="120">2 hr</button></div>
          <div class="te-today" id="teToday"><span class="hint">Loading today’s time…</span></div>
          <details class="te-more"><summary>Date, Work Type, Billable</summary>
            <div class="te-grid">
              <label>Date<input type="date" id="teDate" required></label>
              <label>Deduct (hrs)<input type="number" id="teDeduct" min="0" step="0.25" value="0.00"></label>
              <label>Work Type<select id="teWorkType"><option>Loading…</option></select></label>
              <label>Billable<select id="teBillable"></select></label>
            </div>
          </details>
        </div>
        <div class="te-row">
          <div class="te-flags" role="group" aria-label="Add notes to">
            <span>Add notes to:</span>
            <label class="check"><input type="checkbox" id="teDiscussion"> Discussion</label>
            <label class="check"><input type="checkbox" id="teInternal" checked> Internal</label>
            <label class="check"><input type="checkbox" id="teResolution"> Resolution</label>
          </div>
        </div>
        <div class="note-row">
          <span class="hint" id="teHint">Discussion and Resolution notes can be seen by the client.</span>
          <label class="check te-release" id="teReleaseWrap" hidden><input type="checkbox" id="teRelease"> Take Me Off This Ticket When I Leave</label>
          <span class="te-err" id="teErr" role="alert"></span>
          <span class="te-btns"><button class="btn ghost" type="button" id="teCancel">Cancel</button><button class="btn primary save-back" type="submit" id="teSaveClose" data-close="1">Save and Go Back</button><button class="btn outline" type="submit" id="teSave">Save and Stay</button></span>
        </div>
      </form></div>` : ''}
          <div class="timeline" id="npList"></div>
        </section>
      </div>
      <div class="d-pane" data-pane="details" role="tabpanel" hidden>
        ${t.writes ? `<div class="d-actions d-status-row"><label class="d-lbl" for="dStatus">Status</label><select id="dStatus" aria-label="Status"><option>${esc(t.status)}</option></select>
          <button class="btn" id="dSaveStatus" type="button" disabled>Update</button></div>` : ''}
        <section class="d-section res-pod" id="res"></section>
        <dl class="d-facts">
          <div><dt>Company</dt><dd>${esc(t.company) || '—'}</dd></div>
          <div><dt>Contact</dt><dd><b class="ct-name">${esc(t.contact) || '—'}</b><span class="ct-reach" id="dContactReach">${reachBtns({ email: t.contactEmail, phone: t.contactPhone }, t)}</span>${t.writes && t.company ? '<button type="button" class="link-btn" id="dContactChange">Change Contact</button>' : ''}</dd></div>
          <div><dt>Ticket</dt><dd>#${t.id} <button type="button" class="link-btn" id="dCopy">Copy</button>${t.link ? ` · <a class="link-btn" href="${esc(t.link)}" target="_blank" rel="noopener">Open in ConnectWise ↗</a>` : ''}</dd></div>
          <div><dt>Assigned</dt><dd>${people.length ? people.map((x) => esc(nameOf(x))).join(', ') : 'Unassigned'}${t.writes ? ` <button type="button" class="link-btn" id="dAssign">${mineOn ? 'Remove Me' : 'Assign Me'}</button>` : ''}</dd></div>
          <div><dt>Due</dt><dd>${row?.resolveBy ? `${dueCell(row)} <span class="hint">${esc(when(row.resolveBy))}</span>` : row?.sla?.paused ? slaCell(row) : t.resolveBy ? `${dueBadge(t, null)} <span class="hint">${esc(when(t.resolveBy))}</span>` : (t.inSla ? 'Within SLA' : '<span class="due-text-past">Out of SLA</span>')}</dd></div>
          <div><dt>Priority</dt><dd>${canEditFields(t) ? `<select id="dPriority" class="d-fsel" aria-label="Priority"><option value="${esc(t.priorityId ?? '')}">${esc(t.priority || '—')}</option></select>` : esc(t.priority) || '—'}</dd></div>
          <div><dt>Board</dt><dd>${canEditFields(t) ? `<select id="dBoard" class="d-fsel" aria-label="Board"><option value="${esc(t.boardId ?? '')}">${esc(t.board)}</option></select>` : esc(t.board)}${pod ? `<span class="d-pod">${canEditFields(t) ? '' : ' · '}<span class="pod-dot pod-${pod.code}"></span>${esc(pod.name)} pod</span>` : ''}</dd></div>
          <div><dt>Opened</dt><dd>${esc(when(t.entered))} <span class="hint">(${days(ageD) === 'today' ? 'today' : days(ageD) + ' ago'})</span></dd></div>
          ${t.team || t.where ? `<div><dt>Team · where</dt><dd>${esc([t.team, t.where].filter(Boolean).join(' · '))}</dd></div>` : ''}
        </dl>
        <section class="d-section site-pod" id="sitePod" aria-label="Approvers and contacts"><p class="hint">Loading approvers and contact…</p></section>
        <section class="d-section client-pod" id="clientPod"><h3>${esc(t.company || 'Client')}</h3><p class="hint">Loading this client’s other tickets…</p></section>
      </div>
      <div class="d-pane" data-pane="files" role="tabpanel" hidden>
        <section class="photos-pod" id="photosPod">
          <header class="np-head"><h3>Photos &amp; Files <span class="count-pill" id="phCount">${nFiles}</span></h3>
            ${t.writes ? `<label class="btn sm ghost ph-add ph-attach"><input type="file" multiple hidden id="fileInput"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.5 6.5l-6 6a1.8 1.8 0 0 0 2.5 2.5l6.5-6.5a3.2 3.2 0 0 0-4.5-4.5L5.5 10.5a4.6 4.6 0 0 0 6.5 6.5l5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Attach file</label>
            <label class="btn sm ghost ph-add"><input type="file" accept="image/*" multiple hidden id="phInput"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h2l1.2-1.6h4.6L13.5 5h2A1.5 1.5 0 0 1 17 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="10" cy="10.5" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>Add photo</label>` : ''}
          </header>
          <div class="ph-grid" id="phGrid"><span class="hint">Loading…</span></div>
          <ul class="file-list" id="fileList" hidden></ul>
        </section>
      </div>
`;
    // Bottom bar
    $('dFoot').hidden = false;
    $('dFoot').innerHTML = `${t.writes ? `<button type="button" class="btn d-add" id="dNote"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.5 3.5l3 3L7 16H4v-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><span class="d-add-full">Add Note / Time</span><span class="d-add-short">Note / Time</span></button>` : ''}
      <button type="button" class="btn ghost d-pin" id="dOnsite" data-company="${esc(t.company?.name || t.company || '')}" data-board="${esc(t.board || '')}" hidden>📍</button>
      ${t.writes ? '<button type="button" class="btn ghost d-schedf" id="dSchedFoot" aria-label="Schedule" title="Schedule"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 8h14M7 3v3M13 3v3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span class="d-schedf-lbl">Schedule</span></button>' : ''}
`;

    // Tabs
    const setTab = (name) => {
      dTab = name;
      $('dBody').querySelectorAll('.d-tabs [data-tab]').forEach((b) => { const on = b.dataset.tab === name; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
      $('dBody').querySelectorAll('.d-pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
    };
    $('dBody').querySelectorAll('.d-tabs [data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    setTab(dTab === 'details' || dTab === 'files' ? dTab : 'activity');

    renderNotes(t);
    loadPhotos(t);
    loadSiteInfo(t);
    $('dContactChange')?.addEventListener('click', () => openContactSearch());
    renderResources(t);
    loadClientPod(t);
    renderAiCard(t);
    // First ticket opened: fetch people's full names once, then redraw with them.
    if (!membersLoaded) loadMemberNames()?.then(() => { if (membersLoaded && state.openId === t.id && !$('drawer').classList.contains('composing')) renderDrawer(t, row); });

    // The ⋯ menu is gone (Della, Nov 30): everything in it already had a place on the ticket, so it lives
    // there now. Escalate is a header button beside Hudu; status and Close Ticket are on the status pill;
    // Schedule is in the footer (an icon on phones); photos and files in Files; copy, ConnectWise and
    // Assign / Remove Me in Details.
    $('dEscalate').hidden = !t.writes;
    $('dEscalate').onclick = () => openEscalate(t);
    $('dCopy')?.addEventListener('click', () => { navigator.clipboard?.writeText(String(t.id)).then(() => toast(`Copied #${t.id}`)).catch(() => toast(`#${t.id}`)); });
    drawerT = t;
    $('dHudu').hidden = !t.company;
    $('dHudu').onclick = () => openHudu(t);
    syncChatBtn();
    getSite(t).catch(() => {}); // warm the cache so the Hudu click can open the tab straight away
    // Worked on Today (section 7): another technician's time, note or Working on This today.
    workedToday(t.id).then((d) => {
      if (state.openId !== t.id || !d?.people?.length || $('dWtd')) return;
      const box = document.createElement('div'); box.id = 'dWtd'; box.innerHTML = workedTodayHtml(d);
      placeDetailCard(box);
      box.querySelector('[data-wtd]')?.addEventListener('click', () => document.querySelector('#dBody [data-tab="activity"]')?.click());
    }).catch(() => {});
    renderTicketVisit(t);
    renderOnsiteDrawerBtn();
    if (state.autoPin === t.id) { state.autoPin = null; autoPinHd(t); }
    $('dOnsite').addEventListener('click', () => {
      if ($('dOnsite').dataset.mode === 'hd') { hdPinClick(t); return; }
      if ($('dOnsite').dataset.mode === 'assign') { assignPinClick(t); return; }
      osTickets.set(Number(t.id), { summary: t.summary, company: t.company?.name || t.company || '' });
      if (onsiteData?.me?.current?.id === t.id) setOnsiteTicket(null); else startOnsiteTicket(t);
    });
    if (!t.writes) { applyWorkspace(t, row); return; }
    $('dSchedFoot')?.addEventListener('click', () => openSchedule(t.id));
    $('phInput')?.addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; uploadPhotos(t, files); });
    $('fileInput')?.addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; uploadPhotos(t, files); });
    // Add note / time opens as a panel (a sheet from the bottom on phones) over the ticket.
    const showForm = (on) => {
      if (isWs()) { if (on) $('teNotes')?.focus(); return; }
      if (!on) { closeSheet(); return; }
      openSheet(`Add Note / Time · #${t.id}`, $('teHome'), false, 'te');
      setTimeout(() => $('teNotes')?.focus({ preventScroll: true }), 120);
    };
    $('dNote').addEventListener('click', () => showForm(true));
    $('teCancel').addEventListener('click', () => showForm(false));
    $('dAssign').addEventListener('click', async () => {
      closeSheet();
      const mine = t.resources.filter((r) => r.member.toLowerCase() === meId());
      if (mine.length) {
        if (!confirm(`Take yourself off #${t.id}?${mine.some((r) => r.start) ? ' This also removes it from your calendar.' : ''}`)) return;
        try {
          for (const r of mine) await api(`/tickets/${t.id}/resources/${r.id}`, { method: 'DELETE' });
          toast(`You’re off #${t.id}`);
          if (onsiteData?.me?.current?.id === t.id) setOnsiteTicket(null);
          await load(true); if (qType() === 'mine') await loadMine(true); openTicket(t.id);
        } catch (err) { toast(err.message, true); }
        return;
      }
      try {
        await api(`/tickets/${t.id}/assign`, { method: 'POST', body: {} });
        toast(`You’re assigned to #${t.id}`);
        await load(true); if (qType() === 'mine') await loadMine(true); openTicket(t.id);
      } catch (err) { toast(err.message, true); }
    });
    // Status: the pill and "Change status" open a list; Details has the select too.
    let statuses = null;
    const setStatus = async (opt) => {
      if (opt.closed && !confirm(`Set #${t.id} to "${opt.name}"? This closes the ticket.`)) return;
      try {
        await api(`/tickets/${t.id}/status`, { method: 'PATCH', body: { statusId: Number(opt.id), expectedStatusId: t.statusId ?? undefined } });
        toast(`#${t.id} set to ${opt.name}`);
        await load(true); if (qType() === 'mine') await loadMine(true); openTicket(t.id);
      } catch (err) { toast(err.message, true); }
    };
    const statusSheet = async () => {
      closeSheet();
      if (!statuses) { try { statuses = await api(`/boards/${t.boardId}/statuses`); } catch (err) { toast(err.message, true); return; } }
      const box = document.createElement('div');
      box.innerHTML = `<button type="button" class="sheet-item danger" data-close-t>${MI.closeT}<span>Close Ticket…</span></button><div class="sheet-sep"></div>`
        + statuses.map((x) => `<button type="button" class="sheet-item${x.name === t.status ? ' cur' : ''}" data-s="${x.id}">${x.name === t.status ? '● ' : ''}${esc(x.name)}${x.closed ? ' <span class="hint">· closes ticket</span>' : ''}</button>`).join('');
      // Wire the buttons before openSheet moves them into the pop-up (they used to be wired after, so
      // picking a status from this list did nothing).
      box.querySelector('[data-close-t]').addEventListener('click', () => { closeSheet(); closeTicket(); });
      // A closing status asks "What fixed it?" first (the old Close ticket), with that status picked.
      box.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => { closeSheet(); const x = statuses.find((y) => String(y.id) === b.dataset.s); if (x && x.name !== t.status) { if (x.closed) closeTicket(x); else setStatus(x); } }));
      openSheet('Status', box, true);
    };
    $('dStatusPill')?.addEventListener('click', statusSheet);
    // Close ticket: say what fixed it, pick the closing status, done. Adds a Resolution note
    // (the client can see it), sets the status, unpins it if you're on it, and backs out.
    const closeTicket = async (want) => {
      closeSheet();
      if (!statuses) { try { statuses = await api(`/boards/${t.boardId}/statuses`); } catch (err) { toast(err.message, true); return; } }
      const closing = statuses.filter((x) => x.closed);
      if (!closing.length) { toast('This board has no closing status', true); return; }
      const pick = (want?.id != null && closing.find((x) => x.id === want.id)) || closing.find((x) => /^resolved/i.test(x.name)) || closing.find((x) => /resolved|complete/i.test(x.name)) || closing[0];
      const box = document.createElement('div');
      box.innerHTML = `<form class="close-form" id="clForm" novalidate>
          <label class="cl-lbl" for="clNote">What fixed it?</label>
          <textarea id="clNote" rows="4" maxlength="8000" placeholder="e.g. Replaced the toner and printed a test page. User confirmed it’s working."></textarea>
          <div class="cl-chips" id="clQuick">${['User confirmed it’s working.', 'No response from the client, closing.', 'Duplicate ticket.', 'Fixed remotely.'].map((q) => `<button type="button" class="cl-chip">${esc(q)}</button>`).join('')}</div>
          <label class="cl-lbl" for="clStatus">Close as</label>
          <select id="clStatus">${closing.map((x) => `<option value="${x.id}" ${x.id === pick.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
          <label class="check cl-vis"><input type="checkbox" id="clClient" checked> Client can see this note</label>
          <button type="submit" class="btn cl-go" id="clGo"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Close ticket #${t.id}</button>
        </form>`;
      openSheet(`Close #${t.id} · ${shortText(prettyTitle(t), 40)}`, box, true);
      addMic($('clNote'));
      $('clQuick').querySelectorAll('.cl-chip').forEach((b) => b.addEventListener('click', () => { const n = $('clNote'); n.value = (n.value.trim() ? n.value.trim() + ' ' : '') + b.textContent; n.focus(); }));
      setTimeout(() => $('clNote')?.focus(), 80);
      $('clForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const note = $('clNote').value.trim();
        if (!note) { toast('Say what fixed it first', true); $('clNote').focus(); return; }
        const st = statuses.find((x) => String(x.id) === $('clStatus').value);
        $('clGo').disabled = true; $('clGo').lastChild.textContent = 'Closing…';
        try {
          const client = $('clClient').checked;
          await api(`/tickets/${t.id}/notes`, { method: 'POST', body: { text: note, resolution: true, closing: true, discussion: false, internal: !client } });
          await api(`/tickets/${t.id}/status`, { method: 'PATCH', body: { statusId: Number(st.id), expectedStatusId: t.statusId ?? undefined } });
          closeSheet();
          if (onsiteData?.me?.current?.id === t.id) setOnsiteTicket(null);
          closeDrawer();
          toast(`#${t.id} closed · ${st.name}`);
          load(true); if (qType() === 'mine') loadMine(true);
        } catch (err) { toast(err.message, true); $('clGo').disabled = false; $('clGo').lastChild.textContent = `Close ticket #${t.id}`; }
      });
    };
    $('dCloseTicket')?.addEventListener('click', () => closeTicket());
    if (t.boardId != null) {
      api(`/boards/${t.boardId}/statuses`).then((list) => {
        statuses = list;
        const sel = $('dStatus');
        if (!sel || state.openId !== t.id) return;
        sel.innerHTML = list.map((x) => `<option value="${x.id}" data-closed="${x.closed}" ${x.name === t.status ? 'selected' : ''}>${esc(x.name)}${x.closed ? ' (closes ticket)' : ''}</option>`).join('');
        sel.addEventListener('change', () => { $('dSaveStatus').disabled = sel.selectedOptions[0].value == t.statusId; });
      }).catch(() => {});
    }
    $('dSaveStatus').addEventListener('click', () => { const o = $('dStatus').selectedOptions[0]; setStatus({ id: o.value, name: o.textContent.replace(' (closes ticket)', ''), closed: o.dataset.closed === 'true' }); });
    setupTimeEntry(t);
    setupFieldSelects(t);
    applyWorkspace(t, row);
    if (keep) teDraftSet(keep);
  }

  // ---------- Full-screen ticket workspace (desktop, Della's mockup + spec, 2026-11-25) ----------
  // Header: Back · #id · subject · status · priority · due | Work on this · Schedule · More.
  // Three columns: Ticket details (left) · Next step + Activity / Files (center) · Add entry docked (right).
  // The same elements as the panel, moved into place, so every handler, permission and save path is unchanged.
  const wsWide = matchMedia('(min-width: 1100px)');
  const isWs = () => wsWide.matches && $('drawer').classList.contains('full');
  function applyWorkspace(t, row) {
    const on = isWs();
    $('drawer').classList.toggle('ws', on);
    if (!on) return;
    const body = $('dBody');
    const pane = (n) => body.querySelector(`.d-pane[data-pane="${n}"]`);
    const det = pane('details');
    // Grab everything by reference first: once moved into the (not yet attached) grid, ids can't be looked up.
    const home = body.querySelector('#teHome');
    const sr = body.querySelector('.d-status-row');
    const grid = document.createElement('div'); grid.className = 'ws-grid';
    // Left: ticket details, the less-used parts folded.
    const left = document.createElement('aside'); left.className = 'ws-left'; left.id = 'wsLeft'; left.setAttribute('aria-label', 'Ticket details');
    // Section 30: the Reference Rail. One rail with tabs (Details, Schedule, Client History, Site Info,
    // Agreements from ConnectWise) in place of the old left column; it scrolls by itself, resizes from its edge,
    // collapses to a strip, and remembers width, collapsed and last tab per person. Switching tabs moves
    // nothing in the entry form, so typing, time fields and Working on This are never touched.
    const RAIL = [['details', 'Details'], ['schedule', 'Schedule'], ['history', 'Client History'], ['site', 'Site Info'], ['agreements', 'Agreements']];
    const railTab = RAIL.some(([k]) => k === lsGet('railTab')) ? lsGet('railTab') : 'details';
    left.innerHTML = `<div class="ws-lhead"><div class="rail-tabs" role="tablist" aria-label="Reference">${RAIL.map(([k, l]) => `<button type="button" role="tab" data-rail="${k}" aria-selected="${k === railTab}">${l}</button>`).join('')}</div><button type="button" class="icon-btn rail-collapse" id="railCollapse" aria-label="Collapse the reference rail" title="Collapse">‹</button><button type="button" class="icon-btn ws-lclose" id="wsLeftClose" aria-label="Hide details">×</button></div>`;
    const pnl = {};
    for (const [k] of RAIL) { const d = document.createElement('div'); d.className = 'rail-pane'; d.dataset.pane = k; d.hidden = k !== railTab; d.setAttribute('role', 'tabpanel'); left.appendChild(d); pnl[k] = d; }
    const facts = det.querySelector('.d-facts'); if (facts) pnl.details.appendChild(facts);
    const res = body.querySelector('#res'); if (res) pnl.schedule.appendChild(res);
    const site = body.querySelector('#sitePod'); if (site) pnl.site.appendChild(site);
    if (t.company) pnl.site.insertAdjacentHTML('afterbegin', `<div class="rail-hudu"><button type="button" class="btn outline" id="railHudu">Open ${esc(t.company)} in Hudu</button><span class="hint">Opens in a Hudu tab. Clicking again reuses that tab. Sign in to Hudu there once.</span></div>`);
    const client = body.querySelector('#clientPod'); if (client) pnl.history.appendChild(client); else pnl.history.innerHTML = '<p class="hint">No other tickets for this company.</p>';
    left.querySelectorAll('[data-rail]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.rail; lsSet('railTab', k);
      left.querySelectorAll('[data-rail]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      for (const [kk, d] of Object.entries(pnl)) d.hidden = kk !== k;
      if (k === 'agreements') loadAgreements(t, pnl.agreements);
    }));
    if (railTab === 'agreements') loadAgreements(t, pnl.agreements);
    left.querySelector('#railHudu')?.addEventListener('click', () => openHudu(t));
    // Resize from the right edge; collapse to a strip. Wide screens only (narrower ones overlay it).
    const grip = document.createElement('div'); grip.className = 'rail-grip'; grip.setAttribute('role', 'separator'); grip.setAttribute('aria-orientation', 'vertical'); grip.setAttribute('aria-label', 'Resize the reference rail'); grip.tabIndex = 0;
    left.appendChild(grip);
    const applyRail = () => {
      const collapsed = lsGet('railCollapsed') === '1', w = Math.min(640, Math.max(260, Number(lsGet('railW')) || 0));
      grid.classList.toggle('rail-min', collapsed);
      grid.style.setProperty('--rail-w', collapsed ? '44px' : lsGet('railW') ? `${w}px` : '');
      const cb = left.querySelector('#railCollapse'); if (cb) { cb.textContent = collapsed ? '›' : '‹'; cb.setAttribute('aria-label', collapsed ? 'Expand the reference rail' : 'Collapse the reference rail'); }
    };
    applyRail();
    left.querySelector('#railCollapse').addEventListener('click', () => { lsSet('railCollapsed', lsGet('railCollapsed') === '1' ? '0' : '1'); applyRail(); });
    grip.addEventListener('pointerdown', (e) => {
      if (lsGet('railCollapsed') === '1') return;
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = left.getBoundingClientRect().width;
      const move = (ev) => grid.style.setProperty('--rail-w', `${Math.min(640, Math.max(260, w0 + ev.clientX - x0))}px`);
      const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); lsSet('railW', String(Math.round(left.getBoundingClientRect().width))); };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
    });
    grip.addEventListener('keydown', (e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; const w = Math.min(640, Math.max(260, left.getBoundingClientRect().width + (e.key === 'ArrowRight' ? 20 : -20))); lsSet('railW', String(Math.round(w))); applyRail(); });
    // Center: pinned Next step, then Activity / Files.
    const mid = document.createElement('section'); mid.className = 'ws-mid';
    const ai = body.querySelector('#aiCard'); if (ai) mid.appendChild(ai);
    const tabs = body.querySelector('.d-tabs'); if (tabs) { tabs.querySelector('[data-tab="details"]')?.remove(); const a = tabs.querySelector('[data-tab="activity"]'); if (a) a.innerHTML = `Activity <span class="d-tabn">${fmt(t.notes.length)}</span>`; mid.appendChild(tabs); }
    ['activity', 'files'].forEach((n) => { const p = pane(n); if (p) mid.appendChild(p); });
    if (dTab === 'details') tabs?.querySelector('[data-tab="activity"]')?.click();
    // Right: Add entry, docked.
    const right = document.createElement('aside'); right.className = 'ws-right'; right.setAttribute('aria-label', 'Add entry');
    if (home && t.writes) {
      right.innerHTML = '<h3 class="ws-rh">Add Entry</h3>';
      home.hidden = false; right.appendChild(home);
    } else right.innerHTML = `<h3 class="ws-rh">Add Entry</h3><p class="hint">${t.closed ? 'This ticket is closed.' : 'You can view this ticket but not add to it.'}</p>`;
    grid.append(left, mid, right);
    body.querySelector('.d-hero')?.setAttribute('hidden', '');
    det.remove();
    body.appendChild(grid);
    if (home && t.writes) wsFormLayout(t);
    // Header bar
    const head = document.createElement('div'); head.className = 'ws-head'; head.id = 'wsHead';
    const due = dueBadge(t, row);
    head.innerHTML = `<h1 class="ws-title" title="${esc(t.summary)}">${esc(prettyTitle(t))}</h1>
      <div class="ws-chips"><span class="ws-status" id="wsStatusSlot">${t.writes ? '' : `<span class="d-spill ro">${esc(t.status)}</span>`}</span>
        <span class="d-pchip">${esc(String(shortPriority(t.priority)).replace(/\s*\(.*\)$/, ''))}</span>${due ? `<span class="d-duechip">${due}</span>` : ''}</div>
      <div class="ws-actions" id="wsActions"><button type="button" class="btn outline ws-detbtn" id="wsDetBtn" aria-controls="wsLeft" aria-expanded="false">Details</button></div>`;
    // At-a-glance strip under the title: the facts read most, so the details column is for digging in.
    const brief = document.createElement('div'); brief.className = 'ws-brief'; brief.id = 'wsBrief';
    const factOf = (label) => { const d = [...(facts?.querySelectorAll(':scope > div') || [])].find((x) => x.querySelector('dt')?.textContent.trim() === label)?.querySelector('dd'); if (!d) return ''; const c = d.cloneNode(true); c.querySelectorAll('select').forEach((x) => x.replaceWith(x.selectedOptions[0]?.textContent || '')); c.querySelectorAll('button, .ct-reach, .hint').forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
    const bits = [
      ['Company', esc(t.company || '—')],
      ['Contact', `${esc(t.contact || '—')}${t.contactPhone ? ` <a class="wb-call" href="tel:${esc(String(t.contactPhone).replace(/[^\d+]/g, ''))}">${esc(t.contactPhone)}</a>` : ''}`],
      ['Assigned', esc(factOf('Assigned') || 'Unassigned')],
      ['Board', esc(factOf('Board') || t.board || '')],
      ['Opened', esc(factOf('Opened') || '')],
    ].filter(([, v]) => v);
    brief.innerHTML = bits.map(([k, v]) => `<span class="wb-item"><span class="wb-k">${k}</span><span class="wb-v">${v}</span></span>`).join('');
    head.appendChild(brief);
    briefCall(); // the contact lookup may already have found a number
    const dh = document.querySelector('#drawer .d-head');
    dh.insertBefore(head, dh.querySelector('.d-head-r'));
    if (sr) head.querySelector('#wsStatusSlot').appendChild(sr);
    const acts = head.querySelector('#wsActions');
    ['dChat', 'dEscalate', 'dHudu', 'dOnsite', 'dSchedFoot'].forEach((id) => { const b = $(id); if (b) acts.appendChild(b); });
    $('dFoot').hidden = true;
    $('wsDetBtn').addEventListener('click', () => { const o = !$('wsLeft').classList.contains('open'); $('wsLeft').classList.toggle('open', o); $('wsDetBtn').setAttribute('aria-expanded', String(o)); });
    $('wsLeftClose').addEventListener('click', () => { $('wsLeft').classList.remove('open'); $('wsDetBtn').setAttribute('aria-expanded', 'false'); });
  }
  // Add entry in the workspace: Work notes → Next step → Start/End → note destination → Date, work type & billing → status → save.
  function wsFormLayout(t) {
    const f = $('teForm'); if (!f || f.dataset.ws) return;
    f.dataset.ws = '1';
    const lbl = f.querySelector('label[for="teNotes"]'); if (lbl) lbl.textContent = 'Work notes';
    const nl = f.querySelector('.next-field .cl-lbl'); if (nl) nl.innerHTML = 'Next step <span class="req">required</span>';
    const more = f.querySelector('.te-more'), row = f.querySelector('.te-row'), flags = f.querySelector('.te-flags');
    if (more && row) row.appendChild(more);
    const sum = more?.querySelector('summary'); if (sum) sum.textContent = 'Date, Work Type & Billing';
    if (flags) { flags.querySelector('span').textContent = 'Work note destination'; const h = $('teHint'); if (h) { h.textContent = 'Discussion and Resolution are visible to the client.'; flags.appendChild(h); } }
    $('teCancel').hidden = true;
    const sc = $('teSaveClose'), sv = $('teSave');
    sc.className = 'btn primary save-back'; sc.textContent = 'Save and Go Back';
    sv.className = 'btn outline'; sv.textContent = 'Save and Stay';
    sc.parentNode.insertBefore(sc, sv);
  }
  // Draft: what's typed in the entry form (kept across re-renders; Back asks before throwing it away).
  const TE_FIELDS = ['teNotes', 'teNext', 'teStart', 'teEnd', 'teDate'];
  function teDraftGet() {
    const f = $('teForm'); if (!f || !f.dataset.dirty) return null;
    const d = { id: state.ticket?.id, timed: $('teTime')?.checked };
    TE_FIELDS.forEach((k) => { d[k] = $(k)?.value || ''; });
    return d;
  }
  function teDraftSet(d) {
    if (!d || d.id !== state.ticket?.id || !$('teForm')) return;
    TE_FIELDS.forEach((k) => { if ($(k) && d[k] != null) { $(k).value = d[k]; $(k).dispatchEvent(new Event('input')); } });
    if ($('teTime').checked !== d.timed) $('teForm').querySelector(`.te-mode [data-m="${d.timed ? 'time' : 'note'}"]`)?.click();
    $('teForm').dataset.dirty = '1';
  }
  const teHasDraft = () => { const f = $('teForm'); return !!(f && f.dataset.dirty && ($('teNotes').value.trim() || $('teNext').value.trim())); };
  // Drafts are also kept in this browser (per ticket, 7 days), so nothing typed is lost to a reload,
  // an expired sign-in, a crash or a failed save. Cleared when the entry saves or you discard it.
  const DRAFT_PREFIX = 'dispatch.draft.';
  function draftStore(id, d) {
    try { if (d && (d.teNotes?.trim() || d.teNext?.trim())) localStorage.setItem(DRAFT_PREFIX + id, JSON.stringify({ ...d, at: Date.now() })); else localStorage.removeItem(DRAFT_PREFIX + id); } catch { /* storage full or off */ }
  }
  function draftLoad(id) {
    try { const d = JSON.parse(localStorage.getItem(DRAFT_PREFIX + id) || 'null'); if (d && Date.now() - d.at < 7 * 86400000) return d; localStorage.removeItem(DRAFT_PREFIX + id); } catch { /* ignore */ }
    return null;
  }
  const draftClear = (id) => { try { localStorage.removeItem(DRAFT_PREFIX + id); } catch { /* ignore */ } };
  // Every way out of a ticket with unsaved typing comes through here (Back, Esc, the backdrop,
  // opening another ticket, a link, the browser's back button). Keep editing / leave (the draft is
  // kept for this ticket) / discard.
  function confirmLeave(then) {
    if (!state.openId || !teHasDraft()) { then(); return; }
    const id = state.openId;
    draftStore(id, teDraftGet());
    openInfo('Unsaved entry', `<p>You have work notes or a next step that aren’t saved on <b>#${id}</b>.</p>
      <div class="ws-leave"><button type="button" class="btn primary" id="wsKeep">Keep Editing</button><button type="button" class="btn outline" id="wsLater">Leave · Keep the Draft</button><button type="button" class="btn outline danger" id="wsDiscard">Discard Draft</button></div>`);
    $('wsKeep').addEventListener('click', () => { closeInfo(); $('teNotes')?.focus(); });
    $('wsLater').addEventListener('click', () => { closeInfo(); delete $('teForm').dataset.dirty; toast(`Draft kept for #${id}. It comes back when you open the ticket.`); then(); });
    $('wsDiscard').addEventListener('click', () => { closeInfo(); delete $('teForm').dataset.dirty; draftClear(id); then(); });
  }
  // Take Me Off This Ticket When I Leave: on an actual exit only (Save and Go Back, X, Back, opening another
  // ticket). Removes only me and clears my green indicator; status and other people stay. Opening Hudu,
  // Company Services, Escalate, Email or Teams is not an exit. Returns a short note for the toast.
  async function releaseOnExit(t) {
    if (!t || !t.writes || t.closed || !$('teRelease')?.checked || state.ticket?.id !== t.id) return '';
    try {
      const r = await stopWorking({ removeAssignment: true, ticketId: t.id });
      loadPresence();
      return r.removed ? `you’re off #${t.id}${r.keptBookings ? ' (your booked visit stays)' : ''}` : '';
    } catch (err) { toast(`Couldn’t take you off #${t.id}: ${err.message}`, true); return ''; }
  }
  // Swipe back / Back while a ticket is open: close it the normal way (unsaved-draft check, Take Me Off).
  // The step is put back first, so Keep Editing stays on the ticket and closing removes it once.
  window.addEventListener('popstate', (e) => {
    // A ticket address typed or followed (#t=…) isn't Back: open that ticket.
    const linked = !e.state?.dt && Number((/^#t=(\d+)/.exec(location.hash) || [])[1]);
    if (linked) { history.replaceState({ dt: linked }, '', location.hash); if (linked !== state.openId) openTicket(linked, { fromPop: true }); return; }
    if (state.openId && !e.state?.dt) { history.pushState({ dt: state.openId }, '', `#t=${state.openId}${$('drawer').classList.contains('full') ? '&full' : ''}`); leaveTicket(); }
    else if (!state.openId && e.state?.dt) openTicket(Number(e.state.dt), { fromPop: true });
  });
  function leaveTicket() {
    if (!state.openId) return;
    const t = state.ticket;
    confirmLeave(() => { const off = releaseOnExit(t); closeDrawer(); off.then((m) => { if (m) { toast(m); load(true); } }); });
  }
  // Closing the tab or reloading with unsaved typing: the browser asks (the draft is saved anyway).
  window.addEventListener('beforeunload', (e) => { if (teHasDraft()) { draftStore(state.openId, teDraftGet()); e.preventDefault(); e.returnValue = ''; } });

  // Bottom sheet (phones) / small menu (desktop) for More and Status.
  function openSheet(title, content, own, kind, anchor) {
    closeSheet();
    const root = document.querySelector('.viz-root');
    const scrim = document.createElement('div'); scrim.className = 'sheet-scrim'; scrim.id = 'sheetScrim';
    const sh = document.createElement('div'); sh.className = `sheet${kind ? ' sheet-' + kind : ''}`; sh.id = 'sheet'; sh.setAttribute('role', kind ? 'dialog' : 'menu'); sh.setAttribute('aria-label', title);
    sh.innerHTML = `<div class="sheet-head"><div class="sheet-grip" aria-hidden="true"></div><div class="sheet-title">${esc(title)}</div><button type="button" class="sheet-x x-close" aria-label="Close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div><div class="sheet-list"></div><button type="button" class="sheet-cancel">Cancel</button>`;
    const list = sh.querySelector('.sheet-list');
    // Move the real buttons in (their handlers stay attached); they go back when the sheet closes.
    const home = own ? null : content;
    [...content.children].forEach((c) => { if (!c.hidden) list.appendChild(c); else c.dataset.hiddenKeep = '1'; });
    sh._home = home;
    root.appendChild(scrim); root.appendChild(sh);
    requestAnimationFrame(() => { scrim.classList.add('on'); sh.classList.add('on'); });
    scrim.addEventListener('click', closeSheet);
    scrim.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false }); // the page behind a menu never scrolls
    sh.querySelector('.sheet-cancel').addEventListener('click', closeSheet);
    sh.querySelector('.sheet-x').addEventListener('click', closeSheet);
    if (kind === 'pop') {
      // Compact menu hanging above its button; tapping anywhere else closes it.
      sh.setAttribute('role', 'menu');
      const place = () => {
        const r = anchor.getBoundingClientRect();
        sh.style.right = Math.max(8, innerWidth - r.right) + 'px';
        // Opens above its button (bottom bar); if there isn't room above (button near the top, like the
        // full-screen ticket's More), it opens below instead so nothing gets cut off.
        const below = r.top < Math.min(sh.offsetHeight || 360, innerHeight * 0.7) + 20 && innerHeight - r.bottom > r.top;
        sh.classList.toggle('below', below);
        if (below) { sh.style.top = (r.bottom + 10) + 'px'; sh.style.bottom = 'auto'; sh.style.maxHeight = Math.max(160, innerHeight - r.bottom - 24) + 'px'; }
        else { sh.style.top = 'auto'; sh.style.bottom = Math.max(8, innerHeight - r.top + 10) + 'px'; sh.style.maxHeight = ''; }
        sh.style.setProperty('--arrow-x', Math.max(16, Math.min(r.right - r.width / 2, innerWidth - 8) - (innerWidth - parseFloat(sh.style.right) - sh.offsetWidth)) + 'px');
      };
      place(); requestAnimationFrame(place);
      anchor.setAttribute('aria-expanded', 'true'); sh._anchor = anchor;
      setTimeout(() => list.querySelector('button, a')?.focus({ preventScroll: true }), 60);
      sheetScrub(sh);
      return;
    }
    sh.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
    if (!kind) setTimeout(() => list.querySelector('button, a')?.focus({ preventScroll: true }), 60);
    addSheetSwipe(sh);
    sheetScrub(sh);
  }
  // Slide to pick in pop-up menus (phones, Della Nov 30). Put a finger down and slide: the item under it
  // lights up. Let go and it stays lit for 1.2 s with a bar filling, then it's chosen; touch anywhere else
  // to cancel, or tap it to choose it now. A plain tap lights an item and chooses it straight away.
  // Menus that scroll (Navigation) still scroll with a normal swipe: press and hold a moment first, then
  // slide; holding near the top or bottom edge scrolls the list for you. Forms are left alone.
  function sheetScrub(sh) {
    if (sh.querySelector('form, input, textarea, select') || !sh.querySelector('.sheet-list .sheet-item')) return;
    const items = () => [...sh.querySelectorAll('.sheet-list .sheet-item')].filter((x) => !x.disabled && x.offsetParent);
    const itemAt = (x, y) => { const el = document.elementFromPoint(x, y)?.closest('.sheet-item'); return el && sh.contains(el) && !el.disabled ? el : null; };
    let g = null, pending = null, auto = 0, suppress = false;
    const pan = { on: false, y: 0, x0: 0, y0: 0, moved: false, hist: [], fling: 0 };
    const light = (el) => { items().forEach((x) => x.classList.toggle('scrub-hl', x === el)); };
    const cancelPending = () => { if (!pending) return; clearTimeout(pending.t); pending.el.classList.remove('scrub-go', 'scrub-hl'); pending = null; };
    const choose = (el) => { cancelPending(); if (!sh.isConnected) return; light(el); suppress = false; el.click(); }; // closed meanwhile: do nothing
    const stopAuto = () => { cancelAnimationFrame(auto); auto = 0; };
    // Where your finger is drives the scroll: near the top of the menu it scrolls up, near the bottom it scrolls
    // down, faster the closer you get to the edge. The middle stays still so you can pick.
    const autoScroll = () => {
      if (!g?.on) return stopAuto();
      const r = sh.getBoundingClientRect(), zone = Math.min(140, r.height * 0.24);
      const depth = g.y < r.top + zone ? -(r.top + zone - g.y) : g.y > r.bottom - zone ? g.y - (r.bottom - zone) : 0;
      const v = depth ? Math.sign(depth) * Math.min(22, 1.5 + (Math.abs(depth) / zone) ** 1.6 * 20) : 0;
      if (v) { const before = sh.scrollTop; sh.scrollTop += v; if (sh.scrollTop !== before) light(itemAt(g.x, g.y)); }
      auto = requestAnimationFrame(autoScroll);
    };
    let fling = 0;
    const flingScroll = (v) => { // a quick flick still throws the list, like a normal scroll
      cancelAnimationFrame(fling);
      const step = () => { sh.scrollTop -= v * 16; v *= 0.94; if (Math.abs(v) > 0.05) fling = requestAnimationFrame(step); };
      fling = requestAnimationFrame(step);
    };
    sh.addEventListener('touchstart', (e) => {
      cancelAnimationFrame(fling); cancelAnimationFrame(pan.fling);
      const t = e.touches[0], el = itemAt(t.clientX, t.clientY);
      if (pending) { if (el === pending.el) { e.preventDefault(); choose(el); return; } cancelPending(); } // touching anything else cancels it, and starts a new slide
      if (e.touches.length !== 1 || e.target.closest('.sheet-head, .sheet-cancel')) return;
      const scrolls = sh.scrollHeight > sh.clientHeight + 4;
      // Long menus: the right-hand side is a plain scroll strip (normal swipe, with momentum); from the middle
      // leftward, sliding picks straight away (Della, 2026-11-30). Mirrored for left-handed.
      if (scrolls) {
        const r = sh.getBoundingClientRect(), w = Math.max(84, r.width * 0.3);
        const inStrip = document.body.classList.contains('hand-left') ? t.clientX < r.left + w : t.clientX > r.right - w;
        // The strip scrolls the menu itself (never the page behind it, which iPhones otherwise do).
        if (inStrip) { if (el) el.classList.remove('scrub-hl'); cancelAnimationFrame(pan.fling); pan.on = true; pan.y = t.clientY; pan.x0 = t.clientX; pan.y0 = t.clientY; pan.moved = false; pan.hist = [[performance.now(), t.clientY]]; return; }
      }
      // No press-and-hold: sliding picks straight away, in long menus too.
      g = { x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, on: true, moved: false, start: el, t0: Date.now(), scrolls, hist: [[Date.now(), t.clientY]] };
      if (el) el.classList.add('scrub-hl'); // a tap lights it at once
    }, { passive: false });
    sh.addEventListener('touchmove', (e) => {
      if (pan.on) {
        const t = e.touches[0];
        e.preventDefault();
        if (!pan.moved && Math.hypot(t.clientX - pan.x0, t.clientY - pan.y0) > 6) pan.moved = true;
        sh.scrollTop -= t.clientY - pan.y; pan.y = t.clientY;
        pan.hist.push([performance.now(), t.clientY]); if (pan.hist.length > 5) pan.hist.shift();
        return;
      }
      if (!g) return;
      const t = e.touches[0]; g.x = t.clientX; g.y = t.clientY;
      g.hist.push([Date.now(), t.clientY]); if (g.hist.length > 6) g.hist.shift();
      e.preventDefault();
      if (!g.moved && Math.hypot(g.x - g.x0, g.y - g.y0) > 8) { g.moved = true; if (g.scrolls) autoScroll(); }
      light(itemAt(g.x, g.y));
    }, { passive: false });
    const end = () => {
      if (!g) return;
      stopAuto();
      const d = g; g = null;
      if (!d.moved) return; // a tap: the normal click chooses it
      suppress = true; setTimeout(() => { suppress = false; }, 450); // the lift isn't a click
      // a short, fast flick in a long menu scrolls it instead of picking
      const [ta, ya] = d.hist[0], [tb, yb] = d.hist[d.hist.length - 1], v = (yb - ya) / Math.max(1, tb - ta);
      if (d.scrolls && Date.now() - d.t0 < 450 && Date.now() - tb < 80 && Math.abs(yb - d.y0) > 60 && Math.abs(v) > 0.55) { light(null); flingScroll(v * 1.4); return; }
      const el = itemAt(d.x, d.y);
      if (!el) { light(null); return; }
      light(el); el.classList.add('scrub-go');
      pending = { el, t: setTimeout(() => choose(el), 1200) };
    };
    const panEnd = () => {
      if (!pan.on) return false;
      pan.on = false;
      if (pan.moved) {
        suppress = true; setTimeout(() => { suppress = false; }, 350); // a swipe isn't a tap
        const [ta, ya] = pan.hist[0], [tb, yb] = pan.hist[pan.hist.length - 1];
        let v = performance.now() - tb < 80 ? (yb - ya) / Math.max(1, tb - ta) : 0; // px per ms, keep going like a normal scroll
        let last = performance.now();
        const step = (now) => { const dt = now - last; last = now; sh.scrollTop -= v * dt; v *= Math.pow(0.995, dt); if (Math.abs(v) > 0.02) pan.fling = requestAnimationFrame(step); };
        if (Math.abs(v) > 0.1) pan.fling = requestAnimationFrame(step);
      }
      return true;
    };
    sh.addEventListener('touchend', (e) => { if (!panEnd()) end(e); });
    const outside = (e) => { if (pending && !sh.contains(e.target)) cancelPending(); };
    document.addEventListener('touchstart', outside, { capture: true, passive: true });
    new MutationObserver((_, mo) => { if (!sh.isConnected) { document.removeEventListener('touchstart', outside, true); cancelPending(); mo.disconnect(); } }).observe(sh.parentNode || document.body, { childList: true });
    sh.addEventListener('touchcancel', () => { pan.on = false; if (g) { stopAuto(); g = null; } light(null); });
    sh.addEventListener('click', (e) => { if (suppress && e.isTrusted) { e.preventDefault(); e.stopPropagation(); suppress = false; } }, true);
  }
  // Phones: while the keyboard is up, the bottom bars step aside (iPhone would float them over the keys).
  document.addEventListener('focusin', (e) => { if (isPhone() && e.target.matches('input:not([type=checkbox]):not([type=radio]), textarea, select')) document.body.classList.add('kb-open'); });
  document.addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches?.('input, textarea, select')) document.body.classList.remove('kb-open'); }, 60));
  // Swipe a bottom sheet down to close it (phones). Menus: drag anywhere once the list is at the top.
  // Form panels (note/time, close ticket): drag the grip/title only, so typing and scrolling are safe.
  // Swipe a bottom sheet down to close it (phones), from its drag bar at the top. Only the bar
  // listens to the finger, so scrolling the list itself stays fully native and smooth.
  function addSheetSwipe(sh) {
    const head = sh.querySelector('.sheet-head');
    if (!head) return;
    const EASE = 'cubic-bezier(.32,.72,0,1)';
    let y0 = null, dy = 0, last = 0, lastT = 0, vel = 0, raf = 0;
    const scrim = () => $('sheetScrim');
    const paint = () => { raf = 0; sh.style.transform = `translate3d(0,${Math.max(0, dy)}px,0)`; const sc = scrim(); if (sc) sc.style.opacity = String(Math.max(0, 1 - dy / (sh.offsetHeight || 400))); };
    head.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      y0 = last = e.touches[0].clientY; lastT = performance.now(); dy = 0; vel = 0;
      sh.style.transition = 'none'; sh.style.willChange = 'transform';
    }, { passive: true });
    head.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      e.preventDefault();
      const y = e.touches[0].clientY, t = performance.now();
      vel = (y - last) / Math.max(1, t - lastT); last = y; lastT = t;
      dy = y - y0; if (dy < 0) dy = dy / 4; // a little resistance when pulled up
      if (!raf) raf = requestAnimationFrame(paint);
    }, { passive: false });
    const end = () => {
      if (y0 == null) return;
      y0 = null; cancelAnimationFrame(raf); raf = 0;
      const close = dy > Math.min(140, sh.offsetHeight * 0.3) || (vel > 0.6 && dy > 20);
      const dur = close ? Math.max(.16, Math.min(.3, (sh.offsetHeight - dy) / Math.max(1.2, vel * 1000) )) : .3;
      sh.style.transition = `transform ${dur}s ${EASE}`;
      const sc = scrim(); if (sc) sc.style.transition = `opacity ${dur}s ${EASE}`;
      if (close) {
        sh.style.transform = 'translate3d(0,100%,0)'; if (sc) sc.style.opacity = '0';
        setTimeout(() => { if ($('sheet') === sh) closeSheet(); }, dur * 1000);
      } else {
        sh.style.transform = ''; if (sc) sc.style.opacity = '';
        setTimeout(() => { sh.style.transition = ''; sh.style.willChange = ''; }, 320);
      }
    };
    head.addEventListener('touchend', end); head.addEventListener('touchcancel', end);
  }
  function closeSheet() {
    const sh = $('sheet');
    if (!sh) return;
    if (sh._home) [...sh.querySelector('.sheet-list').children].forEach((c) => sh._home.appendChild(c));
    sh._anchor?.setAttribute('aria-expanded', 'false');
    sh.remove(); $('sheetScrim')?.remove();
  }


  // ---------- ticket panel: Time & notes (like ConnectWise's time entry) ----------
  let timeOptions = null;
  const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  function setupTimeEntry(t) {
    const f = $('teForm');
    if (!f) return;
    const now = new Date();
    $('teDate').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    $('teStart').value = ''; // filled from your last time entry once today's time loads

    const startAt = () => new Date(`${$('teDate').value}T${$('teStart').value}`);
    const endAt = () => {
      if (!$('teEnd').value) return null;
      const e = new Date(`${$('teDate').value}T${$('teEnd').value}`);
      if (e < startAt()) e.setDate(e.getDate() + 1); // end before start = past midnight (Overnight)
      return e;
    };
    function updateHours() {
      const s = startAt(), e = endAt();
      const h = e ? (e - s) / 3600000 - (Number($('teDeduct').value) || 0) : null;
      $('teHours').textContent = h == null || isNaN(h) ? '—' : h.toFixed(2);
      $('teHours').classList.toggle('bad', h != null && h <= 0);
    }
    function updateMode() {
      const timed = $('teTime').checked;
      f.querySelectorAll('.te-mode [data-m]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.m === 'time') === timed)));
      $('teTimeFields').hidden = !timed;

      $('teStart').required = timed;
      f.classList.toggle('note-mode', !timed);
    }
    // Typing (not templates or prefills) makes a draft; Back then asks before throwing it away.
    f.addEventListener('beforeinput', () => { f.dataset.dirty = '1'; });
    // Autosave the draft for this ticket; any change also means a new save key (same text = same key).
    let draftTimer;
    f.addEventListener('input', () => { delete f.dataset.idem; if (!f.dataset.dirty) return; clearTimeout(draftTimer); draftTimer = setTimeout(() => draftStore(t.id, teDraftGet()), 400); });
    // A draft from earlier (reload, sign-in, failed save): put it back and say so.
    const saved0 = draftLoad(t.id);
    if (saved0 && !($('teNotes').value.trim() || $('teNext').value.trim())) {
      setTimeout(() => {
        if (state.ticket?.id !== t.id || !$('teForm')) return;
        teDraftSet({ ...saved0, id: t.id });
        const n = document.createElement('p'); n.className = 'te-restored'; n.id = 'teRestored';
        n.innerHTML = `Draft restored from ${esc(new Date(saved0.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}. <button type="button" class="link-btn" id="teRestoredX">Discard It</button>`;
        $('teForm').prepend(n);
        $('teRestoredX').addEventListener('click', () => { draftClear(t.id); TE_FIELDS.slice(0, 2).forEach((k) => { $(k).value = ''; $(k).dispatchEvent(new Event('input')); }); delete $('teForm').dataset.dirty; n.remove(); });
      }, 0);
    }
    f.querySelectorAll('#teNextQuick .cl-chip').forEach((b) => b.addEventListener('click', () => { f.dataset.dirty = '1'; }));
    // Helpdesk tickets: Save & back can take you off the ticket so it returns to the Helpdesk rotation.
    const hdTicket = isHelpdeskBoard(t.board);
    // Take Me Off This Ticket When I Leave (section 5): applies only on an actual exit.
    $('teReleaseWrap').hidden = !t.writes || !!t.closed;
    $('teRelease').checked = hdTicket ? lsGet('hdRelease') !== '0' : lsGet('release') === '1';
    $('teRelease').addEventListener('change', () => lsSet(hdTicket ? 'hdRelease' : 'release', $('teRelease').checked ? '1' : '0'));
    ['teDate', 'teStart', 'teEnd', 'teDeduct'].forEach((id) => $(id).addEventListener('input', updateHours));
    $('teEndNow').addEventListener('click', () => { $('teEnd').value = hhmm(new Date()); updateHours(); });
    $('teTime').addEventListener('change', updateMode);
    f.querySelectorAll('.te-mode [data-m]').forEach((b) => b.addEventListener('click', () => { $('teTime').checked = b.dataset.m === 'time'; updateMode(); }));
    // Quick lengths: end = start + length (if there's no start yet, the time ends now).
    f.querySelectorAll('#teQuick [data-min]').forEach((b) => b.addEventListener('click', () => {
      const mins = Number(b.dataset.min);
      if (!$('teStart').value) { const e = new Date(); const st = new Date(e - mins * 60000); $('teDate').value = localDate(st); $('teStart').value = hhmm(st); $('teEnd').value = hhmm(e); }
      else { const st = new Date(`${$('teDate').value}T${$('teStart').value}`); $('teEnd').value = hhmm(new Date(st.getTime() + mins * 60000)); }
      f.querySelectorAll('#teQuick [data-min]').forEach((x) => x.classList.toggle('on', x === b));
      updateHours();
    }));
    $('teEnd').addEventListener('input', () => f.querySelectorAll('#teQuick .on').forEach((x) => x.classList.remove('on')));
    f.querySelectorAll('#teNextQuick .cl-chip').forEach((b) => b.addEventListener('click', () => { const n = $('teNext'); n.value = b.textContent; n.dispatchEvent(new Event('input')); n.focus(); }));
    updateMode(); updateHours();
    renderTodayStrip(t);
    setupTemplates(t);
    addMics(['teNotes', 'teNext']);

    (timeOptions ? Promise.resolve(timeOptions) : api('/timeoptions').then((o) => (timeOptions = o))).then((o) => {
      if (state.openId !== t.id || !$('teWorkType')) return;
      const saved = lsGet('workType');
      $('teWorkType').innerHTML = o.workTypes.map((w) => `<option value="${w.id}" data-bill="${esc(w.billable)}" ${String(w.id) === saved ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
      $('teBillable').innerHTML = o.billable.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
      const syncBill = () => { const b = $('teWorkType').selectedOptions[0]?.dataset.bill; if (b && o.billable.some((x) => x.id === b)) $('teBillable').value = b; };
      $('teWorkType').addEventListener('change', () => { lsSet('workType', $('teWorkType').value); syncBill(); });
      syncBill();
    }).catch(() => { if ($('teWorkType')) $('teWorkType').innerHTML = '<option value="">(couldn’t load work types)</option>'; });

    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const timed = $('teTime').checked;
      const notes = $('teNotes').value.trim();
      const flags = { discussion: $('teDiscussion').checked, internal: $('teInternal').checked, resolution: $('teResolution').checked };
      if (!timed && !notes) { toast('Write a note first', true); return; }
      const nextSteps = $('teNext').value.trim();
      if (!nextSteps) { toast('Add the next steps', true); $('teNext').focus(); return; }
      if ((flags.discussion || flags.resolution || !timed) && notes && !flags.discussion && !flags.internal && !flags.resolution) flags.internal = true;
      if (timed && (!$('teDate').value || !$('teStart').value)) { toast('Enter the date and start time', true); $('teStart').focus(); return; }
      if (timed && !endAt()) { toast('Enter an end time, or click Now', true); $('teEnd').focus(); return; }
      // Save and Go Back saves, then leaves the ticket; Save and Stay keeps it open (and you on it).
      // Status is set only with the selector beside the title, so a stale form value can't overwrite it.
      const closeAfter = e.submitter?.dataset.close === '1';
      if (f.dataset.busy) return; // one save at a time
      f.dataset.busy = '1';
      $('teErr').textContent = '';
      $('teSave').disabled = true; $('teSaveClose').disabled = true;
      let saved = false;
      const idem = f.dataset.idem || (f.dataset.idem = newKey()); // same draft retried = same key = never saved twice
      // S9: the entry shows in Activity at once, marked Saving…; the draft stays until the server
      // confirms. Notes and time entries only (status, board, assignment etc. show the real result).
      const pending = showPendingEntry(t, { text: notes + (nextSteps ? `\n\nNext steps: ${nextSteps}` : ''), by: meInfo?.identifier || myEmail(), created: new Date().toISOString(), ...flags,
        time: timed ? { start: startAt().toISOString(), end: endAt().toISOString(), hours: Math.max(0, (endAt() - startAt()) / 3600000 - (Number($('teDeduct').value) || 0) / 60) } : null });
      try {
        let msg;
        if (timed) {
          const r = await sendOrQueue(`/tickets/${t.id}/time`, { method: 'POST', idem, body: {
            start: startAt().toISOString(), end: endAt().toISOString(), deduct: Number($('teDeduct').value) || 0,
            workTypeId: Number($('teWorkType').value) || null, billable: $('teBillable').value, notes, nextSteps, ...flags,
          } }, `Time entry · #${t.id}`, t.id);
          msg = r.queued ? `Offline · the time entry on #${t.id} will send when you’re back online` : `Saved ${r.hours.toFixed(2)} h on #${t.id}`;
          mtCache.clear();
        } else {
          const r = await sendOrQueue(`/tickets/${t.id}/notes`, { method: 'POST', idem, body: { text: notes, nextSteps, ...flags } }, `Note · #${t.id}`, t.id);
          msg = r.queued ? `Offline · the note on #${t.id} will send when you’re back online` : `Note added to #${t.id}`;
        }
        if (msg.startsWith('Offline')) { pending?.mark('Waiting To Send'); draftClear(t.id); delete f.dataset.idem; delete f.dataset.dirty; toast(msg); if (closeAfter) closeDrawer(); else { $('teSave').disabled = false; $('teSaveClose').disabled = false; } return; }
        saved = true; draftClear(t.id); delete f.dataset.idem;
        delete f.dataset.dirty;
        if (closeAfter) {
          // An actual exit: Take Me Off This Ticket When I Leave applies now (only me; status and others stay).
          const off = await releaseOnExit(t);
          if (off) msg += ` · ${off}`;
          toast(msg);
          closeDrawer();
          // Opened from a link (no board behind it)? Go to My tickets.
          if (state.fromLink) { state.fromLink = false; const mq = (state.data?.queues || []).find((q) => q.type === 'mine'); if (mq && state.queue !== mq.id) { setQueue(mq.id); return; } }
          await load(true); if (qType() === 'mine') await loadMine(true);
          if (state.backScroll != null) window.scrollTo(0, state.backScroll);
          return;
        }
        toast(msg);
        await load(true);
        if (qType() === 'mine') await loadMine(true);
        openTicket(t.id);
      } catch (err) {
        // Keep the draft (here and in this browser); say what went wrong next to the buttons.
        if (!saved) { pending?.remove(); draftStore(t.id, teDraftGet()); }
        $('teErr').textContent = saved ? `The entry was saved, but this didn’t work: ${err.message}.` : err.message;
        toast(err.message, true);
        if (!saved) { $('teSave').disabled = false; $('teSaveClose').disabled = false; } // saved once: no second copy
      } finally { delete f.dataset.busy; }
    });
  }


  // Priority and Board dropdowns in Details, like ConnectWise (Della, 2026-11-26). Saved straight away
  // (PATCH /tickets/{id}/fields, write switch "details"); a board move asks first, since the ticket leaves that board.
  const canEditFields = (t) => !!t.writes && (t.writeFeatures || []).includes('details') && !t.closed;
  async function setupFieldSelects(t) {
    const ps = $('dPriority'), bs = $('dBoard');
    if (!ps && !bs) return;
    let o; try { if (!qk.options) qk.options = await api('/quick/options'); o = qk.options; } catch { return; }
    if (state.openId !== t.id) return;
    const fill = (sel, list, curId, curName) => {
      if (!sel || !sel.isConnected) return;
      const have = list.some((x) => String(x.id) === String(curId));
      sel.innerHTML = (have ? '' : `<option value="${esc(curId ?? '')}">${esc(curName || '—')}</option>`) + list.map((x) => `<option value="${x.id}"${String(x.id) === String(curId) ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
      sel.dataset.cur = String(curId ?? '');
    };
    fill(ps, o.priorities || [], t.priorityId, t.priority);
    fill(bs, o.boards || [], t.boardId, t.board);
    const save = async (sel, body, label) => {
      sel.disabled = true;
      try {
        const r = await api(`/tickets/${t.id}/fields`, { method: 'PATCH', body });
        toast(r.unchanged ? 'No change' : `#${t.id}: ${label}${body.boardId && r.status ? ` · status ${r.status}` : ''}`);
        await load(true); if (qType() === 'mine') await loadMine(true);
        if (state.openId === t.id) openTicket(t.id);
      } catch (err) { sel.value = sel.dataset.cur; toast(err.message, true); }
      finally { sel.disabled = false; }
    };
    ps?.addEventListener('change', () => save(ps, { priorityId: Number(ps.value), expectedPriorityId: t.priorityId ?? undefined }, `priority ${ps.selectedOptions[0].textContent}`));
    bs?.addEventListener('change', () => {
      const name = bs.selectedOptions[0].textContent;
      if (!confirm(`Move #${t.id} to the ${name} board? Its status moves to the matching status on that board.`)) { bs.value = bs.dataset.cur; return; }
      save(bs, { boardId: Number(bs.value), expectedBoardId: t.boardId ?? undefined }, `moved to ${name}`);
    });
  }

  // ---------- ticket panel: summary + next steps at the very top ----------
  // Claude's summary (when ANTHROPIC_API_KEY is set) plus the tech's latest "Next steps" from the notes.
  async function renderAiCard(t, fresh) {
    const el = $('aiCard');
    if (!el) return;
    const tech = t.nextSteps ? `<div class="ai-tech"><span class="ai-k">Next step</span><p>${esc(t.nextSteps.text)}</p><span class="ai-by">${esc([nameOf(t.nextSteps.by), t.nextSteps.at ? ago(t.nextSteps.at) : ''].filter(Boolean).join(' · '))}</span></div>` : '';
    if (!t.claude) {
      el.innerHTML = tech || `<div class="ai-tech empty"><span class="ai-k">Next step</span><p class="hint">None yet. It’s added with the next note.</p></div>`;
      el.classList.toggle('plain', true);
      return;
    }
    el.classList.remove('plain');
    el.innerHTML = `<div class="ai-head"><span class="ai-badge">✦ Claude summary</span></div><div class="skeleton" style="height:64px"></div>${tech}`;
    let r;
    try { r = await api(`/tickets/${t.id}/summary${fresh ? '?fresh=1' : ''}`); }
    catch (err) { if (state.openId === t.id) el.innerHTML = `<div class="ai-head"><span class="ai-badge">✦ Claude summary</span><button type="button" class="link-btn" id="aiRetry">Try Again</button></div><p class="hint">Couldn’t write a summary: ${esc(err.message)}</p>${tech}`; $('aiRetry')?.addEventListener('click', () => renderAiCard(t, true)); return; }
    if (state.openId !== t.id || !document.body.contains(el)) return;
    if (!r.available) { el.innerHTML = tech; el.classList.add('plain'); return; }
    el.innerHTML = `
      <div class="ai-head"><span class="ai-badge">✦ Claude summary</span>${r.state ? `<span class="ai-state">${esc(r.state)}</span>` : ''}<button type="button" class="link-btn" id="aiRefresh" title="Write it again from the latest notes">Refresh</button></div>
      <p class="ai-sum">${esc(r.summary)}</p>
      ${r.nextSteps.length ? `<div class="ai-next"><span class="ai-k">Suggested next steps</span><ol>${r.nextSteps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
      ${tech}
      <p class="ai-foot">Written by Claude from the ticket notes · check before acting</p>`;
    $('aiRefresh').addEventListener('click', () => renderAiCard(t, true));
  }

  // ---------- ticket panel: client context (other tickets, latest notes, likely duplicates) ----------
  async function loadClientPod(t) {
    const el = $('clientPod');
    let r;
    try { r = await api(`/tickets/${t.id}/related`); } catch (err) { if (state.openId === t.id) el.innerHTML = `<h3>${esc(t.company || 'Client')}</h3><p class="hint">Couldn’t load other tickets: ${esc(err.message)}</p>`; return; }
    if (state.openId !== t.id || !document.body.contains(el)) return;
    const dupes = r.open.filter((x) => x.duplicate);
    const row = (x, note) => `
      <li class="rel-row${x.duplicate ? ' dupe' : ''}" tabindex="0" data-open="${x.id}">
        <div class="rel-top"><span class="rel-id">#${x.id}</span><span class="rel-sum">${esc(x.summary)}</span>${x.closed ? '<span class="tag">Closed</span>' : ''}</div>
        <div class="rel-meta">${esc(x.status)} · ${esc(x.board)}${x.contact ? ` · ${esc(x.contact)}${x.sameContact ? ' (same contact)' : ''}` : ''} · updated ${esc(ago(x.updated))}</div>
        ${note && x.lastNote ? `<div class="rel-note"><b>${esc(x.lastNote.by || 'Note')}</b> · ${esc(ago(x.lastNote.at))}: ${esc(x.lastNote.text)}</div>` : ''}
      </li>`;
    const recent = r.recent.slice(0, 8);
    // Folded away by default (open/closed remembered); possible duplicates always show.
    const openPod = lsGet('clientPodOpen') === '1';
    el.innerHTML = `
      <details class="client-fold"${openPod ? ' open' : ''}><summary class="res-head"><h3>${esc(r.company || t.company || 'Client')}: Other Tickets</h3><span class="count-pill" title="Other open tickets for this client">${r.open.length} open</span></summary>
      ${dupes.length ? `<div class="rel-warn"><b>Possible duplicate${dupes.length > 1 ? 's' : ''}:</b> ${dupes.map((x) => `<button type="button" class="link-btn" data-open="${x.id}">#${x.id}</button>`).join(', ')} — same contact or a similar summary, opened within 2 days of this one.</div>` : ''}
      ${recent.length ? `<p class="rel-label">Most recently updated (last 30 days)</p><ul class="rel-list">${recent.map((x) => row(x, true)).join('')}</ul>` : '<p class="hint">No other open or recently updated tickets for this client.</p>'}
      ${r.open.length > recent.filter((x) => !x.closed).length ? `<details class="rel-more"><summary>All ${r.open.length} open tickets for this client</summary><ul class="rel-list">${r.open.map((x) => row(x, false)).join('')}</ul></details>` : ''}</details>
      ${dupes.length && !openPod ? `<div class="rel-warn"><b>Possible duplicate${dupes.length > 1 ? 's' : ''}:</b> ${dupes.map((x) => `<button type="button" class="link-btn" data-open="${x.id}">#${x.id}</button>`).join(', ')}</div>` : ''}`;
    el.querySelector('.client-fold').addEventListener('toggle', (e) => lsSet('clientPodOpen', e.target.open ? '1' : '0'));
    el.querySelectorAll('[data-open]').forEach((b) => {
      const go = () => openTicket(Number(b.dataset.open));
      b.addEventListener('click', go);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    });
  }

  // ---------- note templates (shared by the team) ----------
  // {client} {contact} {ticket} {summary} {me} {date} {time} fill in automatically; [Field] = a blank to fill.
  let tplCache = null;
  async function templates(force) {
    if (!tplCache || force) tplCache = await api('/templates');
    return tplCache;
  }
  // Personal templates live in your profile preferences (only you see them).
  const myTpls = () => { const l = lsJson('myTemplates', []); return Array.isArray(l) ? l.filter((x) => x && /^p-[\w-]+$/.test(x.id)).map((x) => ({ ...x, mine: true })) : []; };
  const saveMyTpls = (l) => lsSet('myTemplates', JSON.stringify(l.map(({ id, name, noteType, body }) => ({ id, name, noteType, body }))));
  async function allTemplates(force) {
    const d = await templates(force);
    return { ...d, list: [...myTpls(), ...d.templates] };
  }
  // Your default: '' = use the team default, 'none' = nothing, or a template id.
  function defaultTemplate(d) {
    const mine = lsGet('defaultTemplate') || '';
    const id = mine === 'none' ? null : (mine || d.teamDefault || null);
    return d.list.find((x) => x.id === id) || null;
  }
  const FIELD_RE = /\[([^\]\n]{1,60})\]/g;
  function tplVars(t) {
    const now = new Date();
    return {
      client: t.company || '', contact: (t.contact || '').trim(), ticket: String(t.id), summary: t.summary || '',
      me: (() => { const m = state.data?.me || mineData?.me || {}; return m.name && /\s/.test(m.name) ? m.name : (m.firstName || m.name || ''); })(), date: now.toLocaleDateString(), time: now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    };
  }
  const fillVars = (body, vars) => body.replace(/\{(client|contact|ticket|summary|me|date|time)\}/g, (_, k) => vars[k] || '');
  function setNoteType(type) {
    if (!$('teDiscussion')) return;
    $('teDiscussion').checked = type === 'discussion';
    $('teInternal').checked = type === 'internal';
    $('teResolution').checked = type === 'resolution';
    $('teResolution').dispatchEvent(new Event('change'));
  }
  function insertNote(text) {
    const ta = $('teNotes');
    ta.value = ta.value.trim() ? `${ta.value.replace(/\s+$/, '')}\n\n${text}` : text;
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  // Templates the person has chosen to show in their own list (saved to their profile).
  const hiddenTpls = () => lsJson('hiddenTemplates', []);
  function selectNextBlank(ta, from) {
    const re = /\[[^\]\n]{1,60}\]/g;
    re.lastIndex = from;
    let m = re.exec(ta.value);
    if (!m && from > 0) { re.lastIndex = 0; m = re.exec(ta.value); }
    if (!m) return false;
    ta.focus(); ta.setSelectionRange(m.index, m.index + m[0].length);
    return true;
  }
  async function setupTemplates(t) {
    const ta = $('teNotes');
    const menu = $('teTplMenu');
    // Phones: tapping the dimmed area around the template sheet closes it.
    menu?.addEventListener('click', (e) => { if (e.target === menu) menu.open = false; });
    const fillList = async () => {
      try {
        const d = await allTemplates();
        if (state.openId !== t.id || !$('teTplList')) return;
        const hidden = hiddenTpls();
        const shown = d.list.filter((x) => !hidden.includes(x.id));
        const def = defaultTemplate(d);
        $('teTplList').innerHTML = shown.length
          ? shown.map((x) => `<button type="button" class="menu-item" data-tpl="${esc(x.id)}">${esc(x.name)}${def && def.id === x.id ? ' <span class="tpl-def">default</span>' : ''}${x.mine ? ' <span class="tpl-mine">mine</span>' : ''} <span class="tag">${esc(x.noteType)}</span></button>`).join('')
          : '<span class="hint">No templates in your list. Use Manage templates to add some.</span>';
        $('teTplList').querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
          const tpl = d.list.find((x) => x.id === b.dataset.tpl);
          menu.removeAttribute('open');
          if (!tpl) return;
          const start = ta.value.trim() ? ta.value.replace(/\s+$/, '').length + 2 : 0;
          insertNote(fillVars(tpl.body, tplVars(t)));
          setNoteType(tpl.noteType);
          const hasBlank = selectNextBlank(ta, start);
          $('teTplTip').hidden = !hasBlank;
        }));
      } catch { if ($('teTplList')) $('teTplList').innerHTML = '<span class="hint">Templates unavailable right now.</span>'; }
    };
    fillList();
    // Your default template (or the team's) fills an empty notes box when the ticket opens.
    allTemplates().then((d) => {
      const def = defaultTemplate(d);
      if (!def || state.openId !== t.id || ta.value.trim()) return;
      ta.value = fillVars(def.body, tplVars(t));
      setNoteType(def.noteType);
      $('teTplTip').hidden = !/\[[^\]\n]{1,60}\]/.test(ta.value);
      $('teTplTip').textContent = `Default template “${def.name}” added · fill in each [blank] · Tab jumps to the next · change your default in Manage templates`;
    }).catch(() => {});
    $('teTplManage').addEventListener('click', () => { menu.removeAttribute('open'); manageTemplates(() => fillList()); });
    // Tab jumps to the next [blank] while any are left (Shift+Tab works as normal).
    ta.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.shiftKey || !/\[[^\]\n]{1,60}\]/.test(ta.value)) return;
      if (selectNextBlank(ta, ta.selectionEnd)) e.preventDefault();
    });
    ta.addEventListener('input', () => { if (!/\[[^\]\n]{1,60}\]/.test(ta.value)) $('teTplTip').hidden = true; });
  }

  // Add, edit and remove templates (team or just mine), pick defaults, choose what shows in my list.
  async function manageTemplates(onChange) {
    let d;
    try { d = await allTemplates(true); } catch (err) { toast(err.message, true); return; }
    const TYPES = [['internal', 'Internal'], ['discussion', 'Discussion (client sees it)'], ['resolution', 'Resolution (client sees it)']];
    const refresh = async () => { d = await allTemplates(true); onChange && onChange(); };
    const item = (x) => `<li><label class="tpl-show" title="Show in my Template list"><input type="checkbox" data-show="${esc(x.id)}" ${hiddenTpls().includes(x.id) ? '' : 'checked'}></label><div class="tpl-main"><b>${esc(x.name)}</b><span class="tag">${esc(x.noteType)}</span><div class="tpl-prev">${esc(x.body.slice(0, 140))}${x.body.length > 140 ? '…' : ''}</div></div>
      ${x.mine || d.editable ? `<span class="tpl-acts"><button type="button" class="link-btn" data-edit="${esc(x.id)}">Edit</button><button type="button" class="link-btn danger" data-del="${esc(x.id)}">Remove</button></span>` : ''}</li>`;
    const listView = () => {
      const mine = d.list.filter((x) => x.mine), team = d.list.filter((x) => !x.mine);
      const teamDef = d.templates.find((x) => x.id === d.teamDefault);
      const myDef = lsGet('defaultTemplate') || '';
      openInfo('Note templates', `
        <div class="tpl-defaults">
          <label>My Default Template <span class="hint">fills the notes box when you open a ticket</span>
            <select id="tplMyDef">
              <option value="" ${myDef === '' ? 'selected' : ''}>Use the team default (${esc(teamDef ? teamDef.name : 'None')})</option>
              <option value="none" ${myDef === 'none' ? 'selected' : ''}>None</option>
              ${d.list.map((x) => `<option value="${esc(x.id)}" ${myDef === x.id ? 'selected' : ''}>${esc(x.name)}${x.mine ? ' (mine)' : ''}</option>`).join('')}
            </select></label>
          <label>Team Default <span class="hint">for everyone who hasn’t picked their own</span>
            <select id="tplTeamDef" ${d.editable ? '' : 'disabled'}>
              <option value="">None</option>
              ${d.templates.map((x) => `<option value="${esc(x.id)}" ${d.teamDefault === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
            </select></label>
        </div>
        <p class="hint">Auto-fill: <code>{client}</code> <code>{contact}</code> <code>{ticket}</code> <code>{summary}</code> <code>{me}</code> <code>{date}</code> <code>{time}</code> · blanks to fill: <code>[Field name]</code> · tick the ones you want in <b>your</b> Template list.</p>
        <h3 class="tpl-h">My Templates <span class="hint">only you see these</span></h3>
        <ul class="tpl-list">${mine.map(item).join('') || '<li class="empty">None yet.</li>'}</ul>
        <button type="button" class="btn outline sm" id="tplNewMine">+ New Template for Me</button>
        <h3 class="tpl-h">Team Templates <span class="hint">shared with everyone</span></h3>
        ${d.editable ? '' : '<p class="rel-warn">Team templates and the team default can’t be changed until the database is connected (DISPATCH_DB).</p>'}
        <ul class="tpl-list">${team.map(item).join('')}</ul>
        ${d.editable ? '<button type="button" class="btn outline sm" id="tplNewTeam">+ New Team Template</button>' : ''}`);
      const body = $('infoBody');
      body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => editView(d.list.find((x) => x.id === b.dataset.edit))));
      body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
        const x = d.list.find((y) => y.id === b.dataset.del);
        if (!confirm(x.mine ? `Remove your "${x.name}" template?` : `Remove the "${x.name}" template for everyone?`)) return;
        try {
          if (x.mine) saveMyTpls(myTpls().filter((y) => y.id !== x.id));
          else await api(`/templates/${encodeURIComponent(x.id)}`, { method: 'DELETE' });
          if (lsGet('defaultTemplate') === x.id) lsSet('defaultTemplate', '');
          await refresh(); toast(`Removed "${x.name}"`); listView();
        } catch (err) { toast(err.message, true); }
      }));
      body.querySelectorAll('[data-show]').forEach((cb) => cb.addEventListener('change', () => {
        const h = hiddenTpls().filter((id) => id !== cb.dataset.show && d.list.some((x) => x.id === id));
        if (!cb.checked) h.push(cb.dataset.show);
        lsSet('hiddenTemplates', JSON.stringify(h));
        onChange && onChange();
      }));
      $('tplMyDef').addEventListener('change', (e) => { lsSet('defaultTemplate', e.target.value); onChange && onChange(); toast(e.target.value === 'none' ? 'No default template for you' : e.target.value ? 'Your default template is saved' : 'Using the team default'); });
      $('tplTeamDef').addEventListener('change', async (e) => {
        try { await api('/templates/default', { method: 'PUT', body: { id: e.target.value || null } }); await refresh(); toast(e.target.value ? 'Team default saved' : 'Team default set to None'); listView(); }
        catch (err) { toast(err.message, true); listView(); }
      });
      $('tplNewMine').addEventListener('click', () => editView(null, true));
      $('tplNewTeam')?.addEventListener('click', () => editView(null, false));
    };
    const editView = (x, mineNew) => {
      const mine = x ? !!x.mine : mineNew;
      openInfo(x ? `Edit “${x.name}”` : (mine ? 'New template for me' : 'New team template'), `
        <form class="tpl-form" id="tplForm">
          <label>Name<input id="tplName" maxlength="60" required value="${esc(x?.name || '')}"></label>
          <label>Adds the note as<select id="tplType">${TYPES.map(([v, l]) => `<option value="${v}" ${(x?.noteType || 'internal') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>Text<textarea id="tplBody" rows="9" maxlength="${mine ? 2000 : 4000}" required>${esc(x?.body || 'Issue: [Issue]\nWhat I did: [What I did]\nNext step: [Next step]')}</textarea></label>
          <label class="check"><input type="checkbox" id="tplMakeDef" ${x && lsGet('defaultTemplate') === x.id ? 'checked' : ''}> Make this my default (fills the notes box when I open a ticket)</label>
          <p class="hint">Auto: {client} {contact} {ticket} {summary} {me} {date} {time} · Blanks: [Field name] · ${mine ? 'Only you see this template.' : 'Everyone on the team sees this template.'}</p>
          <div class="tpl-fill-actions"><button type="button" class="btn ghost" id="tplBack">Back</button><button type="submit" class="btn">Save Template</button></div>
        </form>`);
      $('tplName').focus();
      $('tplBack').addEventListener('click', listView);
      $('tplForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = { name: $('tplName').value.trim().slice(0, 60), noteType: $('tplType').value, body: $('tplBody').value.replace(/\r\n/g, '\n') };
        if (!body.name || !body.body.trim()) { toast('Give it a name and some text', true); return; }
        try {
          let id = x?.id;
          if (mine) {
            const l = myTpls();
            if (!x && l.length >= 10) { toast('You can keep up to 10 personal templates', true); return; }
            if (x) { const i = l.findIndex((y) => y.id === x.id); l[i] = { ...l[i], ...body }; }
            else { id = 'p-' + Date.now().toString(36); l.push({ id, ...body }); }
            saveMyTpls(l);
          } else {
            const r = await api(x ? `/templates/${encodeURIComponent(x.id)}` : '/templates', { method: x ? 'PUT' : 'POST', body });
            id = r.id;
          }
          if ($('tplMakeDef').checked) lsSet('defaultTemplate', id);
          else if (lsGet('defaultTemplate') === id) lsSet('defaultTemplate', '');
          await refresh(); toast(`Saved "${body.name}"`); listView();
        } catch (err) { toast(err.message, true); }
      });
    };
    listView();
  }

  // ---------- ticket panel: Resources & Meetings (like ConnectWise) ----------
  let membersList = null, locationsList = null;
  async function lookups() {
    if (!membersList) membersList = await api('/members').catch(() => []);
    if (!locationsList) locationsList = await api('/locations').catch(() => []);
  }
  const pad = (n) => String(n).padStart(2, '0');
  function localDate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function nextSlot() { const d = new Date(Date.now() + 15 * 60000); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); return d; }
  function slotText(r) {
    if (!r.start) return '<span class="muted">Assigned · not scheduled</span>';
    const s = new Date(r.start), e = r.end ? new Date(r.end) : null;
    const day = s.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    const tm = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `${esc(day)} · ${esc(tm(s))}${e ? '–' + esc(tm(e)) : ''}`;
  }

  function renderResources(t) {
    const el = $('res');
    if (!el) return;
    const me = meId();
    const mineAlready = t.resources.some((r) => r.member.toLowerCase() === me);
    el.innerHTML = `
      <div class="res-head">
        <h3>Resources &amp; Meetings <span class="count-pill">${t.resources.length}</span></h3>

      </div>
      <div class="res-meta">
        <div><span>Team</span>${esc(t.team || '—')}</div>
        <div><span>Ticket where</span>${esc(t.where || '—')}</div>
      </div>
      <table class="mini res-table">
        <thead><tr><th>Resource</th><th>Time and Date</th><th>Where</th>${t.writes ? '<th><span class="sr">Remove</span></th>' : ''}</tr></thead>
        <tbody>${t.resources.map((r) => `<tr><td class="${r.member.toLowerCase() === me ? 'mine-tag' : ''}">${esc(r.name)}</td><td>${slotText(r)}</td><td>${esc(r.where || '—')}</td>
          ${t.writes ? `<td class="res-x"><button type="button" class="x-btn" data-remove="${esc(r.id)}" data-name="${esc(r.name)}" title="Remove ${esc(r.name)} from this ticket" aria-label="Remove ${esc(r.name)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></td>` : ''}</tr>`).join('')
          || `<tr><td colspan="${t.writes ? 4 : 3}" class="empty">No one is on this ticket yet.</td></tr>`}</tbody>
      </table>
      ${t.writes ? `<button class="link-btn" type="button" id="resOpen">+ Schedule a Tech</button>
      <form class="res-form" id="resForm" hidden>
        <div class="res-grid">
          <label>Tech<select id="resMember"><option>Loading…</option></select></label>
          <label>Date<input type="date" id="resDate" required></label>
          <label>Start<input type="time" id="resStart" step="900" required></label>
          <label>Length<select id="resLen">
            <option value="30">30 min</option><option value="60" selected>1 hr</option><option value="90">1.5 hr</option>
            <option value="120">2 hr</option><option value="180">3 hr</option><option value="240">4 hr</option></select></label>
          <label>Where<select id="resWhere"></select></label>
        </div>
        <div class="note-row">
          <span class="hint" id="resHint"></span>
          <span><button class="btn ghost sm" type="button" id="resCancel">Cancel</button>
          <button class="btn sm" type="submit" id="resSave">Schedule</button></span>
        </div>
      </form>` : ''}`;
    if (!t.writes) return;

    async function openForm(meOnly) {
      const f = $('resForm'); f.hidden = false; $('resOpen').hidden = true;
      const slot = nextSlot();
      $('resDate').value = localDate(slot);
      $('resStart').value = `${pad(slot.getHours())}:${pad(slot.getMinutes())}`;
      await lookups();
      if (state.openId !== t.id) return;
      $('resMember').innerHTML = membersList.map((m) => `<option value="${m.id}" ${m.identifier.toLowerCase() === me ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
      $('resMember').disabled = !!meOnly && membersList.some((m) => m.identifier.toLowerCase() === me);
      const defWhere = locationsList.find((l) => l.name.toLowerCase() === String(t.where).toLowerCase());
      $('resWhere').innerHTML = locationsList.map((l) => `<option value="${l.id}" ${defWhere && defWhere.id === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
      $('resHint').textContent = meOnly ? 'Scheduling you' : '';
    }
    el.querySelectorAll('button[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      const r = t.resources.find((x) => String(x.id) === b.dataset.remove);
      const when = r && r.start ? ` (${slotText(r).replace(/<[^>]+>/g, '')})` : '';
      if (!confirm(`Remove ${b.dataset.name}${when} from #${t.id}?`)) return;
      b.disabled = true;
      try {
        const res = await api(`/tickets/${t.id}/resources/${b.dataset.remove}`, { method: 'DELETE' });
        toast(`${res.member} removed from #${t.id}`);
        await load(true); if (qType() === 'mine') await loadMine(true); openTicket(t.id);
      } catch (err) { toast(err.message, true); b.disabled = false; }
    }));
    $('resOpen').addEventListener('click', () => openForm(false));

    $('resCancel').addEventListener('click', () => { $('resForm').hidden = true; $('resOpen').hidden = false; });
    $('resForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const start = new Date(`${$('resDate').value}T${$('resStart').value}`);
      const end = new Date(start.getTime() + Number($('resLen').value) * 60000);
      if (isNaN(start)) { toast('Pick a date and start time', true); return; }
      $('resSave').disabled = true;
      try {
        const r = await scheduleApi(`/tickets/${t.id}/schedule`, { memberId: Number($('resMember').value), start: start.toISOString(), end: end.toISOString(), whereId: Number($('resWhere').value) || null });
        toast(`${r.member} scheduled on #${t.id}${r.replaced ? ` · replaced ${r.replaced === 1 ? 'their earlier time' : `${r.replaced} earlier times`}` : ''}`);
        await load(true); if (qType() === 'mine') await loadMine(true); openTicket(t.id);
      } catch (err) { toast(err.message, true); $('resSave').disabled = false; }
    });
  }

  // The workspace header borrows the Hudu button; put it back in the panel header before the header goes.
  // Chat button on a ticket that has a live client chat (chat.js). Kept current as chats change.
  function syncChatBtn() {
    const b = $('dChat'); if (!b) return;
    const c = state.openId && window.DispatchChat?.forTicket(state.openId);
    b.hidden = !c;
    if (c) { b.onclick = () => window.DispatchChat.open(c.id); b.title = `Live chat with ${c.contact_name}. Open it in Acme Chat`; }
  }
  document.addEventListener('dispatch-chat', syncChatBtn);
  function dropWsHead() {
    const h = $('wsHead'); if (!h) return;
    const hb = h.querySelector('#dHudu'), cb = h.querySelector('#dChat'), eb = h.querySelector('#dEscalate'), r = document.querySelector('#drawer .d-head-r');
    if (cb && r) r.insertBefore(cb, $('dFull'));
    if (eb && r) r.insertBefore(eb, $('dFull'));
    if (hb && r) r.insertBefore(hb, $('dFull'));
    h.remove();
  }
  // Full screen ticket view (inside Dispatch). Remembers your choice for next time.
  // Tickets open full screen unless Preferences › "Open Tickets in a Side Panel" is on (Della, 2026-11-25).
  // The expand button only changes the ticket that's open, not the setting.
  const fullByDefault = () => lsGet('ticketView') !== 'panel';
  function setFull(on) {
    $('drawer').classList.toggle('full', on);
    $('dFull').setAttribute('aria-pressed', String(on));
    $('dFull').setAttribute('aria-label', on ? 'Exit full screen' : 'Open full screen');
    $('dFull').title = on ? 'Exit full screen' : 'Open full screen';
    if (state.openId) { document.body.classList.toggle('docked', !on && dockWide.matches); $('scrim').hidden = document.body.classList.contains('docked'); }
    if (state.openId) history.replaceState(history.state, '', `#t=${state.openId}${on ? '&full' : ''}`);
    if (state.openId && state.ticket?.id === state.openId && $('drawer').classList.contains('ws') !== isWs()) renderDrawer(state.ticket, state.ticketRow);
  }
  $('dFull').addEventListener('click', () => setFull(!$('drawer').classList.contains('full')));
  function closeDrawer() {
    if (activeRec) { pendingMic = null; activeRec.abort(); }
    state.openId = null;
    setTimeout(renderWorkBar, 0);
    dropWsHead(); $('drawer').classList.remove('ws');
    const y = state.backScroll; if (y != null) requestAnimationFrame(() => window.scrollTo(0, y));
    closeSheet(); $('dFoot').hidden = true; $('drawer').classList.remove('composing'); $('dOsDock')?.remove();
    document.body.classList.remove('docked');
    document.documentElement.classList.remove('lock-scroll');
    $('drawer').classList.remove('open');
    $('drawer').setAttribute('aria-hidden', 'true');
    $('scrim').hidden = true;
    // Undo the history step the ticket added, so Back after this doesn't land on a closed ticket.
    if (history.state?.dt) history.back(); else history.replaceState(null, '', location.pathname);
    document.querySelectorAll('.tickets tr.selected').forEach((r) => r.classList.remove('selected'));
  }

  // ---------- data ----------
  let bootPrefetch = null;
  const boardSig = (d) => { try { return JSON.stringify(d, (k, v) => (k === 'generatedAt' || k === 'asOf' || k === 'at' ? undefined : v)); } catch { return Math.random(); } };
  // Interacting with the board: a field or select focused in it, an open menu, or text selected in it.
  function busyOnBoard() {
    const root = document.querySelector('main') || document.body;
    const a = document.activeElement;
    if (a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && !a.closest('#drawer')) return true;
    if (root.querySelector('details.menu[open]:not(#drawer *)')) return true;
    const sel = window.getSelection?.(); if (sel && !sel.isCollapsed && sel.anchorNode && root.contains(sel.anchorNode) && !sel.anchorNode.parentElement?.closest('#drawer')) return true;
    return false;
  }
  let renderWait = null;
  function deferRender() {
    if (renderWait) return;
    renderWait = setInterval(() => { if (!busyOnBoard()) { clearInterval(renderWait); renderWait = null; state.lastSig = boardSig(state.data); state.lastSigQueue = state.queue; renderAll(); } }, 1000);
  }
  async function load(fresh) {
    const params = new URLSearchParams({ queue: state.queue });
    if (fresh) params.set('fresh', '1');
    $('refresh').classList.add('spin');
    const qid = state.queue, type = qType(), conf = qConf();
    const signal = latest('board');
    try {
      let data;
      if (type === 'incidents') data = await api('/incidents' + (fresh ? '?fresh=1' : ''), { signal });
      else if (type === 'mine') {
        mineData = await api('/mytickets' + (fresh ? '?fresh=1' : ''), { signal });
        data = { ...mineData, queue: { id: qid, name: conf.name || 'My Tickets', pods: false } };
      } else if (type === 'gauges') {
        const board = conf.gauges || 'service';
        const g = await api(`/gauges?board=${board}${fresh ? '&fresh=1' : ''}`, { signal });
        data = { ...g, tickets: [], queue: { id: qid, name: conf.name || g.title, pods: false } };
      } else {
        const early = bootPrefetch && bootPrefetch.q === state.queue && !fresh ? bootPrefetch.p : null;
        bootPrefetch = null;
        data = (early && await early) || await api('/servicedesk?' + params, { signal });
      }
      if (!state.queue && data.queue) state.queue = data.queue.id; // first load on the org default
      if (data.queue && data.queue.id !== state.queue) return; // a newer queue was picked meanwhile
      state.data = data;
      try { sessionStorage.setItem('gauges.tab', state.queue); } catch { /* ignore */ }
      if (Array.isArray(data.pods) && data.pods.length) knownPods = data.pods; // pods for tickets opened from My tickets / gauges tabs
      document.body.classList.toggle('onsite-mode', onsiteMode());
      if (state.view === 'queue' && !visibleQueues().some((q) => q.id === state.queue)) { const first = visibleQueues()[0]; if (first && first.id !== state.queue) { state.queue = first.id; load(fresh); return; } }
      // S1: an identical response (apart from its timestamp) doesn't rebuild the board, so hover, text
      // selection, focus, open menus and scroll inside lists survive the 20-second refresh. When it did
      // change but you're in the middle of something on the board, the render waits until you're done.
      const sig = boardSig(data);
      if (sig === state.lastSig && state.lastSigQueue === qid && !fresh) { /* unchanged: keep the DOM */ }
      else if (!fresh && busyOnBoard()) { state.lastSig = null; deferRender(); }
      else { state.lastSig = sig; state.lastSigQueue = qid; renderAll(); }
      const t = new Date(data.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      $('updated').textContent = `Updated ${t}`;
      const banner = $('banner');
      const sampleNow = data.source === 'sample' || data.quality?.status === 'sample' || (isIncidents() && data.sources?.some((x) => x.source === 'sample'));
      $('samplePill').hidden = !sampleNow;
      document.body.classList.toggle('sample-mode', !!sampleNow);
      // How complete is what's on screen? (complete / partial / stale / unavailable / sample)
      const q = data.quality;
      if (q && (q.status === 'stale' || data.stale)) {
        banner.hidden = false; banner.className = 'banner error';
        banner.innerHTML = `ConnectWise isn’t answering. Showing the last data received${q.asOf ? ` (${esc(new Date(q.asOf).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))})` : ''}; it may be out of date. <button type="button" class="link-btn" id="bannerRetry">Try Again</button>`;
        $('bannerRetry').addEventListener('click', () => load(true));
      } else if (q && q.status === 'partial') {
        banner.hidden = false; banner.className = 'banner warn';
        banner.innerHTML = `Some of this didn’t load completely (${esc(q.issues.slice(0, 3).join('; '))}). Counts may be low. <button type="button" class="link-btn" id="bannerRetry">Try Again</button>`;
        $('bannerRetry').addEventListener('click', () => load(true));
      } else if (type === 'mine') banner.hidden = true;
      else if (isIncidents()) {
        const sampleSrc = data.sources.filter((x) => x.source === 'sample');
        banner.hidden = !sampleSrc.length;
        banner.className = 'banner';
        banner.textContent = meInfo?.demo ? `Demo: made-up ${sampleSrc.map((x) => x.name).join(' and ')} notices.` : `Local testing: showing made-up ${sampleSrc.map((x) => x.name).join(' and ')} notices.`;
      } else if (data.source === 'sample') {
        banner.hidden = wideNav.matches; banner.className = 'banner'; // wide screens: the Sample data badge in the top bar says it
        $('samplePill').hidden = false;
        banner.textContent = meInfo?.demo
          ? (matchMedia('(max-width: 760px)').matches ? 'Demo · made-up sample data' : 'Demo: every company, person and ticket here is made up. Changes are kept in memory and reset when the server restarts.')
          : matchMedia('(max-width: 760px)').matches ? 'Sample data · ConnectWise not connected yet' : 'Showing sample data. Add the ConnectWise API settings in Azure to see live tickets.';
      } else if (data.stale) {
        banner.hidden = false; banner.className = 'banner error';
        banner.textContent = 'ConnectWise did not respond — showing the last data received.';
      } else banner.hidden = true;
    } catch (err) {
      if (err.code === 'signing-in' || aborted(err)) return; // aborted: a newer board load replaced this one
      const banner = $('banner');
      banner.hidden = false; banner.className = 'banner error';
      const why = err.code === 'not-invited' ? err.message : err.code === 'wrong-tenant' ? err.message : err.status === 503 ? `Couldn’t load: ${err.message}` : `Couldn’t load data: ${err.message}`;
      banner.innerHTML = `${esc(why)}${err.code === 'not-invited' || err.code === 'wrong-tenant' ? '' : ' <button type="button" class="link-btn" id="bannerRetry">Try Again</button>'}`;
      $('bannerRetry')?.addEventListener('click', () => load(true));
      if (!state.data) { $('board').hidden = false; $('board').innerHTML = `<p class="empty">${esc(why)}</p>`; }
    } finally {
      $('refresh').classList.remove('spin');
    }
  }

  // ---------- Access gate ----------
  // Boards stay hidden until /api/me confirms an active user. Unlisted, pending, inactive or removed
  // users see Access Denied with Sign Out; this also fires when access is withdrawn mid-session.
  const DENIED = { 'not-invited': 'Access Denied', inactive: 'Access Denied', 'wrong-tenant': 'Access Denied', 'wrong-account': 'Use Your Acme Account', 'pending-verification': 'Confirm Your Invitation First' };
  function showAccessDenied(err) {
    document.body.classList.remove('auth-pending'); document.body.classList.add('access-denied');
    $('agTitle').textContent = DENIED[err.code] || 'Access Denied';
    $('agText').textContent = err.message;
    // Switch Account signs out of this site and straight back in, so Microsoft asks which account to use.
    const back = encodeURIComponent('/.auth/login/aad?post_login_redirect_uri=' + encodeURIComponent(location.pathname + location.hash));
    $('agActions').innerHTML = err.code === 'wrong-account' || err.code === 'not-invited'
      ? `<a class="btn" href="/.auth/logout?post_logout_redirect_uri=${back}">Switch Account</a><a class="btn ghost" href="/.auth/logout?post_logout_redirect_uri=/">Sign Out</a>`
        + (err.code === 'not-invited' ? '<p class="ag-tip">Invited already? Open the link in your invitation email first.</p>' : '')
      : err.code === 'pending-verification' ? '<p class="ag-tip">Open the link in your invitation email (or ask your admin to copy it to you), then choose Confirm Access.</p><a class="btn ghost" href="/.auth/logout?post_logout_redirect_uri=/">Sign Out</a>'
      : '<a class="btn" href="/.auth/logout?post_logout_redirect_uri=/">Sign Out</a>';
    stopEverything();
  }
  function showAccessUnavailable(err) {
    $('agTitle').textContent = 'Can’t Check Your Access';
    $('agText').textContent = err.message || 'Try again in a minute.';
    $('agActions').innerHTML = '<button type="button" class="btn" id="agRetry">Try Again</button>';
    $('agRetry').addEventListener('click', () => { $('agActions').innerHTML = ''; $('agTitle').textContent = 'Checking Your Access'; $('agText').textContent = 'One moment…'; loadUser(); });
  }
  let stopped = false;
  function stopEverything() { stopped = true; }
  let accessOk; const accessReady = new Promise((r) => { accessOk = r; });

  async function loadUser() {
    try {
      const res = await fetch('/.auth/me');
      const { clientPrincipal } = res.ok ? await res.json() : {};
      // No sign-in (public demo mode): fall through to /api/me, which answers for the demo user.
      if (clientPrincipal) {
      window.dispatchUserEmail = clientPrincipal.userDetails;
      $('user').textContent = clientPrincipal.userDetails;
      $('avatar').textContent = clientPrincipal.userDetails.slice(0, 1).toUpperCase();
      $('sideUserName').textContent = clientPrincipal.userDetails.split('@')[0];
      }
    } catch { /* local dev without auth */ }
    try {
      const me = await api('/me');
      meInfo = me;
      renderOutbox(); flushOutbox();
      if (me?.name) {
        // Show the person's real name (from ConnectWise) and their initials everywhere.
        $('sideUserName').textContent = me.name;
        $('avatar').textContent = initials(me.name);
        $('avatar').title = `${me.name} · account`;
        if (me.identifier) memberNames.set(String(me.identifier).toLowerCase(), me.name);
      }
      isAdmin = !!me.isAdmin;
      ['adminBtn', 'adminMenuBtn', 'sideAdmin'].forEach((id) => { $(id).hidden = !isAdmin; });
      document.body.classList.remove('auth-pending');
      accessOk(me);
      if (isAdmin && location.hash === '#admin') setView('admin');
    } catch (err) {
      if (DENIED[err.code]) { showAccessDenied(err); return; }
      if (err.code === 'users-unavailable' || err.status >= 500 || err.status === 0) showAccessUnavailable(err);
      // A hiccup while starting up (offline, 502/503): try again shortly instead of staying half-loaded.
      if ((err.status === 0 || err.status >= 500) && !loadUser.retried) { loadUser.retried = true; setTimeout(loadUser, 3000); }
    }
  }

  function setQueue(q) { state.lastSig = null;
    if (q === state.queue) return;
    state.queue = q;
    state.filters = {}; state.limit = PAGE;
    renderQueues();
    load();
  }

  matchMedia('(max-width: 760px)').addEventListener('change', () => {
    if (state.data) renderAll();
    if (mineData && qType() === 'mine') renderMine();
  });
  $('onsiteChip').addEventListener('click', () => { if (state.view !== 'queue') setView('queue'); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  // ---------- Wide screens: sidebar + docked ticket ----------
  // Section 26: sidebar at every width above the phone layout. Below 1100px it starts as the compact rail.
  const wideNav = matchMedia('(min-width: 761px)');
  const roomyNav = matchMedia('(min-width: 1100px)');
  const dockWide = matchMedia('(min-width: 1280px)');
  const acctMenu = $('avatar').closest('details');
  const acctHome = acctMenu.parentNode;
  // Phones: on My Time the bottom bar's New button is "+ Add time" (Della's My Time spec, 2026-11-25).
  function setNewLbl() { const nb = $('newBtn').lastChild; if (nb && nb.nodeType === 3) nb.textContent = state.view === 'mytime' && isPhone() ? 'Add Time' : matchMedia('(min-width: 1100px)').matches ? 'New Ticket' : 'New'; }
  function placeAccount() {
    setNewLbl();
    if (wideNav.matches) { $('sideUserSlot').appendChild(acctMenu); document.body.classList.add('wide-nav'); }
    else { acctHome.appendChild(acctMenu); document.body.classList.remove('wide-nav'); }
    if (state.data && state.view === 'queue' && state.data.source === 'sample') $('banner').hidden = wideNav.matches;
  }
  placeAccount();
  wideNav.addEventListener('change', placeAccount);
  // The docked ticket starts right under the top bar, whatever its height.
  const setTopbarH = () => document.documentElement.style.setProperty('--topbar-h', `${document.querySelector('.topbar').offsetHeight}px`);
  setTopbarH();
  if (window.ResizeObserver) new ResizeObserver(setTopbarH).observe(document.querySelector('.topbar'));
  dockWide.addEventListener('change', () => { if (state.openId) { document.body.classList.toggle('docked', dockWide.matches && !$('drawer').classList.contains('full')); $('scrim').hidden = document.body.classList.contains('docked'); } });
  // Collapse the sidebar to an icon rail: the round handle on its edge, or the [ key.
  const NAV_LOCAL = 'dispatch.nav';
  const navLocal = () => { try { return localStorage.getItem(NAV_LOCAL); } catch { return null; } };
  function setNavCollapsed(on, save = true) {
    document.body.classList.toggle('nav-collapsed', on);
    // The logo is the button: it spins one turn each time the sidebar folds or opens.
    // Expanding spins forward (clockwise); folding spins backward (counter-clockwise).
    if (save) { const lg = $('snHandle'); lg.classList.remove('sn-spin', 'sn-spin-back'); void lg.offsetWidth; lg.classList.add(on ? 'sn-spin-back' : 'sn-spin'); clearTimeout(lg._spinT); lg._spinT = setTimeout(() => lg.classList.remove('sn-spin', 'sn-spin-back'), 650); }
    $('snHandle').setAttribute('aria-expanded', String(!on));
    $('snHandle').setAttribute('aria-label', on ? 'Expand sidebar' : 'Collapse sidebar');
    $('snHandle').removeAttribute('title'); // no hover label (Della); screen readers still get aria-label
    // Per device, and only changed when you click it (it used to follow other devices on every sync).
    if (save) { try { localStorage.setItem(NAV_LOCAL, on ? '1' : '0'); } catch { /* ignore */ } }
    setTimeout(() => { if (typeof setTopbarH === 'function') setTopbarH(); }, 260);
  }
  setNavCollapsed(!roomyNav.matches || navLocal() !== '0', false); // folded unless you opened it on this device; always the rail on narrow screens
  roomyNav.addEventListener('change', () => setNavCollapsed(!roomyNav.matches || navLocal() !== '0', false));
  $('snHandle').addEventListener('click', () => setNavCollapsed(!document.body.classList.contains('nav-collapsed')));
  document.addEventListener('keydown', (e) => {
    if (e.key !== '[' || e.ctrlKey || e.metaKey || e.altKey || !wideNav.matches) return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    e.preventDefault(); setNavCollapsed(!document.body.classList.contains('nav-collapsed'));
  });
  $('sideTime').addEventListener('click', () => $('mytimeBtn').click());
  $('sideUserName').addEventListener('click', () => { $('avatar').click(); });
  $('sideAdmin').addEventListener('click', () => $('adminBtn').click());
  $('sideSettings').addEventListener('click', () => openSettings());

  // ---------- Phones: board name with a dropdown, search icon, + New (2026-11-25 mockup) ----------
  function renderPhoneBoard() {
    const name = state.view === 'mytime' ? 'My Time' : state.view === 'admin' ? 'Admin' : (state.data?.queues?.find((q) => q.id === state.queue)?.name || 'Dispatch');
    $('mBoardName').textContent = name;
    const curQ = (state.data?.queues || knownQueues).find((q) => q.id === state.queue);
    $('mBoardIco').innerHTML = state.view === 'mytime' ? MI.clock : state.view === 'admin' ? MI.admin : (curQ ? qIcon(curQ) : '');
    // While onsite only the Onsite board is available, so no dropdown.
    const locked = onsiteMode();
    $('mBoardBtn').classList.toggle('locked', locked);
    $('mBoardBtn').disabled = locked;
    $('mBoardBtn').title = locked ? 'Onsite mode · turn Onsite off to see other boards' : 'Switch board';
  }
  $('mBoardBtn').addEventListener('click', () => {
    if (onsiteMode()) return;
    const box = document.createElement('div');
    if (state.data?.queues?.length) knownQueues = state.data.queues;
    // The switcher lists every board (hiding only trims the tab row).
    const qs = state.data?.queues?.length ? state.data.queues : knownQueues;
    // Navigation (phone mockup): personal · work boards · everything else.
    const kindOf = (q) => (q.type === 'tickets' ? (q.layout || 'list') : q.type);
    // Every board sits in the middle group (Della: Onsite and Service Board too); My tickets stays on top.
    const MID = { has: (k) => k !== 'mine' };
    const item = (q) => `<button type="button" class="sheet-item${state.view === 'queue' && q.id === state.queue ? ' cur' : ''}" data-q="${esc(q.id)}">${qIcon(q)}<span>${esc(q.name)}</span>${state.view === 'queue' && q.id === state.queue ? `<i class="nav-check">${MI.check}</i>` : ''}</button>`;
    const go = (k, ico, label) => `<button type="button" class="sheet-item${state.view === k ? ' cur' : ''}" data-go="${k}">${ico}<span>${label}</span>${state.view === k ? `<i class="nav-check">${MI.check}</i>` : ''}</button>`;
    const first = qs.filter((q) => kindOf(q) === 'mine'), mid = qs.filter((q) => MID.has(kindOf(q))), rest = qs.filter((q) => kindOf(q) !== 'mine' && !MID.has(kindOf(q)));
    const who = $('sideUserName').textContent;
    box.innerHTML = first.map(item).join('') + go('mytime', MI.clock, 'My Time') + `<button type="button" class="sheet-item" data-go="addtime">${MI.clock}<span>Add time · break, proactive…</span></button>`
      + '<div class="sheet-sep"></div>' + mid.map(item).join('')
      + '<div class="sheet-sep"></div>' + rest.map(item).join('')
      + (isAdmin ? go('admin', MI.admin, 'Admin') : '')
      + `<button type="button" class="sheet-item" data-go="settings">${MI.gear}<span>Preferences</span></button>`
      + `<button type="button" class="sheet-item" data-go="whatsnew"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6zM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg><span>What’s New</span>${$('newDot').hidden ? '' : '<i class="new-dot nav-new-dot" aria-label="New"></i>'}</button>`
      + `<a class="sheet-item nav-out" href="/.auth/logout">${MI.out}<span>Sign out${who ? ` · ${esc(who)}` : ''}</span></a>`;
    openSheet('Navigation', box, true);
    $('sheet').classList.add('sheet-nav');
    document.querySelectorAll('#sheet [data-q]').forEach((b) => b.addEventListener('click', () => { closeSheet(); $('queues').querySelector(`[data-q="${b.dataset.q}"]`)?.click(); }));
    document.querySelectorAll('#sheet [data-go]').forEach((b) => b.addEventListener('click', () => {
      closeSheet();
      if (b.dataset.go === 'settings') openSettings();
      else if (b.dataset.go === 'whatsnew') $('whatsNewBtn').click();
      else if (b.dataset.go === 'addtime') $('addTimeBtn').click();
      else if (b.dataset.go === 'mytime') { if (state.view !== 'mytime') $('mytimeBtn').click(); }
      else if (state.view !== 'admin') $('adminBtn').click();
    }));
  });
  // Phones: Board · Search · New sit in a bar at the bottom (mockup); wide screens put them back.
  const homes = ['samplePill', 'mBoardBtn', 'mSearchBtn', 'newBtn'].map((id) => [$(id), $(id).parentNode, $(id).nextSibling]);
  const placePill = () => {
    if (isPhone()) {
      $('coPick').parentNode.appendChild($('samplePill'));
      ['mBoardBtn', 'mSearchBtn', 'newBtn'].forEach((id) => $('mBarIn').appendChild($(id)));
    } else homes.forEach(([el, parent, next]) => parent.insertBefore(el, next && next.parentNode === parent ? next : null));
  };
  placePill(); matchMedia('(max-width: 760px)').addEventListener('change', () => { placePill(); setNewLbl(); });
  // Search icon opens the Find box across the top row.
  // Search: the square search button opens the search field over the company row (with the Closed square).
  $('mSearchBtn').addEventListener('click', () => {
    if (document.body.classList.contains('m-search')) { closeMSearch(); return; }
    document.body.classList.add('m-search'); setTimeout(() => $('findInput').focus(), 30);
  });
  const closeMSearch = () => { document.body.classList.remove('m-search'); $('findPop').hidden = true; $('findInput').blur(); };
  // Tapping outside the search area (with nothing typed) closes it. Taps on Closed don't.
  document.addEventListener('pointerdown', (e) => {
    if (!document.body.classList.contains('m-search')) return;
    if (e.target.closest('#find, #mSearchBtn')) return;
    if (!$('findInput').value.trim()) closeMSearch();
  });
  $('findInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') document.body.classList.remove('m-search'); });

  // ---------- events ----------
  $('defaultBtn').addEventListener('click', () => {
    const name = state.data?.queues?.find((q) => q.id === state.queue)?.name || 'This board';
    if (lsGet('defaultQueue') === state.queue) {
      lsDel('defaultQueue');
      toast(`Default cleared · Dispatch will open on ${state.data?.queues?.find((q) => q.id === state.data?.defaultQueue)?.name || 'the standard board'}`);
    } else {
      lsSet('defaultQueue', state.queue);
      toast(`${name} is now your default board`);
    }
    renderDefaultBtn();
    if (!$('settings').hidden) renderSettings();
  });
  ['qtStart', 'qtEnd'].forEach((id) => $(id).addEventListener('input', qtHours));
  $('qtWorkType').addEventListener('change', () => { lsSet('workType', $('qtWorkType').value); const b = $('qtWorkType').selectedOptions[0]?.dataset.bill; if (b) $('qtBillable').value = b; });
  ['qtClose', 'qtCancel', 'qtScrim'].forEach((id) => $(id).addEventListener('click', closeQuickTime));
  document.querySelectorAll('.qt-kind [data-k]').forEach((b) => b.addEventListener('click', () => { qtKind(b.dataset.k); lsSet('qtKind', b.dataset.k); }));
  ['qtDate', 'qtStart', 'qtEnd'].forEach((id) => $(id).addEventListener('input', qtHours));
  $('qtEndNow').addEventListener('click', () => { const n = new Date(); $('qtDate').value = $('qtDate').value || localDate(n); $('qtEnd').value = hhmm(n); qtHours(); });
  $('qtQuick').querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => {
    const [s] = qtTimes(); if (isNaN(s)) return;
    const e2 = new Date(+s + Number(b.dataset.min) * 60000); $('qtEnd').value = hhmm(e2); qtHours();
  }));
  $('addTimeBtn').addEventListener('click', async () => {
    const now = new Date(); let st = new Date(now - 15 * 60000);
    try { const d = await fetchMyTime(dayStart(now), addDays(dayStart(now), 1)); const ends = d.entries.map((x) => new Date(x.end)).filter((x) => x <= now).sort((x, y) => y - x); if (ends[0] && now - ends[0] < 10 * 3600000 && now - ends[0] > 60000) st = ends[0]; openQuickTime(st, now, d.entries, 'acme'); }
    catch { openQuickTime(st, now, [], 'acme'); }
  });
  $('qt').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (qt.kind === 'acme') {
      if (!qt.code) { toast('Pick an internal code (Break, Proactive Improvements…)', true); return; }
      const [start, end] = qtTimes();
      $('qtSave').disabled = true;
      try {
        const r = await api('/time/internal', { method: 'POST', idem: qt.idem || (qt.idem = newKey()), body: { codeId: qt.code.id, start: start.toISOString(), end: end.toISOString(), notes: $('qtNotes').value.trim() } });
        lsSet('acmeCode', String(qt.code.id));
        lsSet('acmeRecent', [qt.code.id, ...codeRecent().filter((x) => x !== qt.code.id)].slice(0, 3).join(','));
        toast(`Saved ${r.hours.toFixed(2)} h · ${r.code}`);
        delete qt.idem;
        closeQuickTime(); mtCache.clear();
        if (state.view === 'mytime') renderMyTime(true);
        if (state.openId && $('teToday')) { const t = drawerT; if (t) renderTodayStrip(t); }
      } catch (err) { toast(err.message, true); $('qtSave').disabled = false; }
      return;
    }
    const ticketId = Number($('qtTicket').value);
    if (!ticketId) { toast('Pick a ticket', true); return; }
    const nextSteps = $('qtNext').value.trim();
    if (!nextSteps) { toast('Add the next steps', true); $('qtNext').focus(); return; }
    const [start, end] = qtTimes();
    $('qtSave').disabled = true;
    try {
      const r = await api(`/tickets/${ticketId}/time`, { method: 'POST', idem: qt.idem || (qt.idem = newKey()), body: {
        start: start.toISOString(), end: end.toISOString(), deduct: 0,
        workTypeId: Number($('qtWorkType').value) || null, billable: $('qtBillable').value,
        notes: $('qtNotes').value.trim(), nextSteps, discussion: $('qtDiscussion').checked, internal: $('qtInternal').checked, resolution: $('qtResolution').checked,
      } });
      toast(`Saved ${r.hours.toFixed(2)} h on #${ticketId}`);
      delete qt.idem;
      closeQuickTime();
      mtCache.clear();
      renderMyTime(true);
    } catch (err) { toast(err.message, true); $('qtSave').disabled = false; }
  });
  $('mytimeBtn').addEventListener('click', () => setView(state.view === 'mytime' ? 'queue' : 'mytime'));
  document.querySelectorAll('#mtSeg [data-v]').forEach((b) => b.addEventListener('click', () => mtGo(Number(b.dataset.v))));
  { let rt, wasPhone = isPhone(); window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (state.view === 'mytime' && mtLast && isPhone() !== wasPhone) { wasPhone = isPhone(); renderMyTime(); } }, 200); }); }
  $('mtPrev').addEventListener('click', () => { mt.anchor = addDays(mt.anchor, -mtStep()); renderMyTime(); });
  $('mtNext').addEventListener('click', () => { mt.anchor = addDays(mt.anchor, mtStep()); renderMyTime(); });
  // + Add time: from where your last entry ended today (or 30 minutes ago) to now.
  $('mtAdd').addEventListener('click', async () => {
    const now = new Date(); let st = new Date(now - 30 * 60000);
    try { const d = await fetchMyTime(dayStart(now), addDays(dayStart(now), 1)); const ends = d.entries.map((e) => new Date(e.end)).filter((e) => e <= now).sort((x, y) => y - x); if (ends[0] && now - ends[0] < 10 * 3600000) st = ends[0]; openQuickTime(st, now, d.entries); }
    catch { openQuickTime(st, now, []); }
  });
  $('mtToday').addEventListener('click', () => { mt.anchor = dayStart(new Date()); renderMyTime(); });
  $('mineSort').addEventListener('change', () => { mineState.sort = $('mineSort').value; mineState.page = 0; renderMine(); });
  $('refresh').addEventListener('click', () => { if (!$('coCard').hidden) loadCompanyTickets(true); load(true); loadTeam(true); if (state.view === 'admin') renderAdmin(true); else if (state.view === 'mytime') renderMyTime(true); });
  $('sort').value = state.sort;
  $('sort').addEventListener('change', () => { state.sort = $('sort').value; lsSet('sort', state.sort); renderList(scoped()); });
  let searchTimer;
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = $('search').value; state.limit = PAGE; renderList(scoped()); }, 120);
  });
  document.querySelectorAll('#incFilter button').forEach((b) => b.addEventListener('click', () => { incState.source = b.dataset.s; renderIncidents(); }));
  $('incSearch').addEventListener('input', () => { incState.search = $('incSearch').value; renderIncidents(); });
  $('more').addEventListener('click', () => { state.limit += PAGE; renderList(scoped()); });
  $('dClose').addEventListener('click', leaveTicket);
  $('scrim').addEventListener('click', leaveTicket);
  // ---------- find any ticket (top bar) ----------
  // Number jumps straight to the ticket; text matches title, company, contact and what's in the ticket.
  // Loaded tickets show instantly, then the server adds matches from every board (open and closed).
  const findInput = $('findInput'), findPop = $('findPop'), findList = $('findList');
  let findSeq = 0, findTimer = null, findItems = [], findSel = 0;
  function openFind() { document.body.classList.add('m-search'); findInput.focus(); findInput.select(); }
  function hiMark(text, q) {
    const s = String(text || '');
    if (!q) return esc(s);
    const i = s.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length));
  }
  function localMatches(q) {
    const needle = q.toLowerCase(), num = q.replace(/^#/, '');
    const seen = new Set(), out = [];
    for (const t of [...(state.data?.tickets || []), ...(mineData?.tickets || [])]) {
      if (seen.has(t.id)) continue;
      let match = null;
      if (/^\d+$/.test(num) && String(t.id).startsWith(num)) match = 'number';
      else if ((t.summary || '').toLowerCase().includes(needle)) match = 'title';
      else if ((t.company || '').toLowerCase().includes(needle)) match = 'company';
      else if ((t.contact || '').toLowerCase().includes(needle)) match = 'contact';
      if (match) { seen.add(t.id); out.push({ id: t.id, summary: t.summary, company: t.company, contact: t.contact, board: t.board, status: t.status, closed: false, match }); }
    }
    return out.slice(0, 10);
  }
  function renderFind(q, items, loading) {
    findItems = items;
    findSel = Math.min(findSel, Math.max(0, items.length - 1));
    const num = q.replace(/^#/, '');
    const jump = /^\d{3,10}$/.test(num) && !items.some((x) => String(x.id) === num)
      ? `<div class="find-item" role="option" data-jump="${esc(num)}" aria-selected="${!items.length}"><span class="fi-id">#${esc(num)}</span><span class="fi-title">Open ticket #${esc(num)}</span></div>` : '';
    findList.innerHTML = items.map((x, i) => `
      <div class="find-item" role="option" data-id="${x.id}" aria-selected="${i === findSel}">
        <span class="fi-id">${x.match === 'number' ? hiMark('#' + x.id, '#' + num) : '#' + x.id}</span>
        <span class="fi-title">${x.match === 'title' ? hiMark(x.summary, q) : esc(x.summary)}${x.closed ? '<span class="fi-closed">Closed</span>' : ''}</span>
        <span class="fi-meta">${[x.match === 'company' ? hiMark(x.company, q) : esc(x.company), x.match === 'contact' ? hiMark(x.contact, q) : esc(x.contact), esc(x.board), esc(x.status)].filter(Boolean).join(' · ')}</span>
        ${x.snippet ? `<span class="fi-snip">${hiMark(x.snippet, q)}</span>` : ''}
      </div>`).join('') + jump
      + (loading ? `<div class="find-empty">Searching ${findClosed ? 'open and closed' : 'open'} tickets…</div>` : (!items.length && !jump ? `<div class="find-empty">No ${findClosed ? '' : 'open '}tickets match.${findClosed ? '' : ' Tap <b>Closed</b> to search closed tickets too.'}</div>` : ''));
    findPop.hidden = false;
    findInput.setAttribute('aria-expanded', 'true');
  }
  function closeFind() { clearTimeout(findTimer); findSeq++; findPop.hidden = true; findInput.setAttribute('aria-expanded', 'false'); }
  function pickFind(el) {
    if (!el) return;
    const id = Number(el.dataset.id || el.dataset.jump);
    if (!id) return;
    closeFind(); findInput.blur();
    openTicket(id);
  }
  function runFind() {
    const q = findInput.value.trim();
    clearTimeout(findTimer);
    const seq = ++findSeq;
    if (q.replace(/^#/, '').length < 2) { if (q) renderFind(q, localMatches(q), false); else closeFind(); return; }
    findSel = 0;
    const local = localMatches(q);
    renderFind(q, local, true);
    findTimer = setTimeout(async () => {
      try {
        const r = await api('/search?q=' + encodeURIComponent(q) + (findClosed ? '&closed=1' : ''), { signal: latest('search') });
        if (seq !== findSeq || (document.activeElement !== findInput && !document.body.classList.contains('m-search'))) return;
        const ids = new Set(r.results.map((x) => x.id));
        renderFind(q, [...r.results, ...local.filter((x) => !ids.has(x.id))], false);
      } catch (err) {
        if (aborted(err) || seq !== findSeq) return;
        renderFind(q, local, false);
        findList.insertAdjacentHTML('beforeend', `<div class="find-empty">Couldn’t search all boards: ${esc(err.message)}</div>`);
      }
    }, 250);
  }
  // Open tickets only, unless Closed is pressed (then closed tickets are searched too).
  let findClosed = false;
  const findPh = () => { findInput.placeholder = !$('findScope').hidden ? 'Search tickets' : findClosed ? 'Search open + closed tickets' : (isPhone() ? 'Search open tickets' : 'Search open tickets (#, title, company)'); };
  findPh(); matchMedia('(max-width: 760px)').addEventListener('change', findPh);
  $('findClosed').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard up
  $('findClosed').addEventListener('click', () => {
    findClosed = !findClosed;
    $('findClosed').setAttribute('aria-pressed', String(findClosed));
    $('find').classList.toggle('with-closed', findClosed);
    findPh(); findInput.focus();
    if (findInput.value.trim()) runFind();
  });
  // On My tickets the search bar can search just my tickets (filters the table) or all tickets.
  const mineScope = () => !$('findScope').hidden && $('findScope').value === 'mine';
  function syncFindScope() {
    const on = state.view === 'queue' && qType() === 'mine' && !isPhone();
    const was = !$('findScope').hidden;
    $('findScope').hidden = !on;
    $('find').classList.toggle('has-scope', on);
    if (was && !on && mineState.search) { mineState.search = ''; if (mineScope() === false) findInput.value = ''; }
    findPh();
  }
  $('findScope').addEventListener('change', () => {
    if (mineScope()) { closeFind(); mineState.search = findInput.value; mineState.page = 0; renderMine(); }
    else { mineState.search = ''; renderMine(); if (findInput.value.trim()) runFind(); }
    findPh(); findInput.focus();
  });
  findInput.addEventListener('input', () => {
    if (mineScope()) { mineState.search = findInput.value; mineState.page = 0; renderMine(); return; }
    runFind();
  });
  findInput.addEventListener('focus', () => { if (findInput.value.trim() && !mineScope()) runFind(); });
  findInput.addEventListener('keydown', (e) => {
    const opts = [...findList.querySelectorAll('.find-item')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!opts.length) return;
      const cur = opts.findIndex((o) => o.getAttribute('aria-selected') === 'true');
      const next = (cur + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
      opts.forEach((o, i) => o.setAttribute('aria-selected', String(i === next)));
      opts[next].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const num = findInput.value.trim().replace(/^#/, '');
      // A full ticket number opens it right away, even before results come back.
      if (/^\d{5,10}$/.test(num) && !opts.some((o) => o.getAttribute('aria-selected') === 'true' && o.dataset.id && o.dataset.id !== num)) { closeFind(); findInput.blur(); openTicket(Number(num)); return; }
      pickFind(opts.find((o) => o.getAttribute('aria-selected') === 'true') || opts[0]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      if (findInput.value) { findInput.value = ''; closeFind(); } else { closeFind(); findInput.blur(); }
    }
  });
  findList.addEventListener('mousedown', (e) => { e.preventDefault(); pickFind(e.target.closest('.find-item')); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#find')) closeFind(); });

  // Dropdown menus (account, Template, etc.) close when you click anywhere outside them,
  // and opening one closes any other.
  document.addEventListener('pointerdown', (e) => {
    document.querySelectorAll('details.menu[open]').forEach((m) => { if (!m.contains(e.target)) m.removeAttribute('open'); });
  });
  document.addEventListener('toggle', (e) => {
    if (e.target.matches?.('details.menu') && e.target.open) document.querySelectorAll('details.menu[open]').forEach((m) => { if (m !== e.target) m.removeAttribute('open'); });
  }, true);

  // ======================================================================
  // Board layouts (2026-11-24 redesign). queues.json "layout" per tab:
  //   startNext = Helpdesk: one Start next ticket button for your pod
  //   people    = Senior Help Desk: a column per person, by who it's assigned to
  //   mineAll   = Client Engineers: my tickets (with scheduling), everyone's below
  //   onsite    = Onsite: on-site check-ins + quick actions, then the three lists
  // ======================================================================
  const shortText = (s, n = 48) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
  const assignedTo = (t, ids) => (t.assignees || [String(t.tech || '').toLowerCase(), ...String(t.resources || '').toLowerCase().split(/\s*,\s*/)]).some((a) => ids.includes(a));
  const podDot = (t) => (t.podCode ? `<span class="pod-dot pod-${t.podCode}" title="${esc(t.pod)} pod"></span>` : '');
  const dueChip = (t) => (t.minsToResolve != null || t.sla?.paused ? dueCell(t) : `<span class="hint">${days(t.ageDays)}</span>`);
  const schedChip = (t) => {
    if (!t.scheduleKnown) return '';
    if (t.nextSchedule) { const d = new Date(t.nextSchedule.start); return `<span class="sched ok" title="On the calendar${t.nextSchedule.member ? ` for ${esc(t.nextSchedule.member)}` : ''}">📅 ${esc(d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' }))} ${esc(d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</span>`; }
    return `<button type="button" class="sched need" data-sched="${t.id}" title="Not on anyone’s calendar: schedule it">${isPhone() ? 'Schedule' : 'Not Scheduled · Schedule'}</button>`;
  };
  // One ticket row, used by every board layout (works on a phone too).
  const tRow = (t, opts = {}) => {
    const due = `<span class="tr-due">${opts.sched ? schedChip(t) : ''}${opts.noDue ? '' : dueChip(t)}</span>`;
    const meta = esc([t.company, opts.board ? t.board : null, t.status, opts.noAssignee ? null : (t.resources || t.tech || 'Unassigned')].filter(Boolean).join(' · '));
    const phone = isPhone(); // phones: due time on the second line so the title gets the full width
    return `<li class="tr${slaRow(t) ? ' ' + slaRow(t) : ''}${state.openId === t.id ? ' selected' : ''}" tabindex="0" data-id="${t.id}">
      <div class="tr-1">${podDot(t)}<span class="t-num">${t.id}</span><span class="tr-sum">${esc(t.summary)}</span>${phone ? '' : due}</div>
      ${phone ? `<div class="tr-2 m-2"><span class="m-meta">${meta}</span>${due}</div>` : `<div class="tr-2">${meta}</div>`}</li>`;
  };
  function bindBoard(el) {
    el.querySelectorAll('li.tr[data-id]').forEach((li) => {
      // Helpdesk board: opening a ticket turns on "Working on this" (Della, 2026-11-25).
      const go = () => openTicket(Number(li.dataset.id), { autoPin: qConf().layout === 'startNext' });
      li.addEventListener('click', (e) => { if (e.target.closest('[data-sched]')) return; go(); });
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) go(); });
    });
    el.querySelectorAll('[data-sched]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openSchedule(Number(b.dataset.sched)); }));
    bindTips(el);
  }
  let listOpen = false; // "All open tickets" fold under Helpdesk / Senior

  function renderBoard(rowsAllPods) {
    const layout = qConf().layout;
    const el = $('board');
    el.style.order = layout === 'onsite' ? -2 : 0;
    if (layout === 'startNext') return renderStartNext(el, rowsAllPods);
    if (layout === 'people') return renderPeople(el, rowsAllPods);
    if (layout === 'mineAll') return renderMineAll(el, rowsAllPods);
    if (layout === 'onsite') return renderOnsiteBoard(el);
    el.innerHTML = '';
  }

  // ---------- Helpdesk: Start next ticket ----------
  function helpdeskQueue(rows) {
    const pods = state.data.pods || [];
    const myPod = state.data.me?.pod || '';
    // '*' = All pods (chosen on purpose); '' = my pod by default.
    // Section 7: the pod you're viewing (Preferences › Helpdesk default, All Pods unless you chose one).
    const pod = !state.pod || state.pod === '*' ? '' : state.pod;
    // Not up next: anything someone has marked "Working on this" (Helpdesk or onsite), even before ConnectWise shows In Progress.
    const working = new Set([...(presenceData?.helpdesk || []).map((p) => p.current?.id), ...(onsiteData?.people || []).map((p) => p.current?.id)].filter(Boolean).map(Number));
    // Skipped tickets leave only my queue for this session; their status, assignments and history stay.
    const skipped = skipSet();
    const next = rows.filter((t) => t.nextUp && !working.has(Number(t.id)) && !skipped.has(Number(t.id)));
    const urgent = (t) => t.minsToResolve != null && !t.sla?.paused && t.minsToResolve <= 60; // due within the hour or past due
    let mine = pod ? next.filter((t) => t.pod === pod) : next;
    const fromOthers = pod ? next.filter((t) => t.pod !== pod && urgent(t)) : [];
    let fallback = false;
    // Nothing for your pod? You get every other pod's tickets.
    if (pod && !mine.length) { mine = next.filter((t) => t.pod !== pod); fallback = true; }
    const queue = [...new Map([...mine, ...fromOthers].map((t) => [t.id, t])).values()].sort(byDue);
    return { pod, pods, myPod, queue, fromOthers: fallback ? [] : fromOthers, fallback, total: next.length };
  }
  // Skip (section 7): per technician, for the current queue session (this browser tab).
  const SKIP_KEY = () => `dispatch.skip.${meId() || 'me'}`;
  function skipSet() { try { return new Set(JSON.parse(sessionStorage.getItem(SKIP_KEY()) || '[]')); } catch { return new Set(); } }
  function skipTicket(id) { const s = skipSet(); s.add(Number(id)); try { sessionStorage.setItem(SKIP_KEY(), JSON.stringify([...s].slice(-200))); } catch { /* private mode */ } }
  // Worked on Today: other technicians' saved time, notes or Working on This today (Helpdesk day).
  const todayCache = new Map();
  async function workedToday(id) {
    const hit = todayCache.get(id);
    if (hit && Date.now() - hit.at < 30000) return hit.d;
    const d = await api(`/tickets/${id}/today`);
    todayCache.set(id, { at: Date.now(), d });
    return d;
  }
  const KIND = { time: 'saved time', note: 'saved a note', working: 'started working' };
  function workedTodayHtml(d) {
    if (!d?.people?.length) return '';
    return `<div class="wtd" role="note"><b>Worked on Today</b> ${d.people.map((p) => `<span class="wtd-p">${esc(firstLast(p.name))} · ${esc(KIND[p.kind] || p.kind)} ${esc(tmS(p.at))}</span>`).join('')}
      <button type="button" class="link-btn wtd-view" data-wtd="${d.ticketId}">View Activity</button></div>`;
  }
  function bindWorkedToday(root) {
    root.querySelectorAll('[data-wtd]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); state.wantActivity = true; openTicket(Number(b.dataset.wtd), { full: true }); }));
  }
  function renderStartNext(el, rows) {
    const q = helpdeskQueue(rows);
    const list = q.queue;
    const top = list[0];
    const sel = !state.pod ? '*' : state.pod;
    const podBtns = [{ name: '*', label: 'All Pods' }, ...q.pods.map((p) => ({ name: p.name, label: p.name, code: p.code }))]
      .map((p) => `<button type="button" data-p="${esc(p.name)}" aria-pressed="${sel === p.name}">${p.code ? `<span class="dot pod-${p.code}"></span>` : ''}${esc(p.label)}${p.name && p.name === q.myPod ? '<span class="pod-mine"> (Mine)</span>' : ''}</button>`).join('');
    el.innerHTML = `
      <section class="card next-hero">
        <header class="nh-head">
          <div class="seg nh-pods" role="group" aria-label="Pod">${podBtns}</div>
          <span class="hint">${q.fallback ? `Nothing left for ${esc(q.pod)} · showing the other pods’ tickets` : `${fmt(q.queue.length)} waiting${q.pod ? ` for ${esc(q.pod)}` : ''}${q.fromOthers.length ? ` · ${fmt(q.fromOthers.length)} due soon from other pods` : ''}`}</span>
        </header>
        ${top ? `
        <div class="nh-ticket" data-open="${top.id}" tabindex="0" title="Open without starting">
          <div class="nh-row"><div class="nh-label">Up Next${top.pod && top.pod !== q.pod ? ` · From ${esc(top.pod)} Pod` : ''}</div><button type="button" class="nh-skip" id="nhSkip" data-id="${top.id}" title="Skip this one for now. It stays available to everyone else.">Skip</button></div>
          <div class="nh-title">${podDot(top)}<span class="t-num">${top.id}</span>${esc(top.summary)}</div>
          <div class="nh-meta">${esc([top.company, top.contact, top.status].filter(Boolean).join(' · '))}</div>
          <div class="nh-due">${dueChip(top)}</div>
          <div class="nh-today" id="nhToday"></div>
        </div>
        <div class="nh-actions">
          <button type="button" class="btn nh-start" id="nhStart" data-id="${top.id}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4l10 6-10 6z" fill="currentColor"/></svg>Start Next Ticket</button>
        </div>
        <details class="nh-queue"${lsGet('nhQueueOpen') === '1' ? ' open' : ''}><summary>Queue (${fmt(list.length)})</summary><ul class="tlist">${list.slice(0, 15).map((t) => tRow(t)).join('')}</ul></details>`
        : `<div class="nh-empty">No more tickets in this queue</div><div class="nh-actions"><button type="button" class="btn nh-start" disabled>Start Next Ticket</button></div>`}
      </section>`;
    el.querySelectorAll('.nh-pods button').forEach((b) => b.addEventListener('click', () => { state.pod = b.dataset.p; renderAll(); })); // temporary
    $('nhSkip')?.addEventListener('click', (e) => { e.stopPropagation(); skipTicket(e.currentTarget.dataset.id); renderAll(); });
    if (top) workedToday(top.id).then((d) => { const box = $('nhToday'); if (box && $('nhStart')?.dataset.id === String(top.id)) { box.innerHTML = workedTodayHtml(d); bindWorkedToday(box); } }).catch(() => {});
    el.querySelector('.nh-queue')?.addEventListener('toggle', (e) => lsSet('nhQueueOpen', e.target.open ? '1' : '0'));
    el.querySelector('[data-open]')?.addEventListener('click', (e) => openTicket(Number(e.currentTarget.dataset.open)));
    $('nhStart')?.addEventListener('click', (e) => startTicket(Number(e.currentTarget.dataset.id), e.currentTarget));
    bindBoard(el);
  }
  // Start = assign it to me, set it to In Progress (so it leaves everyone's Start next), and open it.
  // The ticket stays in the queue until ConnectWise confirms both steps; a half-done start is
  // reported as such and the ticket is NOT marked as yours in the Checked in strip.
  async function startTicket(id, btn) {
    if (btn?.dataset.busy) return;
    const label = btn?.lastChild?.textContent;
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.lastChild.textContent = 'Starting…'; }
    const row = (state.data?.tickets || []).find((x) => x.id === id);
    const r = await takeTicket(id);
    if (btn) { delete btn.dataset.busy; btn.disabled = false; btn.lastChild.textContent = label; }
    if (r.ok) {
      if (row) { row.nextUp = false; renderBoard(scoped({ allPods: true })); }
      toast(`#${id} is yours${r.length ? ` · ${r.join(' · ')}` : ''}`);
      // It becomes your "Working on this" ticket (checks you in to the Helpdesk if you weren't) — Della, 2026-11-25.
      await setHdCurrent(row || { id }).catch(() => {});
      load(true);
      openTicket(id);
    } else if (r.partial) {
      load(true);
      openTicket(id); // it's assigned to you; finish the status there
    } else load(true);
  }
  // Working on This (section 3): assign me (reusing an existing assignment), set In Progress, and make it
  // my one active ticket. The previous active ticket is turned off only after this succeeds.
  // Returns the list of what changed, with .ok (every step worked) and .partial (some did).
  async function takeTicket(id) {
    const done = [];
    let res;
    try {
      res = await api('/work', { method: 'POST', body: { action: 'start', ticketId: Number(id) } });
      if (res.previous?.ticketId) done.prev = res.previous.ticketId;
      setMyWorking(res.working || null);
    }
    catch (err) {
      if (err.code === 'taken') toast(`${err.message} It stays with them.`, true);
      else toast(`Couldn’t start #${id}: ${err.message}`, true);
      return Object.assign(done, { ok: false, partial: false });
    }
    for (const st of res.steps || []) if (st.ok && !st.skipped) done.push(st.step === 'assign' ? 'assigned to you' : res.status || 'In Progress');
    if (!res.ok) {
      const bad = (res.steps || []).find((x) => !x.ok);
      toast(res.partial ? `#${id} is assigned to you, but ${bad?.step === 'status' ? 'the status didn’t change' : 'a step failed'}: ${bad?.error || 'unknown error'}. Set it in the ticket.` : `Couldn’t start #${id}: ${bad?.error || 'unknown error'}`, true);
    }
    return Object.assign(done, { ok: !!res.ok, partial: !!res.partial });
  }

  // ---------- Senior Help Desk: one column per person ----------
  function renderPeople(el, rows) {
    const people = (state.data.seniorPeople || qConf().people || []).filter((p) => p.name);
    const ids = (p) => (p.ids || []).map((x) => String(x).toLowerCase());
    const taken = new Set();
    const cols = people.map((p) => { const list = rows.filter((t) => assignedTo(t, ids(p))).sort(byDue); list.forEach((t) => taken.add(t.id)); return { ...p, list }; });
    const rest = rows.filter((t) => !taken.has(t.id)).sort(byDue);
    const me = meId();
    el.innerHTML = `
      <div class="people-cols" style="--n:${Math.max(1, cols.length)}">${cols.map((c) => `
        <section class="card pcol${ids(c).includes(me) ? ' me' : ''}">
          <header><h2>${esc(c.name)}</h2><span class="count-pill">${fmt(c.list.length)}</span>${c.list.filter(FLAGS.pastDue.test).length ? `<span class="v-n warn">${fmt(c.list.filter(FLAGS.pastDue.test).length)} past due</span>` : ''}</header>
          <ul class="tlist">${c.list.map((t) => tRow(t, { noAssignee: true })).join('') || '<li class="empty">No open tickets.</li>'}</ul>
        </section>`).join('')}
      </div>
      ${rest.length ? `<details class="card pcol-rest"${lsGet('peopleRestOpen') === '1' ? ' open' : ''}><summary><b>Other Tickets on This Board</b> <span class="pcol-rest-sub">Assigned to someone else or no one</span> <span class="count-pill">${fmt(rest.length)}</span>${rest.filter(FLAGS.pastDue.test).length ? ` <span class="v-n warn">${fmt(rest.filter(FLAGS.pastDue.test).length)} past due</span>` : ''}</summary><ul class="tlist">${rest.map((t) => tRow(t)).join('')}</ul></details>` : ''}`;
    el.querySelector('.pcol-rest')?.addEventListener('toggle', (e) => lsSet('peopleRestOpen', e.target.open ? '1' : '0'));
    bindBoard(el);
  }

  // ---------- Client Engineers: mine first, then everyone's; keep everything scheduled ----------
  // ---------- Client Engineers: My day ----------
  // Built around the engineer's calendar: what's next, today's plan, and the tickets that need a
  // slot. When something urgent comes up, Push back moves a calendar entry to later.
  let mdDay = 0; // 0 = today, 1 = next work day, ...
  let mdOpen = '';
  const mdDays = () => { const out = [dayStart(new Date())]; let d = new Date(out[0]); while (out.length < 5) { d = addDays(d, 1); if (d.getDay() !== 0 && d.getDay() !== 6) out.push(new Date(d)); } return out; };
  const tm2 = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const mdDone = new Set(), mdShown = new Set(), mdBooked = [];
  const slotLabel = (d) => { const t0 = dayStart(new Date()).getTime(), dd = dayStart(d).getTime(); const day = dd === t0 ? 'Today' : dd === dayStart(addDays(new Date(), 1)).getTime() ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' }); return `${day} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; };
  // First gap long enough in my work hours, after what's already on my calendar that day.
  function nextOpenSlot(lenMs, busy) {
    const w = workSched();
    if (!w || w.tz !== myTz()) return null; // not set, or another zone: the scheduler works it out on the server
    const wd = myWorkday(), step = 15 * 60000;
    let d = dayStart(new Date());
    for (let i = 0; i < 21; i++, d = addDays(d, 1)) {
      const day = w.days[d.getDay()]; // each day's own hours
      if (!day) continue;
      const ws = d.getTime() + hm2min(day[0]) * 60000, we = d.getTime() + hm2min(day[1]) * 60000;
      let t = Math.max(ws, Math.ceil((Date.now() + 10 * 60000) / step) * step);
      for (const b of busy.filter((x) => x.e > ws && x.s < we).sort((a, c) => a.s - c.s)) {
        if (t + lenMs <= b.s) break;
        if (b.e > t) t = Math.ceil(b.e / step) * step;
      }
      if (t + lenMs <= we) return new Date(t);
    }
    return null;
  }
  function renderMineAll(el, rows) {
    const me = meId();
    const mine = rows.filter((t) => me && assignedTo(t, [me]));
    const myEntries = (t) => (t.schedules || (t.nextSchedule ? [t.nextSchedule] : [])).filter((e) => !e.member || String(e.member).toLowerCase() === me);
    const days = mdDays();
    if (mdDay >= days.length) mdDay = 0;
    const dayOf = (iso) => dayStart(new Date(iso)).getTime();
    // Every calendar slot of mine on this board, earliest first.
    const slots = [];
    mine.forEach((t) => myEntries(t).forEach((e) => slots.push({ t, e })));
    slots.sort((a, b) => new Date(a.e.start) - new Date(b.e.start));
    const onDay = (d) => slots.filter((x) => dayOf(x.e.start) === d.getTime());
    const now = Date.now();
    const today = onDay(days[0]);
    // Was on my calendar in the last 2 weeks, never got done, and nothing new is booked: needs a new time.
    const missed = mine.filter((t) => t.pastSchedule && (!t.pastSchedule.member || String(t.pastSchedule.member).toLowerCase() === me) && !myEntries(t).length)
      .sort((a, b) => new Date(b.pastSchedule.start) - new Date(a.pastSchedule.start));
    const missedIds = new Set(missed.map((t) => t.id));
    const unsched = mine.filter((t) => t.scheduleKnown && !myEntries(t).length && !missedIds.has(t.id));
    const pastDue = mine.filter((t) => t.minsToResolve != null && t.minsToResolve < 0 && !t.sla?.paused);
    const unassigned = rows.filter((t) => !(t.assignees || []).filter(Boolean).length && !t.tech && !t.resources);
    // Next up: the current/next slot today, else the most urgent ticket without a slot.
    const cur = today.find((x) => new Date(x.e.end || x.e.start).getTime() > now);
    const urgent = [...pastDue, ...missed, ...unsched].sort(byDue)[0];
    // To schedule: missed slots, then past due, then not scheduled (2 cards at a time, below).
    const needQ = []; const seenQ = new Set();
    [...missed, ...pastDue.filter((t) => !myEntries(t).length).sort(byDue), ...[...unsched].sort(byDue)].forEach((t) => { if (!seenQ.has(t.id) && !mdDone.has(t.id)) { seenQ.add(t.id); needQ.push(t); } });
    const next = cur || (!needQ.length && urgent ? { t: urgent, e: null } : null);
    const sel = onDay(days[mdDay]);
    const dayName = (d, i) => (i === 0 ? 'Today' : dayOf(d) === dayStart(addDays(new Date(), 1)).getTime() ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short' }));
    const slotTime = (e) => `${tm2(e.start)}${e.end ? '–' + tm2(e.end) : ''}`;
    const pushBtn = (t, e) => (e?.id != null ? `<button type="button" class="btn ghost sm md-push" data-push="${t.id}" data-entry="${e.id}" data-start="${esc(e.start)}" data-end="${esc(e.end || '')}" title="Move this to later">Push Back</button>` : '');
    const flag = (key, label, list, cls) => (list.length ? `<button type="button" class="md-flag ${cls}" data-flag="${key}" aria-expanded="${mdOpen === key}">${label} <b>${fmt(list.length)}</b></button>` : '');
    const flagList = { unsched, pastDue, unassigned }[mdOpen] || [];
    el.innerHTML = `
      <section class="card myday">
        <header class="md-head">
          <div><h2>My Day</h2><p class="hint">${!me ? 'Sign in with your ConnectWise email to see your tickets.' : `${fmt(mine.length)} ticket${mine.length === 1 ? '' : 's'} on ${esc(qConf().name || 'this board')} · ${fmt(today.length)} on today’s calendar`}</p></div>
          <div class="seg md-days" role="group" aria-label="Day">${days.map((d, i) => `<button type="button" data-day="${i}" aria-pressed="${i === mdDay}">${dayName(d, i)}<small>${fmt(onDay(d).length)}</small></button>`).join('')}</div>
        </header>
        ${mdDay === 0 ? (next ? `
        <div class="md-next${next.e && new Date(next.e.start).getTime() <= now ? ' now' : ''}">
          <div class="md-next-when">${next.e ? `${new Date(next.e.start).getTime() <= now ? '<b>Now</b> · ' : '<b>Next</b> · '}${esc(slotTime(next.e))}` : `<b>Work Next</b> · ${next.t.minsToResolve != null && next.t.minsToResolve < 0 ? '<span class="due-text-past">past due</span>' : missedIds.has(next.t.id) ? `was on your calendar ${esc(new Date(next.t.pastSchedule.start).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' }))}` : 'not on your calendar yet'}`}</div>
          <div class="md-next-t" data-open="${next.t.id}" tabindex="0">${podDot(next.t)}<span class="t-num">${next.t.id}</span><span>${esc(next.t.summary)}</span></div>
          <div class="hint">${esc([next.t.company, next.t.contact, next.t.status].filter(Boolean).join(' · '))}</div>
          <div class="md-next-act"><button type="button" class="btn" data-open="${next.t.id}">Open Ticket</button>${next.e ? pushBtn(next.t, next.e) : missedIds.has(next.t.id) && next.t.pastSchedule.id != null ? `<button type="button" class="btn ghost md-resched" data-push="${next.t.id}" data-entry="${next.t.pastSchedule.id}" data-start="${esc(next.t.pastSchedule.start)}" data-end="${esc(next.t.pastSchedule.end || '')}" data-resched="1">Reschedule</button>` : `<button type="button" class="btn ghost" data-sched="${next.t.id}">Schedule It</button>`}</div>
        </div>` : `<div class="md-empty">${needQ.length ? 'Nothing on your calendar yet today. Pick times for the tickets below.' : 'Nothing on your calendar today and nothing waiting. 🎉'}</div>`) : ''}
        <ol class="md-agenda">${sel.length ? sel.map((x) => `<li class="md-slot${new Date(x.e.end || x.e.start).getTime() < now ? ' past' : ''}${next?.e && x.e.id === next.e.id ? ' cur' : ''}">
            <span class="md-time">${esc(tm2(x.e.start))}${x.e.end ? `<small>${esc(tm2(x.e.end))}</small>` : ''}</span>
            <div class="md-tk" data-open="${x.t.id}" tabindex="0"><div class="tr-1">${podDot(x.t)}<span class="t-num">${x.t.id}</span><span class="tr-sum">${esc(x.t.summary)}</span></div><div class="tr-2">${esc([x.t.company, x.t.status].filter(Boolean).join(' · '))}</div></div>
            ${pushBtn(x.t, x.e)}</li>`).join('') : `${mdDay === 0 && !next ? '' : `<li class="md-none">${mdDay === 0 ? 'Nothing else on your calendar today.' : 'Nothing on your calendar this day.'}</li>`}`}</ol>
        ${me && needQ.length ? `<div class="ns" id="nsBox">
          <div class="ns-h"><span class="md-missed-ic" aria-hidden="true">↺</span><b>Needs Scheduling</b><span class="count-pill">${fmt(needQ.length)}</span><span class="hint">${needQ.length > 2 ? `showing 2 · ${fmt(needQ.length - 2)} more after these` : 'put them on your calendar'}</span></div>
          ${needQ.slice(0, 2).map((t) => { const e = missedIds.has(t.id) ? t.pastSchedule : null; const len = e?.end ? new Date(e.end) - new Date(e.start) : 3600000; const slot = nextOpenSlot(len, slots.map((x) => ({ s: +new Date(x.e.start), e: x.e.end ? +new Date(x.e.end) : +new Date(x.e.start) + 3600000 })).concat(mdBooked)); const isNew = mdShown.size && !mdShown.has(t.id);
            const why = e ? `Missed · was ${new Date(e.start).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' })} ${tm2(e.start)}` : t.minsToResolve != null && t.minsToResolve < 0 ? 'Past due' : 'Not on your calendar';
            return `<div class="ns-card${isNew ? ' ns-in' : ''}" data-ns="${t.id}">
              <div class="ns-why ${e ? 'missed' : t.minsToResolve < 0 ? 'late' : ''}">${esc(why)}</div>
              <div class="md-tk" data-open="${t.id}" tabindex="0"><div class="tr-1">${podDot(t)}<span class="t-num">${t.id}</span><span class="tr-sum">${esc(t.summary)}</span></div><div class="tr-2">${esc([t.company, t.status].filter(Boolean).join(' · '))}</div></div>
              <div class="ns-btns">${slot ? `<button type="button" class="btn primary ns-go" data-nsgo="${t.id}" data-at="${slot.getTime()}" data-len="${len}"${e?.id != null ? ` data-entry="${e.id}"` : ''}>Next Open · ${esc(slotLabel(slot))} ${esc(tzName())}</button>` : !workSched() ? `<button type="button" class="btn primary" data-sethours="1">Work Schedule Not Set</button>` : `<button type="button" class="btn primary" data-sched="${t.id}">Find Next Open</button>`}
                ${e?.id != null ? `<button type="button" class="btn ghost" data-push="${t.id}" data-entry="${e.id}" data-start="${esc(e.start)}" data-end="${esc(e.end || '')}" data-resched="1">Other Time</button>` : `<button type="button" class="btn ghost" data-sched="${t.id}">Other Time</button>`}</div>
            </div>`; }).join('')}
        </div>` : ''}
        ${mdDay === 0 && today.filter((x) => new Date(x.e.start).getTime() > now).length > 1 ? `<div class="md-came"><span class="hint">Something came up?</span><button type="button" class="link-btn" id="mdPushRest">Push the rest of today to ${esc(dayName(days[1], 1))}</button></div>` : ''}
        ${me && (unsched.length || pastDue.length || unassigned.length) ? `<div class="md-flags">${flag('unsched', 'Not Scheduled', unsched, 'warn')}${flag('pastDue', 'Past Due', pastDue, 'bad')}${flag('unassigned', 'Nobody assigned', unassigned, '')}</div>` : ''}
        ${mdOpen && flagList.length ? `<ul class="tlist md-flaglist">${flagList.sort(byDue).map((t) => tRow(t, { sched: mdOpen !== 'unassigned', noAssignee: mdOpen !== 'unassigned' })).join('')}</ul>` : ''}
      </section>`;
    el.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { mdDay = Number(b.dataset.day); renderMineAll(el, rows); }));
    el.querySelectorAll('[data-sethours]').forEach((b) => b.addEventListener('click', () => { openSettings('work'); setTimeout(() => $('setWork')?.scrollIntoView({ block: 'center' }), 50); }));
    needQ.slice(0, 2).forEach((t) => mdShown.add(t.id));
    el.querySelectorAll('[data-nsgo]').forEach((b) => b.addEventListener('click', async (ev) => {
      ev.stopPropagation(); b.disabled = true;
      const id = Number(b.dataset.nsgo), start = new Date(Number(b.dataset.at)), end = new Date(start.getTime() + Number(b.dataset.len));
      try {
        if (b.dataset.entry) await moveSlot(id, b.dataset.entry, start.toISOString(), end.toISOString());
        else { const r = await scheduleApi(`/tickets/${id}/schedule`, { start: start.toISOString(), end: end.toISOString() }); b.dataset.replaced = r?.replaced || ''; }
      } catch (err) { toast(err.message, true); b.disabled = false; return; }
      toast(`#${id} on your calendar ${slotLabel(start)}${b.dataset.replaced ? ' · old time removed' : ''}`);
      mdBooked.push({ s: start.getTime(), e: end.getTime() });
      // Slide this one away; the next one pops in.
      const card = b.closest('.ns-card');
      card.style.height = card.offsetHeight + 'px'; void card.offsetHeight;
      card.classList.add('ns-out');
      setTimeout(() => { mdDone.add(id); renderMineAll(el, rows); setTimeout(() => load(true), 900); }, 380);
    }));
    el.querySelectorAll('[data-flag]').forEach((b) => b.addEventListener('click', () => { mdOpen = mdOpen === b.dataset.flag ? '' : b.dataset.flag; renderMineAll(el, rows); }));
    el.querySelectorAll('[data-open]').forEach((b) => {
      b.addEventListener('click', () => openTicket(Number(b.dataset.open)));
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter') openTicket(Number(b.dataset.open)); });
    });
    el.querySelectorAll('[data-push]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openPushMenu(b); }));
    $('mdPushRest')?.addEventListener('click', async () => {
      const rest = today.filter((x) => new Date(x.e.start).getTime() > now && x.e.id != null);
      const to = days[1];
      if (!confirm(`Move ${rest.length} calendar entr${rest.length === 1 ? 'y' : 'ies'} from later today to ${dayName(to, 1)}, same times?`)) return;
      let ok = 0;
      for (const x of rest) { try { await moveSlot(x.t.id, x.e.id, shiftToDay(x.e.start, to), shiftToDay(x.e.end || x.e.start, to, x.e.end ? 0 : 3600000)); ok++; } catch (err) { toast(err.message, true); } }
      if (ok) toast(`Moved ${ok} to ${dayName(to, 1)}`);
      load(true);
    });
    bindBoard(el);
    $('listToggleHint').textContent = unassigned.length ? `${fmt(unassigned.length)} nobody assigned` : '';
  }
  const shiftToDay = (iso, day, add = 0) => { const a = new Date(iso); const d = new Date(day); d.setHours(a.getHours(), a.getMinutes(), 0, 0); return new Date(d.getTime() + add).toISOString(); };
  // Scheduling: the server checks the tech's calendar (every board, meetings, projects, time off)
  // right before saving. A clash comes back as 409 with the entries; the tech decides.
  function askScheduleConflict(b) {
    return new Promise((resolve) => {
      const when = (c) => `${new Date(c.start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${tmS(new Date(c.start))}–${tmS(new Date(c.end))}`;
      openInfo('Already booked', `<p>${esc(b.error || 'That time is already booked.')}</p>
        <ul class="conflict-list">${(b.conflicts || []).map((c) => `<li><b>${esc(when(c))}</b> · ${esc(c.kind)}${c.ticketId ? ` #${c.ticketId}` : ''} ${esc(c.name || '')}</li>`).join('')}</ul>
        ${(b.warnings || []).map((w) => `<p class="hint">${esc(w)}</p>`).join('')}
        <div class="ws-leave"><button type="button" class="btn outline" id="cfBack">Pick Another Time</button><button type="button" class="btn primary" id="cfGo">Schedule Anyway</button></div>`);
      let done = false;
      const finish = (v) => { if (done) return; done = true; obs.disconnect(); closeInfo(); resolve(v); };
      $('cfBack').addEventListener('click', () => finish(false));
      $('cfGo').addEventListener('click', () => finish(true));
      const obs = new MutationObserver(() => { if ($('infoModal').hidden) finish(false); }); // closed with X / Esc
      obs.observe($('infoModal'), { attributes: true, attributeFilter: ['hidden'] });
    });
  }
  async function scheduleApi(path, body) {
    try { return await api(path, { method: 'POST', body }); }
    catch (err) {
      if (err.code !== 'schedule-conflict') throw err;
      if (!(await askScheduleConflict(err.body))) throw Object.assign(new Error('Not scheduled · pick another time'), { code: 'cancelled' });
      return api(path, { method: 'POST', body: { ...body, allowConflicts: true } });
    }
  }
  async function moveSlot(ticketId, entryId, start, end) {
    await scheduleApi(`/tickets/${ticketId}/resources/${entryId}/move`, { start, end });
  }
  // Push back menu: +1 hour, later today, next work day, or pick a time.
  function openPushMenu(btn) {
    document.getElementById('pushPop')?.remove();
    const s0 = new Date(btn.dataset.start), e0 = btn.dataset.end ? new Date(btn.dataset.end) : new Date(s0.getTime() + 3600000);
    const len = e0 - s0;
    const nextWork = (() => { let d = addDays(dayStart(new Date()), 1); while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1); return d; })();
    const resched = btn.dataset.resched === '1'; // a past slot: offer times from now on
    const nextHour = (() => { const d = new Date(); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1); return d; })();
    const opts = resched ? [
      ...(nextHour.getHours() < 17 && nextHour.getDay() % 6 !== 0 ? [['Later today', nextHour]] : []),
      [`${nextWork.toLocaleDateString([], { weekday: 'long' })}, same time`, new Date(shiftToDay(s0.toISOString(), nextWork))],
      [`${nextWork.toLocaleDateString([], { weekday: 'long' })} morning (8:00)`, (() => { const d = new Date(nextWork); d.setHours(8, 0, 0, 0); return d; })()],
      [`${addDays(nextWork, 1).toLocaleDateString([], { weekday: 'long' })}, same time`, new Date(shiftToDay(s0.toISOString(), (() => { let d = addDays(nextWork, 1); while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1); return d; })()))],
    ] : [
      ['+1 hour', new Date(s0.getTime() + 3600000)],
      ['+2 hours', new Date(s0.getTime() + 7200000)],
      [`${nextWork.toLocaleDateString([], { weekday: 'long' })}, same time`, new Date(shiftToDay(s0.toISOString(), nextWork))],
      [`${nextWork.toLocaleDateString([], { weekday: 'long' })} morning (8:00)`, (() => { const d = new Date(nextWork); d.setHours(8, 0, 0, 0); return d; })()],
    ];
    const pickDefault = resched ? new Date(shiftToDay(s0.toISOString(), nextWork)) : s0;
    const pop = document.createElement('div');
    pop.id = 'pushPop'; pop.className = 'push-pop'; pop.setAttribute('role', 'menu');
    pop.innerHTML = `<div class="pp-title">${resched ? 'Reschedule' : 'Push'} #${esc(btn.dataset.push)}${resched ? ' to…' : ' back to…'}</div>${opts.map(([l, d], i) => `<button type="button" role="menuitem" data-i="${i}">${esc(l)}<small>${esc(d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}</small></button>`).join('')}
      <label class="pp-pick">Pick a Time<input type="datetime-local" id="ppWhen" value="${esc(localDate(pickDefault))}T${esc(hhmm(pickDefault))}"></label><button type="button" class="btn sm" id="ppGo">Move</button>`;
    document.querySelector('.viz-root').appendChild(pop);
    const r = btn.getBoundingClientRect();
    if (window.innerWidth > 760) { pop.style.top = `${Math.min(r.bottom + 6, window.innerHeight - pop.offsetHeight - 10)}px`; pop.style.left = `${Math.max(10, Math.min(r.right - pop.offsetWidth, window.innerWidth - pop.offsetWidth - 10))}px`; }
    else pop.classList.add('pp-sheet'); // not .sheet: that's the slide-up panel style
    const go = async (d) => {
      pop.remove();
      try { await moveSlot(btn.dataset.push, btn.dataset.entry, d.toISOString(), new Date(d.getTime() + len).toISOString()); toast(`#${btn.dataset.push} moved to ${d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`); load(true); }
      catch (err) { toast(err.message, true); }
    };
    pop.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => go(opts[Number(b.dataset.i)][1])));
    $('ppGo').addEventListener('click', () => { const v = new Date($('ppWhen').value); if (isNaN(v)) { toast('Pick a day and time', true); return; } go(v); });
    setTimeout(() => document.addEventListener('pointerdown', function off(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('pointerdown', off); } }), 0);
  }


  // ---------- Onsite: who's on site, quick actions ----------
  let onsiteData = null, onsiteLoading = false;
  // Until the database is connected the server can forget check-ins (each server copy keeps
  // its own), so my check-in is also kept on this device and sent again when the server lost it.
  const OS_KEY = 'dispatch.onsiteMe', OS_STALE = 16 * 3600000;
  const osTickets = new Map(); // ticket id -> { summary, company } from search results
  // My own check-in as this device last knew it (on or off), and the "on" one if it's current.
  function localRec() { try { return JSON.parse(localStorage.getItem(OS_KEY) || 'null'); } catch { return null; } }
  function localMe() {
    const r = localRec();
    return r?.on && Date.now() - new Date(r.updated || r.since).getTime() < OS_STALE ? r : null;
  }
  function myEmail() { try { return meInfo?.email ? String(meInfo.email).toLowerCase() : ''; } catch { return ''; } }
  function myName() { try { return meInfo?.name || ''; } catch { return ''; } }
  // Turning off is kept as { on: false } (not removed) so an older "on" from the server can't switch it back on.
  function saveLocalMe(r) { try { localStorage.setItem(OS_KEY, JSON.stringify(r || { on: false, updated: new Date().toISOString() })); } catch { /* private mode */ } }
  // Server answer + my own check-in → what the board shows.
  // The newest version of my own check-in wins. Server copies can be behind (each one keeps its
  // own until the database is connected), so when this device is newer it shows its version and
  // sends it back to the server.
  const tsOf = (r) => new Date(r?.updated || r?.since || 0).getTime() || 0;
  const sameRec = (a, b) => !!a?.on === !!b?.on && (a?.current?.id || 0) === (b?.current?.id || 0) && (a?.site?.company || '') === (b?.site?.company || '') && (a?.enRoute?.company || '') === (b?.enRoute?.company || '') && (a?.tickets || []).length === (b?.tickets || []).length;
  let pushing = false;
  async function pushLocal(rec) {
    if (pushing) return; pushing = true;
    try { await api('/onsite', { method: 'PUT', body: rec?.on ? { on: true, restore: rec } : { on: false } }); } catch { /* try again next refresh */ }
    pushing = false;
  }
  function mergeOnsite(d) {
    d = d || { people: [], me: null };
    const raw = localRec();
    const srv = d.me?.on ? d.me : null;
    const email = myEmail() || srv?.email || raw?.email || '';
    if (!raw) { if (srv) saveLocalMe(srv); return d; }
    if (srv && tsOf(srv) > tsOf(raw)) { saveLocalMe(srv); return d; } // server is newer (e.g. changed on another device)
    const mine = localMe();
    if (!sameRec(srv, mine)) pushLocal(mine || { on: false });
    const people = (d.people || []).filter((p) => p.email !== email);
    if (!mine) return { ...d, me: null, people };
    const me = { ...mine, email: email || mine.email };
    return { ...d, me, people: [me, ...people] };
  }
  async function loadOnsite(force) {
    if (onsiteLoading) return;
    onsiteLoading = true;
    let d = null;
    try { d = await api('/onsite'); } catch { d = null; }
    onsiteData = mergeOnsite(d || onsiteData);
    onsiteLoading = false;
    if (qConf().layout === 'onsite' && state.view === 'queue' && state.data) renderPageHead(qType());
    // Don't redraw under someone who is picking a ticket.
    const busy = os.view === 'pick' || document.activeElement?.id === 'ovFind';
    if (qConf().layout === 'onsite' && state.view === 'queue' && !busy) renderOnsiteBoard($('board'));
    renderOnsiteDrawerBtn();
  }
  // ---------- Onsite v2: one check-in per site (Della's mockup, 2026-11-25) ----------
  // At a site: every open ticket for that company (all boards); one is "Working on this".
  // Assign & start = take the next ticket at the same site. Choose next site → Assign & head
  // there = en route; I'm here = checked in at the new site. Tapping a title only opens it.
  const os = { view: 'site', mode: 'next', sel: null, q: '', siteCache: new Map(), searchRes: [] };
  const PIN = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 0 0-11 0c0 4.2 5.5 9.2 5.5 9.2z" fill="currentColor"/><circle cx="10" cy="8.3" r="2.1" fill="var(--surface-1)"/></svg>';
  const tmS2 = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // Older check-ins (before sites) become a visit at their ticket's company.
  function normVisit(r) {
    if (!r?.on) return r;
    if (!r.site && !r.enRoute && r.current?.company) return { ...r, site: { company: r.current.company, at: r.since } };
    return r;
  }
  const myVisit = () => normVisit(onsiteData?.me?.on ? onsiteData.me : localMe());
  const isMineT = (t) => (t.assignees || []).includes(meId());
  const ownerOf = (t) => { const o = (t.assignees || []).filter((x) => x !== meId()); return o.length ? o.map(nameOf).join(', ') : ''; };
  const slimT = (t) => ({ id: Number(t.id), summary: String(t.summary || `Ticket #${t.id}`), company: String(t.company?.name || t.company || '') });
  async function loadSite(company, fresh) {
    if (!company) return [];
    const k = company.toLowerCase(), hit = os.siteCache.get(k);
    if (hit && !fresh && Date.now() - hit.at < 45000) return hit.tickets;
    const d = await api(`/company-tickets?company=${encodeURIComponent(company)}${fresh ? '&fresh=1' : ''}`);
    os.siteCache.set(k, { at: Date.now(), tickets: d.tickets || [] });
    return d.tickets || [];
  }
  // Save my visit on this device first (so it sticks), then on the server.
  async function saveVisit(rec, msg) {
    const at = rec?.site?.company || rec?.enRoute?.company; if (at) lsSet('lastSite', at); // where you were: drives Nearby suggestions
    saveLocalMe(rec && rec.on ? { ...rec, updated: new Date().toISOString() } : null);
    let d = null;
    try { d = await api('/onsite', { method: 'PUT', body: rec?.on ? { on: true, restore: localMe() } : { on: false } }); } catch { /* kept on this device */ }
    if (d?.me?.on && rec?.on) saveLocalMe(d.me);
    const email = myEmail() || String(rec?.email || '').toLowerCase();
    if (!rec?.on && d) d = { ...d, me: null, people: (d.people || []).filter((p) => p.email !== email) };
    onsiteData = mergeOnsite(d || { people: (onsiteData?.people || []).filter((p) => p.email !== email), me: null });
    if (msg) toast(msg);
    if (rec?.on) enterOnsiteMode(); else exitOnsiteMode();
    if (qConf().layout === 'onsite' && state.view === 'queue') { renderPageHead(qType()); renderOnsiteBoard($('board')); }
    renderOnsiteDrawerBtn(); if (!$('phPresence').hidden) loadPresence();
  }
  const newVisit = (company, ticket) => {
    const now = new Date().toISOString(), email = myEmail() || 'me';
    const t = ticket ? { ...slimT(ticket), at: now } : null;
    return { email, name: myName() || email, on: true, since: now, updated: now, site: { company, at: now }, enRoute: null, current: t, tickets: t ? [t] : [] };
  };
  const withCurrent = (v, ticket) => { const t = { ...slimT(ticket), at: new Date().toISOString() }; return { ...v, current: t, tickets: [t, ...(v.tickets || []).filter((x) => x.id !== t.id)].slice(0, 12) }; };
  // Assign & start (same site): assign me + In Progress, and make it my active ticket.
  async function assignAndStart(t) {
    const v = myVisit(); if (!v?.site) return;
    const done = await takeTicket(t.id);
    if (!done.ok && !done.partial) return; // nothing changed in ConnectWise: keep things as they were
    await saveVisit(withCurrent(v, t), `Working on #${t.id}${done.length ? ' · ' + done.join(' · ') : ''}`);
    loadSite(v.site.company, true).then(() => { if (qConf().layout === 'onsite') renderOnsiteBoard($('board')); }).catch(() => {});
    load(true);
  }
  // Active ticket at the site: the latest notes and a one-tap Add time (Della, 2026-11-25).
  const osDetail = new Map(); // id -> { at, t }
  function activePanel(id) {
    const hit = osDetail.get(id);
    if (!hit || Date.now() - hit.at > 60000) {
      if (!hit?.loading) { osDetail.set(id, { ...(hit || {}), loading: true, at: hit?.at || 0 }); api('/tickets/' + id).then((t) => { osDetail.set(id, { at: Date.now(), t }); if (qConf().layout === 'onsite' && os.view === 'site') renderOnsiteBoard($('board')); }).catch(() => osDetail.delete(id)); }
    }
    const t = hit?.t;
    const notes = t ? [...(t.notes || [])].sort((a, b) => new Date(b.created) - new Date(a.created)).slice(0, 2) : null;
    const kind = (n) => (n.time ? `Time · ${hrsMin(n.time.hours || 0)}` : n.resolution ? 'Resolution' : n.internal ? 'Internal' : 'Discussion');
    return `<div class="ov-active">
      ${t?.nextSteps?.text ? `<div class="ov-next"><span>Next step</span>${esc(shortText(t.nextSteps.text, 140))}</div>` : ''}
      <div class="ov-notes">${!notes ? '<div class="skeleton" style="height:54px"></div>' : notes.length ? notes.map((n) => `<div class="ov-note-i"><div class="ov-note-h"><b>${esc(nameOf(n.by) || n.by || '')}</b><span>${esc(kind(n))} · ${esc(ago(n.created))}</span></div><p>${esc(shortText(String(n.text || '').replace(/\s+/g, ' '), 170))}</p></div>`).join('') : '<p class="hint">No notes yet.</p>'}</div>
      <div class="ov-active-btns"><button type="button" class="btn primary" data-addtime="${id}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 6v4l2.6 1.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>Add time</button><button type="button" class="btn ghost" data-open="${id}">All Notes</button></div>
    </div>`;
  }
  // Opens the ticket with the time entry panel already up.
  async function quickTime(id) {
    await openTicket(id);
    const go = () => { const b = $('dNote'); if (b) { b.click(); return true; } return false; };
    if (!go()) { let n = 0; const iv = setInterval(() => { if (go() || ++n > 20) clearInterval(iv); }, 100); }
  }
  // ---------- Maps (Della, 2026-11-26): en route → open directions to the site, and count it as "I'm here". ----------
  // Addresses: src/company-sites.json (ConnectWise sites checked against Hudu). iPhone/iPad → Apple Maps,
  // everything else → Google Maps (Android opens the app; desktop opens the website).
  let companySites = null;
  async function loadCompanySites() {
    if (companySites) return companySites;
    const r = await fetch('company-sites.json', { cache: 'no-cache' });
    companySites = (await r.json()).sites || {};
    return companySites;
  }
  const isAppleDevice = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const mapsAppName = () => (isAppleDevice() ? 'Apple Maps' : 'Google Maps');
  const mapsUrl = (q) => (isAppleDevice() ? `https://maps.apple.com/?daddr=${encodeURIComponent(q)}&dirflg=d` : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}&travelmode=driving`);
  const MAPS_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5.5l5-2 5 2 5-2v11l-5 2-5-2-5 2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M7.5 3.5v11M12.5 5.5v11" stroke="currentColor" stroke-width="1.6"/></svg>';
  const coNorm = (x) => String(x || '').toLowerCase().replace(/&/g, ' and ').replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(inc|llc|pllc|pc|co|corp|corporation|company|the|ltd)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const coLoose = (n) => n.split(' ').map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' ');
  function sitesFor(company) {
    if (!companySites) return null;
    const n = coNorm(company); if (!n) return [];
    const names = Object.keys(companySites);
    const hit = names.find((k) => coNorm(k) === n) || names.find((k) => coLoose(coNorm(k)) === coLoose(n));
    if (hit) return companySites[hit];
    const pre = names.filter((k) => { const m = coNorm(k); return m.startsWith(n + ' ') || n.startsWith(m + ' '); });
    return pre.length === 1 ? companySites[pre[0]] : [];
  }
  // Section 14: hand off to the Maps app itself (phones) or a Maps tab (desktop) with a plain link: no
  // window.open, so pop-up blockers and installed-app windows can't swallow it. Copy Address is the fallback.
  function openMapsTo(q) {
    const enc = encodeURIComponent(q);
    const url = isPhone() && isAppleDevice() ? `maps://?daddr=${enc}&dirflg=d` : isPhone() && /Android/i.test(navigator.userAgent) ? `geo:0,0?q=${enc}` : mapsUrl(q);
    const a = document.createElement('a'); a.href = url; a.rel = 'noopener noreferrer';
    if (/^https:/.test(url)) a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
    toastAct(`Opening ${mapsAppName()}…`, 'Copy Address', () => navigator.clipboard?.writeText(q).then(() => toast('Address copied')).catch(() => toast(q)));
  }
  async function directionsTo(company) {
    let list = sitesFor(company);
    if (list == null) { try { await loadCompanySites(); } catch { /* search by name below */ } list = sitesFor(company) || []; }
    if (list.length > 1) {
      openInfo(`Directions to ${company}`, `<p class="hint">Which site? Opens ${esc(mapsAppName())}.</p>
        <div class="maps-pick">${list.map((x, i) => `<button type="button" class="btn outline maps-site" data-i="${i}"><b>${esc(x.site)}</b><span>${esc(x.address)}</span></button>`).join('')}</div>`);
      document.querySelectorAll('.maps-site').forEach((b) => b.addEventListener('click', () => { openMapsTo(list[Number(b.dataset.i)].address); closeInfo(); }));
      return;
    }
    openMapsTo(list[0]?.address || company);
    if (!list[0]) toast(`No address on file for ${company} — searched the name instead`);
  }
  // Section 14: Maps only gives directions. You check in with I'm here when you actually arrive
  // (Maps used to check you in too; that's gone, so a check-in time is never earlier than arrival).
  async function mapsAndArrive(v) {
    const company = v.enRoute?.company; if (!company) return;
    directionsTo(company);
  }
  async function arriveHere(v) {
    const r = v.enRoute; if (!r) return;
    const base = { ...v, enRoute: null, site: { company: r.company, at: new Date().toISOString() }, current: null };
    if (r.ticket) await takeTicket(r.ticket.id); // assigned already: this sets it In Progress
    await saveVisit(r.ticket ? withCurrent(base, r.ticket) : base, `Checked in at ${r.company}`);
  }
  // ---------- Visit dock (Della, 2026-11-25): while you're checked in, where you are + Next site / Check out stay
  // pinned at the bottom — above the phone bottom bar on the Onsite board, and above the ticket's own bar when a
  // ticket is open — so nobody has to scroll for them.
  function osDockHtml(v) {
    const out = '<button type="button" class="btn outline os-dock-out" data-osd="out">Check Out</button>';
    if (v.enRoute) return `<button type="button" class="os-dock-where" data-osd="menu" aria-haspopup="menu" title="I’m Here, another site or Maps"><span class="ov-dot route"></span><span class="os-dock-txt"><small>En route</small><b>${esc(v.enRoute.company)}</b></span></button>
      <div class="os-dock-btns"><button type="button" class="btn primary" data-osd="here">${PIN}I’m here</button>${out}</div>`;
    const since = v.site?.at || v.since, mins = (Date.now() - new Date(since).getTime()) / 60000;
    return `<button type="button" class="os-dock-where" data-osd="site" title="Show this site’s tickets"><span class="ov-dot on"></span><span class="os-dock-txt"><small>Onsite · ${esc(durS2(Math.max(0, mins)))}</small><b>${esc(v.site?.company || '')}</b></span></button>
      <div class="os-dock-btns"><button type="button" class="btn primary" data-osd="next">Next Site <span aria-hidden="true">→</span></button>${out}</div>`;
  }
  function bindOsDock(box, v) {
    box.querySelectorAll('[data-osd]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.osd;
      if (k === 'out') {
        // Two taps, so a stray tap at the bottom of the screen doesn't check you out.
        if (!b.dataset.armed) { b.dataset.armed = '1'; b.classList.add('armed'); b.textContent = 'Tap to confirm'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.classList.remove('armed'); b.textContent = 'Check Out'; } }, 3500); return; }
        const go = () => { os.view = 'site'; saveVisit(null, 'Checked out · see you tomorrow'); };
        if (state.openId) confirmLeave(() => { closeDrawer(); go(); }); else go();
        return;
      }
      if (k === 'here') { arriveHere(v); return; }
      if (k === 'menu') { siteMenu(v.enRoute.company, v); return; }
      const show = () => {
        os.view = k === 'next' ? 'pick' : 'site'; os.mode = 'next'; os.sel = null; os.q = '';
        const id = onsiteQueueId();
        if (state.view !== 'queue') setView('queue');
        if (id && state.queue !== id) setQueue(id); else renderOnsiteBoard($('board'));
        window.scrollTo({ top: 0 });
      };
      if (state.openId) confirmLeave(() => { closeDrawer(); show(); }); else show();
    }));
  }
  // Ticket open (side panel / full-screen panel; not the desktop workspace): dock between the ticket and its bottom bar.
  function renderOsDrawerDock() {
    const v = myVisit(), foot = $('dFoot');
    let box = $('dOsDock');
    const want = !!v?.on && !!state.openId && !!foot && !$('drawer').classList.contains('ws');
    if (!want) { box?.remove(); return; }
    if (!box) { box = document.createElement('div'); box.id = 'dOsDock'; box.className = 'os-dock in-drawer'; }
    if (box.nextElementSibling !== foot) foot.parentNode.insertBefore(box, foot);
    box.innerHTML = osDockHtml(v); bindOsDock(box, v);
  }
  // Onsite board during a visit (phones): fixed above the bottom bar, in .viz-root (fixed bars inside the board break).
  function renderOsBoardDock(v) {
    document.getElementById('osVisitDock')?.remove();
    document.body.classList.toggle('os-docked', !!v?.on && isPhone() && os.view !== 'pick');
    document.body.classList.toggle('os-docked-site', !!v?.on && !v.enRoute && isPhone() && os.view !== 'pick');
    if (!v?.on || !isPhone() || os.view === 'pick') return;
    const box = document.createElement('div'); box.id = 'osVisitDock'; box.className = 'os-dock on-board';
    box.innerHTML = osDockHtml(v); bindOsDock(box, v);
    (document.querySelector('.viz-root') || document.body).appendChild(box);
  }
  function renderOnsiteBoard(el) {
    if (!onsiteData) { el.innerHTML = '<section class="card" id="osFirst"></section>'; sectionState('osFirst', 'loading', { lines: 3, height: 26 }); loadOnsite(); return; }
    const v = myVisit();
    document.body.classList.toggle('os-picking', os.view === 'pick');
    // During a visit the screen is just the site (mockup); the all-tickets board shows when not checked in.
    document.body.classList.toggle('os-visit', !!v?.on || os.view === 'pick');
    if (!membersLoaded) loadMemberNames()?.then(() => { if (qConf().layout === 'onsite' && state.view === 'queue') renderOnsiteBoard($('board')); });
    if (os.view === 'pick') { renderOsBoardDock(null); return renderSitePicker(el, v); }
    const others = (onsiteData.people || []).filter((p) => p.email !== (v?.email || myEmail()));
    const team = others.length ? `<details class="ov-team"${v?.on ? '' : ' open'}><summary>Team onsite · ${fmt(others.length)}</summary><ul>${others.map((p) => { const r = normVisit(p); return `<li><span class="on-avatar">${esc((p.name || p.email).slice(0, 1).toUpperCase())}</span><div><b>${esc(p.name || p.email)}</b><span>${r.enRoute ? `En route to ${esc(r.enRoute.company)}` : r.site ? esc(r.site.company) : 'Checked in'}${r.current ? ` · <button type="button" class="link-btn" data-open="${r.current.id}">#${r.current.id}</button> ${esc(shortText(r.current.summary, 36))}` : ''}</span></div></li>`; }).join('')}</ul></details>` : '';
    if (!v?.on) {
      // Not checked in: the onsite ticket table (Della's mockup, 2026-11-25). Check in is in the page header.
      renderOsTable(el, team);
    } else if (v.enRoute) {
      const t = v.enRoute.ticket;
      el.innerHTML = `<section class="ov">
        <div class="ov-state"><span class="ov-dot route"></span>En route · since ${esc(tmS2(v.enRoute.at))}</div>
        <h1 class="ov-site"><button type="button" class="ov-site-btn" id="ovSiteMenu" aria-haspopup="menu">${esc(v.enRoute.company)}</button></h1>
        ${t ? `<div class="ov-list"><div class="ov-row" data-open="${t.id}"><div class="ov-t"><span class="ov-id">#${t.id}</span><b>${esc(t.summary)}</b></div><span class="ov-tag">Next up</span></div></div>` : ''}
        <button type="button" class="btn primary ov-big" id="ovHere">${PIN}I’m here</button>
        <button type="button" class="btn ov-big ov-sec" id="ovNext">Choose a Different Site <span aria-hidden="true">→</span></button>
        <button type="button" class="btn ov-big ov-sec ov-maps" id="ovMaps">${MAPS_ICON}Maps <small>${esc(mapsAppName())}</small></button>
        <button type="button" class="link-btn ov-out" id="ovOut">Check Out</button>
      </section>${team}`;
      $('ovHere').addEventListener('click', () => arriveHere(v));
      if (!companySites) loadCompanySites().catch(() => {});
      $('ovMaps').addEventListener('click', () => mapsAndArrive(v));
      $('ovSiteMenu').addEventListener('click', () => siteMenu(v.enRoute.company, v));
    } else {
      const company = v.site.company, cached = os.siteCache.get(company.toLowerCase());
      const list = cached?.tickets;
      const row = (t) => {
        const cur = v.current?.id === t.id, mine = isMineT(t), owner = ownerOf(t);
        const act = cur ? '<span class="ov-working">Working on this</span>'
          : !(t.assignees || []).length ? `<button type="button" class="btn ov-act" data-start="${t.id}">Assign &amp; Start</button>`
          : mine ? `<button type="button" class="btn ov-act" data-start="${t.id}">Start</button>`
          : '<span class="ov-chev" aria-hidden="true">›</span>';
        return `<div class="ov-row${cur ? ' cur' : ''}"><button type="button" class="ov-t" data-open="${t.id}"><span class="ov-id">#${t.id}</span><b>${esc(t.summary)}</b>${!mine && owner ? `<span class="ov-sub">Assigned to ${esc(owner)}</span>` : ''}</button>${act}</div>${cur ? activePanel(t.id) : ''}`;
      };
      // the day's other onsite stops near this site, best first (Della, 2026-11-30)
      const boardT = qConf().layout === 'onsite' ? (state.data?.tickets || []) : [];
      if (!companySites) loadCompanySites().then(() => { if (qConf().layout === 'onsite' && os.view === 'site' && myVisit()?.site) renderOnsiteBoard(el); }).catch(() => {});
      const nextNear = suggestCompanies(boardT, company, company, true).slice(0, 4);
      const ordered = list ? [...list].sort((a, b) => (b.id === v.current?.id) - (a.id === v.current?.id) || (isMineT(b) - isMineT(a)) || (!(a.assignees || []).length ? -1 : 0)) : [];
      el.innerHTML = `<section class="ov">
        <div class="ov-state"><span class="ov-dot on"></span>Checked in · ${esc(tmS2(v.site.at || v.since))}</div>
        <h1 class="ov-site">${esc(company)}</h1>
        <h2 class="ov-h">Tickets at this site${list ? ` · ${fmt(list.length)}` : ''}</h2>
        <div class="ov-list">${!list ? '<div class="skeleton" style="height:120px"></div>' : list.length ? ordered.map(row).join('') : '<p class="hint ov-empty">No open tickets for this site.</p>'}</div>
        ${nextNear.length ? `<h2 class="ov-h ov-sug-h">Also Today Near Here</h2><div class="ov-near">${nextNear.map((g) => `<button type="button" class="ov-near-co" data-co="${esc(g.co)}" aria-haspopup="menu"><span class="ov-co-n">${esc(g.co)}</span><span class="ov-chips">${suggestChips(g)}</span><small>${fmt(g.tickets.length)} onsite ticket${g.tickets.length === 1 ? '' : 's'}</small></button>`).join('')}</div>` : ''}
        <button type="button" class="btn ov-big ov-sec" id="ovNext">Choose Next Site <span aria-hidden="true">→</span></button>
        <button type="button" class="link-btn ov-out" id="ovOut">Check Out</button>
      </section>${team}`;
      el.querySelectorAll('[data-addtime]').forEach((b) => b.addEventListener('click', () => quickTime(Number(b.dataset.addtime))));
      el.querySelectorAll('.ov-near-co').forEach((b) => b.addEventListener('click', () => siteMenu(b.dataset.co, v)));
      if (!list) loadSite(company).then(() => { if (qConf().layout === 'onsite' && os.view === 'site') renderOnsiteBoard(el); }).catch((e) => { el.querySelector('.ov-list').innerHTML = `<p class="hint">${esc(e.message)}</p>`; });
      el.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; const t = list.find((x) => x.id === Number(b.dataset.start)); if (t) assignAndStart(t); }));
    }
    $('ovNext')?.addEventListener('click', () => { os.view = 'pick'; os.mode = 'next'; os.sel = null; os.q = ''; renderOnsiteBoard(el); window.scrollTo({ top: 0 }); });
    $('ovOut')?.addEventListener('click', () => { os.view = 'site'; saveVisit(null, 'Checked out · see you tomorrow'); });
    el.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openTicket(Number(b.dataset.open))));
    renderOsBoardDock(v);
  }
  // Pick a site (and usually the ticket there): check in, or head to the next one.
  // ---------- Onsite board table (not checked in) ----------
  const osb = { open: null };
  const durS2 = (m) => { const a = Math.abs(Math.round(m)); const d = Math.floor(a / 1440), h = Math.floor((a % 1440) / 60), mm = a % 60; return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`; };
  function visitText(iso) {
    const d = new Date(iso), today = dayStart(new Date());
    const diff = Math.round((dayStart(d) - today) / 864e5);
    const day = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    return `${day}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  }
  // Section 28: Add to Next Visit. The ticket's company is on a routine visit: add it so whoever does
  // that visit sees it on the stop. A Dispatch record only; ConnectWise isn't changed. Moves with the visit.
  // Cards added to an open ticket (Worked on Today, the routine visit): top of the centre column in the
  // full-screen workspace (the hero is hidden there), otherwise under the next step / hero.
  function placeDetailCard(box, after) {
    if (after?.isConnected) { after.after(box); return; }
    const mid = document.querySelector('#dBody .ws-mid');
    if (mid) { const tabs = mid.querySelector('.d-tabs'); if (tabs) tabs.before(box); else mid.prepend(box); return; }
    (document.querySelector('#dBody .np-next, #dBody .d-next, #dBody .next-banner') || document.querySelector('#dBody .d-hero'))?.after(box);
  }
  async function renderTicketVisit(t) {
    if (!t.company) return;
    let d;
    try { d = await api(`/tickets/${t.id}/visit`); } catch { return; }
    if (state.openId !== t.id) return;
    $('dVisit')?.remove();
    if (!d.linked && !d.next) return;
    const box = document.createElement('div'); box.id = 'dVisit'; box.className = 'd-visit';
    const when = (x) => `${ymdShort(x.date)}${x.area ? ` · ${x.area}` : ''}`;
    box.innerHTML = d.linked
      ? `<span class="d-visit-ic">${PIN}</span><span><b>Added to the ${esc(ymdShort(d.linked.date))} visit${d.linked.carried ? ' <span class="osv-chip carried">Carried Over</span>' : ''}</b><small>${esc(d.linked.name)}${d.linked.carried ? ` · from the ${esc(ymdShort(d.linked.from))} visit` : ''}</small></span><button type="button" class="link-btn" id="dVisitOff">Remove</button>`
      : d.next.date
        ? `<span class="d-visit-ic">${PIN}</span><span><b>Next routine visit: ${esc(when(d.next))}</b><small>${esc(d.next.company?.name || d.next.name)}${d.next.time ? ` · ${esc(d.next.time)}` : ''}</small></span><button type="button" class="btn ghost" id="dVisitAdd">Add to Next Visit</button>`
        : `<span class="d-visit-ic">${PIN}</span><span><b>${esc(d.next.company?.name || d.next.name)}</b><small>Monthly floater · date not set yet</small></span>`;
    placeDetailCard(box, $('dWtd'));
    $('dVisitAdd')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { await api(`/tickets/${t.id}/visit`, { method: 'POST', body: { routeId: d.next.routeId, name: d.next.name, date: d.next.date } }); toast(`Added #${t.id} to the ${ymdShort(d.next.date)} visit`); osw.key = ''; renderTicketVisit(t); }
      catch (err) { e.target.disabled = false; toast(err.message, true); }
    });
    $('dVisitOff')?.addEventListener('click', async () => {
      try { await api(`/tickets/${t.id}/visit`, { method: 'DELETE' }); toast('Removed from the visit'); osw.key = ''; renderTicketVisit(t); } catch (err) { toast(err.message, true); }
    });
  }

  // ---------- Onsite board (not checked in): This Week's Visits, Monthly Floaters, Onsite Tickets ----------
  // Visits come from /api/visits (sections 9, 10): the server works out the rotation, so the page never
  // shows Week 1 / Week 2. Tickets are grouped by what they need (section 8); SLA isn't shown here.
  const osw = { data: null, key: '', loading: false, err: '', date: '', day: '', q: '', res: null, qKey: '', company: '' };
  const onsiteStatePref = () => lsGet('onsiteState') || 'Utah';
  const osState = () => osw.state || onsiteStatePref();
  const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ymdDate = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); };
  const ymdShort = (ymd, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => ymdDate(ymd).toLocaleDateString([], opts);
  const ymdAdd = (ymd, n) => { const d = ymdDate(ymd); d.setDate(d.getDate() + n); return ymdLocal(d); };
  async function loadVisits(el, team) {
    const key = `${osState()}|${osw.date}`;
    if (osw.loading === key) return;
    osw.loading = key; osw.err = '';
    try {
      const d = await api(`/visits?state=${encodeURIComponent(osState())}${osw.date ? `&date=${osw.date}` : ''}`);
      if (osw.loading !== key) return;
      osw.data = d; osw.key = key;
      if (!osw.day || osw.day < d.weekStart || osw.day > d.weekEnd) osw.day = d.selected;
    } catch (e) { if (osw.loading === key) { osw.err = plainErr(e, 'this week’s visits'); osw.key = key; } }
    if (osw.loading === key) osw.loading = false;
    if (qConf().layout === 'onsite' && state.view === 'queue' && !myVisit()?.on && os.view !== 'pick') renderOsTable(el, team);
  }
  const stopChips = (s) => [
    s.label ? `<span class="osv-chip ${s.kind}">${esc(s.label)}</span>` : '',
    s.time ? `<span class="osv-chip">${esc(s.time)}</span>` : '',
    s.notLinked ? '<span class="osv-chip warn" title="An admin can match it in Admin › Company Matching">Not Linked To ConnectWise</span>' : '',
  ].join('');
  // ---------- Scheduled onsite visits (Della, 2026-11-30): the calendar shows ticket visits booked in ConnectWise
  // alongside the routine routes, including return trips on another day. Acme's own tickets never show here.
  const isAcmeCo = (name) => /^acme\b/.test(coNorm(name));
  const STATE_AB = { Idaho: 'ID', Utah: 'UT', Nevada: 'NV', Arizona: 'AZ', Wyoming: 'WY', Montana: 'MT', Colorado: 'CO', Texas: 'TX', Virginia: 'VA', Indiana: 'IN', 'New Jersey': 'NJ' };
  function ticketVisits(t) { // every booked time on the ticket, once each
    const seen = new Set(), out = [];
    for (const e of [...(t.schedules || []), t.nextSchedule, t.pastSchedule]) {
      if (!e?.start) continue;
      const k = `${e.start}|${String(e.member || '').toLowerCase()}`; if (seen.has(k)) continue;
      seen.add(k); out.push(e);
    }
    return out.sort((a, b) => new Date(a.start) - new Date(b.start));
  }
  function scheduledVisits(base, day) {
    const ab = STATE_AB[osState()] || '';
    const out = [];
    for (const t of base) {
      const co = t.company || t.contact || '';
      if (!co || isAcmeCo(co)) continue;
      const st = placeOf(co)?.st; if (ab && st && st !== ab) continue; // another state's calendar
      const all = ticketVisits(t), days = new Set(all.map((e) => ymdLocal(new Date(e.start))));
      for (const e of all) {
        if (ymdLocal(new Date(e.start)) !== day) continue;
        out.push({ t, e, co, ret: days.size > 1 && [...days].some((x) => x < day) });
      }
    }
    return out.sort((a, b) => new Date(a.e.start) - new Date(b.e.start));
  }
  function visitsHtml(base) {
    const d = osw.data;
    const states = d?.states || ['Idaho', 'Utah'];
    const head = `<header class="osv-head">
        <h2>This Week’s Visits</h2>
        <select id="osvState" class="osv-state" aria-label="State">${states.map((x) => `<option${x === osState() ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <div class="osv-nav" role="group" aria-label="Week">
          <button type="button" class="btn ghost osv-arrow" data-wk="-7" aria-label="Previous week">‹</button>
          <span class="osv-range">${d ? `${esc(ymdShort(d.weekStart, { month: 'short', day: 'numeric' }))} – ${esc(ymdShort(d.weekEnd, { month: 'short', day: 'numeric' }))}` : '…'}</span>
          <button type="button" class="btn ghost osv-arrow" data-wk="7" aria-label="Next week">›</button>
          ${d && d.weekStart > d.today || d && d.weekEnd < d.today ? '<button type="button" class="link-btn" id="osvThis">This Week</button>' : ''}
        </div>
        <label class="osv-find"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input id="osvFind" type="search" placeholder="Find Company" autocomplete="off" value="${esc(osw.q)}" aria-label="Find Company: next visit"></label>
      </header>`;
    if (osw.q.trim().length >= 2) {
      const res = osw.res;
      return `${head}<div class="osv-results" aria-live="polite">${!res ? '<div class="skeleton" style="height:60px"></div>' : res.length ? res.map((r) => `<div class="osv-res"><b>${esc(r.company?.name || r.name)}</b><span>${esc(r.area)}, ${esc(r.state)}</span><span class="osv-when">${r.date ? `${esc(ymdShort(r.date))} · ${esc(r.label)}` : esc(r.label)}</span>${r.date ? `<button type="button" class="link-btn" data-goto="${r.date}" data-state="${esc(r.state)}">Show That Day</button>` : ''}</div>`).join('') : '<p class="hint">No routine visit for that company in the next 8 weeks.</p>'}</div>`;
    }
    if (!d) return `${head}<div id="osvLoad"></div>`;
    if (!d.routes.length) return `${head}<p class="hint osv-none">No routine visit schedule has been linked for this location.</p>`;
    if (!companySites) loadCompanySites().then(() => { if (qConf().layout === 'onsite' && state.view === 'queue' && !myVisit()?.on && os.view !== 'pick') renderOnsiteBoard($('board')); }).catch(() => {}); // towns/states for the scheduled list
    d.routes.forEach((r) => r.days.forEach((x) => { x.stops = x.stops.filter((st) => !isAcmeCo(st.company?.name || st.name)); }));
    const days = d.routes[0].days.map((x) => x.date);
    const schedOn = Object.fromEntries(days.map((x) => [x, scheduledVisits(base, x)]));
    const tabs = `<div class="osv-days" role="tablist" aria-label="Day">${days.map((x) => `<button type="button" role="tab" class="osv-day${x === osw.day ? ' on' : ''}${x === d.today ? ' today' : ''}" data-day="${x}" aria-selected="${x === osw.day}"><span>${esc(ymdShort(x, { weekday: 'short' }))}</span><b>${esc(ymdShort(x, { month: 'short', day: 'numeric' }))}</b>${x === d.today ? '<i>Today</i>' : ''}<em>${fmt(d.routes.reduce((n, r) => n + (r.days.find((y) => y.date === x)?.stops.length || 0), 0) + schedOn[x].length)}</em></button>`).join('')}</div>`;
    const openFor = (s) => { const n = companyKey(s.company?.name || s.name); return base.filter((t) => companyKey(t.company) === n).length; };
    const routes = d.routes.map((r) => {
      const day = r.days.find((x) => x.date === osw.day) || r.days[0];
      return `<div class="osv-route">
        <h3>${esc(day.area || r.area)}${day.area && day.area !== r.area ? ` <small>${esc(r.area)} route</small>` : ''}</h3>
        ${r.note ? `<p class="osv-note">${esc(r.note)}</p>` : ''}
        ${day.stops.length ? `<ol class="osv-stops">${day.stops.map((s) => { const n = openFor(s); return `<li class="osv-stop">
            <span class="osv-mark" aria-hidden="true"></span>
            <div class="osv-main"><button type="button" class="osv-co" data-co="${esc(s.company?.name || s.name)}" title="Show this company’s onsite tickets"><b>${esc(s.company?.name || s.name)}</b>${s.company?.site ? `<span class="osv-site">${esc(s.company.site)}</span>` : ''}</button>
              <div class="osv-meta">${stopChips(s)}${s.note ? `<span class="osv-chip">${esc(s.note)}</span>` : ''}${n ? `<span class="osv-open">${fmt(n)} open ticket${n === 1 ? '' : 's'}</span>` : ''}${s.tickets?.length ? `<span class="osv-open add">${s.tickets.map((id) => `<button type="button" class="link-btn" data-open="${id}">#${id}</button>${s.carried?.includes(id) ? ' <span class="osv-chip carried" title="Added to an earlier visit that has passed">Carried Over</span>' : ''}`).join(' ')} added to this visit</span>` : ''}</div></div>
            <button type="button" class="btn ghost osv-dir" data-maps="${esc(s.company?.name || s.name)}" title="Directions">${MAPS_ICON}<span>Directions</span></button>
          </li>`; }).join('')}</ol>` : '<p class="hint osv-empty">No routine visits this day.</p>'}
        ${r.tbc?.length ? `<p class="osv-tbc">Day To Be Confirmed: ${r.tbc.map((x) => esc(x.name)).join(', ')}</p>` : ''}
        ${(r.notes || []).map((x) => `<p class="osv-note">${esc(x)}</p>`).join('')}
      </div>`;
    }).join('');
    const onRoute = new Set(d.routes.flatMap((r) => (r.days.find((x) => x.date === osw.day)?.stops || []).map((st) => companyKey(st.company?.name || st.name))));
    const sv = schedOn[osw.day] || [];
    const sched = `<div class="osv-route osv-sched">
        <h3>Scheduled Visits <small>booked on tickets</small></h3>
        ${sv.length ? `<ol class="osv-stops">${sv.map(({ t, e, co, ret }) => `<li class="osv-stop">
            <span class="osv-mark sched" aria-hidden="true"></span>
            <div class="osv-main"><button type="button" class="osv-co" data-co="${esc(co)}" title="Show this company’s onsite tickets"><b>${esc(co)}</b></button>
              <div class="osv-meta"><span class="osv-chip">${esc(tmS2(e.start))}${e.end ? `–${esc(tmS2(e.end))}` : ''}</span>${e.member ? `<span class="osv-chip">${esc(nameOf(e.member))}</span>` : ''}${ret ? '<span class="osv-chip return" title="This ticket was already visited on an earlier day">Return Visit</span>' : ''}${onRoute.has(companyKey(co)) ? '<span class="osv-chip">Also on the route</span>' : ''}
                <span class="osv-open add"><button type="button" class="link-btn" data-open="${t.id}">#${t.id}</button> ${esc(shortText(t.summary || '', 60))}</span></div></div>
            <button type="button" class="btn ghost osv-dir" data-maps="${esc(co)}" title="Directions">${MAPS_ICON}<span>Directions</span></button>
          </li>`).join('')}</ol>` : '<p class="hint osv-empty">No onsite visits booked on tickets this day.</p>'}
      </div>`;
    const fl = d.routes.flatMap((r) => r.floaters.map((f) => ({ ...f, routeId: r.id })));
    const floaters = fl.length ? `<details class="osv-float"${lsGet('osvFloatOpen') === '1' ? ' open' : ''}><summary>Monthly Floaters <b>${fmt(fl.length)}</b></summary><ul>${fl.map((f) => `<li><div><b>${esc(f.name)}</b><span>${esc(f.hint || '')}</span></div>${f.booked ? `<span class="osv-chip floater-booked">Booked · ${esc(ymdShort(f.booked.date))}</span>` : f.rule ? '' : `<span class="osv-book"><input type="date" aria-label="Date for ${esc(f.name)}" min="${esc(d.today)}" data-fdate="${esc(f.name)}"><button type="button" class="btn ghost" data-book="${esc(f.name)}" data-route="${esc(f.routeId)}">Book</button></span>`}</li>`).join('')}</ul></details>` : '';
    return `${head}${tabs}<div class="osv-routes">${routes}${sched}</div>${floaters}`;
  }
  const companyKey = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(inc|llc|the|co|company)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const osGroups = () => [
    ['resched', 'Needs Rescheduling', (t) => !t.nextSchedule && !!t.pastSchedule, 'Was on the calendar and the date has passed.'],
    ['sched', 'Needs Scheduling', (t) => t.scheduleKnown !== false && !t.nextSchedule && !t.pastSchedule, 'Not on anyone’s calendar yet.'],
    ['booked', 'Scheduled', (t) => !!t.nextSchedule, ''],
  ];
  function osTicketRow(t, g, phone) {
    const who = ownerOf(t) || 'Unassigned';
    const bookings = (t.schedules || []).slice(0, 3).map((e) => `${esc(visitText(e.start))}${e.member ? ` · ${esc(nameOf(e.member))}` : ''}`).join('<br>');
    const visit = g === 'booked' ? bookings || esc(visitText(t.nextSchedule.start))
      : g === 'resched' ? `<span class="hint">Was ${esc(visitText(t.pastSchedule.start))}</span> <button type="button" class="link-btn" data-sched="${t.id}"${t.pastSchedule.id != null ? ` data-entry="${t.pastSchedule.id}" data-start="${esc(t.pastSchedule.start)}" data-end="${esc(t.pastSchedule.end || '')}" data-member="${esc(t.pastSchedule.member || '')}"` : ''}>Reschedule</button>`
      : `<button type="button" class="link-btn" data-sched="${t.id}">Schedule</button>`;
    if (phone) return `<tr tabindex="0" data-id="${t.id}"><td><div class="osb-m1"><span class="osb-id">#${t.id}</span><b>${esc(t.summary)}</b></div><div class="osb-m2"><span>${esc(t.company || t.contact || '')}</span></div><div class="osb-m3"><span>${esc(who)}</span><span>${visit}</span></div></td></tr>`;
    return `<tr tabindex="0" data-id="${t.id}"${state.openId === t.id ? ' class="selected"' : ''}><td class="osb-id">#${t.id}</td><td class="osb-sub">${esc(t.summary)}</td><td>${esc(t.company || t.contact || '')}</td><td>${ownerOf(t) ? esc(who) : '<span class="hint">Unassigned</span>'}</td><td class="osb-visit">${visit}</td></tr>`;
  }
  function renderOsTable(el, team) {
    const all = scoped({ allPods: true });
    const base = osw.company ? all.filter((t) => companyKey(t.company) === companyKey(osw.company)) : all;
    const phone = isPhone();
    const nOn = (onsiteData?.people || []).length;
    const key = `${osState()}|${osw.date}`;
    if (osw.key !== key && osw.loading !== key) loadVisits(el, team);
    const groups = osGroups().map(([k, label, f, sub]) => ({ k, label, sub, rows: base.filter(f).sort((a, b) => k === 'booked' ? new Date(a.nextSchedule.start) - new Date(b.nextSchedule.start) : k === 'resched' ? new Date(a.pastSchedule.start) - new Date(b.pastSchedule.start) : b.ageDays - a.ageDays) }));
    const openG = osb.open || (osb.open = { resched: true, sched: true, booked: false });
    // Keep the Find Company box focused while results come in.
    const focused = document.activeElement?.id === 'osvFind' ? document.activeElement.selectionStart : null;
    el.innerHTML = `<section class="osb">
      ${phone ? `<div class="osb-phead osb-dock"><span class="ph-os-n"><span class="ov-dot ${nOn ? 'on' : 'off'}"></span>Onsite now · <b>${fmt(nOn)}</b></span><button type="button" class="btn primary osb-check" id="osbCheck">${PIN}Check In</button></div>` : ''}
      <section class="card osv">${visitsHtml(all)}</section>
      <section class="osb-tix">
        <header class="osb-thead"><h2>Onsite Tickets <b>${fmt(base.length)}</b></h2>${osw.company ? `<span class="osv-chip">${esc(osw.company)}</span><button type="button" class="link-btn" id="osbAllCo">All Companies</button>` : ''}</header>
        ${groups.map((g) => `<details class="osb-group g-${g.k}" data-g="${g.k}"${openG[g.k] ? ' open' : ''}>
          <summary><span>${g.label}</span><b>${fmt(g.rows.length)}</b>${g.sub ? `<small>${g.sub}</small>` : ''}</summary>
          <div class="osb-card"><table class="osb-table tickets">${phone ? '' : `<thead><tr><th>Ticket</th><th>Subject</th><th>Company / Site</th><th>Assigned To</th><th>${g.k === 'booked' ? 'Booked' : 'Visit'}</th></tr></thead>`}
          <tbody>${g.rows.map((t) => osTicketRow(t, g.k, phone)).join('') || `<tr><td colspan="5" class="empty">${g.k === 'resched' ? 'No visits to reschedule.' : g.k === 'sched' ? 'Every onsite ticket is on a calendar.' : 'No onsite tickets are booked yet.'}</td></tr>`}</tbody></table></div>
        </details>`).join('')}
      </section>
    </section>${team}`;
    if ($('osvLoad')) { if (osw.err) sectionState('osvLoad', 'error', { msg: osw.err, retry: () => { osw.key = ''; renderOsTable(el, team); } }); else sectionState('osvLoad', 'loading', { lines: 4, height: 30 }); }
    if (focused != null) { const f = $('osvFind'); f?.focus(); try { f?.setSelectionRange(focused, focused); } catch { /* search inputs */ } }
    // Phones: the bar lives on <body> (fixed above the bottom bar); anything transformed around the board would break position: fixed.
    { const d = el.querySelector('.osb-dock'); document.getElementById('osbDockFixed')?.remove(); document.getElementById('osVisitDock')?.remove(); document.body.classList.remove('os-docked', 'os-docked-site'); if (d) { d.id = 'osbDockFixed'; (document.querySelector('.viz-root') || document.body).appendChild(d); } }
    const again = () => renderOsTable(el, team);
    $('osbCheck')?.addEventListener('click', () => { os.view = 'pick'; os.mode = 'checkin'; os.sel = null; os.q = ''; renderOnsiteBoard(el); window.scrollTo({ top: 0 }); });
    $('osvState')?.addEventListener('change', (e) => { osw.state = e.target.value; osw.data = null; osw.key = ''; osw.day = ''; again(); });
    el.querySelectorAll('[data-wk]').forEach((b) => b.addEventListener('click', () => { const from = osw.data?.weekStart || ymdLocal(new Date()); osw.date = ymdAdd(from, Number(b.dataset.wk)); osw.day = osw.date; osw.data = null; osw.key = ''; again(); }));
    $('osvThis')?.addEventListener('click', () => { osw.date = ''; osw.day = ''; osw.data = null; osw.key = ''; again(); });
    el.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { osw.day = b.dataset.day; again(); }));
    el.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => { osw.state = b.dataset.state; osw.date = b.dataset.goto; osw.day = b.dataset.goto; osw.q = ''; osw.data = null; osw.key = ''; again(); }));
    el.querySelectorAll('.osv-co').forEach((b) => b.addEventListener('click', () => { osw.company = osw.company === b.dataset.co ? '' : b.dataset.co; again(); el.querySelector('.osb-tix')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }));
    $('osbAllCo')?.addEventListener('click', () => { osw.company = ''; again(); });
    el.querySelectorAll('[data-maps]').forEach((b) => b.addEventListener('click', () => directionsTo(b.dataset.maps)));
    el.querySelectorAll('.osb-group').forEach((d) => d.addEventListener('toggle', () => { openG[d.dataset.g] = d.open; }));
    el.querySelector('.osv-float')?.addEventListener('toggle', (e) => lsSet('osvFloatOpen', e.target.open ? '1' : '0'));
    el.querySelectorAll('[data-book]').forEach((b) => b.addEventListener('click', async () => {
      const inp = el.querySelector(`[data-fdate="${CSS.escape(b.dataset.book)}"]`);
      if (!inp?.value) { inp?.focus(); toast('Pick a date first'); return; }
      b.disabled = true;
      try { await api('/visits/book', { method: 'POST', body: { routeId: b.dataset.route, name: b.dataset.book, to: inp.value, floater: true } }); toast(`${b.dataset.book} booked for ${ymdShort(inp.value)}`); osw.key = ''; osw.data = null; again(); }
      catch (e) { b.disabled = false; toast(e.message, true); }
    }));
    const find = $('osvFind');
    find?.addEventListener('input', () => {
      osw.q = find.value; const q = osw.q.trim();
      clearTimeout(osw.t);
      if (q.length < 2) { osw.res = null; again(); return; }
      osw.t = setTimeout(async () => {
        const k = q; osw.qKey = k;
        try { const r = await api(`/visits/search?q=${encodeURIComponent(q)}&from=${ymdLocal(new Date())}`); if (osw.qKey === k) { osw.res = r.results; again(); } }
        catch (e) { if (osw.qKey === k) { osw.res = []; toast(e.message, true); again(); } }
      }, 220);
      if (!osw.res) again();
    });
    el.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openTicket(Number(b.dataset.open))));
    el.querySelectorAll('.osb-table').forEach((t) => bindRows(t));
  }

  // Site menu (Della, Nov 30): tapping a company, in the site list or the En route bar, offers
  // I'm Here (check in there now) and Maps (directions;
  // you're marked en route to it, so I'm Here is one tap away when you arrive).
  function siteMenu(company, v) {
    const box = document.createElement('div');
    box.innerHTML = `<button type="button" class="sheet-item sm-here" data-sm="here">${PIN}<span>I’m Here</span></button>
      <button type="button" class="sheet-item" data-sm="maps">${MAPS_ICON}<span>Maps <small class="sm-sub">${esc(mapsAppName())}</small></span></button>`;
    box.querySelectorAll('[data-sm]').forEach((b) => b.addEventListener('click', async () => {
      const k = b.dataset.sm; closeSheet();
      const cur = myVisit();
      os.view = 'site';
      if (k === 'here') {
        if (cur?.enRoute && cur.enRoute.company === company) { await arriveHere(cur); return; }
        await saveVisit({ ...(cur?.on ? cur : newVisit(company, null)), enRoute: null, site: { company, at: new Date().toISOString() }, current: null }, `Checked in at ${company}`);
        load(true); return;
      }
      directionsTo(company); // during the tap, so the Maps app is allowed to open
      if (!(cur?.enRoute && cur.enRoute.company === company)) {
        const base = cur?.on ? cur : newVisit(company, null);
        await saveVisit({ ...base, site: null, current: null, enRoute: { company, ticket: null, at: new Date().toISOString() } }, `En route to ${company}`);
        load(true);
      }
    }));
    openSheet(company, box, true); // after wiring: openSheet moves the buttons into the pop-up
    if (!companySites) loadCompanySites().catch(() => {}); // addresses ready for Maps
  }
  // ---------- Suggestions (Della, 2026-11-30): when you check in, the day's onsite tickets near where you are come
  // first. "Near" = same city as your site (from company-sites.json), else the same ZIP area (first 3 digits).
  function placeOf(company) {
    const a = (sitesFor(company) || [])[0]?.address || '';
    const m = /,\s*([^,]+?),\s*([A-Z]{2})\s*(\d{5})?\s*$/.exec(a);
    return m ? { city: m[1].replace(/\./g, '').trim().toLowerCase(), st: m[2], zip3: (m[3] || '').slice(0, 3), label: m[1].trim() } : null;
  }
  function nearness(company, anchor) {
    if (!anchor || !company) return 0;
    if (coNorm(company) === coNorm(anchor)) return 3;
    const a = placeOf(anchor), b = placeOf(company);
    if (!a || !b) return 0;
    if (a.city === b.city && a.st === b.st) return 2;
    return a.zip3 && a.zip3 === b.zip3 ? 1 : 0;
  }
  const isTodayD = (x) => { if (!x) return false; const d = new Date(x), n = new Date(); return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate(); };
  // 2 = on my calendar today, 1 = on someone's calendar today, 0 = not today
  function todayLevel(t) {
    const es = [...(t.schedules || []), ...(t.nextSchedule ? [t.nextSchedule] : [])].filter((e) => isTodayD(e.start));
    if (!es.length) return 0;
    return es.some((e) => (e.member ? String(e.member).toLowerCase() === meId() : isMineT(t))) ? 2 : 1;
  }
  // Companies worth suggesting from here: today's visits first, then same city, then same area.
  function suggestCompanies(tickets, anchor, skip, nearOnly = false) {
    const by = new Map();
    for (const t of tickets) {
      const co = t.company || t.contact; if (!co || (skip && coNorm(co) === coNorm(skip))) continue;
      const g = by.get(co) || { co, tickets: [], today: 0, near: nearness(co, anchor) };
      g.tickets.push(t); g.today = Math.max(g.today, todayLevel(t)); by.set(co, g);
    }
    // today's visits near you first, then anything near you, then today's visits elsewhere
    return [...by.values()].map((g) => ({ ...g, score: (g.today && g.near ? 100 : 0) + g.near * 10 + g.today * 3 })).filter((g) => g.score > 0 && (!nearOnly || g.near))
      .sort((a, b) => b.score - a.score || b.tickets.length - a.tickets.length || a.co.localeCompare(b.co));
  }
  function suggestChips(g) {
    const p = g.near >= 1 ? placeOf(g.co) : null;
    return `${g.today ? `<span class="ov-chip today">${g.today === 2 ? 'Your visit today' : 'Booked today'}</span>` : ''}${g.near === 3 ? '<span class="ov-chip near">This site</span>' : g.near ? `<span class="ov-chip near">Nearby${p ? ` · ${esc(p.label)}` : ''}</span>` : ''}`;
  }
  function renderSitePicker(el, v) {
    const here = v?.site?.company || '';
    const pool = new Map();
    const add = (t) => { if (t && !pool.has(Number(t.id)) && (t.company || t.contact)) pool.set(Number(t.id), t); };
    os.searchRes.forEach(add);
    (qConf().layout === 'onsite' ? state.data?.tickets || [] : []).forEach(add);
    (mineData?.tickets || []).forEach(add);
    const q = os.q.trim().toLowerCase().replace(/^#/, '');
    let rows = [...pool.values()].filter((t) => (t.company || t.contact) !== here || os.mode === 'checkin');
    if (q) rows = rows.filter((t) => `${t.id} ${t.summary} ${t.company} ${t.contact}`.toLowerCase().includes(q));
    else rows = rows.filter((t) => isMineT(t) || !(t.assignees || []).length || qConf().layout === 'onsite');
    const groups = new Map();
    rows.sort((a, b) => todayLevel(b) - todayLevel(a) || isMineT(b) - isMineT(a) || dueKey(a) - dueKey(b)).forEach((t) => { const k = t.company || t.contact; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); });
    // Today's onsite visits and sites near where you are (or were last) go on top.
    const anchor = here || v?.enRoute?.company || lsGet('lastSite') || '';
    if (!companySites) loadCompanySites().then(() => { if (os.view === 'pick' && qConf().layout === 'onsite') renderSitePicker(el, v); }).catch(() => {});
    const sug = new Map(q ? [] : suggestCompanies(rows, anchor, os.mode === 'checkin' ? '' : here).map((g) => [g.co, g]));
    const ordered = [...groups].sort(([a], [b]) => (sug.get(b)?.score || 0) - (sug.get(a)?.score || 0));
    const coBlock = ([co, ts]) => `
        <div class="ov-group${sug.has(co) ? ' sug' : ''}"><button type="button" class="ov-co" data-co="${esc(co)}" aria-haspopup="menu"><span class="ov-radio"></span><span class="ov-co-n">${esc(co)}</span>${sug.has(co) ? `<span class="ov-chips">${suggestChips(sug.get(co))}</span>` : ''}</button>
        ${ts.map((t) => `<button type="button" class="ov-opt" data-id="${t.id}" data-co="${esc(co)}" title="Open ticket #${t.id}"><span class="ov-radio"></span><span class="ov-t"><span class="ov-id">#${t.id}</span><b>${esc(t.summary)}</b>${todayLevel(t) ? `<span class="ov-sub ov-today">Today · ${esc(tmS2([...(t.schedules || []), t.nextSchedule].find((e) => e && isTodayD(e.start)).start))}</span>` : ''}${isMineT(t) ? '' : !(t.assignees || []).length ? '<span class="ov-sub">Unassigned</span>' : `<span class="ov-sub">Assigned to ${esc(ownerOf(t))}</span>`}</span></button>`).join('')}</div>`;
    const top = ordered.filter(([co]) => sug.has(co)), rest = ordered.filter(([co]) => !sug.has(co));
    el.innerHTML = `<section class="ov ov-pick">
      <button type="button" class="ov-back" id="ovBack"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>${v?.on ? (v.enRoute ? 'En route' : 'Current site') : 'Onsite'}</button>
      <h1 class="ov-site">${os.mode === 'checkin' ? 'Where are you?' : 'Choose next site'}</h1>
      <p class="hint ov-pick-hint">Tap a site for I’m Here or Maps. Tap a ticket to open it.</p>
      <label class="ov-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input id="ovFind" type="search" placeholder="Find a site or ticket" autocomplete="off" value="${esc(os.q)}"></label>
      <div class="ov-groups" aria-label="Sites and tickets">${groups.size ? `${top.length ? `<h2 class="ov-h ov-sug-h">Suggested for today${anchor && top.some(([co]) => sug.get(co).near) ? ` <small>near ${esc(placeOf(anchor)?.label || anchor)}</small>` : ''}</h2>${top.map(coBlock).join('')}${rest.length ? '<h2 class="ov-h ov-sug-h">Other Sites</h2>' : ''}` : ''}${rest.map(coBlock).join('')}`
        : `<p class="hint ov-empty">${q ? 'Nothing matches. Try a ticket number or company name.' : 'No onsite tickets to pick. Search for a site or ticket above.'}</p>`}</div>
    </section>`;
    const back = () => { os.view = 'site'; os.sel = null; renderAll(); window.scrollTo({ top: 0 }); };
    $('ovBack').addEventListener('click', back);
    if (!os.escBound) { os.escBound = true; document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && os.view === 'pick' && qConf().layout === 'onsite' && state.view === 'queue' && !document.querySelector('.sheet.on, #infoModal:not([hidden])') && !state.openId) { os.view = 'site'; os.sel = null; renderAll(); } }); }
    // Della, Nov 30: a company opens its menu (I'm Here / Maps); a ticket opens just the ticket.
    el.querySelectorAll('.ov-co[data-co]').forEach((b) => b.addEventListener('click', () => siteMenu(b.dataset.co, v)));
    el.querySelectorAll('.ov-opt[data-id]').forEach((b) => b.addEventListener('click', () => openTicket(Number(b.dataset.id))));
    const f = $('ovFind'); let tm = null;
    f.addEventListener('input', () => {
      os.q = f.value; clearTimeout(tm);
      tm = setTimeout(async () => {
        const qq = os.q.trim();
        if (qq.replace(/^#/, '').length >= 2) { try { os.searchRes = (await api('/search?q=' + encodeURIComponent(qq))).results || []; } catch { /* local only */ } }
        const pos = f.selectionStart; renderSitePicker(el, v); const nf = $('ovFind'); nf.focus(); try { nf.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }, 250);
    });
    if (!mineData) api('/mytickets').then((d) => { mineData = d; if (os.view === 'pick') renderSitePicker(el, v); }).catch(() => {});
  }
  // Ticket panel 📍 (same site only): Assign & start, or stop working on it.
  async function startOnsiteTicket(t) {
    const b = $('dOnsite'); if (b) b.disabled = true;
    await assignAndStart({ id: t.id, summary: t.summary, company: t.company?.name || t.company || '', assignees: [] });
    if (state.openId === t.id) openTicket(t.id);
  }
  async function setOnsiteTicket(id) {
    const v = myVisit(); if (!v?.on) return;
    if (id == null) { if (v.current) await saveVisit({ ...v, current: null }); return; }
    const info = osTickets.get(Number(id)) || (state.data?.tickets || []).find((t) => t.id === Number(id)) || { id };
    await saveVisit(withCurrent(v, info), `Working on #${id}`);
  }
  // My active ticket, from the working record. Every screen reads this one value.
  function myWorking() { return presenceData?.me?.working || null; }
  function setMyWorking(w) {
    presenceData = presenceData || { helpdesk: [], onsite: [], calls: [], me: {} };
    presenceData.me = { ...(presenceData.me || {}), working: w ? { id: w.ticketId ?? w.id, summary: w.summary, company: w.company, board: w.board, since: w.since } : null };
    if (presenceData.me.helpdesk) presenceData.me.helpdesk.current = presenceData.me.working;
    document.dispatchEvent(new CustomEvent('dispatch:working'));
  }
  // ---------- My Working Ticket Bar (section 35): only my own active ticket; optional ----------
  function renderWorkBar() {
    const w = myWorking();
    let bar = document.getElementById('workBar');
    if (!w || isPhone() || lsGet('workBar') === '0' || state.openId === Number(w.id)) { bar?.remove(); document.body.classList.remove('has-workbar'); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'workBar'; bar.className = 'work-bar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'My working ticket'); document.body.appendChild(bar); }
    const mins = w.since ? Math.max(0, Math.round((Date.now() - new Date(w.since)) / 60000)) : null;
    bar.innerHTML = `<span class="wb-dot" aria-hidden="true"></span><span class="wb-txt"><b>#${Number(w.id)}</b> ${esc(shortText(w.summary || '', 70))}${w.company ? `<small>${esc(w.company)}</small>` : ''}</span>${mins != null ? `<span class="wb-time" title="Since ${esc(tmS(new Date(w.since)))}">${esc(mtDur(mins * 60000))}</span>` : ''}<button type="button" class="btn ghost sm" id="wbOpen">Open</button><button type="button" class="btn ghost sm" id="wbStop">Stop</button>`;
    document.body.classList.add('has-workbar');
    $('wbOpen').addEventListener('click', () => openTicket(Number(w.id)));
    $('wbStop').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const since = w.since, id = Number(w.id), end = new Date().toISOString();
      try {
        const r = await stopWorking({ ticketId: id });
        toastAct(`Stopped working on #${id}${r.keptBookings ? ' · kept your booked visit' : ''}`, 'Add Time', () => { state.timeDraft = { id, start: since, end }; openTicket(id); });
      } catch (err) { e.target.disabled = false; toast(err.message, true); }
    });
  }
  document.addEventListener('dispatch:working', renderWorkBar);
  setInterval(() => { if (document.getElementById('workBar')) renderWorkBar(); }, 30000);
  async function stopWorking({ removeAssignment = true, ticketId = null } = {}) {
    const r = await api('/work', { method: 'POST', body: { action: 'stop', removeAssignment, ...(ticketId ? { ticketId } : {}) } });
    setMyWorking(r.working || null);
    return r;
  }
  // Helpdesk 📍: check in to the Helpdesk if needed (the working ticket itself lives in the working record).
  async function setHdCurrent(t) {
    const me = presenceData?.me?.helpdesk;
    const loc = hdLocal();
    const since = me?.since || (loc?.on ? loc.since : new Date().toISOString());
    const current = t ? { id: Number(t.id), summary: t.summary || '', company: t.company?.name || t.company || '' } : null;
    try { localStorage.setItem(HD_LOCAL, JSON.stringify({ on: true, since, current })); } catch { /* ignore */ }
    await loadPresence({ helpdesk: true, since, current });
    return !me;
  }
  // Opened from the Helpdesk board: turn on "Working on this" unless it's someone else's or closed.
  async function autoPinHd(t) {
    if (!presenceData && !presenceBusy) await loadPresence().catch(() => {});
    if (state.openId !== t.id || $('dOnsite')?.dataset.mode !== 'hd' || t.closed) return;
    if (myWorking()?.id === t.id) return;
    const others = (t.resources || []).filter((r) => String(r.member).toLowerCase() !== meId());
    if (others.length && !isMineT2(t)) return;
    if ((presenceData?.helpdesk || []).some((p) => p.current?.id === t.id && !p.me)) return;
    await hdPinClick(t);
  }
  async function hdPinClick(t) {
    const b = $('dOnsite'); if (b) b.disabled = true;
    const cur = myWorking()?.id === t.id;
    if (cur) {
      try { const r = await stopWorking(); toast(`Stopped working on #${t.id} · taken off it${r.keptBookings ? ` · your booked visit${r.keptBookings > 1 ? 's stay' : ' stays'}` : ''}`); }
      catch (err) { toast(err.message, true); }
      loadPresence(); if (state.view === 'queue') load(true);
    }
    else {
      const done = t.writes ? await takeTicket(t.id) : Object.assign([], { ok: true });
      // Only off Up next once ConnectWise confirmed it's yours and In Progress.
      if (!done.ok) { if (b) b.disabled = false; if (done.partial) load(true); if (state.openId === t.id) renderOnsiteDrawerBtn(); return; }
      const checkedIn = await setHdCurrent(t);
      toast(`Working on #${t.id}${checkedIn ? ' · checked in to the Helpdesk' : ''}${done.length ? ' · ' + done.join(' · ') : ''}${done.prev ? ` · #${done.prev} turned off` : ''} · off Up next`);
      if (done.length) load(true); else if (state.view === 'queue') renderAll();
    }
    if (state.openId === t.id) renderOnsiteDrawerBtn();
  }
  // ---------- Site info: approvers, contacts, Hudu (Della, 2026-11-25) ----------
  const siteCache = new Map(); // company -> { at, d }
  async function getSite(t, fresh) {
    const k = t.company; const hit = siteCache.get(k);
    if (hit && !fresh && Date.now() - hit.at < 5 * 60000) return hit.d;
    const d = await api(`/site?company=${encodeURIComponent(t.company)}${t.companyId ? `&companyId=${t.companyId}` : ''}`);
    siteCache.set(k, { at: Date.now(), d });
    return d;
  }
  const PH = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.6 3.5l1.9 3.3-1.6 1.6a10 10 0 0 0 4.7 4.7l1.6-1.6 3.3 1.9-.6 2.6a1.5 1.5 0 0 1-1.6 1.1C8.2 16.6 3.4 11.8 2.9 5.7a1.5 1.5 0 0 1 1.1-1.6z" fill="currentColor"/></svg>';
  const ML = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="4.5" width="15" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 6l6.5 5 6.5-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
  // Section 18: Contact [Name] chooser: Email (as before) or a Teams chat. Neither leaves the ticket.
  const teamsHref = (email, t) => `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(email)}&message=${encodeURIComponent(`About ticket #${t.id}: ${t.summary}`)}`;
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-contact]'); if (!b) return;
    e.preventDefault();
    const email = b.dataset.contact, name = b.dataset.cname || email;
    const t = drawerT?.id === Number(b.dataset.tid) ? drawerT : { id: Number(b.dataset.tid), summary: '' };
    openInfo(`Contact ${name}`, `<p class="hint">${esc(email)}</p><div class="contact-pick">
      <a class="btn outline" href="${esc(mailHref(email, t))}" id="ctMail">${ML}<span>Email</span></a>
      <a class="btn outline" href="${esc(teamsHref(email, t))}" target="_blank" rel="noopener noreferrer" id="ctTeams"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h9v10H3zM7.5 5v10M5 8h5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="15" cy="6.5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13 10h4v3.5a2 2 0 0 1-4 0z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg><span>Teams Chat</span></a></div>`);
    ['ctMail', 'ctTeams'].forEach((id) => $(id)?.addEventListener('click', () => setTimeout(closeInfo, 50)));
  });
  const mailHref = (email, t) => `mailto:${encodeURIComponent(email).replace(/%40/g, '@')}?subject=${encodeURIComponent(`Ticket #${t.id} – ${t.summary}`)}`;
  const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;
  // Call / Mobile first and with the number on them, so it's obvious which ones exist (Della, 2026-11-25).
  // At-a-glance strip: tap-to-call with the first number Details knows (ticket phone, or the ConnectWise contact's phone / mobile).
  function briefCall() {
    const v = document.querySelector('#wsBrief .wb-item:nth-child(2) .wb-v'); if (!v || v.querySelector('.wb-call')) return;
    const a = document.querySelector('#dContactReach a[href^="tel:"]'); if (!a) return;
    const num = (a.getAttribute('title') || '').replace(/^Call (mobile )?/, '') || a.textContent.trim();
    v.insertAdjacentHTML('beforeend', ` <a class="wb-call" href="${esc(a.getAttribute('href'))}">${esc(num)}</a>`);
  }
  const reachNums = (p, t) => `${p.phone ? `<a class="btn sm reach reach-call" href="${esc(telHref(p.phone))}" title="Call ${esc(p.phone)}">${PH}<span>Call ${esc(p.phone)}</span></a>` : ''}${p.mobile ? `<a class="btn sm reach reach-call" href="${esc(telHref(p.mobile))}" title="Call mobile ${esc(p.mobile)}">${PH}<span>Mobile ${esc(p.mobile)}</span></a>` : ''}${p.email ? `<button type="button" class="btn outline sm reach" data-contact="${esc(p.email)}" data-cname="${esc(p.name || p.email)}" data-tid="${t.id}" title="Email or Teams: ${esc(p.email)}">${ML}<span>Contact</span></button>` : ''}${!p.phone && !p.mobile ? '<span class="hint reach-none">No phone number in ConnectWise.</span>' : ''}`;
  const reachBtns = (p, t) => `${p.email ? `<button type="button" class="btn outline sm reach" data-contact="${esc(p.email)}" data-cname="${esc(p.name || p.email)}" data-tid="${t.id}" title="Email or Teams: ${esc(p.email)}">${ML}<span>Contact</span></button>` : ''}${p.phone ? `<a class="btn outline sm reach" href="${esc(telHref(p.phone))}" title="Call ${esc(p.phone)}">${PH}<span>Call</span></a>` : ''}${p.mobile ? `<a class="btn outline sm reach" href="${esc(telHref(p.mobile))}" title="Call mobile ${esc(p.mobile)}">${PH}<span>Mobile</span></a>` : ''}`;
  async function loadSiteInfo(t, fresh) {
    const box = $('sitePod'); if (!box || !t.company) { if (box) box.hidden = true; return; }
    let d; try { d = await getSite(t, fresh); } catch (err) { if ($('sitePod') === box) box.innerHTML = `<p class="hint">Approvers and contacts: ${esc(err.message)}</p>`; return; }
    if (state.openId !== t.id || $('sitePod') !== box) return;
    const curName = String(t.contact || '').toLowerCase();
    // Approvers who are also ConnectWise contacts get that contact's phone numbers.
    const findC = (a) => d.contacts.find((c) => (a.email && c.email && c.email.toLowerCase() === a.email.toLowerCase()) || c.name.toLowerCase() === a.name.toLowerCase());
    const approvers = d.approvers.map((a0) => { const c = findC(a0); const a = { ...a0, phone: a0.phone || c?.phone || '', mobile: c?.mobile || '', email: a0.email || c?.email || '' }; return `<li class="ap-row">
        <span class="ap-n">${a.order || '•'}</span>
        <div class="ap-who"><b>${esc(a.name)}</b><span class="hint">${[esc([a.email, a.phone, a.note].filter(Boolean).join(' · ')), a.inPsa === false ? '<span class="ap-warn">not a ConnectWise contact</span>' : '', a.source === 'added' ? 'added here' : ''].filter(Boolean).join(' · ')}</span></div>
        <div class="ap-act">${reachBtns(a, t)}${t.writes ? `<button type="button" class="icon-btn ap-x" data-apx="${esc(a.key)}" title="Remove from approvers" aria-label="Remove ${esc(a.name)} from approvers">×</button>` : ''}</div></li>`; }).join('');
    const isCur = (c) => (t.contactId && c.id === t.contactId) || c.name.toLowerCase() === curName;
    const curC = d.contacts.find(isCur);
    const apNames = new Set(d.approvers.map((a) => String(a.name).toLowerCase()));
    const others = d.contacts.filter((c) => !isCur(c) && !apNames.has(c.name.toLowerCase()));
    // The ticket's own contact, shown first (from the ticket if ConnectWise has no match).
    const me = curC || (t.contact ? { name: t.contact, email: t.contactEmail || '', phone: t.contactPhone || '' } : null);
    const mine = me ? `<ul class="ct-list ct-mine"><li class="ct-row cur">
        <div class="ap-who"><b>${esc(me.name)}</b><span class="hint">${esc([me.title, me.email].filter(Boolean).join(' · ')) || 'No email in ConnectWise'}</span></div>
        <div class="ap-act">${reachNums(me, t)}</div></li></ul>` : '<p class="hint">No contact on this ticket.</p>';
    // The ticket's contact in Ticket details gets the same Call / Mobile buttons once we know the mobile.
    if (me && $('dContactReach')) $('dContactReach').innerHTML = reachNums(me, t);
    briefCall();
    // Change contact: search everyone ConnectWise has at this company, pick one to put on the ticket.
    const resultRow = (c) => `<li class="ct-row">
        <div class="ap-who"><b>${esc(c.name)}</b><span class="hint">${esc([c.title, c.email].filter(Boolean).join(' · '))}</span></div>
        <div class="ap-act">${reachNums(c, t)}${t.writes ? `<button type="button" class="btn primary sm" data-ct="${c.id}" title="Make ${esc(c.name)} the contact on this ticket">Use for This Ticket</button>` : ''}</div></li>`;
    const people = others.length ? 'x' : '';
    box.innerHTML = `
      <div class="site-h"><h3>Site Approvers <span class="hint">${esc(t.company)}</span></h3>${t.writes ? '<button type="button" class="link-btn" id="apAddBtn">+ Add Approver</button>' : ''}</div>
      ${approvers ? `<ol class="ap-list">${approvers}</ol>` : `<p class="hint">${d.approversMissing ? 'No approvers listed for this site in Hudu yet.' : 'No approvers on file for this site.'}</p>`}
      <form class="ap-form" id="apForm" hidden autocomplete="off"><input id="apName" placeholder="Name" maxlength="80" required><input id="apEmail" type="email" placeholder="Email" maxlength="120"><input id="apPhone" type="tel" placeholder="Phone" maxlength="30"><input id="apOrder" type="number" min="1" max="20" placeholder="Order" title="Approver order (1 = ask first)"><button class="btn sm" type="submit">Add</button><button class="btn ghost sm" type="button" id="apCancel">Cancel</button></form>
      <div class="site-h ct-h"><h3>Ticket Contact</h3>${t.writes && people ? '<button type="button" class="link-btn" id="ctChangeBtn">Change Contact</button>' : ''}</div>
      ${mine}
      ${people ? `<div class="ct-search" id="ctSearchBox" hidden>
        <label class="ct-search-in"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <input type="search" id="ctSearch" autocomplete="off" placeholder="Search people at ${esc(t.company)} · name, email or phone" aria-label="Search contacts at ${esc(t.company)}"></label>
        <p class="hint ct-note">${d.sampleContacts ? 'Sample mode: these are made-up example people. Once ConnectWise is connected, this searches the company’s real contacts.' : `${fmt(others.length)} people at ${esc(t.company)} in ConnectWise.`}</p>
        <ul class="ct-list ct-results" id="ctList"></ul>
        <button type="button" class="link-btn" id="ctSearchClose">Done</button>
      </div>` : ''}`;
    $('apAddBtn')?.addEventListener('click', () => { $('apForm').hidden = false; $('apName').focus(); });
    $('apCancel')?.addEventListener('click', () => { $('apForm').hidden = true; });
    $('apForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/site/approvers', { method: 'POST', body: { company: t.company, name: $('apName').value, email: $('apEmail').value, phone: $('apPhone').value, order: Number($('apOrder').value) || 0 } }); toast(`Added ${$('apName').value} as an approver`); loadSiteInfo(t, true); }
      catch (err) { toast(err.message, true); }
    });
    box.querySelectorAll('[data-apx]').forEach((b) => b.addEventListener('click', async () => {
      const row = b.closest('li'); const nm = row.querySelector('b').textContent;
      if (!confirmInline(b, 'Remove?')) return;
      try { await api('/site/approvers', { method: 'DELETE', body: { company: t.company, key: b.dataset.apx } }); toast(`Removed ${nm} from approvers`); loadSiteInfo(t, true); } catch (err) { toast(err.message, true); }
    }));
    const showResults = () => {
      const q = String($('ctSearch')?.value || '').trim().toLowerCase(), digits = q.replace(/\D/g, '');
      const hits = others.filter((c) => !q || [c.name, c.email, c.title].some((x) => String(x || '').toLowerCase().includes(q)) || (digits.length >= 3 && [c.phone, c.mobile].some((x) => String(x || '').replace(/\D/g, '').includes(digits))));
      $('ctList').innerHTML = hits.slice(0, 12).map(resultRow).join('') || `<li class="ct-row"><span class="hint">Nobody at ${esc(t.company)} matches “${esc(q)}”.</span></li>`;
      $('ctList').querySelectorAll('[data-ct]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Saving…'; setContact(t, Number(b.dataset.ct)); }));
    };
    $('ctSearch')?.addEventListener('input', showResults);
    $('ctChangeBtn')?.addEventListener('click', () => openContactSearch());
    $('ctSearchClose')?.addEventListener('click', () => { $('ctSearchBox').hidden = true; });
    if ($('ctSearchBox')) $('ctSearchBox')._show = showResults;
  }
  // "Change contact" (Ticket details or the contact section): open the search and focus it.
  function openContactSearch() {
    if (!$('drawer').classList.contains('ws')) document.querySelector('.d-tabs [data-tab="details"]')?.click();
    const box = $('ctSearchBox');
    if (!box) { $('sitePod')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    const fold = box.closest('details'); if (fold) fold.open = true;
    box.hidden = false; box._show?.();
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => $('ctSearch')?.focus({ preventScroll: true }), 250);
  }
  // Two-tap confirm on the same button (no browser dialogs).
  function confirmInline(b, label) {
    if (b.dataset.armed) return true;
    b.dataset.armed = '1'; const old = b.textContent; b.textContent = label; b.classList.add('armed');
    setTimeout(() => { delete b.dataset.armed; b.textContent = old; b.classList.remove('armed'); }, 3000);
    return false;
  }
  async function setContact(t, contactId) {
    try {
      const r = await api(`/tickets/${t.id}/contact`, { method: 'POST', body: { contactId } });
      toast(`Contact is now ${r.contact}`);
      await load(true); if (qType() === 'mine') await loadMine(true);
      if (state.openId === t.id) { openTicket(t.id); setTimeout(() => document.querySelector('.d-tabs [data-tab="details"]')?.click(), 400); }
    } catch (err) { toast(err.message, true); }
  }
  // Hudu (section 20, changed Nov 30 by Della): every Hudu link opens the company in ONE browser tab named
  // "acme-hudu". The first click opens a new tab; later clicks reuse that tab and load the new company's
  // page in it. Hudu can't sit inside Dispatch (it sends X-Frame-Options: SAMEORIGIN); technicians sign in
  // to Hudu in that tab once (no API key).
  const HUDU_TAB = 'acme-hudu';
  // Ticket rail › Agreements: the client's ConnectWise agreements, read-only (ConnectWise stays the
  // source). The agreement this ticket is on comes first and is marked. Loaded when the tab is opened.
  const agCache = new Map();
  const agDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  async function loadAgreements(t, box, fresh = false) {
    if (!box || (box.dataset.loaded === String(t.id) && !fresh)) return;
    box.dataset.loaded = String(t.id);
    const key = `${t.companyId || 0}|${t.company}|${t.agreementId || ''}`;
    const hit = !fresh && agCache.get(key);
    if (!hit) sectionState(box, 'loading', { lines: 4 });
    let d;
    try {
      d = hit && Date.now() - hit.at < 120000 ? hit.d : await api(`/companies/${t.companyId || 0}/agreements?name=${encodeURIComponent(t.company || '')}${t.agreementId ? `&agreement=${t.agreementId}` : ''}`, { signal: latest(`agreements:${t.id}`) });
    } catch (e) {
      if (aborted(e)) return;
      box.dataset.loaded = '';
      sectionState(box, 'error', { msg: plainErr(e, 'agreements'), retry: () => loadAgreements(t, box, true) });
      return;
    }
    agCache.set(key, { d, at: Date.now() });
    if (!box.isConnected) return;
    const head = `<div class="ag-head"><h3>Agreements <span class="ag-co">${esc(t.company || '')}</span></h3>${d.source === 'sample' ? '<span class="sample-tag">Sample</span>' : ''}</div>`;
    if (d.status === 'failed') { box.innerHTML = head; const m = document.createElement('div'); box.appendChild(m); sectionState(m, 'error', { msg: d.error, retry: () => loadAgreements(t, box, true) }); return; }
    if (d.status === 'not-linked') { box.innerHTML = `${head}<p class="hint">This ticket’s company isn’t matched to a ConnectWise company yet, so there are no agreements to show.</p>`; return; }
    if (d.status === 'none') { box.innerHTML = `${head}<p class="hint">No agreements on file for ${esc(t.company || 'this company')} in ConnectWise.</p>${t.agreement ? '' : '<p class="hint">Work on this ticket isn’t covered by an agreement.</p>'}`; return; }
    const card = (a) => `<article class="ag-card${a.active ? '' : ' ag-off'}${a.onTicket ? ' ag-this' : ''}">
        <div class="ag-top"><b class="ag-name">${esc(a.name)}</b>${a.onTicket ? '<span class="ag-pill ag-pill-this">This Ticket</span>' : ''}<span class="ag-pill ${a.active ? 'ag-pill-ok' : 'ag-pill-off'}">${esc(a.status)}</span></div>
        <div class="ag-meta">${[a.type && esc(a.type), a.start && `Since ${esc(agDate(a.start))}`, a.end ? `${a.active ? 'Ends' : 'Ended'} ${esc(agDate(a.end))}` : a.active ? 'No end date' : ''].filter(Boolean).join(' · ')}</div>
        ${a.coverage.length || a.allowance ? `<dl class="ag-dl">${a.coverage.length ? `<div><dt>Covers</dt><dd>${esc(a.coverage.join(', '))}</dd></div>` : ''}${a.allowance ? `<div><dt>Allowance</dt><dd>${esc(a.allowance)}</dd></div>` : ''}</dl>` : ''}
        ${a.additions.length ? `<details class="ag-adds"${a.onTicket || d.agreements.length === 1 ? ' open' : ''}><summary>${a.additions.length} ${a.additions.length === 1 ? 'Product' : 'Products'}</summary><ul>${a.additions.map((x) => `<li><span>${esc(x.name)}${x.description ? ` <small>${esc(x.description)}</small>` : ''}</span>${x.qty ? `<b>${fmt(x.qty)}</b>` : ''}</li>`).join('')}</ul></details>` : ''}
        ${a.url ? `<a class="ag-open" href="${esc(a.url)}" target="_blank" rel="noopener">Open in ConnectWise ↗</a>` : ''}
      </article>`;
    const onTkt = t.agreement && !d.agreements.some((a) => a.onTicket) ? `<p class="hint">This ticket is on <b>${esc(t.agreement)}</b>.</p>` : !t.agreement && d.source === 'live' ? '<p class="hint">This ticket isn’t on an agreement.</p>' : '';
    box.innerHTML = `${head}${onTkt}<div class="ag-list">${d.agreements.map(card).join('')}</div>`;
  }
  async function openHudu(t) {
    const show = (w) => { try { w?.focus(); } catch { /* ignore */ } };
    const cached = siteCache.get(t.company)?.d?.hudu?.url;
    if (cached) { show(window.open(cached, HUDU_TAB)); return; } // new tab, or the Hudu tab moved to this page
    // Not cached: claim the tab during the click (pop-up blockers allow it only then), then point it at Hudu.
    const w = window.open('', HUDU_TAB);
    // Only close it if we just opened a blank one; an existing Hudu tab (another site, so unreadable) stays.
    const dropIfBlank = () => { try { if (w && w.location.href === 'about:blank') w.close(); } catch { /* it's the user's Hudu tab: leave it */ } };
    let d; try { d = await getSite(t); } catch (err) { dropIfBlank(); toast(err.message, true); return; }
    if (d.hudu.url) {
      try { w.location.href = d.hudu.url; show(w); } catch { show(window.open(d.hudu.url, HUDU_TAB)); }
      return;
    }
    dropIfBlank();
    askHuduLink(t, d);
  }
  function askHuduLink(t, d) {
    openInfo('Hudu link', `<p>${d.hudu.api ? `Hudu didn’t find <b>${esc(t.company)}</b>.` : `There’s no Hudu link for <b>${esc(t.company)}</b> yet.`} Open the company in Hudu, copy the address from the browser, and paste it here once. Everyone on the team gets it.</p>
      ${d.hudu.id ? `<p class="hint">Hudu company: ${esc(d.hudu.name || t.company)} (id ${d.hudu.id})</p>` : ''}
      <form id="huduForm" class="hudu-form"><input id="huduUrl" type="url" placeholder="${esc(d.hudu.base || 'https://yourcompany.huducloud.com')}/c/…" required><button class="btn" type="submit">Save &amp; Open</button></form>
      ${d.hudu.base ? `<p class="hint"><a href="${esc(d.hudu.base)}" target="acme-hudu">Open Hudu</a></p>` : ''}`);
    $('huduUrl').focus();
    $('huduForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = $('huduUrl').value.trim();
      try { await api('/site', { method: 'PUT', body: { company: t.company, huduUrl: url } }); siteCache.delete(t.company); closeInfo(); window.open(url, HUDU_TAB)?.focus(); toast(`Saved the Hudu link for ${t.company}`); }
      catch (err) { toast(err.message, true); }
    });
  }

  // Every other ticket: 📍 Assign me = assign you (if you aren't on it) + In Progress, which takes it
  // out of the board rotation (2026-11-25).
  let drawerT = null;
  const isMineT2 = (t) => !!t?.resources?.some((r) => String(r.member).toLowerCase() === meId());
  async function assignPinClick(t) {
    if (myWorking()?.id === t.id) { await hdPinClick(t); return; }
    const b = $('dOnsite'); if (b) { b.disabled = true; b.innerHTML = '📍 <span class="pin-lbl">Assigning…</span>'; }
    const done = await takeTicket(t.id);
    if (done.length) {
      toast(`#${t.id} · ${done.join(' · ')}`);
      await load(true); if (qType() === 'mine') await loadMine(true);
      if (state.openId === t.id) openTicket(t.id);
    } else if (state.openId === t.id) renderOnsiteDrawerBtn();
  }
  // In the ticket panel: "I'm on this one" while you're on site, or on a Helpdesk ticket (2026-11-25).
  const isHelpdeskBoard = (name) => /help\s*-?\s*desk/i.test(String(name || ''));
  function renderOnsiteDrawerBtn() {
    renderOsDrawerDock();
    const b = $('dOnsite');
    if (!b) return;
    const v = myVisit();
    const on = !!v?.site && String(b.dataset.company || '').toLowerCase() === String(v.site.company).toLowerCase();
    if (!on && !v?.on && isHelpdeskBoard(b.dataset.board)) {
      // Helpdesk: mark the ticket you're on (shows next to your green pill). Checks you in if you weren't.
      if (!presenceData && !presenceBusy) loadPresence().then(() => { if ($('dOnsite') === b) renderOnsiteDrawerBtn(); });
      const curId = myWorking()?.id;
      const cur = curId != null && curId === state.openId;
      b.dataset.mode = 'hd'; b.hidden = false;
      b.innerHTML = cur ? '📍 <span class="pin-lbl">Working on This</span>' : '📍 <span class="pin-lbl">Work on This</span>';
      b.classList.toggle('pinned', cur);
      b.setAttribute('aria-pressed', String(cur));
      b.title = cur ? 'The ticket you’re working on (shows on the Helpdesk Checked in row). Tap to stop.'
        : `Assigns you, sets it to In Progress, and shows it next to your name on the Helpdesk Checked in row${presenceData?.me?.helpdesk ? '' : ' (checks you in to the Helpdesk)'}`;
      b.disabled = false;
      return;
    }
    if (!on) {
      // Any other ticket: Assign me (+ In Progress).
      const t = drawerT && drawerT.id === state.openId ? drawerT : null;
      b.dataset.mode = 'assign';
      b.hidden = !t || !t.writes || !!t.closed;
      if (b.hidden) return;
      const done = myWorking()?.id === t.id;
      b.innerHTML = done ? '📍 <span class="pin-lbl">Working on This</span>' : '📍 <span class="pin-lbl">Work on This</span>';
      b.classList.toggle('pinned', done);
      b.setAttribute('aria-pressed', String(done));
      b.title = done ? 'Your active ticket. Tap to stop: takes you off it and keeps its status.'
        : `Assigns you, sets it to In Progress and makes it your active ticket${myWorking() ? ` (#${myWorking().id} is turned off)` : ''}`;
      b.disabled = false;
      return;
    }
    b.dataset.mode = 'os';
    b.hidden = false;
    const cur = onsiteData?.me?.current?.id === state.openId;
    b.innerHTML = cur ? '📍 <span class="pin-lbl">Working on this</span>' : '📍 <span class="pin-lbl">Assign &amp; start</span>';
    b.classList.toggle('pinned', !!cur);
    b.setAttribute('aria-pressed', String(!!cur));
    b.title = cur ? 'Your active ticket at this site. Tap to stop working on it.' : 'Assigns you, sets it to In Progress, and makes it your active ticket at this site';
    b.disabled = false;
  }

  // ---------- Quick schedule (Client Engineers and the ticket panel) ----------
  // ---------- Scheduler (sections 13 and 16) ----------
  // One compact scheduler from the ticket card and detail. Schedule For: Me (default) or Another
  // Technician (current assignees first). The proposed time is the selected person's next open slot in
  // their own work hours (server, /schedule/next-open). Reschedule goes straight to one booking and shows
  // the old and new times together. Nothing is saved until the named button is pressed.
  let schId = null, schMembers = null, schWhere = null;
  const sch = { who: null, entry: null, slot: null, mode: 'next', assignees: [], seq: 0, idem: null };
  const myTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fmtIn = (iso, tz) => new Intl.DateTimeFormat([], { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso));
  function schFirst(m) { return (m?.name || '').split(' ')[0] || 'Them'; }
  function schSetFor(kind) {
    document.querySelectorAll('#schFor button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.for === kind)));
    $('schPickWrap').hidden = kind !== 'other';
    if (kind === 'me') { sch.who = schMembers?.find((m) => m.identifier.toLowerCase() === meId()) || { identifier: meId(), name: 'Me', id: null }; schRefresh(); }
    else { sch.who = null; $('schPick').value = ''; $('schNext').innerHTML = '<span class="hint">Pick a technician to see their next open time.</span>'; schLabel(); setTimeout(() => $('schPick').focus(), 30); }
  }
  function schLabel() {
    const me = sch.who && sch.who.identifier?.toLowerCase() === meId();
    $('schSave').textContent = sch.entry ? `Move ${me ? 'My' : schFirst(sch.who) + '’s'} Visit` : !sch.who ? 'Schedule' : me ? 'Schedule Me' : `Schedule ${schFirst(sch.who)}`;
    $('schSave').disabled = !sch.who || (sch.mode === 'next' && !sch.slot);
  }
  async function schRefresh() {
    const seq = ++sch.seq;
    sch.slot = null; schLabel(); $('schErr').textContent = '';
    if (!sch.who) return;
    $('schNext').innerHTML = '<span class="hint">Finding the next open time…</span>';
    let r;
    try { r = await api(`/schedule/next-open?member=${encodeURIComponent(sch.who.identifier)}&minutes=${Number($('schLen').value)}${sch.entry ? `&excludeEntryId=${sch.entry.id}` : ''}`); }
    catch (err) { if (seq === sch.seq) $('schNext').innerHTML = `<p class="adm-err">⚠ ${esc(err.message)}</p>`; return; }
    if (seq !== sch.seq) return; // a newer pick or length won
    sch.tz = r.tz || null;
    if (r.notSet) {
      const me = sch.who.identifier.toLowerCase() === meId();
      $('schNext').innerHTML = `<div class="sch-notset"><b>Work Schedule Not Set</b><span class="hint">${me ? 'Set your hours so Dispatch can suggest times that fit your shift.' : `${esc(sch.who.name)} hasn’t saved work hours yet. Use Other Time, or ask them to set Preferences › Work Schedule.`}</span>${me ? '<button type="button" class="btn ghost sm" id="schSetHours">Set Work Schedule</button>' : ''}</div>`;
      $('schSetHours')?.addEventListener('click', () => { closeSchedule(); openSettings('work'); document.getElementById('setWork')?.scrollIntoView({ block: 'center' }); });
      schOther(true); return;
    }
    if (!r.slot) { $('schNext').innerHTML = '<span class="hint">No open time fits in the next three weeks. Use Other Time.</span>'; schOther(true); return; }
    sch.slot = r.slot;
    const differ = r.tz && r.tz !== myTz();
    $('schNext').innerHTML = `<div class="sch-slot"><span class="sch-lbl">${sch.entry ? 'Proposed New Time' : 'Next Open'}</span><b>${esc(fmtIn(r.slot.start, r.tz))}</b>${differ ? `<span class="hint">Your time: ${esc(fmtIn(r.slot.start, myTz()))}</span>` : ''}</div>`;
    if (sch.mode !== 'other') sch.mode = 'next';
    schLabel();
  }
  function schOther(on) {
    sch.mode = on ? 'other' : 'next';
    $('schOther').hidden = !on;
    $('schOtherBtn').textContent = on ? 'Use Next Open' : 'Other Time';
    if (on) {
      const tz = sch.tz;
      $('schOtherHint').textContent = tz && tz !== myTz() ? `Times here are your time (${myTz()}). ${schFirst(sch.who)} works in ${tz}.` : '';
      if (!$('schStart').value) $('schStart').value = '09:00';
    }
    schLabel(); $('schSave').disabled = !sch.who;
  }
  // opts.entry: { id, start, end, member } to reschedule that booking.
  async function openSchedule(id, opts = {}) {
    schId = id; sch.entry = opts.entry || null; sch.idem = null; sch.mode = 'next';
    const t = (state.data?.tickets || []).find((x) => x.id === id) || (mineData?.tickets || []).find((x) => x.id === id) || (state.ticket?.id === id ? state.ticket : null);
    $('schId').textContent = `#${id}`;
    $('schTitle').textContent = t ? shortText(t.summary, 60) : 'Schedule';
    $('sch').hidden = false; $('schScrim').hidden = false; $('schErr').textContent = '';
    schOther(false);
    const daysOut = []; let d = new Date(); d.setHours(0, 0, 0, 0);
    while (daysOut.length < 5) { d = addDays(d, 1); if (d.getDay() !== 0 && d.getDay() !== 6) daysOut.push(new Date(d)); }
    const all = [dayStart(new Date()), ...daysOut];
    $('schDate').value = localDate(daysOut[0]);
    $('schDays').innerHTML = all.map((x, i) => `<button type="button" data-d="${localDate(x)}" aria-pressed="${i === 1}">${i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : x.toLocaleDateString([], { weekday: 'short' })}<small>${x.toLocaleDateString([], { month: 'numeric', day: 'numeric' })}</small></button>`).join('');
    $('schDays').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { $('schDate').value = b.dataset.d; $('schDays').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }));
    try {
      if (!schMembers) [schMembers, schWhere] = await Promise.all([api('/members'), api('/locations')]);
      $('schWhere').innerHTML = schWhere.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
      const onsiteW = schWhere.find((w) => /on-?site/i.test(w.name));
      if (qConf().id === 'onsite' && onsiteW) $('schWhere').value = String(onsiteW.id);
    } catch { schMembers = schMembers || []; }
    // Assignees first, then the rest of the roster.
    const ids = String(t?.resources || '').toLowerCase().split(/\s*,\s*/).filter(Boolean).concat((t?.resources && Array.isArray(t.resources) ? t.resources.map((r) => String(r.member).toLowerCase()) : []));
    sch.assignees = [...new Set(ids)];
    const sorted = [...schMembers].sort((a, b) => (sch.assignees.includes(b.identifier.toLowerCase()) - sch.assignees.includes(a.identifier.toLowerCase())) || a.name.localeCompare(b.name));
    $('schPeople').innerHTML = sorted.map((m) => `<option value="${esc(m.name)}">${sch.assignees.includes(m.identifier.toLowerCase()) ? 'On this ticket' : ''}</option>`).join('');
    // Reschedule: straight to that technician's booking, old and new time together.
    $('schResched').hidden = !sch.entry;
    if (sch.entry) {
      const m = schMembers.find((x) => x.identifier.toLowerCase() === String(sch.entry.member).toLowerCase()) || { identifier: sch.entry.member, name: sch.entry.name || sch.entry.member };
      $('schFor').hidden = true; $('schPickWrap').hidden = true;
      sch.who = m;
      const len = sch.entry.end ? Math.round((new Date(sch.entry.end) - new Date(sch.entry.start)) / 60000) : 60;
      const opt = [...$('schLen').options].find((o) => Number(o.value) === len); if (opt) $('schLen').value = opt.value;
      $('schResched').innerHTML = `<b>Reschedule ${esc(m.name)}</b><span>Old time: ${esc(new Date(sch.entry.start).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span>`;
      schRefresh();
    } else {
      $('schFor').hidden = false;
      const forOther = opts.member && opts.member.toLowerCase() !== meId();
      if (forOther) { schSetFor('other'); const m = schMembers.find((x) => x.identifier.toLowerCase() === opts.member.toLowerCase()); if (m) { $('schPick').value = m.name; sch.who = m; schRefresh(); } }
      else schSetFor('me');
    }
  }
  function closeSchedule() { $('sch').hidden = true; $('schScrim').hidden = true; sch.seq++; }
  $('schClose').addEventListener('click', closeSchedule);
  $('schScrim').addEventListener('click', closeSchedule);
  document.querySelectorAll('#schFor button').forEach((b) => b.addEventListener('click', () => schSetFor(b.dataset.for)));
  $('schPick').addEventListener('input', () => {
    const v = $('schPick').value.trim().toLowerCase();
    const m = schMembers?.find((x) => x.name.toLowerCase() === v || x.identifier.toLowerCase() === v);
    if (m && m !== sch.who) { sch.who = m; schRefresh(); } else if (!m) { sch.who = null; schLabel(); }
  });
  $('schLen').addEventListener('change', () => schRefresh());
  $('schOtherBtn').addEventListener('click', () => schOther(sch.mode !== 'other'));
  $('schDate').addEventListener('change', () => $('schDays').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.d === $('schDate').value))));
  $('sch').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sch.who || $('sch').dataset.busy) return;
    let start, end;
    if (sch.mode === 'next' && sch.slot) { start = new Date(sch.slot.start); end = new Date(sch.slot.end); }
    else {
      start = new Date(`${$('schDate').value}T${$('schStart').value}`);
      if (isNaN(start)) { $('schErr').textContent = 'Pick a date and start time.'; return; }
      end = new Date(start.getTime() + Number($('schLen').value) * 60000);
    }
    const body = { memberId: sch.who.id || undefined, start: start.toISOString(), end: end.toISOString(), whereId: Number($('schWhere').value) || null, ...(sch.entry ? { entryId: sch.entry.id } : {}) };
    $('sch').dataset.busy = '1'; $('schSave').disabled = true; $('schErr').textContent = '';
    sch.idem = sch.idem || newKey(); // a retry of the same booking can't create a duplicate
    try {
      const r = await scheduleApi(`/tickets/${schId}/schedule`, body);
      const when = `${start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      toast(r?.mode === 'moved' ? `${sch.who.name || 'Visit'} moved to ${when}` : `#${schId}: ${sch.who.name || 'you'} scheduled ${when}`);
      closeSchedule();
      load(true);
      if (state.openId === schId) openTicket(schId);
    } catch (err) { $('schErr').textContent = `${err.message} Nothing was changed; the old booking stays.`; }
    delete $('sch').dataset.busy; schLabel();
  });

  // ---------- company filter (top of the page): show one company's tickets ----------
  // Default is all companies. The choice survives reloads in this browser tab
  // (sessionStorage) until you clear it; a new tab or visit starts on All companies.
  const company = { name: '', data: null, loading: false, seq: 0, items: [], sel: 0, timer: null, server: [], listOpen: lsGet('coListOpen') !== '0' };
  const isCompany = (t) => String(t.company || '').toLowerCase() === company.name.toLowerCase();
  function knownCompanies() {
    const here = new Map();
    const scope = (() => { const keep = company.name; company.name = ''; const r = state.view === 'queue' && qType() === 'tickets' ? scoped() : []; company.name = keep; return r; })();
    scope.forEach((t) => { if (t.company) here.set(t.company, (here.get(t.company) || 0) + 1); });
    const all = new Map(here);
    [...(state.data?.tickets || []), ...(mineData?.tickets || [])].forEach((t) => { if (t.company && !all.has(t.company)) all.set(t.company, 0); });
    (state.data?.incidents || []).forEach((i) => { if (i.client && !all.has(i.client)) all.set(i.client, 0); });
    return { here, all };
  }
  function renderCoList() {
    const q = $('coInput').value.trim().toLowerCase();
    const { here, all } = knownCompanies();
    let names = [...all.keys()];
    company.server.forEach((n) => { if (!all.has(n)) names.push(n); });
    if (q) names = names.filter((n) => n.toLowerCase().includes(q));
    names.sort((a, b) => (q ? (b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)) : 0) || (here.get(b) || 0) - (here.get(a) || 0) || a.localeCompare(b));
    names = names.slice(0, 40);
    company.items = [{ name: '' }, ...names.map((name) => ({ name, count: here.get(name) || 0 }))];
    company.sel = Math.min(company.sel, company.items.length - 1);
    const tabName = state.view === 'queue' ? (qConf().name || '') : '';
    $('coList').innerHTML = company.items.map((x, i) => x.name
      ? `<div class="co-opt" role="option" data-i="${i}" aria-selected="${i === company.sel}"><span>${esc(x.name)}</span>${x.count ? `<span class="co-n" title="Open tickets on ${esc(tabName)}">${x.count}</span>` : ''}</div>`
      : `<div class="co-opt all" role="option" data-i="0" aria-selected="${company.sel === 0}"><span>All companies</span>${!company.name ? '<span class="co-n">✓</span>' : ''}</div>`).join('')
      + (q.length >= 2 && !names.length ? '<div class="co-empty">Searching ConnectWise…</div>' : '');
    $('coList').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }
  function openCoPop() {
    $('coPop').hidden = false; $('coBtn').setAttribute('aria-expanded', 'true');
    $('coInput').value = ''; company.server = []; company.sel = 0;
    renderCoList(); $('coInput').focus();
  }
  function closeCoPop() { $('coPop').hidden = true; $('coBtn').setAttribute('aria-expanded', 'false'); }
  function setCompany(name) {
    closeCoPop();
    company.name = name || '';
    company.data = null;
    try { if (company.name) sessionStorage.setItem('gauges.company', company.name); else sessionStorage.removeItem('gauges.company'); } catch { /* private mode */ }
    $('coLabel').textContent = company.name || 'All Companies';
    $('coBtn').classList.toggle('on', !!company.name);
    $('coClear').hidden = !company.name;
    state.limit = PAGE;
    if (state.filters.company) delete state.filters.company;
    if (company.name) loadCompanyTickets();
    if (state.view === 'queue') renderAll(); else renderCompanyCard();
    if (state.view === 'admin') renderAdmin();
    if (qType() === 'mine') renderMine();
  }
  async function loadCompanyTickets(fresh) {
    const name = company.name, seq = ++company.seq;
    company.loading = true; renderCompanyCard();
    try {
      const d = await api(`/company-tickets?${name ? `company=${encodeURIComponent(name)}` : 'all=1'}${fresh ? '&fresh=1' : ''}`);
      if (seq !== company.seq) return;
      company.data = d;
    } catch (err) { if (seq === company.seq) company.data = { error: err.message, tickets: [], all: !name, company: name }; }
    company.loading = false;
    renderCompanyCard();
  }
  function renderCompanyCard() {
    const card = $('coCard');
    // Shown when a company is picked, and always on the Onsite tab (All companies = everyone's tickets).
    // (The Onsite tab no longer shows it for All companies: the onsite table replaces it — Della's mockup.)
    const show = state.view === 'queue' && !!company.name;
    card.hidden = !show;
    if (!show) return;
    card.style.order = -1;
    // Data for the wrong scope (e.g. company tickets, now All companies)? Load the right set.
    if (!company.loading && (!company.data || !!company.data.all !== !company.name || (company.name && company.data.company !== company.name))) { company.data = null; loadCompanyTickets(); }
    const d = company.data;
    $('coTitle').textContent = company.name || 'All Companies';
    $('coAll').hidden = !company.name;
    const here = state.view === 'queue' && qType() === 'tickets' ? scoped().length : null;
    const tab = qConf().name || 'this board';
    if (company.loading && !d) { $('coSub').textContent = 'Loading this company’s tickets…'; $('coBody').innerHTML = '<tr><td colspan="7"><div class="skeleton"></div></td></tr>'; return; }
    if (d?.error) { $('coSub').textContent = `Couldn’t load tickets: ${d.error}`; $('coBody').innerHTML = ''; return; }
    const list = d?.tickets || [];
    const boards = [...new Set(list.map((t) => t.board))];
    $('coSub').innerHTML = !company.name ? `${fmt(list.length)} open tickets on every board · pick a company at the top left to see one site` : `${fmt(list.length)} open ticket${list.length === 1 ? '' : 's'} on every board${boards.length ? ` (${boards.map(esc).join(', ')})` : ''}`
      + (!company.name ? '' : here != null ? ` · <b>${fmt(here)}</b> on ${esc(tab)}` : qType() === 'gauges' ? ' · gauges below still show the whole team' : '')
      + (!company.name ? '' : qType() === 'tickets' ? ' · lists and open counts below show only this company (closed counts and team gauges are the whole team)' : qType() === 'mine' ? ' · My tickets shows only this company' : qType() === 'incidents' ? ' · incidents below show only this company' : '');
    $('coToggle').textContent = company.listOpen ? 'Hide list' : `Show list (${list.length})`;
    $('coToggle').setAttribute('aria-expanded', String(company.listOpen));
    // Onsite tab: three lists side by side — Onsite, Helpdesk, and everything for this site.
    const threeUp = qConf().id === 'onsite';
    $('coToggle').hidden = threeUp;
    $('coListWrap').hidden = !company.listOpen || threeUp;
    $('coCols').hidden = !threeUp;
    if (threeUp) {
      const boardsOf = (id) => new Set((state.data?.queues?.find((q) => q.id === id)?.boards || []).map((b) => b.toLowerCase()));
      const onsiteB = boardsOf('onsite'), helpB = boardsOf('helpdesk');
      const cols = [
        { title: 'Onsite', hint: [...onsiteB].length ? 'Onsite board' : '', rows: list.filter((t) => onsiteB.has(String(t.board).toLowerCase())) },
        { title: 'Helpdesk', hint: 'Helpdesk boards', rows: list.filter((t) => helpB.has(String(t.board).toLowerCase())) },
        { title: 'All tickets', hint: company.name ? 'every board for this site' : 'every board, every company', rows: list, all: true },
      ];
      const show = Math.min(2, Number(lsGet('coColShow') || 0));
      $('coCols').dataset.show = show;
      $('coCols').innerHTML = `<div class="seg co-switch" role="group" aria-label="List">${cols.map((c, i) => `<button type="button" data-i="${i}" aria-pressed="${i === show}">${esc(c.title)} <span class="v-n">${c.rows.length}</span></button>`).join('')}</div>` + cols.map((c, i) => `<section class="co-col${c.all ? ' all' : ''}" data-i="${i}">
        <header><h3>${esc(isPhone() && i === 0 ? 'Open tickets' : c.title)} <span class="count-pill">${c.rows.length}</span></h3><span class="hint">${esc(c.hint)}</span></header>
        <ul>${c.rows.map((t) => isPhone() ? `<li tabindex="0" data-id="${t.id}" class="m-tk${state.openId === t.id ? ' selected' : ''}">
          <div class="m-tk-1"><span class="t-id">#${t.id}</span>${mDue(t)}</div>
          <div class="m-tk-2">${esc(prettyTitle(t))}</div>
          <div class="m-tk-3">${esc([company.name ? null : t.company, c.all ? t.board : null].filter(Boolean).join(' · ') || t.status)}</div></li>` : `<li tabindex="0" data-id="${t.id}" class="${slaRow(t)}${state.openId === t.id ? ' selected' : ''}">
          <div class="co-r1"><span class="t-id">#${t.id}</span><span class="co-sum">${esc(t.summary)}</span>${t.resolveBy && !isPhone() ? `<span class="co-due">${dueCell(t)}</span>` : ''}</div>
          <div class="co-r2${isPhone() ? ' m-2' : ''}"><span class="m-meta">${esc([company.name ? null : t.company, c.all ? t.board : null, t.status, t.contact, t.resources || t.tech || 'Unassigned'].filter(Boolean).join(' · '))}</span>${t.resolveBy && isPhone() ? `<span class="co-due">${dueCell(t)}</span>` : ''}</div></li>`).join('')
          || `<li class="empty">No open ${esc(c.title === 'All tickets' ? '' : c.title + ' ')}tickets.</li>`}</ul></section>`).join('');
      $('coCols').querySelectorAll('.co-switch button').forEach((b) => b.addEventListener('click', () => { lsSet('coColShow', b.dataset.i); renderCompanyCard(); }));
      $('coCols').querySelectorAll('li[data-id]').forEach((li) => {
        li.addEventListener('click', () => openTicket(Number(li.dataset.id)));
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') openTicket(Number(li.dataset.id)); });
      });
    }
    $('coBody').innerHTML = list.map((t) => `<tr tabindex="0" data-id="${t.id}" class="${slaRow(t)}${state.openId === t.id ? ' selected' : ''}">
      <td class="t-id">${t.id}</td><td>${esc(t.summary)}</td><td>${esc(t.board)}</td><td>${esc(t.status)}</td><td>${esc(t.contact) || '—'}</td><td>${esc(t.resources || t.tech) || '<span class="hint">Unassigned</span>'}</td>
      <td class="num">${t.resolveBy ? dueCell(t) : '—'}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No open tickets for this company.</td></tr>';
    bindRows(card);
  }
  $('coBtn').addEventListener('click', () => ($('coPop').hidden ? openCoPop() : closeCoPop()));
  $('coClear').addEventListener('click', () => setCompany(''));
  $('coAll').addEventListener('click', () => setCompany(''));
  $('coToggle').addEventListener('click', () => { company.listOpen = !company.listOpen; lsSet('coListOpen', company.listOpen ? '1' : '0'); renderCompanyCard(); });
  $('coInput').addEventListener('input', () => {
    company.sel = $('coInput').value.trim() ? 1 : 0;
    renderCoList();
    const q = $('coInput').value.trim();
    clearTimeout(company.timer);
    if (q.length < 2) return;
    company.timer = setTimeout(async () => {
      try {
        const r = await api('/companies?q=' + encodeURIComponent(q));
        if ($('coInput').value.trim() !== q) return;
        company.server = r.map((c) => c.name);
        renderCoList();
        if (!company.items.slice(1).length) $('coList').insertAdjacentHTML('beforeend', '<div class="co-empty">No companies match.</div>');
      } catch { /* local matches only */ }
    }, 220);
  });
  $('coInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      company.sel = (company.sel + (e.key === 'ArrowDown' ? 1 : -1) + company.items.length) % company.items.length;
      renderCoList();
    } else if (e.key === 'Enter') { e.preventDefault(); const x = company.items[company.sel]; if (x) setCompany(x.name); }
    else if (e.key === 'Escape') { e.stopPropagation(); closeCoPop(); $('coBtn').focus(); }
  });
  $('coList').addEventListener('mousedown', (e) => { const o = e.target.closest('.co-opt'); if (!o) return; e.preventDefault(); setCompany(company.items[Number(o.dataset.i)]?.name || ''); });
  document.addEventListener('pointerdown', (e) => { if (!$('coPop').hidden && !e.target.closest('#coPick')) closeCoPop(); });

  // ---------- keyboard shortcuts ----------
  const SHORTCUTS = [
    ['J / K', 'Next / previous ticket in the list'], ['Enter', 'Open the highlighted ticket'], ['Esc', 'Close the ticket panel or dialog'],
    ['/', 'Find any ticket by number, title or text'], ['C', 'Pick a company to show only its tickets'], ['1 – 9', 'Switch to board 1–9 (in tab order)'], ['N', 'New ticket, or add a note to the open ticket'], ['Shift + N', 'Add a note or time entry to any ticket'], ['Ctrl + Enter', 'Save in the New panel'], ['M', 'My Time calendar'], ['A', 'Admin dashboard (admins)'], [',', 'Preferences'], ['L', 'Log time up to now'],
    ['R', 'Refresh now'], ['?', 'Show this list'],
  ];
  function visibleRows() {
    return [...document.querySelectorAll('table.tickets tbody tr[data-id]')].filter((r) => r.offsetParent !== null);
  }
  function moveRow(dir) {
    const rows = visibleRows(); if (!rows.length) return;
    const i = rows.indexOf(document.activeElement);
    const next = rows[i < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, i + dir))];
    next.focus(); next.scrollIntoView({ block: 'nearest' });
  }
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.key === 'Escape' && document.querySelector('details.menu[open]')) {
      document.querySelectorAll('details.menu[open]').forEach((m) => m.removeAttribute('open'));
      return;
    }
    if (e.key === 'Escape') {
      if (!$('qk').hidden) { closeQuick(); return; }
      if (!$('infoModal').hidden) closeInfo();
      else if (!$('settings').hidden) closeSettings();
      else if (!$('qt').hidden) closeQuickTime();
      else if (!$('sch').hidden) closeSchedule();
      else if (state.openId && $('drawer').classList.contains('full') && !fullByDefault() && !document.activeElement?.closest('#drawer form')) setFull(false);
      else if (state.openId) leaveTicket();
      return;
    }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (e.key === '/') { e.preventDefault(); openFind(); }
    else if (k === 'j') { e.preventDefault(); moveRow(1); }
    else if (k === 'k') { e.preventDefault(); moveRow(-1); }
    else if (k === 'm') setView(state.view === 'mytime' ? 'queue' : 'mytime');
    else if (k === 'c') { e.preventDefault(); openCoPop(); }
    else if (k === 'n') { e.preventDefault(); openQuick(e.shiftKey ? 'note' : null); }
    else if (k === 'a' && isAdmin) setView(state.view === 'admin' ? 'queue' : 'admin');
    else if (e.key === ',') openSettings();
    else if (k === 'l') quickLogNow();
    else if (k === 'r') $('refresh').click();
    else if (e.key === '?') showShortcuts();
    else if (/^[1-9]$/.test(e.key)) {
      const q = visibleQueues()[Number(e.key) - 1];
      if (q) { if (state.view !== 'queue') { state.queue = q.id; setView('queue'); load(); } else setQueue(q.id); }
    }
  });

  // ---------- Settings (My settings for everyone, Team for admins) ----------
  let isAdmin = false;
  let meInfo = null; // { roles, isTech, isAdmin } from /api/me
  function openSettings(tab) {
    document.querySelector('details.menu[open]')?.removeAttribute('open');
    $('settings').hidden = false; $('setScrim').hidden = false;
    if (tab === 'team' && isAdmin) { closeSettings(); setView('admin'); setAdminPane('users'); return; }
    setTab(tab && tab !== 'me' ? tab : lsGet('prefTab') || 'appearance');
    renderSettings();
    $('setClose').focus();
  }
  function closeSettings() { $('settings').hidden = true; $('setScrim').hidden = true; }
  // Preferences (section 24): Appearance / Helpdesk / Onsite / Work Schedule / Account. Team-wide
  // controls stay in Admin. Everything here is saved to your profile (the theme mode is per device).
  function setTab(tab) {
    if (!document.querySelector(`#setTabs [data-tab="${tab}"]`)) tab = 'appearance';
    document.querySelectorAll('#setTabs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    document.querySelectorAll('#setMe .set-group').forEach((g) => { g.hidden = g.dataset.group !== tab; });
    $('setMe').hidden = false;
    if (lsGet('prefTab') !== tab) lsSet('prefTab', tab);
  }
  // ---------- Preferences › Work Schedule ----------
  const TZS = ['America/Boise', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Chicago', 'America/Indiana/Indianapolis', 'America/New_York', 'Pacific/Honolulu', 'America/Anchorage'];
  const DAYN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function renderWorkPrefs() {
    const w = workSched() || { tz: TZS.includes(myTz()) ? myTz() : 'America/Boise', days: {} };
    const zones = [...new Set([w.tz, myTz(), ...TZS])];
    $('setTz').innerHTML = zones.map((z) => `<option value="${esc(z)}" ${z === w.tz ? 'selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('');
    $('setDays').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((d) => { const v = w.days[d]; return `<div class="ws-day" data-d="${d}">
      <label class="check"><input type="checkbox" data-on ${v ? 'checked' : ''}> ${DAYN[d]}</label>
      <input type="time" data-a value="${esc(v?.[0] || '08:00')}" step="900" aria-label="${DAYN[d]} start" ${v ? '' : 'disabled'}>
      <span aria-hidden="true">–</span>
      <input type="time" data-b value="${esc(v?.[1] || '17:00')}" step="900" aria-label="${DAYN[d]} end" ${v ? '' : 'disabled'}></div>`; }).join('');
    $('setWorkHint').textContent = workSched() ? '' : 'Work Schedule Not Set. Pick your days and hours.';
    $('setDays').querySelectorAll('input').forEach((x) => x.addEventListener('change', saveWorkPrefs));
  }
  function saveWorkPrefs() {
    const w = { tz: $('setTz').value, days: {} };
    let bad = '';
    $('setDays').querySelectorAll('.ws-day').forEach((row) => {
      const d = Number(row.dataset.d), on = row.querySelector('[data-on]').checked, a = row.querySelector('[data-a]'), b = row.querySelector('[data-b]');
      a.disabled = b.disabled = !on;
      if (!on) { w.days[d] = null; return; }
      if (!a.value || !b.value || hm2min(b.value) <= hm2min(a.value)) { bad = `${DAYN[d]}: end must be after start.`; w.days[d] = null; return; }
      w.days[d] = [a.value, b.value];
    });
    if (bad) { $('setWorkHint').textContent = bad; return; }
    if (!Object.values(w.days).some(Boolean)) { lsDel('workSchedule'); $('setWorkHint').textContent = 'Work Schedule Not Set. Pick your days and hours.'; return; }
    lsSet('workSchedule', JSON.stringify(w));
    $('setWorkHint').textContent = 'Saved';
    if (state.view === 'mytime') renderMyTime();
  }
  $('setTz').addEventListener('change', saveWorkPrefs);
  $('setApplyWk').addEventListener('click', () => {
    const mon = $('setDays').querySelector('.ws-day[data-d="1"]');
    const a = mon.querySelector('[data-a]').value, b = mon.querySelector('[data-b]').value;
    [2, 3, 4, 5].forEach((d) => { const r = $('setDays').querySelector(`.ws-day[data-d="${d}"]`); r.querySelector('[data-on]').checked = true; r.querySelector('[data-a]').value = a; r.querySelector('[data-b]').value = b; });
    saveWorkPrefs();
  });
  function renderSettings() {
    renderBoardsMenu();
    renderWorkPrefs();
    renderPalettes();
    document.querySelectorAll('#setDensity button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === (lsGet('rowDensity') || 'comfortable'))));
    document.querySelectorAll('#setHand button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === (lsGet('hand') === 'left' ? 'left' : 'right'))));
    $('setWorkBar').checked = lsGet('workBar') !== '0';
    document.querySelectorAll('#setPioneer button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === (lsGet('holidayRegion') === 'other' ? 'other' : 'utah'))));
    $('setWho').textContent = meInfo?.name ? `${meInfo.name} · ${meInfo.email || ''}` : (meInfo?.email || '');
    document.querySelectorAll('#setTheme button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === themeMode)));
    document.querySelectorAll('#setMtDays button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === mtDaysPref())));
    const qs = state.data?.queues || [];
    const mine = lsGet('defaultQueue') || '';
    const std = qs.find((q) => q.id === state.data?.defaultQueue)?.name || 'standard';
    $('setDefault').innerHTML = `<option value="">Team default (${esc(std)})</option>` + qs.map((q) => `<option value="${esc(q.id)}" ${q.id === mine ? 'selected' : ''}>${esc(q.name)}</option>`).join('');
    $('setFull').checked = lsGet('ticketView') === 'panel';
    const pods = state.data?.pods || knownPods || [];
    // Default Helpdesk Pod (saved per user across devices): All Pods until you choose one.
    const podPref = lsGet('podDefault') || '*';
    $('setPod').innerHTML = `<option value="*">All Pods</option>` + pods.map((p) => `<option value="${esc(p.name)}" ${podPref === p.name ? 'selected' : ''}>${esc(/pod$/i.test(p.name) ? p.name : `${p.name} Pod`)}</option>`).join('');
    $('setPod').value = podPref;
    const stPref = onsiteStatePref();
    $('setOnsiteState').innerHTML = (osw.data?.states || ['Florida', 'Idaho', 'Indiana', 'New Jersey', 'Texas', 'Utah', 'Washington']).map((x) => `<option${x === stPref ? ' selected' : ''}>${esc(x)}</option>`).join('');
    $('alertsMine').checked = lsGet('alertsMine') === '1' && 'Notification' in window && Notification.permission === 'granted';
  }
  $('settingsBtn').addEventListener('click', () => openSettings());
  ['setClose', 'setScrim'].forEach((id) => $(id).addEventListener('click', closeSettings));
  document.querySelectorAll('#setTabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  document.querySelectorAll('#setTheme button').forEach((b) => b.addEventListener('click', () => applyTheme(b.dataset.v)));
  document.querySelectorAll('#setMtDays button').forEach((b) => b.addEventListener('click', () => {
    mt.days = Number(b.dataset.v); lsSet('mtView', mt.days); renderSettings();
    if (state.view === 'mytime') renderMyTime();
  }));
  $('setDefault').addEventListener('change', (e) => {
    if (e.target.value) lsSet('defaultQueue', e.target.value); else lsDel('defaultQueue');
    renderDefaultBtn(); toast(e.target.value ? `${e.target.selectedOptions[0].textContent} is now your default board` : 'Default board cleared');
  });
  $('setPod').addEventListener('change', (e) => { lsSet('podDefault', e.target.value); toast(`Default Helpdesk Pod: ${e.target.selectedOptions[0].textContent}`); });
  $('setOnsiteState').addEventListener('change', (e) => { lsSet('onsiteState', e.target.value); osw.state = null; osw.data = null; osw.key = ''; osw.day = ''; toast(`Default Onsite State: ${e.target.value}`); });
  document.querySelectorAll('#setDensity button').forEach((b) => b.addEventListener('click', () => {
    lsSet('rowDensity', b.dataset.v); document.body.classList.toggle('density-compact', b.dataset.v === 'compact');
    document.querySelectorAll('#setDensity button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  // Phone Hand (Della, Nov 30): right-handed by default; left-handed mirrors the bottom bar, the ticket
  // footer, the onsite bars and the chat tab so the main buttons sit under the left thumb.
  document.querySelectorAll('#setHand button').forEach((b) => b.addEventListener('click', () => {
    lsSet('hand', b.dataset.v); document.body.classList.toggle('hand-left', b.dataset.v === 'left');
    document.querySelectorAll('#setHand button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    document.dispatchEvent(new CustomEvent('dispatch-hand'));
    toast(b.dataset.v === 'left' ? 'Left-handed: main buttons and the chat tab are on the left' : 'Right-handed: main buttons and the chat tab are on the right');
  }));
  document.querySelectorAll('#setPioneer button').forEach((b) => b.addEventListener('click', () => {
    lsSet('holidayRegion', b.dataset.v);
    document.querySelectorAll('#setPioneer button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (state.view === 'mytime') renderMyTime();
  }));
  $('setWorkBar').addEventListener('change', (e) => { lsSet('workBar', e.target.checked ? '1' : '0'); renderWorkBar(); });
  $('setRestore').addEventListener('click', () => {
    applyPalette('lagoon'); applyTheme('auto'); lsSet('rowDensity', 'comfortable'); document.body.classList.remove('density-compact');
    renderSettings(); toast('Original theme restored');
  });
  $('setFull').addEventListener('change', (e) => { lsSet('ticketView', e.target.checked ? 'panel' : 'full'); if (state.openId) setFull(!e.target.checked); });
  $('setTemplates').addEventListener('click', () => { closeSettings(); manageTemplates(() => {}); });
  // ---------- Settings › Admin: users & roles, invites, team settings, Senior columns, connections ----------
  let adminMembers = null;
  const roleName = { tech: 'Technician', admin: 'Admin' };
  // ---------- Settings › Admin › Boards ----------
  const LAYOUT_NAMES = { list: 'Simple List', startNext: 'Start Next Ticket (Helpdesk)', people: 'Column per Person (Senior)', mineAll: 'My Day (Client Engineers)', onsite: 'Onsite Check-Ins (Onsite)' };
  let bd = null; // { base, edits, layouts, cwBoards }
  async function loadBoardsAdmin() {
    sectionState('bdRows', 'loading', { lines: 4, height: 34 });
    try { bd = await api('/manage/boards'); } catch (err) { sectionState('bdRows', 'error', { msg: plainErr(err, 'the boards'), retry: loadBoardsAdmin }); return; }
    $('cwBoardList').innerHTML = bd.cwBoards.map((n) => `<option value="${esc(n)}">`).join('');
    $('bdHint').textContent = bd.saved ? '' : 'Not saved yet: connect the database (DISPATCH_DB) so board changes last after a restart.';
    renderBoardsAdmin();
  }
  function boardRowsData() {
    const rows = bd.base.map((q) => ({ id: q.id, type: q.type, def: q, e: { ...(bd.edits[q.id] || {}) } }));
    Object.entries(bd.edits).filter(([id, o]) => o.custom && !bd.base.some((q) => q.id === id)).forEach(([id, o]) => rows.push({ id, type: 'tickets', def: { name: '', boards: [], layout: 'list' }, e: { ...o } }));
    return rows;
  }
  function renderBoardsAdmin() {
    const rows = boardRowsData();
    $('bdRows').innerHTML = rows.map((r) => {
      const tickets = r.type === 'tickets';
      const gone = !!r.e.hidden;
      return `<div class="bd-row${gone ? ' gone' : ''}" data-id="${esc(r.id)}">
        <div class="bd-top"><input class="bd-name" value="${esc(r.e.name || r.def.name)}" maxlength="40" aria-label="Board name" ${gone ? 'disabled' : ''}>
          ${r.e.custom ? '<span class="tag">Added</span>' : r.type !== 'tickets' ? `<span class="tag">${r.type === 'mine' ? 'My Tickets' : r.type === 'incidents' ? 'Blackpoint + Barracuda' : 'Dashboard'}</span>` : ''}
          <button type="button" class="btn ghost sm bd-rm">${gone ? 'Restore' : r.e.custom ? 'Delete' : 'Remove'}</button></div>
        ${tickets && !gone ? `<div class="bd-more">
          <label>ConnectWise Boards<input class="bd-cw" list="cwBoardList" value="${esc((r.e.boards || r.def.boards || []).join(', '))}" placeholder="e.g. Helpdesk, Tolland (Help Desk)"></label>
          <label>Layout<select class="bd-layout">${bd.layouts.map((l) => `<option value="${l}" ${(r.e.layout || r.def.layout || 'list') === l ? 'selected' : ''}>${esc(LAYOUT_NAMES[l] || l)}</option>`).join('')}</select></label>
        </div>` : gone ? '<div class="hint">Removed for everyone. Restore to bring it back.</div>' : ''}
      </div>`;
    }).join('');
    $('bdRows').querySelectorAll('.bd-row').forEach((row) => {
      const id = row.dataset.id;
      const e = bd.edits[id] = bd.edits[id] || {};
      row.querySelector('.bd-name').addEventListener('input', (ev) => { e.name = ev.target.value; });
      row.querySelector('.bd-cw')?.addEventListener('input', (ev) => { e.boards = ev.target.value.split(',').map((x) => x.trim()).filter(Boolean); });
      row.querySelector('.bd-layout')?.addEventListener('change', (ev) => { e.layout = ev.target.value; });
      row.querySelector('.bd-rm').addEventListener('click', () => {
        if (e.custom && !e.hidden) { if (!confirm(`Delete the board "${e.name || 'New board'}"?`)) return; delete bd.edits[id]; }
        else e.hidden = !e.hidden;
        renderBoardsAdmin();
      });
    });
  }
  $('bdAdd').addEventListener('click', () => {
    if (!bd) return;
    const id = 'b-' + Math.random().toString(36).slice(2, 8);
    bd.edits[id] = { custom: true, name: 'New board', boards: [], layout: 'list' };
    renderBoardsAdmin();
    const row = $('bdRows').querySelector(`[data-id="${id}"]`);
    row?.scrollIntoView({ block: 'center' }); row?.querySelector('.bd-name')?.select();
  });
  $('bdSave').addEventListener('click', async () => {
    // Only send what differs from the standard boards.
    const out = {};
    for (const [id, e] of Object.entries(bd.edits)) {
      const def = bd.base.find((q) => q.id === id);
      const x = {};
      if (e.custom) Object.assign(x, { custom: true, name: e.name || 'New board', boards: e.boards || [], layout: e.layout || 'list' });
      else if (def) {
        if (e.name && e.name !== def.name) x.name = e.name;
        if (e.boards && e.boards.join('|') !== (def.boards || []).join('|')) x.boards = e.boards;
        if (e.layout && e.layout !== def.layout) x.layout = e.layout;
      }
      if (e.hidden) x.hidden = true;
      if (Object.keys(x).length) out[id] = x;
    }
    $('bdSave').disabled = true;
    try {
      bd = await api('/manage/boards', { method: 'PUT', body: { boards: out } });
      renderBoardsAdmin();
      toast('Boards saved for everyone');
      await load(true);
      renderQueues(); renderBoardsMenu();
    } catch (err) { toast(err.message, true); }
    $('bdSave').disabled = false;
  });

  async function loadTeamSettings() {
    $('setTeamHint').textContent = '';
    loadBoardsAdmin();
    if (!adminMembers) {
      api('/manage/members').then((list) => {
        adminMembers = list;
        $('invMembers').innerHTML = list.map((m) => `<option value="${esc(m.email)}">${esc(m.name)}</option>`).join('');
        renderSeniorRows();
      }).catch(() => { adminMembers = []; });
    }
    const loadUsers = () => api('/manage/users').then(renderUsers).catch((err) => sectionState('userList', 'error', { msg: plainErr(err, 'the user list'), retry: loadUsers }));
    if (!$('userList').querySelector('.user-group')) sectionState('userList', 'loading', { lines: 4, height: 30 }); else sectionState('userList', 'refreshing');
    loadUsers();
    api('/manage/settings').then((t) => {
      $('setGoal').value = t.billableGoal; $('setHours').value = t.hoursPerDay;
      seniorPeople = t.seniorPeople || []; renderSeniorRows();
      $('setTeamHint').textContent = t.saved ? '' : 'Not Saved To The Database Yet: team settings last until the site restarts. Preferences stay in each browser until then.';
    }).catch((err) => { $('setTeamHint').textContent = err.message; });
    const loadConn = () => api('/manage/status').then((r) => {
      sectionState('connList', 'ready');
      $('connList').innerHTML = r.connections.map((c) => `<li class="${c.ok ? 'ok' : 'off'}"><span class="conn-dot"></span><div><b>${esc(c.name)}</b><span class="hint">${esc(c.what)}${c.ok ? '' : ` · add ${esc(c.need)}`}</span></div><span class="conn-state">${c.ok ? 'Connected' : 'Not set up'}</span></li>`).join('')
        + `<li class="${r.ticketUpdates ? 'ok' : 'off'}"><span class="conn-dot"></span><div><b>Ticket Updates from Dispatch</b><span class="hint">${r.ticketUpdates ? `On for: ${esc((r.writeFeatures || []).join(', '))}` : 'Read-only. Set ALLOW_TICKET_UPDATES=true and WRITE_FEATURES to turn updates on.'}</span></div><span class="conn-state">${r.ticketUpdates ? 'On' : 'Off'}</span></li>`;
    }).catch((err) => sectionState('connList', 'error', { msg: plainErr(err, 'the connection list'), retry: loadConn }));
    if (!$('connList').querySelector('.conn-dot')) sectionState('connList', 'loading', { lines: 3, height: 30 });
    loadConn();
  }
  // ---------- Admin › User Access ----------
  const STATUS_LABEL = { active: 'Active', pending: 'Pending Verification', inactive: 'Inactive' };
  function inviteMail(u, token) {
    const link = `${location.origin}/invite/${token}`;
    const when = new Date(u.invite.expiresAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const first = (u.name || '').split(' ')[0];
    const subject = 'Verify Email: You’re Invited To Acme Dispatch';
    const body = `Hi${first ? ' ' + first : ''},\n\nYou’ve been added to Acme Dispatch${u.roles.length ? ` as ${u.roles.map((x) => roleName[x]).join(' + ')}` : ''}.\n\nVerify Email: ${link}\n\nOpen the link, sign in with your Acme Microsoft account (${u.email}), and choose Confirm Access.\nThis link works once and expires ${when}.\n`;
    return { link, when, href: `mailto:${encodeURIComponent(u.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` };
  }
  // No mail service (no extra keys): Dispatch opens a ready-to-send message in the admin's Outlook.
  // It can't see whether the message was sent, so the person stays "Pending Verification" until they confirm.
  function showInvite(u, token, verb) {
    const m = inviteMail(u, token);
    $('invDone').hidden = false;
    $('invDone').innerHTML = `<b>${esc(u.name || u.email)} ${verb}.</b> Press Send in the email that opened. If it didn’t open, use Open Email or copy the link.
      <div class="inv-link"><code>${esc(m.link)}</code><button type="button" class="btn ghost sm" id="invCopy">Copy Link</button><a class="btn ghost sm" href="${esc(m.href)}">Open Email</a></div>
      <span class="hint">Works once · expires ${esc(m.when)}</span>`;
    $('invCopy').addEventListener('click', () => { navigator.clipboard?.writeText(m.link).then(() => toast('Link copied')).catch(() => toast(m.link)); });
    location.href = m.href;
  }
  function renderUsers(r) {
    const me = String(meInfo?.email || $('user').textContent || '').toLowerCase();
    $('userNoDb').hidden = r.saved !== false;
    if (r.openDomain) { $('userNoDb').hidden = false; $('userNoDb').textContent = 'For now, until the database is connected, anyone who signs in with a @acme.example account gets in as Technician + Admin without an invitation, and shows up here. Deactivate someone to block them (until the site restarts). Once the database is connected, Dispatch goes back to invitation only.'; }
    $('userNameSync').textContent = r.nameSync ? 'Names come from ConnectWise and stay in step with it.' : 'Names will come from ConnectWise once it’s connected (matched by email).';
    const nameOf = (u) => u.name || adminMembers?.find((m) => m.email === u.email)?.name || '';
    const groups = ['active', 'pending', 'inactive'].map((st) => [st, r.users.filter((u) => u.status === st)]);
    sectionState('userList', 'ready');
    $('userList').innerHTML = groups.map(([st, list]) => `<section class="user-group"><h4>${STATUS_LABEL[st]} <span class="count">${list.length}</span></h4>
      ${list.length ? `<ul class="user-list">${list.map((u) => `<li data-email="${esc(u.email)}" data-status="${st}">
        <div class="u-who"><b>${esc(nameOf(u) || u.email)}</b>${u.nameFrom === 'connectwise' ? ' <span class="tag" title="Name kept in step with ConnectWise">ConnectWise</span>' : ''}${u.email === me ? ' <span class="tag">You</span>' : ''}<span class="hint">${nameOf(u) ? esc(u.email) + ' · ' : ''}${st === 'pending' ? (u.invite?.expired ? 'Invitation expired' : `Invitation expires ${esc(new Date(u.invite?.expiresAt).toLocaleDateString([], { month: 'short', day: 'numeric' }))}`) : u.lastSeen ? `Last in ${esc(ago(u.lastSeen))}` : st === 'active' ? 'Not signed in yet' : 'Deactivated'}</span></div>
        <div class="u-roles">${['tech', 'admin'].map((k) => `<label class="role-pill"><input type="checkbox" data-role="${k}" ${u.roles.includes(k) ? 'checked' : ''} ${k === 'admin' && u.email === me ? 'disabled' : ''}> ${roleName[k]}</label>`).join('')}</div>
        <div class="u-actions">${st === 'pending' ? '<button type="button" class="btn ghost sm" data-act="resend">Resend Verification</button><button type="button" class="btn ghost sm" data-act="revoke">Revoke Invitation</button>'
          : st === 'active' ? (u.email === me ? '' : '<button type="button" class="btn ghost sm" data-act="deactivate">Deactivate</button>')
          : '<button type="button" class="btn ghost sm" data-act="activate">Reactivate</button><button type="button" class="btn ghost sm danger" data-act="remove">Remove</button>'}</div>
      </li>`).join('')}</ul>` : `<p class="hint u-empty">${st === 'pending' ? 'No invitations waiting.' : st === 'inactive' ? 'No deactivated accounts.' : 'No active users.'}</p>`}</section>`).join('');
    $('userList').querySelectorAll('li[data-email]').forEach((li) => {
      const email = li.dataset.email, path = '/manage/users/' + encodeURIComponent(email);
      li.querySelectorAll('input[data-role]').forEach((cb) => cb.addEventListener('change', async () => {
        const roles = [...li.querySelectorAll('input[data-role]:checked')].map((x) => x.dataset.role);
        try { renderUsers(await api(path, { method: 'PATCH', body: { roles } })); toast(`${email}: ${roles.map((x) => roleName[x]).join(' + ') || 'no roles (view only)'}`); }
        catch (err) { toast(err.message, true); cb.checked = !cb.checked; }
      }));
      li.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.act;
        if (act === 'deactivate' && !confirm(`Deactivate ${email}? They lose access on their next click, even if Dispatch is open.`)) return;
        if (act === 'remove' && !confirm(`Remove ${email} from Dispatch?`)) return;
        if (act === 'revoke' && !confirm(`Revoke the invitation for ${email}? The link stops working.`)) return;
        b.disabled = true;
        try {
          if (act === 'resend') { const r2 = await api(path + '/resend', { method: 'POST', body: {} }); renderUsers(r2); showInvite(r2.invited, r2.token, 'has a new link (the old one no longer works)'); }
          else if (act === 'revoke') { renderUsers(await api(path + '/revoke', { method: 'POST', body: {} })); toast('Invitation revoked'); }
          else if (act === 'deactivate' || act === 'activate') { renderUsers(await api(path, { method: 'PATCH', body: { status: act === 'activate' ? 'active' : 'inactive' } })); toast(act === 'activate' ? `${email} reactivated` : `${email} deactivated`); }
          else if (act === 'remove') { renderUsers(await api(path, { method: 'DELETE' })); toast(`${email} removed`); }
        } catch (err) { toast(err.message, true); b.disabled = false; }
      }));
    });
  }
  $('invEmail').addEventListener('change', () => {
    const v = $('invEmail').value.trim().toLowerCase();
    const m = adminMembers?.find((x) => x.name.toLowerCase() === v || x.identifier?.toLowerCase() === v);
    if (m) $('invEmail').value = m.email;
  });
  $('invForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('invEmail').value.trim().toLowerCase();
    const m = adminMembers?.find((x) => x.email === raw || x.name.toLowerCase() === raw || x.identifier?.toLowerCase() === raw);
    const email = m ? m.email : raw;
    const roles = [$('invTech').checked && 'tech', $('invAdmin').checked && 'admin'].filter(Boolean);
    $('invSave').disabled = true;
    try {
      const r = await api('/manage/users', { method: 'POST', body: { email, name: m?.name || '', roles } });
      renderUsers(r);
      showInvite(r.invited, r.token, 'is added as Pending Verification');
      $('invEmail').value = '';
    } catch (err) { toast(err.message, true); }
    $('invSave').disabled = false;
  });
  // Senior Help Desk people (3 rows)
  let seniorPeople = [];
  function renderSeniorRows() {
    const rows = [...seniorPeople]; while (rows.length < 3) rows.push({ name: '', ids: [] });
    const opts = (adminMembers || []);
    $('seniorRows').innerHTML = rows.slice(0, 6).map((p, i) => `<div class="senior-row">
        <span class="senior-n">${i + 1}</span>
        <select data-i="${i}" aria-label="Column ${i + 1} person"><option value="">— nobody —</option>${opts.map((m) => `<option value="${esc(m.identifier)}" data-name="${esc(m.name)}" ${(p.ids || []).map((x) => x.toLowerCase()).includes(m.identifier.toLowerCase()) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
          ${p.name && !opts.some((m) => (p.ids || []).map((x) => x.toLowerCase()).includes(m.identifier.toLowerCase())) ? `<option value="${esc((p.ids || [])[0] || '')}" data-name="${esc(p.name)}" selected>${esc(p.name)}</option>` : ''}</select>
      </div>`).join('');
  }
  $('setTeamForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const people = [...$('seniorRows').querySelectorAll('select')].map((s) => s.selectedOptions[0]).filter((o) => o && o.value).map((o) => ({ name: o.dataset.name, ids: [o.value] }));
    $('setTeamSave').disabled = true;
    try {
      const t = await api('/manage/settings', { method: 'PUT', body: { billableGoal: Number($('setGoal').value), hoursPerDay: Number($('setHours').value), seniorPeople: people } });
      seniorPeople = t.seniorPeople;
      toast(`Team settings saved · goal ${t.billableGoal}% billable`);
      adm.cache.clear();
      if (state.view === 'admin') renderAdmin(true);
      if (qConf().layout === 'people') load(true);
    } catch (err) { toast(err.message, true); }
    $('setTeamSave').disabled = false;
  });

  // ---------- Admin dashboard: team time, billable % vs goal ----------
  const adm = { anchor: dayStart(new Date()), sort: lsGet('admSort') || 'pct', dir: -1, open: null, cache: new Map(), data: null };
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const h1 = (n) => (n == null ? '—' : `${(Math.round(n * 10) / 10).toLocaleString()}h`);
  const pctS = (n) => (n == null ? '—' : `${Math.round(n)}%`);
  const techPct = (t) => (t.noTime ? '<span class="hint">No time logged.</span>' : pctS(t.pct)); // 0% only when time was logged
  function goalState(p, goal) {
    if (p == null) return { cls: 'none', label: 'No time', icon: '' };
    if (p >= goal) return { cls: 'good', label: 'Meets goal', icon: '✓' };
    if (p >= goal - 5) return { cls: 'warning', label: 'Close to goal', icon: '!' };
    return { cls: 'critical', label: 'Below goal', icon: '↓' };
  }
  // Week and company filters (the company picker in the top bar) apply to every report together.
  const admKey = () => `${ymd(adm.anchor)}|${lsGet('admAll') === '1'}|${company.name || ''}`;
  async function fetchAdmin(fresh) {
    const key = admKey();
    const hit = adm.cache.get(key);
    if (hit && !fresh && Date.now() - hit.at < 120000) return hit.data;
    const data = await api(`/manage/time?week=${ymd(adm.anchor)}${lsGet('admAll') === '1' ? '&all=1' : ''}${company.name ? `&company=${encodeURIComponent(company.name)}` : ''}${fresh ? '&fresh=1' : ''}`, { signal: latest('admin') });
    adm.cache.set(key, { at: Date.now(), data });
    return data;
  }
  // One state per report card: loading, empty (with a sentence), or a specific error with Retry.
  const ADM_CARDS = ['admKpis', 'admChart', 'admTrend', 'admDaily', 'admTable', 'admClients', 'admNonBill'];
  function admCardState(kind, msg) {
    ADM_CARDS.forEach((id) => {
      const el = $(id); if (!el) return;
      if (kind === 'loading') el.innerHTML = id === 'admTable' ? '<tbody><tr><td><div class="skeleton" style="height:60px"></div></td></tr></tbody>' : '<div class="skeleton" style="height:64px"></div>';
      else {
        const html = `<p class="adm-err" role="alert">⚠ ${esc(msg)} <button type="button" class="btn ghost sm" data-adm-retry>Retry</button></p>`;
        el.innerHTML = id === 'admTable' ? `<tbody><tr><td colspan="20">${html}</td></tr></tbody>` : html;
      }
    });
    document.querySelectorAll('[data-adm-retry]').forEach((b) => b.addEventListener('click', () => renderAdmin(true)));
  }
  // Admin screen sections. Team Time is the default; the rest load when first opened.
  let admPane = 'time';
  // Admin › Company Matching (section 33): every client name in Dispatch's files, matched to one
  // ConnectWise company by ID. Nothing is guessed: unmatched names stay "Not Linked" until picked here.
  async function renderCompanyMatching() {
    const box = $('cmList'); if (!box) return;
    if (!box.querySelector('.cm-h')) sectionState(box, 'loading', { lines: 5, height: 28 }); else sectionState(box, 'refreshing');
    let d;
    try { d = await api('/manage/companies'); } catch (e) { sectionState(box, 'error', { msg: plainErr(e, 'company matching'), retry: renderCompanyMatching }); return; }
    sectionState(box, 'ready');
    const need = d.rows.filter((r) => r.status !== 'matched'), done = d.rows.filter((r) => r.status === 'matched');
    const by = { exact: 'Exact name', normalized: 'Same name', alias: 'Saved match' };
    const opts = `<option value="">Pick a ConnectWise company…</option>` + d.directory.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    box.innerHTML = `${d.sample ? '<p class="hint"><span class="src-tag">sample</span> ConnectWise isn’t connected: these are sample companies with made-up IDs. Real IDs replace them on the first sync.</p>' : ''}
      <h4 class="cm-h">Needs A Match <b>${fmt(need.length)}</b></h4>
      ${need.length ? `<div class="cm-rows">${need.map((r, i) => `<div class="cm-row" data-i="${i}">
          <div><b>${esc(r.name)}</b><span class="hint">${esc(r.reason || 'No company with this name.')}${r.candidates?.length ? ` Suggestions: ${r.candidates.map((c) => `<button type="button" class="link-btn" data-pick="${c.id}">${esc(c.name)}</button>`).join(', ')}` : ''}</span></div>
          <select aria-label="ConnectWise company for ${esc(r.name)}">${opts}</select>
          <input type="text" placeholder="Site (optional)" aria-label="Site" maxlength="80">
          <button type="button" class="btn primary" data-save="${i}">Save Match</button></div>`).join('')}</div>` : '<p class="hint">Every name is matched.</p>'}
      <details class="cm-done"><summary>Matched <b>${fmt(done.length)}</b></summary><table class="cm-table"><thead><tr><th>Name in Dispatch</th><th>ConnectWise Company</th><th>ID</th><th>How</th></tr></thead><tbody>${done.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.company.name)}${r.site ? ` <span class="hint">· ${esc(r.site)}</span>` : ''}</td><td class="num">${esc(String(r.company.id))}</td><td>${esc(by[r.by] || r.by)}</td></tr>`).join('')}</tbody></table></details>`;
    box.querySelectorAll('.cm-row').forEach((row) => {
      const r = need[Number(row.dataset.i)], sel = row.querySelector('select');
      row.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { sel.value = b.dataset.pick; }));
      row.querySelector('[data-save]').addEventListener('click', async (e) => {
        if (!sel.value) { sel.focus(); toast('Pick a company first'); return; }
        e.target.disabled = true;
        try { await api('/manage/companies', { method: 'PUT', body: { name: r.name, companyId: Number(sel.value), site: row.querySelector('input').value.trim() || null } }); toast(`${r.name} matched to ${sel.selectedOptions[0].textContent}`); osw.key = ''; renderCompanyMatching(); }
        catch (err) { e.target.disabled = false; toast(err.message, true); }
      });
    });
  }
  window.renderCompanyMatching = renderCompanyMatching;

  function setAdminPane(pane) {
    admPane = pane;
    document.querySelectorAll('#admTabs [data-pane]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pane === pane)));
    const ids = { time: 'admPaneTime', techs: 'admPaneTechs', users: 'admPaneUsers', companies: 'admPaneCompanies', team: 'admPaneTeam', boards: 'admPaneBoards', conns: 'admPaneConns' };
    Object.entries(ids).forEach(([k, id]) => { $(id).hidden = k !== pane; });
    // Technicians shows the same roster and drill-down as Team Time.
    const techs = $('admTable').closest('section.card');
    if (pane === 'techs') $('admTechsSlot').appendChild(techs);
    else if (pane === 'time' && techs.parentNode === $('admTechsSlot')) $('admPaneTime').insertBefore(techs, $('admPaneTime').querySelector('.adm-row.two'));
    if (pane !== 'time' && pane !== 'techs') loadTeamSettings();
    if (pane === 'companies') window.renderCompanyMatching?.();
  }
  document.querySelectorAll('#admTabs [data-pane]').forEach((b) => b.addEventListener('click', () => setAdminPane(b.dataset.pane)));
  async function renderAdmin(fresh) {
    history.replaceState(null, '', '#admin');
    $('admAll').checked = lsGet('admAll') === '1';
    // B3: only the response for the week and company now selected may draw (a slow earlier one is dropped).
    const want = admKey();
    const hasData = adm.data && adm.dataKey === want;
    if (!hasData) admCardState('loading');
    let d;
    try { d = await fetchAdmin(fresh); }
    catch (err) {
      if (aborted(err) || admKey() !== want || state.view !== 'admin') return;
      const why = err.status === 0 ? 'Couldn’t reach Dispatch. Check your connection.' : err.status === 503 ? `ConnectWise isn’t answering right now (${err.message}).` : `Team time didn’t load: ${err.message}`;
      $('admSub').textContent = why; admCardState('error', why); return;
    }
    if (state.view !== 'admin' || admKey() !== want) return;
    adm.data = d; adm.dataKey = want;
    const goal = d.settings.billableGoal;
    const ws = new Date(d.weekStart), we = new Date(new Date(d.weekEnd) - 1);
    const fd = (x) => x.toLocaleDateString([], { month: 'short', day: 'numeric' });
    $('admTitle').textContent = `Team Time · ${fd(ws)} – ${fd(we)}${d.company ? ` · ${d.company}` : ''}`;
    $('admSub').textContent = `${d.isCurrentWeek ? 'This week so far' : 'Week of ' + fd(ws)} · ${d.metric?.label || 'Billable %'} (${d.metric?.denominator ? d.metric.denominator.charAt(0).toLowerCase() + d.metric.denominator.slice(1) : 'logged hours'}) · goal ${goal}% · ${d.totals.techs} techs${d.source === 'sample' ? ' · sample data' : ''} · updated ${new Date(d.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    $('admThis').disabled = d.isCurrentWeek;
    $('admNext').disabled = d.isCurrentWeek;
    const T = d.totals, gs = goalState(T.pct, goal);
    const tile = (k, v, sub, cls = '', tip = '') => `<div class="kpi adm-kpi ${cls}" ${tip ? `data-tip="${esc(tip)}"` : ''}><span class="adm-k">${esc(k)}</span><b>${v}</b><span class="adm-s">${sub}</span></div>`;
    $('admKpis').innerHTML = [
      tile('Team Billable %', T.logged ? `${pctS(T.pct)}` : '—', !T.logged ? 'No time logged for this period' : `<span class="goal-chip ${gs.cls}">${gs.icon} ${esc(gs.label)}</span><span class="goal-meter" style="--p:${Math.min(100, T.pct || 0)}%;--g:${goal}%"><i></i></span>`, 'hero', `Billable % Of Logged Time: billable hours ÷ logged hours, PTO not counted, team from summed hours. Goal ${goal}%.`),
      tile('Billable Hours', T.logged ? h1(T.billable) : '—', T.logged ? `of ${h1(T.logged)} logged${T.shortBy ? ` · <em>${h1(T.shortBy)} short of goal</em>` : ''}` : 'No time logged for this period'),
      tile('Utilization', pctS(T.utilization), `billable ÷ ${d.isCurrentWeek ? 'expected so far' : 'expected'} (${d.settings.hoursPerDay}h/day)`, '', 'Billable hours compared with the hours techs were expected to work so far this week, less PTO.'),
      tile('Under Goal', `${T.underGoal} <small>of ${T.techs}</small>`, 'techs below ' + goal + '%', T.underGoal ? 'warn' : ''),
    ].filter(Boolean).join('');
    renderAdminChart(d); renderAdminSide(d); renderAdminTable(d);
    const bars = (el, list, max) => { $(el).innerHTML = list.length ? list.map((x) => `<div class="hb" data-tip="${esc(`<b>${esc(x.name)}</b><br>${h1(x.hours)}`)}"><span class="hb-name">${esc(x.name)}</span><span class="hb-track"><span style="width:${(x.hours / max) * 100}%"></span></span><span class="hb-val">${h1(x.hours)}</span></div>`).join('') : '<p class="empty">No time yet.</p>'; };
    bars('admClients', d.byCompany, Math.max(1, ...d.byCompany.map((x) => x.hours)));
    bars('admNonBill', d.nonBillableByWorkType, Math.max(1, ...d.nonBillableByWorkType.map((x) => x.hours)));
    if (!d.byCompany.length) $('admClients').innerHTML = `<p class="empty">No billable time${d.company ? ` for ${esc(d.company)}` : ''} in this week.</p>`;
    if (!d.nonBillableByWorkType.length) $('admNonBill').innerHTML = '<p class="empty">No non-billable time in this week.</p>';
    $('admAllLabel').textContent = d.hiddenCount ? `Show ${d.hiddenCount} staff who aren’t techs` : 'Show staff who aren’t techs';
    bindTips($('admin'));
    if (adm.open && d.techs.some((t) => t.member === adm.open)) openAdminTech(adm.open); else { adm.open = null; $('admDrill').hidden = true; }
  }
  function renderAdminChart(d) {
    const goal = d.settings.billableGoal;
    const list = d.techs.slice().sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name));
    $('admChartHint').textContent = `${d.metric?.label || 'Billable %'} · line = ${goal}% goal · hover for hours`;
    $('admChart').innerHTML = list.length ? `<div class="bc-goal" style="left:calc(var(--bc-name) + (100% - var(--bc-name) - var(--bc-val)) * ${goal / 100})"><span>${goal}%</span></div>` + list.map((t) => {
      const g = goalState(t.pct, goal);
      return `<button type="button" class="bc-row" data-m="${esc(t.member)}" data-tip="${esc(`<b>${esc(t.name)}</b><br>${pctS(t.pct)} billable · ${h1(t.billable)} of ${h1(t.logged)}${t.shortBy ? `<br>${h1(t.shortBy)} short of ${goal}%` : ''}`)}">
        <span class="bc-name">${esc(t.name)}</span><span class="bc-track"><span class="bc-bar ${g.cls}" style="width:${Math.min(100, t.pct)}%"></span></span><span class="bc-val"><span class="gi ${g.cls}" aria-label="${esc(g.label)}">${g.icon}</span>${techPct(t)}</span></button>`;
    }).join('') : '<p class="empty">No technicians on the roster yet. Add technicians in Admin › User Access.</p>';
    $('admChart').querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => openAdminTech(b.dataset.m, true)));
  }
  function renderAdminSide(d) {
    const goal = d.settings.billableGoal;
    $('admTrend').innerHTML = `<div class="tr-plot"><span class="tr-goal" style="bottom:${goal}%"><i>${goal}%</i></span>${d.trend.map((w, i) => {
      const g = goalState(w.pct, goal);
      return `<div class="tr-col" data-tip="${esc(`Week of ${new Date(w.weekStart).toLocaleDateString([], { month: 'short', day: 'numeric' })}<br><b>${pctS(w.pct)}</b> billable`)}"><span class="tr-v">${pctS(w.pct)}</span><span class="tr-bar ${i === 3 ? 'cur' : ''} ${g.cls}" style="height:${w.pct || 0}%"></span></div>`;
    }).join('')}</div><div class="tr-x">${d.trend.map((w, i) => `<span>${i === 3 ? (d.isCurrentWeek ? 'This wk' : 'This') : new Date(w.weekStart).toLocaleDateString([], { month: 'numeric', day: 'numeric' })}</span>`).join('')}</div>`;
    const max = Math.max(1, ...d.totals.daily.map((x) => x.hours));
    $('admDaily').innerHTML = `<div class="dy-legend"><span><i class="sw-b"></i>Billable</span><span><i class="sw-n"></i>Not billable</span></div><div class="dy-plot">${d.days.map((day, i) => {
      const x = d.totals.daily[i]; const dt = new Date(day.start);
      return `<div class="dy-col${day.work ? '' : ' off'}" data-tip="${esc(`<b>${dt.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}</b><br>${h1(x.billable)} billable · ${h1(x.hours - x.billable)} not<br>${x.hours ? pctS((x.billable / x.hours) * 100) : '—'} billable`)}">
        <span class="dy-stack" style="height:${(x.hours / max) * 100}%"><span class="dy-n" style="flex:${x.hours - x.billable}"></span><span class="dy-b" style="flex:${x.billable}"></span></span><span class="dy-x">${dt.toLocaleDateString([], { weekday: 'narrow' })}</span></div>`;
    }).join('')}</div>`;
  }
  const ADM_COLS = [
    ['name', 'Tech'], ['pct', 'Billable %'], ['billable', 'Billable'], ['logged', 'Logged'], ['shortBy', 'Short of Goal'],
    ['days', ''], ['missing', 'Missing'], ['late', 'Late'], ['pto', 'PTO'], ['trend', '4 wk'],
  ];
  function renderAdminTable(d) {
    const goal = d.settings.billableGoal;
    const k = adm.sort, dir = adm.dir;
    const rows = d.techs.slice().sort((a, b) => k === 'name' ? a.name.localeCompare(b.name) * -dir : (((a[k] ?? -1) - (b[k] ?? -1)) * dir) || a.name.localeCompare(b.name));
    const dayHead = d.days.map((x) => `<th class="num day${x.work ? '' : ' off'}">${new Date(x.start).toLocaleDateString([], { weekday: 'short' }).slice(0, 2)}</th>`).join('');
    const maxDay = Math.max(d.settings.hoursPerDay, ...rows.flatMap((t) => t.daily.map((x) => x.hours)));
    $('admTable').innerHTML = `<thead><tr>${ADM_COLS.map(([c, l]) => c === 'days' ? dayHead : c === 'trend' ? `<th>${l}</th>` : `<th class="${c === 'name' ? '' : 'num'} sortable" data-sort="${c}" aria-sort="${k === c ? (dir < 0 ? 'descending' : 'ascending') : 'none'}">${esc(l)}${k === c ? (dir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((t) => {
        const g = goalState(t.pct, goal);
        return `<tr data-m="${esc(t.member)}" tabindex="0" class="${adm.open === t.member ? 'selected' : ''}${t.excluded ? ' dim' : ''}">
          <td><b>${esc(t.name)}</b>${t.excluded ? ' <span class="tag">not a tech</span>' : ''}</td>
          <td class="num"><span class="pct-cell"><span class="gi ${g.cls}" aria-label="${esc(g.label)}">${g.icon}</span>${techPct(t)}<span class="mini-meter" style="--p:${Math.min(100, t.pct || 0)}%;--g:${goal}%"><i></i></span></span></td>
          <td class="num">${h1(t.billable)}</td><td class="num">${h1(t.logged)}</td>
          <td class="num">${t.shortBy ? `<span class="due-text-past">${h1(t.shortBy)}</span>` : '<span class="hint">—</span>'}</td>
          ${t.daily.map((x, i) => `<td class="num day${d.days[i].work ? '' : ' off'}" style="--h:${Math.round((x.hours / maxDay) * 100)}%" data-tip="${esc(`<b>${esc(t.name)}</b> · ${new Date(d.days[i].start).toLocaleDateString([], { weekday: 'long' })}<br>${h1(x.hours)} logged · ${h1(x.billable)} billable`)}">${x.hours ? (Math.round(x.hours * 10) / 10) : ''}</td>`).join('')}
          <td class="num">${t.missing >= 0.25 ? `<span class="due-text-past">${h1(t.missing)}</span>` : '—'}</td>
          <td class="num" data-tip="${esc(`${t.late} of ${t.entries} entries entered late (${t.latePct}%)`)}">${t.late || '—'}</td>
          <td class="num">${t.pto ? h1(t.pto) : '—'}</td>
          <td><span class="spark" data-tip="${esc('Billable % by week: ' + (t.trend || []).map(pctS).join(' → '))}">${(t.trend || []).map((v) => `<i class="${goalState(v, goal).cls}" style="height:${Math.max(8, v || 0)}%"></i>`).join('')}</span></td>
        </tr>`;
      }).join('') || `<tr><td colspan="20" class="empty">No time entered this week yet.</td></tr>`}</tbody>`;
    $('admTable').querySelectorAll('[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const c = th.dataset.sort;
      adm.dir = adm.sort === c ? -adm.dir : (c === 'name' ? 1 : -1); adm.sort = c; lsSet('admSort', c);
      renderAdminTable(adm.data); bindTips($('admTable'));
    }));
    $('admTable').querySelectorAll('tbody tr[data-m]').forEach((tr) => {
      tr.addEventListener('click', () => openAdminTech(tr.dataset.m, true));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openAdminTech(tr.dataset.m); });
    });
  }
  async function openAdminTech(member, toggle) {
    const d = adm.data; const t = d?.techs.find((x) => x.member === member);
    if (!t) return;
    if (toggle && adm.open === member && !$('admDrill').hidden) { adm.open = null; $('admDrill').hidden = true; renderAdminTable(d); bindTips($('admTable')); return; }
    adm.open = member;
    renderAdminTable(d); bindTips($('admTable'));
    const box = $('admDrill');
    box.hidden = false;
    sectionState(box, 'loading', { lines: 4, height: 24 });
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    let r;
    const wantKey = `${admKey()}|${member}`;
    try { r = await api(`/manage/time?week=${ymd(adm.anchor)}&member=${encodeURIComponent(member)}${company.name ? `&company=${encodeURIComponent(company.name)}` : ''}`); }
    catch (err) { if (adm.open === member) sectionState(box, 'error', { msg: plainErr(err, `${t.name}'s entries`), retry: () => openAdminTech(member) }); return; }
    if (adm.open !== member || `${admKey()}|${member}` !== wantKey) return;
    const goal = d.settings.billableGoal;
    const byDay = d.days.map((day) => ({ day, list: r.entries.filter((e) => new Date(e.start) >= new Date(day.start) && new Date(e.start) < new Date(new Date(day.start).getTime() + 86400000)) })).filter((x) => x.list.length);
    box.innerHTML = `
      <header class="list-head"><div><h3>${esc(t.name)} · ${pctS(t.pct)} billable</h3>
        <p class="hint">${h1(t.billable)} billable of ${h1(t.logged)} logged${t.shortBy ? ` · ${h1(t.shortBy)} short of ${goal}%` : ''}${t.pto ? ` · ${h1(t.pto)} PTO` : ''}${t.topNonBillable.length ? ` · most non-billable time: ${t.topNonBillable.map((x) => `${esc(x.name)} ${h1(x.hours)}`).join(', ')}` : ''}</p></div>
        <button class="icon-btn" type="button" id="admDrillClose" aria-label="Close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></header>
      ${byDay.map(({ day, list }) => `<h4>${new Date(day.start).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} <span class="hint">${h1(list.filter((e) => !e.pto).reduce((n, e) => n + e.hours, 0))}</span></h4>
        <table class="mini adm-entries"><tbody>${list.map((e) => `<tr>
          <td class="nowrap">${esc(tmS(e.start))}–${esc(tmS(e.end))}</td><td class="num">${h1(e.hours)}</td>
          <td>${e.ticketId ? `<button type="button" class="link-btn" data-ticket="${e.ticketId}">#${e.ticketId}</button> ` : ''}${esc(e.summary)}<br><span class="hint">${esc([e.company, e.workType].filter(Boolean).join(' · '))}</span></td>
          <td>${e.pto ? '<span class="tag">PTO</span>' : e.billable ? '<span class="tag bill">Billable</span>' : '<span class="tag">Not billable</span>'}${e.late ? ' <span class="tag late">Late</span>' : ''}</td></tr>`).join('')}</tbody></table>`).join('') || '<p class="empty">No time entries this week.</p>'}`;
    $('admDrillClose').addEventListener('click', () => { adm.open = null; box.hidden = true; renderAdminTable(d); bindTips($('admTable')); });
    box.querySelectorAll('[data-ticket]').forEach((b) => b.addEventListener('click', () => openTicket(Number(b.dataset.ticket))));
  }
  $('adminBtn').addEventListener('click', () => setView(state.view === 'admin' ? 'queue' : 'admin'));
  $('adminMenuBtn').addEventListener('click', () => { document.querySelector('details.menu[open]')?.removeAttribute('open'); setView('admin'); });
  $('admPrev').addEventListener('click', () => { adm.anchor = addDays(adm.anchor, -7); adm.open = null; renderAdmin(); });
  $('admNext').addEventListener('click', () => { adm.anchor = addDays(adm.anchor, 7); adm.open = null; renderAdmin(); });
  $('admThis').addEventListener('click', () => { adm.anchor = dayStart(new Date()); renderAdmin(); });
  $('admAll').addEventListener('change', (e) => { lsSet('admAll', e.target.checked ? '1' : '0'); renderAdmin(); });

  // ---------- info dialog (What's new, shortcuts) ----------
  // ---------- Escalation (section 21 + the Teams Escalation Template) ----------
  // One form: who to escalate to (the company's Escalation Tech, Senior Help Desk, or anyone), urgency,
  // Issue / Work Performed / Next Steps, environment details, time worked, Take Me Off This Ticket.
  // Copy Text builds the Teams escalation message (with @mentions). Escalate saves a Resolution time
  // entry under you, moves the board and assigns, each step once under one key. The draft is kept per ticket.
  const ESC_PREFIX = 'dispatch.escalate.';
  const URGENCY = ['🟢 Low', '🟡 Medium', '🔴 High', '🚨 Critical'];
  const BOARD_FOR = { esc: /tier 2|client engineer/i, senior: /senior help ?desk/i };
  // The ticket's ConnectWise link for the escalation post. Sample tickets have none, so the Dispatch
  // link to the ticket stands in until ConnectWise is connected.
  const escLink = (t) => t.link || `${location.origin}/#t=${t.id}`;
  async function openEscalate(t) {
    let d = {}; try { d = JSON.parse(localStorage.getItem(ESC_PREFIX + t.id) || '{}'); } catch { /* none */ }
    const pad = (n) => String(n).padStart(2, '0'), hm = (x) => `${pad(x.getHours())}:${pad(x.getMinutes())}`;
    const now = new Date(), w0 = myWorking(), startGuess = new Date(Number(w0?.id ?? w0?.ticketId) === t.id && w0.since ? w0.since : now.getTime() - 30 * 60000);
    const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
    openInfo(`Escalate #${t.id}`, `<form id="escForm" class="esc-form" novalidate>
      <div class="esc-co" id="escCo"><b>${esc(t.company || '')}</b><span id="escLoc"></span><a class="esc-tlink" id="escTLink" href="${esc(escLink(t))}" target="_blank" rel="noopener" title="${t.link ? 'Open in ConnectWise' : 'Sample: the ConnectWise link is used once ConnectWise is connected'} · included in Copy Text">Ticket Link ↗</a>
        <label class="esc-urg">Urgency<select id="escUrg">${URGENCY.map((u, i) => opt(u, u, (d.urg || URGENCY[1]) === u || (!d.urg && i === 1))).join('')}</select></label></div>
      <fieldset class="esc-to"><legend>Escalate To</legend>
        <label class="esc-pick"><input type="radio" name="escTo" value="esc"> <span><b>Escalation Tech</b><small id="escEscHint">Loading the company’s escalation team…</small></span><select id="escEsc" aria-label="Escalation tech"></select></label>
        <label class="esc-pick"><input type="radio" name="escTo" value="senior"> <span><b>Senior Help Desk</b><small id="escSrHint"></small></span><select id="escSr" aria-label="Senior Help Desk tech"></select></label>
        <label class="esc-pick"><input type="radio" name="escTo" value="other"> <span><b>Someone Else</b><small>Any technician</small></span><input id="escTech" list="escTechList" placeholder="Technician" autocomplete="off" value="${esc(d.tech || '')}"><datalist id="escTechList"></datalist></label>
        <div class="esc-row"><label>Board<select id="escBoard">${opt('', `Keep on ${t.board || 'this board'}`)}</select></label>
          <label class="esc-check esc-assign"><input type="checkbox" id="escAssign"${d.assign === false ? '' : ' checked'}> Assign the ticket to them</label></div>
      </fieldset>
      <label>Worked With In Company<input id="escWith" placeholder="Client contacts involved" value="${esc(d.with || t.contact || '')}"></label>
      <label>Issue<textarea id="escIssue" rows="2" required>${esc(d.issue || t.summary || '')}</textarea></label>
      <label>Work Performed<textarea id="escWork" rows="3" required>${esc(d.work || $('teNotes')?.value || '')}</textarea></label>
      <label>Next Steps<textarea id="escNext" rows="2" required>${esc(d.next || $('teNext')?.value || '')}</textarea></label>
      <details class="esc-env" open><summary>Environment</summary>
        <div class="esc-row3"><label>Computer Name<input id="escPc" placeholder="WKSTN-04" value="${esc(d.pc || '')}"></label><label>Printer IP<input id="escIp" placeholder="192.168.1.105" value="${esc(d.ip || '')}"></label><label>Other Details<input id="escOther" placeholder="OS, location, department" value="${esc(d.other || '')}"></label></div></details>
      <div class="esc-row"><label>Start<input type="time" id="escStart" value="${esc($('teStart')?.value || d.start || hm(startGuess))}"></label><label>End<input type="time" id="escEnd" value="${esc($('teEnd')?.value || d.end || hm(now))}"></label></div>
      <p class="hint esc-timehint">Same time as this ticket’s entry form: change it here or there and both follow.</p>
      <label class="esc-check"><input type="checkbox" id="escLeave"${d.leave ? ' checked' : ''}> Take Me Off This Ticket</label>
      <p class="hint">Escalate saves a Resolution time entry under your name, then moves and assigns the ticket. The status stays open.</p>
      <p class="esc-err" id="escErr" role="alert"></p>
      <div class="esc-foot"><button type="button" class="btn outline" id="escCopy">Copy Text</button><span class="esc-sp"></span><button type="button" class="btn ghost" id="escCancel">Cancel</button><button type="submit" class="btn primary" id="escGo">Escalate</button></div>
    </form>`);
    // Boards
    let boards = [];
    try { if (!qk.options) qk.options = await api('/quick/options'); boards = qk.options.boards || []; } catch { /* keep board only */ }
    const bsel = $('escBoard'); if (!bsel) return;
    boards.filter((b) => String(b.id) !== String(t.boardId)).forEach((b) => bsel.insertAdjacentHTML('beforeend', opt(b.id, b.name, String(d.board) === String(b.id))));
    loadMemberNames()?.then(() => { const dl = $('escTechList'); if (dl) dl.innerHTML = [...memberNames].map(([, n]) => `<option value="${esc(n)}">`).join(''); });
    // The company's escalation team (ConnectWise team roles, else the escalation spreadsheet)
    let team = null;
    try { team = await api(`/tickets/${t.id}/escalation-team`); } catch (e) { $('escEscHint').textContent = `Couldn’t load the escalation team: ${e.message}`; }
    if (!$('escForm')) return;
    if (team) {
      if (team.location) $('escLoc').textContent = ` · 📍 ${team.location}`;
      if (team.ticketUrl && $('escTLink')) $('escTLink').href = team.ticketUrl;
      const escList = [...team.primary.map((x) => ({ ...x, tag: 'Primary' })), ...team.secondary.map((x) => ({ ...x, tag: 'Secondary' }))];
      $('escEsc').innerHTML = escList.length ? escList.map((x) => opt(x.username || x.name, `${x.name} · ${x.tag}`, d.esc ? d.esc === (x.username || x.name) : false)).join('') : opt('', 'No escalation tech on file');
      $('escEscHint').textContent = escList.length ? (team.source === 'connectwise' ? 'From the company’s ConnectWise team' : 'From the escalation sheet') : 'Not on file for this company. Pick Someone Else.';
      const srAll = team.senior.map((x) => x.username || x.name);
      $('escSr').innerHTML = (team.seniorAssigned || team.senior.length < 2 ? '' : opt('__all__', `All Senior Help Desk (${team.senior.map((x) => x.name).join(', ')})`, (d.sr || '__all__') === '__all__'))
        + team.senior.map((x) => opt(x.username || x.name, x.name, d.sr === (x.username || x.name))).join('');
      $('escSrHint').textContent = team.seniorAssigned ? 'Assigned to this company' : 'No one assigned to this company: tag everyone, or pick one';
      $('escSr').dataset.all = JSON.stringify(srAll);
      if (!escList.length) $('escEsc').disabled = true;
    }
    const to = d.to || (team?.primary?.length ? 'esc' : 'senior');
    const r0 = document.querySelector(`input[name="escTo"][value="${to}"]`); if (r0) r0.checked = true;
    const pickBoard = (kind) => { const re = BOARD_FOR[kind]; if (!re) return; const b = boards.find((x) => re.test(x.name) && String(x.id) !== String(t.boardId)); bsel.value = b ? String(b.id) : ''; };
    const syncTo = (setBoard) => {
      const k = document.querySelector('input[name="escTo"]:checked')?.value;
      document.querySelectorAll('.esc-pick').forEach((l) => l.classList.toggle('on', l.querySelector('input[type=radio]').checked));
      if (setBoard) pickBoard(k);
      const all = k === 'senior' && $('escSr').value === '__all__';
      $('escAssign').disabled = all; if (all) $('escAssign').checked = false;
      $('escAssign').closest('label').title = all ? 'Tagging everyone on Senior Help Desk: the ticket moves to their board without one assignee' : '';
    };
    document.querySelectorAll('input[name="escTo"]').forEach((r) => r.addEventListener('change', () => syncTo(true)));
    $('escSr').addEventListener('change', () => { document.querySelector('input[name="escTo"][value="senior"]').checked = true; if (!$('escSr').value.startsWith('__')) $('escAssign').checked = true; syncTo(true); });
    $('escEsc').addEventListener('change', () => { document.querySelector('input[name="escTo"][value="esc"]').checked = true; syncTo(true); });
    $('escTech').addEventListener('input', () => { document.querySelector('input[name="escTo"][value="other"]').checked = true; syncTo(false); });
    syncTo(d.board == null);

    const techIdOf = (v) => (v ? ([...memberNames].find(([id, n]) => n.toLowerCase() === v.toLowerCase() || id === v.toLowerCase())?.[0] || '') : '');
    const nameFor = (u) => { const all = [...(team?.primary || []), ...(team?.secondary || []), ...(team?.senior || [])]; return all.find((x) => (x.username || x.name) === u)?.name || nameOf(u) || u; };
    const read = () => ({ to: document.querySelector('input[name="escTo"]:checked')?.value || '', esc: $('escEsc').value, sr: $('escSr').value, tech: $('escTech').value.trim(), board: bsel.value, assign: $('escAssign').checked,
      urg: $('escUrg').value, with: $('escWith').value, issue: $('escIssue').value, work: $('escWork').value, next: $('escNext').value, pc: $('escPc').value, ip: $('escIp').value, other: $('escOther').value,
      start: $('escStart').value, end: $('escEnd').value, leave: $('escLeave').checked });
    // Who it goes to: { assignee (identifier or ''), mentions: [names] }
    const target = (v) => {
      if (v.to === 'esc') return { assignee: v.esc, mentions: v.esc ? [nameFor(v.esc)] : [] };
      if (v.to === 'senior') { if (v.sr === '__all__') { const all = JSON.parse($('escSr').dataset.all || '[]'); return { assignee: '', mentions: all.map(nameFor) }; } return { assignee: v.sr, mentions: v.sr ? [nameFor(v.sr)] : [] }; }
      const id = techIdOf(v.tech); return { assignee: id, mentions: v.tech ? [v.tech] : [] };
    };
    const save = () => { try { localStorage.setItem(ESC_PREFIX + t.id, JSON.stringify({ ...read(), idem: $('escForm')?.dataset.idem || d.idem })); } catch { /* full */ } };
    $('escForm').addEventListener('input', save); $('escForm').addEventListener('change', save);
    addMics(['escIssue', 'escWork', 'escNext']); // Talk, same as the ticket's entry form
    // The time sticks with the ticket: the dialog and the ticket's entry form keep the same Start / End.
    [['escStart', 'teStart'], ['escEnd', 'teEnd']].forEach(([a, b]) => $(a).addEventListener('input', () => {
      const tgt = $(b); if (!tgt || state.openId !== t.id) return;
      tgt.value = $(a).value; delete tgt.dataset.auto; tgt.dispatchEvent(new Event('input', { bubbles: true }));
    }));
    $('escCancel').addEventListener('click', closeInfo);
    // Copy Text: the Teams escalation message, same layout as the Teams Escalation Template.
    $('escCopy').addEventListener('click', () => {
      // Only the important parts: who, what ticket, the issue, what was done, what's next. Empty fields
      // are left out (no N/A lines, no dividers).
      const v = read(), has = (x) => String(x || '').trim();
      // Tag both the Escalation Tech and Senior Help Desk (as picked in the dialog), plus anyone else picked.
      const srNames = v.sr === '__all__' ? JSON.parse($('escSr').dataset.all || '[]').map(nameFor) : v.sr ? [nameFor(v.sr)] : [];
      const names = [v.esc && nameFor(v.esc), ...srNames, v.to === 'other' && has(v.tech)].filter(Boolean);
      const mentions = [...new Set(names)].map((n) => `@${n}`).join(' ');
      const env = [has(v.pc) && `Computer: ${has(v.pc)}`, has(v.ip) && `Printer IP: ${has(v.ip)}`, has(v.other) && has(v.other)].filter(Boolean).join(' · ');
      const link = team?.ticketUrl || escLink(t);
      const text = [
        `${mentions ? `${mentions} ` : ''}Escalation · ${v.urg}`,
        `#${t.id} ${t.summary || ''} · ${t.company || ''}`,
        link && `Ticket: ${link}`,
        has(v.with) && `Worked with: ${has(v.with)}`,
        env,
        has(v.issue) && `\nIssue: ${has(v.issue)}`,
        has(v.work) && `Done so far: ${has(v.work)}`,
        has(v.next) && `Next: ${has(v.next)}`,
      ].filter(Boolean).join('\n');
      const done = () => { const b = $('escCopy'); if (!b) return; b.textContent = 'Copied'; b.classList.add('done'); toast('Copied · paste it into Teams'); setTimeout(() => { if ($('escCopy')) { b.textContent = 'Copy Text'; b.classList.remove('done'); } }, 2500); };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done)); else fallbackCopy(text, done);
    });
    $('escForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = read(), err = $('escErr'), tg = target(v);
      if (v.to === 'other' && v.tech && !tg.assignee) { err.textContent = 'Pick a technician from the list'; return; }
      if (!v.issue.trim() || !v.work.trim() || !v.next.trim()) { err.textContent = 'Issue, Work Performed and Next Steps are required'; return; }
      const assignTo = v.assign ? tg.assignee : '';
      if (!v.board && !assignTo) { err.textContent = 'Pick a board, or someone to assign it to'; return; }
      const at = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); const x = new Date(); x.setHours(h, m, 0, 0); return x; };
      const s0 = at(v.start), e0 = at(v.end);
      if (!(e0 > s0)) { err.textContent = 'End must be after start'; return; }
      const f = $('escForm'); f.dataset.idem = f.dataset.idem || d.idem || newKey(); save();
      $('escGo').disabled = true; err.textContent = '';
      const extra = [v.with.trim() && `Worked with: ${v.with.trim()}`, v.pc.trim() && `Computer: ${v.pc.trim()}`, v.ip.trim() && `Printer IP: ${v.ip.trim()}`, v.other.trim() && `Other: ${v.other.trim()}`, `Urgency: ${v.urg.replace(/^\S+\s/, '')}`].filter(Boolean).join(' · ');
      try {
        const r = await api(`/tickets/${t.id}/escalate`, { method: 'POST', idem: f.dataset.idem, body: { issue: v.issue, work: `${v.work.trim()}\n\n${extra}`, next: v.next, start: s0.toISOString(), end: e0.toISOString(), boardId: v.board ? Number(v.board) : null, assignTo: assignTo || null, leave: v.leave } });
        const failed = (r.steps || []).filter((x) => !x.ok);
        if (failed.length) { err.textContent = `Saved part of it. Not done: ${failed.map((x) => `${x.step} (${x.error})`).join('; ')}. Try Again does only what’s left.`; $('escGo').textContent = 'Try Again'; $('escGo').disabled = false; return; }
        try { localStorage.removeItem(ESC_PREFIX + t.id); } catch { /* ignore */ }
        draftClear(t.id); // that time is now saved on the ticket: don't offer it again in the entry form
        closeInfo(); toast(`#${t.id} escalated${v.board ? ` to ${bsel.selectedOptions[0].textContent}` : ''}${assignTo ? ` · assigned to ${nameFor(assignTo)}` : ''}`);
        if (v.leave) closeDrawer(); else openTicket(t.id);
        load(true);
      } catch (ex) { err.textContent = ex.message; $('escGo').disabled = false; }
    });
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove(); if (ok) done(); else toast('Couldn’t copy. Select the text and copy it by hand.', true);
  }
  function openInfo(title, html) {
    $('infoTitle').textContent = title; $('infoBody').innerHTML = html;
    $('infoModal').hidden = false; $('infoScrim').hidden = false;
    document.querySelector('details.menu[open]')?.removeAttribute('open');
    $('infoClose').focus();
  }
  function closeInfo() { $('infoModal').hidden = true; $('infoScrim').hidden = true; }
  ['infoClose', 'infoScrim'].forEach((id) => $(id).addEventListener('click', closeInfo));
  function showShortcuts() {
    openInfo('Keyboard shortcuts', `<table class="kbd-table">${SHORTCUTS.map(([k, d]) => `<tr><td>${k.split(' / ').map((x) => `<kbd>${esc(x)}</kbd>`).join(' / ')}</td><td>${esc(d)}</td></tr>`).join('')}</table>`);
  }
  $('shortcutsBtn').addEventListener('click', showShortcuts);

  // ---------- What's new (src/updates.json). A dot shows until you've seen the latest. ----------
  let updates = [];
  async function loadUpdates() {
    try { updates = (await (await fetch('/updates.json', { cache: 'no-cache' })).json()).updates || []; } catch { updates = []; }
    const latest = updates[0]?.id || 0;
    const unseen = latest > (Number(lsGet('seenUpdate')) || 0);
    $('avatarDot').hidden = !unseen; $('newDot').hidden = !unseen; $('mBoardBtn')?.classList.toggle('has-new', unseen); // phones: no avatar, so the Board button carries the dot
  }
  $('whatsNewBtn').addEventListener('click', () => {
    openInfo('What’s new in Dispatch', updates.map((u) => `<article class="upd"><h3>${esc(u.title)} <span>${esc(new Date(u.date + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }))}</span></h3>${(u.groups || [{ name: '', items: u.items || [] }]).map((g) => `${g.name ? `<h4>${esc(g.name)}</h4>` : ''}<ul>${g.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}</article>`).join('') || '<p class="empty">Nothing yet.</p>');
    if (updates[0]) { lsSet('seenUpdate', updates[0].id); $('avatarDot').hidden = true; $('newDot').hidden = true; $('mBoardBtn')?.classList.remove('has-new'); }
  });

  // ---------- desktop alerts: a ticket newly assigned to me ----------
  let alertSeen = null;
  async function checkAssigned() {
    if (lsGet('alertsMine') !== '1' || !('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const d = await api('/mytickets');
      if (qType() === 'mine') { mineData = d; renderMine(); }
      const ids = new Set(d.tickets.map((t) => t.id));
      if (alertSeen) {
        d.tickets.filter((t) => !alertSeen.has(t.id)).slice(0, 5).forEach((t) => {
          const n = new Notification(`Assigned to you: #${t.id}`, { body: `${t.summary}\n${t.company}`, tag: `gauges-${t.id}` });
          n.onclick = () => { window.focus(); openTicket(t.id); n.close(); };
        });
      }
      alertSeen = ids;
    } catch { /* try again next time */ }
  }
  $('alertsMine').addEventListener('change', async (e) => {
    if (e.target.checked) {
      if (!('Notification' in window)) { toast('This browser can’t show desktop alerts', true); e.target.checked = false; return; }
      const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (p !== 'granted') { toast('Allow notifications for this site in your browser to get alerts', true); e.target.checked = false; return; }
      lsSet('alertsMine', '1'); alertSeen = null; checkAssigned(); toast('Desktop alerts on');
    } else { lsSet('alertsMine', '0'); toast('Desktop alerts off'); }
  });
  setInterval(() => { checkAssigned(); }, REFRESH_MS);
  // Theme: Auto (follows the computer) -> Dark -> Light
  const THEME_LABEL = { auto: 'Match My Computer', dark: 'Dark', light: 'Light' };
  // Section 25: twelve theme pairs (six more added Nov 30), each with a light and a dark form. The pair is saved to your profile;
  // Light / Dark / Match My Computer stays per device (a phone in dark mode doesn't flip your desk).
  const PALETTES = [
    ['teal', 'Classic Teal', '#EEF0EE', '#FFFFFF', '#0F766E', '#0F1312', '#2BB3A3'],
    ['harbor', 'Harbor Blue', '#EEF2F7', '#FFFFFF', '#1D4ED8', '#0E1522', '#7DBAFF'],
    ['copper', 'Canyon Copper', '#F6F1EA', '#FFFDFA', '#9A4516', '#17120E', '#E8A067'],
    ['amethyst', 'Amethyst', '#F4F1F8', '#FFFFFF', '#6D3FC4', '#14111B', '#C4AAFF'],
    ['graphite', 'Graphite', '#F1F2F4', '#FFFFFF', '#374151', '#111316', '#CBD5E1'],
    ['crimson', 'Crimson', '#FAF6F5', '#FFFFFF', '#B91C1C', '#120D0E', '#B4232F', '#211A1C'],
    ['pine', 'Pine Forest', '#EFF5F0', '#FFFFFF', '#2F6B3A', '#0C150E', '#7FD18E', '#141F16'],
    ['lagoon', 'Lagoon', '#EFF4F5', '#FFFFFF', '#0E7490', '#0C1315', '#5ED3EC', '#141C1F'],
    ['marigold', 'Marigold', '#F5F3EF', '#FFFFFF', '#9A5A06', '#15110C', '#F5B451', '#1F1A14'],
    ['rose', 'Rose', '#F5EFF2', '#FFFFFF', '#BE185D', '#150C10', '#F9A8D4', '#1F1419'],
    ['indigo', 'Indigo', '#F0EFF5', '#FFFFFF', '#4338CA', '#0D0C15', '#A5B4FC', '#15141F'],
    ['olive', 'Olive Grove', '#F4F5EF', '#FFFFFF', '#56651C', '#13150C', '#C5D86D', '#1D1F14'],
  ];
  function applyPalette(p, save = true) {
    const k = PALETTES.some((x) => x[0] === p) ? p : 'lagoon';
    if (k === 'teal') document.documentElement.removeAttribute('data-palette'); else document.documentElement.setAttribute('data-palette', k);
    try { localStorage.setItem('dispatch.palette', k); } catch { /* ignore */ }
    if (save && lsGet('palette') !== k) lsSet('palette', k);
    document.querySelectorAll('#setPalette [data-pal]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pal === k)));
    window.dispatchIcon?.(); // tab icon in the new colors
  }
  function renderPalettes() {
    const box = $('setPalette'); if (!box) return;
    const cur = lsGet('palette') || 'lagoon';
    box.innerHTML = PALETTES.map(([k, name, page, card, acc, dpage, dacc, dcard]) => `<button type="button" class="pal" data-pal="${k}" aria-pressed="${k === cur}" aria-label="${name}">
      <span class="pal-prev"><span class="pal-half" style="background:${page}"><i style="background:${card}"></i><b style="background:${acc}"></b></span><span class="pal-half" style="background:${dpage}"><i style="background:${dcard || 'rgba(255,255,255,.08)'}"></i><b style="background:${dacc}"></b></span></span>
      <span class="pal-name">${name}${k === 'lagoon' ? ' <small>Default</small>' : ''}</span></button>`).join('');
    box.querySelectorAll('[data-pal]').forEach((b) => b.addEventListener('click', () => { applyPalette(b.dataset.pal); toast(`Theme: ${b.querySelector('.pal-name').firstChild.textContent.trim()}`); }));
  }
  let themeMode = 'auto';
  function applyTheme(mode) {
    if (mode === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', mode);
    themeMode = mode;
    const b = $('theme');
    b.dataset.mode = mode;
    b.title = `Theme: ${THEME_LABEL[mode]} · click to change`;
    b.setAttribute('aria-label', `Theme: ${THEME_LABEL[mode]}`);
    document.querySelectorAll('#setTheme button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === mode)));
    // Theme is per device (Nov 2026): kept in this browser only, never synced, so a phone in dark
    // mode and a computer in light mode don't keep flipping each other.
    try { localStorage.setItem('dispatch.theme', mode); } catch { /* ignore */ }
    window.dispatchIcon?.(); // tab icon follows Light / Dark / Match My Computer
  }
  applyTheme((() => { try { return localStorage.getItem('dispatch.theme'); } catch { return null; } })() || 'auto');
  // Quick theme button: Auto -> Dark -> Light (also in Preferences).
  $('theme').addEventListener('click', () => {
    const next = { auto: 'dark', dark: 'light', light: 'auto' }[themeMode] || 'auto';
    applyTheme(next);
    toast(`Theme: ${THEME_LABEL[next]}`);
  });
  $('tv').addEventListener('click', async () => {
    document.querySelector('details.menu[open]')?.removeAttribute('open');
    document.body.classList.toggle('tv');
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch { /* fullscreen blocked; TV layout still applies */ }
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('tv'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.data && Date.now() - new Date(state.data.generatedAt) > REFRESH_MS) load(); });

  // ---------- start ----------
  // Saved preferences (from your profile) decide which board opens, pod, sort, columns and theme.
  function applyPrefsToState() {
    state.pod = lsGet('podDefault') || '*'; // fresh visit: the saved default (All Pods unless chosen)
    state.sort = lsGet('sort') || 'due';
    $('sort').value = state.sort;
    mt.days = mtDaysPref();
    mtState.layout = lsGet('timeLayout') === 'visual' ? 'visual' : 'list';
    gbOpen = lsGet('gbOpen') === '1';
    state.listView = lsGet('listView') || '';
    try { localStorage.setItem('dispatch.lastDefault', lsGet('defaultQueue') || ''); } catch { /* ignore */ }
    if (lsGet('palette')) applyPalette(lsGet('palette'), false); // your theme pair follows you to other devices
    document.body.classList.toggle('density-compact', lsGet('rowDensity') === 'compact');
    document.body.classList.toggle('hand-left', lsGet('hand') === 'left');
  }
  // ---------- Dialogs: focus moves in, Tab stays inside, focus goes back where it was ----------
  // One behavior for every modal (info, settings, new ticket/note, add time, schedule). Esc is handled
  // by the keyboard shortcuts above (topmost dialog first).
  (function dialogFocus() {
    const ids = ['infoModal', 'settings', 'qk', 'qt', 'sch'];
    const opener = new Map();
    const focusables = (el) => [...el.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null || x === document.activeElement);
    const topOpen = () => ids.map((id) => $(id)).find((el) => el && !el.hidden);
    const obs = new MutationObserver((muts) => muts.forEach(({ target: el }) => {
      if (el.hidden) {
        const back = opener.get(el); opener.delete(el);
        if (!topOpen() && back && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
      } else {
        if (!opener.has(el)) opener.set(el, document.activeElement);
        if (!el.contains(document.activeElement)) setTimeout(() => { if (!el.hidden && !el.contains(document.activeElement)) focusables(el)[0]?.focus(); }, 40);
      }
    }));
    ids.forEach((id) => { const el = $(id); if (el) { obs.observe(el, { attributes: true, attributeFilter: ['hidden'] }); el.setAttribute('aria-modal', 'true'); } });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const el = topOpen(); if (!el) return;
      const f = focusables(el); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (!el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  })();
  loadUser();
  loadTeam();
  setInterval(() => { if (!document.hidden) loadTeam(); }, 5 * 60 * 1000);
  // S3: start the board request together with preferences instead of after them, on the board this
  // browser last saved as the default (or the one in the link). If preferences pick another board,
  // the early answer is simply not used. Nothing is drawn before access is confirmed either way.
  {
    const qh0 = location.hash.match(/^#q=([\w-]+)/)?.[1];
    const guess = qh0 || (() => { try { return localStorage.getItem('dispatch.lastDefault'); } catch { return ''; } })() || readBackup()?.data?.defaultQueue || '';
    if (guess && !['mine', 'incident', 'service'].includes(guess)) bootPrefetch = { q: guess, p: api('/servicedesk?' + new URLSearchParams({ queue: guess })).catch(() => null) };
  }
  loadPrefs().then(() => {
    applyPrefsToState();
    loadUpdates();
    $('alertsMine').checked = lsGet('alertsMine') === '1' && 'Notification' in window && Notification.permission === 'granted';
    checkAssigned();
    // Opening or refreshing the page always lands on your default board (Della, 2026-11-25).
    const qh = location.hash.match(/^#q=([\w-]+)/);
    state.queue = qh ? qh[1] : (lsGet('defaultQueue') || ''); // #q=board opens that board (bookmarks)
    if (qh) history.replaceState(null, '', location.pathname + location.search);
    return load();
  }).then(() => {
    try { const co = sessionStorage.getItem('gauges.company'); if (co) setCompany(co); } catch { /* ignore */ }
    const m = location.hash.match(/^#t=(\d+)(&full)?$/);
    if (m) openTicket(Number(m[1]), { fromLink: true });
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncPrefs(); });
  setInterval(() => { if (!document.hidden) syncPrefs(); }, 45 * 1000); // phone and desktop stay in step
  addEventListener('focus', () => syncPrefs());
  setInterval(() => { if (document.hidden) return; load(); if (!$('coCard').hidden) loadCompanyTickets(true); }, REFRESH_MS);
  // Start next: refresh often so a ticket someone just took drops off for everyone.
  setInterval(() => { if (!document.hidden && state.view === 'queue' && qConf().layout === 'startNext' && !state.openId) load(); }, 20000);
  // Who's on site: every minute (also drives the 'I'm on this ticket' button).
  loadOnsite();
  setInterval(() => { if (!document.hidden) loadOnsite(); }, 60000);
})();

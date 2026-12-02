// Onsite routine visits (sections 9, 10, 28): rotation, the week's stops, floaters, company search,
// bookings and "next visit" for a company. All three (board, Find Company, Add to Next Visit) read
// the same functions, so they can never disagree.
//
// Rotation: Week 1 and Week 2 alternate every Monday, counted in whole calendar weeks from the anchor
// Monday (2026-11-30 = Week 2), in the route's own local dates. Holidays and one-off moves don't shift it.
// Technicians never choose the rotation; the API never exposes Week 1 / Week 2 to the page.
const cfg = require('../config/routine-visits.json');
const tables = require('./tables');
const companies = require('./companies');
const { zoned } = require('./sla');

const DAY = 86400000;
const TABLE = 'dispatchteam';
const BOOK = 'visitbook';   // bookings and moved occurrences
const DONE = 'visitdone';   // monthly visits done (company + month)
const LINK = 'visitlink';   // tickets added to a visit (section 28)

// ---- calendar dates (no time zone drift: plain Y-M-D arithmetic) ----
const ymdToMs = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const msToYmd = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDaysYmd = (ymd, n) => msToYmd(ymdToMs(ymd) + n * DAY);
const dowOf = (ymd) => new Date(ymdToMs(ymd)).getUTCDay();
const mondayOf = (ymd) => addDaysYmd(ymd, -((dowOf(ymd) + 6) % 7));
const todayIn = (tz, now = Date.now()) => { const z = zoned(now, tz); return `${z.y}-${String(z.m).padStart(2, '0')}-${String(z.d).padStart(2, '0')}`; };
const validYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(ymdToMs(s));

// Which template applies the week of `mondayYmd` (internal only).
function rotationWeek(route, mondayYmd) {
  if (!route.rotation) return '1';
  const weeks = Math.round((ymdToMs(mondayYmd) - ymdToMs(cfg.anchor)) / (7 * DAY));
  const even = ((weeks % 2) + 2) % 2 === 0;
  return String(even ? cfg.anchorWeek : (cfg.anchorWeek === 2 ? 1 : 2));
}

// Weekdays open to today; weekends open to the upcoming Monday.
function defaultDay(tz, now = Date.now()) {
  const t = todayIn(tz, now), d = dowOf(t);
  return d === 6 ? addDaysYmd(t, 2) : d === 0 ? addDaysYmd(t, 1) : t;
}

// nth weekday of a month ({ nth: 1, dow: 2 } = 1st Tuesday) for the month containing ymd.
function nthWeekday(y, m, nth, dow) {
  const first = Date.UTC(y, m - 1, 1);
  const off = (dow - new Date(first).getUTCDay() + 7) % 7;
  return msToYmd(first + (off + (nth - 1) * 7) * DAY);
}

const routesFor = (state) => cfg.routes.filter((r) => !state || r.state.toLowerCase() === String(state).toLowerCase());
const stopObj = (s) => (typeof s === 'string' ? { name: s } : { ...s });
const key = (routeId, name) => `${routeId}|${companies.norm(name)}`;

// ---- stored changes ----
const mem = { book: [], done: new Map(), link: [] };
async function rows(part) {
  const c = await tables.table(TABLE);
  if (!c) return part === BOOK ? [...mem.book] : part === LINK ? [...mem.link] : [...mem.done.values()];
  const out = [];
  for await (const e of c.listEntities({ queryOptions: { filter: `PartitionKey eq '${part}'` } })) { try { out.push({ ...JSON.parse(e.json), _row: e.rowKey }); } catch { /* skip */ } }
  return out;
}
async function put(part, rowKey, obj) {
  const c = await tables.table(TABLE);
  if (!c) {
    if (part === BOOK) { mem.book = mem.book.filter((x) => x._row !== rowKey); mem.book.push({ ...obj, _row: rowKey }); }
    else if (part === LINK) { mem.link = mem.link.filter((x) => x._row !== rowKey); mem.link.push({ ...obj, _row: rowKey }); }
    else mem.done.set(rowKey, { ...obj, _row: rowKey });
    return;
  }
  await c.upsertEntity({ partitionKey: part, rowKey, json: JSON.stringify(obj) }, 'Replace');
}
async function del(part, rowKey) {
  const c = await tables.table(TABLE);
  if (!c) { if (part === BOOK) mem.book = mem.book.filter((x) => x._row !== rowKey); if (part === LINK) mem.link = mem.link.filter((x) => x._row !== rowKey); return; }
  await c.deleteEntity(part, rowKey).catch(() => {});
}

// Monthly windows disappear for the month once the site was visited (check-in or completed booking).
async function markVisited(companyName, when = Date.now()) {
  const month = new Date(when).toISOString().slice(0, 7);
  await put(DONE, encodeURIComponent(`${companies.norm(companyName)}|${month}`), { name: companyName, month, at: new Date(when).toISOString() });
}
async function visitedSet() { return new Set((await rows(DONE)).map((r) => `${companies.norm(r.name)}|${r.month}`)); }

// ---- one route's week ----
async function buildRoute(route, mondayYmd, ctx) {
  const wk = route.weeks[rotationWeek(route, mondayYmd)] || {};
  const days = [];
  for (let i = 0; i < 5; i++) {
    const date = addDaysYmd(mondayYmd, i);
    const def = wk[String(i + 1)] || {};
    const month = date.slice(0, 7);
    const stops = (def.stops || []).map(stopObj)
      .filter((s) => !s.monthlyWindow || !(ctx.visited.has(`${companies.norm(s.name)}|${month}`) || ctx.visited.has(`${companies.norm(ctx.match.get(s.name)?.company?.name)}|${month}`)))
      .map((s) => ({ name: s.name, note: s.note || null, minutes: s.minutes || null, kind: s.monthlyWindow ? 'monthly-window' : 'weekly', label: s.monthlyWindow ? 'Monthly · Not Yet Visited This Month' : null, occurrence: date }));
    // Explicit monthly rules (1st Tuesday, 3rd Tuesday...).
    for (const f of route.floaters || []) {
      if (!f.rule) continue;
      const [y, m] = date.split('-').map(Number);
      if (nthWeekday(y, m, f.rule.nth, f.rule.dow) === date) stops.push({ name: f.name, kind: 'monthly-rule', label: `Monthly · ${f.hint}`, time: f.time || null, occurrence: date });
    }
    days.push({ date, dow: i + 1, area: def.area || route.area, stops });
  }
  const tbc = [];
  // Bookings and moved occurrences: shown once, where they now are.
  for (const b of ctx.book.filter((x) => x.routeId === route.id)) {
    const from = b.from ? days.find((d) => d.date === b.from) : null;
    if (from) from.stops = from.stops.filter((s) => companies.norm(s.name) !== companies.norm(b.name));
    if (b.to && b.to >= mondayYmd && b.to <= addDaysYmd(mondayYmd, 4)) {
      const d = days.find((x) => x.date === b.to);
      d?.stops.push({ name: b.name, kind: b.floater ? 'floater-booked' : 'moved', label: b.floater ? 'Monthly Floater · Booked' : 'Moved', time: b.time || null, occurrence: b.from || null, booked: true });
    } else if (b.week === mondayYmd && !b.to) tbc.push({ name: b.name, kind: 'tbc', label: 'Day To Be Confirmed' });
  }
  // Companies and ticket links.
  for (const d of days) for (const s of d.stops) {
    const m = ctx.match.get(s.name);
    s.company = m?.status === 'matched' ? { id: m.company.id, name: m.company.name, site: m.site || null } : null;
    s.notLinked = !s.company; // shown by its workbook name, "Not Linked To ConnectWise", until an admin matches it
    s.tickets = ctx.links.filter((l) => l.routeId === route.id && companies.norm(l.name) === companies.norm(s.name) && l.date === d.date).map((l) => l.ticketId);
  }
  const floaters = (route.floaters || []).filter((f) => !f.rule).map((f) => {
    const booked = ctx.book.find((b) => b.routeId === route.id && b.floater && companies.norm(b.name) === companies.norm(f.name) && b.to && b.to >= todayIn(route.tz));
    return { name: f.name, area: f.area || route.area, hint: f.hint || '', coordinated: !!f.coordinated, area_only: !!f.notCompany, booked: booked ? { date: booked.to, time: booked.time || null } : null };
  });
  const ruleFloaters = (route.floaters || []).filter((f) => f.rule).map((f) => ({ name: f.name, area: route.area, hint: f.hint, rule: true }));
  return { id: route.id, state: route.state, area: route.area, tz: route.tz, note: route.note, notes: route.notes || [], flexibleOrder: !!route.flexibleOrder, days, tbc, floaters: [...floaters, ...ruleFloaters] };
}

async function context() {
  const names = new Set();
  for (const r of cfg.routes) {
    for (const w of Object.values(r.weeks || {})) for (const d of Object.values(w)) for (const s of d.stops || []) names.add(stopObj(s).name);
    for (const f of r.floaters || []) if (!f.notCompany) names.add(f.name);
  }
  const [book, visited, links, matched] = await Promise.all([rows(BOOK), visitedSet(), rows(LINK), companies.matchAll([...names]).catch(() => [])]);
  return { book, visited, links, match: new Map(matched.map((m) => [m.name, m])) };
}

// The board: one state's routes for the week containing `date` (default: today/next Monday).
async function week(state, date) {
  const routes = routesFor(state);
  const tz = routes[0]?.tz || 'America/Denver';
  const day = validYmd(date) ? date : defaultDay(tz);
  const monday = mondayOf(day);
  const ctx = await context();
  const built = await Promise.all(routes.map((r) => buildRoute(r, monday, ctx)));
  await carryOver(built, ctx, todayIn(tz));
  return {
    state, weekStart: monday, weekEnd: addDaysYmd(monday, 4), selected: day, today: todayIn(tz),
    linked: routes.length > 0,
    routes: built,
  };
}

// Section 28: a ticket added to a visit that has passed (the visit happened, or was missed) moves to
// that company's next visit on the same route, tagged Carried Over, until someone removes it.
async function carryOver(built, ctx, today) {
  const past = ctx.links.filter((l) => l.date < today);
  if (!past.length) return;
  const next = new Map(); // routeId|name -> first date from today
  const occ = await occurrences(today, 8, ctx);
  for (const o of occ) {
    if (!o.date || o.date < today) continue;
    const k = `${o.routeId}|${companies.norm(o.name)}`;
    if (!next.has(k) || o.date < next.get(k)) next.set(k, o.date);
  }
  for (const r of built) for (const d of r.days) for (const st of d.stops) {
    const k = `${r.id}|${companies.norm(st.name)}`;
    if (next.get(k) !== d.date) continue;
    const carried = past.filter((l) => l.routeId === r.id && companies.norm(l.name) === companies.norm(st.name)).map((l) => l.ticketId);
    if (!carried.length) continue;
    st.carried = carried;
    st.tickets = [...new Set([...(st.tickets || []), ...carried])];
  }
}

// Every occurrence of a company from `from` for `weeks` weeks, across all routes (Find Company, section 28).
async function occurrences(from, weeks = 8, ctx) {
  ctx = ctx || await context();
  const out = [];
  const start = mondayOf(from);
  for (const r of cfg.routes) {
    for (let w = 0; w < weeks; w++) {
      const b = await buildRoute(r, addDaysYmd(start, w * 7), ctx);
      for (const d of b.days) for (const s of d.stops) if (d.date >= from) out.push({ routeId: r.id, state: r.state, area: d.area, date: d.date, name: s.name, company: s.company, time: s.time || null, kind: s.kind, flexible: !!r.flexibleOrder });
      if (w === 0) for (const f of b.floaters) if (!f.rule) out.push({ routeId: r.id, state: r.state, area: f.area, date: f.booked?.date || null, name: f.name, company: ctx.match.get(f.name)?.company || null, time: f.booked?.time || null, kind: f.booked ? 'floater-booked' : 'floater', hint: f.hint, coordinated: f.coordinated });
    }
  }
  return out;
}

// Find Company: partial company or site names, next occurrence each.
async function search(q, from) {
  const term = companies.norm(q);
  if (term.length < 2) return [];
  const all = await occurrences(validYmd(from) ? from : todayIn('America/Denver'));
  const best = new Map();
  for (const o of all) {
    const hay = `${companies.norm(o.name)} ${companies.norm(o.company?.name)} ${companies.norm(o.area)}`;
    if (!hay.includes(term)) continue;
    const k = `${o.routeId}|${companies.norm(o.name)}`;
    const cur = best.get(k);
    if (!cur || (o.date && (!cur.date || o.date < cur.date))) best.set(k, o);
  }
  return [...best.values()].sort((a, b) => (a.date || '9999') .localeCompare(b.date || '9999') || a.name.localeCompare(b.name)).slice(0, 20)
    .map((o) => ({ ...o, label: o.date ? (o.time ? o.time : 'Time flexible') : (o.coordinated ? 'Coordinated With Client · Date Not Set' : 'Monthly Floater · Date Not Set') }));
}

// Section 28: the next visit to a company (by ConnectWise company id, or name).
async function nextVisit({ companyId, companyName }, from) {
  const all = await occurrences(validYmd(from) ? from : todayIn('America/Denver'), 8);
  const hit = all.filter((o) => (companyId && Number(o.company?.id) === Number(companyId)) || (!companyId && companies.norm(o.company?.name || o.name) === companies.norm(companyName)));
  const dated = hit.filter((o) => o.date).sort((a, b) => a.date.localeCompare(b.date));
  return dated[0] || hit[0] || null;
}

// Bookings: move one occurrence, or book a floater (shown once at the new place).
async function book({ routeId, name, from, to, time, floater, week: wkStart }, by) {
  const route = cfg.routes.find((r) => r.id === routeId);
  if (!route) throw Object.assign(new Error('Unknown route'), { status: 400 });
  if (to && !validYmd(to)) throw Object.assign(new Error('Bad date'), { status: 400 });
  const row = encodeURIComponent(`${routeId}|${companies.norm(name)}|${from || 'floater'}`);
  const rec = { routeId, name: String(name).slice(0, 120), from: from || null, to: to || null, week: wkStart || (to ? mondayOf(to) : null), time: time ? String(time).slice(0, 20) : null, floater: !!floater, by, at: new Date().toISOString() };
  await put(BOOK, row, rec);
  // Section 28: tickets added to the visit move with it.
  if (from && to) for (const l of (await rows(LINK)).filter((x) => x.routeId === routeId && companies.norm(x.name) === companies.norm(name) && x.date === from)) await put(LINK, l._row, { ...l, date: to, _row: undefined });
  return rec;
}

// Section 28: add a ticket to a visit (a Dispatch record only; ConnectWise is untouched).
async function link({ ticketId, routeId, name, date }, by) {
  const row = `${Number(ticketId)}`;
  const rec = { ticketId: Number(ticketId), routeId, name, date, by, at: new Date().toISOString() };
  await put(LINK, row, rec);
  return rec;
}
async function unlink(ticketId) { await del(LINK, `${Number(ticketId)}`); }
async function linkFor(ticketId) { return (await rows(LINK)).find((l) => Number(l.ticketId) === Number(ticketId)) || null; }

module.exports = {
  cfg, rotationWeek, mondayOf, defaultDay, todayIn, addDaysYmd, week, search, nextVisit, occurrences, book, link, unlink, linkFor, markVisited, validYmd,
  _reset: () => { mem.book = []; mem.done.clear(); mem.link = []; },
};

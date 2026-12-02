// Team time for the Admin dashboard: every tech's time entries for a Sunday–Saturday
// week, rolled up into hours, billable hours and %, missing time, late entries,
// overlaps, PTO, and a 4-week billable % trend.
//   GET /time/entries?conditions=timeStart>=[4 weeks back] and timeStart<[week end]
const quality = require('./quality');
const cw = require('./connectwise');
const sample = require('./sample');
const { zoned, fromLocal } = require('./sla');
const team = require('../config/team.json');

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const r2 = (n) => Math.round(n * 100) / 100;
const norm = (s) => String(s || '').toLowerCase().trim();
const PTO_RE = /holiday|vacation|sick|pto|bereavement|jury/i;

function workday() {
  return { start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5], ...(team.workday || {}) };
}

// Local midnight of the Sunday on or before `ymd` (YYYY-MM-DD), or of this week.
function weekBounds(ymd, now = Date.now()) {
  let y, m, d;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
  if (match) { y = +match[1]; m = +match[2]; d = +match[3]; } else { const z = zoned(now); y = z.y; m = z.m; d = z.d; }
  const noon = fromLocal(y, m, d, 12 * 60);
  const dow = zoned(noon).dow;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const z = zoned(noon + (i - dow) * DAY);
    days.push({ start: fromLocal(z.y, z.m, z.d, 0), ymd: `${z.y}-${String(z.m).padStart(2, '0')}-${String(z.d).padStart(2, '0')}`, dow: i });
  }
  const zEnd = zoned(days[6].start + 36 * 3600000);
  const end = fromLocal(zEnd.y, zEnd.m, zEnd.d, 0);
  return { start: days[0].start, end, days };
}

// One shape for ConnectWise and sample entries.
function slimEntry(e, codeNames) {
  const start = new Date(e.timeStart).getTime();
  const end = new Date(e.timeEnd || e.timeStart).getTime();
  const hours = e.actualHours != null ? Number(e.actualHours) : Math.max(0, (end - start) / 3600000 - (Number(e.hoursDeduct) || 0));
  const codeName = e.chargeToType === 'ChargeCode' ? (codeNames.get(e.chargeToId) || e.workType?.name || '') : '';
  return {
    id: e.id,
    member: e.member?.identifier || '',
    name: e.member?.name || e.member?.identifier || '',
    start, end, hours,
    billable: e.billableOption === 'Billable',
    pto: !!codeName && PTO_RE.test(codeName),
    ticketId: e.chargeToType === 'ServiceTicket' || e.chargeToType === 'ProjectTicket' ? e.chargeToId : null,
    summary: e.ticket?.summary || codeName || (e.chargeToType ? e.chargeToType.replace(/([a-z])([A-Z])/g, '$1 $2') : ''),
    company: e.company?.name || '',
    workType: e.workType?.name || codeName || '',
    entered: new Date(e.dateEntered || e._info?.dateEntered || e.timeEnd || e.timeStart).getTime(),
  };
}

function overlapHours(list) {
  const pts = list.flatMap((e) => [[e.start, 1], [e.end, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let depth = 0, last = 0, ms = 0;
  for (const [t, d] of pts) { if (depth >= 2) ms += t - last; depth += d; last = t; }
  return ms / 3600000;
}

// Roster first (section 23): every rostered technician appears, with or without entries.
// roster: [{ member, name }] (ConnectWise members plus Dispatch technicians).
function summarize(entries, wk, settings, now = Date.now(), roster = []) {
  const wd = workday();
  const goal = settings.billableGoal / 100;
  const lateMin = team.lateTimeEntries?.lateMinutes ?? 5;
  const excluded = new Set((team.billedHours?.excludeMemberIds || []).map(norm));
  const weekEntries = entries.filter((e) => e.start >= wk.start && e.start < wk.end);

  // Expected hours = work days so far (whole days; today counts in proportion to the work day).
  const [ws, we] = [wd.start, wd.end].map((s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; });
  const expectedSoFar = wk.days.filter((d) => wd.days.includes(d.dow)).reduce((n, d) => {
    const a = d.start + ws * 60000, b = d.start + we * 60000;
    if (now >= b) return n + settings.hoursPerDay;
    if (now <= a) return n;
    return n + settings.hoursPerDay * ((now - a) / (b - a));
  }, 0);
  const expectedWeek = wk.days.filter((d) => wd.days.includes(d.dow)).length * settings.hoursPerDay;

  const byMember = new Map();
  const names = new Map();
  for (const r of roster) { const k = norm(r.member); if (!k) continue; if (!byMember.has(k)) byMember.set(k, []); names.set(k, r.name || r.member); }
  for (const e of weekEntries) {
    const k = norm(e.member);
    if (!byMember.has(k)) byMember.set(k, []);
    byMember.get(k).push(e);
    if (!names.has(k)) names.set(k, e.name || e.member);
  }

  const techs = [...byMember.entries()].map(([member, list]) => {
    const name = names.get(member) || list[0]?.name || member;
    const work = list.filter((e) => !e.pto);
    const logged = work.reduce((n, e) => n + e.hours, 0);
    const billable = work.filter((e) => e.billable).reduce((n, e) => n + e.hours, 0);
    const pto = list.filter((e) => e.pto).reduce((n, e) => n + e.hours, 0);
    const daily = wk.days.map((d) => {
      const de = work.filter((e) => e.start >= d.start && e.start < d.start + DAY);
      return { hours: r2(de.reduce((n, e) => n + e.hours, 0)), billable: r2(de.filter((e) => e.billable).reduce((n, e) => n + e.hours, 0)) };
    });
    const overlap = wk.days.reduce((n, d) => n + overlapHours(work.filter((e) => e.start >= d.start && e.start < d.start + DAY)), 0);
    const late = work.filter((e) => (e.entered - e.end) / 60000 > lateMin).length;
    const expected = Math.max(0, expectedSoFar - pto);
    const nonBill = new Map();
    work.filter((e) => !e.billable).forEach((e) => nonBill.set(e.workType || 'Other', (nonBill.get(e.workType || 'Other') || 0) + e.hours));
    return {
      member, name,
      excluded: excluded.has(norm(member)),
      logged: r2(logged), billable: r2(billable), pto: r2(pto),
      noTime: logged === 0, // "No time logged" (0% only when time was logged and none was billable)
      pct: logged ? Math.round((billable / logged) * 1000) / 10 : null,
      utilization: expected ? Math.round((billable / expected) * 1000) / 10 : null,
      shortBy: r2(Math.max(0, goal * logged - billable)), // billable hours short of the goal for the time logged
      missing: r2(Math.max(0, expected - logged)),
      overlap: r2(overlap),
      entries: work.length,
      late, latePct: work.length ? Math.round((late / work.length) * 1000) / 10 : 0,
      tickets: new Set(work.map((e) => e.ticketId).filter(Boolean)).size,
      daily,
      topNonBillable: [...nonBill.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => ({ name: k, hours: r2(v) })),
    };
  }).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name));

  const shown = settings.showEveryone ? techs : techs.filter((t) => !t.excluded);
  const shownIds = new Set(shown.map((t) => t.member));
  const inShown = (e) => shownIds.has(norm(e.member));
  const shownEntries = weekEntries.filter((e) => inShown(e) && !e.pto);
  const tLogged = shown.reduce((n, t) => n + t.logged, 0);
  const tBill = shown.reduce((n, t) => n + t.billable, 0);

  // 4-week trend (team and per tech), oldest first.
  const trendWeeks = [3, 2, 1, 0].map((back) => ({ start: wk.start - back * 7 * DAY, end: wk.start - (back - 1) * 7 * DAY }));
  trendWeeks[3].end = wk.end;
  const pctOf = (list) => { const w = list.filter((e) => !e.pto); const l = w.reduce((n, e) => n + e.hours, 0); return l ? Math.round((w.filter((e) => e.billable).reduce((n, e) => n + e.hours, 0) / l) * 1000) / 10 : null; };
  const inWeek = (e, w) => e.start >= w.start && e.start < w.end;
  const sum = (list, f) => r2(list.filter((e) => !e.pto && f(e)).reduce((n, e) => n + e.hours, 0));
  const trend = trendWeeks.map((w) => { const l = entries.filter((e) => inShown(e) && inWeek(e, w)); return { weekStart: new Date(w.start).toISOString(), pct: pctOf(l), logged: sum(l, () => true), billable: sum(l, (e) => e.billable) }; });
  shown.forEach((t) => { t.trend = trendWeeks.map((w) => pctOf(entries.filter((e) => norm(e.member) === t.member && inWeek(e, w)))); });

  const group = (key, filter = () => true) => {
    const m = new Map();
    shownEntries.filter(filter).forEach((e) => { const k = e[key] || 'Other'; const v = m.get(k) || { name: k, hours: 0, billable: 0 }; v.hours += e.hours; if (e.billable) v.billable += e.hours; m.set(k, v); });
    return [...m.values()].sort((a, b) => b.hours - a.hours).slice(0, 8).map((v) => ({ name: v.name, hours: r2(v.hours), billable: r2(v.billable) }));
  };

  return {
    weekStart: new Date(wk.start).toISOString(),
    weekEnd: new Date(wk.end).toISOString(),
    // The established metric: billable hours divided by logged hours, PTO not counted. Team % uses summed hours.
    metric: { label: 'Billable % Of Logged Time', denominator: 'Logged hours, not counting PTO', goal: settings.billableGoal },
    company: settings.company || '',
    days: wk.days.map((d) => ({ start: new Date(d.start).toISOString(), ymd: d.ymd, work: wd.days.includes(d.dow) })),
    isCurrentWeek: now >= wk.start && now < wk.end,
    settings: { billableGoal: settings.billableGoal, hoursPerDay: settings.hoursPerDay, showEveryone: !!settings.showEveryone },
    expectedSoFar: r2(expectedSoFar), expectedWeek,
    totals: {
      logged: r2(tLogged), billable: r2(tBill),
      pct: tLogged ? Math.round((tBill / tLogged) * 1000) / 10 : null,
      utilization: (() => { const exp = shown.reduce((n, t) => n + Math.max(0, expectedSoFar - t.pto), 0); return exp ? Math.round((tBill / exp) * 1000) / 10 : null; })(),
      missing: r2(shown.reduce((n, t) => n + t.missing, 0)),
      shortBy: r2(Math.max(0, goal * tLogged - tBill)),
      techs: shown.length,
      underGoal: shown.filter((t) => t.pct != null && t.pct < settings.billableGoal).length,
      late: shown.reduce((n, t) => n + t.late, 0),
      overlap: r2(shown.reduce((n, t) => n + t.overlap, 0)),
      pto: r2(shown.reduce((n, t) => n + t.pto, 0)),
      daily: wk.days.map((_, i) => ({ hours: r2(shown.reduce((n, t) => n + t.daily[i].hours, 0)), billable: r2(shown.reduce((n, t) => n + t.daily[i].billable, 0)) })),
    },
    trend,
    techs: shown,
    hiddenCount: techs.length - shown.length,
    byCompany: group('company', (e) => e.billable),
    nonBillableByWorkType: group('workType', (e) => !e.billable),
  };
}

// ---- sample data ----
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function sampleEntries(from, to, now = Date.now()) {
  const tickets = sample.all();
  const members = [...sample.MEMBERS, ['dwexwick', 'R Langson'], ['dispatch', 'Dispatch']];
  const out = [];
  let id = 1;
  members.forEach(([mid, name], mi) => {
    const billRate = [0.82, 0.71, 0.78, 0.66, 0.88, 0.74, 0.69, 0.4, 0.3][mi] ?? 0.7;
    for (let day = from; day < to; day += DAY) {
      const z = zoned(day + 12 * 3600000);
      if (z.dow === 0 || z.dow === 6) continue;
      const r = rng(Number(`${z.y}${z.m}${z.d}`) * 31 + mi * 7919);
      if (r() < 0.04) { // PTO day
        const s = fromLocal(z.y, z.m, z.d, 8 * 60);
        if (s < now) out.push({ id: id++, member: { identifier: mid, name }, timeStart: iso(s), timeEnd: iso(s + 8 * 3600000), actualHours: 8, billableOption: 'NoCharge', chargeToType: 'ChargeCode', chargeToId: 1, workType: { name: 'Vacation \\ Sick \\ PTO' }, dateEntered: iso(s) });
        continue;
      }
      let t = fromLocal(z.y, z.m, z.d, 8 * 60 + Math.floor(r() * 25));
      const stop = fromLocal(z.y, z.m, z.d, 17 * 60 - Math.floor(r() * 40));
      while (t < stop && t < now) {
        const mins = 15 + Math.floor(r() * 80);
        const end = Math.min(t + mins * 60000, stop, now);
        if (end - t < 5 * 60000) break;
        const tk = tickets[Math.floor(r() * tickets.length)];
        const bill = r() < billRate;
        out.push({
          id: id++, member: { identifier: mid, name }, timeStart: iso(t), timeEnd: iso(end), actualHours: r2((end - t) / 3600000),
          billableOption: bill ? 'Billable' : 'DoNotBill', chargeToType: 'ServiceTicket', chargeToId: tk.id,
          ticket: { summary: tk.summary }, company: { name: bill ? tk.company.name : (r() < 0.5 ? 'Acme' : tk.company.name) },
          workType: { name: bill ? (r() < 0.8 ? 'Managed Client remote' : 'Onsite') : ['Admin', 'Training', 'Internal IT', 'Meetings'][Math.floor(r() * 4)] },
          dateEntered: iso(end + (r() < 0.12 ? (10 + Math.floor(r() * 300)) * 60000 : 60000)),
        });
        // occasional overlapping entry
        t = end + (r() < 0.06 ? -Math.floor(r() * 20) * 60000 : (r() < 0.2 ? (10 + Math.floor(r() * 45)) * 60000 : 0));
      }
    }
  });
  return out;
}

const FIELDS = 'id,member,timeStart,timeEnd,actualHours,hoursDeduct,billableOption,chargeToType,chargeToId,ticket,company,workType,dateEntered,_info/dateEntered';
const cache = new Map(); // key -> { at, rows }

async function loadEntries(from, to, fresh) {
  const key = `${from}|${to}`;
  const hit = cache.get(key);
  if (hit && !fresh && Date.now() - hit.at < 3 * 60000) return hit.rows;
  let rows;
  if (!cw.isConfigured()) rows = sampleEntries(from, to).map((e) => slimEntry(e, new Map()));
  else {
    const [entries, codes] = await Promise.all([
      cw.getAll('/time/entries', { conditions: `timeStart>=[${iso(from)}] and timeStart<[${iso(to)}]`, fields: FIELDS, orderBy: 'timeStart asc' }),
      quality.soft(cw.getAll('/time/chargeCodes', { fields: 'id,name' }), '/time/chargeCodes', []),
    ]);
    const names = new Map(codes.map((c) => [c.id, c.name]));
    rows = entries.filter((e) => e.timeStart && e.member).map((e) => slimEntry(e, names));
  }
  cache.set(key, { at: Date.now(), rows });
  if (cache.size > 20) cache.delete(cache.keys().next().value);
  return rows;
}

// Every rostered technician: active ConnectWise members plus active Dispatch technicians.
async function roster() {
  const out = new Map();
  try { for (const m of await require('./schedule').members()) out.set(norm(m.identifier), { member: m.identifier, name: m.name }); } catch { /* entries still show */ }
  try {
    const s = await require('./users').load();
    for (const u of s.users.values()) {
      if ((u.status || 'active') !== 'active' || !(u.roles || []).includes('tech')) continue;
      const id = norm(u.email.split('@')[0]);
      if (!out.has(id)) out.set(id, { member: id, name: u.name || id });
    }
  } catch { /* entries still show */ }
  return [...out.values()];
}

async function load(ymd, settings, { member, fresh, company } = {}) {
  const wk = weekBounds(ymd);
  let rows = await loadEntries(wk.start - 21 * DAY, wk.end, fresh);
  if (company) rows = rows.filter((e) => norm(e.company) === norm(company));
  if (member) {
    const list = rows.filter((e) => norm(e.member) === norm(member) && e.start >= wk.start && e.start < wk.end)
      .map((e) => ({ id: e.id, start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), hours: r2(e.hours), billable: e.billable, pto: e.pto, ticketId: e.ticketId, summary: e.summary, company: e.company, workType: e.workType, late: (e.entered - e.end) / 60000 > (team.lateTimeEntries?.lateMinutes ?? 5) }));
    return { member, weekStart: new Date(wk.start).toISOString(), entries: await require('./boardscope').redactEntries(list) };
  }
  return { source: cw.isConfigured() ? 'connectwise' : 'sample', generatedAt: new Date().toISOString(), ...summarize(rows, wk, { ...settings, company: company || '' }, Date.now(), await roster()) };
}

module.exports = { load, weekBounds, summarize };

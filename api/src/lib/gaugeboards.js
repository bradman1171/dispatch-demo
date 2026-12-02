// Gauge boards built from ConnectWise data, matching BrightGauge dashboards:
//   'service' = BGS - Service Board, 'onsite' = Onsite.
// Lists (boards, statuses, members) live in config/gauges.json.
// Each widget: { id, title, kind: 'number'|'table'|'bars'|'leaderboard'|'list', ... , items? }
//   items = the tickets behind a number, shown when the widget is clicked.
const quality = require('./quality');
const cw = require('./connectwise');
const sample = require('./sample');
const sampleTeam = require('./sampleteam');
const { loadOpen } = require('./opentickets');
const { addResolveBy, zoned, fromLocal } = require('./sla');
const { slim } = require('./metrics');
const smileback = require('./smileback');
const timeLib = require('./timeentries');
const cfg = require('../config/gauges.json');
const scope = require('./boardscope');
const queues = require('../config/queues.json');

const L = cfg.lists;
const DAY = 86400000;
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const inList = (list) => { const set = new Set((list || []).map(norm)); return (v) => set.has(norm(v)); };
const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
const P1 = (p) => /^priority\s*1/i.test(p || '');
const P2 = (p) => /^priority\s*2/i.test(p || '');
const NO_SLA = (p) => /no sla|do not respond/i.test(p || '');

// ---- time windows (DASHBOARD_TZ; weeks start Sunday) ----
function localMidnight(now, daysBack = 0) {
  const z = zoned(now);
  const t = fromLocal(z.y, z.m, z.d, 0) - daysBack * DAY + 12 * 3600000;
  const w = zoned(t);
  return fromLocal(w.y, w.m, w.d, 0);
}
function windows(now = Date.now()) {
  const z = zoned(now);
  const today = localMidnight(now);
  const weekStart = localMidnight(now, z.dow);
  const monthStart = fromLocal(z.y, z.m, 1, 0);
  return { now, today, yesterday: localMidnight(now, 1), weekStart, prevWeekStart: localMidnight(weekStart - DAY, zoned(weekStart - DAY).dow), monthStart, d7: now - 7 * DAY, d30: now - 30 * DAY };
}

// ---- normalized records ----
function openRow(t, now) {
  return {
    ...slim(t, now),
    parent: !!t.parentTicketId,
    requiredDate: t.requiredDate || null,
    subType: t.subType?.name || '',
    actualHours: Number(t.actualHours) || 0,
    owner: t.owner?.identifier || '',
  };
}
const closedRow = (t) => ({
  id: t.id, summary: t.summary || '', board: t.board?.name || '', status: t.status?.name || '',
  priority: t.priority?.name || '', parent: !!t.parentTicketId, company: t.company?.name || '',
  closedAt: t.closedDate ? new Date(t.closedDate).getTime() : null, closedBy: t.closedBy || '',
  resolvedAt: t.dateResolved ? new Date(t.dateResolved).getTime() : (t.closedDate ? new Date(t.closedDate).getTime() : null),
  resolvedBy: t.resolvedBy || t.closedBy || '', inSla: t.isInSla !== false,
  enteredAt: t.dateEntered ? new Date(t.dateEntered).getTime() : null,
});
const enteredRow = (t) => ({
  id: t.id, board: t.board?.name || '', company: t.company?.name || '', parent: !!t.parentTicketId,
  enteredAt: new Date(t.dateEntered || t._info?.dateEntered).getTime(), actualHours: Number(t.actualHours) || 0, subType: t.subType?.name || '',
});

// What a drill-down row shows.
const item = (r) => ({ id: r.id, summary: r.summary, company: r.company, board: r.board, status: r.status, tech: r.resources || r.tech || r.closedBy || '', sla: r.sla || null, minsToResolve: r.minsToResolve ?? null, ageDays: r.ageDays ?? null, idleDays: r.idleDays ?? null });
const items = (rows) => rows.slice(0, 300).map(item);
const num = (id, title, rows, extra = {}) => ({ id, title, kind: 'number', value: rows.length, items: items(rows), ...extra });

// identifier -> full name, for leaderboards and per-tech tables
let namesCache = null;
async function memberNames() {
  if (!cw.isConfigured()) return new Map([...sample.MEMBERS, ...sampleTeam.MEMBERS].map(([id, name]) => [id.toLowerCase(), name]));
  if (namesCache && Date.now() - namesCache.at < 6 * 3600000) return namesCache.map;
  const rows = await quality.soft(cw.getAll('/system/members', { fields: 'identifier,firstName,lastName' }, 5), '/system/members', []);
  const map = new Map(rows.map((m) => [String(m.identifier).toLowerCase(), `${m.firstName || ''} ${m.lastName || ''}`.trim() || m.identifier]));
  namesCache = { at: Date.now(), map };
  return map;
}

// ---- data loading ----
async function loadServiceData(w) {
  if (!cw.isConfigured()) return sampleServiceData(w);
  const since = iso(Math.min(w.prevWeekStart, w.d7));
  const enteredSince = iso(Math.min(w.monthStart, w.d30));
  const [open, closed, entered, projects] = await Promise.all([
    loadOpen('closedFlag=false', 30),
    cw.getAll('/service/tickets', { conditions: `closedFlag=true and closedDate>=[${since}]${scope.excludeCondition()}`, fields: 'id,summary,board,status,priority,parentTicketId,company,dateEntered,closedDate,closedBy,dateResolved,resolvedBy,isInSla' }, 20),
    cw.getAll('/service/tickets', { conditions: `dateEntered>=[${enteredSince}]${scope.excludeCondition()}`, fields: 'id,board,company,parentTicketId,dateEntered,actualHours,subType' }, 30),
    // Projects need the API member to have Project > Project Manager (inquire); if not, the project gauges say so.
    quality.soft(cw.getAll('/project/projects', { conditions: 'closedFlag=false', fields: 'id,name,company,status,manager,_info' }, 5), '/project/projects', null),
  ]);
  return {
    open: open.map((t) => openRow(t, w.now)), closed: scope.filterTickets(closed).map(closedRow), entered: scope.filterTickets(entered).map(enteredRow),
    projects: projects && projects.map((p) => ({ id: p.id, name: p.name || '', company: p.company?.name || '', status: p.status?.name || '', manager: p.manager?.name || p.manager?.identifier || '', updatedAt: new Date(p._info?.lastUpdated || 0).getTime() })),
  };
}

async function loadOnsiteData(w) {
  const board = cfg.onsite.board;
  if (!cw.isConfigured()) return sampleOnsiteData(w);
  const open = await loadOpen(`closedFlag=false and board/name="${board}"`, 5);
  const ids = open.map((t) => t.id);
  const schedule = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    if (!chunk.length) break;
    const rows = await quality.soft(cw.getAll('/schedule/entries', { conditions: `type/identifier="S" and doneFlag=false and objectId in (${chunk.join(',')})`, fields: 'id,objectId,member,dateStart,dateEnd,doneFlag' }, 3), '/schedule/entries', []);
    schedule.push(...rows);
  }
  const [entries, codes] = await Promise.all([
    cw.getAll('/time/entries', {
      conditions: `timeStart>=[${iso(w.d30)}]`,
      fields: 'id,member,timeStart,timeEnd,actualHours,hoursBilled,billableOption,chargeToType,chargeToId,ticket,company,dateEntered,workType',
    }, 30),
    quality.soft(cw.getAll('/time/chargeCodes', { fields: 'id,name' }), '/time/chargeCodes', []),
  ]);
  const codeName = new Map(codes.map((c) => [c.id, c.name]));
  return {
    open: open.map((t) => openRow(t, w.now)),
    schedule: schedule.map((s) => ({ ticketId: s.objectId, member: s.member?.identifier || '', memberName: s.member?.name || '', start: s.dateStart ? new Date(s.dateStart).getTime() : null, end: s.dateEnd ? new Date(s.dateEnd).getTime() : null })),
    entries: await scope.redactEntries(entries.map((e) => timeRow(e, codeName))),
  };
}

function timeRow(e, codeName = new Map()) {
  const billable = String(e.billableOption) === 'Billable' ? Number(e.hoursBilled ?? e.actualHours) || 0 : 0;
  return {
    member: e.member?.identifier || '', memberName: e.member?.name || e.member?.identifier || '',
    start: new Date(e.timeStart).getTime(), end: new Date(e.timeEnd || e.timeStart).getTime(),
    hours: Number(e.actualHours) || (new Date(e.timeEnd || e.timeStart) - new Date(e.timeStart)) / 3600000,
    billable, chargeCode: e.chargeToType === 'ChargeCode' ? (codeName.get(e.chargeToId) || '') : '',
    ticketId: e.chargeToType === 'ServiceTicket' ? e.chargeToId : null,
    summary: e.ticket?.summary || '', company: e.company?.name || '',
    enteredAt: new Date(e.dateEntered || e.timeEnd || e.timeStart).getTime(),
  };
}

// ---- sample data (same shapes) ----
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
async function sampleOpenAll(w) {
  const raw = sample.snapshot(sample.BOARDS.map((b) => b.name)).open;
  await addResolveBy(raw);
  return raw.map((t) => openRow({ ...t, subType: { name: ['Email', 'Network', 'Printer', 'User Setup', 'Security'][t.id % 5] }, actualHours: (t.id % 13) / 1.3, requiredDate: t.id % 4 ? null : new Date(w.now + 3 * DAY).toISOString() }, w.now));
}
async function sampleServiceData(w) {
  const r = rng(5);
  const open = await sampleOpenAll(w);
  const boards = scope.filterBoardNames(sample.BOARDS.map((b) => b.name));
  const closers = sampleTeam.MEMBERS.map((m) => m[0]);
  const closed = Array.from({ length: 140 }, (_, i) => {
    const at = w.now - Math.pow(r(), 1.3) * 14 * DAY;
    return { id: 440000 + i, summary: 'Sample closed ticket', board: boards[i % boards.length], status: '>Closed', priority: 'Priority 4 - ( 24 hours)', parent: false, company: '', closedAt: at, closedBy: closers[Math.floor(r() * closers.length)], resolvedAt: at, resolvedBy: closers[Math.floor(r() * closers.length)], inSla: r() > 0.12, enteredAt: at - (0.1 + r() * r() * 6) * DAY };
  });
  const entered = [...open.map((t) => ({ id: t.id, board: t.board, company: t.company, parent: t.parent, enteredAt: new Date(t.entered).getTime(), actualHours: t.actualHours, subType: t.subType })),
    ...closed.map((c) => ({ id: c.id, board: c.board, company: open[c.id % open.length].company, parent: false, enteredAt: c.closedAt - r() * 3 * DAY, actualHours: r() * 12, subType: ['Email', 'Network', 'Printer', 'User Setup', 'Security'][c.id % 5] }))];
  const pnames = ['Server migration', 'M365 tenant move', 'Firewall replacement', 'New office buildout', 'Laptop refresh', 'Backup overhaul', 'Wi-Fi upgrade', 'Phone system cutover', 'Intune rollout', 'Domain cleanup', 'Network redesign', 'SharePoint migration'];
  const projects = pnames.map((name, i) => ({ id: 9100 + i, name, company: open[(i * 7) % open.length].company, status: ['In progress', 'Scheduled', 'On hold'][i % 3], manager: sampleTeam.MEMBERS[i % sampleTeam.MEMBERS.length][1], updatedAt: w.now - r() * r() * 20 * DAY }));
  return { open, closed, entered, projects };
}
async function sampleOnsiteData(w) {
  const r = rng(9);
  const open = (await sampleOpenAll(w)).filter((t) => t.board === cfg.onsite.board);
  const schedule = [];
  open.forEach((t, i) => {
    if (!t.resources) return;
    if (i % 3 === 0) schedule.push({ ticketId: t.id, member: t.resources.split(',')[0], memberName: t.resources.split(',')[0], start: w.now - (1 + r() * 3) * DAY, end: w.now - (1 + r() * 3) * DAY + 3600000 });
    else if (i % 3 === 1) schedule.push({ ticketId: t.id, member: t.resources.split(',')[0], memberName: t.resources.split(',')[0], start: w.now + (1 + r() * 3) * DAY, end: w.now + (1 + r() * 3) * DAY + 3600000 });
  });
  const all = await sampleOpenAll(w);
  const entries = sampleTeam.sampleEntries(w.now).map((e, i) => {
    const t = all[i % all.length];
    return timeRow({ ...e, chargeToType: i % 9 === 0 ? 'ChargeCode' : 'ServiceTicket', chargeToId: i % 9 === 0 ? 1 : t.id, ticket: { summary: t.summary }, company: { name: t.company } }, new Map([[1, 'Accountability Hours']]));
  });
  return { open, schedule, entries };
}

// ---- Service Board widgets ----
async function serviceBoard(now = Date.now()) {
  const w = windows(now);
  const [d, names] = await Promise.all([loadServiceData(w), memberNames()]);
  const nameOf = (id) => names.get(String(id || '').toLowerCase()) || id;
  const open = d.open.filter((t) => !t.parent);
  const waiting = inList(L.waitingStatuses);
  const live = (t) => !(t.sla && t.sla.paused);
  const breached = (t) => live(t) && t.minsToResolve != null && t.minsToResolve < 0;
  const notIn = (list) => { const f = inList(list); return (t) => !f(t.board); };
  const onBoards = (list) => { const f = inList(list); return (t) => f(t.board); };
  const skipSummary = inList(L.skipSummaries);
  const hdSkip = inList((queues.excludeSummaries || []).concat(L.skipSummaries));
  const isWeek = (ts) => ts != null && ts >= w.weekStart;
  const isToday = (ts) => ts != null && ts >= w.today;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);

  const widgets = [];
  widgets.push(num('total', 'Total service tickets', open.filter(notIn(L.serviceExclude))));
  widgets.push(num('untouched7', 'Untouched 7+ days', open.filter((t) => onBoards(L.untouchedBoards)(t) && t.idleDays >= 7 && !skipSummary(t.summary)), { status: 'serious' }));
  widgets.push(num('pastResponse', 'Past response SLA', open.filter((t) => notIn(L.slaExclude)(t) && t.sla?.stage === 'Respond' && live(t) && t.sla.mins != null && t.sla.mins < 0 && !breached(t)), { status: 'critical', note: 'not yet responded, response goal passed' }));
  widgets.push(num('overdueRes', 'Overdue resolution', open.filter((t) => notIn(L.overdueExclude)(t) && !waiting(t.status) && !NO_SLA(t.priority) && breached(t)), { status: 'critical' }));
  widgets.push(num('breach60', '60 minutes or less to breach', open.filter((t) => notIn(L.slaExclude)(t) && !waiting(t.status) && !NO_SLA(t.priority) && live(t) && t.minsToResolve > 0 && t.minsToResolve <= 60), { status: 'serious' }));
  const todayStat = inList(L.todayExcludeStatuses);
  const req = open.filter((t) => notIn(L.todayExclude)(t) && !todayStat(t.status) && !NO_SLA(t.priority) && live(t) && t.minsToResolve != null && t.minsToResolve <= 1020);
  widgets.push(num('todayReq', 'Today’s required resolutions', req, { split: [{ label: 'Due today', value: req.filter((t) => t.minsToResolve > 0).length }, { label: 'Past due', value: req.filter((t) => t.minsToResolve <= 0).length, status: 'critical' }] }));
  const onTimeBoards = onBoards(L.onTimeBoards);
  const closedWeekSla = d.closed.filter((c) => isWeek(c.closedAt) && onTimeBoards(c) && !NO_SLA(c.priority));
  const onTime = pct(closedWeekSla.filter((c) => c.inSla).length, closedWeekSla.length);
  widgets.push({ id: 'onTime', title: 'On-Time Resolution % (This Week)', kind: 'number', value: onTime == null ? '—' : `${onTime}%`, status: onTime == null ? null : onTime >= 90 ? 'good' : onTime >= 80 ? 'warning' : 'critical', note: `${closedWeekSla.filter((c) => c.inSla).length} of ${closedWeekSla.length} closed on time` });
  const closedToday = d.closed.filter((c) => isToday(c.closedAt) && notIn(L.openedClosedExclude)(c));
  const openedToday = d.entered.filter((e) => isToday(e.enteredAt) && notIn(L.openedClosedExclude)(e));
  widgets.push(num('closedToday', 'Closed today', closedToday));
  widgets.push({ id: 'openedToday', title: 'Opened Today', kind: 'number', value: openedToday.length });
  const kEntered = d.entered.filter((e) => isToday(e.enteredAt) && notIn(L.killExclude)(e)).length;
  const kClosed = d.closed.filter((c) => isToday(c.closedAt) && notIn(L.killExclude)(c)).length;
  const kill = pct(kClosed, kEntered);
  widgets.push({ id: 'killToday', title: 'Kill Rate % Today', kind: 'number', value: kill == null ? '—' : `${kill}%`, status: kill == null ? null : kill >= 100 ? 'good' : kill >= 80 ? 'warning' : 'critical', note: `${kClosed} closed / ${kEntered} opened` });
  const urgentStat = inList(L.urgentRmmExcludeStatuses);
  widgets.push(num('urgentRmm', 'Urgent alerts (RMM)', open.filter((t) => norm(t.board) === 'rmm alerts' && !urgentStat(t.status) && P1(t.priority)), { status: 'critical' }));
  const boardCount = (id, title, list, extra) => num(id, title, open.filter((t) => onBoards(list)(t) && (!extra || extra(t))));
  widgets.push(boardCount('helpdesk', 'Helpdesk tickets', L.helpdeskBoards, (t) => !hdSkip(t.summary)));
  widgets.push(boardCount('onsite', 'Onsite tickets', ['Onsite']));
  widgets.push(boardCount('tier2', 'Tier 2 escalation tickets', ['Tier 2 Reactive']));
  widgets.push(boardCount('proactive', 'Proactive tickets', ['Proactive Services']));
  widgets.push(boardCount('clientSuccess', 'Client Success tickets', ['Client Success']));
  widgets.push(boardCount('accountMgmt', 'Account Management', ['Account Management']));
  const rmmClosed = inList(L.rmmClosedStatuses);
  widgets.push(boardCount('rmm', 'RMM tickets', ['RMM Alerts'], (t) => !rmmClosed(t.status)));
  widgets.push(num('noDue', 'Tickets without due date', open.filter((t) => onBoards(L.noDueDateBoards)(t) && !t.requiredDate)));
  const p1 = open.filter((t) => onBoards(L.p1Boards)(t) && P1(t.priority));
  const p2 = open.filter((t) => onBoards(L.p2Boards)(t) && P2(t.priority) && !t.inSla);
  widgets.push(num('immediate', 'Immediate attention required', [...p1, ...p2], { status: p1.length + p2.length ? 'critical' : 'good', split: [{ label: 'Priority 1', value: p1.length }, { label: 'P2 past resolution', value: p2.length }] }));
  widgets.push({ id: 'openedMtd', title: 'Tickets Opened This Month', kind: 'number', value: d.entered.filter((e) => e.enteredAt >= w.monthStart).length });
  const resWeekEntered = d.entered.filter((e) => e.enteredAt >= w.weekStart && notIn(L.weekKillEnteredExclude)(e)).length;
  const resWeekResolved = d.closed.filter((c) => isWeek(c.resolvedAt) && notIn(L.weekKillResolvedExclude)(c)).length;
  const wk = pct(resWeekResolved, resWeekEntered);
  widgets.push({ id: 'killWeek', title: 'Kill Rate % This Week', kind: 'number', value: wk == null ? '—' : `${wk}%`, status: wk == null ? null : wk >= 100 ? 'good' : wk >= 80 ? 'warning' : 'critical', note: `${resWeekResolved} resolved / ${resWeekEntered} opened` });
  widgets.push({ id: 'resolvedWeek', title: 'Tickets Resolved This Week', kind: 'number', value: d.closed.filter((c) => isWeek(c.resolvedAt)).length });
  const notRes = d.closed.filter((c) => c.resolvedAt >= w.d7 && !c.inSla && !NO_SLA(c.priority));
  widgets.push(num('notResolvedSla', 'Not resolved within SLA (last 7 days)', notRes, { status: notRes.length ? 'serious' : 'good' }));
  widgets.push({ id: 'closedLastWeek', title: 'Tickets Closed Last Week', kind: 'number', value: d.closed.filter((c) => c.closedAt >= w.prevWeekStart && c.closedAt < w.weekStart).length });

  // Leaderboard: resolved this week by tech
  const lbBoards = onBoards(L.leaderboardBoards);
  const lbSkipCloser = inList(L.leaderboardExcludeClosers);
  const lbSkipStatus = inList(L.leaderboardExcludeStatuses);
  const counts = new Map();
  d.closed.filter((c) => isWeek(c.resolvedAt) && lbBoards(c) && !c.parent && c.resolvedBy && !lbSkipCloser(c.closedBy) && !lbSkipStatus(c.status) && norm(c.summary) !== 'weekly back-up review')
    .forEach((c) => counts.set(c.resolvedBy, (counts.get(c.resolvedBy) || 0) + 1));
  widgets.push({ id: 'leaderboard', title: 'Tickets Resolved This Week', kind: 'leaderboard', rows: [...counts].map(([member, count]) => ({ member, name: nameOf(member), count })).sort((a, b) => b.count - a.count).slice(0, 10) });

  // High hour tickets by client (opened last 30 days)
  const hh = new Map();
  d.entered.filter((e) => e.enteredAt >= w.d30 && e.actualHours > 4).forEach((e) => {
    const r = hh.get(e.company) || { company: e.company, h10: 0, h8: 0, h6: 0, h4: 0 };
    if (e.actualHours > 10) r.h10++; else if (e.actualHours > 8) r.h8++; else if (e.actualHours > 6) r.h6++; else r.h4++;
    hh.set(e.company, r);
  });
  widgets.push({ id: 'highHours', title: 'High-Hour Tickets by Client (Last 30 Days)', kind: 'table', wide: true,
    columns: ['Client', '10+ hrs', '8–10 hrs', '6–8 hrs', '4–6 hrs'],
    rows: [...hh.values()].sort((a, b) => (b.h10 * 4 + b.h8 * 3 + b.h6 * 2 + b.h4) - (a.h10 * 4 + a.h8 * 3 + a.h6 * 2 + a.h4)).slice(0, 12).map((r) => [r.company || '(none)', r.h10, r.h8, r.h6, r.h4]) });

  // Hours by subtype (last 30 days)
  const st = new Map();
  d.entered.filter((e) => e.enteredAt >= w.d30 && onBoards(L.subtypeBoards)(e) && !e.parent && norm(e.company) !== 'intergalactic')
    .forEach((e) => st.set(e.subType || '(none)', (st.get(e.subType || '(none)') || 0) + e.actualHours));
  widgets.push({ id: 'subtype', title: 'Hours by Subtype (Last 30 Days)', kind: 'bars', unit: 'h', rows: [...st].map(([name, value]) => ({ name, value: Math.round(value * 10) / 10 })).sort((a, b) => b.value - a.value).slice(0, 10) });

  // All untouched 7+ days, by board
  const ut = open.filter((t) => t.idleDays >= 7);
  const byBoard = new Map(); ut.forEach((t) => byBoard.set(t.board, (byBoard.get(t.board) || 0) + 1));
  widgets.push({ id: 'untouchedAll', title: 'All Untouched 7+ Days, by Board', kind: 'bars', rows: [...byBoard].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value), items: items(ut.sort((a, b) => b.idleDays - a.idleDays)) });

  // ---- Projects (on BGS - Service Board) ----
  if (d.projects) {
    const stale = d.projects.filter((p) => p.updatedAt < now - 6 * DAY).sort((a, b) => a.updatedAt - b.updatedAt);
    widgets.push({ id: 'projects', title: 'Total Open Projects', kind: 'number', value: d.projects.length });
    widgets.push({ id: 'projectsStale', title: 'Projects Untouched 6+ Days', kind: 'number', value: stale.length, status: stale.length ? 'serious' : 'good' });
    widgets.push({ id: 'projectsList', title: 'Projects Untouched 6+ Days', kind: 'list', wide: true, columns: ['Project', 'Client', 'Manager', 'Status', 'Last updated'],
      rows: stale.slice(0, 15).map((p) => ({ cells: [p.name, p.company, p.manager, p.status, new Date(p.updatedAt).toISOString()] })), empty: 'Every project was touched in the last 6 days.' });
  } else {
    widgets.push({ id: 'projects', title: 'Total Open Projects', kind: 'number', value: '—', note: 'API member needs Project inquire access' });
  }

  // ---- Extras (not on the BrightGauge board) ----
  const svc = open.filter(notIn(L.serviceExclude));
  const unassigned = svc.filter((t) => !String(t.resources || '').trim() && (!t.tech || t.tech === 'Unassigned'));
  widgets.push(num('unassigned', 'Unassigned tickets', unassigned, { status: unassigned.length ? 'warning' : 'good', extra: true }));
  const waitingClient = svc.filter((t) => /^waiting client/i.test(t.status));
  widgets.push(num('waitingClient', 'Waiting on client', waitingClient, { extra: true, note: 'SLA paused' }));
  const resolvedWk = d.closed.filter((c) => isWeek(c.resolvedAt) && c.enteredAt && !c.parent);
  const avgH = resolvedWk.length ? resolvedWk.reduce((n, c) => n + (c.resolvedAt - c.enteredAt), 0) / resolvedWk.length / 3600000 : null;
  widgets.push({ id: 'avgResolve', title: 'Avg Time to Resolve (This Week)', kind: 'number', extra: true,
    value: avgH == null ? '—' : avgH >= 48 ? `${(avgH / 24).toFixed(1)}d` : `${avgH.toFixed(1)}h`, note: `${resolvedWk.length} tickets, opened to resolved` });
  const AGE = [['Under 3 days', 0, 3], ['3–6 days', 3, 7], ['7–13 days', 7, 14], ['14–29 days', 14, 30], ['30+ days', 30, Infinity]];
  widgets.push({ id: 'aging', title: 'Open Ticket Age', kind: 'bars', extra: true, rows: AGE.map(([name, a, b]) => ({ name, value: svc.filter((t) => t.ageDays >= a && t.ageDays < b).length })) });
  const pr = new Map(); svc.forEach((t) => { const k = (t.priority || '(none)').replace(/\s*-\s*\(.*$/, ''); pr.set(k, (pr.get(k) || 0) + 1); });
  widgets.push({ id: 'byPriority', title: 'Open Tickets by Priority', kind: 'bars', extra: true, rows: [...pr].map(([name, value]) => ({ name, value })).sort((a, b) => a.name.localeCompare(b.name)) });
  const byTech = new Map(); svc.forEach((t) => String(t.resources || '').split(/\s*,\s*/).filter(Boolean).forEach((m) => byTech.set(m, (byTech.get(m) || 0) + 1)));
  widgets.push({ id: 'byTech', title: 'Open Tickets per Tech', kind: 'bars', extra: true, rows: [...byTech].map(([m, value]) => ({ name: nameOf(m), value })).sort((a, b) => b.value - a.value).slice(0, 12) });
  const byCo = new Map(); svc.forEach((t) => byCo.set(t.company, (byCo.get(t.company) || 0) + 1));
  widgets.push({ id: 'byClient', title: 'Clients with the Most Open Tickets', kind: 'bars', extra: true, rows: [...byCo].map(([name, value]) => ({ name: name || '(none)', value })).sort((a, b) => b.value - a.value).slice(0, 10) });
  // Opened vs closed, last 7 days
  const dayRows = [];
  for (let i = 6; i >= 0; i--) {
    const a = localMidnight(now, i), b = i ? localMidnight(now, i - 1) : now + 1;
    const z = zoned(a + 12 * 3600000);
    const label = new Date(Date.UTC(z.y, z.m - 1, z.d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const o = d.entered.filter((e) => e.enteredAt >= a && e.enteredAt < b && notIn(L.openedClosedExclude)(e)).length;
    const c = d.closed.filter((x) => x.closedAt >= a && x.closedAt < b && notIn(L.openedClosedExclude)(x)).length;
    dayRows.push([label, o, c, c - o]);
  }
  widgets.push({ id: 'openedClosed', title: 'Opened vs. Closed (Last 7 Days)', kind: 'table', extra: true, columns: ['Day', 'Opened', 'Closed', 'Net'], numeric: [1, 2, 3], signed: [3], rows: dayRows });
  const oldest = svc.filter((t) => !t.parent).sort((a, b) => b.ageDays - a.ageDays).slice(0, 10);
  widgets.push({ id: 'oldest', title: 'Oldest Open Tickets', kind: 'list', extra: true, wide: true, columns: ['#', 'Summary', 'Client', 'Board', 'Age (days)'], numeric: [4],
    rows: oldest.map((t) => ({ ticket: t.id, cells: [t.id, t.summary, t.company, t.board, t.ageDays] })) });

  // SmileBack: smile streak + smiles by tech (smiles only)
  try {
    const sb = smileback.isConfigured() ? await smileback.loadLive(w.weekStart, now) : sampleTeam.sampleSmile(w.weekStart, now);
    widgets.push({ id: 'streak', title: 'Smile Streak', kind: 'number', value: sb.streakDays ?? '—', note: 'days since a negative reaction' });
    widgets.push({ id: 'smiles', title: 'Smiles by Tech (This Week)', kind: 'leaderboard', rows: sb.byAgent.map((a) => ({ member: a.agent, name: a.agent, count: a.positive })).slice(0, 10) });
  } catch { /* SmileBack is optional */ }

  const GROUPS = {
    'SLA and urgent': ['immediate', 'overdueRes', 'pastResponse', 'breach60', 'todayReq', 'urgentRmm', 'notResolvedSla', 'onTime'],
    'Today and this week': ['total', 'openedToday', 'closedToday', 'killToday', 'resolvedWeek', 'killWeek', 'closedLastWeek', 'openedMtd', 'untouched7', 'noDue', 'streak'],
    'Open by board': ['helpdesk', 'onsite', 'tier2', 'rmm', 'proactive', 'clientSuccess', 'accountMgmt'],
    'Projects': ['projects', 'projectsStale'],
    'Extras (not on BrightGauge)': ['unassigned', 'waitingClient', 'avgResolve'],
  };
  const groupOf = new Map(Object.entries(GROUPS).flatMap(([g, ids]) => ids.map((id, i) => [id, { g, i }])));
  widgets.forEach((x) => { const m = groupOf.get(x.id); if (m) { x.group = m.g; x.order = m.i; } });
  const order = Object.keys(GROUPS);
  widgets.sort((a, b) => (a.group ? order.indexOf(a.group) : 99) - (b.group ? order.indexOf(b.group) : 99) || (a.order ?? 0) - (b.order ?? 0));
  return { generatedAt: new Date(now).toISOString(), title: 'Service Board', widgets, notIncluded: cfg.notIncluded };
}

// ---- Onsite widgets ----
async function onsiteBoard(now = Date.now()) {
  const w = windows(now);
  const [d, names] = await Promise.all([loadOnsiteData(w), memberNames()]);
  const nameOf = (id) => names.get(String(id || '').toLowerCase()) || id;
  const skipIds = new Set(cfg.onsite.excludeTicketIds.map(Number));
  const open = d.open.filter((t) => !skipIds.has(Number(t.id)));
  const skipSummary = inList(L.skipSummaries);
  const live = (t) => !(t.sla && t.sla.paused);
  const schedByTicket = new Map();
  d.schedule.forEach((s) => { if (!schedByTicket.has(s.ticketId)) schedByTicket.set(s.ticketId, []); schedByTicket.get(s.ticketId).push(s); });
  const ticketById = new Map(open.map((t) => [t.id, t]));

  const widgets = [];
  widgets.push(num('overdue', 'Overdue onsite tickets', open.filter((t) => live(t) && t.minsToResolve != null && t.minsToResolve < 0), { status: 'critical' }));
  widgets.push(num('unscheduled', 'Unscheduled tickets', open.filter((t) => !skipSummary(t.summary) && !(schedByTicket.get(t.id) || []).some((s) => s.start)), { status: 'warning' }));
  widgets.push(num('unassigned', 'Unassigned onsite tickets', open.filter((t) => !String(t.resources || '').trim()), { status: 'warning' }));
  widgets.push(num('old', 'Old tickets (7+ days)', open.filter((t) => !t.parent && t.ageDays > 7), { status: 'serious' }));

  // Past scheduled, still open: schedule ended and wasn't marked done
  const past = d.schedule.filter((s) => s.end && s.end < now - 6 * 60000 && ticketById.has(s.ticketId))
    .sort((a, b) => a.end - b.end)
    .map((s) => { const t = ticketById.get(s.ticketId); return { id: t.id, summary: t.summary, company: t.company, contact: t.contact, tech: s.memberName && s.memberName !== s.member ? s.memberName : nameOf(s.member), scheduledEnd: new Date(s.end).toISOString(), sla: t.sla, minsToResolve: t.minsToResolve }; });
  widgets.push({ id: 'pastSchedule', title: 'Past Schedule Onsite Tickets', kind: 'list', wide: true, columns: ['#', 'Summary', 'Client', 'Tech', 'Was scheduled'],
    rows: past.map((p) => ({ ticket: p.id, cells: [p.id, p.summary, p.company, p.tech, p.scheduledEnd] })), empty: 'Nothing past its scheduled time.' });

  // Weekly billed hours per technician
  const members = cfg.onsite.billedMembers.map((x) => x.toLowerCase());
  const acct = inList(cfg.onsite.accountabilityChargeCodes);
  const per = new Map(members.map((m) => [m, { member: m, name: nameOf(m), today: 0, yesterday: 0, week: 0, acct: 0 }]));
  d.entries.forEach((e) => {
    const r = per.get(e.member.toLowerCase());
    if (!r) return;
    if (e.start >= w.today) r.today += e.billable;
    else if (e.start >= w.yesterday) r.yesterday += e.billable;
    if (e.start >= w.d7) { r.week += e.billable; if (acct(e.chargeCode)) r.acct += e.hours; }
  });
  const f2 = (n) => Math.round(n * 100) / 100;
  widgets.push({ id: 'billed', title: 'Weekly Billed Hours per Technician', kind: 'table', wide: true,
    columns: ['Technician', 'Today', 'Yesterday', 'Last 7 days', 'Accountability (7d)', 'Avg / day'],
    numeric: [1, 2, 3, 4, 5], hoursCols: [1, 2, 3, 5],
    rows: [...per.values()].map((r) => [r.name, f2(r.today), f2(r.yesterday), f2(r.week), f2(r.acct), f2((r.week + r.acct) / 5)]) });

  // Tickets sorted by labor usage (past 30 days)
  const labor = new Map();
  d.entries.filter((e) => e.ticketId && members.includes(e.member.toLowerCase()) && norm(e.company) !== 'acme' && e.start >= w.d30)
    .forEach((e) => {
      const k = `${e.member}|${e.ticketId}`;
      const r = labor.get(k) || { member: nameOf(e.member), ticket: e.ticketId, summary: e.summary, company: e.company, hours: 0 };
      r.hours += e.billable; labor.set(k, r);
    });
  widgets.push({ id: 'labor', title: 'Tickets by Labor Used (Last 30 Days)', kind: 'list', numeric: [3], columns: ['Tech', '#', 'Summary', 'Billable hrs'],
    rows: [...labor.values()].filter((r) => r.hours > 0).sort((a, b) => b.hours - a.hours).slice(0, 15).map((r) => ({ ticket: r.ticket, cells: [r.member, r.ticket, r.summary || r.company, f2(r.hours)] })) });

  // Late time entries (rolling 1 week)
  const lateNames = inList(cfg.onsite.lateMembers);
  const skipCodes = inList(cfg.onsite.skipChargeCodes);
  const late = d.entries.filter((e) => e.end >= now - 168 * 3600000 && (lateNames(e.memberName) || members.includes(e.member.toLowerCase())) && !skipCodes(e.chargeCode) && (e.enteredAt - e.end) / 60000 > 5)
    .sort((a, b) => (b.enteredAt - b.end) - (a.enteredAt - a.end));
  widgets.push({ id: 'late', title: 'Late Time Entries (Last 7 Days)', kind: 'list', columns: ['Tech', '#', 'Work ended', 'Entered', 'Late by'],
    minCols: [4],
    rows: late.slice(0, 25).map((e) => ({ ticket: e.ticketId, cells: [nameOf(e.member) || e.memberName, e.ticketId || '—', new Date(e.end).toISOString(), new Date(e.enteredAt).toISOString(), Math.round((e.enteredAt - e.end) / 60000)] })), empty: 'No late entries.' });

  return { generatedAt: new Date(now).toISOString(), title: 'Onsite Gauges', widgets };
}

module.exports = { serviceBoard, onsiteBoard, windows };

// Turns raw ConnectWise tickets into the slim list and counts the dashboard
// uses. The browser does the grouping and drill-down from the slim list.
const { podForCompany, queueForBoard, isNextUp } = require('./pods');
const { zoned, fromLocal } = require('./sla');

const DAY = 24 * 60 * 60 * 1000;

// Midnight today in DASHBOARD_TZ as a UTC ISO string (for ConnectWise conditions).
function startOfToday(now = Date.now()) {
  const z = zoned(now);
  return new Date(fromLocal(z.y, z.m, z.d, 0)).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
// Sunday 12:00 AM of the current week in DASHBOARD_TZ (weeks run Sunday through Saturday).
function startOfWeekSunday(now = Date.now()) {
  const z = zoned(now);
  const t = fromLocal(z.y, z.m, z.d, 0) - z.dow * 86400000 + 12 * 3600000; // noon guard for DST
  const w = zoned(t);
  return new Date(fromLocal(w.y, w.m, w.d, 0)).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function endOfToday(now = Date.now()) {
  const z = zoned(now);
  return fromLocal(z.y, z.m, z.d, 24 * 60);
}

// Who the ticket is assigned to: owner if set, else the first resource.
function techOf(t) {
  if (t.owner && t.owner.identifier) return t.owner.identifier;
  if (t.resources) return String(t.resources).split(',')[0].trim();
  return 'Unassigned';
}

const AGE_BUCKETS = [
  { key: 'a0', label: '< 1 day', max: 1, status: 'good' },
  { key: 'a1', label: '1–3 days', max: 3, status: 'good' },
  { key: 'a3', label: '3–7 days', max: 7, status: 'warning' },
  { key: 'a7', label: '7–14 days', max: 14, status: 'serious' },
  { key: 'a14', label: '14–30 days', max: 30, status: 'critical' },
  { key: 'a30', label: '30+ days', max: Infinity, status: 'critical' },
];

function slim(t, now) {
  const entered = new Date(t.dateEntered || t._info?.dateEntered).getTime();
  const updated = new Date(t._info?.lastUpdated || t.lastUpdated || entered).getTime();
  const ageDays = (now - entered) / DAY;
  const queue = queueForBoard(t.board?.name);
  const pod = queue && queue.pods ? podForCompany(t.company?.name) : null;
  const due = t._resolveBy ? new Date(t._resolveBy).getTime() : null;
  return {
    id: t.id,
    summary: t.summary || '',
    company: t.company?.name || t.company?.identifier || '',
    contact: t.contactName || t.contact?.name || '',
    board: t.board?.name || '',
    status: t.status?.name || '',
    priority: t.priority?.name || '',
    tech: techOf(t),
    resources: t.resources || '',
    // Everyone on the ticket (owner + resources), lowercase identifiers, for 'assigned to me' and people columns.
    assignees: [...new Set([t.owner?.identifier, ...String(t.resources || '').split(',')].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))],
    pod: pod ? pod.name : '',
    podCode: pod ? pod.code : 0,
    queue: queue ? queue.id : '',
    nextUp: isNextUp(t),
    resolveBy: due ? new Date(due).toISOString() : null,
    minsToResolve: due ? Math.round((due - now) / 60000) : null,
    sla: t._sla ? {
      stage: t._sla.stage,
      due: t._sla.due,
      mins: t._sla.due ? Math.round((new Date(t._sla.due).getTime() - now) / 60000) : null,
      paused: t._sla.paused,
      source: t._sla.source,
    } : null,
    ageDays: Math.floor(ageDays),
    age: (AGE_BUCKETS.find((b) => ageDays < b.max) || AGE_BUCKETS[AGE_BUCKETS.length - 1]).key,
    idleDays: Math.floor((now - updated) / DAY),
    inSla: t.isInSla !== false,
    entered: new Date(entered).toISOString(),
  };
}

// closedThisWeek: [{ closedBy }], names: Map(identifier -> full name), exclude: Set(lowercase ids)
function leaderboard(closedThisWeek, names = new Map(), exclude = new Set()) {
  const counts = new Map();
  for (const t of closedThisWeek) {
    const id = String(t.closedBy || '').trim();
    if (!id || exclude.has(id.toLowerCase())) continue;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ member: id, name: names.get(id.toLowerCase()) || id, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function buildMetrics({ open, createdToday, closedToday, closedThisWeek, names, exclude, queue, now = Date.now() }) {
  const tickets = open.map((t) => slim(t, now));
  const closedOnTime = closedToday.filter((t) => t.isInSla !== false).length;
  return {
    generatedAt: new Date(now).toISOString(),
    endOfToday: new Date(endOfToday(now)).toISOString(),
    queue: queue ? { id: queue.id, name: queue.name, pods: queue.pods } : null,
    today: {
      created: createdToday.length,
      closed: closedToday.length,
      onTimePct: closedToday.length ? Math.round((closedOnTime / closedToday.length) * 1000) / 10 : null,
    },
    aging: AGE_BUCKETS.map(({ key, label, status }) => ({ key, label, status })),
    leaderboard: closedThisWeek ? { weekStart: startOfWeekSunday(now), rows: leaderboard(closedThisWeek, names, exclude) } : null,
    tickets,
  };
}

module.exports = { buildMetrics, startOfToday, startOfWeekSunday, techOf, slim };

// Works out a ticket's "resolve by" time (what BrightGauge shows as
// "Resolve by" / "Overdue in (Min)").
//
// ConnectWise's ticket API doesn't return the resolution deadline directly, so:
//  1. If the ticket's slaStatus text contains a date, use it.
//  2. Otherwise: date entered + the SLA's resolution hours for the ticket's
//     priority, counted in the SLA calendar's business hours, plus any time
//     the ticket spent waiting (SLA paused).
// Results are an estimate until checked against BrightGauge.

const quality = require('./quality');
const cw = require('./connectwise');

const TZ = () => process.env.DASHBOARD_TZ || 'America/Boise';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const CACHE_MS = 60 * 60 * 1000;
const cache = new Map(); // key -> { at, value }

async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await fn().catch(() => null);
  cache.set(key, { at: Date.now(), value });
  return value;
}

// ---- time zone helpers ----
function zoned(ms, tz = TZ()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, dow: DAYS.indexOf(p.weekday.toLowerCase()), min: +p.hour * 60 + +p.minute };
}
// UTC ms for a local wall-clock time in tz.
function fromLocal(y, m, d, minutes, tz = TZ()) {
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const z = zoned(guess, tz);
  const diff = (Date.UTC(z.y, z.m - 1, z.d, 0, z.min) - guess);
  return guess - diff;
}
const hm = (s) => {
  if (!s) return null;
  const m = String(s).match(/(\d{1,2}):(\d{2})/);
  return m ? +m[1] * 60 + +m[2] : null;
};

// calendar: { monday: [startMin, endMin] | null, ..., holidays: Set('YYYY-MM-DD') } or null = 24x7
function addBusinessMinutes(startMs, minutes, calendar) {
  if (!calendar) return startMs + minutes * 60000;
  let remaining = minutes;
  let t = startMs;
  for (let guard = 0; guard < 400 && remaining > 0; guard++) {
    const z = zoned(t);
    const key = `${z.y}-${String(z.m).padStart(2, '0')}-${String(z.d).padStart(2, '0')}`;
    const hours = calendar[DAYS[z.dow]];
    const nextDay = fromLocal(z.y, z.m, z.d, 24 * 60);
    if (!hours || calendar.holidays.has(key)) { t = nextDay; continue; }
    const [open, close] = hours;
    const from = Math.max(z.min, open);
    if (from >= close) { t = nextDay; continue; }
    const avail = close - from;
    if (remaining <= avail) return fromLocal(z.y, z.m, z.d, from + remaining);
    remaining -= avail;
    t = nextDay;
  }
  return t;
}

async function loadCalendar(id) {
  if (!id) return null;
  return cached(`cal:${id}`, async () => {
    const c = await cw.get(`/schedule/calendars/${id}`);
    const cal = { holidays: new Set() };
    for (const day of DAYS) {
      const s = hm(c[`${day}StartTime`]); const e = hm(c[`${day}EndTime`]);
      cal[day] = s != null && e != null && e > s ? [s, e] : null;
    }
    if (c.holidayList?.id) {
      const hol = await quality.soft(cw.getAll(`/schedule/holidayLists/${c.holidayList.id}/holidays`, { fields: 'date' }), '/schedule/holidayLists/', []);
      hol.forEach((h) => h.date && cal.holidays.add(String(h.date).slice(0, 10)));
    }
    return cal;
  });
}

async function loadSla(id) {
  return cached(`sla:${id}`, async () => {
    const [sla, priorities] = await Promise.all([
      cw.get(`/service/SLAs/${id}`),
      cw.getAll(`/service/SLAs/${id}/priorities`),
    ]);
    const byPriority = new Map(priorities.map((p) => [p.priority?.id, p]));
    const allHours = /all\s*hours|24/i.test(sla.basedOn || '');
    const calendar = allHours ? null : await loadCalendar(sla.calendar?.id);
    return { sla, byPriority, calendar };
  });
}

function parseSlaStatus(text, now) {
  // e.g. "Resolve by 11/23/2026 5:00 PM" — only used if ConnectWise sends a date.
  const m = String(text || '').match(/resol\w*\D*(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+\d{1,2}:\d{2}\s*[AP]M)/i);
  if (!m) return null;
  let s = m[1];
  if (!/\/\d{2,4}\s/.test(s)) s = s.replace(/^(\d{1,2}\/\d{1,2})/, `$1/${zoned(now).y}`);
  const d = new Date(s); // parsed as server local (UTC) wall time
  if (isNaN(d)) return null;
  return fromLocal(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours() * 60 + d.getUTCMinutes());
}

// ConnectWise SLA steps: Respond -> Plan (resolution plan) -> Resolve.
// When the ticket came from /service/tickets/calculateSla, ConnectWise has already
// worked out each goal (respondByGoalUTC, resplanGoalUTC, resolutionGoalUTC) using
// the SLA, priority, calendar, holidays and any waiting time. We use those as-is.
// The estimate below is only a fallback for tickets without calculated goals.
const isWaiting = (t) => /wait/i.test(String(t.slaStatus || '')) || !!t.waitingFlag;

async function estimateResolve(t) {
  let due = parseSlaStatus(t.slaStatus, Date.now());
  if (due == null && t.sla?.id && t.priority?.id) {
    const info = await loadSla(t.sla.id);
    const p = info?.byPriority.get(t.priority.id);
    const hours = Number(p?.resolutionHours ?? p?.resolveHours);
    if (hours > 0) {
      const entered = new Date(t.dateEntered || t._info?.dateEntered).getTime();
      const waited = Number(t.minutesWaiting) || 0;
      due = addBusinessMinutes(entered, Math.round(hours * 60) + waited, info.calendar);
    }
  }
  return due;
}

// Adds to each ticket:
//   _resolveBy  resolution goal (ISO) — what BrightGauge's OPEN NEXT sorts on
//   _sla        { stage: 'Respond'|'Plan'|'Resolve'|'Resolved', due, paused, source: 'connectwise'|'estimate'|null }
async function addResolveBy(tickets) {
  for (const t of tickets) {
    const goals = { Respond: t.respondByGoalUTC, Plan: t.resplanGoalUTC, Resolve: t.resolutionGoalUTC };
    const fromCw = !!(goals.Respond || goals.Plan || goals.Resolve);
    let resolveBy = goals.Resolve ? new Date(goals.Resolve).getTime() : null;
    if (!fromCw) resolveBy = await estimateResolve(t);

    const stage = t.dateResolved ? 'Resolved'
      : !t.dateResponded ? 'Respond'
      : !t.dateResplan ? 'Plan'
      : 'Resolve';
    const due = stage === 'Respond' && goals.Respond ? goals.Respond
      : stage === 'Plan' && goals.Plan ? goals.Plan
      : stage === 'Resolved' ? null
      : resolveBy != null ? new Date(resolveBy).toISOString() : null;

    t._resolveBy = resolveBy != null ? new Date(resolveBy).toISOString() : null;
    t._sla = {
      stage,
      due: due ? new Date(due).toISOString() : null,
      paused: isWaiting(t),
      status: t.slaStatus || '',
      source: fromCw ? 'connectwise' : resolveBy != null ? 'estimate' : null,
    };
  }
  return tickets;
}

module.exports = { addResolveBy, addBusinessMinutes, zoned, fromLocal };

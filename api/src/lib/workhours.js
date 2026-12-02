// Technician work hours and time zones (section 16).
//
// Each technician saves Preferences › Work Schedule: a named time zone (for example America/Boise)
// and, per weekday, a start and end time. It is stored with their preferences under "workSchedule":
//   { tz: 'America/Boise', days: { '1': ['08:00', '17:30'], ..., '6': null } }   (0 = Sunday)
//
// Next Open, Other Time and Onsite scheduling use the selected technician's own hours, booked
// appointments and the visit length: the earliest future slot that fits the whole appointment inside
// one shift. There is no blanket 6:00 AM Mountain default: without saved hours the answer is
// "Work Schedule Not Set".
const prefs = require('./prefsstore');
const cw = require('./connectwise');
const { zoned, fromLocal } = require('./sla');

const DAY = 86400000;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const mins = (s) => { const m = HM.exec(String(s || '')); return m ? +m[1] * 60 + +m[2] : null; };
const validTz = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return !!tz; } catch { return false; } };

function clean(raw) {
  let w = raw;
  if (typeof w === 'string') { try { w = JSON.parse(w); } catch { return null; } }
  if (!w || typeof w !== 'object' || !validTz(w.tz)) return null;
  const days = {};
  for (let d = 0; d < 7; d++) {
    const v = w.days?.[d] ?? w.days?.[String(d)];
    if (!Array.isArray(v)) { days[d] = null; continue; }
    const a = mins(v[0]), b = mins(v[1]);
    days[d] = a != null && b != null && b > a ? [v[0], v[1]] : null;
  }
  if (!Object.values(days).some(Boolean)) return null;
  return { tz: w.tz, days };
}

// ConnectWise member identifier -> sign-in email (sample mode: identifier@acme.example).
const emailCache = new Map();
async function emailFor(identifier) {
  const id = String(identifier || '').toLowerCase();
  if (!id) return null;
  if (!cw.isConfigured()) return `${id}@acme.example`;
  const hit = emailCache.get(id);
  if (hit && Date.now() - hit.at < 3600000) return hit.email;
  const rows = await cw.get('/system/members', { conditions: `identifier="${id.replace(/["\\]/g, '')}"`, fields: 'identifier,primaryEmail' });
  const email = String(rows[0]?.primaryEmail || '').toLowerCase() || null;
  emailCache.set(id, { at: Date.now(), email });
  return email;
}

async function scheduleForEmail(email) {
  if (!email) return null;
  const p = (await prefs.get(email)).prefs || {};
  return clean(p.workSchedule);
}
async function scheduleFor(identifier) { return scheduleForEmail(await emailFor(identifier)); }

// The shift [startMs, endMs] for a local calendar date, or null.
function shiftOn(w, y, m, d) {
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const day = w.days[dow];
  if (!day) return null;
  return [fromLocal(y, m, d, mins(day[0]), w.tz), fromLocal(y, m, d, mins(day[1]), w.tz)];
}

// Does [s, e) sit inside one shift?
function withinShift(w, s, e) {
  const z = zoned(s, w.tz);
  const sh = shiftOn(w, z.y, z.m, z.d);
  return !!sh && s >= sh[0] && e <= sh[1];
}

// Earliest slot of `minutes` that fits inside a shift and doesn't overlap busy [{start,end}].
// Starts no sooner than `from` (default now + 10 minutes), on a 15-minute boundary.
function nextOpen(w, minutes, busy = [], { from = Date.now() + 10 * 60000, days = 21 } = {}) {
  const len = minutes * 60000, step = 15 * 60000;
  const b = busy.map((x) => [new Date(x.start).getTime(), new Date(x.end).getTime()]).filter(([s, e]) => e > s).sort((p, q) => p[0] - q[0]);
  const z0 = zoned(from, w.tz);
  for (let i = 0; i < days; i++) {
    const z = zoned(fromLocal(z0.y, z0.m, z0.d, 12 * 60, w.tz) + i * DAY, w.tz);
    const sh = shiftOn(w, z.y, z.m, z.d);
    if (!sh) continue;
    let t = Math.max(sh[0], Math.ceil(from / step) * step);
    for (const [bs, be] of b) {
      if (be <= t || bs >= sh[1]) continue;
      if (t + len <= bs) break;
      t = Math.max(t, Math.ceil(be / step) * step);
    }
    if (t + len <= sh[1]) return { start: new Date(t).toISOString(), end: new Date(t + len).toISOString() };
  }
  return null;
}

// Midnight today in a time zone (B4: "today" is the local day, not a shifted UTC day).
function localDayStart(tz, now = Date.now()) {
  const z = zoned(now, tz);
  return fromLocal(z.y, z.m, z.d, 0, tz);
}

// "Mon, Dec 1, 8:00 AM MST" in a zone.
function label(ms, tz) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(ms));
}

module.exports = { clean, scheduleFor, scheduleForEmail, emailFor, nextOpen, withinShift, localDayStart, label, validTz };

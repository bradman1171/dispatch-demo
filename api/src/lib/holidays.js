// Acme holidays (section 17), from the company holiday policy. Pure calendar-date math, no time zones.
// Weekend rule: Saturday → observed Friday, Sunday → observed Monday, across year ends too (New Year's
// Day 2028 is a Saturday, so it's observed Friday, December 31, 2027). Pioneer Day depends on where the
// technician works: July 24 in Utah, July 17 outside Utah. Half days (Christmas Eve, New Year's Eve)
// move to the prior business day when they fall on a weekend or on an observed full holiday.
// Shading only: nothing about entering time changes.
const cfg = require('../config/holidays.json');
const DAY = 86400000;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);
const dow = (ms) => new Date(ms).getUTCDay();

function nth(y, m, n, wd) {
  if (n > 0) { const first = utc(y, m, 1); return first + (((wd - dow(first) + 7) % 7) + (n - 1) * 7) * DAY; }
  const last = utc(y, m + 1, 0); return last - ((dow(last) - wd + 7) % 7) * DAY;
}
const observed = (ms) => (dow(ms) === 6 ? ms - DAY : dow(ms) === 0 ? ms + DAY : ms);
function dateOf(h, y, utah) {
  const f = !utah && h.outsideUtah ? h.outsideUtah : h.fixed;
  if (f) return observed(utc(y, f[0], f[1]));
  return nth(y, h.nth[0], h.nth[1], h.nth[2]) + (h.plus || 0) * DAY;
}

// Everything observed in calendar year y. region: 'utah' (default) or 'other'.
function forYear(y, { region = 'utah' } = {}) {
  const utah = region !== 'other';
  const out = [];
  for (const yy of [y - 1, y, y + 1]) for (const h of cfg.holidays) {
    const ms = dateOf(h, yy, utah);
    if (new Date(ms).getUTCFullYear() === y && !out.some((x) => x.date === ymd(ms))) out.push({ date: ymd(ms), name: h.name, half: false });
  }
  const full = new Set(out.map((x) => x.date));
  // Full holidays in the neighbouring years matter too (Dec 31 can be New Year's Day observed).
  for (const yy of [y - 1, y + 1]) for (const h of cfg.holidays) full.add(ymd(dateOf(h, yy, utah)));
  for (const h of cfg.halfDays) {
    let ms = utc(y, h.fixed[0], h.fixed[1]);
    while (dow(ms) === 0 || dow(ms) === 6 || full.has(ymd(ms))) ms -= DAY; // half of the prior business day
    out.push({ date: ymd(ms), name: h.name, half: true });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function between(fromYmd, toYmd, opts) {
  const out = [];
  for (let y = Number(fromYmd.slice(0, 4)); y <= Number(toYmd.slice(0, 4)); y++) out.push(...forYear(y, opts));
  return out.filter((h) => h.date >= fromYmd && h.date <= toYmd);
}
const isHoliday = (date, opts) => forYear(Number(date.slice(0, 4)), opts).find((h) => h.date === date) || null;

module.exports = { forYear, between, isHoliday };

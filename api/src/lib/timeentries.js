// Billed hours and late time entries from ConnectWise time entries,
// matching the BrightGauge "Helpdesk Billed Hours" and
// "Late Time Entry Tracking (>5minutes)" gauges. Settings: config/team.json.
const quality = require('./quality');
const cw = require('./connectwise');
const { zoned, fromLocal } = require('./sla');
const team = require('../config/team.json');

const DAY = 86400000;
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Local midnight `daysAgo` days before today, as UTC ms.
function midnight(now, daysAgo = 0) {
  const z = zoned(now);
  const base = fromLocal(z.y, z.m, z.d, 0);
  const t = base - daysAgo * DAY + 12 * 3600000; // noon guard for DST
  const zz = zoned(t);
  return fromLocal(zz.y, zz.m, zz.d, 0);
}
// Start of the current Saturday-to-Friday week.
function weekStart(now) {
  const z = zoned(now);
  return midnight(now, (z.dow + 1) % 7); // Saturday = dow 6 -> 0 days back
}

const billableHours = (e) => (String(e.billableOption) === 'Billable' ? Number(e.hoursBilled ?? e.actualHours) || 0 : 0);

function summarize(entries, chargeCodeNames, now = Date.now()) {
  const cfgB = team.billedHours;
  const cfgL = team.lateTimeEntries;
  const exIds = new Set(cfgB.excludeMemberIds.map(norm));
  const exNames = new Set(cfgL.excludeMemberNames.map(norm));
  const exCodes = new Set(cfgL.excludeChargeCodes.map(norm));
  const isPto = (e) => {
    if (e.chargeToType !== 'ChargeCode') return false;
    const name = chargeCodeNames.get(e.chargeToId) || e.workType?.name || '';
    return exCodes.has(norm(name)) || /holiday|vacation|sick|pto/i.test(name);
  };

  const today = midnight(now), yesterday = midnight(now, 1), week7 = midnight(now, 7), wk = weekStart(now);
  const last168 = now - 168 * 3600000;

  const billed = new Map();
  const late = new Map();
  for (const e of entries) {
    const id = e.member?.identifier || '';
    const name = e.member?.name || id;
    const start = new Date(e.timeStart).getTime();
    const end = new Date(e.timeEnd || e.timeStart).getTime();
    const entered = new Date(e.dateEntered || e._info?.dateEntered || e.timeEnd).getTime();

    if (!exIds.has(norm(id))) {
      const b = billed.get(id) || { member: id, name, today: 0, yesterday: 0, last7: 0 };
      const h = billableHours(e);
      if (start >= today) b.today += h;
      else if (start >= yesterday) b.yesterday += h;
      if (start >= week7 && start < today) b.last7 += h;
      billed.set(id, b);
    }

    if (!exNames.has(norm(name)) && !isPto(e)) {
      const l = late.get(id) || { member: id, name, late: 0, total: 0 };
      if (end >= wk && (entered - end) / 60000 > cfgL.lateMinutes) l.late++;
      if (end >= last168) l.total++;
      late.set(id, l);
    }
  }

  const r2 = (n) => Math.round(n * 100) / 100;
  return {
    billed: [...billed.values()]
      .map((b) => ({ member: b.member, name: b.name, today: r2(b.today), yesterday: r2(b.yesterday), avg5: r2(b.last7 / 5) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    late: [...late.values()]
      .map((l) => ({ ...l, pct: l.total ? Math.round((l.late / l.total) * 1000) / 10 : 0 }))
      .sort((a, b) => b.late - a.late || a.name.localeCompare(b.name)),
    targets: { good: cfgB.good, ok: cfgB.ok, lateMinutes: cfgL.lateMinutes },
    yesterdayIsWeekend: [0, 6].includes(zoned(yesterday + 12 * 3600000).dow),
    weekStart: new Date(wk).toISOString(),
  };
}

async function loadLive(now = Date.now()) {
  const since = new Date(Math.min(midnight(now, 7), weekStart(now))).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const [entries, codes] = await Promise.all([
    cw.getAll('/time/entries', {
      conditions: `timeStart>=[${since}]`,
      fields: 'id,member,timeStart,timeEnd,actualHours,hoursBilled,billableOption,chargeToType,chargeToId,workType,dateEntered,_info/dateEntered',
    }),
    quality.soft(cw.getAll('/time/chargeCodes', { fields: 'id,name' }), '/time/chargeCodes', []),
  ]);
  return summarize(entries, new Map(codes.map((c) => [c.id, c.name])), now);
}

module.exports = { loadLive, summarize, weekStart, midnight };

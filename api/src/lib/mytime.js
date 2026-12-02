// The signed-in tech's own time entries and schedule for a date range, for the
// "My time" calendar and the "last entry" helpers in Time & notes.
//   GET /time/entries?conditions=member/identifier="x" and timeStart>=[from] and timeStart<[to]
//   GET /schedule/entries?conditions=member/identifier="x" and dateStart>=[from] and dateStart<[to]
const quality = require('./quality');
const cw = require('./connectwise');
const sample = require('./sample');
const team = require('../config/team.json');
const chargecodes = require('./chargecodes');

const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
const esc = (s) => String(s).replace(/"/g, '');

function workday() {
  return { start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5], ...(team.workday || {}) };
}

// ---- sample data (deterministic per day, plus anything entered in sample mode) ----
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function sampleRange(memberId, from, to) {
  const tickets = sample.snapshot(sample.BOARDS.map((b) => b.name)).open;
  const entries = [];
  const schedule = [];
  for (let day = new Date(from); day < to; day = new Date(day.getTime() + 86400000)) {
    const d = new Date(day);
    const local = new Date(d.toLocaleString('en-US', { timeZone: process.env.DASHBOARD_TZ || 'America/Boise' }));
    const dow = local.getDay();
    const isToday = new Date().toLocaleDateString('en-US', { timeZone: process.env.DASHBOARD_TZ || 'America/Boise' }) === local.toLocaleDateString('en-US');
    if ((dow === 0 || dow === 6) && !isToday) continue;
    const r = rng(Number(`${local.getFullYear()}${local.getMonth() + 1}${local.getDate()}`));
    // local 8:05 AM-ish as UTC: from + offset; DASHBOARD_TZ is UTC-7 in sample
    let t = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), 15, 5 + Math.floor(r() * 20));
    const endOfDay = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), 24, 0);
    while (t < endOfDay - 30 * 60000 && t < Date.now()) {
      const mins = 15 + Math.floor(r() * 75);
      const end = Math.min(t + mins * 60000, Date.now());
      if (end - t < 5 * 60000) break;
      const tk = tickets[Math.floor(r() * tickets.length)];
      entries.push({ id: `s${t}`, start: iso(t), end: iso(end), hours: Math.round(((end - t) / 3600000) * 100) / 100, ticketId: tk.id, summary: tk.summary, company: tk.company?.name || '', workType: 'Managed Client remote', notes: '', billable: tk.id % 3 !== 0 });
      t = end + (r() < 0.25 ? (20 + Math.floor(r() * 60)) * 60000 : Math.floor(r() * 4) * 60000);
    }
    if (r() < 0.7) {
      const tk = tickets[Math.floor(r() * tickets.length)];
      const s = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), 20 + Math.floor(r() * 3), 0);
      schedule.push({ id: `sch${s}`, start: iso(s), end: iso(s + 3600000), ticketId: tk.id, name: tk.summary, where: 'On-Site' });
    }
  }
  // time entered in sample mode through Time & notes
  for (const tk of tickets) {
    for (const n of tk.notes || []) {
      if (n.timeStart && (n.member?.identifier || '').toLowerCase() === String(memberId).toLowerCase()) {
        const s = new Date(n.timeStart);
        if (s >= from && s < to) entries.push({ id: `n${n.id}`, start: n.timeStart, end: n.timeEnd, hours: n.hours, ticketId: tk.id, summary: tk.summary, company: tk.company?.name || '', workType: n.workType || '', notes: n.text || '', billable: true });
      }
    }
  }
  return { entries, schedule };
}

async function load(me, from, to) {
  if (!cw.isConfigured()) {
    const r = sampleRange(me.identifier, from, to);
    r.entries.push(...chargecodes.sampleFor(me.identifier, from, to));
    return { ...r, workday: workday() };
  }
  const who = `member/identifier="${esc(me.identifier)}"`;
  const codeNames = new Map((await quality.soft(chargecodes.list(), 'chargecodes.list', [])).map((c) => [c.id, c.name]));
  const [entries, schedule] = await Promise.all([
    cw.getAll('/time/entries', {
      conditions: `${who} and timeStart>=[${iso(from)}] and timeStart<[${iso(to)}]`,
      fields: 'id,timeStart,timeEnd,actualHours,hoursDeduct,chargeToId,chargeToType,ticket,company,workType,notes,billableOption',
      orderBy: 'timeStart asc',
    }, 5),
    quality.soft(cw.getAll('/schedule/entries', {
      conditions: `${who} and dateStart>=[${iso(from)}] and dateStart<[${iso(to)}]`,
      fields: 'id,objectId,name,dateStart,dateEnd,where,type,doneFlag',
      orderBy: 'dateStart asc',
    }, 3), '/schedule/entries', []),
  ]);
  const scope = require('./boardscope');
  return {
    workday: workday(),
    entries: await scope.redactEntries(entries.filter((e) => e.timeStart).map((e) => ({
      id: e.id,
      start: e.timeStart,
      end: e.timeEnd || e.timeStart,
      hours: e.actualHours ?? null,
      ticketId: e.chargeToType === 'ServiceTicket' || e.chargeToType === 'ProjectTicket' ? e.chargeToId : null,
      summary: e.ticket?.summary || (e.chargeToType === 'ChargeCode' ? codeNames.get(e.chargeToId) || 'internal time' : e.chargeToType && e.chargeToType !== 'ServiceTicket' ? e.chargeToType.replace(/([a-z])([A-Z])/g, '$1 $2') : ''),
      code: e.chargeToType === 'ChargeCode' ? codeNames.get(e.chargeToId) || 'internal time' : undefined,
      internal: e.chargeToType === 'ChargeCode' || undefined,
      company: e.company?.name || (e.chargeToType === 'ChargeCode' ? 'Acme' : ''),
      workType: e.workType?.name || '',
      notes: String(e.notes || '').slice(0, 300),
      billable: e.billableOption === 'Billable',
    }))),
    schedule: (await scope.redactEntries(schedule.filter((s) => s.dateStart).map((s) => ({
      id: s.id, start: s.dateStart, end: s.dateEnd || s.dateStart, ticketId: s.objectId || null,
      name: s.name || '', where: s.where?.name || '',
    })))).map((x) => (x.private ? { ...x, name: 'Private ticket' } : x)),
  };
}

module.exports = { load, workday };

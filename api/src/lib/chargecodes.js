// Acme internal time: ConnectWise charge codes (Break, Proactive Improvements, Training…).
//   GET  /time/chargeCodes?conditions=timeEntryFlag=true
//   POST /time/entries { chargeToType: "ChargeCode", chargeToId, member, timeStart, timeEnd, notes }
// Not tied to a ticket or a client; shows on the tech's calendar like any other entry.
const cw = require('./connectwise');

const HOUR = 3600000;
const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
let cache = null;

// Sample mode: Acme's usual internal codes, and what's been entered (kept in memory).
// Sample mode uses Acme's real list (ConnectWise charge codes with "time entry" on, checked 2026-11-25).
const SAMPLE_CODES = [
  { id: 29, name: 'Work Break (Paid Time)' },
  { id: 25, name: 'Proactive Improvements' },
  { id: 14, name: 'Meetings' },
  { id: 11, name: 'Training' },
  { id: 12, name: 'Travel' },
  { id: 34, name: 'Onsite Planning (Not Billable)' },
  { id: 31, name: 'Config Creation (Not Client-Specific)' },
  { id: 30, name: 'Security Check (Under 3 Min)' },
  { id: 24, name: 'Barracuda Sentinel' },
  { id: 28, name: 'Team Lead Responsibilities' },
  { id: 32, name: 'Accountability Hours' },
  { id: 6, name: 'Sales' },
  { id: 20, name: "Shop Time (Non-Billable)" },
  { id: 26, name: 'Personal Time (PTO)' },
  { id: 2, name: 'Vacation \\ Sick \\ PTO' },
  { id: 4, name: 'Holiday' },
  { id: 33, name: 'Bereavement' },
];
const sampleEntries = []; // { id, member, codeId, start, end, notes }

async function list() {
  if (cache && Date.now() - cache.at < HOUR) return cache.list;
  let rows;
  if (!cw.isConfigured()) rows = SAMPLE_CODES;
  else {
    const got = await cw.getAll('/time/chargeCodes', { conditions: 'timeEntryFlag=true', fields: 'id,name,timeEntryFlag', orderBy: 'name asc' }, 2);
    rows = got.map((c) => ({ id: c.id, name: c.name }));
  }
  // Everyday codes first (break, proactive, meetings, training, travel, onsite planning), then A–Z.
  const FIRST = [29, 25, 14, 11, 12, 34];
  const rank = (c) => { const i = FIRST.indexOf(Number(c.id)); return i < 0 ? 99 : i; };
  rows = rows.slice().sort((x, y) => rank(x) - rank(y) || String(x.name).localeCompare(String(y.name)));
  cache = { at: Date.now(), list: rows };
  return rows;
}

async function add(me, { codeId, start, end, notes }) {
  const codes = await list();
  const code = codes.find((c) => c.id === Number(codeId));
  if (!code) throw Object.assign(new Error('Pick an internal code'), { status: 400 });
  const s = new Date(start), e = new Date(end);
  if (isNaN(s) || isNaN(e) || e <= s) throw Object.assign(new Error('Enter a start and end time (end after start)'), { status: 400 });
  if (e - s > 16 * HOUR) throw Object.assign(new Error('A single time entry can’t be longer than 16 hours'), { status: 400 });
  if (e.getTime() > Date.now() + 5 * 60000) throw Object.assign(new Error('End time can’t be in the future'), { status: 400 });
  const text = String(notes || '').slice(0, 2000);
  if (!cw.isConfigured()) {
    sampleEntries.push({ id: `c${Date.now()}`, member: String(me.identifier).toLowerCase(), codeId: code.id, start: iso(s), end: iso(e), notes: text });
    return { code: code.name, hours: (e - s) / HOUR };
  }
  if (!me?.id) throw Object.assign(new Error('Your sign-in email didn’t match a ConnectWise member, so time can’t be entered for you'), { status: 400 });
  const created = await cw.post('/time/entries', {
    chargeToType: 'ChargeCode',
    chargeToId: code.id,
    member: { id: me.id },
    timeStart: iso(s),
    timeEnd: iso(e),
    billableOption: 'DoNotBill',
    notes: text || code.name,
  });
  if (!created?.id) throw Object.assign(new Error('ConnectWise didn’t confirm the time entry. Check My Time before saving again.'), { status: 502, code: 'outcome-unknown' });
  return { code: code.name, hours: (e - s) / HOUR, id: created.id };
}

// Sample mode: this member's internal entries in a range, shaped like My time entries.
function sampleFor(memberId, from, to) {
  const names = new Map(SAMPLE_CODES.map((c) => [c.id, c.name]));
  return sampleEntries.filter((x) => x.member === String(memberId).toLowerCase() && new Date(x.start) >= from && new Date(x.start) < to)
    .map((x) => ({ id: x.id, start: x.start, end: x.end, hours: Math.round(((new Date(x.end) - new Date(x.start)) / HOUR) * 100) / 100, ticketId: null, code: names.get(x.codeId), internal: true, summary: names.get(x.codeId), company: 'Acme', workType: '', notes: x.notes, billable: false }));
}

module.exports = { list, add, sampleFor };

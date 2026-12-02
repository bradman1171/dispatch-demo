// Sample time entries and SmileBack reviews, fed through the same summaries
// as live data, so the team gauges work before keys are added.
const { summarize: summarizeTime, midnight } = require('./timeentries');
const { summarize: summarizeSmile } = require('./smileback');

const MEMBERS = [
  ['dblackholt', 'Della Blackholt'], ['hralcrest', 'Hayden Ralcrest'], ['vverton', 'Vera Verton'],
  ['gwhitdale', 'Greta Whitdale'], ['rgrimton', 'Remy Grimton'], ['vnorbrook', 'Valentina Norbrook'], ['zgrimson', 'Zeke Grimson'],
  ['fbelings', 'Fern Belings'], ['mpemwood', 'Marisol Pemwood'], ['ecorbrook', 'Eden Corbrook'],
];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function sampleEntries(now = Date.now()) {
  const r = rng(77);
  const entries = [];
  let id = 1;
  for (let d = 0; d <= 8; d++) {
    const day = midnight(now, d);
    const dow = new Date(day + 12 * 3600000).getUTCDay();
    if (dow === 0 || dow === 6) continue; // weekdays only
    for (const [mid, name] of MEMBERS) {
      let t = day + 8 * 3600000 + 15 * 60000; // ~8:15 local-ish
      const blocks = 4 + Math.floor(r() * 5);
      for (let b = 0; b < blocks; b++) {
        const mins = 20 + Math.floor(r() * 90);
        const start = t, end = t + mins * 60000;
        if (end > now) break;
        const lateBy = r() < 0.12 ? (6 + r() * 120) : r() * 4;
        entries.push({
          id: id++, member: { identifier: mid, name },
          timeStart: new Date(start).toISOString(), timeEnd: new Date(end).toISOString(),
          actualHours: mins / 60, billableOption: r() < 0.85 ? 'Billable' : 'DoNotBill',
          chargeToType: 'ServiceTicket', dateEntered: new Date(end + lateBy * 60000).toISOString(),
        });
        t = end + Math.floor(r() * 25) * 60000;
      }
    }
  }
  return entries;
}

function sampleTime(now = Date.now()) {
  return summarizeTime(sampleEntries(now), new Map(), now);
}

const COMMENTS = [
  'Quick fix, thank you!', 'Very kind and helpful.', 'Got me back up and running in minutes.',
  'Always great help.', 'Fast and professional.', 'Explained everything clearly.',
  'Responded right away and solved it.', 'Thanks for staying late to get this done.',
];
const CONTACTS = ['Lila Whitdale', 'Kaia Belings', 'Celeste Halwood', 'Petra Waldmont', 'Felix Langdale', 'Zinnia Corbrook'];
const COMPANIES = ['Kilmer Tech', 'Lennox Dental', 'Fairmont Larkspur', 'Joslin CPAs', 'Elmstead Timberline', 'Abernathy FMH Engineering'];

function sampleSmile(weekStartMs, now = Date.now()) {
  const r = rng(91);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const reviews = [];
  for (let i = 0; i < 160; i++) {
    const at = now - Math.pow(r(), 1.5) * 120 * 86400000;
    const x = r();
    const rating = at > now - 86 * 86400000 ? (x < 0.9 ? 'positive' : 'neutral') : (x < 0.85 ? 'positive' : x < 0.95 ? 'neutral' : 'negative');
    reviews.push({
      id: i, rating, comment: rating === 'positive' && r() < 0.5 ? pick(COMMENTS) : '',
      contact: { name: pick(CONTACTS) }, company: { name: pick(COMPANIES) },
      ticket: { id: 449000 + i, agents: [pick(MEMBERS)[1]] },
      rated_on: new Date(at).toISOString(), viewed_on: new Date(at - 3600000).toISOString(),
    });
  }
  reviews.push({ id: 999, rating: 'negative', comment: '', contact: { name: 'Petra Waldmont' }, company: { name: 'Joslin CPAs' }, ticket: { agents: ['Marisol Pemwood'] }, rated_on: new Date(now - 86 * 86400000).toISOString() });
  return summarizeSmile(reviews, weekStartMs, now);
}

module.exports = { sampleTime, sampleSmile, sampleEntries, MEMBERS };

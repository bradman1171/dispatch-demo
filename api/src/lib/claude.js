// Ticket summary + next steps written by Claude (Anthropic Messages API).
// Needs the ANTHROPIC_API_KEY app setting; ANTHROPIC_MODEL picks the model (default below).
// Ticket text is sent to Anthropic only when someone opens a ticket's summary.
const MODEL = () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const isConfigured = () => !!process.env.ANTHROPIC_API_KEY;
const cache = new Map(); // key -> { at, body }

const SYSTEM = `You summarize IT help desk tickets for the technicians at an MSP (managed IT services company).
Write for a busy technician who is about to pick up the ticket. Use only what is in the ticket and its notes; never invent facts.
Reply with JSON only, no other text, in exactly this shape:
{"summary": "2-3 short sentences: what the problem is, what has been done so far, and where it stands now",
 "state": "a few words for where it stands, e.g. 'Waiting on client', 'Ready to work', 'Scheduled onsite', 'Fixed, needs confirmation'",
 "nextSteps": ["1 to 3 concrete next actions for the technician, most important first, each under 20 words"]}`;

function ticketText(t) {
  const notes = [...(t.notes || [])].sort((a, b) => new Date(a.created) - new Date(b.created)).slice(-40);
  const lines = [
    `Ticket #${t.id}: ${t.summary}`,
    `Company: ${t.company} | Contact: ${t.contact || 'none'} | Board: ${t.board} | Status: ${t.status} | Priority: ${t.priority} | Assigned: ${t.tech}`,
    `Opened: ${t.entered}`,
    '',
    'Notes, oldest first:',
    ...notes.map((n) => {
      const kind = [n.discussion && 'discussion', n.internal && 'internal', n.resolution && 'resolution'].filter(Boolean).join('/') || 'note';
      const time = n.time ? ` [time entry ${n.time.hours ?? ''}h${n.time.workType ? ', ' + n.time.workType : ''}]` : '';
      return `- ${n.created || ''} ${n.by || 'unknown'} (${kind})${time}: ${String(n.text || '').replace(/\s+/g, ' ').slice(0, 1500)}`;
    }),
  ];
  return lines.join('\n').slice(0, 40000);
}

function parse(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Claude didn’t return a summary');
  const j = JSON.parse(m[0]);
  return {
    summary: String(j.summary || '').slice(0, 1200),
    state: String(j.state || '').slice(0, 80),
    nextSteps: (Array.isArray(j.nextSteps) ? j.nextSteps : []).map((x) => String(x).slice(0, 240)).filter(Boolean).slice(0, 3),
  };
}

async function summarize(t, { fresh } = {}) {
  if (!isConfigured()) return { available: false };
  const last = (t.notes || []).reduce((m, n) => Math.max(m, new Date(n.created || 0).getTime() || 0), 0);
  const key = `${t.id}|${(t.notes || []).length}|${last}|${t.status}`;
  const hit = cache.get(key);
  if (hit && !fresh && Date.now() - hit.at < 6 * 3600000) return hit.body;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL(), max_tokens: 600, system: SYSTEM, messages: [{ role: 'user', content: ticketText(t) }] }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || `Claude request failed (${res.status})`), { status: 502 });
  const body = { available: true, ...parse((data.content || []).map((c) => c.text || '').join('')), model: MODEL(), generatedAt: new Date().toISOString() };
  cache.set(key, { at: Date.now(), body });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return body;
}

// Clean up dictated text: punctuation, capitals, spelling. Keeps the words and meaning.
const POLISH = `You clean up text that an IT technician dictated by voice into a ticket note.
Fix punctuation, capitalization, spelling and obvious speech-recognition mistakes (common IT terms: Outlook, Entra, Microsoft 365, VPN, MFA, DNS, DHCP, VLAN, SSID, Wi-Fi, firewall, switch, UPS, printer, ConnectWise, etc.).
Turn spoken commands into text: "period" ".", "comma" ",", "question mark" "?", "new line" line break, "new paragraph" blank line.
Do not add, remove or reword content. Do not add a greeting or explanation. Reply with only the cleaned text.`;
async function polish(text) {
  if (!isConfigured()) return null;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_POLISH_MODEL || 'claude-haiku-5-5', max_tokens: 1500, system: POLISH, messages: [{ role: 'user', content: String(text).slice(0, 6000) }] }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || `Claude request failed (${res.status})`), { status: 502 });
  return (data.content || []).map((c) => c.text || '').join('').trim() || null;
}

module.exports = { polish, summarize, isConfigured };

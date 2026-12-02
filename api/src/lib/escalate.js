// Escalation (section 21): hand a ticket to another board / technician in one action.
//   1. time entry (Resolution note: Issue / Work Performed / Next Steps), under the escalating tech
//   2. board move (same-named status on the new board, else its first open status — decision 6)
//   3. assign the receiving technician (optional)
//   4. take me off the ticket, only if asked (decision 6: stay assigned by default)
// Each step keeps its own result under the escalation key, so a retry after a partial failure skips
// the steps that already worked. A closed status is never set.
const cw = require('./connectwise');
const tables = require('./tables');
const workflows = require('./workflows');
const schedule = require('./schedule');
const timeentry = require('./timeentry');
const working = require('./working');

const PART = 'escstep', TABLE = 'dispatchteam';
const mem = new Map();
async function getStep(key, step) {
  const c = await tables.table(TABLE);
  if (!c) return mem.get(`${key}|${step}`) || null;
  try { const e = await c.getEntity(PART, `${key}|${step}`); return JSON.parse(e.json); } catch { return null; }
}
async function putStep(key, step, val) {
  const c = await tables.table(TABLE);
  if (!c) { mem.set(`${key}|${step}`, val); return; }
  await c.upsertEntity({ partitionKey: PART, rowKey: `${key}|${step}`, json: JSON.stringify(val) }, 'Replace');
}

const noteText = ({ issue, work, next }) => [`Issue: ${issue.trim()}`, `Work Performed: ${work.trim()}`, `Next Steps: ${next.trim()}`].join('\n\n');

async function memberByIdentifier(identifier) {
  const id = String(identifier || '').trim();
  if (!id) return null;
  if (!cw.isConfigured()) {
    const m = require('./sample').MEMBERS.find((x) => x[0] === id.toLowerCase());
    if (m) return { identifier: m[0], name: m[1] };
    const known = require('./escalationteam').knownPeople().get(id.toLowerCase()); // escalation-team techs
    return known ? { identifier: id.toLowerCase(), name: known } : null;
  }
  const rows = await cw.get('/system/members', { conditions: `identifier="${id.replace(/["\\]/g, '')}" and inactiveFlag=false`, fields: 'id,identifier,firstName,lastName' });
  return rows[0] ? { id: rows[0].id, identifier: rows[0].identifier, name: `${rows[0].firstName} ${rows[0].lastName}`.trim() } : null;
}

function validate(b) {
  for (const [k, label] of [['issue', 'Issue'], ['work', 'Work Performed'], ['next', 'Next Steps']]) if (!String(b[k] || '').trim()) return `${label} is required`;
  if (!b.boardId && !b.assignTo) return 'Pick a board or a technician to escalate to';
  if (!b.start || !b.end) return 'Enter the time you worked';
  if (noteText(b).length > 8000) return 'The escalation notes are too long';
  return null;
}

async function run(ticketId, b, { me, email, key }) {
  const steps = [];
  const step = async (name, fn) => {
    const prev = await getStep(key, name);
    if (prev?.ok) { steps.push({ ...prev, step: name, replay: true }); return prev; }
    try { const r = { ok: true, ...(await fn()) }; await putStep(key, name, r); steps.push({ step: name, ...r }); return r; }
    catch (err) { const r = { ok: false, error: err.message, code: err.code || null }; steps.push({ step: name, ...r }); return r; }
  };
  const t = await workflows.readTicket(ticketId);
  if (t.closedFlag) throw Object.assign(new Error('This ticket is closed'), { status: 409, code: 'closed' });
  let target = null;
  if (b.assignTo) { target = await memberByIdentifier(b.assignTo); if (!target) throw Object.assign(new Error('That technician isn’t an active ConnectWise member'), { status: 400 }); }

  const time = await step('time', async () => {
    const r = await timeentry.addTimeEntry(ticketId, { start: b.start, end: b.end, deduct: b.deduct || 0, workTypeId: b.workTypeId || null, billable: b.billable || 'Billable', notes: noteText(b), resolution: true, internal: false, discussion: false }, me);
    return { hours: Math.round(r.hours * 100) / 100, id: r.id ?? null };
  });
  if (!time.ok) return { ok: false, partial: false, steps };
  if (b.boardId && Number(b.boardId) !== Number(t.board?.id)) {
    await step('board', async () => { const r = await workflows.changeFields(ticketId, { boardId: Number(b.boardId) }, { expected: { boardId: t.board?.id } }); return { board: r.board, status: r.status }; });
  } else steps.push({ step: 'board', ok: true, skipped: true });
  if (target) {
    await step('assign', async () => {
      try { await schedule.addResource(ticketId, { memberId: target.id, memberIdentifier: target.identifier }); return { name: target.name }; }
      catch (err) { if (err.status === 409) return { name: target.name, skipped: true }; throw err; }
    });
  }
  if (b.leave) await step('leave', async () => working.stop(email, me, { removeAssignment: true, onlyTicketId: ticketId }).then((r) => ({ removed: r.removed || 0, keptBookings: r.keptBookings || 0 })));
  const ok = steps.every((s) => s.ok);
  return { ok, partial: !ok, steps };
}

module.exports = { run, validate, noteText, _reset: () => mem.clear() };

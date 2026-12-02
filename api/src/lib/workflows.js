// Multi-step ticket changes with conflict checks and readback verification.
//   changeStatus  status change; refuses if someone else changed it first (expectedStatusId);
//                 reads the ticket back to confirm the new status stuck
//   take          Start next / Work on this: assign me + In Progress, step by step, reporting
//                 exactly which steps worked (no silent half-done state)
const cw = require('./connectwise');
const sample = require('./sample');
const schedule = require('./schedule');

const fail = (status, message, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

async function readTicket(id) {
  if (!cw.isConfigured()) {
    const t = sample.find(id);
    if (!t) throw fail(404, 'Ticket not found', 'not-found');
    return t;
  }
  return cw.get(`/service/tickets/${Number(id)}`, { fields: 'id,summary,board,status,priority,closedFlag,owner,resources,_info' });
}

async function statusesFor(t) {
  if (!cw.isConfigured()) return sample.STATUSES.map((s) => ({ id: s.id, name: s.name, closed: !!s.closed }));
  if (!t.board?.id) return [];
  const rows = await cw.getAll(`/service/boards/${Number(t.board.id)}/statuses`, { conditions: 'inactive=false', fields: 'id,name,closedStatus', orderBy: 'sortOrder' }, 2);
  return rows.map((s) => ({ id: s.id, name: s.name, closed: !!s.closedStatus }));
}

async function changeStatus(id, statusId, { expectedStatusId } = {}) {
  statusId = Number(statusId);
  const cur = await readTicket(id);
  const curId = Number(cur.status?.id);
  if (expectedStatusId != null && expectedStatusId !== '' && Number(expectedStatusId) !== curId && curId !== statusId) {
    throw fail(409, `Someone changed the status to “${cur.status?.name || 'something else'}” a moment ago. Check it before changing it again.`, 'conflict', { current: cur.status?.name || '' });
  }
  if (curId === statusId) return { unchanged: true, status: cur.status?.name || '' };
  const list = await statusesFor(cur);
  const s = list.find((x) => x.id === statusId);
  if (!s) throw fail(400, 'That status isn’t on this ticket’s board', 'bad-status');
  if (!cw.isConfigured()) {
    cur.status = { id: s.id, name: s.name }; cur.closedFlag = !!s.closed; cur._info.lastUpdated = new Date().toISOString();
    return { status: s.name };
  }
  const res = await cw.patch(`/service/tickets/${Number(id)}`, [{ op: 'replace', path: 'status', value: { id: statusId } }]);
  let after = Number(res?.status?.id);
  if (after !== statusId) after = Number((await readTicket(id).catch(() => null))?.status?.id);
  if (after !== statusId) throw fail(502, 'ConnectWise took the change but the ticket still shows the old status. Refresh and check the ticket.', 'unverified', { outcome: 'partial' });
  return { status: s.name };
}

// Priority / board change (ticket Details dropdowns, like ConnectWise). expected = what the person was looking at;
// if someone changed that field since, 409. Moving boards also moves the status: same-named status on the new
// board, else its first open status (ConnectWise refuses a status that isn't on the board). Read back to confirm.
async function changeFields(id, { priorityId, boardId } = {}, { expected = {}, boardName } = {}) {
  const cur = await readTicket(id);
  const out = {};
  const want = {};
  if (priorityId != null && priorityId !== '') {
    priorityId = Number(priorityId);
    const curP = Number(cur.priority?.id);
    if (expected.priorityId != null && Number(expected.priorityId) !== curP && curP !== priorityId) throw fail(409, `Someone changed the priority to “${cur.priority?.name || 'something else'}” a moment ago. Check it before changing it again.`, 'conflict', { current: cur.priority?.name || '' });
    if (curP !== priorityId) want.priority = priorityId;
  }
  if (boardId != null && boardId !== '') {
    boardId = Number(boardId);
    const curB = Number(cur.board?.id);
    if (expected.boardId != null && Number(expected.boardId) !== curB && curB !== boardId) throw fail(409, `Someone moved this ticket to “${cur.board?.name || 'another board'}” a moment ago. Check it before moving it again.`, 'conflict', { current: cur.board?.name || '' });
    if (curB !== boardId) want.board = boardId;
  }
  if (!Object.keys(want).length) return { unchanged: true, priority: cur.priority?.name || '', board: cur.board?.name || '', status: cur.status?.name || '' };
  let status = null;
  if (want.board) {
    const list = await statusesFor({ board: { id: want.board } });
    const open = list.filter((x) => !x.closed);
    status = list.find((x) => x.name.toLowerCase() === String(cur.status?.name || '').toLowerCase()) || open[0] || list[0] || null;
    if (!status) throw fail(400, 'That board has no statuses to move the ticket into', 'bad-board');
  }
  if (!cw.isConfigured()) {
    if (want.priority) { const p = sample.priorities().find((x) => x.id === want.priority); if (!p) throw fail(400, 'Unknown priority', 'bad-priority'); cur.priority = { id: p.id, name: p.name }; }
    if (want.board) { const b = sample.BOARDS.find((x) => x.id === want.board); if (!b) throw fail(400, 'Unknown board', 'bad-board'); cur.board = { ...cur.board, id: b.id, name: b.name }; cur.status = { id: status.id, name: status.name }; }
    cur._info.lastUpdated = new Date().toISOString();
    return { priority: cur.priority?.name || '', board: cur.board?.name || '', status: cur.status?.name || '' };
  }
  const ops = [];
  if (want.priority) ops.push({ op: 'replace', path: 'priority', value: { id: want.priority } });
  if (want.board) ops.push({ op: 'replace', path: 'board', value: { id: want.board } }, { op: 'replace', path: 'status', value: { id: status.id } });
  await cw.patch(`/service/tickets/${Number(id)}`, ops);
  const after = await readTicket(id).catch(() => null);
  if (!after || (want.priority && Number(after.priority?.id) !== want.priority) || (want.board && Number(after.board?.id) !== want.board)) {
    throw fail(502, 'ConnectWise took the change but the ticket doesn’t show it yet. Refresh and check the ticket.', 'unverified', { outcome: 'partial' });
  }
  out.priority = after.priority?.name || ''; out.board = after.board?.name || boardName || ''; out.status = after.status?.name || '';
  return out;
}

const inProgress = (list) => list.find((x) => /^in progress$/i.test(x.name)) || list.find((x) => /^in progress/i.test(x.name));
const ids = (t) => String(t.resources || '').toLowerCase().split(/\s*,\s*/).filter(Boolean);

// Assign me + set In Progress. Returns { ok, steps: [{ step, ok, skipped?, error? }], status }.
// force: take it even though someone else is already working it.
async function take(id, me, { force = false } = {}) {
  const t = await readTicket(id);
  if (t.closedFlag) throw fail(409, 'This ticket is closed', 'closed');
  const mine = String(me.identifier || '').toLowerCase();
  const others = [...new Set([String(t.owner?.identifier || '').toLowerCase(), ...ids(t)].filter((x) => x && x !== mine))];
  if (!force && /in progress/i.test(t.status?.name || '') && others.length && !ids(t).includes(mine)) {
    throw fail(409, `${others[0]} already started this ticket.`, 'taken', { takenBy: others[0] });
  }
  const steps = [];
  // 1. Assign me (skip when I'm already on it).
  if (ids(t).includes(mine) || String(t.owner?.identifier || '').toLowerCase() === mine) steps.push({ step: 'assign', ok: true, skipped: true });
  else {
    try { await schedule.addResource(id, { memberId: me.id, memberIdentifier: me.identifier }); steps.push({ step: 'assign', ok: true }); }
    catch (err) {
      if (err.status === 409) steps.push({ step: 'assign', ok: true, skipped: true });
      else { steps.push({ step: 'assign', ok: false, error: err.message, code: err.code || null }); return { ok: false, partial: false, steps }; }
    }
  }
  // 2. In Progress (only after the assignment worked, so the ticket never leaves the queue unowned).
  let status = t.status?.name || '';
  if (/in progress/i.test(status)) steps.push({ step: 'status', ok: true, skipped: true });
  else {
    try {
      const ip = inProgress(await statusesFor(t));
      if (!ip) steps.push({ step: 'status', ok: false, error: 'This board has no In Progress status', code: 'no-status' });
      else { const r = await changeStatus(id, ip.id, { expectedStatusId: t.status?.id }); status = r.status; steps.push({ step: 'status', ok: true }); }
    } catch (err) { steps.push({ step: 'status', ok: false, error: err.message, code: err.code || null }); }
  }
  const ok = steps.every((s) => s.ok);
  return { ok, partial: !ok && steps.some((s) => s.ok && !s.skipped), steps, status };
}

module.exports = { changeStatus, changeFields, take, readTicket, statusesFor };

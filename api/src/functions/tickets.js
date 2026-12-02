// Ticket detail, notes, and quick updates (status change, add a note).
// Updates can be turned off with the app setting ALLOW_TICKET_UPDATES=false.
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const { techOf } = require('../lib/metrics');
const { requireUser, requireTech, writesEnabled, checkTicketBoard } = require('../lib/guard');
const scope = require('../lib/boardscope');
const cache = require('../lib/cache');
const { loadResources } = require('../lib/schedule');
const timeentry = require('../lib/timeentry');
const onsite = require('../lib/onsite');
const claude = require('../lib/claude');
const working = require('../lib/working');

// Every note or time entry from Gauges carries the tech's next steps, added at the bottom of the note.
const NEXT_RE = /\n*Next steps:\s*([\s\S]+)$/i;
function withNextSteps(text, nextSteps) {
  const ns = String(nextSteps || '').replace(/\r\n/g, '\n').trim();
  const body = String(text || '').trim();
  if (!ns) return body; // closing note: nothing comes next
  return body ? `${body}\n\nNext steps: ${ns}` : `Next steps: ${ns}`;
}
function checkNextSteps(body) {
  const ns = String(body.nextSteps || '').trim();
  // A resolution note that closes the ticket (Close ticket) doesn't need next steps.
  if (!ns && body.resolution === true && body.closing === true) return String(body.text || '').trim() ? null : 'Say what fixed it';
  if (!ns) return 'Add the next steps';
  if (ns.length > 1000) return 'Next steps can be 1,000 characters at most';
  return null;
}

const bad = (status, error) => ({ status, jsonBody: { error } });
const validId = (v) => /^\d{1,10}$/.test(String(v));

function shapeTicket(t, notes, resources = []) {
  const latest = notes.map((n) => ({ text: n.text || n.notes || '', at: n.dateCreated || n.created || n._info?.dateEntered || n.timeStart, by: n.member?.name || n.member?.identifier || n.createdBy || '' }))
    .filter((n) => NEXT_RE.test(n.text)).sort((a, b) => new Date(b.at) - new Date(a.at))[0];
  return {
    id: t.id,
    summary: t.summary,
    nextSteps: latest ? { text: latest.text.match(NEXT_RE)[1].trim().slice(0, 1000), by: latest.by, at: latest.at } : null,
    company: t.company?.name || '',
    companyId: t.company?.id ?? null,
    agreement: t.agreement?.name || '',
    agreementId: t.agreement?.id ?? null,
    contact: t.contactName || '',
    contactId: t.contact?.id ?? null,
    contactEmail: t.contactEmailAddress || '',
    contactPhone: t.contactPhoneNumber || '',
    board: t.board?.name || '',
    boardId: t.board?.id ?? null,
    status: t.status?.name || '',
    closed: !!t.closedFlag,
    statusId: t.status?.id ?? null,
    priority: t.priority?.name || '',
    priorityId: t.priority?.id ?? null,
    tech: techOf(t),
    entered: t.dateEntered || t._info?.dateEntered,
    updated: t._info?.lastUpdated || null,
    inSla: t.isInSla !== false,
    team: t.team?.name || '',
    where: t.location?.name || '',
    resources,
    notes: notes
      .map((n) => {
        const start = n.timeStart || null, end = n.timeEnd || null;
        const hours = n.hours ?? n.actualHours ?? (start && end ? Math.round(((new Date(end) - new Date(start)) / 3600000) * 100) / 100 : null);
        return {
          id: n.id,
          text: n.text || n.notes || '',
          by: n.member?.identifier || n.member?.name || n.contact?.name || n.createdBy || '',
          fromClient: !!(n.contact && !n.member) || /^contact$/i.test(String(n.noteType || n.type || '')),
          discussion: !!(n.detailDescriptionFlag || n.discussion),
          internal: !!(n.internalAnalysisFlag || n.isInternalNote || n.internalFlag || n.internal),
          resolution: !!(n.resolutionFlag || n.resolution),
          time: start ? { start, end, hours, workType: n.workType?.name || n.workType || '' } : null,
          created: n.dateCreated || n.created || n._info?.dateEntered || start,
        };
      })
      .sort((a, b) => new Date(b.created) - new Date(a.created)),
  };
}

app.http('ticket', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'tickets/{id}',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');

    try {
      const t = await loadTicket(id);
      if (!t) return bad(404, 'Ticket not found');
      return { jsonBody: { ...t, writes: writesEnabled(), writeFeatures: require('../lib/writes').enabledFeatures(), sample: !cw.isConfigured(), claude: claude.isConfigured() } };
    } catch (err) {
      context.error(`ticket ${id}: ${err.code || ''} ${err.message}`);
      return bad(err.status === 404 ? 404 : err.status === 503 ? 503 : 502, err.message);
    }
  },
});

async function loadTicket(id, pageSize = 25) {
  if (!cw.isConfigured()) {
    const t = sample.find(id);
    if (!t) return null;
    return { ...shapeTicket(t, t.notes, await loadResources(id)), ...(await dueOf(t)), link: null };
  }
  const t = await cw.get(`/service/tickets/${id}`);
  if (!scope.visible(t)) return null;
  const [notes, resources] = await Promise.all([
    cw.get(`/service/tickets/${id}/allNotes`, { orderBy: 'dateCreated desc', pageSize }),
    loadResources(id).catch(() => []),
  ]);
  return { ...shapeTicket(t, notes, resources), ...(await dueOf(t)), link: cw.ticketUrl(id) };
}
// When the ticket is due (same SLA rules as the boards), for the ticket panel.
async function dueOf(t) {
  try {
    const copy = { ...t };
    await require('../lib/sla').addResolveBy([copy]);
    return { resolveBy: copy._sla?.due || copy._resolveBy || null, slaPaused: !!copy._sla?.paused };
  } catch { return {}; }
}

// GET /api/tickets/{id}/summary — Claude's summary and next steps for the top of the ticket (&fresh=1 rewrites it).
app.http('ticketSummary', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/summary',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    if (!claude.isConfigured()) return { jsonBody: { available: false } };
    try {
      const t = await loadTicket(id, 50);
      if (!t) return bad(404, 'Ticket not found');
      return { jsonBody: await claude.summarize(t, { fresh: request.query.get('fresh') === '1' }) };
    } catch (err) {
      context.error(err);
      return bad(err.status || 502, err.message);
    }
  },
});

// Statuses available on a ticket's board (for the quick status dropdown).
app.http('boardStatuses', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'boards/{boardId}/statuses',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    const boardId = request.params.boardId;
    if (!validId(boardId)) return bad(400, 'Bad board id');
    if (!cw.isConfigured()) return { jsonBody: sample.STATUSES.map(({ id, name, closed }) => ({ id, name, closed: !!closed })) };
    try {
      const rows = await cw.getAll(`/service/boards/${boardId}/statuses`, {
        conditions: 'inactive=false', fields: 'id,name,closedStatus,sortOrder', orderBy: 'sortOrder',
      });
      return { jsonBody: rows.map((s) => ({ id: s.id, name: s.name, closed: !!s.closedStatus })) };
    } catch (err) {
      context.error(err);
      return bad(502, err.message);
    }
  },
});

const audit = require('../lib/audit');
const idem = require('../lib/idempotency');
const locks = require('../lib/locks');
const workflows = require('../lib/workflows');
// A write's error as an HTTP answer: the message only (CwError messages carry no credentials or bodies).
const failed = (err) => ({ status: err.status && err.status < 600 ? err.status : 502, jsonBody: { error: err.message, code: err.code || null, ...(err.current ? { current: err.current } : {}), ...(err.takenBy ? { takenBy: err.takenBy } : {}) } });

// PATCH /api/tickets/{id}/status { statusId, expectedStatusId? }
// expectedStatusId = the status the person was looking at; if someone changed it since, 409.
app.http('ticketStatus', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/status',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'status');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const { statusId, expectedStatusId } = await request.json().catch(() => ({}));
    if (!validId(statusId)) return bad(400, 'statusId required');
    try {
      const r = await locks.withTicket(id, () => audit.run(context, { user: user.userDetails, op: 'ticket.status', ticketId: id, statusId },
        async () => { const x = await workflows.changeStatus(id, statusId, { expectedStatusId }); return { ...x, outcome: x.unchanged ? 'unchanged' : 'ok' }; }));
      cache.invalidateTicket(id);
      return { jsonBody: { ok: true, status: r.status, unchanged: !!r.unchanged } };
    } catch (err) { return failed(err); }
  },
});

// PATCH /api/tickets/{id}/fields { priorityId?, boardId?, expectedPriorityId?, expectedBoardId? } — the Details dropdowns.
app.http('ticketFields', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/fields',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'details');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const b = await request.json().catch(() => ({}));
    const priorityId = b.priorityId == null || b.priorityId === '' ? null : b.priorityId;
    const boardId = b.boardId == null || b.boardId === '' ? null : b.boardId;
    if (priorityId == null && boardId == null) return bad(400, 'priorityId or boardId required');
    if ((priorityId != null && !validId(priorityId)) || (boardId != null && !validId(boardId))) return bad(400, 'Bad id');
    let boardName;
    if (boardId != null) {
      // Only boards people can see: never move a ticket onto a private board from here.
      const boards = cw.isConfigured() ? await cw.getAll('/service/boards', { conditions: 'inactiveFlag=false', fields: 'id,name' }) : sample.BOARDS;
      const bd = boards.find((x) => Number(x.id) === Number(boardId));
      if (!bd) return bad(400, 'Unknown board');
      if (scope.isPrivateBoard(bd.name)) return bad(403, 'That board is private');
      boardName = bd.name;
    }
    try {
      const r = await locks.withTicket(id, () => audit.run(context, { user: user.userDetails, op: 'ticket.fields', ticketId: id, priorityId, boardId },
        async () => { const x = await workflows.changeFields(id, { priorityId, boardId }, { expected: { priorityId: b.expectedPriorityId, boardId: b.expectedBoardId }, boardName }); return { ...x, outcome: x.unchanged ? 'unchanged' : 'ok' }; }));
      cache.invalidateTicket(id, { boards: [r.board, boardName] }); // the old board has the ticket cached; the new one is named
      return { jsonBody: { ok: true, priority: r.priority, board: r.board, status: r.status, unchanged: !!r.unchanged } };
    } catch (err) { return failed(err); }
  },
});

// POST /api/tickets/{id}/take — Start next / Work on this: assign me, then In Progress.
// Answers with each step's result; ok=false + partial=true when only some steps worked.
app.http('ticketTake', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/take',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'assign');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const body = await request.json().catch(() => ({}));
    try {
      const r = await locks.withTicket(id, () => audit.run(context, { user: user.userDetails, op: 'ticket.take', ticketId: id },
        async () => { const x = await workflows.take(id, me, { force: body.force === true }); return { ...x, outcome: x.ok ? 'ok' : x.partial ? 'partial' : 'failed', audit: { steps: x.steps.map((s) => `${s.step}:${s.ok ? (s.skipped ? 'skip' : 'ok') : 'fail'}`).join(',') } }; }));
      cache.invalidateTicket(id);
      return { status: r.ok ? 200 : r.partial ? 207 : 502, jsonBody: { ok: r.ok, partial: r.partial, steps: r.steps, status: r.status } };
    } catch (err) { return failed(err); }
  },
});

app.http('ticketNote', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/notes',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'notes');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const body = await request.json().catch(() => ({}));
    const nsErr = checkNextSteps(body); if (nsErr) return bad(400, nsErr);
    const clean = withNextSteps(body.text, body.nextSteps);
    if (clean.length > 5000) return bad(400, 'Note is too long');
    // Older callers sent { internal }; newer ones send discussion / internal / resolution.
    const flags = ('discussion' in body || 'resolution' in body)
      ? { discussion: body.discussion, internal: body.internal, resolution: body.resolution }
      : { internal: body.internal !== false, discussion: body.internal === false };
    try {
      return await idem.once(request, user.userDetails, 'note', id, { clean, flags }, () => locks.withTicket(id, () =>
        audit.run(context, { user: user.userDetails, op: 'ticket.note', ticketId: id }, async () => {
          const r = await timeentry.addNote(id, clean, flags, me, user.userDetails);
          onsite.touch(user.userDetails, id).catch(() => {});
          working.logActivity({ email: user.userDetails, name: me?.name, ticketId: id, kind: 'note' }).catch(() => {});
          cache.invalidateTicket(id);
          return { status: 201, jsonBody: { ok: true, id: r?.id ?? null, ticketId: Number(id) }, audit: { entryId: r?.id } };
        })));
    } catch (err) { return failed(err); }
  },
});

// POST /api/tickets/{id}/time — time entry for the signed-in tech, like ConnectWise's time entry screen.
app.http('ticketTime', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/time',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'time');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const body = await request.json().catch(() => ({}));
    if (String(body.notes || '').length > 8000) return bad(400, 'Notes are too long');
    const nsErr = checkNextSteps(body); if (nsErr) return bad(400, nsErr);
    try {
      return await idem.once(request, user.userDetails, 'time', id, body, () => locks.withTicket(id, () =>
        audit.run(context, { user: user.userDetails, op: 'ticket.time', ticketId: id }, async () => {
          const r = await timeentry.addTimeEntry(id, { ...body, notes: withNextSteps(body.notes, body.nextSteps) }, me);
          onsite.touch(user.userDetails, id).catch(() => {});
          working.logActivity({ email: user.userDetails, name: me?.name, ticketId: id, kind: 'time' }).catch(() => {});
          cache.invalidateTicket(id);
          return { status: 201, jsonBody: { ok: true, hours: Math.round(r.hours * 100) / 100, id: r.id ?? null, ticketId: Number(id) }, audit: { hours: r.hours.toFixed(2), entryId: r.id } };
        })));
    } catch (err) { return failed(err); }
  },
});

// GET /api/timeoptions — work types, work roles and billable options for the time entry form.
app.http('timeOptions', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'timeoptions',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try {
      const [workTypes, workRoles] = await Promise.all([timeentry.workTypes(), timeentry.workRoles().catch(() => [])]);
      return { jsonBody: { workTypes, workRoles, billable: timeentry.BILLABLE } };
    } catch (err) {
      context.error(err);
      return bad(502, err.message);
    }
  },
});

// POST /api/tickets/{id}/escalate { issue, work, next, start, end, boardId?, assignTo?, leave?, workTypeId?, billable? }
// Idempotency-Key required: each step is remembered under it, so a retry skips what already worked.
app.http('ticketEscalate', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'tickets/{id}/escalate',
  handler: async (request, context) => {
    const { user, me, error } = await requireTech(request, 'time');
    if (error) return error;
    const id = request.params.id;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const key = String(request.headers.get('idempotency-key') || '').trim();
    if (!/^[\w-]{8,80}$/.test(key)) return bad(400, 'Idempotency-Key required');
    const b = await request.json().catch(() => ({}));
    const esc = require('../lib/escalate');
    const why = esc.validate(b); if (why) return bad(400, why);
    try {
      const r = await locks.withTicket(id, () => audit.run(context, { user: user.userDetails, op: 'ticket.escalate', ticketId: id, boardId: b.boardId || null, assignTo: b.assignTo || null },
        async () => { const x = await esc.run(id, b, { me, email: user.userDetails, key: `${String(user.userDetails).toLowerCase()}|${key}` }); return { ...x, outcome: x.ok ? 'ok' : 'partial', audit: { steps: x.steps.map((s) => `${s.step}:${s.ok ? (s.skipped ? 'skip' : s.replay ? 'replay' : 'ok') : 'fail'}`).join(',') } }; }));
      working.logActivity({ email: user.userDetails, name: me?.name, ticketId: id, kind: 'time' }).catch(() => {});
      cache.invalidateTicket(id, { boards: r.steps.map((x) => x.board) });
      return { status: r.ok ? 200 : 207, jsonBody: { ok: r.ok, partial: r.partial, steps: r.steps } };
    } catch (err) { return failed(err); }
  },
});

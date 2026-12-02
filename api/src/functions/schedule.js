// Resources & scheduling endpoints for the ticket side panel.
//   GET  /api/members                   active ConnectWise technicians
//   GET  /api/locations                 "where" options (Remote, On-Site, ...)
//   POST /api/tickets/{id}/assign       { memberId? } — no member = the signed-in tech ("Assign me")
//   POST /api/tickets/{id}/schedule     { memberId?, start, end, whereId? } — no member = "Schedule me"
//   DELETE /api/tickets/{id}/resources/{entryId}  remove a tech from the ticket
const { app } = require('@azure/functions');
const schedule = require('../lib/schedule');
const { requireUser, requireTech, checkTicketBoard, memberFor } = require('../lib/guard');
const audit = require('../lib/audit');
const locks = require('../lib/locks');
const cache = require('../lib/cache');

const bad = (status, error) => ({ status, jsonBody: { error } });
const validId = (v) => /^\d{1,10}$/.test(String(v));

app.http('members', {
  methods: ['GET'], authLevel: 'anonymous', route: 'members',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try { return { jsonBody: await schedule.members() }; } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

app.http('locations', {
  methods: ['GET'], authLevel: 'anonymous', route: 'locations',
  handler: async (request, context) => {
    const { error } = await requireUser(request);
    if (error) return error;
    try { return { jsonBody: await schedule.locations() }; } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

// Times must carry a time zone (…Z or ±hh:mm) so "9:00" can't silently mean the server's zone.
const TZ_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
function parseRange(body, maxMs) {
  if (!TZ_ISO.test(String(body.start || '')) || !TZ_ISO.test(String(body.end || ''))) return { err: 'Send start and end as full times with a time zone' };
  const start = new Date(body.start), end = new Date(body.end);
  if (isNaN(start) || isNaN(end) || end <= start) return { err: 'Pick a start and end time (end after start)' };
  if (end - start > maxMs) return { err: maxMs <= 12 * 3600000 ? 'Keep a scheduled block under 12 hours' : 'Pick a start and end time' };
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { start: iso(start), end: iso(end) };
}
const fail = (err) => bad(err.status && err.status < 600 ? err.status : 502, err.message);

// GET /api/schedule/availability?memberId=&start=&end= — what's already on that tech's calendar.
app.http('scheduleAvailability', {
  methods: ['GET'], authLevel: 'anonymous', route: 'schedule/availability',
  handler: async (request) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const r = parseRange({ start: request.query.get('start'), end: request.query.get('end') }, 24 * 3600000);
    if (r.err) return bad(400, r.err);
    const memberId = request.query.get('memberId');
    if (memberId && !validId(memberId)) return bad(400, 'Bad member id');
    try {
      let ref = { memberId };
      if (!memberId) { const me = await memberFor(user.userDetails); if (!me) return bad(400, 'Your sign-in email didn’t match a ConnectWise member'); ref = { memberId: me.id, memberIdentifier: me.identifier }; }
      return { jsonBody: await schedule.availability(ref, r.start, r.end) };
    } catch (err) { return fail(err); }
  },
});

async function handleAdd(request, context, withTime) {
  const { user, me, error } = await requireTech(request, withTime ? 'schedule' : 'assign');
  if (error) return error;
  const id = request.params.id;
  if (!validId(id)) return bad(400, 'Bad ticket id');
  const hidden = await checkTicketBoard(id); if (hidden) return hidden;
  const body = await request.json().catch(() => ({}));

  let start = null, end = null;
  if (withTime) {
    const r = parseRange(body, 12 * 3600000);
    if (r.err) return bad(400, r.err);
    ({ start, end } = r);
  }

  // No member given = the signed-in tech.
  if (body.memberId && !validId(body.memberId)) return bad(400, 'Bad member id');
  if (body.whereId && !validId(body.whereId)) return bad(400, 'Bad location');
  if (body.entryId != null && !/^\d{1,15}$/.test(String(body.entryId))) return bad(400, 'Bad booking id');
  const memberRef = body.memberId ? { memberId: body.memberId } : { memberId: me.id, memberIdentifier: me.identifier };

  try {
    return await locks.withTicket(id, async () => {
      // Server-side availability check, every time, right before saving (the screen may be minutes old).
      if (withTime) {
        // Moving a booking: its own old slot doesn't count as a conflict.
        const own = body.entryId ? [String(body.entryId)] : [];
        const av = await schedule.availability(memberRef, start, end, { excludeEntryIds: own });
        if (av.conflicts.length && body.allowConflicts !== true) {
          await audit.record(context, { user: user.userDetails, op: 'ticket.schedule', ticketId: id, outcome: 'conflict' });
          return { status: 409, jsonBody: { error: `${av.member.name} already has ${av.conflicts.length === 1 ? 'something' : `${av.conflicts.length} things`} booked then.`, code: 'schedule-conflict', conflicts: av.conflicts, warnings: av.warnings } };
        }
      }
      return audit.run(context, { user: user.userDetails, op: withTime ? 'ticket.schedule' : 'ticket.assign', ticketId: id, memberId: body.memberId || me.id }, async () => {
        if (withTime) {
          // Section 13: move this booking, reuse an undated assignment, or add assignment + appointment together.
          const r = await schedule.book(id, { ...memberRef, start, end, whereId: body.whereId, entryId: body.entryId || null, allowConflicts: body.allowConflicts === true });
          cache.invalidateTicket(id);
          return { status: 201, jsonBody: { ok: true, member: r.member.name, mode: r.mode, entryId: r.entryId }, audit: { entryId: r.entryId } };
        }
        const m = await schedule.addResource(id, { ...memberRef, start, end, whereId: body.whereId, allowConflicts: body.allowConflicts === true });
        cache.invalidateTicket(id);
        return { status: 201, jsonBody: { ok: true, member: m.name, replaced: 0 } };
      });
    });
  } catch (err) { return fail(err); }
}

app.http('ticketAssign', {
  methods: ['POST'], authLevel: 'anonymous', route: 'tickets/{id}/assign',
  handler: (request, context) => handleAdd(request, context, false),
});

app.http('ticketSchedule', {
  methods: ['POST'], authLevel: 'anonymous', route: 'tickets/{id}/schedule',
  handler: (request, context) => handleAdd(request, context, true),
});

app.http('ticketResourceRemove', {
  methods: ['DELETE'], authLevel: 'anonymous', route: 'tickets/{id}/resources/{entryId}',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'assign');
    if (error) return error;
    const { id, entryId } = request.params;
    if (!validId(id) || !/^\d{1,15}$/.test(String(entryId))) return bad(400, 'Bad ticket or resource id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    try {
      const name = await locks.withTicket(id, () => audit.run(context, { user: user.userDetails, op: 'ticket.unassign', ticketId: id, entryId }, () => schedule.removeResource(id, entryId)));
      cache.invalidateTicket(id);
      return { jsonBody: { ok: true, member: name } };
    } catch (err) { return fail(err); }
  },
});

// Push back: move one calendar entry on a ticket to a new start/end (checked for conflicts too).
app.http('ticketScheduleMove', {
  methods: ['POST'], authLevel: 'anonymous', route: 'tickets/{id}/resources/{entryId}/move',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request, 'schedule');
    if (error) return error;
    const { id, entryId } = request.params;
    if (!validId(id) || !/^\d{1,15}$/.test(String(entryId))) return bad(400, 'Bad ticket or entry id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const body = await request.json().catch(() => ({}));
    const r = parseRange(body, 24 * 3600000);
    if (r.err) return bad(400, r.err);
    try {
      return await locks.withTicket(id, async () => {
        const entry = (await schedule.loadResources(id)).find((x) => String(x.id) === String(entryId));
        if (!entry) return bad(404, 'That calendar entry isn’t on this ticket anymore');
        const av = await schedule.availability({ memberIdentifier: entry.member }, r.start, r.end, { excludeEntryIds: [entryId] });
        if (av.conflicts.length && body.allowConflicts !== true) return { status: 409, jsonBody: { error: `${av.member.name} already has something booked then.`, code: 'schedule-conflict', conflicts: av.conflicts, warnings: av.warnings } };
        await audit.run(context, { user: user.userDetails, op: 'ticket.schedule.move', ticketId: id, entryId }, () => schedule.moveEntry(id, entryId, r.start, r.end));
        cache.invalidateTicket(id);
        return { jsonBody: { ok: true } };
      });
    } catch (err) { return fail(err); }
  },
});

// GET /api/schedule/next-open?member=<identifier>&minutes=30[&excludeEntryId=]
// The earliest slot that fits the whole visit in that technician's own shift (section 16).
app.http('scheduleNextOpen', {
  methods: ['GET'], authLevel: 'anonymous', route: 'schedule/next-open',
  handler: async (request) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    const wh = require('../lib/workhours');
    let member = String(request.query.get('member') || '').trim().toLowerCase();
    const minutes = Math.min(720, Math.max(15, Number(request.query.get('minutes')) || 60));
    const exclude = request.query.get('excludeEntryId');
    if (member && !/^[\w.@-]{1,60}$/.test(member)) return bad(400, 'Bad member');
    try {
      if (!member) { const me = await memberFor(user.userDetails); if (!me) return bad(400, 'Your sign-in email didn’t match a ConnectWise member'); member = me.identifier.toLowerCase(); }
      const m = (await schedule.members()).find((x) => x.identifier.toLowerCase() === member);
      if (!m) return bad(404, 'That technician wasn’t found in ConnectWise');
      const w = await wh.scheduleFor(m.identifier);
      if (!w) return { jsonBody: { member: { id: m.id, identifier: m.identifier, name: m.name }, notSet: true } };
      const from = Date.now() + 10 * 60000, to = from + 21 * 86400000;
      const av = await schedule.availability({ memberId: m.id }, new Date(from).toISOString(), new Date(to).toISOString(), { excludeEntryIds: exclude ? [exclude] : [] });
      const slot = wh.nextOpen(w, minutes, av.conflicts, { from });
      return { jsonBody: { member: { id: m.id, identifier: m.identifier, name: m.name }, tz: w.tz, minutes, slot, label: slot ? wh.label(Date.parse(slot.start), w.tz) : null } };
    } catch (err) { return fail(err); }
  },
});

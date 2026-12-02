// Ticket resources & scheduling, like ConnectWise's "Resources & Meetings" pod.
// In ConnectWise a resource is a schedule entry of type "S" (service) on the ticket:
//   GET  /schedule/entries?conditions=objectId=<ticket> and type/identifier="S"
//   POST /schedule/entries { objectId, type: { identifier: "S" }, member, dateStart?, dateEnd?, where? }
// "Assign me" adds the member with no date (not on the calendar); "Schedule"
// adds them with a start/end time.
const quality = require('./quality');
const cw = require('./connectwise');
const sample = require('./sample');

const HOUR = 3600000;
let membersCache = null; // { at, list }
let locationsCache = null;

function shapeEntry(e) {
  return {
    id: e.id,
    member: e.member?.identifier || '',
    name: e.member?.name || e.member?.identifier || '',
    start: e.dateStart || null,
    end: e.dateEnd || null,
    where: e.where?.name || '',
    done: !!e.doneFlag,
  };
}

async function loadResources(ticketId) {
  if (!cw.isConfigured()) return (sample.find(ticketId)?.schedule || []).map(shapeEntry);
  const rows = await cw.getAll('/schedule/entries', {
    conditions: `objectId=${Number(ticketId)} and type/identifier="S"`,
    fields: 'id,member,dateStart,dateEnd,where,doneFlag',
    orderBy: 'dateStart asc',
  }, 2);
  return rows.map(shapeEntry);
}

async function members() {
  if (membersCache && Date.now() - membersCache.at < HOUR) return membersCache.list;
  let list;
  if (!cw.isConfigured()) {
    list = sample.MEMBERS.map(([identifier, name], i) => ({ id: i + 1, identifier, name }));
    // Sample mode also knows the escalation-team techs (Marisol Stancrest, Zara Halmore…), so Escalate works end to end.
    for (const [identifier, name] of require('./escalationteam').knownPeople()) if (!list.some((m) => m.identifier === identifier)) list.push({ id: list.length + 1, identifier, name });
  } else {
    const rows = await cw.getAll('/system/members', {
      conditions: 'inactiveFlag=false and licenseClass="F"',
      fields: 'id,identifier,firstName,lastName',
      orderBy: 'firstName asc',
    });
    list = rows.map((m) => ({ id: m.id, identifier: m.identifier, name: `${m.firstName || ''} ${m.lastName || ''}`.trim() || m.identifier }));
  }
  membersCache = { at: Date.now(), list };
  return list;
}

async function locations() {
  if (locationsCache && Date.now() - locationsCache.at < HOUR) return locationsCache.list;
  let list;
  if (!cw.isConfigured()) {
    list = [{ id: 1, name: 'Remote' }, { id: 2, name: 'On-Site' }, { id: 3, name: 'In-House' }];
  } else {
    const rows = await cw.getAll('/service/locations', { fields: 'id,name' });
    list = rows.map((l) => ({ id: l.id, name: l.name }));
  }
  locationsCache = { at: Date.now(), list };
  return list;
}

// Adds a resource to the ticket. start/end are ISO strings (omit both for "Assign me").
async function addResource(ticketId, { memberId, memberIdentifier, start, end, whereId, allowConflicts = false }) {
  const list = await members();
  const m = list.find((x) => (memberId && x.id === Number(memberId)) || (memberIdentifier && x.identifier.toLowerCase() === String(memberIdentifier).toLowerCase()));
  if (!m) throw Object.assign(new Error('That technician wasn’t found in ConnectWise'), { status: 400 });
  if (!start) {
    const existing = await loadResources(ticketId).catch(() => []);
    if (existing.some((r) => r.member.toLowerCase() === m.identifier.toLowerCase())) {
      throw Object.assign(new Error(`${m.name} is already on this ticket`), { status: 409 });
    }
  }

  if (!cw.isConfigured()) {
    const t = sample.find(ticketId);
    if (!t) throw Object.assign(new Error('Ticket not found'), { status: 404 });
    const where = start ? (await locations()).find((l) => l.id === Number(whereId)) : null;
    t.schedule = t.schedule || [];
    const newId = Date.now();
    const replaced = 0; // section 13: other bookings and separate visits are never removed here
    t.schedule.push({ id: newId, member: { identifier: m.identifier, name: m.name }, dateStart: start || null, dateEnd: end || null, where: where ? { name: where.name } : null });
    t.resources = [...new Set([...(t.resources ? t.resources.split(/\s*,\s*/) : []), m.identifier])].filter(Boolean).join(', ');
    if (!t.owner) t.owner = { identifier: m.identifier };
    t._info.lastUpdated = new Date().toISOString();
    return { ...m, replaced, entryId: newId };
  }

  const body = {
    objectId: Number(ticketId),
    type: { identifier: 'S' },
    member: { id: m.id },
    allowScheduleConflictsFlag: !!allowConflicts || !start, // conflicts were checked (and accepted) before this
  };
  if (start && end) {
    body.dateStart = new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z');
    body.dateEnd = new Date(end).toISOString().replace(/\.\d{3}Z$/, 'Z');
    if (whereId) body.where = { id: Number(whereId) };
  }
  const created = await cw.post('/schedule/entries', body);
  if (!created?.id) throw Object.assign(new Error('ConnectWise didn’t confirm the calendar entry. Check the ticket’s Resources before trying again.'), { status: 502, code: 'outcome-unknown' });
  return { ...m, replaced: 0, entryId: created.id };
}

// Removes one resource (schedule entry) from a ticket. Checks the entry belongs to that ticket first.
async function removeResource(ticketId, entryId) {
  if (!cw.isConfigured()) {
    const t = sample.find(ticketId);
    if (!t) throw Object.assign(new Error('Ticket not found'), { status: 404 });
    const i = (t.schedule || []).findIndex((e) => String(e.id) === String(entryId));
    if (i < 0) throw Object.assign(new Error('That person isn’t on this ticket anymore'), { status: 404 });
    const [gone] = t.schedule.splice(i, 1);
    const id = gone.member?.identifier;
    if (id && !t.schedule.some((e) => e.member?.identifier === id)) {
      t.resources = (t.resources || '').split(/\s*,\s*/).filter((x) => x && x !== id).join(', ');
      if (t.owner?.identifier === id) t.owner = t.resources ? { identifier: t.resources.split(', ')[0] } : null;
    }
    t._info.lastUpdated = new Date().toISOString();
    return gone.member?.name || id;
  }
  const entry = await cw.get(`/schedule/entries/${Number(entryId)}`).catch((e) => { if (e.status === 404) return null; throw e; });
  if (!entry || Number(entry.objectId) !== Number(ticketId) || (entry.type?.identifier && entry.type.identifier !== 'S')) throw Object.assign(new Error('That person isn’t on this ticket anymore'), { status: 404 });
  await cw.del(`/schedule/entries/${Number(entryId)}`);
  return entry.member?.name || entry.member?.identifier || 'Resource';
}

// Upcoming dated schedule entries (today or later, not done) for each ticket:
// Map(ticketId -> [{ id, start, end, member }] earliest first). Used by Client Engineers / Onsite
// to flag unscheduled tickets and to build each engineer's day.
async function nextSchedules(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const today = new Date(require('./workhours').localDayStart()); // B4: the Helpdesk time zone's own midnight
  const put = (id, e) => { const arr = out.get(id) || []; arr.push(e); out.set(id, arr); };
  if (!cw.isConfigured()) {
    for (const id of ids) for (const e of sample.find(id)?.schedule || []) if (e.dateStart && new Date(e.dateStart) >= today && !e.doneFlag) put(id, { id: e.id, start: e.dateStart, end: e.dateEnd || null, member: e.member?.identifier || '' });
  } else {
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const rows = await quality.soft(cw.getAll('/schedule/entries', {
        conditions: `type/identifier="S" and doneFlag=false and dateStart>=[${today.toISOString()}] and objectId in (${chunk.map(Number).join(',')})`,
        fields: 'id,objectId,member,dateStart,dateEnd', orderBy: 'dateStart asc',
      }, 3), '/schedule/entries', []);
      for (const e of rows) put(e.objectId, { id: e.id, start: e.dateStart, end: e.dateEnd || null, member: e.member?.identifier || '' });
    }
  }
  for (const arr of out.values()) arr.sort((a, b) => new Date(a.start) - new Date(b.start)).splice(6);
  return out;
}

// Calendar entries from the last 14 days that are still open (not marked done) on tickets that
// are still open: work that was scheduled but didn't happen. Newest per ticket.
async function pastSchedules(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const today = new Date(require('./workhours').localDayStart()); // B4: past = before the local day began
  const from = new Date(today.getTime() - 14 * 86400000);
  const keep = (id, e) => { const cur = out.get(id); if (!cur || new Date(e.start) > new Date(cur.start)) out.set(id, e); };
  if (!cw.isConfigured()) {
    for (const id of ids) for (const e of sample.find(id)?.schedule || []) if (e.dateStart && new Date(e.dateStart) < today && new Date(e.dateStart) >= from && !e.doneFlag) keep(id, { id: e.id, start: e.dateStart, end: e.dateEnd || null, member: e.member?.identifier || '' });
  } else {
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const rows = await quality.soft(cw.getAll('/schedule/entries', {
        conditions: `type/identifier="S" and doneFlag=false and dateStart<[${today.toISOString()}] and dateStart>=[${from.toISOString()}] and objectId in (${chunk.map(Number).join(',')})`,
        fields: 'id,objectId,member,dateStart,dateEnd', orderBy: 'dateStart desc',
      }, 3), '/schedule/entries', []);
      for (const e of rows) keep(e.objectId, { id: e.id, start: e.dateStart, end: e.dateEnd || null, member: e.member?.identifier || '' });
    }
  }
  return out;
}

// Move one of a ticket's schedule entries to a new time (Push back on Client Engineers).
async function moveEntry(ticketId, entryId, start, end) {
  if (!cw.isConfigured()) {
    const e = (sample.find(ticketId)?.schedule || []).find((x) => String(x.id) === String(entryId));
    if (!e) throw Object.assign(new Error('That calendar entry isn’t on this ticket anymore'), { status: 404 });
    e.dateStart = start; e.dateEnd = end;
    return e.member?.name || e.member?.identifier || '';
  }
  const entry = await cw.get(`/schedule/entries/${Number(entryId)}`).catch((e) => { if (e.status === 404) return null; throw e; });
  if (!entry || Number(entry.objectId) !== Number(ticketId)) throw Object.assign(new Error('That calendar entry isn’t on this ticket anymore'), { status: 404 });
  await cw.patch(`/schedule/entries/${Number(entryId)}`, [
    { op: 'replace', path: 'dateStart', value: start },
    { op: 'replace', path: 'dateEnd', value: end },
  ]);
  const after = await cw.get(`/schedule/entries/${Number(entryId)}`).catch(() => null);
  if (after && (new Date(after.dateStart).getTime() !== new Date(start).getTime() || new Date(after.dateEnd).getTime() !== new Date(end).getTime())) throw Object.assign(new Error('ConnectWise didn’t keep the new time. Refresh and check the calendar entry.'), { status: 502, code: 'unverified' });
  return entry.member?.name || entry.member?.identifier || '';
}


// ---- availability ----
// Everything already on a technician's calendar between start and end: service tickets on every
// board, activities/meetings, project work, time off — every ConnectWise schedule entry type.
// Back-to-back entries (one ends exactly when the other starts) don't conflict. Entries on private
// boards show only as "Busy". Also warns when the slot is outside work hours (DASHBOARD_TZ).
const KIND = { S: 'Ticket', C: 'Meeting / activity', P: 'Project', O: 'Time off', M: 'Meeting' };
async function availability(memberRef, start, end, { excludeEntryIds = [] } = {}) {
  const list = await members();
  const m = list.find((x) => (memberRef.memberId && x.id === Number(memberRef.memberId)) || (memberRef.memberIdentifier && x.identifier.toLowerCase() === String(memberRef.memberIdentifier).toLowerCase()));
  if (!m) throw Object.assign(new Error('That technician wasn’t found in ConnectWise'), { status: 400 });
  const s = new Date(start).getTime(), e = new Date(end).getTime();
  const skip = new Set(excludeEntryIds.map(String));
  let rows;
  if (!cw.isConfigured()) {
    rows = [];
    for (const t of sample.all()) for (const x of t.schedule || []) {
      if (String(x.member?.identifier || '').toLowerCase() !== m.identifier.toLowerCase() || !x.dateStart || !x.dateEnd) continue;
      rows.push({ id: x.id, objectId: t.id, name: t.summary, type: { identifier: 'S' }, dateStart: x.dateStart, dateEnd: x.dateEnd, doneFlag: !!x.doneFlag });
    }
  } else {
    const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    rows = await cw.getAll('/schedule/entries', {
      conditions: `member/id=${Number(m.id)} and dateStart<[${iso(e)}] and dateEnd>[${iso(s)}]`,
      fields: 'id,objectId,name,type,dateStart,dateEnd,doneFlag',
      orderBy: 'dateStart asc',
    }, 3);
  }
  const scope = require('./boardscope');
  const priv = await scope.privateTicketIds();
  const conflicts = rows
    .filter((x) => !skip.has(String(x.id)) && x.dateStart && x.dateEnd && new Date(x.dateStart).getTime() < e && new Date(x.dateEnd).getTime() > s)
    .map((x) => {
      const type = x.type?.identifier || '';
      const hidden = type === 'S' && priv.has(Number(x.objectId));
      return { id: x.id, start: x.dateStart, end: x.dateEnd, kind: KIND[type] || 'Calendar entry', ticketId: type === 'S' && !hidden ? x.objectId || null : null, name: hidden ? 'Busy' : String(x.name || '').slice(0, 100) };
    });
  // Work hours: the technician's own Work Schedule (B5), in their own time zone.
  const wh = require('./workhours');
  const sched = await wh.scheduleFor(m.identifier).catch(() => null);
  const warnings = [];
  let workSchedule = null;
  if (!sched) warnings.push('Work Schedule Not Set for this technician.');
  else {
    workSchedule = { tz: sched.tz };
    if (!wh.withinShift(sched, s, e)) warnings.push(`That’s outside ${m.name.split(' ')[0]}’s work hours (${wh.label(s, sched.tz)}).`);
  }
  return { member: { id: m.id, identifier: m.identifier, name: m.name }, conflicts, warnings, workSchedule, workScheduleSet: !!sched };
}

// Section 13: book one technician for one visit.
//   entryId given      -> move that booking (old slot freed; one active appointment)
//   undated assignment -> reuse it and add the time
//   new to the ticket  -> assignment and appointment in the same save
// Other technicians' bookings and this technician's separate visits are left alone.
async function book(ticketId, { memberId, memberIdentifier, start, end, whereId, entryId, allowConflicts = false }) {
  const list = await members();
  const m = list.find((x) => (memberId && x.id === Number(memberId)) || (memberIdentifier && x.identifier.toLowerCase() === String(memberIdentifier).toLowerCase()));
  if (!m) throw Object.assign(new Error('That technician wasn’t found in ConnectWise'), { status: 400 });
  const res = await loadResources(ticketId);
  if (entryId) {
    const e = res.find((x) => String(x.id) === String(entryId));
    if (!e) throw Object.assign(new Error('That booking isn’t on this ticket anymore'), { status: 404, code: 'entry-gone' });
    if (e.member.toLowerCase() !== m.identifier.toLowerCase()) throw Object.assign(new Error('That booking belongs to someone else'), { status: 400 });
    await moveEntry(ticketId, entryId, start, end);
    return { mode: 'moved', entryId: Number(entryId), member: m };
  }
  const undated = res.find((x) => !x.start && !x.done && x.member.toLowerCase() === m.identifier.toLowerCase());
  if (undated) {
    await moveEntry(ticketId, undated.id, start, end);
    return { mode: 'scheduled-assignment', entryId: undated.id, member: m };
  }
  const r = await addResource(ticketId, { memberId: m.id, start, end, whereId, allowConflicts });
  return { mode: 'added', entryId: r.entryId ?? null, member: m };
}

module.exports = { availability, loadResources, members, locations, addResource, removeResource, nextSchedules, pastSchedules, moveEntry, book };

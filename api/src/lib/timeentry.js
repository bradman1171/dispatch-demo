// Time entries and notes on a ticket, like ConnectWise's time entry screen.
//   POST /time/entries { chargeToType: "ServiceTicket", chargeToId, member, timeStart, timeEnd,
//                        hoursDeduct, workType, workRole?, billableOption, notes,
//                        addToDetailDescriptionFlag (Discussion), addToInternalAnalysisFlag (Internal),
//                        addToResolutionFlag (Resolution) }
//   POST /service/tickets/{id}/notes { text, detailDescriptionFlag, internalAnalysisFlag, resolutionFlag }
const cw = require('./connectwise');
const sample = require('./sample');

const HOUR = 3600000;
let workTypesCache = null;
let workRolesCache = null;

const BILLABLE = [
  { id: 'Billable', name: 'Billable' },
  { id: 'DoNotBill', name: 'Do Not Bill' },
  { id: 'NoCharge', name: 'No Charge' },
  { id: 'NoDefault', name: 'No Default' },
];

async function workTypes() {
  if (workTypesCache && Date.now() - workTypesCache.at < HOUR) return workTypesCache.list;
  let list;
  if (!cw.isConfigured()) {
    list = ['Managed Client remote', 'Managed Client onsite', 'Non-managed remote', 'Non-managed onsite', 'Internal']
      .map((name, i) => ({ id: i + 1, name, billable: i < 4 ? 'Billable' : 'DoNotBill' }));
  } else {
    const rows = await cw.getAll('/time/workTypes', { conditions: 'inactiveFlag=false', fields: 'id,name,billTime', orderBy: 'name asc' });
    list = rows.map((w) => ({ id: w.id, name: w.name, billable: w.billTime || 'Billable' }));
  }
  workTypesCache = { at: Date.now(), list };
  return list;
}

async function workRoles() {
  if (workRolesCache && Date.now() - workRolesCache.at < HOUR) return workRolesCache.list;
  let list;
  if (!cw.isConfigured()) {
    list = [{ id: 1, name: 'Helpdesk Tech' }, { id: 2, name: 'Senior Tech' }, { id: 3, name: 'Client Engineer' }];
  } else {
    const rows = await cw.getAll('/time/workRoles', { conditions: 'inactiveFlag=false', fields: 'id,name', orderBy: 'name asc' });
    list = rows.map((r) => ({ id: r.id, name: r.name }));
  }
  workRolesCache = { at: Date.now(), list };
  return list;
}

const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

// flags: { discussion, internal, resolution }
async function addNote(ticketId, text, flags, me, userEmail) {
  const f = { discussion: !!flags.discussion, internal: !!flags.internal, resolution: !!flags.resolution };
  if (!f.discussion && !f.internal && !f.resolution) f.internal = true;
  if (!cw.isConfigured()) {
    const t = sample.find(ticketId);
    if (!t) throw Object.assign(new Error('Ticket not found'), { status: 404 });
    const id = Date.now() + Math.floor(Math.random() * 1000);
    t.notes.push({ id, text, member: me, ...f, created: new Date().toISOString() });
    t._info.lastUpdated = new Date().toISOString();
    return { id };
  }
  const created = await cw.post(`/service/tickets/${ticketId}/notes`, {
    // API notes otherwise show as the API member, so name the person in the text.
    text: me?.id ? text : `${text}\n\n— ${userEmail} (via Acme Dispatch)`,
    member: me?.id ? { id: me.id } : undefined,
    detailDescriptionFlag: f.discussion,
    internalAnalysisFlag: f.internal,
    resolutionFlag: f.resolution,
  });
  // Readback: ConnectWise answers with the new note. No id = we can't be sure it saved.
  if (!created?.id) throw Object.assign(new Error('ConnectWise didn’t confirm the note. Check the ticket before saving again.'), { status: 502, code: 'outcome-unknown' });
  return { id: created.id };
}

// entry: { start, end, deduct, workTypeId, workRoleId, billable, notes, discussion, internal, resolution }
async function addTimeEntry(ticketId, entry, me) {
  if (!me?.id && cw.isConfigured()) throw Object.assign(new Error('Your sign-in email didn’t match a ConnectWise member, so time can’t be entered for you'), { status: 400 });
  const start = new Date(entry.start), end = new Date(entry.end);
  if (isNaN(start) || isNaN(end) || end <= start) throw Object.assign(new Error('Enter a start and end time (end after start)'), { status: 400 });
  if (end - start > 16 * HOUR) throw Object.assign(new Error('A single time entry can’t be longer than 16 hours'), { status: 400 });
  if (end.getTime() > Date.now() + 5 * 60000) throw Object.assign(new Error('End time can’t be in the future'), { status: 400 });
  const deduct = Math.max(0, Number(entry.deduct) || 0);
  const hours = (end - start) / HOUR - deduct;
  if (hours <= 0) throw Object.assign(new Error('Deduct is more than the time worked'), { status: 400 });
  const billable = BILLABLE.some((b) => b.id === entry.billable) ? entry.billable : 'Billable';
  const flags = { discussion: !!entry.discussion, internal: !!entry.internal, resolution: !!entry.resolution };

  if (!cw.isConfigured()) {
    const t = sample.find(ticketId);
    if (!t) throw Object.assign(new Error('Ticket not found'), { status: 404 });
    const wt = (await workTypes()).find((w) => w.id === Number(entry.workTypeId));
    t.notes.push({ id: Date.now(), text: entry.notes || '', member: me, ...flags, created: new Date().toISOString(), timeStart: iso(start), timeEnd: iso(end), hours: Math.round(hours * 100) / 100, workType: wt?.name, billable });
    t._info.lastUpdated = new Date().toISOString();
    return { hours };
  }
  const created = await cw.post('/time/entries', {
    chargeToType: 'ServiceTicket',
    chargeToId: Number(ticketId),
    member: { id: me.id },
    timeStart: iso(start),
    timeEnd: iso(end),
    hoursDeduct: deduct,
    workType: entry.workTypeId ? { id: Number(entry.workTypeId) } : undefined,
    workRole: entry.workRoleId ? { id: Number(entry.workRoleId) } : undefined,
    billableOption: billable,
    notes: entry.notes || '',
    addToDetailDescriptionFlag: flags.discussion,
    addToInternalAnalysisFlag: flags.internal,
    addToResolutionFlag: flags.resolution,
  });
  // Readback: the entry must come back with an id, on this ticket, for this member.
  if (!created?.id || (created.chargeToId != null && Number(created.chargeToId) !== Number(ticketId)) || (created.member?.id != null && Number(created.member.id) !== Number(me.id))) {
    throw Object.assign(new Error('ConnectWise didn’t confirm the time entry. Check My Time before saving again.'), { status: 502, code: 'outcome-unknown' });
  }
  return { hours, id: created.id };
}

module.exports = { workTypes, workRoles, BILLABLE, addNote, addTimeEntry };

// Section 32: who did it, in ConnectWise. Dispatch uses one shared API member, so ConnectWise fills
// "entered by" / "updated by" with that member for anything that isn't a note or a time entry.
//
// One place decides how each write is attributed, recorded on every audit line as `attribution`:
//   member      notes and time entries: posted with the technician's own ConnectWise member (read back)
//   resource    assignments and bookings: the technician is the resource
//   stamp       the shared key, plus "By [Name] Via Acme Dispatch" in the text that goes with it
//   audit-only  the shared key and no accompanying text (status, board, priority): the audit line is the record
// Member impersonation and per-technician keys (the better options) need testing against a ConnectWise
// sandbox and the database; until then nothing here pretends otherwise.
const METHOD = {
  'ticket.note': 'member', 'ticket.time': 'member', 'time.internal': 'member', 'ticket.escalate': 'member',
  'ticket.take': 'resource', 'ticket.assign': 'resource', 'schedule.book': 'resource', 'schedule.add': 'resource', 'work.start': 'resource',
  'ticket.create': 'stamp', 'ticket.upload': 'stamp', 'incident.ticket': 'stamp',
};
const method = (op) => METHOD[op] || 'audit-only';
const stamp = (name) => `By ${String(name || 'a technician').trim()} Via Acme Dispatch`;
module.exports = { method, stamp };

// Photos and other attachments on a ticket, kept as ConnectWise documents on the ticket:
//   GET  /system/documents?recordType=Ticket&recordId=<id>   list
//   GET  /system/documents/{docId}/download                  the file
//   POST /system/documents (multipart: file, recordType, recordId, title)
// In sample mode they're kept in memory until the site restarts.
const cw = require('./connectwise');

const IMG = /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i;
const mem = new Map(); // ticketId -> [{ id, name, type, data, at, by }]
let nextId = 9000;

const shape = (d) => {
  const name = d.fileName || d.name || d.title || `File ${d.id}`;
  return {
    id: d.id,
    name,
    title: d.title && d.title !== name ? d.title : '',
    image: IMG.test(name) || /^image\/(jpeg|png|gif|webp)$/.test(d.type || d.contentType || ''),
    size: Number(d.size ?? d.fileSize ?? d.data?.length) || null,
    at: d.at || d._info?.lastUpdated || d.dateCreated || d._info?.dateEntered || null,
    by: d.by || d._info?.enteredBy || d._info?.updatedBy || '',
  };
};

async function list(ticketId) {
  if (!cw.isConfigured()) return (mem.get(Number(ticketId)) || []).map(shape).reverse();
  const rows = await cw.get('/system/documents', { recordType: 'Ticket', recordId: Number(ticketId), pageSize: 200 });
  return (rows || []).map(shape).sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
}

async function file(ticketId, docId) {
  if (!cw.isConfigured()) {
    const p = (mem.get(Number(ticketId)) || []).find((x) => String(x.id) === String(docId));
    return p ? { data: p.data, type: p.type, name: p.name } : null;
  }
  // Only hand out documents that belong to this ticket.
  const doc = (await list(ticketId)).find((d) => String(d.id) === String(docId));
  if (!doc) return null;
  return { ...(await cw.download(`/system/documents/${Number(docId)}/download`)), name: doc.name };
}

async function add(ticketId, { name, type, data }, by) {
  if (!cw.isConfigured()) {
    const arr = mem.get(Number(ticketId)) || [];
    const p = { id: nextId++, name, type, data, at: new Date().toISOString(), by };
    arr.push(p); mem.set(Number(ticketId), arr.slice(-40));
    return shape(p);
  }
  const d = await cw.upload('/system/documents', { recordType: 'Ticket', recordId: Number(ticketId), title: name, privateFlag: 'true' }, { name, type, data });
  if (!d?.id) throw Object.assign(new Error('ConnectWise didn’t confirm the upload. Check the ticket’s files before trying again.'), { status: 502, code: 'outcome-unknown' });
  return shape({ ...d, size: d.size ?? data.length });
}

module.exports = { list, file, add };

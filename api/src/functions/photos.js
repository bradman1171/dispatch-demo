// Photos and attachments on a ticket (see lib/photos.js).
//   GET  /api/tickets/{id}/files            list ({ files: [{ id, name, image, size, at, by }] })
//   GET  /api/tickets/{id}/files/{docId}    the file (images inline, everything else as a download)
//   POST /api/tickets/{id}/files { name, type, data (base64) }   add one (photos are shrunk by the browser first)
const { app } = require('@azure/functions');
const photos = require('../lib/photos');
const { requireUser, requireTech, checkTicketBoard } = require('../lib/guard');

const bad = (status, error) => ({ status, jsonBody: { error } });
const validId = (v) => /^\d{1,10}$/.test(String(v));
const MAX = 15 * 1024 * 1024;
const INLINE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']); // safe to show in the page
// Opened in their own tab with ?view=1 (Della: documents should open, not only download).
const VIEW = { pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8' };
const cleanName = (n) => String(n || 'file').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').trim().slice(0, 120) || 'file';

app.http('ticketFiles', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'tickets/{id}/files',
  handler: async (request, context) => {
    const { id } = request.params;
    if (!validId(id)) return bad(400, 'Bad ticket id');
    if (request.method === 'GET') {
      const { error } = await requireUser(request); if (error) return error;
      const hidden = await checkTicketBoard(id); if (hidden) return hidden;
      try { return { jsonBody: { files: await photos.list(id) } }; }
      catch (err) { context.error(err); return bad(502, err.message); }
    }
    const { user, me, error } = await requireTech(request, 'files'); if (error) return error;
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    const body = await request.json().catch(() => ({}));
    const data = Buffer.from(String(body.data || ''), 'base64');
    if (!data.length) return bad(400, 'The file is empty');
    if (data.length > MAX) return bad(400, 'That file is too big (15 MB max)');
    const name = cleanName(body.name);
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(body.type || '')) ? String(body.type) : 'application/octet-stream';
    try {
      return await require('../lib/idempotency').once(request, user.userDetails, 'file', id, { name, size: data.length, sum: require('node:crypto').createHash('sha1').update(data).digest('hex') }, () =>
        require('../lib/audit').run(context, { user: user.userDetails, op: 'ticket.file', ticketId: id }, async () => {
          const f = await photos.add(id, { name, type, data }, me?.identifier || user.userDetails);
          return { status: 201, jsonBody: f };
        }));
    } catch (err) { return bad(err.status && err.status < 600 ? err.status : 502, err.message); }
  },
});

app.http('ticketFile', {
  methods: ['GET'], authLevel: 'anonymous', route: 'tickets/{id}/files/{docId}',
  handler: async (request, context) => {
    const { error } = await requireUser(request); if (error) return error;
    const { id, docId } = request.params;
    if (!validId(id) || !/^\d{1,15}$/.test(String(docId))) return bad(400, 'Bad id');
    const hidden = await checkTicketBoard(id); if (hidden) return hidden;
    try {
      const f = await photos.file(id, docId);
      if (!f) return bad(404, 'File not found');
      const type = String(f.type || '').split(';')[0].trim().toLowerCase();
      const name = cleanName(f.name);
      const ext = (name.split('.').pop() || '').toLowerCase();
      const view = request.query.get('view') === '1' && VIEW[ext] && (type === VIEW[ext].split(';')[0] || type === 'application/octet-stream' || !type || (ext !== 'pdf' && /^text\//.test(type)));
      const inline = (INLINE.has(type) && request.query.get('download') !== '1') || view;
      return { body: f.data, headers: {
        // Plain images show in the page; PDFs and text open in their own tab (?view=1); anything else downloads.
        'Content-Type': view ? VIEW[ext] : inline ? type : 'application/octet-stream',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
        // PDFs need the browser's viewer (a sandbox blocks it); nothing in them can reach the site.
        'Content-Security-Policy': view && ext === 'pdf' ? "default-src 'none'; frame-ancestors 'none'; form-action 'none'" : "default-src 'none'; sandbox",
      } };
    } catch (err) { context.error(err); return bad(502, err.message); }
  },
});

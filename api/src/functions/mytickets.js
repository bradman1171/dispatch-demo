// GET /api/mytickets — open tickets assigned to the signed-in tech, across every board.
// "Assigned" = ConnectWise owner, or listed in the ticket's resources (schedule entries).
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const sample = require('../lib/sample');
const { loadOpen } = require('../lib/opentickets');
const { addResolveBy } = require('../lib/sla');
const { slim } = require('../lib/metrics');
const quality = require('../lib/quality');
const { requireUser, memberFor, writesEnabled } = require('../lib/guard');
const { publicQueues, defaultQueueId } = require('../lib/pods');

const esc = (v) => String(v).replace(/"/g, '');

function isMine(t, id) {
  const me = id.toLowerCase();
  if ((t.owner?.identifier || '').toLowerCase() === me) return true;
  return String(t.resources || '').toLowerCase().split(/\s*,\s*/).includes(me);
}

app.http('mytickets', {
  methods: ['GET'], authLevel: 'anonymous', route: 'mytickets',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    await require('../lib/admin').getSettings().catch(() => null); // board edits
    let me;
    try { me = await memberFor(user.userDetails); } catch { return { status: 503, jsonBody: { error: 'ConnectWise didn’t answer, so your member record couldn’t be checked. Try again in a minute.', quality: { status: 'unavailable', issues: [] } } }; }
    if (!me) return { status: 400, jsonBody: { error: 'Your sign-in email didn’t match a ConnectWise member, so your tickets can’t be found.' } };
    try {
      const { result: rows0, quality: q } = await quality.track(async () => {
      let rows;
      if (cw.isConfigured()) {
        const id = esc(me.identifier);
        rows = await loadOpen(`closedFlag=false and (owner/identifier="${id}" or resources like "%${id}%")`, 5);
      } else {
        rows = sample.snapshot(sample.BOARDS.map((b) => b.name)).open;
        await addResolveBy(rows);
      }
      return rows;
      });
      const rows = rows0;
      const now = Date.now();
      const tickets = rows.filter((t) => isMine(t, me.identifier)).map((t) => slim(t, now));
      return {
        jsonBody: {
          generatedAt: new Date(now).toISOString(),
          me: { identifier: me.identifier, name: me.name },
          writes: writesEnabled(),
          ticketLink: cw.isConfigured() ? cw.ticketUrl('{id}') : null,
          tickets,
          queues: publicQueues(),
          defaultQueue: defaultQueueId,
          quality: quality.block(q, { live: cw.isConfigured() }),
        },
      };
    } catch (err) {
      context.error(err);
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

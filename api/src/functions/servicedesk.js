const quality = require('../lib/quality');
const { app } = require('@azure/functions');
const cw = require('../lib/connectwise');
const { buildMetrics, startOfToday, startOfWeekSunday } = require('../lib/metrics');
const { members, nextSchedules, pastSchedules } = require('../lib/schedule');
const admin = require('../lib/admin');
const team = require('../config/team.json');
const sample = require('../lib/sample');
const { requireUser, memberFor, memberOrNull, writesEnabled } = require('../lib/guard');
const cache = require('../lib/cache');
const { loadOpen } = require('../lib/opentickets');
const { addResolveBy } = require('../lib/sla');
const { publicPods, podForMember, queueById, publicQueues, defaultQueueId } = require('../lib/pods');

const esc = (v) => String(v).replace(/"/g, '\\"');
const scope = require('../lib/boardscope');
// Queue boards minus private ones; a queue with no visible boards matches nothing.
const boardCondition = (boards) => { const b = scope.filterBoardNames(boards); return b.length ? ` and (${b.map((n) => `board/name="${esc(n)}"`).join(' or ')})${scope.excludeCondition()}` : ' and id=0'; };

async function loadLive(queue) {
  const boardCond = boardCondition(queue.boards);
  const today = startOfToday();
  const [open, createdToday, closedToday] = await Promise.all([
    loadOpen(`closedFlag=false${boardCond}`),
    cw.getAll('/service/tickets', { conditions: `dateEntered>=[${today}]${boardCond}`, fields: 'id' }),
    cw.getAll('/service/tickets', { conditions: `closedFlag=true and closedDate>=[${today}]${boardCond}`, fields: 'id,isInSla' }),
  ]);
  let closedThisWeek = null;
  if (queue.leaderboard) {
    closedThisWeek = await quality.soft(cw.getAll('/service/tickets', {
      conditions: `closedFlag=true and closedDate>=[${startOfWeekSunday()}]${boardCond}`, fields: 'id,closedBy',
    }), '/service/tickets', null);
  }
  return { open, createdToday, closedToday, closedThisWeek };
}

// GET /api/servicedesk?queue=helpdesk|senior|tier2
app.http('servicedesk', {
  methods: ['GET'],
  authLevel: 'anonymous', // access is enforced by SWA routes + await requireUser()
  route: 'servicedesk',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    await require('../lib/admin').getSettings().catch(() => null); // board edits

    const queue = queueById(request.query.get('queue') || '');
    const force = request.query.get('fresh') === '1';
    const live = cw.isConfigured();
    const key = `${live}|${queue.id}`;
    const hit = cache.get(key);
    const me = await memberOrNull(user.userDetails);
    const myPod = me ? podForMember(me.firstName) : null;
    const extras = {
      me: me ? { ...me, pod: myPod ? myPod.name : null } : null,
      writes: writesEnabled(),
      pods: publicPods(),
      queues: publicQueues(),
      defaultQueue: defaultQueueId,
      seniorPeople: queue.layout === 'people' ? (await admin.getSettings().catch(() => ({}))).seniorPeople || queue.people || [] : undefined,
    };

    // Start next boards stay fresher so a ticket someone just took drops off quickly for everyone.
    if (hit && !force && cache.fresh(hit, queue.layout === 'startNext' ? 15000 : undefined)) return { jsonBody: { ...hit.body, ...extras } };
    try {
      const { result: body0, quality: q } = await quality.track(async () => {
      const data = live ? await loadLive(queue) : sample.snapshot(queue.boards);
      if (!live) await addResolveBy(data.open);
      if (!queue.leaderboard) data.closedThisWeek = null;
      const names = new Map((await quality.soft(members(), 'members', [])).map((m) => [m.identifier.toLowerCase(), m.name]));
      const exclude = new Set([...team.billedHours.excludeMemberIds, ...(team.closedLeaderboard?.excludeMemberIds || [])].map((x) => x.toLowerCase()));
      const body = {
        source: live ? 'connectwise' : 'sample',
        ticketLink: live ? cw.ticketUrl('{id}') : null,
        ...buildMetrics({ ...data, names, exclude, queue }),
      };
      // Client Engineers / Onsite: when each ticket is next on someone's calendar (none = needs scheduling).
      if (queue.scheduleCheck) {
        const ids = body.tickets.map((t) => t.id);
        const [next, past] = await Promise.all([quality.soft(nextSchedules(ids), 'nextSchedules', null), quality.soft(pastSchedules(ids), 'pastSchedules', null)]);
        if (next) body.tickets = body.tickets.map((t) => ({ ...t, nextSchedule: next.get(t.id)?.[0] || null, schedules: next.get(t.id) || [], scheduleKnown: true, pastSchedule: past?.get(t.id) || null }));
      }
      return body;
      });
      const body = { ...body0, quality: quality.block(q, { live }) };
      cache.set(key, body);
      return { jsonBody: { ...body, ...extras } };
    } catch (err) {
      context.error(`servicedesk ${queue.id}: ${err.code || ''} ${err.message}`);
      // Never show sample data instead: show the last good copy, marked stale, or say it's unavailable.
      if (hit) return { jsonBody: { ...hit.body, ...extras, stale: true, quality: quality.block(hit.body.quality, { stale: true, at: hit.at }) } };
      return { status: err.status === 503 ? 503 : 502, jsonBody: { error: err.message, quality: { status: 'unavailable', issues: [] } } };
    }
  },
});

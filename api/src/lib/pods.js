// Queues (Helpdesk / Senior Help Desk / Tier 2) and help desk pods
// (Green / Yellow / Blue). A ticket's pod comes from its company, and only
// on queues where pods apply. Pod code 1/2/3 matches BrightGauge's "T" column.
const podConfig = require('../config/pods.json');
const queueConfig = require('../config/queues.json');

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ---- pods ----
const byName = new Map(podConfig.pods.map((p) => [p.name, p]));
const clientPod = new Map(Object.entries(podConfig.clients).map(([c, pod]) => [norm(c), byName.get(pod)]));
const memberPod = new Map();
for (const p of podConfig.pods) for (const m of p.members) memberPod.set(norm(m), p);

const podForCompany = (company) => clientPod.get(norm(company)) || null;
// Signed-in person's pod, by ConnectWise first name (e.g. "Greta" -> Vera's pod).
const podForMember = (firstName) => memberPod.get(norm(firstName)) || null;
const publicPods = () => podConfig.pods.map(({ code, name, lead, color, members, supportLines }) => ({ code, name, lead, color, members, supportLines }));

// ---- queues ----
// Boards come from queues.json; admins can rename them, change which ConnectWise boards feed
// them, change the layout, remove them, or add new ones (Settings › Admin › Boards). Those edits
// are saved with the admin settings and applied here by applyBoards().
const LAYOUTS = ['list', 'startNext', 'people', 'mineAll', 'onsite'];
let queues = queueConfig.queues;
let ticketQueues, boardQueue;
const defaultQueueId = queueConfig.defaultQueue || queueConfig.queues.find((q) => (q.type || 'tickets') === 'tickets').id;
function rebuild() {
  // Incident Response / Service Board / My tickets aren't ConnectWise board queues.
  ticketQueues = queues.filter((q) => (q.type || 'tickets') === 'tickets');
  boardQueue = new Map();
  for (const q of ticketQueues) for (const b of q.boards || []) if (!boardQueue.has(norm(b))) boardQueue.set(norm(b), q);
}
rebuild();
let applied = '';
function applyBoards(over) {
  const key = JSON.stringify(over || {});
  if (key === applied) return;
  applied = key;
  over = over || {};
  const base = queueConfig.queues.map((q) => {
    const o = over[q.id];
    if (!o) return q;
    const isTickets = (q.type || 'tickets') === 'tickets';
    return { ...q, name: o.name || q.name, hidden: !!o.hidden,
      ...(isTickets && Array.isArray(o.boards) && o.boards.length ? { boards: o.boards } : {}),
      ...(isTickets && LAYOUTS.includes(o.layout) ? { layout: o.layout } : {}) };
  });
  const custom = Object.entries(over).filter(([id, o]) => o && o.custom && !queueConfig.queues.some((q) => q.id === id))
    .map(([id, o]) => ({ id, name: o.name || 'New board', boards: o.boards || [], pods: false, layout: LAYOUTS.includes(o.layout) ? o.layout : 'list', widgets: 'none', sla: true, scheduleCheck: o.layout === 'mineAll' || o.layout === 'onsite', hidden: !!o.hidden, custom: true }));
  // Private boards never belong to a Dispatch board, whatever the board edits say.
  const scope = require('./boardscope');
  const all = [...base, ...custom].map((q) => (Array.isArray(q.boards) ? { ...q, boards: scope.filterBoardNames(q.boards) } : q));
  queues = all.filter((q) => !q.hidden);
  if (!queues.length) queues = all;
  rebuild();
}
const queueById = (id) => ticketQueues.find((q) => q.id === id) || ticketQueues.find((q) => q.id === defaultQueueId) || ticketQueues[0];
const queueForBoard = (board) => boardQueue.get(norm(board)) || null;
const publicQueues = () => queues.map(({ id, name, boards, pods, type, layout, openNext, widgets, gauges, sla, scheduleCheck }) => ({ id, name, boards, pods: !!pods, type: type || 'tickets', layout: layout || 'list', openNext: openNext !== false, widgets: widgets || 'none', gauges: gauges || null, sla: sla !== false, scheduleCheck: !!scheduleCheck }));
// For the admin editor: every board, removed ones too.
const allQueues = () => queueConfig.queues.map((q) => ({ id: q.id, name: q.name, type: q.type || 'tickets', boards: q.boards || [], layout: q.layout || 'list' }));

const excludeStatuses = new Set(queueConfig.excludeStatuses.map(norm));
const excludeSummaries = new Set(queueConfig.excludeSummaries.map(norm));
const excludeIds = new Set(queueConfig.excludeTicketIds.map(Number));

// Same rules as the BrightGauge OPEN NEXT gauge (board check is done by the queue).
function isNextUp(t) {
  return !t.parentTicketId &&
    !t.closedFlag &&
    !excludeStatuses.has(norm(t.status?.name)) &&
    !excludeIds.has(Number(t.id)) &&
    !excludeSummaries.has(norm(t.summary));
}


module.exports = { podForCompany, podForMember, publicPods, queueById, queueForBoard, publicQueues, isNextUp, defaultQueueId, applyBoards, allQueues, LAYOUTS };

// Note templates shared by the whole team, saved in the database (table dispatchtemplates).
// Body text can use:
//   {client} {contact} {ticket} {summary} {me} {date} {time}   filled in automatically
//   [Field name]                                               a blank the tech fills in
const crypto = require('crypto');
const tables = require('./tables');

const TABLE = 'dispatchtemplates';
const MAX_BODY = 4000;
const NOTE_TYPES = ['internal', 'discussion', 'resolution'];

// Starter set, used until someone saves the first template.
const DEFAULTS = [
  { id: 'd-troubleshoot', name: 'Troubleshooting', noteType: 'internal', body: 'Issue reported: [Issue reported]\nSteps taken: [Steps taken]\nResult: [Result]\nNext step: [Next step]' },
  { id: 'd-followup', name: 'Follow Up with Client', noteType: 'discussion', body: 'Hi {contact},\n\nI’m following up on ticket #{ticket} ({summary}). [Question or update]\n\nPlease reply to this email or call our support line if you need anything.\n\nThanks,\n{me}' },
  { id: 'd-resolved', name: 'Resolved', noteType: 'resolution', body: 'Cause: [Cause]\nFix: [What fixed it]\nConfirmed with {contact} on {date}.' },
  { id: 'd-onsite', name: 'Onsite Visit', noteType: 'internal', body: 'Arrived: [Arrival time]\nWork done: [Work done]\nParts used: [Parts used, or none]\nFollow-up needed: [Yes/No and what]' },
  { id: 'd-escalate', name: 'Escalation Handoff', noteType: 'internal', body: 'Escalating #{ticket} for {client}.\nWhat I tried: [What I tried]\nWhat’s needed: [What’s needed]\nUrgency: [Urgency]' },
];

const memory = { list: null, teamDefault: null }; // local testing without a database

const clean = (t) => ({
  name: String(t.name || '').trim().slice(0, 60),
  noteType: NOTE_TYPES.includes(t.noteType) ? t.noteType : 'internal',
  body: String(t.body || '').replace(/\r\n/g, '\n').slice(0, MAX_BODY),
});
function validate(t) {
  const c = clean(t);
  if (!c.name) throw Object.assign(new Error('Give the template a name'), { status: 400 });
  if (!c.body.trim()) throw Object.assign(new Error('The template needs some text'), { status: 400 });
  return c;
}

// The team's default template (auto-fills the notes box for everyone who hasn't picked their own). Starts as none.
async function getTeamDefault(c) {
  if (!c) return memory.teamDefault;
  try { return (await c.getEntity('settings', 'default')).templateId || null; } catch { return null; }
}
async function setTeamDefault(id, who) {
  if (id != null && !/^[\w-]{1,80}$/.test(String(id))) throw Object.assign(new Error('Bad template id'), { status: 400 });
  const c = await tables.table(TABLE);
  if (id) {
    const all = (await list()).templates;
    if (!all.some((t) => t.id === id)) throw Object.assign(new Error('Template not found'), { status: 404 });
  }
  if (!c) { memory.teamDefault = id || null; return; }
  await c.upsertEntity({ partitionKey: 'settings', rowKey: 'default', templateId: id || '', updatedBy: who }, 'Replace');
}

async function list() {
  const c = await tables.table(TABLE);
  if (!c) return { templates: memory.list || DEFAULTS, teamDefault: memory.teamDefault, storage: tables.isConfigured() ? 'table' : 'memory', defaults: !memory.list };
  const rows = [];
  for await (const e of c.listEntities({ queryOptions: { filter: "PartitionKey eq 'shared'" } })) {
    rows.push({ id: e.rowKey, name: e.name, noteType: e.noteType, body: e.body, updatedBy: e.updatedBy, updatedAt: e.timestamp });
  }
  const teamDefault = await getTeamDefault(c);
  if (!rows.length) return { templates: DEFAULTS, teamDefault, storage: 'table', defaults: true };
  return { templates: rows.sort((a, b) => a.name.localeCompare(b.name)), teamDefault, storage: 'table', defaults: false };
}

// The first save copies the starter set in, so editing a starter template keeps the others.
async function materialize(c, who) {
  const cur = await list();
  if (!cur.defaults) return;
  if (!c) { memory.list = DEFAULTS.map((t) => ({ ...t })); return; }
  for (const t of DEFAULTS) await c.upsertEntity({ partitionKey: 'shared', rowKey: t.id, ...clean(t), updatedBy: who }, 'Replace');
}

async function save(id, input, who) {
  const t = validate(input);
  const c = await tables.table(TABLE);
  await materialize(c, who);
  const rowKey = id || `t-${crypto.randomUUID()}`;
  if (!/^[\w-]{1,80}$/.test(rowKey)) throw Object.assign(new Error('Bad template id'), { status: 400 });
  if (!c) {
    const i = memory.list.findIndex((x) => x.id === rowKey);
    const row = { id: rowKey, ...t, updatedBy: who, updatedAt: new Date().toISOString() };
    if (id && i < 0) throw Object.assign(new Error('Template not found'), { status: 404 });
    if (i >= 0) memory.list[i] = row; else memory.list.push(row);
    return row;
  }
  if (id) { try { await c.getEntity('shared', rowKey); } catch { throw Object.assign(new Error('Template not found'), { status: 404 }); } }
  await c.upsertEntity({ partitionKey: 'shared', rowKey, ...t, updatedBy: who }, 'Replace');
  return { id: rowKey, ...t, updatedBy: who };
}

async function remove(id, who) {
  if (!/^[\w-]{1,80}$/.test(String(id))) throw Object.assign(new Error('Bad template id'), { status: 400 });
  const c = await tables.table(TABLE);
  await materialize(c, who);
  if ((await getTeamDefault(c)) === id) await setTeamDefault(null, who);
  if (!c) { memory.list = memory.list.filter((x) => x.id !== id); return; }
  await c.deleteEntity('shared', id).catch((e) => { if (e.statusCode !== 404) throw e; });
}

module.exports = { list, save, remove, setTeamDefault, NOTE_TYPES };

// Note templates (shared by the team).
//   GET    /api/templates          everyone signed in
//   POST   /api/templates          add      { name, noteType, body }   (ConnectWise members)
//   PUT    /api/templates/{id}     edit     { name, noteType, body }
//   DELETE /api/templates/{id}     remove
//   PUT    /api/templates/default  { id | null } — the team's default template (null = none)
const { app } = require('@azure/functions');
const store = require('../lib/templatestore');
const tables = require('../lib/tables');
const { requireUser, requireTech } = require('../lib/guard');
const { authBypass } = require('../lib/auth');

const fail = (context, err) => { context.error(err); return { status: err.status || 502, jsonBody: { error: err.message } }; };
const editable = () => tables.isConfigured() || authBypass();

app.http('templates', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'templates',
  handler: async (request, context) => {
    if (request.method === 'GET') {
      const { error } = await requireUser(request);
      if (error) return error;
      try { return { jsonBody: { ...(await store.list()), editable: editable() } }; } catch (err) { return fail(context, err); }
    }
    const { user, error } = await requireTech(request);
    if (error) return error;
    if (!editable()) return { status: 503, jsonBody: { error: 'Connect the database (DISPATCH_DB) to save templates' } };
    try {
      const t = await store.save(null, await request.json().catch(() => ({})), user.userDetails);
      context.log(`Template "${t.name}" added by ${user.userDetails}`);
      return { status: 201, jsonBody: t };
    } catch (err) { return fail(context, err); }
  },
});

app.http('templateItem', {
  methods: ['PUT', 'DELETE'], authLevel: 'anonymous', route: 'templates/{id}',
  handler: async (request, context) => {
    const { user, error } = await requireTech(request);
    if (error) return error;
    if (!editable()) return { status: 503, jsonBody: { error: 'Connect the database (DISPATCH_DB) to save templates' } };
    const id = request.params.id;
    try {
      if (id === 'default') {
        if (request.method !== 'PUT') return { status: 405, jsonBody: { error: 'Use PUT' } };
        const body = await request.json().catch(() => ({}));
        await store.setTeamDefault(body.id || null, user.userDetails);
        context.log(`Team default template set to ${body.id || 'none'} by ${user.userDetails}`);
        return { jsonBody: { ok: true, teamDefault: body.id || null } };
      }
      if (request.method === 'DELETE') {
        await store.remove(id, user.userDetails);
        context.log(`Template ${id} removed by ${user.userDetails}`);
        return { jsonBody: { ok: true } };
      }
      const t = await store.save(id, await request.json().catch(() => ({})), user.userDetails);
      context.log(`Template "${t.name}" edited by ${user.userDetails}`);
      return { jsonBody: t };
    } catch (err) { return fail(context, err); }
  },
});

// The invited person's side of an invitation. Pending invitees can reach these (requireSignedIn),
// nothing else.
//   GET  /api/invite/{token}           what the link is for; changes nothing (opening or previewing it)
//   POST /api/invite/{token}/confirm   Confirm Access, signed in with the invited Microsoft account
const { app } = require('@azure/functions');
const users = require('../lib/users');
const { requireSignedIn } = require('../lib/guard');
const audit = require('../lib/audit');

const fail = (err) => ({ status: err.status || 502, jsonBody: { error: err.message, code: err.code || null } });

app.http('invitePreview', {
  methods: ['GET'], authLevel: 'anonymous', route: 'invite/{token}',
  handler: async (request) => {
    const { user, error } = requireSignedIn(request);
    if (error) return error;
    try { return { jsonBody: { ...(await users.previewInvite(request.params.token, user.userDetails)), signedInAs: user.userDetails } }; } catch (err) { return fail(err); }
  },
});

app.http('inviteConfirm', {
  methods: ['POST'], authLevel: 'anonymous', route: 'invite/{token}/confirm',
  handler: async (request, context) => {
    const { user, error } = requireSignedIn(request);
    if (error) return error;
    try {
      const u = await users.confirmInvite(request.params.token, user.userDetails);
      context.log(`Invitation confirmed: ${u.email}`);
      await audit.record(context, { user: u.email, op: 'invite.confirm', outcome: 'ok' });
      return { jsonBody: { ok: true, user: u } };
    } catch (err) { return fail(err); }
  },
});

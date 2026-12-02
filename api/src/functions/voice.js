// Clean up dictated note text (punctuation, capitals, spelling) with Claude.
//   POST /api/polish { text }  ->  { text, by: 'claude' }  or  { text: null } when Claude isn't set up
// The browser does its own simple cleanup when this returns null or fails.
const { app } = require('@azure/functions');
const claude = require('../lib/claude');
const { requireUser } = require('../lib/guard');

// Each cleanup is a paid Claude call: at most 40 a minute per person (the browser cleans up locally past that).
const recent = new Map(); // email -> [timestamps]
function overLimit(email) {
  const now = Date.now(), list = (recent.get(email) || []).filter((t) => now - t < 60000);
  list.push(now); recent.set(email, list);
  if (recent.size > 500) for (const [k, v] of recent) if (!v.some((t) => now - t < 60000)) recent.delete(k);
  return list.length > 40;
}

app.http('polish', {
  methods: ['POST'], authLevel: 'anonymous', route: 'polish',
  handler: async (request, context) => {
    const { user, error } = await requireUser(request);
    if (error) return error;
    if (overLimit(String(user.userDetails).toLowerCase())) return { jsonBody: { text: null, limited: true } };
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '');
    if (!text.trim()) return { jsonBody: { text: '' } };
    if (text.length > 6000) return { status: 400, jsonBody: { error: 'Too much text to clean up at once' } };
    try {
      const out = await claude.polish(text);
      return { jsonBody: out ? { text: out, by: 'claude' } : { text: null } };
    } catch (err) { context.warn(`polish: ${err.message}`); return { jsonBody: { text: null } }; }
  },
});

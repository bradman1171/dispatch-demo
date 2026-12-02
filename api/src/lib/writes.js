// Production write controls. Every change to ConnectWise belongs to one workflow ("feature"),
// and each workflow is switched on separately.
//
//   ALLOW_TICKET_UPDATES  master switch for ConnectWise writes. Live mode: writes happen ONLY when it
//                         is exactly "true" (unset = read-only). Sample mode (ConnectWise not
//                         connected): demo writes go to memory unless it is "false".
//   WRITE_FEATURES        live mode: comma-separated workflows that may write, or "all".
//                         Unset = none (read-only) even when ALLOW_TICKET_UPDATES=true.
//
// Dispatch-only changes (presence, check-ins, approvers, Hudu links, templates, preferences) don't
// touch ConnectWise and aren't controlled here; they still need a signed-in Technician.
const cw = require('./connectwise');

const FEATURES = {
  notes: 'Add notes',
  time: 'Time entries (tickets and internal time)',
  status: 'Change ticket status',
  details: 'Change ticket priority and board',
  assign: 'Assign / remove technicians (incl. Start next)',
  schedule: 'Schedule and move calendar entries',
  tickets: 'Create tickets',
  contacts: 'Change the ticket contact',
  files: 'Attach files and photos',
  incidents: 'Create tickets from incidents',
};

function listed() {
  const raw = String(process.env.WRITE_FEATURES || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  return raw.includes('all') ? Object.keys(FEATURES) : raw.filter((f) => FEATURES[f]);
}

function enabledFeatures() {
  if (!cw.isConfigured()) return process.env.ALLOW_TICKET_UPDATES === 'false' ? [] : Object.keys(FEATURES);
  if (process.env.ALLOW_TICKET_UPDATES !== 'true') return [];
  return listed();
}
const allowed = (feature) => enabledFeatures().includes(feature);
const anyAllowed = () => enabledFeatures().length > 0;
function why(feature) {
  if (cw.isConfigured() && process.env.ALLOW_TICKET_UPDATES !== 'true') return 'ConnectWise updates are turned off (read-only until production checks are done)';
  if (!cw.isConfigured()) return 'Updates are turned off';
  return `“${FEATURES[feature] || feature}” is turned off for now`;
}

module.exports = { FEATURES, enabledFeatures, allowed, anyAllowed, why };

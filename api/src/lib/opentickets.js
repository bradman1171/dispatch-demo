// Loads open tickets with ConnectWise's own SLA calculation.
// /service/tickets/calculateSla takes the same conditions/fields/paging as
// /service/tickets but fills in the current SLA goals. If it isn't available
// (older ConnectWise or missing permission) we fall back to /service/tickets and
// estimate the resolution goal.
const cw = require('./connectwise');
const { addResolveBy } = require('./sla');
const scope = require('./boardscope');

const FIELDS = [
  'id', 'summary', 'board', 'status', 'priority', 'company', 'contactName', 'owner',
  'resources', 'dateEntered', 'isInSla', '_info/lastUpdated', 'parentTicketId',
  'sla', 'slaStatus', 'minutesWaiting', 'closedFlag',
  'dateResponded', 'dateResplan', 'dateResolved',
  'respondByGoalUTC', 'resplanGoalUTC', 'resolutionGoalUTC',
  'requiredDate', 'subType', 'actualHours',
].join(',');

let calcAvailable = true; // flips off after a failure so we don't retry every refresh
let calcRetryAt = 0;

// Private boards are kept out of the query and filtered again from the rows (fail closed).
async function loadOpen(conditions, maxPages = 20) {
  conditions += scope.excludeCondition();
  let rows = null;
  if (calcAvailable || Date.now() > calcRetryAt) {
    try {
      rows = await cw.getAll('/service/tickets/calculateSla', { conditions, fields: FIELDS }, maxPages);
      calcAvailable = true;
    } catch (err) {
      calcAvailable = false;
      calcRetryAt = Date.now() + 30 * 60 * 1000;
      console.warn(`calculateSla unavailable, estimating SLA instead: ${err.message}`);
    }
  }
  if (!rows) rows = await cw.getAll('/service/tickets', { conditions, fields: FIELDS }, maxPages);
  rows = scope.filterTickets(rows);
  await addResolveBy(rows);
  return rows;
}

module.exports = { loadOpen, FIELDS };

// Fake ConnectWise data so the whole site works before API keys are added.
// Kept in memory, so notes/status changes made in sample mode last until
// the function app restarts. Company names come from the pods config.

const pods = require('../config/pods.json');

const BOARDS = [
  { id: 1, name: 'Helpdesk' }, { id: 2, name: 'Tolland (Help Desk)' },
  { id: 3, name: 'Senior Help Desk' }, { id: 4, name: 'Tier 2 Reactive' },
  { id: 5, name: 'Onsite' },
];
const STATUSES = [
  { id: 10, name: 'New Ticket' },
  { id: 11, name: 'Follow Up (Waiting 24 Hours)' },
  { id: 12, name: 'Follow Up (Waiting 2 Days)' },
  { id: 13, name: 'In Progress' },
  { id: 14, name: 'Needs Follow-Up - Previously Waiting' },
  { id: 15, name: 'Waiting Client Response - 24 Hours (Email)' },
  { id: 16, name: 'Scheduled (Due Date on Calendar)' },
  { id: 18, name: 'Resolved', closed: true },
  { id: 17, name: '>Closed', closed: true },
  { id: 19, name: '>Closed Resolved', closed: true },
];
const STATUS_WEIGHTS = [10, 10, 10, 11, 12, 13, 13, 14, 14, 15, 15, 16];
const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const MEMBERS = [['dblackholt', 'Della Blackholt'], ['hralcrest', 'Hayden Ralcrest'], ['vverton', 'Vera Verton'], ['zpreswood', 'Zeke Preswood'], ['ukinridge', 'Ursula Kinridge'], ['anorton', 'Aurora Norton'], ['fgrimton', 'Valentina Grimton']];
const TECHS = ['dblackholt', 'vverton', 'zpreswood', 'ukinridge', 'anorton', 'fgrimton', 'hralcrest', null];
const PRIORITIES = [
  { id: 2, name: 'Priority 2 - (1 hr)', hours: 4 },
  { id: 3, name: 'Priority 3 - (4 hrs)', hours: 8 },
  { id: 4, name: 'Priority 4 - ( 24 hours)', hours: 24 },
  { id: 4, name: 'Priority 4 - ( 24 hours)', hours: 24 },
];
const COMPANIES = [...Object.keys(pods.clients).slice(0, 40), 'Acme'];
const CONTACTS = ['Lila Whitdale', 'Kaia Belings', 'Celeste Halwood', 'Petra Waldmont', 'Felix Langdale', 'Zinnia Corbrook'];
const ONSITE_SUMMARIES = ['Onsite: install new printer', 'Onsite: workstation setup for new hire', 'Onsite: replace switch in server closet', 'Onsite: conference room display not working', 'Onsite: run network cable to new desk', 'Onsite: swap failed UPS battery', 'Onsite: office move, reconnect PCs', 'Onsite: replace access point'];
const SUMMARIES = ['Outlook not syncing', 'New user setup', 'Printer offline', 'VPN drops every hour', 'Laptop replacement', 'Backup job failed', 'MFA reset', 'Firewall firmware update', 'Shared mailbox access', 'Scanner not working', 'DMARC and DKIM setup', 'Teams microphone issue'];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}


// A made-up note history so the ticket panel can be seen with short and long histories:
// 1 to 24 notes, mixing client emails, internal notes, time entries and next steps.
const NOTE_COUNTS = [1, 2, 3, 4, 6, 8, 11, 15, 24, 2, 5, 3];
const CLIENT_LINES = [
  'Hi, this is still happening this morning. Can someone call me when you get a chance?',
  'Thanks for the quick reply. I restarted like you asked and it seems to be working for now.',
  'It came back after lunch. Same error as before.\n\nScreenshot attached.',
  'I will be out of the office tomorrow, Jordan can let you in if you need to come by.',
  'Just checking in on this one. The whole front desk is waiting on it.',
  'That fixed it, thank you so much!',
];
const TECH_LINES = [
  'Called the user and remoted in. Cleared the cached credentials and rebuilt the Outlook profile.',
  'Checked the event logs. Seeing repeated 0x80070005 errors at 9:12 and 9:40. Looks like a permissions issue on the profile folder.',
  'Left a voicemail and sent an email asking for a good time to connect.',
  'Updated the driver to the current version from the vendor site and rebooted. Test page printed fine.',
  'Confirmed the backup job ran overnight with no warnings. Watching one more night before closing.',
  'Worked with the vendor on the phone (case 0041887). They are pushing a firmware fix next week.',
  'Reset MFA in Entra and walked the user through registering the Authenticator app again.',
  'Long one: went through the firewall rules with the client.\n- Removed 3 stale port forwards\n- Moved the guest Wi-Fi to its own VLAN\n- Turned on geo-blocking for inbound VPN\n\nEverything tested OK from inside and outside the office. Will check the logs again tomorrow to make sure nothing legitimate is being blocked.',
];
const INTERNAL_LINES = [
  'Internal: client is on the older agreement, this is billable.',
  'Internal: same issue as the ticket from last month, may need a hardware replacement.',
  'Internal: asked Della to look at this before we escalate to the vendor.',
];
const NEXT_LINES = [
  'Call the user tomorrow morning to confirm it is still working.',
  'Wait for the vendor firmware, then schedule an onsite to apply it.',
  'Check the backup report again tomorrow and close if clean.',
  'Order a replacement drive and book time to swap it.',
];
// Issue-specific note scripts (sample mode), so each ticket's history reads like that problem.
// open = the client's first email; client/tech/next = later notes. Tickets without a script use the
// general lines above.
const ISSUES = {
  'Outlook not syncing': { open: 'Outlook has been stuck on "Updating Inbox" since this morning. Webmail works fine but Outlook on my desk computer shows nothing new since 7:40.',
    client: ['Still not getting new mail in Outlook. My phone has everything.', 'It synced for a few minutes after the restart and then stopped again.', 'It looks good now, the folders are all caught up. Thank you!'],
    tech: ['Remoted in. Outlook in Cached Exchange Mode with a 38 GB OST; sync stuck on the Inbox. Closed Outlook, renamed the OST and let it rebuild.', 'OST rebuild finished. Sent a test message from webmail, arrived in Outlook in under a minute.', 'Checked the mailbox in Exchange admin: 96% of quota. Archived mail older than 2 years to the online archive to bring it under 70%.'],
    next: ['Call the user tomorrow morning to confirm Outlook is still syncing.', 'Watch the mailbox size; if it passes 90% again, talk to the client about a bigger license.'] },
  'New user setup': { open: 'We have a new hire starting Monday in accounting. Please set up an email account, a laptop, and access to the shared drives the rest of accounting has.',
    client: ['Their name is Taylor Brooks, title Staff Accountant, reporting to me.', 'Taylor will also need access to QuickBooks and the scanner at the front desk.', 'Taylor got logged in this morning, everything looks good.'],
    tech: ['Created the Microsoft 365 account, assigned Business Premium, added to the Accounting and All Staff groups.', 'Imaged the spare Latitude 5440 (asset 1182) from the standard image, joined to Entra ID, enrolled in Intune.', 'Mapped the Accounting and Scans shares, installed QuickBooks and added the user to the license.'],
    next: ['Deliver the laptop Friday and walk Taylor through MFA setup Monday at 8.', 'Confirm QuickBooks opens the company file once Taylor is logged in.'] },
  'Printer offline': { open: 'The upstairs HP printer says Offline on everyone’s computer. Nobody on the second floor can print.',
    client: ['The printer screen itself says Ready.', 'Printing works again. Thanks!'],
    tech: ['Printer had picked up a new DHCP address (.143 instead of the reserved .40) after a power outage. Set the reservation back on the firewall and power-cycled the printer.', 'Print queue on the server had 12 stuck jobs. Cleared the queue and restarted the spooler. Test page printed from two workstations.', 'Updated the HP Universal driver on the print server to the current version.'],
    next: ['Check with the front desk tomorrow that the second floor can still print.', 'Set a static IP on the printer itself so it can’t drift again.'] },
  'VPN drops every hour': { open: 'My VPN disconnects about every hour when I work from home and I have to log back in. It is really disruptive during calls.',
    client: ['It dropped again at 10:05 and 11:04.', 'No drops all day yesterday!'],
    tech: ['Firewall logs show the user’s sessions ending at exactly 60 minutes: the SSL VPN idle/session timeout was set to 3600 seconds on this user’s group.', 'Raised the session timeout to 8 hours on the Remote Staff group to match policy. Rekey interval left at default.', 'Updated FortiClient on the user’s laptop from 7.0.7 to 7.2.4.'],
    next: ['Ask the user Thursday whether the VPN stayed connected all day.', 'If it still drops, collect FortiClient logs while it happens.'] },
  'Laptop replacement': { open: 'My laptop battery only lasts about 20 minutes now and the hinge is cracked. Can we get a replacement?',
    client: ['Wednesday afternoon works for the swap.', 'New laptop is great, everything is there.'],
    tech: ['Laptop is 5 years old and out of warranty. Quoted a Latitude 5450 to the office manager; approved.', 'New laptop enrolled in Intune, OneDrive Known Folder Move confirmed on the old one so files come across.', 'Swapped laptops with the user, moved browser bookmarks and the printer. Old laptop tagged for wipe and recycling.'],
    next: ['Wipe the old laptop and send it to recycling with the certificate.', 'Follow up next week to make sure nothing is missing from the old laptop.'] },
  'Backup job failed': { open: 'Automated alert: Backup job "FS01 nightly" finished with status Failed. Error: snapshot creation timed out.',
    client: [],
    tech: ['VSS writers on FS01: the SQL writer is in a failed state. Restarted the SQL VSS Writer service; all writers now Stable.', 'Ran the job manually: completed in 41 minutes, 0 errors, 1 warning (one file in use).', 'Checked the last 14 nights: this is the second failure this month, both on Sundays when the Windows updates install.'],
    next: ['Check the backup report again tomorrow and close if clean.', 'Move the backup window so it doesn’t overlap Sunday patching.'] },
  'MFA reset': { open: 'I got a new phone and now I can’t sign in to email because the Authenticator app is gone.',
    client: ['I’m at my desk now if you want to call.', 'All set, I can sign in again.'],
    tech: ['Verified the user by calling back their number on file. Revoked sessions and required re-registration of MFA in Entra ID.', 'Walked the user through adding the account to Microsoft Authenticator on the new phone; test sign-in approved.', 'Reminded the user to set up a backup method (SMS) so this is easier next time.'],
    next: ['Confirm the old phone is wiped and removed from the user’s registered devices.'] },
  'Firewall firmware update': { open: 'Scheduled maintenance: FortiGate 60F at the main office is two firmware versions behind and affected by a published vulnerability.',
    client: ['After 6 PM on Thursday is fine for the reboot.'],
    tech: ['Backed up the config and checked the upgrade path: 7.2.5 → 7.2.8 → 7.4.4.', 'Upgraded during the window. Downtime 7 minutes per step. VPN, guest Wi-Fi and port forwards tested OK afterwards.', 'Vendor case 0041887 opened about a logging bug in 7.4.4; workaround applied.'],
    next: ['Check the firewall logs tomorrow for any blocked traffic that used to be allowed.'] },
  'Shared mailbox access': { open: 'Can you give Jamie access to the billing@ shared mailbox? She is covering for Pat while Pat is out.',
    client: ['She needs to be able to send as billing@ too.', 'Jamie can see it now, thanks.'],
    tech: ['Added Full Access and Send As for Jamie on billing@ in Exchange admin. Auto-mapping on.', 'Mailbox appeared in Jamie’s Outlook after restart; test message sent as billing@ arrived with the right From address.'],
    next: ['Remove Jamie’s access when Pat is back (around the 15th).'] },
  'Scanner not working': { open: 'The scanner at the front desk gives an error when we scan to email.',
    client: ['The error says "SMTP authentication failed".', 'Scanning to email works again!'],
    tech: ['The scanner was using basic SMTP authentication, which Microsoft turned off for the tenant. Switched the scanner to scan-to-folder on FS01 and set up a direct send connector for the scanner’s static IP.', 'Test scans to email and to the Scans folder both arrived.'],
    next: ['Show the front desk where scans now land in the Scans folder.'] },
  'DMARC and DKIM setup': { open: 'Our customers say our invoices go to their spam folder. Our bank also told us to set up DMARC.',
    client: ['We also send newsletters through Mailchimp, if that matters.'],
    tech: ['Current SPF is missing Mailchimp and has two includes for old providers. Cleaned up the SPF record.', 'Turned on DKIM signing in Microsoft 365 and published both CNAMEs. Mailchimp domain authentication done too.', 'Published DMARC with p=none and reports to our monitoring mailbox to watch for a couple of weeks before enforcing.'],
    next: ['Review DMARC reports in two weeks, then move the policy to quarantine.'] },
  'Teams microphone issue': { open: 'People can’t hear me on Teams calls, but my microphone works in other apps.',
    client: ['I use the Jabra headset that came with the computer.', 'They can hear me now. Thanks!'],
    tech: ['Teams was set to the laptop’s built-in mic array, which Windows privacy settings had blocked for desktop apps. Allowed microphone access and set Teams to the Jabra headset.', 'Updated Jabra Direct and the headset firmware. Test call recorded clearly.'],
    next: ['Check in after the user’s next customer call.'] },
  'Onsite: install new printer': { open: 'The new Canon copier is arriving Tuesday. Can someone come set it up on everyone’s computers?',
    client: ['The delivery guys put it in the break room for now.'],
    tech: ['On site. Set the copier to the reserved IP .45, added it to the print server with the Canon UFR II driver and deployed it by group policy.', 'Set up scan-to-folder for the front desk and printed a test from each workstation in the office.'],
    next: ['Remove the old printer from the print server next week once nobody uses it.'] },
  'Onsite: workstation setup for new hire': { open: 'New hire starts Monday at the branch office and needs a desk set up: computer, two monitors and a phone.',
    client: ['Desk 14 by the window.'],
    tech: ['Set up the OptiPlex, docking station and two 24" monitors at desk 14, patched the wall jack to the switch.', 'Polycom phone registered to extension 214, test call OK.'],
    next: ['Meet the new hire Monday at 8 to get them signed in and set up MFA.'] },
  'Onsite: replace switch in server closet': { open: 'Several people lost network this morning; the switch in the server closet has amber lights.',
    client: ['Most of the office is back, accounting is still down.'],
    tech: ['Switch failed its power supply. Moved accounting’s 12 ports to the spare switch as a stopgap.', 'Installed the replacement Aruba 2930F, restored the config from backup, re-patched and labeled every port. All VLANs tested.'],
    next: ['RMA the failed switch and update the closet diagram.'] },
  'Onsite: conference room display not working': { open: 'The TV in the big conference room says No Signal when we plug in a laptop.',
    client: ['We have a board meeting there Thursday at 10.'],
    tech: ['The HDMI wall plate cable was damaged inside the table box. Replaced the cable and the USB-C adapter.', 'Tested with a Windows laptop and a MacBook, sound and video OK. Left a spare adapter in the room.'],
    next: ['Check on the room before the Thursday board meeting.'] },
  'Onsite: run network cable to new desk': { open: 'We are adding a desk in the corner of the sales area and it needs a network port.',
    client: ['Anytime after 3 PM is quiet here.'],
    tech: ['Ran a Cat6 drop from the patch panel (port 37) to the new desk, terminated and tested to spec. Labeled both ends.', 'Patched to the switch on the Staff VLAN; DHCP and internet tested from a laptop.'],
    next: ['Update the patch panel map with port 37.'] },
  'Onsite: swap failed UPS battery': { open: 'The battery backup in the server closet has been beeping since the weekend.',
    client: ['It is the black APC unit on the floor.'],
    tech: ['APC SMT1500 reported a failed battery self-test. Hot-swapped the RBC7 battery; self-test passed.', 'Runtime now 23 minutes at current load. Updated the battery install date in the unit.'],
    next: ['Recycle the old battery and add a reminder to replace the next one in 3 years.'] },
  'Onsite: office move, reconnect PCs': { open: 'We are moving three people to the second floor on Friday. Please reconnect their computers and phones afterwards.',
    client: ['The movers will be done by noon.'],
    tech: ['Reconnected three workstations and phones on the second floor; activated the wall jacks on the switch.', 'Updated phone locations for 911 and tested each extension.'],
    next: ['Confirm with the office manager Monday that everyone is working at their new desks.'] },
  'Onsite: replace access point': { open: 'Wi-Fi in the warehouse keeps dropping since last week.',
    client: ['It is worst near the loading dock.'],
    tech: ['The warehouse access point was overheating and rebooting. Replaced it with a new Aruba AP-505 and moved it out of the direct sun.', 'Walked the warehouse with a Wi-Fi analyzer: -60 dBm or better everywhere including the dock.'],
    next: ['Check the controller in a week for any more AP reboots.'] },
};
function sampleNotes(i, entered, now, tech, contact, r, summary) {
  const S = ISSUES[summary] || {};
  const clientLines = S.client?.length ? S.client : CLIENT_LINES, techLines = S.tech?.length ? S.tech : TECH_LINES, nextLines = S.next?.length ? S.next : NEXT_LINES;
  const n = NOTE_COUNTS[i % NOTE_COUNTS.length];
  const who = tech || 'zpreswood';
  const span = Math.max(now - entered, 3600000);
  const notes = [{ id: 1, text: `Ticket created from email.\n\n${contact}: ${S.open || 'The issue started this morning and I can’t get any work done. Please help.'}`, contact: { name: contact }, discussion: true, created: new Date(entered).toISOString() }];
  for (let k = 1; k < n; k++) {
    const at = entered + span * (k / n) * (0.85 + r() * 0.1);
    const kind = k % 5;
    const id = k + 1;
    if (kind === 1 || kind === 4 && r() < 0.5) notes.push({ id, text: clientLines[(i + k) % clientLines.length], contact: { name: contact }, discussion: true, created: new Date(at).toISOString() });
    else if (kind === 3) notes.push({ id, text: INTERNAL_LINES[(i + k) % INTERNAL_LINES.length], member: { identifier: who }, internal: true, created: new Date(at).toISOString() });
    else {
      const mins = [15, 30, 45, 60, 90][(i + k) % 5];
      const text = techLines[(i + k) % techLines.length] + (k % 2 === 0 ? `\n\nNext steps: ${nextLines[(i + k) % nextLines.length]}` : '');
      notes.push({ id, text, member: { identifier: who }, discussion: true,
        timeStart: new Date(at).toISOString(), timeEnd: new Date(at + mins * 60000).toISOString(), hours: mins / 60,
        workType: k % 3 ? 'Remote Support' : 'Onsite', created: new Date(at).toISOString() });
    }
  }
  return notes;
}

let store = null;

function build(now) {
  const r = rng(20261122);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const tickets = [];
  for (let i = 0; i < 160; i++) {
    const ageDays = Math.pow(r(), 2.4) * 30;
    const board = BOARDS[[0, 0, 4, 1, 0, 2, 0, 3, 4, 2, 1, 3, 0, 4][i % 14]];
    const picked = pick(TECHS);
    // Della also has a handful of Client Engineers (Tier 2) tickets, so My day has something to schedule.
    const tech = i % 11 === 0 || (board.id === 4 && i % 3 === 0) ? 'dblackholt' : picked;
    const entered = now - ageDays * 86400000;
    const priority = pick(PRIORITIES);
    const statusId = pick(STATUS_WEIGHTS);
    const status = STATUSES.find((s) => s.id === statusId);
    // Due time spread like the real queue: a few past due, most due within a day or two.
    const due = now + (Math.pow(r(), 1.6) * 2600 - (r() < 0.06 ? 240 : 30)) * 60000;
    tickets.push({
      id: 449000 + i * 13,
      summary: board.name === 'Onsite' ? pick(ONSITE_SUMMARIES) : pick(SUMMARIES),
      board: { ...board },
      status: { id: status.id, name: status.name },
      priority: { id: priority.id, name: priority.name },
      company: { name: pick(COMPANIES) },
      contactName: pick(CONTACTS),
      owner: tech ? { identifier: tech } : null,
      resources: tech || '',
      parentTicketId: i % 29 === 0 ? 448000 : null,
      dateEntered: new Date(entered).toISOString(),
      _info: { lastUpdated: new Date(entered + r() * (now - entered)).toISOString() },
      // ConnectWise-style SLA goals (what /service/tickets/calculateSla returns)
      respondByGoalUTC: new Date(entered + priority.hours * 0.25 * 3600000).toISOString(),
      resplanGoalUTC: new Date(entered + priority.hours * 0.5 * 3600000).toISOString(),
      resolutionGoalUTC: new Date(due).toISOString(),
      // Older tickets have already been responded to and planned, like real ones.
      dateResponded: (now - entered > 2 * 3600000 || r() < 0.6) ? new Date(entered + 600000).toISOString() : null,
      dateResplan: (now - entered > 86400000 || r() < 0.4) ? new Date(entered + 1800000).toISOString() : null,
      slaStatus: /^waiting/i.test(status.name) ? 'Waiting' : '',
      isInSla: due > now,
      closedFlag: false,
      team: { name: ['Birch Harbor', 'Ironwood', 'Sage Flats'][i % 3] },
      location: { name: i % 5 === 0 ? 'On-Site' : 'Remote' },
      // About half of assigned tickets are on someone's calendar (a future dated entry), like real ones.
      schedule: tech ? [{ id: i + 1, member: { identifier: tech, name: (MEMBERS.find((m) => m[0] === tech) || [tech, tech])[1] },
        ...(i % 5 < 3 ? { dateStart: new Date(dayStart(now + (i % 4) * 86400000) + (8 + (i % 9)) * 3600000).toISOString(), dateEnd: new Date(dayStart(now + (i % 4) * 86400000) + (9 + (i % 9) + (i % 3 === 0 ? 1 : 0)) * 3600000).toISOString() }
          // some were on the calendar a few days ago and never got done (Client Engineers › Past scheduled)
          : i % 5 === 3 ? { dateStart: new Date(dayStart(now - (1 + (i % 4)) * 86400000) + (9 + (i % 6)) * 3600000).toISOString(), dateEnd: new Date(dayStart(now - (1 + (i % 4)) * 86400000) + (10 + (i % 6)) * 3600000).toISOString() }
          : { dateStart: null, dateEnd: null }) }] : [],
      notes: null,
    });
    { const t = tickets[tickets.length - 1]; t.notes = sampleNotes(i, entered, now, tech, pick(CONTACTS), r, t.summary); }
  }
  const closedToday = Array.from({ length: 22 }, (_, i) => ({ id: 447000 + i, board: BOARDS[i % 4], isInSla: i % 7 !== 3 }));
  const closers = ['dblackholt', 'hralcrest', 'vverton', 'zpreswood', 'ukinridge', 'anorton', 'fgrimton', 'vverton', 'ukinridge', 'vverton', 'hralcrest', 'zAdmin'];
  const closedWeek = Array.from({ length: 64 }, (_, i) => ({ id: 446000 + i, board: BOARDS[i % 2], closedBy: closers[Math.floor(r() * closers.length)] }));
  return { tickets, closedToday, closedWeek };
}

function db() {
  if (!store) store = build(Date.now());
  return store;
}

// Tickets on the given boards (a queue's boards).
function snapshot(boards) {
  const s = db();
  const scope = require('./boardscope');
  boards = scope.filterBoardNames(boards);
  const now = Date.now();
  const names = new Set(boards);
  const f = (arr) => arr.filter((t) => names.has(t.board?.name));
  const open = f(s.tickets.filter((t) => !t.closedFlag));
  return {
    open,
    createdToday: open.filter((t) => now - new Date(t.dateEntered) < 8 * 3600000),
    closedToday: f([...s.closedToday, ...s.tickets.filter((t) => t.closedFlag)]),
    closedThisWeek: f([...s.closedWeek, ...s.tickets.filter((t) => t.closedFlag).map((t) => ({ ...t, closedBy: t.closedBy || t.owner?.identifier }))]),
  };
}

function find(id) {
  const t = db().tickets.find((x) => x.id === Number(id)) || closedTickets().find((x) => x.id === Number(id));
  return t && require('./boardscope').visible(t) ? t : null; // private boards: not found
}

const all = () => require('./boardscope').filterTickets(db().tickets);
// Closed tickets for search (sample mode): older versions of the usual issues, closed in the last few weeks.
let closedStore = null;
function closedTickets() {
  if (closedStore) return closedStore;
  const now = Date.now();
  closedStore = Array.from({ length: 40 }, (_, i) => {
    const entered = now - (3 + i) * 86400000 - (i % 7) * 3600000;
    const base = db().tickets[(i * 3) % db().tickets.length];
    return {
      ...base, schedule: [], isInSla: true,
      id: 445000 + i * 7, summary: SUMMARIES[(i * 5) % SUMMARIES.length], board: { name: BOARDS[i % 4].name || BOARDS[i % 4] },
      status: { name: i % 3 ? 'Resolved' : '>Closed' }, company: { name: COMPANIES[(i * 3) % COMPANIES.length] },
      contactName: CONTACTS[(i * 7) % CONTACTS.length], closedFlag: true, dateEntered: new Date(entered).toISOString(),
      _info: { lastUpdated: new Date(entered + 86400000).toISOString() },
      notes: [...(base.notes || []).slice(0, 2), { ...(base.notes?.[0] || {}), id: 900000 + i, text: 'Fixed and confirmed with the user. Closing.', resolutionFlag: true, internalAnalysisFlag: false, detailDescriptionFlag: true, dateCreated: new Date(entered + 86400000).toISOString() }],
    };
  });
  return closedStore;
}

// Quick create (sample mode): companies, contacts and new tickets kept in memory.
const companies = () => COMPANIES.map((name, i) => ({ id: 1000 + i, name }));
const contactsFor = (companyId) => CONTACTS.map((name, i) => ({ id: companyId * 10 + i, name, email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com` }));
const priorities = () => [...new Map(PRIORITIES.map((p) => [p.id, { id: p.id, name: p.name }])).values()];
function create({ summary, companyName, contactName, board, priorityId, description, owner }) {
  const now = Date.now();
  const s = db();
  const id = Math.max(...s.tickets.map((t) => t.id)) + 1;
  const pr = PRIORITIES.find((p) => p.id === priorityId) || PRIORITIES[1];
  const t = {
    id, summary, board: { ...board }, status: { id: 10, name: 'New Ticket' }, priority: { id: pr.id, name: pr.name },
    company: { name: companyName }, contactName: contactName || '', owner: owner ? { identifier: owner } : null, resources: owner || '',
    parentTicketId: null, dateEntered: new Date(now).toISOString(), _info: { lastUpdated: new Date(now).toISOString() },
    respondByGoalUTC: new Date(now + pr.hours * 900000).toISOString(), resplanGoalUTC: new Date(now + pr.hours * 1800000).toISOString(),
    resolutionGoalUTC: new Date(now + pr.hours * 3600000).toISOString(), dateResponded: null, dateResplan: null, slaStatus: '', isInSla: true,
    closedFlag: false, team: { name: 'Birch Harbor' }, location: { name: 'Remote' }, schedule: [], initialDescription: description || '',
    notes: description ? [{ id: 1, text: description, member: null, discussion: true, created: new Date(now).toISOString() }] : [],
  };
  s.tickets.push(t);
  return t;
}

module.exports = { BOARDS, STATUSES, MEMBERS, snapshot, find, all, closedTickets, companies, contactsFor, priorities, create };

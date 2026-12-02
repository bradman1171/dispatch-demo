// Sample incident notices so the Incident Response tab works before API keys are added.
const pods = require('../config/pods.json');

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const CLIENTS = Object.keys(pods.clients);
const BP = [
  ['Suspicious sign-in from new country', 'jdoe'], ['Ransomware behavior blocked', 'FRONTDESK-01'],
  ['Unusual PowerShell activity', 'ACCT-LAPTOP-3'], ['Impossible travel', 'mwilson'],
  ['Malicious inbox rule created', 'kchan'], ['Credential dumping attempt', 'SERVER-DC01'],
];
const BC = [
  ['Invoice #48213 past due', 'billing@quickpay-invoices.co', 'User-Reported'],
  ['Your mailbox is almost full', 'IT Support <it@mail-helpdesk.net>', 'Insights-Automated'],
  ['DocuSign: Please review and sign', 'docusign@secure-docs.info', 'User-Reported'],
  ['Urgent wire transfer', 'CEO <ceo.office@gmail.com>', 'Incident'],
];

function sampleIncidents(source, now = Date.now()) {
  const r = rng(source === 'Blackpoint' ? 11 : 23);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const n = source === 'Blackpoint' ? 7 : 5;
  return Array.from({ length: n }, (_, i) => {
    const created = new Date(now - Math.pow(r(), 1.8) * 6 * 86400000).toISOString();
    if (source === 'Blackpoint') {
      const [title, who] = pick(BP);
      const alerts = 1 + Math.floor(r() * 6);
      const client = pick(CLIENTS);
      return { source, id: `bp-sample-${i}`, tenantId: `bp-t-${client.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, client, title, detail: `${who} · ${alerts} alert${alerts === 1 ? '' : 's'} · MDR`, status: 'Open', created, updated: created };
    }
    const [subject, sender, how] = pick(BC);
    const users = 1 + Math.floor(r() * 30);
    return {
      source, id: `bc-sample-${i}`, client: CLIENTS[(i * 7) % CLIENTS.length], tenantId: `bc-t-${(i * 7) % CLIENTS.length}`, title: `Email: ${subject}`,
      detail: `From ${sender} · ${users} user${users === 1 ? '' : 's'} received it · ${how.replace(/-/g, ' ')}`,
      status: r() < 0.5 ? 'In Progress' : 'Continuous remediation', created, updated: created,
    };
  });
}

module.exports = { sampleIncidents };

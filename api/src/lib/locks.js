// One change at a time per ticket (within this API instance), so two saves from the same or
// different people can't interleave (e.g. Start next assigning while someone changes the status).
// Changes across instances are protected by the conflict checks in each workflow (expected status,
// "already taken by", readback after the write).
const chains = new Map();

async function withTicket(id, fn) {
  const key = String(id);
  const prev = chains.get(key) || Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  chains.set(key, chain);
  await prev;
  try { return await fn(); } finally {
    release();
    if (chains.get(key) === chain) chains.delete(key);
  }
}

module.exports = { withTicket };

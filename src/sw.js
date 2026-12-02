// Dispatch service worker (section 34): lets Dispatch open with no signal and show the offline queue
// and the tickets already on screen. Only the app's own files are kept; /api and sign-in are never
// cached. Versioned files (?v=) are kept until the version changes; the page itself is network-first.
const CACHE = 'dispatch-shell-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/.auth/') || url.pathname.startsWith('/invite')) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        // Only keep a real signed-in page (a redirect to sign-in is not the app).
        if (res.ok && !res.redirected && url.pathname === '/') (await caches.open(CACHE)).put('/', res.clone());
        return res;
      } catch { return (await caches.match('/')) || new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } }); }
    })());
    return;
  }
  if (/\.(js|css|woff2?|svg|png|ico|webmanifest)$/.test(url.pathname)) {
    e.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') (await caches.open(CACHE)).put(req, res.clone());
      return res;
    })());
  }
});

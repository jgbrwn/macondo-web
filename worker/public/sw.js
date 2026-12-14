// macondo-web's service worker: the app's files kept for offline use.
// /v/<version>/ files never change (cache first); lexica are refreshed in
// the background; the page itself is fetched first, the copy kept for
// offline; the Woogles API is never cached here.
const VERSIONED = "macondo-v1";
const LEXICA = "macondo-lexica-v1";
const PAGES = "macondo-pages-v1";
const LAUNCHED = "macondo-launched";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keep = new Set([VERSIONED, LEXICA, PAGES, LAUNCHED]);
    for (const k of await caches.keys()) if (!keep.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok && r.status === 200) cache.put(req, r.clone());
  return r;
}

async function staleWhileRevalidate(req, name, event) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  const net = fetch(req).then((r) => {
    if (r.ok && r.status === 200) cache.put(req, r.clone());
    return r;
  });
  if (hit) {
    event.waitUntil(net.catch(() => {}));
    return hit;
  }
  return net;
}

// Only the current version's files are kept (each is tens of MB).
async function pruneVersions(current) {
  const cache = await caches.open(VERSIONED);
  for (const req of await cache.keys()) {
    const m = /^\/v\/([^/]+)\//.exec(new URL(req.url).pathname);
    if (m && m[1] !== current) await cache.delete(req);
  }
}

async function networkFirst(req, name) {
  const cache = await caches.open(name);
  try {
    const r = await fetch(req);
    if (r.ok) cache.put(new URL(req.url).pathname, r.clone());
    const current = r.headers.get("X-Macondo-Version");
    if (current) pruneVersions(current);
    return r;
  } catch (e) {
    const hit = (await cache.match(new URL(req.url).pathname)) || (await cache.match("/"));
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  if (p.startsWith("/launched/")) {
    event.respondWith(caches.open(LAUNCHED).then((c) => c.match(p)).then((r) => r || new Response("Not found", { status: 404 })));
  } else if (p.startsWith("/v/") && !p.endsWith("/site.json") && !p.endsWith("/manifest.json") && !p.endsWith("/web.html")) {
    event.respondWith(cacheFirst(req, VERSIONED));
  } else if (p.startsWith("/lexica/")) {
    event.respondWith(staleWhileRevalidate(req, LEXICA, event));
  } else if (req.mode === "navigate" || p.endsWith("/site.json") || p.endsWith("/manifest.json")) {
    event.respondWith(networkFirst(req, PAGES));
  }
});

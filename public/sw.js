// Catania service worker: installable app shell with offline launch.
// Bun copies this file into dist/ verbatim, so it stays plain JavaScript.
// Bump VERSION to push refreshed shell assets and public/ files to clients.
const VERSION = "catania-v3";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CACHE_URLS" || !Array.isArray(event.data.urls)) return;
  const urls = [...new Set(event.data.urls)];
  event.waitUntil(
    caches.open(VERSION).then((cache) =>
      Promise.all(
        urls.map(async (url) => {
          try {
            if (await cache.match(url)) return;
            const response = await fetch(url);
            if (response.ok) await cache.put(url, response);
          } catch {
            // Ignore best-effort warm-up failures.
          }
        }),
      ),
    ),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/.well-known/")) return;

  if (event.request.mode === "navigate") {
    // Network-first keeps deployed updates prompt; the cached shell answers offline.
    const navigationKey = new URL(url.pathname, self.location.origin);
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          event.waitUntil(cacheResponse(navigationKey, response.clone()));
          return response;
        })
        .catch(() => caches.match(navigationKey).then((cached) => cached ?? caches.match("/"))),
    );
    return;
  }

  // Content-hashed build assets and public/ files are immutable per VERSION: cache-first.
  event.respondWith(
    caches.match(url).then(
      (cached) =>
        cached ??
        fetch(event.request).then((response) => {
          event.waitUntil(cacheResponse(url, response.clone()));
          return response;
        }),
    ),
  );
});

function cacheResponse(key, response) {
  if (!response.ok) return Promise.resolve();
  return caches.open(VERSION).then((cache) => cache.put(key, response));
}

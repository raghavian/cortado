// babylatte web: keeps the site itself available offline. Café data is cached by data.js.
// Bump VERSION when the site's files change; the new version is used from the next visit.
const VERSION = "babylatte-shell-2";
const SHELL = [
  "./", "index.html", "style.css", "manifest.webmanifest", "js/app.js", "js/data.js", "js/logic.js",
  "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k.startsWith("babylatte-shell-") && k !== VERSION).map((k) => caches.delete(k)),
  )).then(() => self.clients.claim()));
});

// Site files: network first (so updates show up), falling back to the cached copy when offline.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(new URL("./", location).pathname)) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match("index.html"))),
  );
});

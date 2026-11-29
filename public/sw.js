const CACHE_NAME = "notion-lite-shell-v3";
const SHELL = [
  "/", "/index.html", "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png",
  "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/apple-touch-icon.png",
];

function isBuildAsset(pathname) {
  return /^\/assets\/[^/]+-[\w-]{8,}\.[\w.]+$/.test(pathname);
}

async function cacheShellAssets(cache, response) {
  const html = await response.text();
  const assets = new Set();
  for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const url = new URL(match[1], self.location.origin);
    if (url.origin === self.location.origin && isBuildAsset(url.pathname)) assets.add(url.pathname);
  }
  await Promise.all([...assets].map(async (asset) => {
    if (!await cache.match(asset)) await cache.add(asset);
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL);
    await cacheShellAssets(cache, await cache.match("/index.html"));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("notion-lite-shell-") && key !== CACHE_NAME) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/api" || request.method !== "GET") return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok && !response.redirected && response.headers.get("Content-Type")?.includes("text/html")) {
          const update = response.clone();
          try {
            await cacheShellAssets(cache, update.clone());
            await cache.put("/index.html", update);
          } catch {
            // Keep the last complete offline shell if a new build is only partly available.
          }
        }
        return response;
      } catch {
        return await cache.match("/index.html") ?? Response.error();
      }
    })());
  } else if (isBuildAsset(url.pathname) || SHELL.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      // Precache fetches and module requests can have different Origin headers.
      const cached = await cache.match(request, { ignoreVary: true });
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && !response.redirected) await cache.put(request, response.clone());
      return response;
    })());
  }
});

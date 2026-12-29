// Bump VERSION whenever any precached asset changes.
const VERSION = '1';
const scope = new URL(self.registration.scope);
const prefix = 'field-kit:' + scope.pathname + ':v';
const cacheName = prefix + VERSION;
const assetUrls = new Set([
  './', 'app.js', 'copy.js', 'model.js', 'storage.js', 'field-kit.css',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
].map(path => new URL(path, scope).href));
const navigationPaths = new Set([scope.pathname, new URL('index.html', scope).pathname]);
const shellRequests = () => [...assetUrls].map(url => new Request(url, {cache: 'reload'}));

async function ensureShell() {
  const cache = await caches.open(cacheName);
  const entries = await Promise.all([...assetUrls].map(url => cache.match(url)));
  if (entries.some(entry => !entry?.ok)) await cache.addAll(shellRequests());
  return cache;
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shellRequests())));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  if (event.request.mode === 'navigate' && navigationPaths.has(url.pathname)) {
    event.respondWith((async () => {
      try {
        const shell = await (await ensureShell()).match(scope.href);
        if (shell) return shell;
      } catch {
        // A partially evicted offline shell cannot boot the application.
      }
      return new Response('Field Kit: offline files are incomplete. Reconnect and reload.\n\nField Kit: brakuje plików offline. Połącz się z siecią i odśwież stronę.', {
        status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'},
      });
    })());
    return;
  }
  if (!assetUrls.has(url.href)) return;
  event.respondWith(caches.open(cacheName).then(async cache =>
    await cache.match(url.href) ?? fetch(event.request),
  ));
});

self.addEventListener('message', event => {
  if (event.data === 'field-kit-activate') event.waitUntil(self.skipWaiting());
  if (event.data === 'field-kit-version' && event.ports[0]) {
    const port = event.ports[0];
    event.waitUntil(ensureShell().then(() => port.postMessage(VERSION), () => port.postMessage(null)));
  }
});

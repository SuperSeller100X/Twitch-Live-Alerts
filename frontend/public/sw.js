/* Twitch Live Alerts — Service Worker
 * Handles: offline fallback, Web Push display, notification clicks,
 * and push subscription rotation.
 */
const CACHE_NAME = 'tla-v2';
const OFFLINE_URL = '/offline.html';
const PRECACHE = [OFFLINE_URL, '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Authenticated/dynamic API responses must always come from the network.
  // Never cache /api/*: stale is_live values make streams look offline, and
  // caching user-scoped responses risks serving one session's data to another.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // Network-first navigations keep the app shell current; use the offline page
  // only when there is no connection.
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }

  // Restrict offline asset caching to known static paths. CSS/JS are
  // network-first so users receive dashboard fixes without a manual cache wipe;
  // icons and the manifest may use cache-first for quick repeat loads.
  const isRefreshableAsset = url.pathname.startsWith('/css/') || url.pathname.startsWith('/js/') || url.pathname === '/sw.js';
  const isCacheableAsset = isRefreshableAsset || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest' || url.pathname === OFFLINE_URL;
  if (!isCacheableAsset) return;

  if (isRefreshableAsset) {
    event.respondWith(fetch(request).then((res) => {
      if (res.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
      return res;
    }).catch(() => caches.match(request)));
    return;
  }

  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then((res) => {
    if (res.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
    return res;
  }).catch(() => cached)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Twitch Live Alerts', body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'Twitch Live Alerts';
  const options = {
    body: data.body || '',
    icon: data.icon || '/icons/icon-192.png',
    badge: data.badge || '/icons/badge-72.png',
    image: data.image || undefined,
    tag: data.tag || 'twitch-live-alert',
    renotify: data.renotify !== false,
    vibrate: [200, 100, 200],
    data: { url: data.data?.url || '/', login: data.data?.login || null, kind: data.data?.kind || 'live' },
    actions: [{ action: 'watch', title: 'Watch stream' }, { action: 'dismiss', title: 'Dismiss' }],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  const targetUrl = new URL(event.notification.data?.url || '/', self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeControlled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url === targetUrl && 'focus' in client) return client.focus();
      }
      // Reuse an existing tab if possible, otherwise open a new one.
      const existing = clients.find((c) => 'focus' in c);
      if (existing) {
        existing.focus();
        if ('navigate' in existing) return existing.navigate(targetUrl);
        return undefined;
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('notificationclose', () => {
  // Nothing to do — notifications are fire-and-forget.
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // The browser rotated the subscription. Re-subscribe and sync to the server.
  event.waitUntil(
    (async () => {
      try {
        const { publicKey } = await (await fetch('/api/push/vapid-public-key', { credentials: 'same-origin' })).json();
        const newSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newSub.toJSON()),
        });
      } catch {
        // User will re-enable from the dashboard if this fails.
      }
    })()
  );
});

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

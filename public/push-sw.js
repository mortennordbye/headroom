// Push handling for the import reminders, loaded into the generated service
// worker through workbox `importScripts` (vite.config.ts). The server sends
// { title, body, url, tag } (server/push.js); a tap opens or focuses the app and
// asks it to open the import (the bell reads `#reminder=<id>`).
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Headroom';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Same-origin paths only: a payload can never send the user elsewhere.
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
    if (open) {
      open.postMessage({ type: 'headroom-open', url: url.pathname + url.hash });
      return open.focus();
    }
    return self.clients.openWindow(url.href);
  })());
});

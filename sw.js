// Service worker: guarda la página para abrir rápido (y sin red) y muestra los avisos push.
const CACHE = 'fuente-v5';
const BASE = ['./', 'index.html', 'estilo.css', 'app.js', 'config.js', 'manifest.webmanifest',
  'iconos/icono.svg', 'iconos/icono-192.png', 'iconos/insignia-96.png'];

self.addEventListener('install', ev => {
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', ev => {
  ev.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// La página: primero la guardada y por detrás se actualiza. La API nunca pasa por aquí.
self.addEventListener('fetch', ev => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) return;
  ev.respondWith(caches.open(CACHE).then(async c => {
    const guardada = await c.match(ev.request, { ignoreSearch: true });
    const red = fetch(ev.request).then(r => { if (r.ok) c.put(ev.request, r.clone()); return r; }).catch(() => guardada);
    return guardada || red;
  }));
});

self.addEventListener('push', ev => {
  let d = {};
  try { d = ev.data ? ev.data.json() : {}; } catch { d = { cuerpo: ev.data && ev.data.text() }; }
  ev.waitUntil(self.registration.showNotification(d.titulo || 'Fuente', {
    body: d.cuerpo || '',
    tag: d.etiqueta || 'fuente',
    renotify: true,
    icon: 'iconos/icono-192.png',
    badge: 'iconos/insignia-96.png',
    data: { url: './' },
  }));
});

self.addEventListener('notificationclick', ev => {
  ev.notification.close();
  ev.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if ('focus' in w) return w.focus();
    return self.clients.openWindow(ev.notification.data.url || './');
  }));
});

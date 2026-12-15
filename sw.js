// أثر NU — عامل الخدمة: يفتح التطبيق دون إنترنت ويحدّثه تلقائياً
const V = 'athar-v11.4';
const CORE = ['./', 'index.html', 'install.html', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const CDN = /^(https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net))\//;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && (url.pathname.endsWith('maintenance.json') || url.pathname.endsWith('version.json') || url.pathname.endsWith('cloud.json') || url.pathname.endsWith('oman-hijri.json'))) return; // حالة الصيانة تُقرأ من الشبكة دائماً
  if (url.origin === location.origin) {
    // الشبكة أولاً ودون ذاكرة المتصفح المؤقتة، حتى يصل كل تحديث فوراً لكل الأجهزة
    const fresh = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' });
    e.respondWith(fresh.then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(V).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true })
      .then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
  } else if (CDN.test(req.url)) {
    // الخطوط والمكتبات: من المحفوظ فوراً مع تحديث في الخلفية
    e.respondWith(caches.open(V).then(c => c.match(req).then(hit => {
      const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    })));
  }
});

// الضغط على إشعار النظام يفتح أثر (أو يُظهر النافذة المفتوحة)
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});

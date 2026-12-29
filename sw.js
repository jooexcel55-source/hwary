// ===== Service Worker - رزق البنات =====
// بيخلي الموقع يفتح من غير نت. غيّر رقم النسخة مع كل تعديل في الموقع.
const CACHE_NAME = 'rb-shell-v2';
const FB = 'https://www.gstatic.com/firebasejs/11.1.0/';

const LOCAL = ['./', './index.html', './offline.js', './manifest.json'];
const EXTERNAL = [
  FB + 'firebase-app.js', FB + 'firebase-database.js', FB + 'firebase-messaging.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap'
];
const NEVER_CACHE_HOSTS = ['firebaseio.com', 'firebasedatabase.app', 'railway.app'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(async (c) => {
    await c.addAll(LOCAL);
    await Promise.all(EXTERNAL.map((u) => c.add(u).catch(() => {})));
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('rb-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function save(key, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const copy = res.clone();
    caches.open(CACHE_NAME).then((c) => c.put(key, copy));
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (NEVER_CACHE_HOSTS.some((h) => url.hostname.includes(h))) return;

  // ملفات الموقع نفسه: النت الأول، ولو مفيش نت آخر نسخة محفوظة
  if (url.origin === self.location.origin) {
    const key = req.mode === 'navigate' ? './index.html' : req;
    event.respondWith(
      fetch(req).then((res) => save(key, res))
        .catch(() => caches.match(key, { ignoreSearch: true }))
    );
    return;
  }
  // المكتبات والخطوط: الكاش الأول
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => save(req, res))));
});

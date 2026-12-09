const APP_CACHE = 'attendance-app-v56';
const MODEL_CACHE = 'attendance-models-v1';

const APP_SHELL_URLS = [
  '/',
  '/login',
  '/employee',
  '/admin',
  '/superadmin',
  '/change-pin',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/trustwork-logo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => cache.addAll(APP_SHELL_URLS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== APP_CACHE && k !== MODEL_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Leave API, cross-origin, and non-GET requests to the browser.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  // Cache-first for face-api & mediapipe ML models and WASM binaries
  if (
    url.pathname.startsWith('/models/') ||
    url.pathname.includes('face_landmarker') ||
    url.pathname.includes('vision_wasm')
  ) {
    event.respondWith(
      caches.open(MODEL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const fresh = await fetch(event.request);
        if (fresh.ok) {
          cache.put(event.request, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // Network-first with cache fallback for app routes/assets
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(APP_CACHE).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return (await caches.match('/login')) || Response.error();
        }
        return Response.error();
      })
  );
});

const CACHE_NAME = 'bidaya-gate42-v1.61';
const STATIC_ASSETS = [
  './',
  './index.html',
  './auth.html',
  './admin/index.html',
  './admin/settings.html',
  './admin/payments.html',
  './admin/audit-logs.html',
  './payments.html',
  './family.html',
  './family-invite.html',
  './guest.html',
  './guide.html',
  './gustes.html',
  './404.html',
  './manifest.json',
  './assets/css/core/page-loading.css?v=1',
  './assets/css/core/fonts.css',
  './assets/css/pages/admin.css',
  './assets/css/pages/admin-settings.css',
  './assets/css/pages/auth.css',
  './assets/css/pages/family.css',
  './assets/css/pages/guest.css',
  './assets/css/pages/guide.css',
  './assets/css/pages/guests.css',
  './assets/css/pages/index.css',
  './assets/css/pages/not-found.css',
  './assets/css/pages/payments.css',
  './assets/js/core/auth-guard.js?v=7',
  './assets/js/core/account-identity.js',
  './assets/js/core/page-loading.js?v=1',
  './assets/js/core/service-worker-client.js?v=1',
  './assets/js/core/supabase-config.js',
  './assets/js/core/xlsx-export.js?v=2',
  './assets/js/guest/guest-pass-page.js?v=3',
  './assets/js/pages/admin.js?v=2',
  './assets/js/pages/admin-settings.js',
  './assets/js/pages/auth.js',
  './assets/js/pages/family-invite.js',
  './assets/js/pages/guide.js',
  './assets/js/pages/index.js?v=6',
  './assets/js/pages/not-found.js',
  './assets/js/pages/payment.js?v=6',
  './admin/assets/css/pages/admin-payments.css?v=3',
  './admin/assets/css/pages/admin-page-nav.css',
  './admin/assets/js/pages/admin-payments.js?v=7',
  './admin/assets/css/pages/admin-audit-logs.css?v=3',
  './admin/assets/js/pages/admin-audit-logs.js?v=4',
  './assets/js/resident/account-page.js?v=2',
  './assets/js/resident/guest-modal.js?v=3',
  './assets/js/resident/guest-page.js?v=4',
  './assets/js/resident/notifications.js',
  './assets/vendor/chart.umd.min.js',
  './assets/vendor/lucide.js',
  './assets/vendor/supabase.js',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/favicon-16x16.png',
  './assets/icons/favicon-32x32.png',
  './assets/icons/favicon-48x48.png',
  './assets/icons/favicon.ico',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-192.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/icon.svg?v=2',
  './assets/icons/safari-pinned-tab.svg',
  './assets/fonts/Tajawal-400-arabic.woff2',
  './assets/fonts/Tajawal-400-latin.woff2',
  './assets/fonts/Tajawal-500-arabic.woff2',
  './assets/fonts/Tajawal-500-latin.woff2',
  './assets/fonts/Tajawal-700-arabic.woff2',
  './assets/fonts/Tajawal-700-latin.woff2',
  './assets/fonts/Tajawal-800-arabic.woff2',
  './assets/fonts/Tajawal-800-latin.woff2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

async function fetchNetworkFirst(request, fallbackToIndex = false) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok && response.type === 'basic') {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      } catch (error) {
        console.warn('Unable to refresh cached app asset:', error);
      }
    }
    return response;
  } catch (error) {
    const cachedResponse = await caches.match(request);
    if (cachedResponse) return cachedResponse;
    if (fallbackToIndex) {
      const cachedIndex = await caches.match('./index.html');
      if (cachedIndex) return cachedIndex;
    }
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const requestUrl = new URL(req.url);
  const isDocument = req.mode === 'navigate' ||
    req.headers.get('accept')?.includes('text/html');
  const isAppCode = requestUrl.origin === self.location.origin &&
    /\.(?:js|css|json)$/i.test(requestUrl.pathname);

  if (isDocument || isAppCode) {
    event.respondWith(fetchNetworkFirst(req, isDocument));
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
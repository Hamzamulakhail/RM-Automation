const CACHE_NAME = 'rm-automation-shell-v10';
const NETWORK_TIMEOUT_MS = 4500;
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/style.css',
  '/studio.css',
  '/mobile.css',
  '/app.js',
  '/js/api.js',
  '/js/components.js',
  '/js/dropdown.js',
  '/js/i18n.js',
  '/js/icons.js',
  '/manifest.webmanifest',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/assets/logo.png',
];

function isShellCodePath(pathname) {
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/style.css' ||
    pathname === '/app.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/js/') ||
    /\.(?:js|css|html|webmanifest)$/i.test(pathname)
  );
}

function fetchWithTimeout(req, timeoutMs = NETWORK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(req, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          APP_SHELL_URLS.map((url) => {
            const req = isShellCodePath(url) ? new Request(url, { cache: 'no-store' }) : url;
            return fetch(req)
              .then((res) => (res && res.ok ? cache.put(url, res) : null))
              .catch(() => null);
          })
        )
      )
      .then(() => {
        if (!self.registration.active) {
          return self.skipWaiting();
        }
        return null;
      })
      .catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const type = event?.data?.type;
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (type === 'CLEAR_CACHE') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .catch(() => {})
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Never cache API, OAuth, relay routes, or the live version check manifest
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/r/') ||
    url.pathname === '/version.json'
  ) {
    return;
  }

  // Navigations: network-first with fast timeout fallback to cached app shell so offline opens instantly
  if (request.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout(new Request(request.url, { cache: 'no-store' }))
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/').then((hit) => hit || caches.match('/index.html')))
    );
    return;
  }

  // Shell code files (.js, .css, .html, .webmanifest): network-first with fast timeout & offline fallback
  if (isShellCodePath(url.pathname)) {
    event.respondWith(
      fetchWithTimeout(new Request(request.url, { cache: 'no-store' }))
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(url.pathname, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(url.pathname).then((hit) => hit || caches.match(request)))
    );
    return;
  }

  // Images / icons: network-first with cache fallback
  event.respondWith(
    fetchWithTimeout(request, 6000)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(request))
  );
});

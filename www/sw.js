// Service worker — offline cache for the app shell.
const CACHE = 'sat-app-v46';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './config.js',
  './data/questions.json',
  './data/skills.json',
  './js/cheatsheets.js',
  './js/insights.js',
  './js/fulltest.js',
  './js/plan.js',
  './js/account.js',
  './js/paywall.js',
  './js/backup.js',
  './js/landing.js',
  './css/cheatsheets.css',
  './cheatsheets/algebra.html',
  './cheatsheets/advanced-math.html',
  './cheatsheets/data.html',
  './cheatsheets/geometry.html',
  './cheatsheets/desmos.html',
  './cheatsheets/conventions.html',
  './cheatsheets/expression.html',
  './cheatsheets/information.html',
  './cheatsheets/craft.html',
  './cheatsheets/testday.html',
  './css/insights.css',
  './css/fulltest.css',
  './css/plan.css',
  './css/product.css',
  './css/paywall.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon.svg',
  './landing.html',
  './vendor/katex/katex.min.css',
  './vendor/katex/katex.min.js',
  './vendor/katex/contrib/auto-render.min.js',
  './vendor/katex/fonts/KaTeX_Main-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Main-Bold.woff2',
  './vendor/katex/fonts/KaTeX_Main-Italic.woff2',
  './vendor/katex/fonts/KaTeX_Math-Italic.woff2',
  './vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2',
  './vendor/katex/fonts/KaTeX_Size1-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Size2-Regular.woff2',
  './vendor/katex/fonts/KaTeX_AMS-Regular.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // cache: 'reload' skips the browser's HTTP cache, which could still hold the previous deploy
      .then(c => Promise.all(ASSETS.map(a => c.add(new Request(a, { cache: 'reload' })).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.includes('/api/')) return; // sync/report API is always live
  e.respondWith(
    caches.match(e.request).then(cached => {
      const network = fetch(e.request).then(res => {
        if (res && res.ok && url.origin === location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});

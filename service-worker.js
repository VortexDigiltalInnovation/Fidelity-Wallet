/* Fidelity Wallet – Service Worker v13.14 */
const VERSION = 'v13-14';
const SHELL_CACHE = 'fidelity-wallet-shell-' + VERSION;
const RUNTIME_CACHE = 'fidelity-wallet-runtime-' + VERSION;
const RUNTIME_MAX_ENTRIES = 150;
// v13.14: le librerie (Tailwind, FontAwesome, barcode, OCR...) stanno in una cache PROPRIA e senza limite:
// prima condividevano la cache con i loghi e, dopo 150 loghi, le librerie venivano cancellate e l'app offline si rompeva.
const LIBS_CACHE = 'fidelity-wallet-libs-v1';
const IMAGE_HOSTS = ['icon.horse', 'cdn-icons-png.flaticon.com', 'www.google.com'];
const NAV_TIMEOUT_MS = 3500;

// File locali: obbligatori. Se uno manca l'installazione fallisce (comportamento voluto).
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './privacy.html',
  './Guida%20Utente%20Wallet%20Fedelta.pdf',
  './icons/favicon-64.png?v=13.14',
  './icons/icon-72.png?v=13.14',
  './icons/icon-96.png?v=13.14',
  './icons/icon-128.png?v=13.14',
  './icons/icon-144.png?v=13.14',
  './icons/icon-152.png?v=13.14',
  './icons/icon-192.png?v=13.14',
  './icons/icon-384.png?v=13.14',
  './icons/icon-512.png?v=13.14',
  './icons/icon-maskable-192.png?v=13.14',
  './icons/icon-maskable-512.png?v=13.14',
  './icons/apple-touch-icon.png?v=13.14'
];

// Librerie esterne (versioni fisse): precache "best effort", senza bloccare l'installazione.
const CDN_PRECACHE = [
  'https://cdn.tailwindcss.com/3.4.17',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-solid-900.woff2',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-regular-400.woff2',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-brands-400.woff2',
  'https://cdn.jsdelivr.net/npm/jsbarcode@3.11.5/dist/JsBarcode.all.min.js',
  'https://cdn.jsdelivr.net/npm/qrcode_js@1.0.0/qrcode.min.js',
  'https://unpkg.com/html5-qrcode@2.3.8',
  'https://unpkg.com/@zxing/library@0.21.3',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js@v5.1.1/dist/worker.min.js'
];

// Solo questi host vengono messi in cache. Tutto il resto (Google Drive/OAuth, Nominatim, ecc.)
// passa direttamente dalla rete: niente dati sincronizzati o risposte autenticate in cache.
const CACHEABLE_HOSTS = [
  'cdn.tailwindcss.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'icon.horse',
  'cdn-icons-png.flaticon.com'
];
function isFavicon(url) { return url.hostname === 'www.google.com' && url.pathname.indexOf('/s2/favicons') === 0; }

// Scarica le librerie mancanti (best effort). Richiamata all'installazione e ogni volta che l'app si apre online,
// così se il primo scaricamento era incompleto l'app si ripara da sola.
async function ensureLibs() {
  const cache = await caches.open(LIBS_CACHE);
  await Promise.allSettled(CDN_PRECACHE.map(async url => {
    if (await cache.match(url)) return;
    const res = await fetch(new Request(url, { mode: 'no-cors', credentials: 'omit' }));
    if (res && (res.ok || res.type === 'opaque')) await cache.put(url, res);
  }));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // v13.5: i file dell'app si scaricano sempre dalla rete (cache: 'reload'), mai dalla copia HTTP vecchia
    await Promise.all(APP_SHELL.map(async u => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!res.ok) throw new Error('Precache fallito: ' + u);
      await shell.put(u, res);
    }));
    await ensureLibs();
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = [SHELL_CACHE, RUNTIME_CACHE, LIBS_CACHE];
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => (k.startsWith('wallet-fedelta') || k.startsWith('fidelity-wallet')) && !keep.includes(k)).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function trimCache(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > max) await Promise.all(keys.slice(0, keys.length - max).map(k => cache.delete(k)));
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

// Navigazione: rete (con preload e timeout), poi cache. Funziona anche con ?openCard=... o ?source=pwa.
async function handleNavigation(event) {
  const shell = await caches.open(SHELL_CACHE);
  try {
    // v13.11: sempre dalla rete e MAI dalla copia HTTP (GitHub Pages la tiene 10 minuti): la versione si aggiorna subito.
    const network = fetch(event.request.url, { cache: 'no-cache', credentials: 'same-origin' });
    const response = await withTimeout(network, NAV_TIMEOUT_MS);
    if (response && response.ok) shell.put('./index.html', response.clone()).catch(() => {});
    return response;
  } catch (err) {
    return (await shell.match('./index.html')) || (await shell.match('./')) || Response.error();
  }
}

// File locali statici: risponde subito dalla cache e aggiorna in background.
async function staleWhileRevalidate(event, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(event.request, { ignoreSearch: false });
  const update = fetch(event.request, { cache: 'no-cache' }).then(res => {
    if (res && res.ok) cache.put(event.request, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  if (cached) { event.waitUntil(update); return cached; }
  return (await update) || Response.error();
}

// Librerie/immagini esterne: cache-first (le versioni sono fisse).
async function cacheFirst(request, isImage) {
  const cache = await caches.open(isImage ? RUNTIME_CACHE : LIBS_CACHE);
  const cached = (await cache.match(request)) || (await (await caches.open(isImage ? LIBS_CACHE : RUNTIME_CACHE)).match(request));
  if (cached) return cached;
  try {
    const res = await fetch(request);
    if (res && (res.ok || res.type === 'opaque')) {
      const w = cache.put(request, res.clone());
      (isImage ? w.then(() => trimCache(RUNTIME_CACHE, RUNTIME_MAX_ENTRIES)) : w).catch(() => {});
    }
    return res;
  } catch (err) {
    return Response.error();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
    return;
  }

  if (url.origin === self.location.origin) {
    // Richieste Range (anteprima PDF): risposta completa dalla cache se presente.
    if (request.headers.has('range')) {
      event.respondWith(
        caches.match(request.url, { ignoreSearch: true, ignoreVary: true })
          .then(hit => hit || fetch(request))
      );
      return;
    }
    event.respondWith(staleWhileRevalidate(event, SHELL_CACHE));
    return;
  }

  if (isFavicon(url)) {
    event.respondWith(cacheFirst(request, true));
  } else if (CACHEABLE_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(request, IMAGE_HOSTS.includes(url.hostname)));
  }
  // Altri host: nessuna intercettazione.
});

self.addEventListener('message', event => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data.type === 'ENSURE_LIBS') event.waitUntil(ensureLibs());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const cardId = event.notification.data && event.notification.data.cardId;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        client.postMessage({ type: 'OPEN_CARD', cardId });
        return;
      }
    }
    const target = new URL('./', self.location).href + '?openCard=' + encodeURIComponent(cardId || '');
    await self.clients.openWindow(target);
  })());
});

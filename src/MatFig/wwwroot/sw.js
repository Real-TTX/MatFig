/* MatFig service worker: the app as a PWA – small on purpose.
   - Versioned static files (?v=<hash>): from the cache first. Other static files (the modules of the planner, three.js, icons): from the network, the cache when there is none.
   - Pages come from the network. The planner (/Plan/…), the projects and a shared project (/s/…) are kept: without a network the last copy opens,
     the planner keeps the changes on this device (editor.js) and saves them when the network is back. Anything else: the offline page with a button to try again.
   - The pictures of a project (/img/…) and the plans of a link are kept for the pages above. The APIs (/api, /live), the QR codes and every POST are never touched.
   - Signing out clears every copy of a page and of a picture (pwa.js sends "mr-clear"). */
const VERSION = 'matfig-v2';
const PAGES = 'mr-pages';
const SHELL = ['/offline.html', '/js/offline.js', '/matui/matui.css', '/matui/matui.js', '/css/app.css', '/css/editor.css', '/css/plan2d.css', '/css/plan3d.css',
  '/js/plan/editor.js', '/js/plan/store.js', '/js/plan/model.js', '/js/plan/texts.js', '/js/plan/view2d.js', '/js/plan/symbols2d.js', '/js/plan/textures.js',
  '/favicon.svg', '/img/icon-192.png', '/img/icon-512.png', '/img/logo/matfig-logo.svg', '/img/logo/matfig-logo-dark.svg', '/manifest.webmanifest'];
const MAX_PAGES = 40;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

// an older version of the shell is gone (the copies of pages stay)
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== PAGES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', event => {
  if (event.data === 'mr-clear') {
    event.waitUntil(caches.delete(PAGES));
  }
});

const isStatic = url => /^\/(matui|css|js|img|lib)\//.test(url.pathname) || ['/favicon.svg', '/manifest.webmanifest', '/offline.html'].includes(url.pathname);

// the pages worth keeping for offline: the planner, the projects, a shared project and its plans, the pictures and plans of a project
const isKept = url => /^\/(Plan\/\d+|Projects(\/Overview)?$|s\/[0-9a-f-]{36}(\/plans|\/plan\.svg|\/img\/\d+)?$|img\/\d+$|p\/\d+\/thumb\.svg$|p\/floors\/\d+\/plan\.svg$)/i.test(url.pathname);

function trim(cache) {
  return cache.keys().then(keys => (keys.length > MAX_PAGES ? cache.delete(keys[0]).then(() => trim(cache)) : null));
}

function networkKeeping(request, key) {
  return fetch(request).then(response => {
    if (response.ok && response.type === 'basic') {
      const copy = response.clone();
      caches.open(PAGES).then(cache => cache.put(key, copy).then(() => trim(cache)));
    }
    return response;
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') { return; }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/live/') || url.pathname === '/health'
      || url.pathname === '/sw.js' || /\/qr\.(svg|png)$/.test(url.pathname)) { return; }

  if (isKept(url)) {
    const key = url.pathname + url.search;
    event.respondWith(networkKeeping(request, key).catch(() => caches.open(PAGES)
      .then(cache => cache.match(key).then(hit => hit || cache.match(url.pathname)))
      .then(hit => hit || (request.mode === 'navigate' ? caches.match('/offline.html') : Response.error()))));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    return;
  }

  if (isStatic(url)) {
    if (url.searchParams.has('v')) {
      event.respondWith(caches.open(VERSION).then(cache => cache.match(request).then(hit => hit || fetch(request).then(response => {
        if (response.ok) { cache.put(request, response.clone()); }
        return response;
      }))));
      return;
    }
    event.respondWith(fetch(request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(VERSION).then(cache => cache.put(request, copy)); }
      return response;
    }).catch(() => caches.open(VERSION).then(cache => cache.match(request, { ignoreSearch: true })).then(hit => hit || Response.error())));
  }
});

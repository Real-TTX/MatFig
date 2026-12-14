/* MatFig service worker: the app as a PWA – small on purpose.
   - Static files with a version (?v=<hash>, asp-append-version): from the cache first – a new version is a new address, and keeping it drops the copies
     of the other versions of that file (one copy per file, however many releases come).
   - Static files without one (the ES modules of the editor and the viewer in /js/fig/, icons): from the network first, the cache when there is none,
     so the editor shell and its modules open offline once they were loaded.
   - Pages come from the network. The editor (/Design/…), the recent files, the projects, the overview of a file and a shared file (/s/…) are kept: without a
     network the last copy opens; anything else shows the offline page with a button to try again.
   - The document of the files opened last (GET /live/files/{id}) is kept, so a file opened before can be viewed offline (the editor keeps unsaved changes on the
     device itself, store.js); so are the document and images of a link (/s/…/file, /s/…/img/…) and the images and thumbnails of a file.
   - A link may be switched off, renewed or narrowed by its owner at any time, and guests never sign out: what is kept of a link is used for 24 hours at most,
     and as soon as the network answers 404 or 410 for anything of that link, everything kept of it is deleted.
   - Never touched: /api (the platform), every other /live/… call (saves, uploads, versions, comments, the journal, the AI), /s/…/comments, the QR codes and every
     request that is not a GET.
   - Signing out and erasing the account clear every kept page, picture and document (pwa.js sends "mf-clear"). */
const VERSION = 'matfig-v6';
const PAGES = 'mf-pages';
const DOCS = 'mf-docs';
// only files that exist: a missing one would be answered by the sign-in page (and fail the install)
const SHELL = ['/offline.html', '/js/offline.js', '/matui/matui.css', '/matui/matui.js', '/matui/matui.boot.js', '/css/app.css',
  '/favicon.svg', '/img/icon-192.png', '/img/icon-512.png', '/img/logo/matfig-logo.svg', '/img/logo/matfig-logo-dark.svg', '/manifest.webmanifest'];
const MAX_PAGES = 80;
const MAX_DOCS = 12;
// how long a kept copy of a link (/s/{token}…) may stand in for the network
const SHARE_MAX_AGE = 24 * 60 * 60 * 1000;
const KEPT_HEADER = 'X-Mf-Kept';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

// an older version of the shell is gone (the kept pages and documents stay)
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== PAGES && k !== DOCS).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', event => {
  if (event.data === 'mf-clear') {
    event.waitUntil(Promise.all([caches.delete(PAGES), caches.delete(DOCS)]));
  }
});

const isStatic = url => /^\/(matui|css|js|img|lib)\//.test(url.pathname) || ['/favicon.svg', '/manifest.webmanifest', '/offline.html'].includes(url.pathname);

// the pages worth keeping for offline: the editor, the recent files, the projects and their files, the overview of a file (with its pictures),
// a shared file with its document and images, the images and thumbnails of a file
const isKept = url => /^\/(Design\/\d+|Files|Files\/\d+|Projects|Projects\/\d+\/Files|s\/[0-9a-f-]{36}(\/file|\/img\/\d+|\/thumb\.svg)?|img\/\d+|thumb\/\d+\.svg)$/i.test(url.pathname);

// the document of a file (GET only: the same address takes the saves as PUT)
const isDoc = url => /^\/live\/files\/\d+$/.test(url.pathname);

// never: the platform, the other live calls, the comments of a link, the QR codes, the worker itself
const isNever = url => url.pathname.startsWith('/api/') || (url.pathname.startsWith('/live/') && !isDoc(url)) || url.pathname === '/health'
  || url.pathname === '/sw.js' || /^\/s\/[^/]+\/comments/.test(url.pathname) || /\/qr\.(svg|png)$/.test(url.pathname);

function trim(cache, max) {
  return cache.keys().then(keys => (keys.length > max ? cache.delete(keys[0]).then(() => trim(cache, max)) : null));
}

// the link a path belongs to ("/s/<token>"), or null
const shareOf = pathname => { const m = /^\/s\/([0-9a-f-]{36})(\/|$)/i.exec(pathname); return m ? '/s/' + m[1].toLowerCase() : null; };

// everything kept of one link: its page, document, images and picture
function forgetShare(share) {
  return caches.open(PAGES).then(cache => cache.keys().then(keys => Promise.all(keys
    .filter(k => shareOf(new URL(k.url).pathname) === share)
    .map(k => cache.delete(k)))));
}

// a copy that says when it was kept
function stamped(response) {
  const headers = new Headers(response.headers);
  headers.set(KEPT_HEADER, String(Date.now()));
  return response.blob().then(body => new Response(body, { status: response.status, statusText: response.statusText, headers }));
}

// from the network, a copy into the cache; the cache only when the network fails
function networkKeeping(request, store, key, max) {
  return fetch(request).then(response => {
    // a redirect (the sign-in page answering for a page) is never kept under the address of the page
    if (response.ok && response.type === 'basic' && !response.redirected) {
      const copy = response.clone();
      caches.open(store).then(cache => stamped(copy).then(kept => cache.delete(key).then(() => cache.put(key, kept))).then(() => trim(cache, max)));
    } else if (response.status === 404 || response.status === 410) {
      // the link is off or renewed: nothing of it may open from the cache any more
      const share = shareOf(new URL(request.url).pathname);
      if (share) { forgetShare(share); }
    }
    return response;
  });
}

function fromCache(store, key, url) {
  return caches.open(store).then(cache => cache.match(key).then(hit => hit || cache.match(url.pathname)).then(hit => {
    // a kept copy of a link stands in for a day at most
    if (hit && shareOf(url.pathname) && !(Date.now() - Number(hit.headers.get(KEPT_HEADER) || 0) < SHARE_MAX_AGE)) {
      return forgetShare(shareOf(url.pathname)).then(() => undefined);
    }
    return hit;
  }));
}

// a versioned static file is kept, and the copies of its other versions go (the copy of the shell without ?v stays: the offline page needs it)
function keepVersioned(cache, request, url, response) {
  return cache.put(request, response).then(() => cache.keys()).then(keys => Promise.all(keys.filter(k => {
    const kept = new URL(k.url);
    return kept.pathname === url.pathname && kept.searchParams.has('v') && kept.searchParams.get('v') !== url.searchParams.get('v');
  }).map(k => cache.delete(k)))).catch(() => null);
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') { return; }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isNever(url)) { return; }

  if (isDoc(url)) {
    const key = url.pathname;
    event.respondWith(networkKeeping(request, DOCS, key, MAX_DOCS).catch(() => fromCache(DOCS, key, url)
      .then(hit => hit || new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } }))));
    return;
  }

  if (isKept(url)) {
    const key = url.pathname + url.search;
    event.respondWith(networkKeeping(request, PAGES, key, MAX_PAGES).catch(() => fromCache(PAGES, key, url)
      .then(hit => hit || (request.mode === 'navigate' ? caches.match('/offline.html') : Response.error()))));
    // opening a file in the editor keeps its document as well (the newest state for viewing it offline later)
    const design = request.mode === 'navigate' && /^\/Design\/(\d+)$/.exec(url.pathname);
    if (design) {
      const doc = new Request('/live/files/' + design[1], { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      event.waitUntil(networkKeeping(doc, DOCS, '/live/files/' + design[1], MAX_DOCS).catch(() => null));
    }
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    return;
  }

  if (isStatic(url)) {
    if (url.searchParams.has('v')) {
      event.respondWith(caches.open(VERSION).then(cache => cache.match(request).then(hit => hit || fetch(request).then(response => {
        if (response.ok) { const copy = response.clone(); event.waitUntil(keepVersioned(cache, request, url, copy)); }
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

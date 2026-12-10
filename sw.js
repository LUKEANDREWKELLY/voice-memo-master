/* AUDIO ARCHIVER service worker: offline app shell + Android Web Share Target.
   All paths are relative to the SW scope, so the app works from any subpath (e.g. GitHub Pages). */
const BUILD = '202612101850';
const VERSION = 'aa-' + BUILD;
const SHELL = ['./', './index.html', './manifest.webmanifest', './aa.css?v=' + BUILD, './aa-loop.js?v=' + BUILD, './aa-player.js?v=' + BUILD, './aa-room.js?v=' + BUILD, './aa-tape.js?v=' + BUILD, './aa-tx.js?v=' + BUILD, './app.js?v=' + BUILD,
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && /^(vmm|aa)-/.test(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function stash(files){
  return new Promise((res, rej) => {
    const r = indexedDB.open('lak-share', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', {autoIncrement: true});
    r.onerror = () => rej(r.error);
    r.onsuccess = async () => {
      const d = r.result;
      const recs = await Promise.all(files.map(async f => ({name: f.name, type: f.type, lastModified: f.lastModified, buf: await f.arrayBuffer()})));
      const t = d.transaction('files', 'readwrite'); const s = t.objectStore('files');
      recs.forEach(x => s.add(x));
      t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error);
    };
  });
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  // Gallery shelves 2 and 3 are other sites on this origin (e.g. /voice-memo-gallery-2/): never touch them
  if (url.origin === location.origin && !url.pathname.startsWith(scope.pathname)) return;
  // Published audio, song lists and the portfolio always come from the network; the archive page is network-first below
  if (url.origin === location.origin && (url.pathname.startsWith(scope.pathname + 'portfolio/') || url.pathname.startsWith(scope.pathname + 'gallery/tracks/') ||
      url.pathname.startsWith(scope.pathname + 'songs/') || url.pathname.startsWith(scope.pathname + 'photos/') || url.pathname.endsWith('.json') || url.pathname.endsWith('.mp3'))) return;

  // Web Share Target (Android): POST ./share-target with multipart files
  if (req.method === 'POST' && url.href.startsWith(scope.href) && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const form = await req.formData();
        const files = form.getAll('memos').filter(f => f && typeof f === 'object' && 'arrayBuffer' in f);
        await stash(files);
      } catch (err) { /* fall through; the app will say nothing came through */ }
      return Response.redirect(new URL('./?shared=1', scope).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // Pages (the app and the archive): network first, fall back to the last copy (offline)
  if (req.mode === 'navigate' || /\/(index\.html)?$/.test(url.pathname)) {
    const clean = url.href.split(/[?#]/)[0];
    const isApp = clean === scope.href || clean === new URL('./index.html', scope).href;
    const isGal = clean === new URL('./gallery/', scope).href || clean === new URL('./gallery/index.html', scope).href;
    if (!isApp && !isGal) return;
    const keyUrl = isApp ? './index.html' : './gallery/index.html';
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(keyUrl, cp)); }
      return r;
    }).catch(() => caches.match(keyUrl).then(r => r || caches.match('./'))));
    return;
  }
  // Same-origin assets: cache first (versioned with ?v=, so a new build always fetches fresh), refreshed in the background
  e.respondWith(caches.match(req).then(hit => {
    if (hit && (url.search.includes('v=') || url.pathname.includes('/vendor/'))) return hit;   // versioned files and libraries never change
    const net = fetch(req).then(r => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(req, cp)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});

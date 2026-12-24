// Iron Tide service worker — offline play + installability (#32).
// Strategy: cache-first with background refresh (stale-while-revalidate).
// UPDATE CONVENTION: this is a single-file game with no build step, so whenever
// index.html or any vendored script changes, bump the version suffix below —
// the old cache is deleted on activate and clients pick up the new one.
const CACHE = 'irontide-v112';
const ASSETS = [
  './',
  'manifest.json',
  'vendor/three.min.js',
  'js/terrain.js',
  'js/callsigns.js',
  'js/i18n-zh.js',
  'js/audio.js',
  'js/turrets.js',
  'js/aircraft-damage.js',
  'vendor/postprocessing/CopyShader.js',
  'vendor/postprocessing/EffectComposer.js',
  'vendor/postprocessing/LuminosityHighPassShader.js',
  'vendor/postprocessing/RenderPass.js',
  'vendor/postprocessing/ShaderPass.js',
  'vendor/postprocessing/UnrealBloomPass.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', e => {
  // 'reload' goes past the browser's own cache: a new version must not be built out of old files.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  // the multiplayer relay is live data — never serve it from cache
  if (u.pathname.endsWith('/play') || u.pathname.endsWith('/servers') || u.pathname.endsWith('/health')) return;
  // ...and neither are the leaderboard standings or the account state. Both APIs live at
  // the SITE root while this worker is registered at /irontide/, so its scope does not
  // currently reach them and these two lines change nothing today. They are here for the
  // day the game is served from somewhere else: cache-first on /auth/me would remember
  // that you were signed in long after you signed out, and the boards would be yesterday's.
  if (u.pathname.includes('/irontide-api/')) return;
  if (u.pathname.includes('/sushi-api/')) return;
  // The site's own files (/sushi.js, /account.js, its logo) are the site's to keep fresh: a copy in
  // here would be one version behind every other game.
  if (!u.href.startsWith(self.registration.scope)) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => {
      const net = fetch(e.request).then(res => {
        // Kept under the address without its ?…: a copy filed under '?lang=zh' was never the one
        // handed out, so the page itself stayed old for whoever came in through such a link.
        if (res && res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(u.origin + u.pathname, cp)); }
        return res;
      }).catch(() => hit);
      return hit || net;   // cached copy immediately, fresh copy for next time
    })
  );
});

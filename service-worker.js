// service-worker.js - offline support for the static app shell.
//
// Update strategy (no manual version bumps needed):
//   - The cache name is intentionally STABLE. You never have to change it.
//   - Everything is NETWORK-FIRST: when online, each load fetches the latest
//     files, so a fresh deploy shows up on the very next load (no "stale until
//     the following visit" lag). Successful responses refresh the cache as they
//     go.
//   - It falls back to cache on failure OR after a short timeout, so the app
//     still loads instantly on weak charger signal or fully offline.
// Change files freely; clients get them on their next online load.
const CACHE = "sicc";
const NET_TIMEOUT_MS = 2500; // weak signal: stop waiting and serve cache
// EVERY static import of main.js belongs on this list, in its import order.
//
// The list drifted because nothing warm ever notices: networkFirst caches each
// response as it fetches it, so a browser that has loaded the app even once
// fills the gaps in on its own. A COLD install has no such luck. install()
// addAll's exactly this list, and the first offline load then stops on an
// `import` that resolves to nothing, with no partial app to fall back to.
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./js/main.js",
  "./js/calc.js",
  "./js/units.js",
  "./js/storage.js",
  "./js/cars.js",
  "./js/myCars.js",
  "./js/myCarsUi.js",
  "./js/ui.js",
  "./js/cardUi.js",
  "./js/theme.js",
  "./js/analytics.js",
  "./js/editorRows.js",
  "./js/dropdown.js",
  "./js/shotImport.js",
  "./js/priceText.js",
  "./js/screenshotOcr.js",
  "./vendor/tesseract/tesseract.esm.min.js",
  "./data/phevs.json",
  "./icons/icon.svg",
];

self.addEventListener("install", (event) => {
  // Fetch each asset fresh from the network (cache: "reload") so a previous
  // service worker can't poison the new cache with stale files during install.
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  // Drop any other caches, including older versioned ones (sicc-v*). A
  // screenshot shared a moment ago waits in SHARE_CACHE for the page to read.
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

// --- Android's share sheet ----------------------------------------------------
// manifest.json's share_target sends a shared screenshot here as a POST. It is
// kept for the page to read once (js/shotImport.js, which deletes it) and the
// app opens with ?shared=screenshot. The page reads it on the phone, so the
// image never leaves it.
const SHARE_CACHE = "sicc-share";
const SHARE_ACTION = "share-target";
const SHARED_FILE = "__shared-screenshot";

function isShareTarget(request) {
  return request.method === "POST" && request.url.split("?")[0] === new URL(SHARE_ACTION, self.registration.scope).href;
}

async function receiveShare(request) {
  const open = (what) => Response.redirect(new URL(`./?shared=${what}`, self.registration.scope).href, 303);
  try {
    const file = (await request.formData()).get("screenshot");
    if (!file || typeof file === "string" || !String(file.type).startsWith("image/")) return open("other");
    const cache = await caches.open(SHARE_CACHE);
    await cache.put(new URL(SHARED_FILE, self.registration.scope).href, new Response(file, { headers: { "content-type": file.type } }));
    return open("screenshot");
  } catch {
    return open("other");
  }
}

// Only the calculator's own address may fall back to the cached app. The
// guides and the 404 page are other documents: index.html served under
// /guides/x/ renders the calculator with every relative asset path broken.
function isAppShell(request) {
  if (request.mode !== "navigate") return false;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  return url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === scope.pathname + "index.html");
}

// Network-first with an offline/slow fallback to cache. Guarantees the latest
// deploy whenever the network answers in time, while staying instant + usable
// on weak charger signal or offline. A slow-but-eventually-successful fetch
// still refreshes the cache for the next load. The timeout only ever swaps in
// a cached copy: with nothing cached, waiting for the network beats an error.
// A page's query string (a shared link's ?utm_source=...) never changes what
// these static pages show, so a page is found in the cache without it.
// A server error (5xx) is the host failing, not an answer about the file, so
// it is treated like no network: the cached copy if there is one. A 404 is an
// answer (a guide that was taken down) and stands.
function networkFirst(request) {
  return new Promise((resolve) => {
    const fromCache = () =>
      caches.match(request, { ignoreSearch: request.mode === "navigate" })
        .then((cached) => cached || (isAppShell(request) ? caches.match("./index.html") : undefined));
    const timer = setTimeout(() => fromCache().then((cached) => { if (cached) resolve(cached); }), NET_TIMEOUT_MS);
    fetch(request)
      .then((res) => {
        clearTimeout(timer);
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        if (res && res.status >= 500) fromCache().then((cached) => resolve(cached || res));
        else resolve(res);
      })
      .catch(() => { clearTimeout(timer); fromCache().then((cached) => resolve(cached || Response.error())); });
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (isShareTarget(request)) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // pass through cross-origin
  // Update-check pings bypass the worker entirely so they always hit the
  // network fresh and never land in the cache. See setupUpdateWatch() in main.js.
  if (url.searchParams.has("__vcheck")) return;
  event.respondWith(networkFirst(request));
});

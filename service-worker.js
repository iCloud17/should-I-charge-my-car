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
  "./js/chargeResult.js",
  "./js/theme.js",
  "./js/analytics.js",
  "./js/errorAlarm.js",
  "./js/editorRows.js",
  "./js/dropdown.js",
  "./js/updateWatch.js",
  "./js/carPicker.js",
  "./js/carSearch.js",
  "./js/shotImport.js",
  "./js/pricePreview.js",
  "./js/sheet.js",
  "./js/currency.js",
  "./js/priceText.js",
  "./js/screenshotOcr.js",
  "./js/nearImport.js",
  "./js/stationPrice.js",
  "./js/consent.js",
  "./js/providers/chargepoint.js",
  "./js/mapView.js",
  "./js/mapPrefs.js",
  "./js/priceCache.js",
  "./js/stationArea.js",
  "./js/startPrice.js",
  "./vendor/leaflet/leaflet.esm.min.js",
  "./vendor/leaflet/leaflet.css",
  "./vendor/tesseract/tesseract.esm.min.js",
  "./data/phevs.json",
  "./icons/icon.svg",
];

self.addEventListener("install", (event) => {
  // Fetch each asset fresh from the network (cache: "reload") so a previous
  // service worker can't poison the new cache with stale files during install.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  // Drop any other caches, including older versioned ones (sicc-v*).
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Only the calculator's own address may fall back to the cached app. The
// guides and the 404 page are other documents: index.html served under
// /guides/x/ renders the calculator with every relative asset path broken.
function isAppShell(request) {
  if (request.mode !== "navigate") return false;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  return (
    url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === `${scope.pathname}index.html`)
  );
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
      caches
        .match(request, { ignoreSearch: request.mode === "navigate" })
        .then((cached) => cached || (isAppShell(request) ? caches.match("./index.html") : undefined));
    const timer = setTimeout(
      () =>
        fromCache().then((cached) => {
          if (cached) resolve(cached);
        }),
      NET_TIMEOUT_MS,
    );
    fetch(request)
      .then((res) => {
        clearTimeout(timer);
        if (res?.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        if (res && res.status >= 500) fromCache().then((cached) => resolve(cached || res));
        else resolve(res);
      })
      .catch(() => {
        clearTimeout(timer);
        fromCache().then((cached) => resolve(cached || Response.error()));
      });
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // pass through cross-origin
  // Update-check pings bypass the worker entirely so they always hit the
  // network fresh and never land in the cache. See js/updateWatch.js.
  if (url.searchParams.has("__vcheck")) return;
  event.respondWith(networkFirst(request));
});

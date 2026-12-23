// updateWatch.js - offers a "Refresh" toast when a newer deploy is live; never
// reloads on its own.
// The deploy stamps its commit into version.json and into main.js's BUILD_COMMIT.
// The live commit is compared with the build this tab runs, not the first one it
// read, because a tab on an old cached main.js would take the server's commit as
// its own. "dev" (unstamped) compares with the first read instead.
// ?__vcheck=1 sends the request past the service worker (see service-worker.js).
const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000; // re-check every 15 min while open
// Every file main.js reaches belongs here, or Refresh can rebuild the page from
// the browser's stale copy of the missing one. test/assets.test.mjs pins this list.
const REFRESH_FILES = [
  "./index.html",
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
];

// The deployed commit, or null when there is no reliable answer (offline, or an
// unstamped deploy).
async function liveCommit() {
  try {
    const res = await fetch("./version.json?__vcheck=1", { cache: "no-store" });
    const commit = res.ok ? (await res.json())?.commit : null;
    return typeof commit === "string" && commit && commit !== "dev" ? commit : null;
  } catch {
    return null;
  }
}

export function setupUpdateWatch(buildCommit) {
  let running = buildCommit !== "dev" ? buildCommit : null;
  let toastVisible = false;
  let dismissed = false; // stay quiet for the rest of the session
  let lastCheck = 0;

  function showUpdateToast() {
    if (toastVisible) return;
    toastVisible = true;

    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");

    const text = document.createElement("span");
    text.className = "toast__text";
    text.textContent = "A new version is available.";

    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "toast__action";
    refresh.textContent = "Refresh";
    // GitHub Pages lets browsers keep files for 10 minutes, so a plain reload
    // soon after a deploy can rebuild the old app. Refetch each file past that
    // cache first (refreshing the service worker's copy too), for at most 4 s.
    // Waiting for headers is enough: Chrome, Firefox and WebKit were tested, and
    // none brought back the old copy of a download the reload cut short.
    refresh.addEventListener("click", () => {
      refresh.disabled = true;
      const refetched = REFRESH_FILES.map((u) => fetch(u, { cache: "reload" }).catch(() => {}));
      const giveUp = new Promise((done) => setTimeout(done, 4000));
      Promise.race([Promise.all(refetched), giveUp]).then(() => window.location.reload());
    });

    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast__dismiss";
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "\u2715";
    close.addEventListener("click", () => {
      dismissed = true;
      toastVisible = false;
      toast.remove();
    });

    toast.append(text, refresh, close);
    document.body.appendChild(toast);
  }

  async function check() {
    // One toast until the user acts, silence once dismissed, so many deploys a
    // day never stack toasts.
    if (dismissed || toastVisible) return;
    if (navigator.onLine === false) return;
    const now = Date.now();
    if (now - lastCheck < 60 * 1000) return; // debounce focus/interval bursts
    lastCheck = now;

    const commit = await liveCommit();
    if (!commit) return;
    if (running === null) running = commit;
    else if (commit !== running) showUpdateToast();
  }

  check();
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
}

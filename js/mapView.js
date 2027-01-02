// mapView.js - the charger map: chargers around the user on an OpenStreetMap
// map, each pin colored by whether charging there beats gas for the user's
// car, gas price and stop, with a filter, a list, and each charger's result
// card and directions. Loaded on its own by main.js, so a failure here leaves
// the calculator working.
//
// Nothing is sent until the user agrees, here, to the map tiles and to each
// price network the map asks (mapPrefs.js, read again before every search).
// A search asks each network for the chargers in the map's box, once, when
// the user asks; moving the map only shows "Search here". Prices are looked
// up a few at a time (stationArea.js), kept on the phone (priceCache.js),
// and judged by chargeResult.js, the calculator's own pricing.

import { $ } from "./ui.js";
import { PROVIDERS, planStationPrice } from "./stationPrice.js";
import { rememberedChoices, rememberChoices } from "./consent.js";
import { distanceText } from "./units.js";
import {
  agree,
  closeInstallTip,
  installTipClosed,
  loadFilters,
  notAgreed,
  saveFilters,
  stopMapConsent,
} from "./mapPrefs.js";
import * as priceCache from "./priceCache.js";
import { track } from "./analytics.js";
import {
  SHOW,
  cleanFilters,
  factLines,
  mergeFacts,
  groupOf,
  judge,
  kmBetween,
  lookupOrder,
  mergeNear,
  networkFilters,
  pinOf,
  priceSig,
  runQueue,
  shadeOf,
  shows,
  sortRows,
  spreadShades,
  tallyOf,
} from "./stationArea.js";
import { startJudge } from "./startPrice.js";
const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
// And the place search: our Worker (worker/), which lines up every user's
// searches for OpenStreetMap's Nominatim, one a second for the whole site.
const PLACES = "https://places.shouldichargemycar.workers.dev/search";
const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors &middot; <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Fix the map</a>';
// Price lookups started by one search, one per group; more by "Check more" or a tap.
const PER_SEARCH = 100;
// A charger its network's map marks free, shown free until its price is checked.
const FREE_GUESS = { state: "ok", verdict: "worth", savingsPct: 100, free: true, short: null };
// What a charger not yet looked up shows: Free as its map says, or pricier
// than gas when its starting price (entry.start, startJudge) alone already is.
function guessOf(e) {
  if (e.station.free) return FREE_GUESS;
  if (e.start?.verdict !== "gas") return null;
  return { state: "ok", verdict: "gas", savingsPct: e.start.savingsPct, free: false, short: null, start: true };
}
function setGuess(e) {
  const judged = guessOf(e);
  Object.assign(e, { judged, guess: Boolean(judged), from: null });
}
const START_ZOOM = 16;
// Below this zoom, pins give way to a count per area and no price is looked up.
// A phone's narrow map shows about as much ground at 13 as a laptop's at 14.
const bubblesBelow = () => (map.getSize().x < 600 ? 13 : 14);
const zoomedOut = () => map.getZoom() < bubblesBelow();
const NORTH_AMERICA = [45, -100];
const LOCATION = { enableHighAccuracy: false, maximumAge: 60000, timeout: 20000 };
const LOCATE_ICON =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2"/></svg>';
const SHOW_NAMES = {
  worth: "Worth it",
  25: "25%+ cheaper",
  50: "50%+ cheaper",
  free: "Free only",
  custom: "Custom",
  all: "All chargers",
};

let opts = null;
let L = null; // Leaflet, loaded on first open
let map = null;
let pinLayer = null;
let filters = loadFilters();
// provider:id -> { station, provider, group, info, checkedAt, liveAt, plan, judged, guess, from }
const entries = new Map();
const groups = new Map(); // group -> { lead, sig, varies }
const looking = new Set(); // provider:id looked up or on the way
let run = null; // { controller, center }
let searchedAt = null; // { lat, lon, zoom } of the last search
let clusterLayer = null;
// The blue dot where the phone last said it is.
let you = null;
let shownKey = null; // the charger in the details sheet
// The charger last opened, marked on the map until another is, the map is tapped, or a new search.
let chosenKey = null;
let pinGroups = new Map(); // entry -> the entries sharing its pin
// Each opening of the map, so a location or Leaflet arriving after a close does nothing.
let openings = 0;
// Agreed this visit when the yes couldn't be stored: it still counts until the page closes.
const agreedNow = new Set();
let pricing = false; // a price queue is running; "Check more" waits for it
// Lookups from the details sheet, outside any search: stopped on close or stop.
let sheetLookups = new AbortController();
// Places found this visit, by what was typed, so the same place isn't asked twice.
const places = new Map();
let findingPlace = false;
// No second live check of a charger within a minute of its last lookup.
const LIVE_WAIT_MS = 60000;
let liveTimer = null;
let judgedAt = 0;
let freshTimer = null;
// When each charger was last asked, by any lookup, whether it answered or not; kept past a new list.
const askedAt = new Map();

// The charger facts' icons: plug, clock, building, people.
const FACT_ICONS = {
  plug: '<path d="M12 22v-5M9 8V2M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  now: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  owner:
    '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
  access:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
};

const keyOf = (s) => `${s.provider}:${s.id}`;
// Whose charger it is, for the screen: another network's, or the provider's own.
const networkOf = (e) => e.station.network || e.provider.label;
const nameOf = (s) => `${s.site}${s.label ? ` \u00b7 ${s.label}` : ""}`;
// Whether any network asked lists others' chargers too, for the filter's switch
// (which an older stationArea.js beside this file doesn't know).
const hasOthers = () => filters.others !== undefined && mapNetworks().some((p) => p.can.others);
const mapNetworks = () => PROVIDERS.filter((p) => p.can?.map && typeof p.mapSearch === "function");
const recipients = () => ["osm", ...mapNetworks().map((p) => p.id)];
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const installed = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone;
// iPadOS Safari says it's a Mac by default; a touch screen gives it away.
const apple = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
// Who the map still needs a yes from before it may send anything.
const unagreed = () => notAgreed(recipients()).filter((id) => !agreedNow.has(id));
const isOpen = (opening) => opening === openings && $("mapView").open;
// Leaflet's own flag: the map has a place and zoom, so it can say what's on screen.
const ready = () => Boolean(map?._loaded);
const say = (text) => {
  $("mapStatus").textContent = text;
  // The low sheet ends at the first charger, so a status line coming or going moves it.
  if (stop === "low") placeSheet();
};

// --- Opening and agreeing ----------------------------------------------------------

function open() {
  // Counted on the tap, before any agreement: nothing has been sent anywhere.
  track("map-tapped");
  openings += 1;
  sheetLookups = new AbortController();
  // Read while the map and the location load, so it costs no wait.
  priceCache.load();
  // An installed app asks to keep its saved prices; a browser tab doesn't, as Firefox would ask the user.
  if (installed()) navigator.storage?.persist?.().catch(() => {});
  $("mapBasis").textContent = `For ${trip().basis}`;
  $("mapView").showModal();
  // The car, gas price or stop may have changed since the map was last open.
  rejudge();
  clearInterval(freshTimer);
  // Checked often, so a verdict judged just after a tick isn't left two minutes.
  freshTimer = setInterval(freshen, 15000);
  const ask = unagreed();
  if (ask.length) return showAsk(ask);
  start();
}

function showAsk(ids) {
  const networks = mapNetworks().filter((p) => ids.includes(p.id));
  const parts = [];
  if (ids.includes("osm"))
    parts.push(
      "the map's pictures come from OpenStreetMap's servers, which see the area you look at; a place you type goes through this site's Cloudflare service to OpenStreetMap's place search",
    );
  if (networks.length)
    parts.push(
      `to find chargers and their prices, this sends the map's area (to about 100 m), your map filters and the chargers' numbers to ${networks.map((p) => p.servers ?? p.recipient).join(" and ")}`,
    );
  $("mapAskText").textContent =
    `To show the map, ${parts.join("; and ")}. Only while the map is open. Prices it finds are kept on this device for up to 100 days, so they show at once next time; Turn off the price map deletes them. ${[...new Set(networks.map((p) => p.area).filter(Boolean))].join(", ")} only.`;
  $("mapAsk").hidden = false;
  $("mapBody").hidden = true;
  $("mapAskYes").focus();
}

function start() {
  track("map-started");
  $("mapAsk").hidden = true;
  $("mapBody").hidden = false;
  placeSheet("low");
  if (navigator.onLine === false) return say("You're offline. The map needs a connection; the calculator still works.");
  say("Loading the map\u2026");
  const opening = openings;
  loadLeaflet()
    .then(() => {
      if (!isOpen(opening)) return;
      makeMap();
      locate(opening);
    })
    .catch(() => say("The map couldn't load. Check your connection and try again."));
}

async function loadLeaflet() {
  if (L) return;
  if (!document.querySelector("link[data-leaflet]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "./vendor/leaflet/leaflet.css";
    css.dataset.leaflet = "";
    document.head.append(css);
  }
  L = await import("../vendor/leaflet/leaflet.esm.min.js");
}

function makeMap() {
  if (map) {
    map.invalidateSize();
    return;
  }
  map = L.map($("mapBox"), { zoomControl: false, attributionControl: false, zoomSnap: 1 });
  // Back to where the phone is, and a search there; low on the right, in
  // thumb's reach, under + and -, which Leaflet stacks above it, added later.
  const back = L.control({ position: "bottomright" });
  back.onAdd = () => {
    const bar = L.DomUtil.create("div", "leaflet-bar");
    const btn = L.DomUtil.create("button", "map-locate", bar);
    btn.type = "button";
    btn.id = "mapLocateBtn";
    btn.title = "Show where I am";
    btn.setAttribute("aria-label", "Show where I am and search there");
    btn.innerHTML = LOCATE_ICON;
    L.DomEvent.disableClickPropagation(bar);
    // Not found, the map stays put, unlike on opening, where it has nowhere to be.
    btn.addEventListener("click", () => {
      // The map may have been turned off in another tab since.
      if (unagreed().length) return showAsk(unagreed());
      locate(openings, () => say("Your location didn't come through."));
    });
    return bar;
  };
  back.addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  L.control.attribution({ prefix: false, position: "bottomleft" }).addAttribution(ATTRIBUTION).addTo(map);
  L.tileLayer(TILES, { maxZoom: 19, className: "map-tiles" }).addTo(map);
  pinLayer = L.layerGroup().addTo(map);
  clusterLayer = L.layerGroup().addTo(map);
  // Pins merge by how close they look, and shade by what's on screen: both
  // are worked out again when the map stops, never while it moves. A pan that
  // came to nothing still ends a move (Leaflet's panBy): redrawn, focus would
  // go back to the same pin, whose pan-on-focus would end another, forever.
  let stoppedAt = null;
  map.on("moveend", () => {
    offerSearch();
    const at = `${map.getCenter()}|${map.getZoom()}`;
    if (at === stoppedAt) return;
    stoppedAt = at;
    render();
  });
  // A tap on the map itself, not a pin, lets go of the chosen charger.
  map.on("click", () => {
    if (!chosenKey) return;
    chosenKey = null;
    render();
  });
}

function locate(opening, failed = nowhere) {
  if (typeof navigator.geolocation?.getCurrentPosition !== "function") return failed();
  say("Finding where you are\u2026");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (!isOpen(opening)) return;
      // Turned off in another tab while the phone was finding itself.
      if (unagreed().length) return showAsk(unagreed());
      const at = [pos.coords.latitude, pos.coords.longitude];
      showYou(at);
      map.setView(at, START_ZOOM, { animate: false });
      search();
    },
    () => {
      if (isOpen(opening)) failed();
    },
    LOCATION,
  );
}

// Not kept past Turn off or Reset, nor shown where the phone can't say now.
function forgetYou() {
  you?.remove();
  you = null;
}

// Under the pins, and not a target: taps go through to the map.
function showYou(at) {
  if (you) return you.setLatLng(at);
  you = L.marker(at, {
    icon: L.divIcon({
      html: '<span class="map-you" role="img" aria-label="You are here"></span>',
      className: "map-pin-wrap",
      iconSize: null,
    }),
    interactive: false,
    keyboard: false,
    zIndexOffset: -1000,
  }).addTo(map);
}

function nowhere() {
  forgetYou();
  map.setView(NORTH_AMERICA, 4, { animate: false });
  say(
    "Your location didn't come through. Find a place above, or move the map to where you want to charge, then tap Zoom in to check prices.",
  );
  $("mapSearchBtn").hidden = false;
}

// A typed place, found through our Worker by OpenStreetMap's Nominatim when
// the user asks (its rules forbid search-as-you-type), then searched for chargers.
async function findPlace(event) {
  event.preventDefault();
  const typed = $("mapPlace").value.trim().replace(/\s+/g, " ");
  const key = typed.toLowerCase();
  if (!typed || !map || findingPlace) return;
  const opening = openings;
  findingPlace = true;
  say("Finding that place\u2026");
  try {
    if (!places.has(key)) {
      const res = await fetch(`${PLACES}?q=${encodeURIComponent(typed)}`, { signal: sheetLookups.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const found = await res.json();
      const lat = Number(found?.[0]?.lat);
      const lon = Number(found?.[0]?.lon);
      places.set(key, Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null);
    }
    if (!isOpen(opening)) return;
    const place = places.get(key);
    if (!place) return say("That place wasn't found. Try a full address, a city, or a ZIP code.");
    $("mapPlace").blur();
    map.setView([place.lat, place.lon], START_ZOOM, { animate: false });
    search();
  } catch {
    if (isOpen(opening)) say("The place search didn't work. Check your connection and try again.");
  } finally {
    findingPlace = false;
  }
}

// "Search here" appears once the map shows a different place than was searched.
// Zoomed out, where no price is checked, it says so and zooms in (searchHere).
function offerSearch() {
  const btn = $("mapSearchBtn");
  const out = zoomedOut();
  btn.textContent = out ? "Zoom in to check prices" : "Search here";
  if (out) btn.hidden = false;
  if (out || !searchedAt) return;
  const c = map.getCenter();
  const moved = kmBetween(searchedAt, { lat: c.lat, lon: c.lng }) > 0.3 || map.getZoom() !== searchedAt.zoom;
  btn.hidden = !moved;
}

function searchHere() {
  if (!zoomedOut()) return search();
  track("map-zoom-in");
  // Listened for first: a jump that doesn't animate ends inside setZoom.
  map.once("moveend", search);
  map.setZoom(bubblesBelow(), { animate: !reduceMotion() });
}

// --- Searching and pricing ---------------------------------------------------------

function stopRun() {
  run?.controller.abort();
  run = null;
  pricing = false;
  // Its lookups not yet started are the next search's to make.
  release([...looking]);
}

// Claimed but never started, or failed: free to be asked again.
function release(keys) {
  for (const key of keys) {
    const e = entries.get(key);
    if (e && !e.info && !e.inflight) looking.delete(key);
  }
}

async function search() {
  // A cluster's zoom can end after the map closed: nothing is sent then.
  if (!ready() || !$("mapView").open) return;
  stopRun();
  chosenKey = null;
  $("mapSearchBtn").hidden = true;
  const c = map.getCenter();
  const center = { lat: c.lat, lon: c.lng };
  searchedAt = { ...center, zoom: map.getZoom() };
  const networks = mapNetworks().filter((p) => p.covers(center));
  if (!networks.length) {
    const areas = [
      ...new Set(
        mapNetworks()
          .map((p) => p.area)
          .filter(Boolean),
      ),
    ].join(", ");
    return say(`Charger prices on the map work in the ${areas || "networks' areas"} only.`);
  }
  if (unagreed().length) return showAsk(unagreed());
  const controller = new AbortController();
  run = { controller, center };
  const mine = run;
  const b = map.getBounds();
  const bounds = { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
  const size = map.getSize();
  say("Finding chargers\u2026");
  const allowed = () => run === mine && !unagreed().length;
  const answers = await Promise.allSettled(
    networks.map((p) =>
      p.mapSearch(bounds, networkFilters(filters), {
        signal: controller.signal,
        allowed,
        size: { width: size.x, height: size.y },
      }),
    ),
  );
  if (run !== mine) return;
  // Alarms: its unofficial API may have changed, or it is slowing this site down
  // (shortcut: one network, as in nearImport.js).
  if (answers.some((a) => a.reason?.kind === "shape")) track("chargepoint-unreadable");
  if (answers.some((a) => a.reason?.kind === "busy")) track("chargepoint-busy");
  // Its older map path broke and v2 answered: the map fills, without starting prices.
  if (answers.some((a) => a.value?.fellBack)) track("chargepoint-legacy-failed");
  const found = [];
  const clusters = [];
  let partial = false;
  answers.forEach((a, i) => {
    if (a.status !== "fulfilled") {
      partial = true;
      return;
    }
    clusters.push(...a.value.clusters);
    partial = partial || a.value.partial;
    for (const s of a.value.stations) {
      const provider = networks[i];
      const key = keyOf(s);
      // Known: the map's newest word on it (free ports, free to use) replaces the last.
      const known = entries.get(key);
      if (known) known.station = s;
      else entries.set(key, { station: s, provider, group: groupOf(s, provider) });
      found.push(s);
    }
  });
  await priceCache.load();
  if (run !== mine) return;
  const saved = found.map((s) => entries.get(keyOf(s))).filter(hydrate);
  // Saved prices, and a priced group's price for its chargers new to this search.
  const leads = found.map((s) => entries.get(groups.get(entries.get(keyOf(s)).group)?.lead)).filter(Boolean);
  for (const e of new Set([...saved, ...leads])) spreadGroupPrice(e);
  // A guess follows the map's newest word: one no longer free or pricier loses it.
  const t = trip();
  for (const s of found) {
    const e = entries.get(keyOf(s));
    e.start = startJudge(s, t);
    if (!e.judged || e.guess) setGuess(e);
  }
  drawClusters(clusters);
  if (answers.every((a) => a.status === "rejected")) {
    const busy = answers.some((a) => a.reason?.kind === "busy");
    return say(busy ? "The network is busy. Try again in a minute." : "Chargers couldn't be found. Try again.");
  }
  if (!found.length) {
    render();
    return say(clusters.length ? "Zoom in to see chargers and their prices." : "No chargers were found here.");
  }
  const note = partial ? " Some chargers may be missing." : "";
  render(note);
  await price(found, center, PER_SEARCH, note);
}

// A charger's price saved on this phone, used as is; true when there was one.
function hydrate(entry) {
  if (entry.info) return false;
  const saved = priceCache.get(entry.provider, entry.station);
  if (!saved) return false;
  Object.assign(entry, { info: saved.info, checkedAt: saved.savedAt });
  judgeEntry(entry);
  return true;
}

// How much a charger needs a lookup (lookupOrder), least first: not at all (it
// has a price, or its starting price already loses to gas: only a tap looks it
// up), its starting price beats gas, nothing known, its map says free, another
// network's.
function needOf(s) {
  const e = entries.get(keyOf(s));
  if ((e.judged && !e.guess) || e.judged?.start) return 0;
  // The provider's own chargers keep their place in the budget.
  if (e.station.partner) return 4;
  if (e.station.free) return 3;
  return e.start?.verdict === "worth" ? 1 : 2;
}
// A group's chargers share a lookup, unless one turned out different.
const unitOf = (s) => {
  const e = entries.get(keyOf(s));
  return groups.get(e.group)?.varies ? keyOf(s) : e.group;
};

// Looks up to `budget` of `stations`, each network at its own pace; a busy
// network is waited out twice (runQueue), then stops only its own lookups.
async function price(stations, center, budget, note = "") {
  const mine = run;
  // Zoomed out, where pins give way to counts, no prices are looked up.
  if (zoomedOut()) {
    say(`Zoom in to check prices.${note}`);
    return render(note);
  }
  const order = lookupOrder(stations, center, looking, unitOf, needOf).slice(0, budget);
  if (!order.length) {
    say(note.trim());
    return render(note);
  }
  // Claimed now, not when each starts, so nothing is queued twice.
  for (const s of order) looking.add(keyOf(s));
  pricing = true;
  let done = 0;
  const progress = () => say(`Checking prices: ${done} of ${order.length}\u2026${note}`);
  progress();
  render(note);
  const busyNames = [];
  await Promise.all(
    mapNetworks().map(async (p) => {
      const mineOnly = order.filter((s) => s.provider === p.id);
      if (!mineOnly.length) return;
      const got = await runQueue(
        mineOnly,
        async (s) => {
          // Zoomed out meanwhile: the rest wait for a search closer in.
          if (zoomedOut()) return say(`Zoom in to check prices.${note}`);
          await lookUp(entries.get(keyOf(s)), mine.controller.signal);
          done += 1;
          if (run === mine) progress();
        },
        { ...p.pace, signal: mine.controller.signal },
      );
      if (got.busy) busyNames.push(p.label);
    }),
  );
  // A new search or a cleared list owns the claims and the queue by now.
  if (run !== mine) return;
  pricing = false;
  // Claimed but never started (busy): free for the next one.
  release(order.map(keyOf));
  render(note);
  say(
    busyNames.length
      ? `${busyNames.join(" and ")} is busy, so some prices weren't checked. Tap a gray charger to try it.${note}`
      : note.trim(),
  );
}

// One charger's own price, asked once: a second call waits on the first.
// Busy is thrown, for the queue to stop; any other failure leaves it gray.
// A saved price is asked again only when `force`d live.
function lookUp(entry, signal, { force = false } = {}) {
  if (entry.info && !force) return Promise.resolve();
  if (!entry.inflight) {
    entry.inflight = fetchInfo(entry, signal).finally(() => {
      entry.inflight = null;
      if (shownKey === keyOf(entry.station)) paintSource(entry);
    });
  }
  return entry.inflight;
}

async function fetchInfo(entry, signal) {
  const key = keyOf(entry.station);
  // The agreement is read again before every send, as for the map search.
  if (signal.aborted || !$("mapView").open || unagreed().length) {
    looking.delete(key);
    return;
  }
  looking.add(key);
  entry.failed = false;
  askedAt.set(key, Date.now());
  try {
    entry.info = await entry.provider.stationInfo(entry.station, { signal });
    const now = Date.now();
    Object.assign(entry, { checkedAt: now, liveAt: now });
    // Not if the map was turned off meanwhile, in another tab: its prices were just deleted.
    if (!unagreed().length) priceCache.put(entry.provider, entry.station, entry.info);
  } catch (error) {
    looking.delete(key);
    if (error?.kind === "busy") {
      track("chargepoint-busy");
      throw error;
    }
    if (error?.kind === "shape") track("chargepoint-unreadable");
    // A lookup stopped by a new search or a close didn't fail.
    if (!signal.aborted) entry.failed = true;
    render();
    if (shownKey === key) showDetails(entry, { refresh: true });
    return;
  }
  judgeEntry(entry);
  spreadGroupPrice(entry);
  render();
  // The charger shown, or one sharing its price.
  const shown = entries.get(shownKey);
  if (shown && (shownKey === key || shown.group === entry.group)) {
    showDetails(shown, { refresh: true });
    // Its group's price just split from it: it's looked up on its own.
    if (!shown.judged || shown.guess) lookUpShown(shown);
  }
}

// --- Judging ---------------------------------------------------------------------

function trip() {
  return opts.context();
}

function choicesFor(provider) {
  const allowed = {};
  for (const c of provider.START ? [provider.START] : []) allowed[c.id] = c.options.map((o) => o.id);
  return rememberedChoices(provider.id, allowed);
}

function judgeEntry(entry) {
  if (!entry.info) return;
  const t = trip();
  const quote = entry.provider.quote(entry.info, { choices: choicesFor(entry.provider) });
  entry.plan = planStationPrice(quote, t.cur, { speedSettable: t.speedSettable });
  entry.judged = judge(entry.plan, entry.station, { ...t, savedAt: entry.checkedAt });
  entry.guess = false;
  entry.from = null;
  if (entry.judged.state === "choice") askChoice(entry.provider, quote.choices);
}

// A group's first price is its chargers' price (the sheet says whose); one
// that turns out different takes it away from the rest, to be checked alone.
function spreadGroupPrice(entry) {
  const g = groups.get(entry.group) ?? { lead: null, sig: null, varies: false };
  groups.set(entry.group, g);
  const sig = priceSig(entry.plan);
  // The lead's own new price is the group's, unless a charger checked on its own
  // says otherwise; another charger's different one splits it.
  if (!g.lead || g.lead === keyOf(entry.station)) {
    Object.assign(g, { lead: keyOf(entry.station), sig });
    for (const o of entries.values())
      if (o !== entry && o.group === entry.group && o.info && priceSig(o.plan) !== sig) g.varies = true;
  } else if (g.sig !== sig) g.varies = true;
  for (const other of entries.values()) {
    if (other.group !== entry.group || other.info) continue;
    const lead = entries.get(g.lead);
    if (g.varies || !lead?.judged) setGuess(other);
    else Object.assign(other, { judged: lead.judged, plan: lead.plan, guess: false, from: lead.station });
  }
}

// Everything judged again from what's kept: the car, gas price, stop or way
// of paying changed. No request is sent.
function rejudge({ draw = true } = {}) {
  judgedAt = Date.now();
  groups.clear();
  const t = trip();
  for (const e of entries.values()) {
    if (e.info) judgeEntry(e);
    else {
      e.start = startJudge(e.station, t);
      setGuess(e);
    }
  }
  for (const e of entries.values()) if (e.info) spreadGroupPrice(e);
  if (draw) render();
}

// A verdict depends on the time (time-of-day prices, a fee's hours), so it's
// judged again from what's kept, sending nothing, once a minute while the map
// is on screen and before a sheet opens. Pins are redrawn only if one changed,
// so a screen reader isn't read the same list every minute. Equal pin texts
// pass the same filters (shows() rounds as the pin does).
function freshen() {
  if (!$("mapView").open || document.hidden || Date.now() - judgedAt < 60000) return;
  const pins = () => [...entries.values()].map((e) => pinOf(e).text).join("|");
  const was = pins();
  rejudge({ draw: false });
  if (pins() !== was) render();
  const shown = entries.get(shownKey);
  if (shown && $("mapDetail").open) showDetails(shown, { refresh: true });
}

function askChoice(provider, choices) {
  const c = choices?.[0];
  const box = $("mapChoice");
  if (!c || !box.hidden) return;
  $("mapChoiceText").textContent = `${c.label} (${provider.label})`;
  const buttons = c.options.map((o) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pill shot__btn";
    b.textContent = o.label;
    b.addEventListener("click", () => {
      rememberChoices(provider.id, { [c.id]: o.id });
      box.hidden = true;
      rejudge();
    });
    return b;
  });
  $("mapChoiceOptions").replaceChildren(...buttons);
  box.hidden = false;
}

// --- Drawing ---------------------------------------------------------------------

function visibleEntries() {
  if (!ready()) return [];
  const b = map.getBounds();
  return [...entries.values()].filter((e) => b.contains([e.station.lat, e.station.lon]));
}

function countText() {
  const inView = visibleEntries();
  const shown = inView.filter((e) => shows(e, filters)).length;
  const unchecked = inView.filter((e) => !e.judged || e.guess).length;
  return `${shown} shown \u00b7 ${inView.length - shown} hidden${unchecked ? ` \u00b7 ${unchecked} not checked` : ""}`;
}

function pinElement(entry, here = 1, shade = null) {
  const pin = pinOf(entry);
  const el = document.createElement("span");
  el.className = `map-pin map-pin--${pin.tone}${entry.station.limited ? " map-pin--limited" : ""}`;
  // The theme picks between the light and the dark-map colors (styles.css).
  if (shade) {
    el.style.setProperty("--pin", shade.fill);
    el.style.setProperty("--ink", shade.text);
    if (shade.dimFill) {
      el.style.setProperty("--pin-dim", shade.dimFill);
      el.style.setProperty("--ink-dim", shade.dimText);
    }
  }
  el.textContent = pin.text;
  if (pin.sub) el.append(small(pin.sub));
  if (here > 1) {
    const n = document.createElement("span");
    n.className = "map-pin__n";
    n.textContent = `\u00d7${here}`;
    el.append(n);
  }
  return el;
}

// Bigger, standing on a point at its place and named, as a map app marks a chosen place.
function markChosen(pin, entry) {
  pin.classList.add("map-pin--chosen");
  const name = document.createElement("b");
  name.className = "map-pin__name";
  name.textContent = entry.station.site;
  name.append(small(networkOf(entry)));
  pin.append(name);
}

function small(text) {
  const el = document.createElement("small");
  el.textContent = text;
  return el;
}

// A list row: the charger's pin and name, and under it `under` (its network and how far).
function rowButton(entry, under, say) {
  const s = entry.station;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "map-row";
  const name = document.createElement("span");
  name.className = "map-row__name";
  name.textContent = nameOf(s);
  name.append(small(under));
  btn.append(pinElement(entry), name);
  btn.setAttribute("aria-label", say);
  btn.addEventListener("click", () => showDetails(entry));
  return btn;
}

function spoken(entry) {
  const s = entry.station;
  const pin = pinOf(entry);
  return `${s.site}${s.label ? ` ${s.label}` : ""}, ${networkOf(entry)}, ${pin.say}${s.limited ? ", not open to everyone" : ""}`;
}

// The pin or row for a charger, found by key, to keep or give back focus.
const elementFor = (key, within = document) =>
  [...within.querySelectorAll("[data-key]")].find((el) => el.dataset.key === key);

function render(note = "") {
  if (!ready()) return;
  // Every price that arrives redraws the pins and list; focus stays on the same charger.
  const focusKey = document.activeElement?.dataset?.key;
  const focusInList = $("mapList").contains(document.activeElement);
  const focusInMap = $("mapBox").contains(document.activeElement);
  pinLayer.clearLayers();
  // Pins that would overlap share one, led by the best, so a garage isn't a pile.
  pinGroups = new Map();
  const out = zoomedOut();
  // Only what's on or near the screen is drawn: earlier searches can leave thousands.
  const near = map.getBounds().pad(0.5);
  const around = [...entries.values()].filter((e) => near.contains([e.station.lat, e.station.lon]));
  if (out) drawTallies(around);
  const shown = out ? [] : around.filter((e) => shows(e, filters));
  const sites = mergeNear(shown, (e) => map.latLngToLayerPoint([e.station.lat, e.station.lon]), rank);
  // The chosen charger leads its pin, marked; the rest are led by their best.
  const leadOf = (site) => site.find((e) => keyOf(e.station) === chosenKey) ?? site[0];
  const shades = shadesOnScreen(sites.map(leadOf));
  for (const site of sites) {
    for (const e of site) pinGroups.set(e, site);
    const best = leadOf(site);
    const chosen = keyOf(best.station) === chosenKey;
    const label = `${spoken(best)}${chosen ? ", selected" : ""}${site.length > 1 ? `, ${best === site[0] ? "best" : "one"} of ${site.length} chargers here` : ""}`;
    const pin = pinElement(best, site.length, shades.get(best));
    if (chosen) markChosen(pin, best);
    const icon = L.divIcon({ html: pin, className: "map-pin-wrap", iconSize: null });
    const marker = L.marker([best.station.lat, best.station.lon], {
      icon,
      keyboard: true,
      title: label,
      zIndexOffset: chosen ? 1000 : 0,
    });
    onActivate(marker, () => showDetails(best));
    marker.on("add", () => {
      const el = marker.getElement();
      el?.setAttribute("aria-label", label);
      if (el) el.dataset.key = keyOf(best.station);
    });
    pinLayer.addLayer(marker);
  }
  renderList();
  $("mapCount").textContent = countText() + note;
  const unchecked = visibleEntries().filter((e) => needOf(e.station) && !looking.has(keyOf(e.station))).length;
  $("mapMoreBtn").hidden = !unchecked || !run || pricing || out;
  $("mapShowAllBtn").hidden = filters.show === "all";
  paintInstallTip();
  if (stop === "low") placeSheet();
  if (focusKey && focusInList) elementFor(focusKey, $("mapList"))?.focus({ preventScroll: true });
  // A zoom swaps pins and bubbles: focus moves to the same charger's pin or area, else the map.
  const bare = focusKey?.replace(/^area:/, "");
  if (focusKey && focusInMap)
    (
      elementFor(focusKey, $("mapBox")) ??
      elementFor(bare, $("mapBox")) ??
      elementFor(`area:${bare}`, $("mapBox")) ??
      $("mapBox")
    ).focus({ preventScroll: true });
}

// iPhones and iPads, in any browser (they share Safari's engine), clear a
// site's saved data after a week away unless it's on the Home Screen: said
// once, after prices show, until closed.
function paintInstallTip() {
  const tip = $("mapInstallTip");
  if (!tip) return;
  const priced = [...entries.values()].some((e) => e.judged && !e.guess);
  tip.hidden = !priced || !apple() || installed() || installTipClosed();
}

// Leaflet's keyboard markers are focusable buttons, but Enter only opens its
// popups; this makes Enter and Space do what a tap does.
function onActivate(marker, act) {
  marker.on("click", act);
  marker.on("keypress", (e) => {
    if (e.originalEvent.key !== "Enter" && e.originalEvent.key !== " ") return;
    e.originalEvent.preventDefault();
    act();
  });
}

// Each color's pins on screen, shaded by how they compare: greens darker the
// cheaper, reds deeper the pricier. A toss-up leans by its own saving against
// gas (the toss-up band is 5% each way), so a lone one still says which side it's on.
function shadesOnScreen(pins) {
  const view = map.getBounds();
  const shades = new Map();
  for (const tone of ["worth", "close", "gas"]) {
    const mine = pins.filter((e) => pinOf(e).tone === tone && view.contains([e.station.lat, e.station.lon]));
    const at =
      tone === "close"
        ? mine.map((e) => Math.min(1, Math.max(0, 0.5 + rank(e) / 10)))
        : spreadShades(mine.map((e) => (tone === "gas" ? -rank(e) : rank(e))));
    mine.forEach((e, i) => {
      shades.set(e, shadeOf(tone, at[i]));
    });
  }
  return shades;
}

const filterName = () => `${SHOW_NAMES[filters.show]}${filters.show === "custom" ? ` ${filters.customPct}%+` : ""}`;

// Zoomed out, every known charger counts into a bubble for its area, the
// hidden ones too; a tap zooms in on that area's chargers.
function drawTallies(around) {
  const point = (e) => map.latLngToLayerPoint([e.station.lat, e.station.lon]);
  for (const area of mergeNear(around, point, rank, 120, 60)) {
    const tally = tallyOf(area, filters, filterName());
    const el = document.createElement("span");
    el.className = `map-cluster map-tally--${tally.tone}`;
    el.textContent = tally.text;
    const at = area[0].station;
    const marker = L.marker([at.lat, at.lon], {
      icon: L.divIcon({ html: el, className: "map-pin-wrap", iconSize: null }),
      keyboard: true,
      title: `${tally.say}, zoom in`,
    });
    onActivate(marker, () =>
      map.fitBounds(
        area.map((e) => [e.station.lat, e.station.lon]),
        { maxZoom: START_ZOOM, padding: [40, 40], animate: !reduceMotion() },
      ),
    );
    // Leaflet names a marker by its text; the label says it in full.
    marker.on("add", () => {
      const el = marker.getElement();
      el?.setAttribute("aria-label", `${tally.say}, zoom in`);
      if (el) el.dataset.key = `area:${keyOf(at)}`;
    });
    pinLayer.addLayer(marker);
  }
}

function renderList() {
  const rows = sortRows(
    visibleEntries().filter((e) => shows(e, filters)),
    filters.sort,
    rank,
    kmFrom,
    (e) => pinOf(e).tone,
  );
  // It showed a real price, not only a guessed Free.
  if (rows.some((e) => e.judged?.state === "ok" && !e.guess)) track("map-priced");
  $("mapList").replaceChildren(
    ...rows.map((e) => {
      const li = document.createElement("li");
      const far = distanceText(kmFrom(e), trip().units);
      const btn = rowButton(e, [networkOf(e), far].filter(Boolean).join(" \u00b7 "), `${spoken(e)}, ${far}`);
      btn.dataset.key = keyOf(e.station);
      li.append(btn);
      return li;
    }),
  );
}

const rank = (e) =>
  e.judged?.state === "ok" ? (e.judged.short ? e.judged.short.pct : e.judged.savingsPct) : -Infinity;
const kmFrom = (e) => (run?.center || searchedAt ? kmBetween(run?.center ?? searchedAt, e.station) : Number.NaN);

function drawClusters(clusters) {
  clusterLayer.clearLayers();
  for (const c of clusters) {
    const el = document.createElement("span");
    el.className = "map-cluster";
    el.textContent = String(c.count);
    const marker = L.marker([c.lat, c.lon], {
      icon: L.divIcon({ html: el, className: "map-pin-wrap", iconSize: null }),
      keyboard: true,
      title: `${c.count} chargers here, zoom in`,
    });
    // A tap on a cluster is a request to look there: zoom in and search.
    // Listened for first: a jump that doesn't animate ends inside setView.
    onActivate(marker, () => {
      map.once("moveend", search);
      map.setView([c.lat, c.lon], Math.max(map.getZoom() + 2, START_ZOOM), { animate: !reduceMotion() });
    });
    clusterLayer.addLayer(marker);
  }
}

// --- The list's sheet (phones) --------------------------------------------------

// On a phone the list is a sheet over the full-screen map, at one of three
// heights: low (its head down to the first charger), half the map, or all of
// it but the search bar. A tap on its grip steps through them, so nothing
// needs a drag (WCAG 2.5.7); the grip and the head can be dragged too.
const STOPS = ["low", "half", "full"];
const GRIP_SAYS = { low: "Show more of the list", half: "Show the whole list", full: "Show the map" };
// What the whole list leaves of the map: the search bar.
const FULL_GAP = 64;
let stop = "low";
let dragging = false;
const sheetOn = () => window.matchMedia?.("(max-width: 899px)").matches;

function stopHeight(at) {
  const room = $("mapBody").clientHeight;
  if (at === "full") return room - FULL_GAP;
  if (at === "half") return Math.round(room / 2);
  const row = $("mapList").firstElementChild;
  const low = row ? row.offsetTop + row.offsetHeight : $("mapList").offsetTop;
  return Math.min(low + 4, Math.round(room / 2));
}

function sizeSheet(h) {
  $("mapSheet").style.height = `${h}px`;
  // The map's own buttons and credit ride just above it (styles.css).
  $("mapBody").style.setProperty("--sheet", `${h}px`);
}

function placeSheet(at = stop) {
  stop = at;
  if (!sheetOn()) return;
  if (at === "low") $("mapSheet").querySelector(".map-sheet__body").scrollTop = 0;
  sizeSheet(stopHeight(at));
  $("mapBody").dataset.sheet = at;
  $("mapSheetBtn").setAttribute("aria-label", GRIP_SAYS[at]);
  if (at !== "low") track("map-list-opened");
}

// The sheet follows the finger; let go, it settles at the nearest height, or
// the next one in the drag's direction once it moved more than a little.
function dragSheet(e) {
  dragging = false;
  if (!sheetOn() || e.button > 0 || e.target.closest(".map-filter, .map-sort")) return;
  const y0 = e.clientY;
  const h0 = $("mapSheet").offsetHeight;
  const from = STOPS.indexOf(stop);
  let h = h0;
  // Followed on the window: a mouse leaves the grip at once, and holding it
  // from the start would take a tap's click away from the grip.
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId || (!dragging && Math.abs(ev.clientY - y0) < 8)) return;
    dragging = true;
    $("mapBody").classList.add("map-view__body--held");
    h = Math.min(stopHeight("full"), Math.max(stopHeight("low"), h0 + y0 - ev.clientY));
    sizeSheet(h);
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    $("mapBody").classList.remove("map-view__body--held");
    if (!dragging) return;
    const gap = (at) => Math.abs(stopHeight(at) - h);
    const near = STOPS.reduce((a, b) => (gap(b) < gap(a) ? b : a));
    const on = STOPS[Math.min(STOPS.length - 1, Math.max(0, from + Math.sign(h - h0)))];
    placeSheet(near === stop && Math.abs(h - h0) > 40 ? on : near);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

// --- The charger's details -------------------------------------------------------

// `refresh`: a price arrived for the charger already shown, so redraw only.
function showDetails(entry, { refresh = false } = {}) {
  if (!refresh) freshen();
  shownKey = keyOf(entry.station);
  if (!refresh && chosenKey !== shownKey) {
    chosenKey = shownKey;
    render();
  }
  const s = entry.station;
  $("mapDetailTitle").textContent = nameOf(s);
  const far = distanceText(kmFrom(entry), trip().units);
  $("mapDetailWhere").textContent = [networkOf(entry), s.code, far, s.address].filter(Boolean).join(" \u00b7 ");
  $("mapDetailBasis").textContent = `For ${trip().basis}, starting now`;
  const j = entry.judged;
  const card = $("mapDetailCard");
  const note = $("mapDetailNote");
  card.hidden = !j?.result;
  if (j?.result) paintCard(card, j.result.view);
  // A page from before the facts list has no place for it.
  const facts = $("mapDetailFacts");
  if (facts) {
    const lines = factLines(mergeFacts(entry.info ? entry.provider.about?.(entry.info) : null, s.facts));
    facts.replaceChildren(
      ...lines.map(([icon, text]) => {
        const li = document.createElement("li");
        li.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FACT_ICONS[icon]}</svg>`;
        const span = document.createElement("span");
        span.textContent = text;
        li.append(span);
        return li;
      }),
    );
    facts.hidden = !lines.length;
  }
  paintSource(entry);
  const priced = j && !entry.guess;
  const notes = [];
  if (!priced && !entry.failed)
    notes.push(
      entry.guess
        ? j.start
          ? "Its starting price on its network's map, before fees, is already more than gas; checking its full price\u2026"
          : "Marked free on its network's map; checking its full price\u2026"
        : "Checking this charger's price\u2026",
    );
  if (entry.failed) notes.push("Its price couldn't be checked. Try again in a minute.");
  if (j?.state === "none" && j.reason) notes.push(j.reason);
  if (j?.notes) notes.push(...j.notes);
  if (j?.state === "choice") notes.push("Answer how you pay, above the map, to see this price.");
  if (s.limited) notes.push("Its network marks it as not open to everyone.");
  note.textContent = notes.join(" ");
  note.hidden = !notes.length;
  const others = (pinGroups.get(entry) ?? []).filter((e) => e !== entry);
  $("mapDetailMates").hidden = !others.length;
  const theirs = [...new Set([entry, ...others].map(networkOf))].join(", ");
  $("mapDetailMatesHead").textContent = `${others.length + 1} chargers here \u00b7 ${theirs}`;
  $("mapDetailMatesList").replaceChildren(
    ...others.map((e) => {
      const li = document.createElement("li");
      li.append(
        rowButton(
          e,
          [networkOf(e), e.station.code].filter(Boolean).join(" \u00b7 "),
          [spoken(e), e.station.code].filter(Boolean).join(", "),
        ),
      );
      return li;
    }),
  );
  const at = `${s.lat},${s.lon}`;
  $("mapGoogle").href =
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(at)}&travelmode=driving`;
  // Android has no Apple Maps app: its own chooser offers every map app it has.
  const other = $("mapApple");
  if (/Android/i.test(navigator.userAgent)) {
    other.textContent = "Other map apps";
    // Only the place: a name could break the link.
    other.href = `geo:${at}?q=${at}`;
    other.removeAttribute("target");
  } else other.href = `https://maps.apple.com/directions?destination=${at}&mode=driving`;
  const sheet = $("mapDetail");
  if (!sheet.open) {
    sheet.showModal();
    $("mapDetailTitle").focus();
  } else if (!refresh) $("mapDetailTitle").focus();
  // A tapped charger with no price is looked up now, ahead of the queue; a
  // group or saved price stands, and the live check is one tap away.
  if (!refresh && !priced) lookUpShown(entry);
}

// The charger on the sheet, looked up now, ahead of the queue; busy is said there.
function lookUpShown(entry) {
  lookUp(entry, run?.controller.signal ?? sheetLookups.signal).catch(() => {
    if (shownKey !== keyOf(entry.station)) return;
    $("mapDetailNote").textContent = `${entry.provider.label} is busy. Try again in a minute.`;
    $("mapDetailNote").hidden = false;
  });
}

// Where the price came from and how old it is, with the live check, which
// waits a minute after any lookup of the same charger.
function paintSource(entry) {
  const box = $("mapDetailSource");
  if (!box) return;
  const btn = $("mapLiveBtn");
  box.hidden = !entry.judged || entry.guess;
  if (entry.inflight) {
    btn.setAttribute("aria-busy", "true");
    $("mapDetailSourceText").textContent = "Checking the live price\u2026";
    return;
  }
  btn.removeAttribute("aria-busy");
  $("mapDetailSourceText").textContent = sourceText(entry);
  const wait = (askedAt.get(keyOf(entry.station)) ?? 0) + LIVE_WAIT_MS - Date.now();
  btn.setAttribute("aria-disabled", String(wait > 0));
  clearTimeout(liveTimer);
  if (wait > 0) liveTimer = setTimeout(() => btn.setAttribute("aria-disabled", "false"), wait);
}

// A group's price says whose check it was: "STATION 1's price was checked live just now".
function sourceText(entry) {
  const lead = entry.from ? entries.get(keyOf(entry.from)) : entry;
  const name = entry.from ? entry.from.label || entry.from.code || entry.from.site : "";
  const same = entry.from ? `Same price as ${name} (same site, plug and power). ` : "";
  if (lead?.liveAt) {
    const min = Math.round((Date.now() - lead.liveAt) / 60000);
    const when = min < 1 ? "just now" : `${min} min ago`;
    return entry.from ? `${same}${name}'s price was checked live ${when}.` : `Live price, checked ${when}.`;
  }
  if (!lead?.checkedAt) return same.trim();
  // Calendar days, so last night's price isn't "today".
  const midnight = (t) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(lead.checkedAt)) / 864e5);
  const date = new Date(lead.checkedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const ago = days < 1 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`;
  return entry.from
    ? `${same}${name}'s price was saved on this phone, checked ${date} (${ago}).`
    : `Saved price, checked ${date} (${ago}).`;
}

async function checkLive() {
  const entry = entries.get(shownKey);
  if (!entry || entry.inflight) return;
  if (Date.now() - (askedAt.get(shownKey) ?? 0) < LIVE_WAIT_MS) {
    $("mapDetailSourceText").textContent = `${sourceText(entry)} You can check again in a minute.`;
    return;
  }
  const checking = lookUp(entry, sheetLookups.signal, { force: true });
  paintSource(entry);
  try {
    await checking;
  } catch {
    entry.failed = true;
  }
  if (shownKey === keyOf(entry.station)) showDetails(entry, { refresh: true });
}

// The calculator's result card, drawn from the same view value.
function paintCard(card, view) {
  card.dataset.verdict = view.verdict;
  const line = (id, part) => {
    const el = card.querySelector(id);
    el.hidden = part.hidden;
    if (part.text !== null) el.textContent = part.text;
  };
  card.querySelector(".result__headline").textContent = view.headline;
  card.querySelector(".result__sub").textContent = view.sub;
  line(".map-card__detail", view.detailLine);
  line(".map-card__time", view.timeline);
  line(".map-card__tou", view.touNote);
  const tip = card.querySelector(".map-card__tip");
  tip.hidden = view.worthTip.hidden;
  if (view.worthTip.lead !== null) tip.querySelector(".result__tip-lead").textContent = view.worthTip.lead;
  if (view.worthTip.sub !== null) tip.querySelector(".result__tip-sub").textContent = view.worthTip.sub;
}

// --- The filter panel ------------------------------------------------------------

function openFilters() {
  for (const input of document.querySelectorAll('input[name="mapShow"]')) input.checked = input.value === filters.show;
  $("mapCustomPct").value = String(filters.customPct);
  $("mapPlugs").checked = filters.plugs;
  // A page from before the switch has no place for it.
  if ($("mapOthers")) {
    $("mapOthers").checked = filters.others;
    $("mapOthersSection").hidden = !hasOthers();
  }
  $("mapAvailable").checked = filters.available;
  $("mapAccessible").checked = filters.accessible;
  const pays = mapNetworks().filter((p) => p.START);
  $("mapPaySection").hidden = !pays.length;
  $("mapPay").replaceChildren(
    ...pays.map((p) => {
      const label = document.createElement("label");
      label.className = "map-pay";
      label.textContent = `${p.label}: `;
      const select = document.createElement("select");
      select.dataset.provider = p.id;
      const now = choicesFor(p)[p.START.id] ?? "";
      for (const o of [{ id: "", label: "Ask me" }, ...p.START.options]) {
        const opt = document.createElement("option");
        opt.value = o.id;
        opt.textContent = o.label;
        opt.selected = o.id === now;
        select.append(opt);
      }
      label.append(select);
      return label;
    }),
  );
  updateCounts();
  $("mapFilters").showModal();
}

// How many chargers each choice would show, and the button's own count.
function updateCounts() {
  const draft = readFilters();
  const inView = visibleEntries().filter((e) => draft.others || !e.station.partner);
  for (const el of document.querySelectorAll("#mapFilters [data-count]")) {
    const show = el.dataset.count;
    el.textContent = String(inView.filter((e) => shows(e, { ...draft, show })).length);
  }
  const n = inView.filter((e) => shows(e, draft)).length;
  // Other networks' chargers aren't loaded while they're off, so there's no count for turning them on.
  $("mapFiltersApply").textContent =
    draft.others && !filters.others ? "Show chargers" : `Show ${n} charger${n === 1 ? "" : "s"}`;
}

function readFilters() {
  const show = document.querySelector('input[name="mapShow"]:checked')?.value;
  const pct = Math.round(Number($("mapCustomPct").value));
  return {
    show: SHOW.includes(show) ? show : filters.show,
    customPct: Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : filters.customPct,
    plugs: $("mapPlugs").checked,
    others: (hasOthers() ? $("mapOthers")?.checked : undefined) ?? filters.others,
    available: $("mapAvailable").checked,
    accessible: $("mapAccessible").checked,
    sort: filters.sort,
  };
}

// A filter the network applies needs a new search; the rest are drawn here.
function setFilters(next) {
  const before = JSON.stringify(networkFilters(filters));
  filters = next;
  saveFilters(filters);
  paintFiltersOn();
  if (JSON.stringify(networkFilters(filters)) !== before && map) {
    entries.clear();
    groups.clear();
    looking.clear();
    // Off at once, so a search that fails can't leave them under the new filters.
    render();
    search();
  } else render();
}

// While a filter hides chargers, the filter button turns green and each such
// filter is a chip that takes it off. "Plugs my car can use" is about the
// car, not the price, so it's neither. Drawn when the filters change, not on
// every redraw, so a chip keeps keyboard focus while prices arrive.
function paintFiltersOn() {
  const on = [
    filters.show !== "all" && [filterName(), { show: "all" }],
    filters.available && ["Available now", { available: false }],
    filters.accessible && ["Accessible parking", { accessible: false }],
    hasOthers() && !filters.others && ["ChargePoint's own", { others: true }],
  ].filter(Boolean);
  $("mapFilterBtn").classList.toggle("map-filter--on", on.length > 0);
  // The count is on the line under it, so the filter and the sort share a row on a phone.
  $("mapFilterBtnText").textContent = filterName();
  const chips = $("mapChips");
  if (!chips) return;
  chips.hidden = !on.length;
  $("mapChipsList").replaceChildren(
    ...on.map(([name, off]) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "map-chip";
      chip.textContent = `${name} \u2715`;
      chip.setAttribute("aria-label", `Remove filter: ${name}`);
      chip.addEventListener("click", () => {
        setFilters({ ...filters, ...off });
        $("mapFilterBtn").focus();
      });
      return chip;
    }),
  );
}

function applyFilters() {
  let payChanged = false;
  for (const select of $("mapPay").querySelectorAll("select")) {
    const p = mapNetworks().find((x) => x.id === select.dataset.provider);
    if (!p) continue;
    const was = choicesFor(p)[p.START.id] ?? "";
    if (select.value === was) continue;
    rememberChoices(p.id, select.value ? { [p.START.id]: select.value } : {});
    payChanged = true;
  }
  $("mapFilters").close();
  if (payChanged) rejudge();
  setFilters(readFilters());
}

// --- Wiring ----------------------------------------------------------------------

function close() {
  openings += 1;
  clearInterval(freshTimer);
  sheetLookups.abort();
  stopRun();
  if ($("mapDetail").open) $("mapDetail").close();
  if ($("mapFilters").open) $("mapFilters").close();
  if ($("mapView").open) $("mapView").close();
  $("mapOpenBtn").focus();
}

// Ends the map's agreement and forgets everything the map looked up, saved prices too.
function stopSharing() {
  stopMapConsent();
  priceCache.clear();
  agreedNow.clear();
  entries.clear();
  groups.clear();
  looking.clear();
  places.clear();
  $("mapPlace").value = "";
  searchedAt = null;
  if (map) {
    pinLayer.clearLayers();
    clusterLayer.clearLayers();
  }
  forgetYou();
  close();
}

export function initMapView(options) {
  const ids = [
    "mapOpenBtn",
    "mapView",
    "mapBox",
    "mapAsk",
    "mapBody",
    "mapDetail",
    "mapFilters",
    "mapList",
    "mapStatus",
    "mapSheet",
    "mapSheetBtn",
  ];
  // No showModal (Safari before 15.4, Firefox before 98): no map, the rest of the app works.
  if (ids.some((id) => !$(id)) || !mapNetworks().length || typeof $("mapView").showModal !== "function") return null;
  opts = options;
  $("shotImport").hidden = false;
  $("mapOpenBtn").hidden = false;
  $("mapOpenBtn").addEventListener("click", open);
  $("mapAskYes").addEventListener("click", () => {
    const ids = unagreed();
    // A yes the browser wouldn't store still counts for this visit.
    if (!agree(ids)) for (const id of ids) agreedNow.add(id);
    start();
  });
  $("mapAskNo").addEventListener("click", close);
  $("mapClose").addEventListener("click", close);
  $("mapView").addEventListener("cancel", (e) => {
    e.preventDefault();
    if (!$("mapDetail").open && !$("mapFilters").open) close();
  });
  $("mapView").addEventListener("close", stopRun);
  $("mapSearchBtn").addEventListener("click", searchHere);
  $("mapPlaceForm").addEventListener("submit", findPlace);
  $("mapMoreBtn").addEventListener("click", () => {
    if (!run) return;
    const left = visibleEntries().map((e) => e.station);
    price(left, run.center, PER_SEARCH);
  });
  $("mapShowAllBtn").addEventListener("click", () => setFilters({ ...filters, show: "all" }));
  paintFiltersOn();
  if ($("mapSort")) {
    $("mapSort").value = filters.sort;
    $("mapSort").addEventListener("change", () => setFilters({ ...filters, sort: $("mapSort").value }));
  }
  $("mapFilterBtn").addEventListener("click", openFilters);
  $("mapFiltersApply").addEventListener("click", applyFilters);
  $("mapFiltersClose").addEventListener("click", () => $("mapFilters").close());
  $("mapCustomMinus").addEventListener("click", () => step(-5));
  $("mapCustomPlus").addEventListener("click", () => step(5));
  $("mapCustomPct").addEventListener("input", () => {
    $("mapShowCustom").checked = true;
  });
  $("mapFilters").addEventListener("input", updateCounts);
  $("mapFilters").addEventListener("change", updateCounts);
  $("mapDetailClose").addEventListener("click", () => $("mapDetail").close());
  // As in a map app, a tap on the map around the card closes it. Keys click their own target, never the dialog.
  $("mapDetail").addEventListener("click", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const outside = e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right;
    if (e.target === e.currentTarget && outside) e.currentTarget.close();
  });
  // Focus goes back to the charger's row or pin, which a redraw may have replaced.
  $("mapDetail").addEventListener("close", () => {
    const key = shownKey;
    shownKey = null;
    (elementFor(key, $("mapList")) ?? elementFor(key, $("mapBox")) ?? $("mapHead")).focus({ preventScroll: true });
  });
  $("mapStopBtn").addEventListener("click", stopSharing);
  // That Directions was tapped; the link itself, with the charger's place, is never read.
  for (const id of ["mapGoogle", "mapApple"]) $(id).addEventListener("click", () => track("map-directions"));
  document.addEventListener("visibilitychange", freshen);
  $("mapLiveBtn")?.addEventListener("click", checkLive);
  $("mapInstallTipX")?.addEventListener("click", () => {
    closeInstallTip();
    $("mapInstallTip").hidden = true;
    $("mapHead").focus({ preventScroll: true });
  });
  $("mapSheetBtn").addEventListener("click", () => {
    if (!dragging) placeSheet(STOPS[(STOPS.indexOf(stop) + 1) % STOPS.length]);
  });
  $("mapSheet").querySelector(".map-sheet__top").addEventListener("pointerdown", dragSheet);
  window.addEventListener("resize", () => {
    if ($("mapView").open) placeSheet();
  });
  // Reset everything also deletes the saved filters and sort: the map's own go too.
  const reset = () => {
    filters = cleanFilters(null);
    paintFiltersOn();
    if ($("mapSort")) $("mapSort").value = filters.sort;
    stopSharing();
  };
  return { close, rejudge, reset };
}

function step(by) {
  const n = Math.round(Number($("mapCustomPct").value)) || 0;
  $("mapCustomPct").value = String(Math.min(100, Math.max(0, n + by)));
  $("mapShowCustom").checked = true;
  updateCounts();
}

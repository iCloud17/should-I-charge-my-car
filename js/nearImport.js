// nearImport.js - a charger's price from its network: one of the chargers
// around the user, or the one a pasted station link names. Planned by
// stationPrice.js and shown in the same preview as a screenshot, so nothing
// changes until Apply.
//
// Nothing is sent until the user taps. Their location is sent only after
// they have agreed, here, to send it to the networks named (consent.js, read
// again before every request), and only rounded to about 100 m. A pasted
// link is looked up only after the user says yes to sending that one
// charger's number. "Stop using my location" ends the agreement and anything
// still running.

import { $ } from "./ui.js";
import { initPricePreview, openPreview, isCurrent, closePreview, showPreview, say, takeTicket, ticketValid } from "./pricePreview.js";
import { PROVIDERS, providerById, stationFromLink, nearbyProviders, planStationPrice, describeStationPlan } from "./stationPrice.js";
import { CONSENT_KEY, hasConsent, giveConsent, revokeConsent, rememberedChoices, rememberChoices, clearAll } from "./consent.js";

// Finding chargers around the user needs the station-list request to work
// from this site; looking up a pasted link needs only the station request.
// Off, the Find button stays hidden and links still work.
export const NEARBY = true;

// The browser's own wait, then ours: some never call back at all.
const LOCATION = { enableHighAccuracy: false, maximumAge: 60000, timeout: 20000 };
const LOCATION_DEADLINE_MS = 20000;
// Beyond this, the nearest charger listed may not be the one the user is at.
const ROUGH_FIX_M = 500;

const OFFLINE = "You're offline. Paste the price text, read a screenshot, or type the price from the charger's screen.";

let opts = null;
let running = null; // { controller, ticket } of the lookup running now
let retry = null; // what [Try again] does
let shown = null; // { groups, notes } of the list on screen
let asking = null; // what the in-place question's yes does

const nearbyNetworks = () => PROVIDERS.filter((p) => p.can.nearby);
const anyConsent = () => nearbyNetworks().some((p) => hasConsent(p.id));
const listing = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

function begin() {
  running?.controller.abort();
  running = { controller: new AbortController(), ticket: takeTicket() };
  return running;
}

function stopRunning() {
  running?.controller.abort();
  running = null;
}

const stillMine = (run) => run === running && ticketValid(run.ticket);

// --- What the block shows: a question, the list, or an error ----------------

// Where focus goes when what it was on is hidden: the Find button, or the
// screenshot button when Find is off.
const home = () => ($("nearFindBtn").hidden ? $("shotPickBtn") : $("nearFindBtn"));

function showPart(part) {
  const panel = $("nearPanel");
  const hadFocus = panel.contains(document.activeElement);
  $("nearAsk").hidden = part !== "ask";
  $("nearList").hidden = part !== "list";
  $("nearError").hidden = part !== "error";
  refreshPanel();
  // Focus on something just hidden would fall to the page; keep it nearby.
  if (hadFocus && (!document.activeElement || document.activeElement === document.body || document.activeElement.closest("[hidden]"))) home()?.focus();
}

function refreshPanel() {
  $("nearStopBtn").hidden = !anyConsent();
  $("nearPanel").hidden = $("nearAsk").hidden && $("nearList").hidden && $("nearError").hidden && $("nearStopBtn").hidden;
}

function ask(text, yesLabel, onYes) {
  asking = onYes;
  $("nearAskText").textContent = text;
  $("nearAskYes").textContent = yesLabel;
  showPart("ask");
  $("nearAskYes").focus();
}

// An error stays until the next action, and offers a next step that works.
function fail(text, actions = []) {
  say("");
  $("nearErrorText").textContent = text;
  $("nearErrorActions").replaceChildren(...actions.map(({ label, run }) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pill shot__btn";
    btn.textContent = label;
    btn.addEventListener("click", run);
    return btn;
  }));
  showPart("error");
  // The alert is read out; keyboard focus goes to its first next step, where
  // the question or list that held it has just gone.
  const lost = !document.activeElement || document.activeElement === document.body || document.activeElement.closest("[hidden]");
  if (lost) ($("nearErrorActions").querySelector("button") ?? home())?.focus();
}

const tryAgain = () => ({ label: "Try again", run: () => retry?.() });
const otherChargers = () => (shown ? [{ label: "Other chargers", run: () => showList(null) }] : []);

// Why a lookup failed, in words the user can act on.
function failFor(error, provider) {
  if (error?.name === "AbortError") return;
  const who = provider?.label ?? "The network";
  switch (error?.kind) {
    case "offline": return fail(navigator.onLine === false ? OFFLINE : `${who} couldn't be reached. Check your connection and try again.`, [tryAgain(), ...otherChargers()]);
    case "busy": return fail(`${who} is busy right now. Wait a minute, then try again.`, [tryAgain(), ...otherChargers()]);
    case "invalid": return fail(`${who} answered about a different charger, so nothing was filled.`, [tryAgain(), ...otherChargers()]);
    default: return fail(`${who}'s answer couldn't be read. Its map may have changed; try again, or enter the price yourself.`, [tryAgain(), ...otherChargers()]);
  }
}

// --- Finding chargers nearby -------------------------------------------------

function consentText(networks) {
  const servers = listing(networks.map((p) => p.servers ?? p.recipient));
  const who = listing(networks.map((p) => p.recipient));
  const area = listing([...new Set(networks.map((p) => p.area).filter(Boolean))]);
  return `To list chargers around you, this sends your approximate location (to about 100 m) to ${servers}. `
    + `Picking one sends that charger's number. ${who} also ${networks.length > 1 ? "see" : "sees"} your internet address and this site's name. `
    + `Only when you tap.${area ? ` ${area} only.` : ""}`;
}

function find() {
  if (navigator.onLine === false) return fail(OFFLINE);
  if (!navigator.geolocation) return fail("This browser can't share your location. Paste a charger's link from its app, read a screenshot, or type the price.");
  const networks = nearbyNetworks();
  if (!networks.every((p) => hasConsent(p.id))) {
    return ask(consentText(networks), "Find chargers", () => {
      for (const p of networks) giveConsent(p.id);
      locate();
    });
  }
  locate();
}

// Called straight from a tap, so the browser asks for location permission.
function locate() {
  retry = locate;
  const run = begin();
  showPart(null);
  say("Finding where you are\u2026");
  let settled = false;
  const settle = () => {
    if (settled || !stillMine(run)) return false;
    settled = true;
    clearTimeout(timer);
    return true;
  };
  const timer = setTimeout(() => {
    if (settle()) fail("Your location didn't come through. Try again, or paste a charger's link from its app.", [tryAgain()]);
  }, LOCATION_DEADLINE_MS);
  navigator.geolocation.getCurrentPosition((pos) => {
    if (settle()) listNearby({ lat: pos.coords.latitude, lon: pos.coords.longitude }, pos.coords.accuracy, run);
  }, (error) => {
    if (!settle()) return;
    if (error?.code === 1) fail("Location is off for this site. Turn it on in your browser's site settings, then try again.", [tryAgain()]);
    else fail("Your location didn't come through. Try again, or paste a charger's link from its app.", [tryAgain()]);
  }, LOCATION);
}

async function listNearby(here, accuracy, run) {
  const covering = nearbyProviders(here);
  if (!covering.length) return fail(`Finding chargers nearby works in the ${listing([...new Set(nearbyNetworks().map((p) => p.area).filter(Boolean))])} only.`);
  // Read again: "Stop" in another tab counts at once.
  const networks = covering.filter((p) => hasConsent(p.id));
  if (!networks.length) {
    say("");
    return refreshPanel();
  }
  say("Looking for chargers near you\u2026");
  const answers = await Promise.allSettled(networks.map((p) => p.nearby(here, { signal: run.controller.signal })));
  if (!stillMine(run)) return;
  const found = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  if (!found.length) return failFor(answers[0].reason, networks[0]);
  const stations = found.flatMap((a) => a.stations).sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
  if (!stations.length) return fail("No chargers were found near you. Try again from the charger, or paste its link.", [tryAgain()]);
  const notes = ["Match the name on your charger."];
  if (found.length < networks.length || found.some((a) => a.partial)) notes.push("Some chargers may be missing: a server didn't answer.");
  if (accuracy > ROUGH_FIX_M) notes.push(`Your location is only known to about ${accuracy >= 1000 ? `${Math.round(accuracy / 100) / 10} km` : `${Math.round(accuracy)} m`}, so the nearest may not be first.`);
  shown = { groups: groupBySite(stations), notes };
  say("");
  showList(null);
}

// Chargers grouped by site, nearest site first: the list a driver reads is
// "the garage I'm in", then the charger whose name is on the post.
function groupBySite(stations) {
  const groups = new Map();
  for (const s of stations) {
    const key = `${s.provider}|${s.site}|${s.address}`;
    if (!groups.has(key)) groups.set(key, { site: s.site, address: s.address, stations: [] });
    groups.get(key).stations.push(s);
  }
  return [...groups.values()];
}

const distanceText = (km) => (km === null ? "" : km < 1 ? `${Math.round(km * 1000 / 10) * 10} m` : `${Math.round(km * 10) / 10} km`);

function rowFor(station) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "near__row";
  btn.dataset.provider = station.provider;
  btn.dataset.id = station.id;
  const name = document.createElement("span");
  name.className = "near__name";
  name.textContent = station.label || "Charger";
  const meta = document.createElement("span");
  meta.className = "near__meta";
  const provider = providerById(station.provider);
  meta.textContent = [
    station.powerKw ? `${Math.round(station.powerKw * 10) / 10} kW` : "",
    station.dc === true ? "DC fast" : station.dc === false ? "AC" : "",
    distanceText(station.km),
    station.network || (PROVIDERS.length > 1 ? provider?.label ?? "" : ""),
  ].filter(Boolean).join(" \u00b7 ");
  btn.append(name, meta);
  btn.addEventListener("click", () => pick(station, btn));
  return btn;
}

// The list, focused on its heading, or on `focusRow` (a provider and id) when
// coming back from that charger's preview.
function showList(focusRow) {
  if (!shown) return;
  const list = shown.groups.map((g) => {
    const li = document.createElement("li");
    li.className = "near__site";
    const head = document.createElement("p");
    head.className = "near__site-name";
    head.textContent = g.site;
    const where = document.createElement("p");
    where.className = "hint near__address";
    where.textContent = g.address;
    const rows = document.createElement("ul");
    rows.className = "near__rows";
    rows.append(...g.stations.map((s) => {
      const item = document.createElement("li");
      item.append(rowFor(s));
      return item;
    }));
    li.append(head, ...(g.address ? [where] : []), rows);
    return li;
  });
  $("nearSites").replaceChildren(...list);
  $("nearListNote").textContent = shown.notes.join(" ");
  showPart("list");
  const row = focusRow && $("nearSites").querySelector(`[data-provider="${focusRow.provider}"][data-id="${focusRow.id}"]`);
  (row ?? $("nearListHead")).focus();
}

function pick(station, row) {
  const provider = providerById(station.provider);
  if (!provider) return;
  // Read again: a stop in another tab since the list was shown counts.
  if (!hasConsent(provider.id)) {
    shown = null;
    showPart(null);
    return find();
  }
  lookUp(provider, station, { fromList: { provider: station.provider, id: station.id }, returnFocus: row });
}

// --- One charger's prices ------------------------------------------------------

async function lookUp(provider, ref, { fromList = null, returnFocus = null } = {}) {
  retry = () => lookUp(provider, ref, { fromList, returnFocus });
  if (navigator.onLine === false) return fail(OFFLINE, otherChargers());
  showPart(null);
  // The preview first: opening it ends any earlier operation's ticket, and
  // this lookup's must be the newest.
  const handle = openPreview({ heading: "Getting this charger's prices\u2026", returnFocus: returnFocus ?? $("nearFindBtn") });
  const run = begin();
  say(`Asking ${provider.label} for this charger's prices\u2026`);
  let info;
  try {
    info = await provider.stationInfo(ref, { signal: run.controller.signal });
  } catch (error) {
    if (!stillMine(run) || !isCurrent(handle)) return;
    closePreview({ restoreFocus: false });
    return failFor(error, provider);
  }
  if (!stillMine(run) || !isCurrent(handle)) return;
  running = null;
  const first = provider.quote(info, {});
  // Only an answer that can be applied is remembered: never an option that
  // leaves the price unknown ("Another network's app or card").
  const allowed = Object.fromEntries(first.choices.filter((c) => c.remember).map((c) => [c.id, c.options.filter((o) => !o.exit).map((o) => o.id)]));
  const name = first.station?.name || "This charger";
  const back = fromList ? () => showList(fromList) : null;
  showPreview(handle, {
    source: {
      track: "near",
      heading: `${name}, from ${provider.label}`,
      check: "Check these against the charger's screen, then Apply.",
      nothing: `${provider.label} lists no price we can fill. Enter it by hand.`,
      filled: `Filled from ${provider.label}.`,
      kept: `Not listed by ${provider.label}, so kept as you entered`,
      raw: "",
      applied: (choices) => rememberChoices(provider.id, Object.fromEntries(Object.entries(choices).filter(([id, option]) => allowed[id]?.includes(option)))),
      onCancel: back,
      back: back ? { label: "Other chargers", run: back } : null,
      home,
    },
    planFor: (cur, { choices } = {}) => planStationPrice(provider.quote(info, { choices }), cur, { speedSettable: opts.speedSettable?.() ?? false }),
    describe: describeStationPlan,
    choices: rememberedChoices(provider.id, allowed),
  });
}

// --- A pasted station link ---------------------------------------------------

// Caught before the screenshot reader's paste handler, which would read the
// link as price text.
function onPaste(event) {
  if (event.target?.closest?.("input, textarea, select, [contenteditable], dialog")) return;
  const ref = stationFromLink(event.clipboardData?.getData("text/plain") ?? "");
  const provider = ref && providerById(ref.provider);
  if (!provider) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  ask(`Look up ${provider.label} charger ${ref.id}? This sends its number to ${provider.recipient}.`, "Look up", () => lookUp(provider, ref));
}

// --- Stop --------------------------------------------------------------------

function stop() {
  for (const p of nearbyNetworks()) revokeConsent(p.id);
  stopRunning();
  takeTicket();
  shown = null;
  showPart(null);
  say("Stopped. This app won't send your location again unless you tap Find nearby price and agree. Your browser's own location permission is separate; change it in the browser's site settings.");
  $("nearFindBtn").focus();
}

// Returns { reset } for Reset everything, or null on a page without this
// feature.
export function initNearImport(options) {
  const ids = ["nearFindBtn", "nearPanel", "nearAsk", "nearAskText", "nearAskYes", "nearAskNo", "nearList", "nearListHead", "nearListNote", "nearSites", "nearError", "nearErrorText", "nearErrorActions", "nearStopBtn", "shotChoices", "shotPanel"];
  if (ids.some((id) => !$(id))) return null;
  opts = options;
  const preview = initPricePreview(options);
  $("nearFindBtn").addEventListener("click", find);
  $("nearAskYes").addEventListener("click", () => {
    const yes = asking;
    asking = null;
    showPart(null);
    yes?.();
  });
  $("nearAskNo").addEventListener("click", () => {
    asking = null;
    showPart(null);
    home()?.focus();
  });
  $("nearStopBtn").addEventListener("click", stop);
  window.addEventListener("paste", onPaste, true);
  window.addEventListener("storage", (event) => {
    if (event.key !== CONSENT_KEY && event.key !== null) return;
    if (!anyConsent()) {
      stopRunning();
      shown = null;
      if (!$("nearList").hidden) showPart(null);
    }
    refreshPanel();
  });
  $("nearFindBtn").hidden = !NEARBY;
  $("nearFindNote").hidden = !NEARBY;
  $("shotImport").hidden = false;
  refreshPanel();
  return {
    reset() {
      clearAll();
      stopRunning();
      shown = null;
      asking = null;
      showPart(null);
      preview.reset();
    },
  };
}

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
// still running; so do a stop in another tab, Reset everything and New
// charger, and replacing or closing the preview a lookup is for.

import { $ } from "./ui.js";
import {
  initPricePreview,
  openPreview,
  isCurrent,
  closePreview,
  showPreview,
  say,
  takeTicket,
  ticketValid,
  takeText,
  onSwitch,
  switchTo,
  PREVIEW_FEATURES,
} from "./pricePreview.js";
import {
  PROVIDERS,
  providerById,
  stationFromLink,
  nearbyProviders,
  planStationPrice,
  describeStationPlan,
} from "./stationPrice.js";
import { distanceText } from "./units.js";
import {
  CONSENT_KEY,
  hasConsent,
  giveConsent,
  revokeConsent,
  rememberedChoices,
  rememberChoices,
  clearAll,
} from "./consent.js";
import * as priceCache from "./priceCache.js";
import { syncSheet } from "./sheet.js";
import { track } from "./analytics.js";

// Finding chargers around the user needs the station-list request to work
// from this site; looking up a pasted link needs only the station request.
// Off, the Find button and its note stay hidden and links still work.
export const NEARBY = true;

// The browser's own wait, then ours: some never call back at all.
const LOCATION = { enableHighAccuracy: false, maximumAge: 60000, timeout: 20000 };
const LOCATION_DEADLINE_MS = 20000;
// Beyond this, the nearest charger listed may not be the one the user is at.
const ROUGH_FIX_M = 500;
// "Look farther": for a charger not listed, or a location that's off.
const WIDE_KM = 3.2;

const OFFLINE = "You're offline. Type the price from the charger's screen, or read it from a screenshot.";

let opts = null;
// The one lookup running now: { controller, ticket, handle, authorized, kind },
// `kind` "nearby" (needs the user's standing yes) or "link" (its own yes).
// `authorized` is a yes given in this tap that the browser wouldn't store:
// good for this one search, and for nothing after it.
let running = null;
let retry = null; // what [Try again] does; it goes through the same checks again
// The list on screen: { groups, notes, rough, authorized, wide }. `rough` is the
// location's accuracy in meters when too rough to trust the order, or null.
// `authorized` carries a yes the browser wouldn't store to a pick from this
// list, and no further.
let shown = null;
// The preview a lookup of ours filled, { handle, kind }, so a new search,
// Stop or a revoke can close it; a screenshot's preview is never ours to
// close, and a revoke of the nearby yes leaves a link's alone.
let ours = null;
let asking = null; // what the in-place question's yes does

const nearbyNetworks = () => PROVIDERS.filter((p) => p.can.nearby);
const anyConsent = () => nearbyNetworks().some((p) => hasConsent(p.id));
const listing = (names) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

function begin(extra = {}) {
  stopRunning();
  running = {
    controller: new AbortController(),
    ticket: takeTicket(),
    handle: null,
    authorized: false,
    kind: "nearby",
    ...extra,
  };
  return running;
}

// Ends the lookup running now: its requests stop, its late answers are
// ignored, and a preview still saying "Getting…" for it closes.
function stopRunning() {
  const run = running;
  running = null;
  if (!run) return;
  run.controller.abort();
  if (run.handle && isCurrent(run.handle)) closePreview({ restoreFocus: false });
}

const stillMine = (run) => run === running && ticketValid(run.ticket);

// --- What the sheet shows: a question, the list, or an error ----------------

// Where focus goes when what it was on is hidden: the Find button, or the
// screenshot button when Find is off.
const home = () => ($("nearFindBtn").hidden ? $("shotPickBtn") : $("nearFindBtn"));
const focusLost = () =>
  !document.activeElement ||
  document.activeElement === document.body ||
  Boolean(document.activeElement.closest("[hidden]"));

// "busy" keeps the sheet open with only its status line, while finding where
// the user is.
function showPart(part) {
  const sheet = $("priceSheet");
  const hadFocus = sheet.contains(document.activeElement);
  $("nearAsk").hidden = part !== "ask";
  $("nearList").hidden = part !== "list";
  $("nearError").hidden = part !== "error";
  $("nearListHead").textContent = part === "list" ? "Chargers near you" : "Charger price";
  syncSheet(part === "busy");
  refreshPanel();
  // Focus on something just hidden would fall to the page; keep it nearby.
  if (hadFocus && focusLost()) (sheet.hasAttribute("open") ? $("nearListHead") : home())?.focus();
}

function refreshPanel() {
  $("nearStopBtn").hidden = !anyConsent();
}

function ask(text, yesLabel, onYes) {
  asking = onYes;
  $("nearAskText").textContent = text;
  $("nearAskYes").textContent = yesLabel;
  showPart("ask");
  $("nearAskYes").focus();
}

// An error stays until the next action, is read out, and offers a next step
// that works. Focus goes to that step when it was on this feature (the Find
// button, the question or list just hidden) or nowhere; never from a field
// the user has moved on to.
function fail(text, actions = []) {
  say("");
  const ours =
    focusLost() || document.activeElement === $("nearFindBtn") || $("priceSheet").contains(document.activeElement);
  $("nearErrorText").textContent = text;
  $("nearErrorActions").replaceChildren(
    ...actions.map(({ label, run }) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill shot__btn";
      btn.textContent = label;
      btn.setAttribute("aria-describedby", "nearErrorText");
      btn.addEventListener("click", run);
      return btn;
    }),
  );
  showPart("error");
  if (ours) ($("nearErrorActions").querySelector("button") ?? home())?.focus();
}

const tryAgain = () => ({ label: "Try again", run: () => retry?.() });
const fartherLabel = () => `Look within ${distanceText(WIDE_KM, unitSystem())}`;
const farther = () => ({ label: fartherLabel(), run: () => find({ km: WIDE_KM }) });
const otherChargers = () => (shown ? [{ label: "Other chargers", run: () => showList(null) }] : []);
const OTHER_WAYS = "Type the price from the charger's screen, or read it from a screenshot.";

// Why a lookup failed, in words the user can act on.
function failFor(error, provider) {
  if (error?.name === "AbortError") return;
  // An alarm: its unofficial API may have changed. shortcut: one network, so one
  // name; name each network's when a second is added.
  if (error?.kind === "shape") track("chargepoint-unreadable");
  // An alarm too: it is slowing this site down.
  if (error?.kind === "busy") track("chargepoint-busy");
  const who = provider?.label ?? "The network";
  const next = [tryAgain(), ...otherChargers()];
  switch (error?.kind) {
    case "offline":
      return fail(
        navigator.onLine === false ? OFFLINE : `${who} couldn't be reached. Check your connection and try again.`,
        next,
      );
    case "slow":
      return fail(`${who} took too long to answer. Try again in a moment.`, next);
    case "busy":
      return fail(`${who} is busy right now. Wait a minute, then try again.`, next);
    case "invalid":
      return fail(`${who} answered about a different charger, so nothing was filled.`, next);
    default:
      return fail(
        `${who}'s answer couldn't be read. Its map may have changed; try again, or enter the price yourself.`,
        next,
      );
  }
}

// Everything this feature has on screen or running ends: the lookup, its
// question, its list, its error and what [Try again] would do. The consent
// itself is the caller's business.
function closeOurs({ keepLink = false } = {}) {
  if (!ours || (keepLink && ours.kind === "link")) return;
  if (isCurrent(ours.handle)) closePreview({ restoreFocus: false });
  ours = null;
}

function endNear({ keepLink = false } = {}) {
  stopRunning();
  closeOurs({ keepLink });
  takeTicket();
  shown = null;
  asking = null;
  retry = null;
  showPart(null);
}

// --- Finding chargers nearby -------------------------------------------------

function consentText(networks) {
  const servers = listing(networks.map((p) => p.servers ?? p.recipient));
  const who = listing(networks.map((p) => p.recipient));
  const area = listing([...new Set(networks.map((p) => p.area).filter(Boolean))]);
  return (
    `To list chargers around you, this sends your approximate location (to about 100 m) to ${servers}. ` +
    `Picking one sends that charger's number. Prices it finds are kept on this device for up to 100 days; Stop using my location deletes them. ${who} also ${networks.length > 1 ? "see" : "sees"} your internet address and this site's name. ` +
    `Only when you tap.${area ? ` ${area} only.` : ""}`
  );
}

// Find nearby price, [Try again] after a search, and Look farther (`km`):
// asks first unless every network named has the user's yes now.
function find({ km } = {}) {
  switchTo("near");
  // Counted on the tap, before any agreement: nothing has been sent anywhere.
  track("near-tapped");
  retry = () => find({ km });
  // A new search: a charger's price still on screen from the last one goes,
  // so the list and an old Apply are never shown together.
  closeOurs();
  if (navigator.onLine === false) return fail(OFFLINE, [tryAgain()]);
  if (typeof navigator.geolocation?.getCurrentPosition !== "function")
    return fail(`This browser can't share your location. ${OTHER_WAYS}`);
  const networks = nearbyNetworks();
  if (!networks.every((p) => hasConsent(p.id))) {
    return ask(consentText(networks), "Find chargers", () => {
      // A yes the browser wouldn't store still counts for this one tap.
      const kept = networks.map((p) => giveConsent(p.id, true)).every(Boolean);
      locate({ authorized: !kept, km });
    });
  }
  locate({ km });
}

const allowedFor = (run, provider) => () => stillMine(run) && (run.authorized || hasConsent(provider.id));

// Called straight from a tap, so the browser asks for location permission.
function locate({ authorized = false, km } = {}) {
  const run = begin({ authorized });
  showPart("busy");
  say("Finding where you are\u2026");
  let settled = false;
  const settle = () => {
    if (settled || !stillMine(run)) return false;
    settled = true;
    clearTimeout(timer);
    return true;
  };
  const timer = setTimeout(() => {
    if (settle()) fail(`Your location didn't come through. Try again, or ${OTHER_WAYS.toLowerCase()}`, [tryAgain()]);
  }, LOCATION_DEADLINE_MS);
  run.controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (settle()) listNearby({ lat: pos.coords.latitude, lon: pos.coords.longitude }, pos.coords.accuracy, run, km);
    },
    (error) => {
      if (!settle()) return;
      if (error?.code === 1)
        fail("Location is off for this site. Turn it on in your browser's site settings, then try again.", [
          tryAgain(),
        ]);
      else fail(`Your location didn't come through. Try again, or ${OTHER_WAYS.toLowerCase()}`, [tryAgain()]);
    },
    LOCATION,
  );
}

async function listNearby(here, accuracy, run, km) {
  const covering = nearbyProviders(here);
  if (!covering.length) {
    // In a network's area with its servers switched off: not "only in".
    if (nearbyNetworks().some((p) => p.inArea?.(here)))
      return fail(`Finding chargers nearby isn't available here yet. ${OTHER_WAYS}`);
    const areas = listing([
      ...new Set(
        nearbyNetworks()
          .map((p) => p.area)
          .filter(Boolean),
      ),
    ]);
    return fail(`Finding chargers nearby works in the ${areas} only. ${OTHER_WAYS}`);
  }
  // Read again: "Stop" in another tab counts at once.
  const networks = covering.filter((p) => allowedFor(run, p)());
  if (!networks.length) {
    say("");
    return showPart(null);
  }
  say("Looking for chargers near you\u2026");
  const answers = await Promise.allSettled(
    networks.map((p) => p.nearby(here, { signal: run.controller.signal, allowed: allowedFor(run, p), km })),
  );
  if (!stillMine(run)) return;
  running = null;
  const found = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  if (!found.length) return failFor(answers[0].reason, networks[0]);
  const stations = found.flatMap((a) => a.stations).sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
  const partial = found.length < networks.length || found.some((a) => a.partial);
  if (!stations.length) {
    // Each network says how far it looked; a network from before that says nothing.
    const reach = Math.max(0, ...found.map((a) => a.km).filter(Number.isFinite));
    const where = reach ? `within ${distanceText(reach, unitSystem())} of you` : "near you";
    return fail(
      partial
        ? "No chargers came back, and a server didn't answer, so some may be missing. Try again in a moment."
        : `No chargers were found ${where}. Try again from the charger, or ${OTHER_WAYS.toLowerCase()}`,
      km ? [tryAgain()] : [farther(), tryAgain()],
    );
  }
  const notes = ["Match the name on your charger."];
  if (partial) notes.push("Some chargers may be missing: a server didn't answer.");
  shown = {
    groups: groupBySite(stations),
    notes,
    rough: accuracy > ROUGH_FIX_M ? accuracy : null,
    authorized: run.authorized,
    wide: Boolean(km),
  };
  track("near-listed");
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

// In the units the rest of the app shows. A main.js from before it passed
// them keeps the list in meters, as it was.
const unitSystem = () => opts?.units?.() ?? "metric";
const awayText = (km) => {
  const text = distanceText(km, unitSystem());
  return text && `${text} away`;
};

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
    awayText(station.km),
    station.network || (PROVIDERS.length > 1 ? (provider?.label ?? "") : ""),
  ]
    .filter(Boolean)
    .join(" \u00b7 ");
  btn.append(name, meta);
  // Read as "D - TWIN CREEKS, 6.6 kW · AC · 200 ft away", not the two lines run together.
  btn.setAttribute("aria-label", [name.textContent, meta.textContent].filter(Boolean).join(", "));
  btn.addEventListener("click", () => pick(station, btn));
  return btn;
}

// The list, focused on its heading, or on `focusRow` (a provider and id) when
// coming back from that charger's preview.
function showList(focusRow) {
  if (!shown) return;
  drawList();
  showPart("list");
  const row =
    focusRow && $("nearSites").querySelector(`[data-provider="${focusRow.provider}"][data-id="${focusRow.id}"]`);
  (row ?? $("nearListHead")).focus();
}

// The list's sites and notes, in the units chosen now. Focus stays put.
function drawList() {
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
    rows.append(
      ...g.stations.map((s) => {
        const item = document.createElement("li");
        item.append(rowFor(s));
        return item;
      }),
    );
    li.append(head, ...(g.address ? [where] : []), rows);
    return li;
  });
  $("nearSites").replaceChildren(...list);
  $("nearFarther").hidden = shown.wide;
  $("nearFartherBtn").textContent = fartherLabel();
  const rough =
    shown.rough &&
    `Your location is only known to about ${distanceText(shown.rough / 1000, unitSystem())}, so the nearest may not be first.`;
  $("nearListNote").textContent = [...shown.notes, rough].filter(Boolean).join(" ");
}

// A charger picked from the list, and [Try again] after its lookup: sent only
// while the user's yes to that network stands.
function pick(station, row) {
  const provider = providerById(station.provider);
  if (!provider) return;
  const list = shown;
  const allowed = () => hasConsent(provider.id) || (Boolean(list?.authorized) && shown === list);
  if (!allowed()) {
    shown = null;
    return find();
  }
  const fromList = { provider: station.provider, id: station.id };
  retry = () =>
    pick(
      station,
      $("nearSites").querySelector(`[data-provider="${fromList.provider}"][data-id="${fromList.id}"]`) ?? row,
    );
  lookUp(provider, station, { fromList, returnFocus: row, allowed });
}

// --- One charger's prices ------------------------------------------------------

// `allowed` is read before the request goes: the nearby yes for a picked
// charger, or true for a link the user just said yes to.
async function lookUp(provider, ref, { fromList = null, returnFocus = null, allowed = () => true } = {}) {
  if (navigator.onLine === false) {
    // Offline, a price this phone saved can still stand in (below).
    await priceCache.load();
    if (!priceCache.get(provider, ref)) return fail(OFFLINE, [tryAgain(), ...otherChargers()]);
  }
  if (!allowed()) return endNear();
  const back = fromList ? () => showList(fromList) : null;
  // The preview first: opening it ends any earlier operation's ticket, and
  // this lookup's must be the newest. Closing it, by the sheet's close button
  // or by anything else, stops this lookup; the back arrow goes to the list.
  let run = null;
  const handle = openPreview({
    heading: "Getting this charger's prices\u2026",
    returnFocus: returnFocus ?? home(),
    onClose: () => {
      if (run && running === run) stopRunning();
    },
    onCancel: back,
  });
  // After the preview opens, so the sheet stays open from the list to it.
  showPart(null);
  run = begin({ handle, kind: fromList ? "nearby" : "link" });
  say(`Asking ${provider.label} for this charger's prices\u2026`);
  let info;
  let savedAt = null;
  try {
    info = await provider.stationInfo(ref, { signal: run.controller.signal });
    // Kept for the map and for next time (priceCache.js); always asked live here, at the charger.
    // Not a pasted link's: with no Stop to tap, nothing there could delete it.
    // Nor once Stop was tapped meanwhile, in another tab. Nor beside a consent.js
    // from before v2 (an update half loaded): its yes didn't cover saving.
    if (fromList && allowed() && CONSENT_KEY === "sicc.consent.v2") priceCache.put(provider, ref, info);
  } catch (error) {
    if (!stillMine(run) || !isCurrent(handle)) return;
    // No answer: the price this phone saved stands in, dated, if there is one.
    await priceCache.load();
    const saved = priceCache.get(provider, ref);
    if (!stillMine(run) || !isCurrent(handle)) return;
    if (!saved) {
      running = null;
      // The error first, so the sheet stays open from the preview to it.
      failFor(error, provider);
      return closePreview({ restoreFocus: false });
    }
    ({ info, savedAt } = saved);
  }
  if (!stillMine(run) || !isCurrent(handle)) return;
  running = null;
  ours = { handle, kind: run.kind };
  const first = provider.quote(info, {});
  // Only an answer that can be applied is remembered: never an option that
  // leaves the price unknown ("Another network's app or card").
  const allowedChoices = Object.fromEntries(
    first.choices.filter((c) => c.remember).map((c) => [c.id, c.options.filter((o) => !o.exit).map((o) => o.id)]),
  );
  const name = first.station?.name || "This charger";
  showPreview(handle, {
    source: {
      track: "near",
      heading: `${name}, from ${provider.label}`,
      check: savedAt
        ? `${provider.label} didn't answer, so this is the price this phone saved on ${new Date(savedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}. Check it against the charger's screen, then Apply.`
        : "Check these against the charger's screen, then Apply.",
      nothing: `${provider.label} lists no price we can fill. Enter it by hand.`,
      filled: `Filled from ${provider.label}.`,
      kept: `Not listed by ${provider.label}, so kept as you entered`,
      raw: "",
      applied: (choices) =>
        rememberChoices(
          provider.id,
          Object.fromEntries(Object.entries(choices).filter(([id, option]) => allowedChoices[id]?.includes(option))),
        ),
      back: back ? { label: "Other chargers", run: back } : null,
      home,
    },
    planFor: (cur, { choices } = {}) =>
      planStationPrice(provider.quote(info, { choices }), cur, { speedSettable: opts.speedSettable?.() ?? false }),
    describe: describeStationPlan,
    choices: rememberedChoices(provider.id, allowedChoices),
  });
}

// --- A pasted station link ---------------------------------------------------

// A station link pasted on the page: ask before sending its number. True
// when the text was a link this feature took.
function takeLink(text) {
  const ref = stationFromLink(text ?? "");
  const provider = ref && providerById(ref.provider);
  if (!provider) return false;
  switchTo("near");
  endNear();
  retry = () => lookUp(provider, ref);
  ask(`Look up ${provider.label} charger ${ref.id}? This sends its number to ${provider.recipient}.`, "Look up", () =>
    lookUp(provider, ref),
  );
  return true;
}

// Caught before the screenshot reader's paste handler, which would read the
// link as price text.
function onPaste(event) {
  if (event.target?.closest?.("input, textarea, select, [contenteditable], dialog")) return;
  if (!takeLink(event.clipboardData?.getData("text/plain"))) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

// --- Stop --------------------------------------------------------------------

function stop() {
  for (const p of nearbyNetworks()) revokeConsent(p.id);
  priceCache.clear();
  endNear();
  say(
    "Stopped, and the prices saved on this device are deleted. This app won't send your location again unless you tap Find nearby price and agree. Your browser's own location permission is separate; change it in the browser's site settings.",
  );
  home()?.focus();
}

// Returns { reset } for Reset everything, or null on a page without this
// feature, or beside a preview from before it.
export function initNearImport(options) {
  const ids = [
    "nearFindBtn",
    "nearFindNote",
    "priceSheet",
    "nearAsk",
    "nearAskText",
    "nearAskYes",
    "nearAskNo",
    "nearList",
    "nearListHead",
    "nearListNote",
    "nearSites",
    "nearFarther",
    "nearFartherBtn",
    "nearError",
    "nearErrorText",
    "nearErrorActions",
    "nearStopBtn",
    "shotChoices",
    "shotPanel",
  ];
  if (!(PREVIEW_FEATURES >= 3) || ids.some((id) => !$(id))) return null;
  opts = options;
  const preview = initPricePreview(options);
  $("nearFindBtn").addEventListener("click", () => find());
  $("nearFartherBtn").addEventListener("click", () => find({ km: WIDE_KM }));
  $("nearAskYes").addEventListener("click", () => {
    const yes = asking;
    asking = null;
    showPart(null);
    yes?.();
  });
  const cancel = () => {
    asking = null;
    retry = null;
    showPart(null);
    home()?.focus();
  };
  $("nearAskNo").addEventListener("click", cancel);
  $("nearStopBtn").addEventListener("click", stop);
  // New charger: the next stop. A list or a lookup from the last one goes.
  $("newChargerBtn")?.addEventListener("click", endNear);
  takeText(takeLink);
  // A screenshot taken up: this feature's question, list and lookup go. The
  // Stop link stays while the yes does.
  onSwitch("near", endNear);
  window.addEventListener("paste", onPaste, true);
  // A stop in another tab ends everything here that depended on the yes.
  window.addEventListener("storage", (event) => {
    if (event.key !== CONSENT_KEY && event.key !== null) return;
    // A link the user said yes to doesn't depend on it, nor does a search
    // their tap here authorized when the browser wouldn't store the yes.
    if (!anyConsent() && !running?.authorized && running?.kind !== "link") {
      const linkAsk = !$("nearAsk").hidden && $("nearAskYes").textContent === "Look up";
      if (!linkAsk) endNear({ keepLink: true });
    }
    refreshPanel();
  });
  $("nearFindBtn").hidden = !NEARBY;
  $("nearFindNote").hidden = !NEARBY;
  $("shotImport").hidden = false;
  refreshPanel();
  return {
    // A list on screen redraws its distances; a hidden one draws in the new
    // units when it comes back.
    unitsChanged() {
      if (shown && !$("nearList").hidden) drawList();
    },
    reset() {
      clearAll();
      endNear();
      preview.reset();
    },
  };
}

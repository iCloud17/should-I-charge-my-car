// myCars.js - the user's saved cars, in their own localStorage key.
//
// Separate on purpose: savePrefs rebuilds sicc.prefs.v1 from its whitelist on
// every render, and on a weak signal the service worker serves a stale build,
// which would wipe cars nested there. A stale build cannot delete a key it never
// enumerates, so nothing in the prefs path imports this file. carOverrides is
// still written for one release as the rollback.

import { CAR_EDIT_FIELDS, cleanText, positiveNumber, MAX_CAR_ID_LEN, MAX_CUSTOM_NAME_LEN } from "./storage.js";
import { carCeilingKw } from "./cars.js";

// Exported so main.js can match it in a `storage` event without its own copy.
export const CARS_KEY = "sicc.cars.v1";

// The payload's shape version. A build that finds a newer `v` reads what it can
// and goes read-only rather than overwrite data it does not understand.
export const CARS_V = 1;

// Enforced on the way in (addMyCar refuses) and again on load, because a
// hand-edited store skips the first check.
export const MAX_MY_CARS = 5;

// Imported, not restated, so a saved car cannot hold a field no editor writes.
const CAR_NUMBER_KEYS = CAR_EDIT_FIELDS;

// A snapshot of "2025 Chrysler Pacifica Hybrid" at save time. A test pins it to
// MAX_CUSTOM_NAME_LEN.
const MAX_LABEL_LEN = 64;

// Opaque and local, never the carId: two saved cars may share a carId, custom
// cars all share one, and a reseed can change carIds. Rejects "__proto__".
const ID_RE = /^[a-z0-9]{1,32}$/;

// "constructor" and "prototype" pass ID_RE, so all three are named. Nothing keys
// an object by id today; this keeps a future `byId[car.id]` safe.
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// Stripped from car names: bidi controls can make two saved cars paint the same.
// U+200D (emoji joiner) and U+200C (Persian and Arabic spelling) are kept on
// purpose: stripping them breaks names the user typed.
const INVISIBLE_CHARS = /[\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

// Narrowed on top of cleanText. Order matters: NFC so the cap counts real
// characters and equal names compare equal, invisibles before trim so an
// all-invisible name becomes empty, whitespace collapse before the cap.
export function cleanName(v, max) {
  if (typeof v !== "string") return "";
  const flat = v.normalize("NFC").replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ");
  return cleanText(flat, max);
}

// --- The onboard maximum: a snapshot, and never a cache ---------------------
//
// maxKw is the car's rated onboard power, copied from the dataset at save time
// so an orphaned car (carId gone after a reseed) keeps its ceiling. It is never
// the outlet: it is not in CAR_EDIT_FIELDS, and a dataset row always wins.

// The dataset row, or null. Never throws: the dataset may not have loaded yet.
// Returns the row because "no row" and "a row with no figure" differ.
function datasetCar(getCar, carId) {
  if (typeof getCar !== "function" || !carId) return null;
  try {
    const row = getCar(carId);
    return row && typeof row === "object" ? row : null;
  } catch {
    return null;
  }
}

// The only reader of the dataset's figure. Unnarrowed: safeCar applies positiveNumber.
function datasetChargeKw(getCar, carId) {
  const row = datasetCar(getCar, carId);
  return row ? row.chargeKw : undefined;
}

// A row answers whenever there is one, even with no figure; the draft's own
// value (`fallback`) counts only for an orphan.
function newRecordCeilingKw(getCar, carId, fallback) {
  if (datasetCar(getCar, carId)) return datasetChargeKw(getCar, carId);
  return positiveNumber(fallback);
}

// Separate from carCeilingKw so a saved record never feeds the dataset rule.
// The live row wins, so a reseed's fix applies; the snapshot is only the
// fallback when no row is found.
export function savedCarCeilingKw(saved, getCar) {
  const row = datasetCar(getCar, saved?.carId);
  if (row) return carCeilingKw(row);
  return positiveNumber(saved?.maxKw) ?? Infinity;
}

// The user's edits, else the row's value unnarrowed, matching applyCarSelection
// so the two stores never disagree. With no row the key is left out, so a
// spread over prefs keeps what is on screen (a custom car has no row).
export function savedCarNumbers(saved, getCar) {
  const row = datasetCar(getCar, saved?.carId);
  const out = {};
  for (const k of CAR_NUMBER_KEYS) {
    const mine = positiveNumber(saved?.[k]);
    if (mine !== undefined) out[k] = mine;
    else if (row) out[k] = row[k];
  }
  return out;
}

// Blank (NaN) for a figure nobody holds, never the previous car's figure.
export function shownCarNumbers(saved, getCar) {
  return { ...Object.fromEntries(CAR_NUMBER_KEYS.map((k) => [k, NaN])), ...savedCarNumbers(saved, getCar) };
}

// What a copy starts from: only what this record holds. Not carOverrides (one
// slot per model) and not the row (the copy must follow reseeds like the
// original). maxKw comes along because a copy of an orphan has no row.
export function savedCarDraft(saved) {
  const out = {};
  for (const k of CAR_NUMBER_KEYS) {
    const v = positiveNumber(saved?.[k]);
    if (v !== undefined) out[k] = v;
  }
  const snapshot = positiveNumber(saved?.maxKw);
  if (snapshot !== undefined) out.maxKw = snapshot;
  return out;
}

// --- Reading back: a saved-cars payload is untrusted input ------------------
//
// Same rules as sanitizePrefs. Bad cars are dropped one at a time, so one
// tampered entry does not cost the user the rest.

// Dropped, not repaired: an invented id points at a car the user did not save.
function safeId(v) {
  if (typeof v !== "string" || RESERVED_KEYS.has(v)) return undefined;
  return ID_RE.test(v) ? v : undefined;
}

// A pointer into the dataset, not an identity: may repeat, or be the custom sentinel.
function safeCarId(v) {
  if (RESERVED_KEYS.has(v)) return undefined;
  return cleanText(v, MAX_CAR_ID_LEN) || undefined;
}

// Fixed literal keys only, never a computed key from the payload, so a tampered
// entry cannot reparent the object.
function safeCar(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = safeId(raw.id);
  if (!id) return null;

  // Without a carId nothing on screen can reach the record to remove it.
  const carId = safeCarId(raw.carId);
  if (!carId) return null;

  const car = {
    id,
    carId,
    label: cleanName(raw.label, MAX_LABEL_LEN),
    name: cleanName(raw.name, MAX_CUSTOM_NAME_LEN),
  };
  for (const k of CAR_NUMBER_KEYS) {
    const n = positiveNumber(raw[k]);
    if (n !== undefined) car[k] = n;
  }

  // Outside the loop: the dataset's figure, not one the user typed.
  const snapshot = positiveNumber(raw.maxKw);
  if (snapshot !== undefined) car.maxKw = snapshot;

  return car;
}

// Whether this build may write; sanitizeCarsPayload decides what it may read.
export function payloadVersion(parsed) {
  const v = parsed && typeof parsed === "object" ? parsed.v : undefined;
  return Number.isInteger(v) && v > 0 ? v : 0;
}

// Pure. Always reports CARS_V: the result is this build's reading of the data.
export function sanitizeCarsPayload(parsed) {
  const raw = parsed && typeof parsed === "object" ? parsed : {};
  const list = Array.isArray(raw.cars) ? raw.cars : [];

  const cars = [];
  const seen = new Set();
  for (const entry of list) {
    if (cars.length >= MAX_MY_CARS) break;
    const car = safeCar(entry);
    // Duplicate ids are dropped, not renamed: selection is by id, so a second
    // car with the same id could never be reached.
    if (!car || seen.has(car.id)) continue;
    seen.add(car.id);
    cars.push(car);
  }

  return { v: CARS_V, cars, activeId: resolveActiveId(cars, raw.activeId) };
}

// A null activeId means no car is selected, a legal state that must round-trip.
// A non-null one that matches nothing is a broken pointer: use the first car.
function resolveActiveId(cars, wanted) {
  if (wanted === null || wanted === undefined) return null;
  if (cars.some((c) => c.id === wanted)) return wanted;
  return cars.length ? cars[0].id : null;
}

// --- The store boundary -----------------------------------------------------

// Never throws, so a broken store still leaves a working prefs-only app.
// readOnly: a newer build wrote the payload, so nothing may be written over it.
export function loadMyCars() {
  try {
    const raw = localStorage.getItem(CARS_KEY);
    if (!raw) return { ...emptyCarsState(), readOnly: false };
    const parsed = JSON.parse(raw);
    return { ...sanitizeCarsPayload(parsed), readOnly: payloadVersion(parsed) > CARS_V };
  } catch {
    return { ...emptyCarsState(), readOnly: false };
  }
}

export function emptyCarsState() {
  return { v: CARS_V, cars: [], activeId: null };
}

// --- Re-reading a store another tab has written -----------------------------
//
// saveMyCars writes the whole list, so a tab that has not re-read since another
// tab wrote would save that tab's changes away.

// The disk's list with this tab's selection. Replaced, not merged, so a car
// another tab deleted stays deleted. Unlike resolveActiveId, a vanished
// selection deselects: the first car is not the one on screen.
export function reconcileMyCars(disk, wantedActiveId) {
  const cars = Array.isArray(disk?.cars) ? disk.cars : [];
  const keep = wantedActiveId != null && cars.some((c) => c.id === wantedActiveId);
  return { v: CARS_V, cars, activeId: keep ? wantedActiveId : null };
}

// Read-only by contract: a write here would fire a `storage` event in the other
// tab, and two tabs would answer each other forever.
export function refreshMyCars(wantedActiveId) {
  const disk = loadMyCars();
  return { ...disk, ...reconcileMyCars(disk, wantedActiveId) };
}

// One setItem or none. "read-only" (newer build; a reload fixes it) and
// "unavailable" (storage blocked) need different messages. The version is
// re-read each time because another tab may have written since load.
export function saveMyCars(state) {
  try {
    const existing = localStorage.getItem(CARS_KEY);
    if (existing && payloadVersion(JSON.parse(existing)) > CARS_V) return { ok: false, reason: "read-only" };
  } catch {
    // Unreadable: no newer payload to protect, so the write replaces it.
  }
  try {
    const clean = sanitizeCarsPayload(state);
    localStorage.setItem(CARS_KEY, JSON.stringify(clean));
    return { ok: true, reason: "ok" };
  } catch {
    return { ok: false, reason: "unavailable" }; // private mode; app still works
  }
}

// Empties rather than removes the key: its presence tells migrateIfNeeded the
// migration ran, so removing it would let deleted cars migrate back from prefs.
// Skips saveMyCars' read-only check: a reset clears everything on this device.
export function clearMyCars() {
  try {
    localStorage.setItem(CARS_KEY, JSON.stringify(emptyCarsState()));
  } catch {
    /* ignore */
  }
}

// --- List operations --------------------------------------------------------
//
// Pure: each takes a state and returns a new one; writing is the caller's step.

// Not crypto.randomUUID(): it is undefined outside a secure context, and the app
// is tested on phones over plain http. The timestamp makes ids at least nine
// characters, so they never collide with migrated c1 to c5.
export function newMyCarId(taken) {
  const used = new Set(taken || []);
  const stamp = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, "0");
  let id = `c${stamp}${rand}`;
  for (let n = 1; used.has(id); n++) id = `c${stamp}${rand}${n.toString(36)}`;
  return id;
}

// The id is always minted here, which keeps ids unique. The dataset decides the
// ceiling, so a draft cannot smuggle in an outlet reading. At the cap it refuses
// with `reason` and `limit` rather than evict or silently drop a car.
export function addMyCar(state, car, getCar) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  if (cars.length >= MAX_MY_CARS) return { ok: false, reason: "full", limit: MAX_MY_CARS, state: asState(state) };

  const carId = safeCarId(car?.carId);
  const entry = safeCar({
    ...car,
    id: newMyCarId(cars.map((c) => c.id)),
    maxKw: newRecordCeilingKw(getCar, carId, car?.maxKw),
  });
  if (!entry) return { ok: false, reason: "invalid", state: asState(state) };

  // The first car saved becomes selected; later adds do not move the selection.
  const activeId = state?.activeId ?? entry.id;
  return { ok: true, reason: "ok", state: { v: CARS_V, cars: [...cars, entry], activeId } };
}

// Removing the selected car selects the one before it, or the new first car.
export function removeMyCar(state, id) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  const removedAt = cars.findIndex((c) => c.id === id);
  if (removedAt === -1) return { ok: false, reason: "not-found", state: asState(state) };

  const next = cars.filter((c) => c.id !== id);
  const wanted = state?.activeId ?? null;
  // Every car ahead of removedAt survives, so removedAt - 1 is always in range.
  const activeId =
    wanted === id ? (next.length ? next[Math.max(0, removedAt - 1)].id : null) : resolveActiveId(next, wanted);
  return { ok: true, reason: "ok", state: { v: CARS_V, cars: next, activeId } };
}

// null deselects: a real state, as before any car is picked.
export function setActiveMyCar(state, id) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  if (id !== null && !cars.some((c) => c.id === id)) return { ok: false, reason: "not-found", state: asState(state) };
  return { ok: true, reason: "ok", state: { v: CARS_V, cars, activeId: id } };
}

export function activeMyCar(state) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  const id = state?.activeId ?? null;
  if (id === null) return null;
  return cars.find((c) => c.id === id) ?? null;
}

// Lets picking an already-saved car find its record instead of adding a second.
// Two records may share a carId; the first in list order wins.
export function findMyCarByCarId(state, carId) {
  if (!carId) return null;
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  return cars.find((c) => c.carId === carId) ?? null;
}

// One field edit writes that field plus any number the record lacks, not the
// whole form: this tab's other fields can be older than the record, and writing
// them back would undo another tab's edit.
export function carEditPatch(saved, field, inputs) {
  if (!saved || !CAR_NUMBER_KEYS.includes(field)) return inputs;
  const src = inputs && typeof inputs === "object" ? inputs : {};
  const out = { [field]: src[field] };
  for (const k of CAR_NUMBER_KEYS) {
    if (positiveNumber(saved[k]) === undefined) out[k] = src[k];
  }
  return out;
}

// Same outcome as mergeCarOverride, since main.js writes both stores together: a
// value failing positiveNumber keeps the saved one (here via the spread). Only
// CAR_NUMBER_KEYS are read, so the outlet cannot reach a record.
export function applyMyCarEdit(state, id, inputs) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  const target = cars.find((c) => c.id === id);
  if (!target) return { ok: false, reason: "not-found", state: asState(state) };

  const src = inputs && typeof inputs === "object" ? inputs : {};
  const next = { ...target };
  for (const k of CAR_NUMBER_KEYS) {
    const v = positiveNumber(src[k]);
    if (v !== undefined) next[k] = v;
  }
  return {
    ok: true,
    reason: "ok",
    state: { v: CARS_V, cars: cars.map((c) => (c === target ? next : c)), activeId: state?.activeId ?? null },
  };
}

// Separate from applyMyCarEdit because the rules are opposite: a cleared number
// keeps its last value, a cleared name clears. cleanName matches safeCar's read,
// so main.js can mirror the result into prefs.customName as is.
export function renameMyCar(state, id, name) {
  const cars = Array.isArray(state?.cars) ? state.cars : [];
  const target = cars.find((c) => c.id === id);
  if (!target) return { ok: false, reason: "not-found", state: asState(state) };

  const next = { ...target, name: cleanName(name, MAX_CUSTOM_NAME_LEN) };
  return {
    ok: true,
    reason: "ok",
    state: { v: CARS_V, cars: cars.map((c) => (c === target ? next : c)), activeId: state?.activeId ?? null },
  };
}

function asState(state) {
  return state && typeof state === "object" ? state : emptyCarsState();
}

// --- Migration from the legacy prefs ----------------------------------------
//
// Pure, with the dataset passed in, so it runs in tests against a hand-written
// legacy prefs object: this is the step that could silently lose a user's numbers.

// A source guard in test/myCars.test.mjs pins this as the only copy of the literal.
export const CUSTOM_CAR_ID = "__custom__";

// A failing label lookup costs the label, not the migration.
function labelOf(labelFor, carId) {
  if (typeof labelFor !== "function") return "";
  try {
    const s = labelFor(carId);
    return typeof s === "string" ? s : "";
  } catch {
    return "";
  }
}

// The active car first, then the rest by code-unit carId sort (no locale or
// insertion-order dependence). The active car takes the live top-level numbers,
// so the app renders the same after migration.
export function migrateCars(prefs, labelFor, getCar) {
  const p = prefs && typeof prefs === "object" ? prefs : {};
  const overrides = p.carOverrides && typeof p.carOverrides === "object" ? p.carOverrides : {};
  const activeCarId = typeof p.carId === "string" && p.carId ? p.carId : null;

  // JSON.parse makes "__proto__" a real own key, so Object.keys lists it.
  const keys = Object.keys(overrides).filter((k) => !RESERVED_KEYS.has(k));
  const ordered = activeCarId ? [activeCarId, ...keys.filter((k) => k !== activeCarId).sort()] : keys.sort();

  // Cars over the cap are not lost: carOverrides is still written. The caller
  // is told which did not fit.
  const kept = ordered.slice(0, MAX_MY_CARS);
  const dropped = ordered.slice(MAX_MY_CARS);

  const drafts = kept.map((carId, i) => {
    const ov = overrides[carId] && typeof overrides[carId] === "object" ? overrides[carId] : {};
    const live = carId === activeCarId;
    const draft = {
      id: `c${i + 1}`,
      carId,
      label: labelOf(labelFor, carId),
      // customName only ever described the custom car.
      name: carId === CUSTOM_CAR_ID ? p.customName : "",
      // From the dataset, like the label; none if the carId no longer resolves.
      // The override's legacy powerKw is an outlet reading and never lands here.
      maxKw: datasetChargeKw(getCar, carId),
    };
    for (const k of CAR_NUMBER_KEYS) {
      const v = live ? (positiveNumber(p[k]) ?? positiveNumber(ov[k])) : positiveNumber(ov[k]);
      if (v !== undefined) draft[k] = v;
    }
    return draft;
  });

  // Through the sanitizer, so the output is a fixed point of the read path.
  const activeId = activeCarId ? "c1" : null;
  return { payload: sanitizeCarsPayload({ v: CARS_V, cars: drafts, activeId }), dropped };
}

// Migrate once, with one write, or not at all. Any failure means no write and
// the app keeps working from sicc.prefs.v1. The key's presence marks it done,
// so cars the user later deletes are not resurrected.
export function migrateIfNeeded(prefs, labelFor, getCar) {
  try {
    if (localStorage.getItem(CARS_KEY) !== null) return { migrated: false, reason: "already-present", dropped: [] };

    const { payload, dropped } = migrateCars(prefs, labelFor, getCar);
    // No write for zero cars: an empty payload would mark the migration done.
    if (!payload.cars.length) return { migrated: false, reason: "nothing-to-migrate", dropped };

    if (!saveMyCars(payload).ok) return { migrated: false, reason: "write-refused", dropped };
    return { migrated: true, reason: "ok", dropped, cars: payload.cars.length };
  } catch {
    return { migrated: false, reason: "failed", dropped: [] };
  }
}

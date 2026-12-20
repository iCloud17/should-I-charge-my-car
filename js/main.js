// main.js - wire inputs → calc → render. Persist to localStorage.

import { breakevenKwhPrice, chargeCurve, verdict, rateAtTime, rateAtElapsed } from "./calc.js";
import * as U from "./units.js";
import {
  loadPrefs,
  savePrefs,
  resetPrefs,
  defaultPrefs,
  applyCarEdit,
  applyCarSelection,
  persistableFrom,
  CAR_EDIT_FIELDS,
  MAX_CUSTOM_NAME_LEN,
  clearCharger,
  restoreCharger,
  hasChargerInput,
} from "./storage.js";
import { loadCars, getCar, getCars, carLabel, maxLabelLength, chargeDrawKw } from "./cars.js";
import {
  CUSTOM_CAR_ID,
  MAX_MY_CARS,
  CARS_KEY,
  loadMyCars,
  saveMyCars,
  clearMyCars,
  emptyCarsState,
  migrateIfNeeded,
  addMyCar,
  removeMyCar,
  setActiveMyCar,
  applyMyCarEdit,
  renameMyCar,
  refreshMyCars,
  activeMyCar,
  findMyCarByCarId,
  savedCarNumbers,
  savedCarDraft,
  savedCarCeilingKw,
} from "./myCars.js";
import {
  showsAddControl,
  addControlLabel,
  showsChipRow,
  showsRemoveLink,
  showsCarListActions,
  showsNameField,
  buildChips,
  chipBaseLabel,
  chipLabelFor,
  checkedChipId,
  copyBaseName,
  takenCarNames,
  nextCopyName,
  pickerOpenQuery,
  nextChipIndex,
  addRefusalMessage,
  addWriteFailedMessage,
  addedMessage,
  carSummaryLabel,
  carTileSource,
  carTileStartsOpen,
  newCarName,
  defaultCarName,
  withDefaultNames,
  legacyNameSlot,
  nameFieldValue,
  removedMessage,
  removeWriteFailedMessage,
  removeConfirmQuestion,
  removeGoneMessage,
  nameWriteFailedMessage,
  numbersWriteFailedMessage,
  selectionWriteFailedMessage,
  resetConfirmQuestion,
  resetDoneMessage,
} from "./myCarsUi.js";
import { $, parseNum, money, nextOptionIndex, enterAction, describedByWith } from "./ui.js";
import * as UI from "./ui.js";
import {
  cardFor,
  advancedFor,
  inclusionNote,
  numText,
  chargeForReadout,
  chargeForSlider,
  rememberedChargeFor,
  effectivePerKwh,
  speedSummary,
} from "./cardUi.js";
import * as Card from "./cardUi.js";
import * as MyCars from "./myCars.js";
import { applyTheme, nextThemeMode, themeLabel } from "./theme.js";
import { track, trackWhenReady } from "./analytics.js";
import {
  addTouRow,
  addDurRow,
  addTimeFeeRow,
  addTaxRow,
  readSchedule,
  readDurationTiers,
  readTimeFee,
  readTaxRate,
} from "./editorRows.js";
import { createDropdown } from "./dropdown.js";

let prefs = loadPrefs();
let myCars = emptyCarsState(); // sicc.cars.v1, filled in by initMyCars() at boot
// Every write to sicc.cars.v1 waits for initMyCars() to finish: the key existing
// records that the one-shot migration ran, so an early write would lose carOverrides.
let myCarsLive = false;
let rateMode = "flat"; // "flat" | "tod" | "dur" (volatile - never persisted)
let chargeCapMin = null; // "charge for" slider value in minutes (volatile)
let capTouched = false; // has the user dragged the "charge for" slider?
let currencyDropdown = null,
  unitDropdown = null; // built in attachEvents()

const setText = (el, text) => {
  if (text !== null) el.textContent = text;
};

// The battery box shows usable size and stores charger energy (see units.js).
// It stays as typed until the one-time fix below has noted the saved numbers
// (setUpBatteryBox decides), and when a stale cached units.js lacks these exports.
const BATTERY = U.batteryForDisplay && U.batteryPairs && U.fixTypedBatteries ? U : null;
let batteryLive = false;
const batteryForDisplay = (v) => (batteryLive ? BATTERY.batteryForDisplay(v) : v);
const batteryToCanonical = (v) => (batteryLive ? BATTERY.batteryToCanonical(v) : v);

// Newer exports are read with fallbacks: a named import that a stale cached
// cardUi.js, myCars.js or ui.js lacks would stop the app from starting.
const bestValueTip = Card.bestValueTip || (() => null);
// An older cardUi.js: the minimum and maximum still bill.
const chargerLimits =
  Card.chargerLimits ||
  ((minCost, maxCost, noted) =>
    minCost > 0 || maxCost > 0 || noted
      ? { ...noted, min: minCost > 0 ? minCost : null, max: maxCost > 0 ? maxCost : null }
      : null);
const carEditPatch = MyCars.carEditPatch || ((_saved, _field, inputs) => inputs);
const shownCarNumbers =
  MyCars.shownCarNumbers ||
  ((saved, get) => ({ ...Object.fromEntries(CAR_EDIT_FIELDS.map((k) => [k, NaN])), ...savedCarNumbers(saved, get) }));
const PRICE_DIGITS = UI.PRICE_DIGITS || 3;
// Only money boxes (the exact-number boxes other than tax) are read in a currency.
const moneyCurrency = (el) =>
  UI.EXACT_NUMBER_FIELDS && el.matches(UI.EXACT_NUMBER_FIELDS) && !el.matches(".tax-pct") ? prefs.currency : undefined;
const committedFieldText = UI.committedNumText
  ? (el) => UI.committedNumText(el.value, el.matches(UI.EXACT_NUMBER_FIELDS) ? PRICE_DIGITS : 2, moneyCurrency(el))
  : (el) => {
      const n = parseNum(el.value);
      return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "";
    };

// --- Read canonical model values from the DOM (converting from display units) ---
function readInputs() {
  const system = prefs.units;
  const read = (id, toCanonical) =>
    U.canonicalFromField($(id).value, painted.get(id), (text) => toCanonical(parseNum(text, moneyCurrency($(id)))));
  const asTyped = (v) => v;

  return {
    gasPrice: read("gasPrice", (v) => U.gasPriceToCanonical(v, system)),
    yourRate: read("yourRate", asTyped), // $/kWh is universal
    mpg: read("mpg", (v) => U.economyToCanonical(v, system)),
    miPerKwh: read("miPerKwh", (v) => U.efficiencyToCanonical(v, system)),
    batteryKwh: read("batteryKwh", batteryToCanonical),
    sessionFee: read("sessionFee", asTyped) || 0,
    // A stale cached index.html lacks these boxes: bill what prefs holds.
    minCost: $("minCost") ? read("minCost", asTyped) || 0 : prefs.minCost || 0,
    maxCost: $("maxCost") ? read("maxCost", asTyped) || 0 : prefs.maxCost || 0,
    powerKw: read("powerKw", asTyped),
    startPct: parseNum($("startPct").value),
    targetPct: parseNum($("targetPct").value),
  };
}

// `m` must carry the raw outlet power: the car's cap applies later, at drawKw.
function persistFrom(m, save = true) {
  // Set here (and where the charger is cleared or restored) because a stale cached storage.js lacks them.
  prefs = { ...persistableFrom(prefs, m), minCost: m.minCost, maxCost: m.maxCost };
  if (save) savePrefs(prefs);
}

// --- Keeping a time-of-day price current -------------------------------------
// While Time of day is on screen and the page is visible, redraw as the minute
// turns. That redraw saves nothing: prefs is written whole per tab, so an idle
// tab saving every minute would undo another tab's changes.
let renderedAtMin = null;
let clockRedraw = false;
let clockTimer = 0;

// Never draws, so render() can call it.
function followClock() {
  clearTimeout(clockTimer);
  clockTimer = 0;
  if (rateMode !== "tod" || document.hidden) return;
  clockTimer = setTimeout(redrawIfClockMoved, 60_000 - (Date.now() % 60_000) + 250);
}

function redrawIfClockMoved() {
  if (rateMode === "tod" && !document.hidden && nowMinutes() !== renderedAtMin) {
    clockRedraw = true;
    try {
      render();
    } finally {
      clockRedraw = false;
    }
  }
  followClock();
}

// --- Render everything from current inputs ---
function render() {
  const m = readInputs();
  const cur = prefs.currency;
  // Read once, so the price and the note cannot land either side of a minute.
  const nowMin = nowMinutes();

  const be = breakevenKwhPrice({ gasPrice: m.gasPrice, mpg: m.mpg, miPerKwh: m.miPerKwh });
  const card = $("resultCard");
  const headline = $("headline");
  const sub = $("subline");
  const timeline = $("timeline");
  const touNote = $("touNote");
  const timeNote = $("timeNote");
  const worthTip = $("worthTip");
  const detailLine = $("detailLine");

  // The one active pricing model becomes rateOf: tod by clock time from now,
  // dur by elapsed charging time, flat a single rate. The time fee goes on top.
  const timeTiers = readTimeFee(prefs.currency);
  const hasTimeTiers = timeTiers.some((t) => t.perHour > 0); // a $0/hr row alone is no fee
  const taxRate = readTaxRate();
  const hasTax = taxRate > 0;
  let rateOf = null,
    schedule = null,
    hasRate = false,
    startClockMin = 0,
    durTiers = null;
  if (rateMode === "tod") {
    schedule = readSchedule(prefs.currency);
    if (schedule.length) {
      rateOf = (clock) => rateAtTime(schedule, clock);
      hasRate = true;
      startClockMin = nowMin;
    }
  } else if (rateMode === "dur") {
    durTiers = readDurationTiers(prefs.currency);
    if (durTiers.length) {
      rateOf = (_clock, elapsed) => rateAtElapsed(durTiers, elapsed);
      hasRate = true;
    }
  }
  if (!rateOf) {
    // Only flat mode reads the price field (hidden in the other modes), so tod
    // or dur with no rows yet has no price and shows the break-even prompt.
    if (rateMode === "flat") hasRate = Number.isFinite(m.yourRate) && m.yourRate >= 0;
    rateOf = () => (hasRate ? m.yourRate : 0);
  }

  // Cap to the car's onboard charger here, at the point of use. m.powerKw stays
  // raw so the stored value never ratchets down and loses what the user typed.
  const drawKw = chargeDrawKw(m.powerKw, ceilingCar());

  // Where the energy rate changes, so the curve bills each change at its minute.
  const rateChangeMin = durTiers ? durTiers.map((t) => t.start) : [];
  const rateChangeClock = schedule ? schedule.map((p) => p.start) : [];
  const limits = chargerLimits(m.minCost, m.maxCost, priceNotes.limits);
  const minTotal = limits?.min ?? 0;
  const maxTotal = limits?.max ?? Infinity;
  const curveArgs = {
    batteryKwh: m.batteryKwh,
    startPct: m.startPct,
    targetPct: m.targetPct,
    powerKw: drawKw,
    rateOf,
    sessionFee: m.sessionFee,
    timeTiers,
    taxRate,
    breakeven: be,
    startClockMin,
    rateChangeMin,
    rateChangeClock,
    minTotal,
    maxTotal,
  };

  // Full charge first: its duration is the far end of the "charge for" slider.
  const full = chargeCurve({ ...curveArgs, capMinutes: Infinity });
  const fullChargeMin = full.fullMinutes;

  // Stopping early changes the price only when it rises with time: a time fee
  // or by-duration tiers. Otherwise the "Charge for" slider is pointless.
  const canStopEarly = hasTimeTiers || rateMode === "dur";

  // A per-session minimum or maximum, or a listed price left out of the total,
  // makes every "stop here" tip unsafe: a stop under the minimum costs more per kWh.
  // A confirmed price stays confirmed only while its rows are unchanged; after a
  // change it is asked about again but never offered for adding (the rows may hold it).
  const changed = (x) => x.confirmed !== undefined && entrySig(x.component) !== x.confirmed;
  if ((priceNotes.missing ?? []).some(changed)) {
    priceNotes = {
      ...priceNotes,
      missing: priceNotes.missing.map((x) =>
        changed(x) ? { ...x, done: null, reopened: true, addable: false, sig: undefined, confirmed: undefined } : x,
      ),
    };
  }
  const missingOpen = (priceNotes.missing ?? []).filter((x) => !x.done);

  // The longest charge that still beats gas, and whether even a short one loses.
  const worthLimitMin = !limits && !missingOpen.length && canStopEarly && full.everWorth ? full.worthLimitMin : null;
  const fullNotWorth = !limits && !missingOpen.length && canStopEarly && !full.everWorth;

  // The partial charge that saves the most vs gas, all-in; cardUi.js owns the rule.
  const vFull = verdict(full.effectivePerKwh, be);
  const tip =
    limits || missingOpen.length
      ? null
      : bestValueTip({
          full,
          curveArgs,
          m,
          units: prefs.units,
          cur,
          breakeven: be,
          rateMode,
          hasTimeTiers,
          worthLimitMin,
        });
  // Suggest the partial charge when the full one is not a clear win but the stop is.
  const showBriefly = !!(tip && vFull !== "worth");

  // The slider's stop if the user moved it, else the full charge. A Charge
  // briefly card shows the full charge's cost; its tip prices the stop.
  let cap = Infinity;
  if (canStopEarly && capTouched && Number.isFinite(chargeCapMin) && chargeCapMin < fullChargeMin - 0.5)
    cap = chargeCapMin;
  const session = cap === Infinity ? full : chargeCurve({ ...curveArgs, capMinutes: cap });

  const showChargeFor = canStopEarly && fullChargeMin > 0;
  updateChargeSlider(showChargeFor, fullChargeMin, session.minutes, session.soc, hasTimeTiers);
  ({ capTouched, chargeCapMin } = rememberedChargeFor(showChargeFor, capTouched, chargeCapMin));

  const kwh = session.kwhFromCharger;
  const timeFee = session.timeFee;
  const hasTimeFee = timeFee > 0;
  // With no kWh only the energy rate is judged, so fees are named as left out.
  const feesLeftOut = !(kwh > 0) && (m.sessionFee > 0 || hasTimeTiers);
  const hasFees = m.sessionFee > 0 || hasTimeFee || hasTax || feesLeftOut;
  // One wording for both cards, so they cannot drift apart.
  const inclNote = inclusionNote(hasTax, m.sessionFee > 0 || hasTimeFee, feesLeftOut);

  const effective = effectivePerKwh({ hasRate, kwh, session, rateOf, startClockMin, taxRate });
  // A total set by a minimum or maximum is not rate times energy, so quote per kWh.
  const showEffective = rateMode !== "flat" || hasFees || Boolean(session.limitApplied);

  // --- Analytics: categorical funnel + feature usage (each once per session) ---
  if (Number.isFinite(m.mpg) && Number.isFinite(m.miPerKwh)) {
    track("car-selected");
    track(prefs.carId && prefs.carId !== CUSTOM_CAR_ID ? "car-from-list" : "car-custom");
  }
  if (hasRate) {
    track("charger-priced");
    track(rateMode === "tod" ? "mode-time-of-day" : rateMode === "dur" ? "mode-by-duration" : "mode-flat");
  }
  if (m.sessionFee > 0) track("fees-session");
  if (m.minCost > 0) track("fees-minimum");
  if (m.maxCost > 0) track("fees-maximum");
  if (hasTimeTiers) track("fees-time");
  if (hasTax) track("fees-tax");

  const view = cardFor({
    m,
    be,
    cur,
    units: prefs.units,
    hasRate,
    session,
    full,
    drawKw,
    effective,
    showEffective,
    inclNote,
    rateMode,
    schedule,
    hasTimeTiers,
    worthLimitMin,
    fullNotWorth,
    tip,
    showBriefly,
    feesLeftOut,
    limits,
    notIncluded: missingOpen,
    carChosen: Boolean(prefs.carId),
    now: nowMin,
  });

  // track() is impure, so it stays out of cardFor.
  if (view.counted) {
    const v = verdict(effective, be);
    track("verdict-shown");
    track(
      view.showBriefly
        ? "verdict-charge-briefly"
        : v === "worth"
          ? "verdict-charge-it"
          : v === "gas"
            ? "verdict-use-gas"
            : "verdict-toss-up",
    );
  }

  card.dataset.verdict = view.verdict;
  headline.textContent = view.headline;
  sub.textContent = view.sub;
  detailLine.hidden = view.detailLine.hidden;
  setText(detailLine, view.detailLine.text);
  timeline.hidden = view.timeline.hidden;
  setText(timeline, view.timeline.text);
  touNote.hidden = view.touNote.hidden;
  setText(touNote, view.touNote.text);
  timeNote.hidden = view.timeNote.hidden;
  setText(timeNote, view.timeNote.text);
  worthTip.hidden = view.worthTip.hidden;
  setText($("worthTipLead"), view.worthTip.lead);
  setText($("worthTipSub"), view.worthTip.sub);
  // A stale cached index.html may lack #priceNote; the calculator must still render.
  renderMissing();
  const priceNoteEl = $("priceNote");
  if (priceNoteEl) {
    const priceNote = priceNoteText({ ...priceNotes, limits }, cur, view.limitBound);
    priceNoteEl.hidden = !priceNote;
    setText(priceNoteEl, priceNote);
  }

  renderAdvanced(m, cur, session, effective, timeFee, drawKw, Boolean(limits?.crossed));
  updatePresetActive();
  persistFrom(m, !clockRedraw);
  offerNewCharger();
  renderedAtMin = nowMin;
  followClock();
}

// The dataset row for the selected car, or null for a custom car or none yet.
// Never cap power in readInputs: a capped m.powerKw would be stored. No test catches that.
function currentCar() {
  return prefs.carId && prefs.carId !== CUSTOM_CAR_ID ? getCar(prefs.carId) : null;
}

// --- Saved cars -------------------------------------------------------------
// sicc.cars.v1 is the read source for a car's numbers; sicc.prefs.v1 and
// carOverrides are still written as the rollback. Only this file imports both,
// so a stale cached myCars.js can never delete saved cars through savePrefs.
// To keep the stores level, saveCarNumbers is the one writer of car numbers,
// selectMyCar runs with applyCarSelection, and a record for another car than
// prefs.carId reads as absent (the five-car cap can refuse a car prefs took).

// Empty when the dataset cannot answer, which migrateCars reads as a missing
// label, never as a missing car.
function labelForCarId(carId) {
  const car = getCar(carId);
  return car ? carLabel(car) : "";
}

// Names are filled on read and reach disk with the next real write: a load that
// wrote would set two tabs answering each other forever.
function namedState(state) {
  return { ...state, cars: withDefaultNames(state.cars, getCar) };
}

// Silent either way: a user who never used saved cars has nothing to be told.
function initMyCars() {
  try {
    // Not without the dataset: the one-shot migration would write every car with
    // no label or maxKw. The next load with the list migrates; until then, read only.
    if (!getCars().length) {
      myCars = namedState(loadMyCars());
      return;
    }
    // Counted, not said: boot()'s repaint would clear the note before anyone read it.
    if (migrateIfNeeded(prefs, labelForCarId, getCar).reason === "write-refused") countWriteRefused();
    myCars = namedState(loadMyCars());
    myCarsLive = true;
  } catch {
    // initMyCars runs before attachEvents and boot, so an escape would cost the
    // whole app. Fall back to prefs.
    myCars = emptyCarsState();
    myCarsLive = false;
  }
}

// --- One-time fix for battery sizes typed before the box converted ----------
// See units.js. Its own key, which older builds never touch, holds
// { arrived: [[carId, kWh], ...] } until the fix has run, then { done: true }.
// Never re-applied, even when a stale open tab saves old numbers back: a number
// may by then be one the fix made, and adding the loss twice is worse.
const BATTERY_FIX_KEY = "sicc.batteryfix.v1";

// On the first run with the car list, note every saved battery number. Only
// those may be fixed, so a number typed later never gets the loss added twice.
function noteBatteriesOnArrival() {
  if (!BATTERY) return;
  try {
    if (localStorage.getItem(BATTERY_FIX_KEY) !== null) return;
    localStorage.setItem(BATTERY_FIX_KEY, JSON.stringify({ arrived: BATTERY.batteryPairs(prefs, loadMyCars()) }));
  } catch {
    /* storage unavailable: nothing was saved to fix either */
  }
}

// Needs the car list to tell a list number from a typed one. Saved cars are
// written first because that store can refuse; then nothing is marked done.
function fixTypedBatteries() {
  if (!BATTERY || !myCarsLive) return;
  let state;
  try {
    state = JSON.parse(localStorage.getItem(BATTERY_FIX_KEY));
  } catch {
    return;
  }
  if (!state || typeof state !== "object" || state.done || !Array.isArray(state.arrived)) return;
  const fixed = BATTERY.fixTypedBatteries(prefs, myCars, state.arrived, getCar);
  if (fixed.carsChanged) {
    const wrote = saveMyCars(fixed.cars);
    if (!wrote.ok) return;
    myCars = fixed.cars;
  }
  if (fixed.prefsChanged) {
    prefs = fixed.prefs;
    savePrefs(prefs);
  }
  try {
    localStorage.setItem(BATTERY_FIX_KEY, JSON.stringify({ done: true }));
  } catch {
    /* retried next load */
  }
}

// Once the note is taken, new typing must be stored the new way. An unreadable
// key counts as taken: nothing could be saved there for the fix to protect.
function batteryNoteTaken() {
  try {
    return localStorage.getItem(BATTERY_FIX_KEY) !== null;
  } catch {
    return true;
  }
}

// Only a load without the car list and before any note keeps the old way; the
// next load with the list notes what was typed there.
function setUpBatteryBox() {
  if (!BATTERY) return;
  if (myCarsLive) {
    noteBatteriesOnArrival();
    fixTypedBatteries();
  }
  batteryLive = myCarsLive || batteryNoteTaken();
}

// The saved record for the car on screen, only when both stores agree on the car.
function activeSavedCar() {
  if (!prefs.carId) return null;
  const saved = activeMyCar(myCars);
  return saved && saved.carId === prefs.carId ? saved : null;
}

// The battery size picking this car fills in, in setCar's order. NaN for My own
// car or a car the list no longer has.
function carOwnBattery() {
  const car = prefs.carId && prefs.carId !== CUSTOM_CAR_ID ? getCar(prefs.carId) : null;
  if (!car) return NaN;
  const saved = activeSavedCar();
  return (saved ? savedCarNumbers(saved, getCar) : applyCarSelection(prefs, car)).batteryKwh;
}

// An empty or 0 box on a listed car gets the car's size back; with no kWh the
// verdict leaves fees out. The stores kept the last good number, so no write.
function putBackCarBattery() {
  const kwh = carOwnBattery();
  if (!(kwh > 0)) return;
  prefs = { ...prefs, batteryKwh: kwh };
  paint("batteryKwh", batteryForDisplay(kwh), 2, kwh);
  render();
}

// Point the store at the record for carId, or at nothing. Never creates one: only
// addCurrentCar grows the list, or browsing would fill the five-car cap. No record
// means deselect, so a stale chip never sits beside another car's numbers.
function selectMyCar(carId) {
  if (!myCarsLive) return { saved: null, wrote: NO_REFUSAL };
  // Re-found because two records may share a carId, and the first one answers.
  const found = findMyCarByCarId(myCars, carId);
  myCars = setActiveMyCar(myCars, found?.id ?? null).state;
  // A refused write is returned, not undone: the car is already on screen, and
  // the caller's repaint would clear a note said here.
  const wrote = saveMyCars(myCars);
  return { saved: activeMyCar(myCars), wrote };
}

// Nothing for a car from the list: its unedited numbers follow the dataset.
function customNumbersOnScreen() {
  if (prefs.carId !== CUSTOM_CAR_ID) return {};
  const m = readInputs();
  return Object.fromEntries(CAR_EDIT_FIELDS.filter((k) => m[k] > 0).map((k) => [k, m[k]]));
}

// The only caller of addMyCar: picking shows a car, this saves one. Every
// refusal is said, a failed write included, so no chip claims an unsaved car.
function addCurrentCar() {
  if (!myCarsLive) return;

  const car = currentCar();
  const saved = activeSavedCar();
  // A copy gets a name of its own: the chip suffix is positional, so a removal
  // would renumber it.
  const copied = saved
    ? nextCopyName(copyBaseName(saved, getCar), takenCarNames(myCars.cars, getCar), MAX_CUSTOM_NAME_LEN)
    : "";
  const label = car ? carLabel(car) : (saved?.label ?? "");
  const name = newCarName(
    copied,
    legacyNameSlot(prefs.carId === CUSTOM_CAR_ID, prefs.customName),
    defaultCarName({ carId: prefs.carId, label }, getCar),
  );
  const draft = prefs.carId === CUSTOM_CAR_ID ? { name } : { name, label };

  // Seed with the numbers on screen. A saved car's record beats carOverrides,
  // which has one slot per model and may hold another copy's numbers. A custom
  // car has no dataset row, so the screen fills whatever the record lacks.
  const seed = saved
    ? { ...customNumbersOnScreen(), ...savedCarDraft(saved) }
    : { ...prefs.carOverrides?.[prefs.carId], ...customNumbersOnScreen() };
  const res = addMyCar(myCars, { ...seed, ...draft, carId: prefs.carId }, getCar);
  if (!res.ok) {
    sayMyCarsNote(addRefusalMessage(res.reason, MAX_MY_CARS));
    return;
  }

  // addMyCar appends, so the new record is last. A carId lookup would find the
  // original of a copy.
  const added = res.state.cars[res.state.cars.length - 1];
  const next = setActiveMyCar(res.state, added.id).state;
  const wrote = saveMyCars(next);
  if (!wrote.ok) {
    // `next` is dropped, so the screen and the disk still agree.
    sayWriteRefused(addWriteFailedMessage(wrote.reason));
    return;
  }
  myCars = next;

  // Counted after the write, so a refused add is not reported. trackWhenReady,
  // because a one-shot act never retries a track() sent before GoatCounter loads.
  trackWhenReady("cars-added");
  // The 1 to 2 transition: `=== 2`, not `>= 2`, or every later add re-reports it.
  if (next.cars.length === 2) trackWhenReady("cars-second-added");
  if (copied) trackWhenReady("cars-copy-added");

  // customName follows the active record (as in switchToMyCar), or the copy
  // would be named after the car it was copied from.
  if (prefs.carId === CUSTOM_CAR_ID) {
    prefs.customName = added.name;
    savePrefs(prefs);
  }

  $("carName").textContent = carSummaryText(added, car);
  writeDisplayValues();
  renderMyCars();
  render();
  // After the repaint, which clears the note. This live region is all a screen
  // reader gets.
  sayMyCarsNote(addedMessage(chipBaseLabel(added, getCar)));

  // The app named the copy, so open the panel and select the name: a hidden
  // suggestion is never edited, and one keystroke replaces a selected one.
  if (copied) {
    $("tweak").open = true;
    $("carNickname").focus();
    $("carNickname").select();
  }
}

// What a write that was never refused answers: callers read `.ok` to decide
// whether to speak.
const NO_REFUSAL = { ok: true, reason: "ok" };

// The one writer of a car's numbers: both stores from the same inputs in one
// call (a test pins one call to each). carOverrides goes first and always, as
// the rollback. Answers `{ ok, reason }` like saveMyCars.
function saveCarNumbers(inputs) {
  prefs = applyCarEdit(prefs, prefs.carId, inputs);
  savePrefs(prefs);

  // A store read without the car list is for reading only (initMyCars).
  const saved = myCarsLive ? activeSavedCar() : null;
  if (!saved) return NO_REFUSAL;
  const res = applyMyCarEdit(myCars, saved.id, inputs);
  if (!res.ok) return NO_REFUSAL;
  const wrote = saveMyCars(res.state);
  if (wrote.ok) myCars = res.state;
  return wrote;
}

// The one writer of a car's name. The saved record is the source of truth;
// customName is its rollback mirror, copied from the record, only for the custom
// car, and never after a refused write. With no record the text goes to customName.
function saveCarName(text) {
  const saved = myCarsLive ? activeSavedCar() : null;
  let name = text;
  if (saved) {
    const res = renameMyCar(myCars, saved.id, text);
    if (res.ok) {
      const wrote = saveMyCars(res.state);
      if (!wrote.ok) return wrote;
      myCars = res.state;
      name = activeMyCar(myCars)?.name ?? "";
    }
  }
  if (prefs.carId === CUSTOM_CAR_ID) prefs.customName = name;
  savePrefs(prefs);
  return NO_REFUSAL;
}

// --- The saved-cars UI ------------------------------------------------------
// One painter (renderMyCars rebuilds the note, both links, the name field and
// the chips) and one switcher (switchToMyCar), so nothing is left half-repainted.

// One writer, so two different notes can never be on screen at once.
function sayMyCarsNote(text) {
  $("myCarsNote").textContent = text;
}

function clearMyCarsNote() {
  sayMyCarsNote("");
}

// Counted: a user losing a saved car is otherwise invisible from outside the browser.
function sayWriteRefused(text) {
  countWriteRefused();
  sayMyCarsNote(text);
}

// Split out for the migration, which is refused at boot with nobody to tell.
function countWriteRefused() {
  trackWhenReady("storage-refused");
}

// The rule is nameFieldValue in myCarsUi.js; both writers of the field read it here.
function carNameForField() {
  return nameFieldValue(activeSavedCar(), prefs.carId === CUSTOM_CAR_ID, prefs.customName);
}

// Through the same mismatch guard as the summary, so the two agree.
function activeCarHasName() {
  return Boolean(activeSavedCar()?.name?.trim());
}

// Repaints both readers of a car's name. The field is skipped while focused: a
// repaint may not take back a keystroke.
function repaintCarName() {
  $("carName").textContent = carSummaryText(activeSavedCar(), currentCar());
  const field = $("carNickname");
  if (document.activeElement !== field) field.value = carNameForField();
  renderMyCars();
}

// The refusal is said after the repaint, which clears the note.
function writeCarName(text) {
  const wrote = saveCarName(text);
  repaintCarName();
  if (!wrote.ok) sayWriteRefused(nameWriteFailedMessage(wrote.reason));
}

// On leaving the field, never on input: an emptied name settles on the car's default.
function settleCarName() {
  const saved = activeSavedCar();
  if (!saved || saved.name?.trim()) return;
  writeCarName(defaultCarName(saved, getCar));
}

function renderMyCars() {
  const cars = myCarsLive ? myCars.cars : [];
  // Asked once, so the four visibility rules cannot disagree within one repaint.
  const saved = activeSavedCar();
  const isSaved = Boolean(saved);

  // Cleared on every repaint, so an old refusal never sits beside a car that has
  // moved on. Messages meant to outlive a repaint are said after it.
  clearMyCarsNote();

  // Follows the car on screen, not the count; at the cap a tap says why not.
  const add = $("addCarBtn");
  add.hidden = !showsAddControl(myCarsLive, carTileSource(prefs.carId, currentCar(), saved) !== "none");
  add.textContent = addControlLabel(isSaved);

  // Hidden on the button itself: focusCarListAction reads this exact flag.
  $("removeCarBtn").hidden = !showsRemoveLink(cars.length, isSaved);

  // showsNameField decides who gets the field. The focus clause stays here:
  // clearing a name's last character must not hide the field mid-edit.
  const naming = document.activeElement === $("carNickname");
  $("nicknameField").hidden =
    // A saved car read without the car list can't be renamed (writes are off).
    (!myCarsLive && Boolean(saved)) ||
    (!naming && !showsNameField(cars.length, prefs.carId === CUSTOM_CAR_ID, activeCarHasName(), isSaved));

  // Shown from the first saved car, even with none selected: it is the way back.
  const row = $("myCarsRow");
  const chips = showsChipRow(cars.length);
  row.hidden = !chips;
  row.innerHTML = "";
  if (!chips) return;

  const activeId = checkedChipId(saved);
  for (const chip of buildChips(cars, getCar)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "preset my-cars__chip";
    b.dataset.myCarId = chip.id;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", chip.id === activeId ? "true" : "false");
    // Starts with the visible text, so voice control users can say what they see.
    b.setAttribute("aria-label", chip.accessibleName);
    // Roving tabindex: the group is one tab stop, on the selected chip.
    b.tabIndex = chip.id === activeId ? 0 : -1;
    const label = document.createElement("span");
    label.className = "my-cars__chip-label";
    label.textContent = chip.label;
    b.appendChild(label);
    row.appendChild(b);
  }

  // With nothing checked every chip is tabIndex -1 and Tab could never enter the
  // group, so park the tab stop on the first chip.
  if (!cars.some((c) => c.id === activeId)) {
    const first = row.querySelector(".my-cars__chip");
    if (first) first.tabIndex = 0;
  }
}

function myCarChipEls() {
  return [...$("myCarsRow").querySelectorAll(".my-cars__chip")];
}

// The rule is carSummaryLabel in myCarsUi.js. customName goes in only for the
// custom car, the only car it ever described.
function carSummaryText(saved, car) {
  return carSummaryLabel(saved, car, legacyNameSlot(prefs.carId === CUSTOM_CAR_ID, prefs.customName));
}

// Switch to a saved car. Not boot(): the charger inputs (rates, fees, rows, rate
// mode, slider) describe the charger, not the car, and must survive a switch.
// So this writes only prefs.carId, CAR_EDIT_FIELDS and a custom car's customName.
function switchToMyCar(id) {
  if (!myCarsLive) return;
  const res = setActiveMyCar(myCars, id);
  if (!res.ok) return;
  myCars = res.state;
  // A refusal is said, not undone (see selectMyCar), after the repaint below.
  const wrote = saveMyCars(myCars);

  const saved = activeMyCar(myCars);
  if (!saved) return;

  const car = saved.carId && saved.carId !== CUSTOM_CAR_ID ? getCar(saved.carId) : null;
  if (car) {
    prefs = applyCarSelection(prefs, car);
    $("carSearch").value = carLabel(car);
  } else {
    // A custom car, or one the dataset no longer has: the saved numbers are all there is.
    prefs.carId = saved.carId || CUSTOM_CAR_ID;
    // The legacy rollback mirror, as in saveCarName.
    if (prefs.carId === CUSTOM_CAR_ID) prefs.customName = saved.name || "";
    $("carSearch").value = saved.carId === CUSTOM_CAR_ID ? "My own car" : saved.label || "";
  }
  prefs = { ...prefs, ...shownCarNumbers(saved, getCar) };
  savePrefs(prefs);

  $("carName").textContent = carSummaryText(saved, car);
  // The panels stay as they are: the user is comparing saved cars, not picking one.
  writeDisplayValues();
  renderMyCars();
  render();
  if (!wrote.ok) sayWriteRefused(selectionWriteFailedMessage(wrote.reason));
}

// --- Removing a car ---------------------------------------------------------
// Asked first, in a modal (focus trap, Escape, a double tap swallowed): nothing
// puts back the numbers typed for a removed car.

// Drop the removed car's legacy override, but only once no saved car shares its
// carId, or the survivor's numbers would go too.
function forgetCarOverride(carId) {
  const all = prefs.carOverrides;
  if (!carId || !all || typeof all !== "object" || !(carId in all)) return;
  if (myCars.cars.some((c) => c.carId === carId)) return;
  const rest = { ...all };
  delete rest[carId];
  prefs = { ...prefs, carOverrides: rest };
  savePrefs(prefs);
}

// Removing the last car returns to the first-visit car via boot(), which leaves
// the charger rows and rate mode alone: unlike Reset everything, the charger stays.
function resetToFirstRunCar() {
  const d = defaultPrefs();
  prefs = {
    ...prefs,
    carId: d.carId,
    customName: d.customName,
    mpg: d.mpg,
    miPerKwh: d.miPerKwh,
    batteryKwh: d.batteryKwh,
  };
  savePrefs(prefs);
  boot();
}

// The dialog returns focus to the control that opened it, which the repaint may
// have hidden. Prefer the nearest list action, beside the note that announces it.
function focusCarListAction() {
  const at = [$("removeCarBtn"), $("addCarBtn")].find((el) => !el.hidden);
  // An empty list leaves the first-run screen, whose one job is the car search.
  (at ?? $("carSearch")).focus();
}

// Pinned when asked: another tab may re-point the selection while the modal is
// open, so re-finding the active car would remove a different one.
let removingCarId = null;

// Only the id and the name are taken; everything else is re-read on the answer.
function askRemoveCar() {
  if (!myCarsLive) return;
  const saved = activeMyCar(myCars);
  if (!saved) return;

  const dlg = $("removeCarDialog");
  if (dlg.open) return;
  removingCarId = saved.id;
  // The chip's words, suffix and all: the full name could match the car that survives.
  const question = removeConfirmQuestion(chipLabelFor(myCars.cars, saved.id, getCar));
  $("removeCarPrompt").textContent = question;

  // <dialog> needs Firefox 98 / Safari 15.4. Below that, window.confirm asks the
  // same question and spends the answer on the same removal.
  if (typeof dlg.showModal !== "function") {
    if (!window.confirm(question)) return;
    // confirm blocks the task queue, so another tab's storage event has not run
    // yet, and the reconcile below is gated on dlg.open and never reaches here.
    refreshMyCarsFromStore();
    removeActiveCar();
    return;
  }

  // Cleared rather than trusted: not every engine resets it on show.
  dlg.returnValue = "";
  dlg.showModal();
}

function removeActiveCar() {
  if (!myCarsLive) return;
  // The car the question named, which another tab may have removed meanwhile.
  const saved = myCars.cars.find((c) => c.id === removingCarId) ?? null;
  if (!saved) return;

  // Read before the removal, while the record still exists.
  const label = chipBaseLabel(saved, getCar);

  const res = removeMyCar(myCars, saved.id);
  if (!res.ok) return;

  // The write decides: on a refusal `res.state` is dropped, so nobody on a
  // shared device is told a car was deleted that is still on disk.
  const wrote = saveMyCars(res.state);
  if (!wrote.ok) {
    sayWriteRefused(removeWriteFailedMessage(wrote.reason));
    return;
  }
  myCars = res.state;
  // Only once the removal is on disk: the override is that car's rollback.
  forgetCarOverride(saved.carId);

  // Read back, not chosen here: removeMyCar owns which car is selected next.
  const next = activeMyCar(myCars);
  if (next) switchToMyCar(next.id);
  else resetToFirstRunCar();

  // After the repaint, which clears the note; a screen reader hears only this line.
  sayMyCarsNote(removedMessage(label));
  focusCarListAction();
}

// --- Resetting everything ---------------------------------------------------
// Asked first, in its own modal: every saved car goes for good. Not the remove
// dialog, which closes when another tab removes the car it names.

function askReset() {
  const dlg = $("resetDialog");
  if (dlg.open) return;
  // Read from disk rather than from myCars: what is on disk is what gets deleted.
  const question = resetConfirmQuestion(loadMyCars().cars.length);
  $("resetPrompt").textContent = question;

  // The same fallback as askRemoveCar. No re-read: the reset empties the store anyway.
  if (typeof dlg.showModal !== "function") {
    if (!window.confirm(question)) {
      trackWhenReady("reset-kept");
      return;
    }
    resetEverything();
    return;
  }

  dlg.returnValue = "";
  dlg.showModal();
}

function resetEverything() {
  prefs = resetPrefs();
  // Saved cars go too. Emptied, not deleted: the empty store keeps the one-shot
  // migration spent, or another tab's next save would let it migrate cars back.
  clearMyCars();
  myCars = emptyCarsState();
  // New charger's own clear, so a charger input added to it is reset too.
  clearChargerInputs();
  // A pending New charger or filled-price undo would bring back what this
  // cleared, and an open preview would fill it.
  dropChargerUndo();
  priceUndo = null;
  pricePreviewApi?.reset();
  // Location consent goes too, even when Find nearby price did not load this time.
  nearApi?.reset();
  import("./consent.js").then(({ clearAll }) => clearAll()).catch(() => {});
  $("carInfoNote").hidden = true;
  $("carInfoBtn").setAttribute("aria-expanded", "false");
  boot();
  trackWhenReady("reset-everything");

  // After boot(), which clears the note; then focus, as after removing the last car.
  sayMyCarsNote(resetDoneMessage());
  $("carSearch").focus();
}

// --- Two tabs ---------------------------------------------------------------
// Every tab writes its whole list, so a tab that has not re-read the disk saves
// another tab's changes away. One refresh function serves every trigger.

// A read only: a write here would fire a storage event back at the other tab,
// and the two would never settle. It repaints the list and the car's name, not
// the number fields, which hold this tab's edits (last write wins per field).
function refreshMyCarsFromStore() {
  if (!myCarsLive) return;

  // Read against the old list, the only one still holding a car this refresh removes.
  const dlg = $("removeCarDialog");
  const asked = dlg.open ? chipLabelFor(myCars.cars, removingCarId, getCar) : "";

  myCars = namedState(refreshMyCars(myCars.activeId));

  // Closed, not re-pointed: an answer about one car must not be spent on another.
  const questionGone = dlg.open && !myCars.cars.some((c) => c.id === removingCarId);
  if (questionGone) dlg.close("");

  repaintCarName();

  // After the repaint, which clears the note. Focus too: close() returns it to a
  // control the repaint may have hidden.
  if (questionGone) {
    sayMyCarsNote(removeGoneMessage(asked));
    focusCarListAction();
  }
}

// A car-shaped carrier whose chargeKw is the saved car's onboard ceiling, from
// the dataset or the snapshot saved with the car. A carrier, so chargeDrawKw
// stays the one place a ceiling is applied.
function ceilingCar() {
  const saved = activeSavedCar();
  return saved ? { chargeKw: savedCarCeilingKw(saved, getCar) } : currentCar();
}

// The car is not consulted: the field and the presets are both outlet rates.
function updatePresetActive() {
  const btns = [...document.querySelectorAll("#powerPresets .preset")];
  const view = speedSummary(
    parseNum($("powerKw").value),
    btns.map((btn) => ({
      name: btn.querySelector(".preset__name").textContent,
      kw: parseNum(btn.dataset.kw),
    })),
  );
  btns.forEach((btn, i) => {
    btn.classList.toggle("is-active", view.pressed[i]);
    btn.setAttribute("aria-pressed", String(view.pressed[i]));
  });
  $("speedPreset").hidden = view.name === null;
  $("speedName").textContent = view.name ?? "";
  $("speedRate").textContent = view.rate;
}

// Untouched, the "Charge for" slider sits at the full charge, so it changes nothing.
function updateChargeSlider(show, fullChargeMin, curMin, curSoc, hasTimeFeeContext = true) {
  const field = $("chargeForField");
  field.hidden = !show;
  if (!show) return;
  const slider = $("chargeForMin");
  const view = chargeForSlider(fullChargeMin, curMin, hasTimeFeeContext);
  slider.max = String(view.max);
  slider.value = String(view.value);
  $("chargeForOut").textContent = chargeForReadout(view.value, curSoc);
  $("chargeForNote").textContent = view.note;
}

function renderAdvanced(m, cur, session, effective, timeFee, drawKw, crossed) {
  const view = advancedFor({ m, cur, units: prefs.units, session, effective, timeFee, drawKw, crossed });
  setText($("advKwhLabel"), view.rangeLabel.text);
  setText($("advKwh"), view.range.text);
  setText($("advTimeLabel"), view.timeLabel.text);
  setText($("advTime"), view.time.text);
  $("advTimeFeeRow").hidden = view.timeFee.hidden;
  setText($("advTimeFee"), view.timeFee.text);
  $("advTotalRow").hidden = view.total.hidden;
  setText($("advTotal"), view.total.text);
}

// --- Units picker ---
// "Metric" alone is ambiguous (two metric systems), so metric triggers name their economy unit.
const UNIT_SYSTEMS = [
  { system: "imperial", trigger: "US", menu: "US (mpg, gallon)" },
  { system: "uk", trigger: "UK", menu: "UK (mpg, litre)" },
  { system: "metric", trigger: "L/100km", menu: "Metric (L/100km)" },
  { system: "kmL", trigger: "km/L", menu: "Metric (km/L)" },
];

function unitTriggerLabel(system) {
  const u = UNIT_SYSTEMS.find((x) => x.system === system);
  return u ? u.trigger : "US";
}

function applyUnitLabels() {
  const L = U.labels(prefs.units);
  const cur = prefs.currency;
  $("unitBtn").textContent = unitTriggerLabel(prefs.units);
  renderUnitMenu();
  $("gasPriceLabel").textContent = `Gas price (${cur}/${L.gasVolume})`;
  $("yourRateLabel").textContent = `Energy rate (${cur}/kWh)`;
  $("mpgLabel").textContent = `Gas ${L.fuelEconomy}`;
  $("effLabel").textContent = `Electric ${L.evEfficiency}`;
}

function writeDisplayValues() {
  const s = prefs.units;
  // Prices keep up to PRICE_DIGITS decimals, so a unit or currency switch never
  // rounds away what was typed (3.899). Car figures keep 2: a third is conversion noise.
  paint("gasPrice", U.gasPriceForDisplay(prefs.gasPrice, s), PRICE_DIGITS, prefs.gasPrice);
  paint("mpg", U.economyForDisplay(prefs.mpg, s), 2, prefs.mpg);
  paint("miPerKwh", U.efficiencyForDisplay(prefs.miPerKwh, s), 2, prefs.miPerKwh);
  paint("batteryKwh", batteryForDisplay(prefs.batteryKwh), 2, prefs.batteryKwh);
  paintChargerFields();
  $("startPct").value = prefs.startPct;
  $("targetPct").value = prefs.targetPct;
  // Keep the invariant even if a stored/edge value has start > target.
  if (parseNum($("startPct").value) > parseNum($("targetPct").value)) {
    $("startPct").value = $("targetPct").value;
  }
  $("startPctOut").textContent = `${$("startPct").value}%`;
  $("targetPctOut").textContent = `${$("targetPct").value}%`;
  $("carNickname").value = carNameForField();
  for (const id of ["curSym1", "curSym2", "curSym3", "curSym4", "curSym5"])
    if ($(id)) $(id).textContent = prefs.currency;
  $("currencyBtn").textContent = prefs.currency;
  renderCurrencyMenu();
}

// The fields New charger clears; it and its undo paint only these.
function paintChargerFields() {
  paint("yourRate", prefs.yourRate, PRICE_DIGITS);
  paint("sessionFee", prefs.sessionFee, PRICE_DIGITS);
  if ($("minCost")) paint("minCost", prefs.minCost, PRICE_DIGITS);
  if ($("maxCost")) paint("maxCost", prefs.maxCost, PRICE_DIGITS);
  paint("powerKw", prefs.powerKw, 2);
  // Dynamic pricing rows bake the symbol in at creation; refresh them too on a currency change.
  for (const el of document.querySelectorAll(
    "#touRows .input-money__sym, #durRows .input-money__sym, #timeFeeRows .input-money__sym",
  )) {
    el.textContent = prefs.currency;
  }
}

// Each field's last painted { text, value }, so readInputs can tell an untouched
// field from a typed one.
const painted = new Map();

function paint(id, display, digits, canonical = display) {
  const text = numText(display, digits);
  $(id).value = text;
  painted.set(id, { text, value: canonical });
}

// --- Time-of-day helpers ---
function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

// The editor rows (time-of-day, by-duration, time fee, tax) live in ./editorRows.js.

// Energy rate is hidden, never cleared, in the schedule modes, so a flat rate
// typed first is back on returning to Flat.
function applyRateMode() {
  $("touEditor").hidden = rateMode !== "tod";
  $("durEditor").hidden = rateMode !== "dur";
  $("yourRate").closest(".field").hidden = rateMode !== "flat";
  $("ratePanel").setAttribute("aria-labelledby", `rateModeName-${rateMode}`);

  if (rateMode === "tod" && $("touRows").children.length === 0) {
    addTouRow(prefs.currency, "00:00", "");
    addTouRow(prefs.currency, "16:00", "");
  }
  if (rateMode === "dur" && $("durRows").children.length === 0) {
    addDurRow(prefs.currency, 0, "");
    addDurRow(prefs.currency, 60, "");
  }
}

// --- New charger ------------------------------------------------------------
// Clears the charger so the last stop's fees cannot price the next one in an app
// that is never reloaded. Keeps the car, gas price, units, currency, theme,
// Battery now and Charge to. clearCharger (storage.js) rules the prefs half and
// clearChargerInputs the rest. Undone rather than confirmed; the undo ends once
// the charger holds something, or it would overwrite the new charger's prices.

// The undo puts back the same nodes the clear took: a copy loses each row's min/hr picker listener.
const CHARGER_ROW_IDS = ["touRows", "durRows", "timeFeeRows", "taxRows"];

// What the last New charger took, for as long as its undo is on offer.
let chargerUndo = null;

// NaN where blank. A start time or a tax name alone is not input; a typed 0 is.
function chargerRowValues() {
  return CHARGER_ROW_IDS.flatMap((id) => [...$(id).children]).map((row) =>
    parseNum(row.querySelector(".tou-rate, .dur-rate, .tf-rate, .tax-pct").value),
  );
}

function checkRateModeRadio() {
  for (const radio of document.querySelectorAll('input[name="rateMode"]')) radio.checked = radio.value === rateMode;
}

// Paints nothing, so a caller that repaints the whole page does not pay twice.
function clearChargerInputs() {
  const taken = {
    prefs: { ...prefs },
    rateMode,
    chargeCapMin,
    capTouched,
    rows: CHARGER_ROW_IDS.map((id) => [...$(id).children]),
    notes: priceNotes,
    powerTouched,
  };
  priceNotes = { limits: null, currencyFrom: null, missing: [] };
  powerTouched = false;
  for (const id of CHARGER_ROW_IDS) $(id).replaceChildren();
  prefs = clearCharger(prefs);
  prefs = { ...prefs, minCost: 0, maxCost: 0 };
  rateMode = "flat";
  chargeCapMin = null;
  capTouched = false;
  checkRateModeRadio();
  return taken;
}

function newCharger() {
  chargerUndo = clearChargerInputs();
  applyRateMode();
  paintChargerFields();
  render();
  sayChargerNote("Charger cleared.", true);
  $("yourRate").focus();
  trackWhenReady("charger-cleared");
}

// Never calls boot(), which would rebuild the car tile and every field.
function undoNewCharger() {
  const taken = chargerUndo;
  if (!taken) return;
  chargerUndo = null;
  prefs = {
    ...restoreCharger(prefs, taken.prefs),
    minCost: taken.prefs.minCost ?? 0,
    maxCost: taken.prefs.maxCost ?? 0,
  };
  priceNotes = taken.notes;
  powerTouched = taken.powerTouched;
  rateMode = taken.rateMode;
  chargeCapMin = taken.chargeCapMin;
  capTouched = taken.capTouched;
  checkRateModeRadio();
  // Before the rows go back: on an empty editor this seeds two blank rows, and
  // replaceChildren throws those away.
  applyRateMode();
  CHARGER_ROW_IDS.forEach((id, i) => {
    $(id).replaceChildren(...taken.rows[i]);
  });
  paintChargerFields();
  render();
  // After render(), which empties the note now that the charger holds something.
  sayChargerNote("Charger restored.", false);
  // Where the undo button was. The pill is back, as the restored charger has something to clear.
  $("newChargerBtn").focus();
  trackWhenReady("charger-clear-undone");
}

// The note in the Charger heading's slot, and its one writer.
function sayChargerNote(text, withUndo) {
  $("chargerNoteText").textContent = text;
  $("chargerUndoBtn").hidden = !withUndo;
}

function dropChargerUndo() {
  chargerUndo = null;
  sayChargerNote("", false);
}

// Called after persistFrom has updated prefs. Charger input both shows the pill
// and ends an undo still on offer.
function offerNewCharger() {
  const hasInput =
    hasChargerInput(prefs, { rows: chargerRowValues(), capTouched }) || prefs.minCost > 0 || prefs.maxCost > 0;
  $("newChargerBtn").hidden = !hasInput;
  if (hasInput) dropChargerUndo();
}

// --- A price filled from a screenshot (pricePreview.js) ---------------------------
// Apply replaces each price part the preview set; a part it did not mention
// keeps the user's entry, and the speed stays. The old charger, nodes and all,
// is kept for Undo until the charger changes again.
let priceUndo = null;
// The screenshot feature's handle, once it has loaded: { reset }.
let pricePreviewApi = null;
// Find nearby price's handle, once it has loaded: { reset }.
let nearApi = null;

// What the result says about a filled price until New charger, Undo or the next
// Apply: unread limits, a currency switched without converting the gas price,
// and listed prices the calculator cannot hold (`missing`, `done: null` until resolved).
let priceNotes = { limits: null, currencyFrom: null, missing: [] };

// A listing may set the speed only for a car from the list (its own limit
// applies) still at the untouched default 6.6 kW: a typed or picked 6.6 is theirs.
let powerTouched = false;
function speedSettable() {
  const listed = prefs.carId && prefs.carId !== CUSTOM_CAR_ID && getCar(prefs.carId);
  return Boolean(listed) && !powerTouched && parseNum($("powerKw").value) === defaultPrefs().powerKw;
}

// Tells whether the user changed a price part since it was filled.
function entrySig(component) {
  // A unit button's choice is in data-value; its own value is always "".
  const values = (sel) => [...document.querySelectorAll(sel)].map((el) => el.dataset.value ?? el.value).join("|");
  if (component === "energy")
    return `${rateMode}|${$("yourRate").value}|${values("#touRows input")}|${values("#durRows input, #durRows .row-unit")}`;
  if (component === "time") return values("#timeFeeRows input, #timeFeeRows .row-unit");
  return $("sessionFee").value;
}
const ENTRY_FIELD = {
  energy: "Energy rate",
  time: "Station time rate (under Fees)",
  session: "Service fee (under Fees)",
};

// A change to a blank or hidden row is not an entry.
function entryValid(component) {
  const priced = (sel) =>
    [...document.querySelectorAll(sel)].some((el) => Number.isFinite(parseNum(el.value, prefs.currency)));
  if (component === "energy")
    return rateMode === "flat"
      ? Number.isFinite(parseNum($("yourRate").value, prefs.currency))
      : priced(rateMode === "tod" ? "#touRows .tou-rate" : "#durRows .dur-rate");
  if (component === "time") return priced("#timeFeeRows .tf-rate");
  return Number.isFinite(parseNum($("sessionFee").value, prefs.currency));
}

// As a tier row shows it: whole hours in hr, else min, and 0 in the row's default unit.
const startText = (min, zeroUnit) => (min === 0 ? [0, zeroUnit] : min % 60 === 0 ? [min / 60, "hr"] : [min, "min"]);
const clockText = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const rateText = (n) => numText(n, PRICE_DIGITS);

function applyPriceFill(fill, { currency, limits = null, missing = [] } = {}) {
  priceUndo = {
    prefs: { ...prefs },
    rateMode,
    chargeCapMin,
    capTouched,
    rows: CHARGER_ROW_IDS.map((id) => [...$(id).children]),
    notes: priceNotes,
  };
  // The currency is only a label, so the gas price keeps its number; the result
  // says so until the user edits it.
  const from = prefs.currency;
  if (currency && currency !== from) setCurrency(currency);
  // Read limits go in the boxes under Fees, where the user can see them; the
  // notes keep any limit that could not be read.
  const { min: filledMin = null, max: filledMax = null, unread = [] } = limits ?? {};
  priceNotes = {
    limits: [].concat(unread).length ? { unread } : null,
    currencyFrom: currency && currency !== from ? from : null,
    missing: missing.map((x) => ({ ...x, done: null })),
  };
  const cur = prefs.currency;
  if (fill.rateMode) {
    $("touRows").replaceChildren();
    $("durRows").replaceChildren();
    rateMode = fill.rateMode;
    prefs = { ...prefs, yourRate: fill.rateMode === "flat" ? fill.yourRate : null };
    for (const p of fill.schedule || []) addTouRow(cur, clockText(p.start), rateText(p.rate));
    for (const t of fill.durTiers || []) {
      const [n, unit] = startText(t.start, "min");
      addDurRow(cur, n, rateText(t.rate), unit);
    }
  }
  if (fill.timeTiers) {
    $("timeFeeRows").replaceChildren();
    for (const t of fill.timeTiers) {
      const [n, unit] = startText(t.start, "hr");
      addTimeFeeRow(cur, n, rateText(t.perHour), unit);
    }
  }
  if (fill.taxes) {
    $("taxRows").replaceChildren();
    for (const t of fill.taxes) addTaxRow(t.label, numText(t.pct, 3));
  }
  if (fill.sessionFee !== undefined) prefs = { ...prefs, sessionFee: fill.sessionFee };
  // A limit read off the price, or none where the source lists every part
  // (fill.minCost or fill.maxCost 0). Otherwise each box keeps what the user entered.
  const minCost = filledMin > 0 ? filledMin : fill.minCost;
  const maxCost = filledMax > 0 ? filledMax : fill.maxCost;
  if (minCost !== undefined) prefs = { ...prefs, minCost };
  if (maxCost !== undefined) prefs = { ...prefs, maxCost };
  if (fill.powerKw > 0 && speedSettable()) prefs = { ...prefs, powerKw: fill.powerKw };
  chargeCapMin = null;
  capTouched = false;
  checkRateModeRadio();
  applyRateMode();
  paintChargerFields();
  updatePresetActive();
  if (fill.sessionFee > 0 || minCost > 0 || maxCost > 0 || fill.timeTiers?.length || fill.taxes?.length)
    $("chargerFees").open = true;
  // "I've entered it" waits for a change from the filled entry.
  priceNotes = {
    ...priceNotes,
    missing: priceNotes.missing.map((x) => (x.needsEntry ? { ...x, sig: entrySig(x.component) } : x)),
  };
  render();
}

// Listed prices the calculator could not hold, with what the user can do: add it
// to every station-time tier (a second row from 0 would replace the rate, not
// add to it) or say it does not apply. The price's Undo covers either.
function renderMissing() {
  const box = $("priceMissing");
  if (!box) return;
  const cur = prefs.currency;
  const items = priceNotes.missing ?? [];
  box.replaceChildren(
    ...items.map((x, i) => {
      const item = document.createElement("div");
      item.className = "price-missing__item";
      if (x.done) {
        const p = document.createElement("p");
        p.className = "price-missing__done";
        p.tabIndex = -1;
        p.dataset.index = String(i);
        p.textContent =
          x.done === "added"
            ? `You added ${money(x.perHour, cur)}/hr ${x.label.toLowerCase()} to station time, assuming it applies for your whole stay.`
            : x.done === "entered"
              ? `You entered the ${x.label.toLowerCase()} yourself.`
              : `You said ${x.label.toLowerCase()} doesn't apply to your stay.`;
        item.append(p);
        return item;
      }
      const p = document.createElement("p");
      p.className = "price-missing__text";
      p.id = `priceMissingText${i}`;
      const listed = Card.missingText
        ? Card.missingText({ ...x, label: x.who ? x.label.toLowerCase() : x.label })
        : x.label;
      p.textContent =
        `Not included: ${x.who ? `${x.who} lists ${listed}` : listed}. ${x.reason}` +
        (x.needsEntry || x.reopened
          ? ` Enter it under ${ENTRY_FIELD[x.component] ?? "Charger"}, then tap I've entered it.`
          : "");
      const bar = document.createElement("div");
      bar.className = "shot__bar";
      const button = (label, run) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill shot__btn";
        btn.textContent = label;
        btn.setAttribute("aria-describedby", p.id);
        btn.addEventListener("click", run);
        return btn;
      };
      if (x.needsEntry || x.reopened) {
        // It applies as listed but in a form the calculator cannot hold: only
        // the user's own entry resolves it.
        const btn = button("I've entered it", () => resolveMissing(i, "entered"));
        btn.disabled = entrySig(x.component) === x.sig || !entryValid(x.component);
        bar.append(btn);
      }
      if (!x.needsEntry) {
        if (x.addable && x.perHour > 0) {
          const per =
            x.perMinute > 0
              ? `${money(x.perMinute, cur)}/min (${money(x.perHour, cur)}/hr)`
              : `${money(x.perHour, cur)}/hr`;
          bar.append(button(`Add ${per} to station time`, () => resolveMissing(i, "added")));
        }
        bar.append(button("It doesn't apply to my stay", () => resolveMissing(i, "excluded")));
      }
      item.append(p, bar);
      return item;
    }),
  );
  box.hidden = !items.length;
}

function resolveMissing(i, done) {
  const x = priceNotes.missing?.[i];
  if (!x || x.done) return;
  if (done === "added") {
    // New rows, never the old ones changed: the price's Undo holds the old rows.
    // Priced tiers get the fee, blank ones stay blank, and a new tier at 0 covers a stay before the first.
    const rows = [...document.querySelectorAll("#timeFeeRows .tf-row")].map((r) => ({
      start: r.querySelector(".tf-start").value,
      unit: r.querySelector(".row-unit")?.dataset.value ?? "hr",
      rate: parseNum(r.querySelector(".tf-rate").value, prefs.currency),
    }));
    const startMin = (r) => {
      const n = parseNum(r.start);
      return Number.isFinite(n) ? (r.unit === "hr" ? n * 60 : n) : 0;
    };
    const fromZero = rows.some((r) => Number.isFinite(r.rate) && startMin(r) === 0);
    $("timeFeeRows").replaceChildren();
    if (!fromZero) addTimeFeeRow(prefs.currency, 0, rateText(x.perHour), "hr");
    for (const r of rows)
      addTimeFeeRow(prefs.currency, r.start, Number.isFinite(r.rate) ? rateText(r.rate + x.perHour) : "", r.unit);
    $("chargerFees").open = true;
  }
  // A new list, never a change to the old one: the price's Undo holds that.
  const component = done === "added" ? "time" : x.component;
  const confirmed = done === "excluded" ? undefined : entrySig(component);
  priceNotes = {
    ...priceNotes,
    missing: priceNotes.missing.map((m, j) => (j === i ? { ...m, done, component, confirmed } : m)),
  };
  render();
  $("priceMissing").querySelector(`.price-missing__done[data-index="${i}"]`)?.focus();
}

function undoPriceFill() {
  const taken = priceUndo;
  if (!taken) return;
  priceUndo = null;
  if (taken.prefs.currency !== prefs.currency) setCurrency(taken.prefs.currency);
  priceNotes = taken.notes;
  prefs = {
    ...restoreCharger(prefs, taken.prefs),
    minCost: taken.prefs.minCost ?? 0,
    maxCost: taken.prefs.maxCost ?? 0,
  };
  rateMode = taken.rateMode;
  chargeCapMin = taken.chargeCapMin;
  capTouched = taken.capTouched;
  checkRateModeRadio();
  applyRateMode();
  CHARGER_ROW_IDS.forEach((id, i) => {
    $(id).replaceChildren(...taken.rows[i]);
  });
  paintChargerFields();
  render();
}

function priceNoteText({ limits, currencyFrom }, cur, limitBound) {
  const leads = (limitBound?.kind === "min" || limitBound?.kind === "max") && !limitBound.applied;
  const parts = [];
  // A billed limit says so. Other known limits are said unless the headline leads
  // with one; an unread limit's card does not, so a read maximum beside it is said.
  if (limitBound?.applied) {
    parts.push(
      limitBound.kind === "min"
        ? `Priced at this charger's ${money(limitBound.amount, cur)} minimum per session. The charge alone comes to ${money(limitBound.total, cur)}.`
        : `Priced at this charger's ${money(limitBound.amount, cur)} maximum per session. Without it, the charge would come to ${money(limitBound.total, cur)}.`,
    );
  } else if (limits && !leads && (limits.min || limits.max)) {
    const min = limits.min ? `at least ${money(limits.min, cur)}` : "";
    const max = limits.max ? `at most ${money(limits.max, cur)}` : "";
    parts.push(`This charger charges ${[min, max].filter(Boolean).join(" and ")} per session.`);
  }
  // Said by the headline instead when the card leads with the unread limit.
  for (const kind of [].concat(limits?.unread ?? [])) {
    if (limitBound?.kind === "unread" && limitBound.limit.includes(kind)) continue;
    parts.push(
      kind === "cap"
        ? "This charger has a maximum we couldn't read, so a long charge may cost less than shown."
        : "This charger has a minimum we couldn't read, so a short charge may cost more than shown.",
    );
  }
  if (currencyFrom) parts.push(`Your gas price wasn't converted from ${currencyFrom}; check it.`);
  return parts.join(" ");
}

// --- Theme toggle (auto -> light -> dark) ---
function updateThemeToggle() {
  const { icon, text } = themeLabel(prefs.themeMode);
  const btn = $("themeToggle");
  btn.textContent = icon;
  btn.setAttribute("aria-label", `Theme: ${text}. Tap to change.`);
  btn.title = `Theme: ${text}`;
}

function cycleTheme() {
  prefs.themeMode = nextThemeMode(prefs.themeMode);
  savePrefs(prefs);
  applyTheme(prefs.themeMode);
  updateThemeToggle();
}

// --- Units picker ---
function chooseUnit(system) {
  const m = readInputs();
  persistFrom(m); // capture edits made in the current units first
  prefs.units = system;
  savePrefs(prefs);
  applyUnitLabels();
  writeDisplayValues();
  render();
  nearApi?.unitsChanged?.();
}

function renderUnitMenu() {
  if (unitDropdown) unitDropdown.render();
}

// Currency is only a label (prices are typed in the user's own), so switching converts nothing.
function setCurrency(sym) {
  const m = readInputs();
  persistFrom(m); // keep any in-progress edits before re-rendering
  prefs.currency = sym;
  savePrefs(prefs);
  applyUnitLabels();
  writeDisplayValues();
  render();
}

// `sym` is stored in prefs.currency. A custom menu, because a native select
// cannot line up the symbol and name rows.
const CURRENCIES = [
  { sym: "$", name: "US Dollar" },
  { sym: "\u20AC", name: "Euro" },
  { sym: "\u00A3", name: "Pound" },
  { sym: "\u00A5", name: "Yen" },
  { sym: "\u20B9", name: "Rupee" },
  { sym: "\u20A9", name: "Won" },
  { sym: "Fr", name: "Franc" },
  { sym: "kr", name: "Krona" },
  { sym: "R$", name: "Real" },
  { sym: "A$", name: "Australian $" },
  { sym: "C$", name: "Canadian $" },
  { sym: "\u20BD", name: "Ruble" },
];

function renderCurrencyMenu() {
  if (currencyDropdown) currencyDropdown.render();
}

// --- Car selection ---

function setCar(car) {
  // applyCarSelection owns which fields a car fills, and leaves powerKw alone.
  prefs = applyCarSelection(prefs, car);
  // Picking shows a car and never saves one; a saved record's numbers win.
  const { saved, wrote } = selectMyCar(car.id);
  if (saved) prefs = { ...prefs, ...savedCarNumbers(saved, getCar) };
  savePrefs(prefs);
  $("carName").textContent = carSummaryText(saved, car);
  $("carSearch").value = carLabel(car);
  $("tweak").open = false;
  writeDisplayValues();
  // renderMyCars is the one writer of nicknameField.hidden.
  renderMyCars();
  render();
  // After the repaint, which clears the note.
  if (!wrote.ok) sayWriteRefused(selectionWriteFailedMessage(wrote.reason));
}

function setCustomCar() {
  prefs.carId = CUSTOM_CAR_ID;
  // A saved custom car shows its own numbers. A new one keeps what is showing
  // (or the legacy override) for the user to adjust.
  const { saved, wrote } = selectMyCar(CUSTOM_CAR_ID);
  const ov = saved ? null : prefs.carOverrides ? prefs.carOverrides[CUSTOM_CAR_ID] : null;
  if (saved) prefs = { ...prefs, ...shownCarNumbers(saved, getCar) };
  if (ov) {
    if (Number.isFinite(ov.mpg)) prefs.mpg = ov.mpg;
    if (Number.isFinite(ov.miPerKwh)) prefs.miPerKwh = ov.miPerKwh;
    if (Number.isFinite(ov.batteryKwh)) prefs.batteryKwh = ov.batteryKwh;
  }
  savePrefs(prefs);
  $("carName").textContent = carSummaryText(saved, null);
  $("carSearch").value = "My own car";
  $("tweak").open = true;
  $("carTile").open = true;
  writeDisplayValues();
  renderMyCars(); // reveals nicknameField: a custom car always gets a name field
  render();
  // After the repaint, which clears the note, and before focus moves.
  if (!wrote.ok) sayWriteRefused(selectionWriteFailedMessage(wrote.reason));
  $("mpg").focus();
}

// --- Searchable car picker (typeahead over the bundled dataset) ---
// Case and punctuation are ignored and "+" reads as "plus", so "450h+" finds "450h Plus".
function normalizeText(s) {
  return String(s)
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function filterCars(query) {
  const q = normalizeText(query);
  const all = getCars(); // already sorted by make, model, newest year
  if (!q) return all;
  const tokens = q.split(/\s+/);
  return all.filter((c) => {
    const label = normalizeText(`${c.year} ${c.make} ${c.model}`);
    return tokens.every((t) => label.includes(t));
  });
}

// A combobox, not a menu: focus stays in the text field, so the active row is
// tracked by hand and published as aria-activedescendant (unlike dropdown.js).
const carOptionId = (i) => `carOption-${i}`;
// -1 when no row is active. Mouse hover deliberately does not move it.
let carActiveIndex = -1;
// The text Escape puts back, sampled only on focus and close. Not on open:
// typing opens the list after the keystroke is already in the value.
let carRestoreValue = "";
// The pending deferred close from a blur, held so a refocus can cancel it.
let carBlurTimer = null;

function carOptionEls() {
  return [...$("carResults").querySelectorAll(".combo__item")];
}

// The attribute a screen reader follows and the styling, set together so they cannot drift.
function setCarActive(index) {
  const items = carOptionEls();
  carActiveIndex = index >= 0 && index < items.length ? index : -1;
  items.forEach((li, i) => {
    const on = i === carActiveIndex;
    li.classList.toggle("combo__item--active", on);
    li.setAttribute("aria-selected", on ? "true" : "false");
  });
  const active = carActiveIndex >= 0 ? items[carActiveIndex] : null;
  if (!active) {
    $("carSearch").removeAttribute("aria-activedescendant");
    return;
  }
  $("carSearch").setAttribute("aria-activedescendant", active.id);
  // "nearest" scrolls the 46vh results panel and leaves the page alone.
  active.scrollIntoView({ block: "nearest" });
}

// Hidden, not disabled, so the row leaves the tab order (see showsCarListActions).
// Only the row is written here; renderMyCars owns the controls' own flags.
function paintCarListActions(listOpen) {
  const row = $("myCarsActions");
  // Focus cannot stay on a row about to be display:none; the open list belongs to the search field.
  if (listOpen && row.contains(document.activeElement)) $("carSearch").focus();
  row.hidden = !showsCarListActions(listOpen);
}

function renderCarResults(query) {
  const ul = $("carResults");
  ul.innerHTML = "";

  const custom = document.createElement("li");
  custom.className = "combo__item combo__item--custom";
  custom.id = carOptionId(0);
  custom.dataset.id = CUSTOM_CAR_ID;
  custom.setAttribute("role", "option");
  custom.setAttribute("aria-selected", "false");
  custom.textContent = "\u270F\uFE0F My own car (enter numbers)";
  ul.appendChild(custom);

  const results = filterCars(query);
  results.forEach((car, i) => {
    const li = document.createElement("li");
    li.className = "combo__item";
    li.id = carOptionId(i + 1); // the custom row is always option 0
    li.dataset.id = car.id;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    li.textContent = carLabel(car);
    ul.appendChild(li);
  });
  if (!results.length && query.trim()) {
    const none = document.createElement("li");
    none.className = "combo__none";
    // A listbox may only hold options, so this message is a disabled one,
    // without .combo__item so the arrow keys skip it.
    none.setAttribute("role", "option");
    none.setAttribute("aria-disabled", "true");
    none.setAttribute("aria-selected", "false");
    // Points at the custom row above, in the same words as the (i) note.
    none.textContent = "No match. Pick \u201cMy own car\u201d at the top to enter your own.";
    ul.appendChild(none);
  }

  ul.hidden = false;
  $("carSearch").setAttribute("aria-expanded", "true");
  paintCarListActions(true);
  // The rows underneath just changed, so any previously active one is gone.
  setCarActive(-1);
}

function hideCarResults() {
  $("carResults").hidden = true;
  $("carSearch").setAttribute("aria-expanded", "false");
  paintCarListActions(false);
  // An active option in a hidden listbox points a screen reader at a row it cannot reach.
  $("carSearch").removeAttribute("aria-activedescendant");
  carActiveIndex = -1;
  // Whatever the field reads now is the baseline the next search starts from.
  carRestoreValue = $("carSearch").value;
}

// --- Events ---
let copyToastTimer = null;

function showCopyToast(message) {
  document.querySelector(".toast--copy")?.remove();
  const toast = document.createElement("div");
  toast.className = "toast toast--copy";
  toast.setAttribute("role", "status");
  // The update toast is pinned to the same spot, so sit above it rather than on it.
  if (document.querySelector(".toast:not(.toast--copy)")) toast.classList.add("toast--stacked");
  const text = document.createElement("span");
  text.className = "toast__text";
  toast.append(text);
  document.body.appendChild(toast);
  // Fill after insertion: a live region that arrives populated is not reliably announced.
  requestAnimationFrame(() => {
    text.textContent = message;
  });
  clearTimeout(copyToastTimer);
  copyToastTimer = setTimeout(() => toast.remove(), 2500);
}

function attachEvents() {
  // Before render's listener, so the render it triggers no longer shows the note.
  $("gasPrice").addEventListener("input", () => {
    priceNotes = { ...priceNotes, currencyFrom: null };
  });
  const liveIds = [
    "gasPrice",
    "yourRate",
    "mpg",
    "miPerKwh",
    "batteryKwh",
    "sessionFee",
    "minCost",
    "maxCost",
    "powerKw",
  ];
  for (const id of liveIds) $(id)?.addEventListener("input", render);
  // A typed or picked speed is the user's, even 6.6 (see speedSettable).
  $("powerKw").addEventListener("input", () => {
    powerTouched = true;
  });

  // Car edits are saved per car. Watch exactly CAR_EDIT_FIELDS, so no non-car
  // field can leak into a car.
  for (const id of CAR_EDIT_FIELDS) {
    $(id).addEventListener("input", () => {
      if (!prefs.carId) return;
      // This field, not the whole form: see carEditPatch.
      const wrote = saveCarNumbers(carEditPatch(activeSavedCar(), id, readInputs()));
      if (!wrote.ok) sayWriteRefused(numbersWriteFailedMessage(wrote.reason));
    });
  }

  // Text inputs with an inputmode, so decimal-comma locales can type a comma.
  // Focus selects the contents only while the field holds its untouched default.
  const isNumField = (el) => el && el.tagName === "INPUT" && (el.inputMode === "decimal" || el.inputMode === "numeric");
  const touchedFields = new WeakSet();
  document.addEventListener("input", (e) => {
    if (isNumField(e.target)) touchedFields.add(e.target);
  });
  // Block non-number characters in beforeinput, which keeps the caret in place;
  // pasted junk is cleaned on blur.
  document.addEventListener("beforeinput", (e) => {
    const el = e.target;
    if (!isNumField(el)) return;
    if (e.inputType === "insertText" && e.data && /[^\d.,]/.test(e.data)) {
      e.preventDefault();
    }
  });
  document.addEventListener("focusin", (e) => {
    const el = e.target;
    if (isNumField(el) && !touchedFields.has(el)) {
      // Only if still focused a frame later: select() focuses the field, so it
      // would pull focus back from whatever took it (a paste preview, say).
      requestAnimationFrame(() => {
        try {
          if (document.activeElement === el) el.select();
        } catch (_) {
          /* ignore */
        }
      });
    }
  });

  // On commit (blur/Enter) show the canonical text (see committedNumText); junk
  // is cleared. An emptied battery box on a listed car gets the car's size back.
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!isNumField(el)) return;
    const text = el.value.trim() === "" ? el.value : committedFieldText(el);
    if (text !== el.value) {
      el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (el.id === "batteryKwh" && !(parseNum(el.value) > 0)) putBackCarBattery();
  });

  // "Battery now" and "Charge to" can meet but never cross.
  $("startPct").addEventListener("input", (e) => {
    const target = parseNum($("targetPct").value);
    let v = parseNum(e.target.value);
    if (Number.isFinite(target) && v > target) {
      v = target;
      e.target.value = String(v);
    }
    $("startPctOut").textContent = `${v}%`;
    render();
  });
  $("targetPct").addEventListener("input", (e) => {
    const start = parseNum($("startPct").value);
    let v = parseNum(e.target.value);
    if (Number.isFinite(start) && v < start) {
      v = start;
      e.target.value = String(v);
    }
    $("targetPctOut").textContent = `${v}%`;
    render();
  });
  $("chargeForMin").addEventListener("input", (e) => {
    capTouched = true;
    chargeCapMin = parseNum(e.target.value);
    track("feature-charge-for-slider");
    render();
  });

  // Custom dropdowns: a native select cannot lay out symbol and name rows.
  currencyDropdown = createDropdown({
    trigger: "currencyBtn",
    menu: "currencyMenu",
    itemClass: "currency-item",
    options: () => CURRENCIES,
    getValue: () => prefs.currency,
    optionValue: (c) => c.sym,
    renderItem: (li, c) => {
      const sym = document.createElement("span");
      sym.className = "currency-item__sym";
      sym.textContent = c.sym;
      const name = document.createElement("span");
      name.className = "currency-item__name";
      name.textContent = c.name;
      li.append(sym, name);
    },
    onChange: (sym) => setCurrency(sym),
  });
  unitDropdown = createDropdown({
    trigger: "unitBtn",
    menu: "unitMenu",
    itemClass: "unit-item",
    options: () => UNIT_SYSTEMS,
    getValue: () => prefs.units,
    optionValue: (u) => u.system,
    renderItem: (li, u) => {
      li.textContent = u.menu;
    },
    onChange: (system) => chooseUnit(system),
  });
  $("themeToggle").addEventListener("click", cycleTheme);
  // Re-resolve auto theme when the user returns (day may have turned to night).
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && prefs.themeMode === "auto") applyTheme("auto");
  });
  // A hidden page stops its minute check; coming back catches up at once.
  document.addEventListener("visibilitychange", redrawIfClockMoved);
  // Pricing mode (flat / time-of-day / duration) - exclusive, not persisted.
  for (const radio of document.querySelectorAll('input[name="rateMode"]')) {
    radio.addEventListener("change", (e) => {
      rateMode = e.target.value;
      applyRateMode();
      render();
    });
  }
  $("newChargerBtn").addEventListener("click", newCharger);
  $("chargerUndoBtn").addEventListener("click", undoNewCharger);
  $("touAdd").addEventListener("click", () => {
    addTouRow(prefs.currency);
    render();
  });
  $("touRows").addEventListener("input", render);
  $("touRows").addEventListener("click", (e) => {
    if (e.target.classList.contains("tou-del")) {
      e.target.closest(".tou-row").remove();
      render();
    }
  });
  $("durAdd").addEventListener("click", () => {
    addDurRow(prefs.currency);
    render();
  });
  $("durRows").addEventListener("input", render);
  $("durRows").addEventListener("click", (e) => {
    if (e.target.classList.contains("tou-del")) {
      e.target.closest(".tou-row").remove();
      render();
    }
  });

  $("powerPresets").addEventListener("click", (e) => {
    const btn = e.target.closest(".preset");
    if (!btn) return;
    powerTouched = true;
    // Presets write their label's number, uncapped. A car-capped value would
    // reach prefs and shorten the next car's estimate; the cap lives at chargeDrawKw.
    paint("powerKw", parseNum(btn.dataset.kw), 2);
    render();
  });

  $("timeFeeAdd").addEventListener("click", () => {
    addTimeFeeRow(prefs.currency);
    render();
  });
  $("timeFeeRows").addEventListener("input", render);
  $("timeFeeRows").addEventListener("change", render); // hr/min unit select
  $("timeFeeRows").addEventListener("click", (e) => {
    if (e.target.classList.contains("tou-del")) {
      e.target.closest(".tou-row").remove();
      render();
    }
  });

  $("taxAdd").addEventListener("click", () => {
    addTaxRow();
    render();
  });
  $("taxRows").addEventListener("input", render);
  $("taxRows").addEventListener("click", (e) => {
    if (e.target.classList.contains("tou-del")) {
      e.target.closest(".tou-row").remove();
      render();
    }
  });

  // Info notes: hover/focus shows, tap pins. A pinned note closes on Escape or
  // a pointer down outside it.
  const wireInfo = (btnId, noteId) => {
    const infoBtn = $(btnId),
      infoNote = $(noteId);
    if (!infoBtn || !infoNote) return;
    infoBtn.setAttribute("aria-controls", noteId);
    // aria-describedby reads through `hidden` (checked in Chrome), so the text
    // is announced without showing the note. It goes on the input the note
    // explains, or on the (i) for group notes, never both (it would read twice).
    const labelled = infoBtn.closest(".field-label-row")?.querySelector("label[for]");
    const described = (labelled && $(labelled.htmlFor)) || infoBtn;
    // After any description the markup gives it, such as the kW field's unit.
    described.setAttribute("aria-describedby", describedByWith(described.getAttribute("aria-describedby"), noteId));
    let pinned = false;
    const show = (v) => {
      infoNote.hidden = !v;
      infoBtn.setAttribute("aria-expanded", String(v));
    };
    const outside = (e) => !infoBtn.contains(e.target) && !infoNote.contains(e.target);
    const onDocDown = (e) => {
      if (outside(e)) setPinned(false);
    };
    // The note ends in a link, so Tab can move focus into it. Hiding on the (i)'s
    // blur would drop focus on <body>, so the note stays open while focus is in either.
    const holdsFocus = () => infoBtn.contains(document.activeElement) || infoNote.contains(document.activeElement);
    // relatedTarget is where focus is going (null when it leaves the page);
    // activeElement is still the old element here.
    const leaving = (e) =>
      !e.relatedTarget || !(infoBtn.contains(e.relatedTarget) || infoNote.contains(e.relatedTarget));
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      // Hand focus back to the (i) before hiding, or it falls to <body>. Still
      // pinned here, so the (i)'s focus handler does not reopen the note.
      if (infoNote.contains(document.activeElement)) {
        infoBtn.focus();
        setPinned(false);
        return;
      }
      setPinned(false);
      infoBtn.blur();
    };
    const setPinned = (v) => {
      if (v === pinned) {
        show(v);
        return;
      }
      pinned = v;
      show(v);
      // Capture-phase so we still catch clicks on elements that stop propagation.
      if (v) {
        document.addEventListener("pointerdown", onDocDown, true);
        document.addEventListener("keydown", onKey, true);
      } else {
        document.removeEventListener("pointerdown", onDocDown, true);
        document.removeEventListener("keydown", onKey, true);
      }
    };
    infoBtn.addEventListener("mouseenter", () => {
      if (!pinned) show(true);
    });
    // Moving the mouse away must not close a note the keyboard is standing in.
    infoBtn.addEventListener("mouseleave", () => {
      if (!pinned && !holdsFocus()) show(false);
    });
    infoBtn.addEventListener("focus", () => {
      if (!pinned) show(true);
    });
    infoBtn.addEventListener("blur", (e) => {
      if (!pinned && leaving(e)) show(false);
    });
    // focusout bubbles, so this covers the link and anything added to the note later.
    infoNote.addEventListener("focusout", (e) => {
      if (!pinned && leaving(e)) show(false);
    });
    infoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setPinned(!pinned);
    });
  };
  wireInfo("carInfoBtn", "carInfoNote");
  wireInfo("batteryInfoBtn", "batteryInfoNote");
  wireInfo("powerInfoBtn", "powerInfoNote");
  wireInfo("timeFeeInfoBtn", "timeFeeInfoNote");
  wireInfo("minCostInfoBtn", "minCostInfoNote");
  wireInfo("maxCostInfoBtn", "maxCostInfoNote");
  wireInfo("taxInfoBtn", "taxInfoNote");

  // Bookkeeping only: opening here hid the actions row for a Tab passing through.
  $("carSearch").addEventListener("focus", (e) => {
    track("car-search-focused"); // diagnostic: did they engage the first step at all?
    // A pending blur close would shut the list mid-typing and bank a half query.
    clearTimeout(carBlurTimer);
    // boot() fills this field without a close, so first focus banks that label.
    carRestoreValue = e.target.value;
    e.target.select();
  });

  // Click, type or arrow to open. Click also fires on tap.
  $("carSearch").addEventListener("click", (e) => {
    if ($("carResults").hidden) renderCarResults(pickerOpenQuery(e.target.value));
  });
  $("carSearch").addEventListener("input", (e) => renderCarResults(e.target.value));
  // Deferred so a mousedown on a row lands before the list goes away.
  $("carSearch").addEventListener("blur", () => {
    carBlurTimer = setTimeout(hideCarResults, 120);
  });

  // One commit path for mouse and keyboard. Enter keeps focus in the field so
  // a keyboard user is not dropped on <body>.
  const chooseCarOption = (li, { keepFocus = false } = {}) => {
    const id = li?.dataset.id;
    if (!id) return;
    if (id === CUSTOM_CAR_ID)
      setCustomCar(); // this one moves focus to mpg on purpose
    else {
      const car = getCar(id);
      if (car) setCar(car);
    }
    hideCarResults();
    if (!keepFocus) $("carSearch").blur();
  };

  $("carResults").addEventListener("mousedown", (e) => {
    const li = e.target.closest(".combo__item");
    if (!li) return;
    e.preventDefault(); // select before the input's blur hides the list
    chooseCarOption(li);
  });

  // renderCarResults and hideCarResults stay the only writers of aria-expanded.
  $("carSearch").addEventListener("keydown", (e) => {
    const closed = $("carResults").hidden;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); // otherwise the caret jumps to one end of the text
      if (closed) renderCarResults(pickerOpenQuery(e.target.value));
      setCarActive(nextOptionIndex(carActiveIndex, carOptionEls().length, e.key));
    } else if (e.key === "Enter") {
      const action = enterAction(!closed, carActiveIndex);
      if (action === "ignore") return;
      e.preventDefault();
      // Nothing active means a soft keyboard (no arrow keys), so just close the list.
      if (action === "close") hideCarResults();
      else chooseCarOption(carOptionEls()[carActiveIndex], { keepFocus: true });
    } else if (e.key === "Escape") {
      if (closed) return;
      e.preventDefault();
      e.target.value = carRestoreValue;
      hideCarResults();
    }
    // Home and End stay with the text caret.
  });

  // Never assigns the field's value while the user types; writeDisplayValues
  // and repaintCarName (skipped while focused) are its writers.
  $("carNickname").addEventListener("input", (e) => {
    writeCarName(e.target.value);
  });

  // Not on input: a field that refilled under the caret could not be cleared.
  $("carNickname").addEventListener("blur", settleCarName);

  // Enter does not blur a bare text input, so it commits in place instead of leaving the name empty.
  $("carNickname").addEventListener("keydown", (e) => {
    // Mid-composition an Enter belongs to the IME.
    if (e.key !== "Enter" || e.isComposing) return;
    settleCarName();
    // The repaint skips a focused field, so Enter fills it here.
    $("carNickname").value = carNameForField();
  });

  // --- Adding a car ---
  // The only gesture that grows the list. Numbers already save as typed, hence "Add", not "Save".
  $("addCarBtn").addEventListener("click", addCurrentCar);

  // --- Removing a car ---
  // The dialog's close answers, so Escape and "Keep it" share one path.
  $("removeCarBtn").addEventListener("click", askRemoveCar);

  $("removeCarDialog").addEventListener("close", (e) => {
    if (e.target.returnValue !== "remove") return;
    removeActiveCar();
  });

  // --- The chip row ---
  // Delegated, because renderMyCars replaces every chip on each repaint.
  $("myCarsRow").addEventListener("click", (e) => {
    const chip = e.target.closest(".my-cars__chip");
    if (!chip) return;
    // Close the picker here: a chip may take no focus, so no blur close comes.
    // Close after the switch so the Escape value banks the new label.
    clearTimeout(carBlurTimer); // the blur this click caused; its close is now redundant
    // Counted where a user switches, not in switchToMyCar, which removal also calls.
    trackWhenReady("cars-switched");
    switchToMyCar(chip.dataset.myCarId);
    hideCarResults();
  });

  // Arrows move and select (radiogroup default): at most five cars, and the
  // switch is instant. Home and End jump to the ends.
  $("myCarsRow").addEventListener("keydown", (e) => {
    const chips = myCarChipEls();
    const at = chips.indexOf(document.activeElement);
    if (at < 0) return; // a key that arrived on the container, not on a chip
    const next = nextChipIndex(at, chips.length, e.key);
    if (next === at || next < 0) return;
    e.preventDefault(); // Left/Right would otherwise scroll the page sideways
    trackWhenReady("cars-switched"); // the keyboard half of the chip click above
    switchToMyCar(chips[next].dataset.myCarId);
    // The switch rebuilt the row; list order is stable, so re-find by position.
    myCarChipEls()[next]?.focus();
  });

  // --- Two tabs ---
  // `storage` fires only in the other tabs. A null key means the store was cleared.
  // Cars key only: prefs is written on every render and holds this tab's charger.
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== CARS_KEY) return;
    refreshMyCarsFromStore();
  });

  // Backstop: a frozen background tab can miss `storage` events.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshMyCarsFromStore();
  });

  // track() dedupes per session, so this counts visits that reached out, not clicks.
  $("feedbackLink").addEventListener("click", () => {
    track("feedback-clicked");
    // Read the address off the href so it can never drift from what the link opens.
    const email = $("feedbackLink")
      .href.replace(/^mailto:/, "")
      .split("?")[0];
    const copied = navigator.clipboard?.writeText(email);
    if (!copied) return;
    copied.then(
      () => showCopyToast("Email address copied"),
      () => {},
    );
  });

  // --- Resetting everything ---
  // As with removing a car, the dialog's close answers. "Kept" is counted to
  // gauge demand for a charger-only clear. No click listener, so no backdrop dismiss.
  $("resetBtn").addEventListener("click", askReset);

  $("resetDialog").addEventListener("close", (e) => {
    if (e.target.returnValue === "reset") resetEverything();
    else trackWhenReady("reset-kept");
  });
}

// --- Boot ---
function boot() {
  applyTheme(prefs.themeMode);
  updateThemeToggle();
  applyUnitLabels();
  const maxLen = maxLabelLength();
  if (maxLen) $("carSearch").maxLength = maxLen;
  // carSummaryText names the car and carTileSource picks the branch, so a saved
  // name and an orphaned record both survive a reload. car is null with no dataset row.
  const car = prefs.carId && prefs.carId !== CUSTOM_CAR_ID ? getCar(prefs.carId) : null;
  const saved = activeSavedCar();
  const source = carTileSource(prefs.carId, car, saved);
  if (source === "custom") {
    $("carName").textContent = carSummaryText(saved, null);
    $("carSearch").value = "My own car";
    $("tweak").open = true;
  } else if (source === "dataset") {
    $("carName").textContent = carSummaryText(saved, car);
    $("carSearch").value = carLabel(car);
    $("tweak").open = false;
  } else if (source === "orphan") {
    // The dataset dropped this car but the record remains; painted as
    // switchToMyCar paints one. Not forced open: this user has a car.
    $("carName").textContent = carSummaryText(saved, null);
    $("carSearch").value = saved.label || "";
    $("tweak").open = false;
  } else {
    // Clean slate: nudge the user to pick a car.
    $("carName").textContent = "Select your car";
    $("carSearch").value = "";
    $("tweak").open = false;
  }
  // The record wins: the prefs mirror holds one slot per model.
  if (saved) prefs = { ...prefs, ...savedCarNumbers(saved, getCar) };
  // Only the first boot() finds the pre-paint's stamp, so only a tap made before that boot outranks the rule.
  const prepaintOpen = $("carTile").dataset.prepaintOpen;
  delete $("carTile").dataset.prepaintOpen;
  const tappedBeforeBoot = prepaintOpen !== undefined && prepaintOpen !== String($("carTile").open);
  // After the record's numbers land, so the rule sees what the fields will show.
  if (!tappedBeforeBoot) $("carTile").open = carTileStartsOpen(source, prefs.mpg, prefs.miPerKwh);
  // An empty battery box on a listed car (tab closed before leaving the box) gets the car's size back.
  if (!(prefs.batteryKwh > 0)) {
    const kwh = carOwnBattery();
    if (kwh > 0) prefs = { ...prefs, batteryKwh: kwh };
  }
  writeDisplayValues();
  renderMyCars();
  applyRateMode();
  render();
}

// --- PWA update watch -------------------------------------------------------
// Offers a "Refresh" toast when a newer deploy is live; never reloads on its own.
// A new version shows in version.json (commit SHA stamped by the deploy) or,
// without it, in a hash of the core assets. ?__vcheck=1 sends each request past
// the service worker to the network (see service-worker.js).
// Commits are compared with BUILD_COMMIT, the build this tab runs, because a tab
// on an old cached main.js would take the server's commit as its own. "dev"
// (a local run) compares with the first read instead.
const BUILD_COMMIT = "dev";
const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000; // re-check every 15 min while open
// Every module main.js reaches belongs here, or a release that only touched the
// missing one raises no toast. test/assets.test.mjs pins this list.
const UPDATE_FINGERPRINT_ASSETS = [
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
  "./js/theme.js",
  "./js/analytics.js",
  "./js/editorRows.js",
  "./js/dropdown.js",
  "./js/shotImport.js",
  "./js/pricePreview.js",
  "./js/currency.js",
  "./js/priceText.js",
  "./js/screenshotOcr.js",
  "./js/nearImport.js",
  "./js/stationPrice.js",
  "./js/consent.js",
  "./js/providers/chargepoint.js",
  "./vendor/tesseract/tesseract.esm.min.js",
  "./data/phevs.json",
];

function hashText(text) {
  // djb2: only answers "did the bytes change", not a security hash.
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

async function fetchVersionSignature() {
  try {
    const res = await fetch("./version.json?__vcheck=1", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.commit === "string" && data.commit && data.commit !== "dev") {
        return `v:${data.commit}`;
      }
    }
  } catch {
    /* fall through to the asset fingerprint */
  }

  // Any failed fetch (e.g. offline) returns null: hashing a partial set would
  // fake a new version.
  try {
    const texts = await Promise.all(
      UPDATE_FINGERPRINT_ASSETS.map((u) =>
        fetch(`${u}?__vcheck=1`, { cache: "no-store" }).then((r) => {
          if (!r.ok) throw new Error("asset unavailable");
          return r.text();
        }),
      ),
    );
    return `h:${hashText(texts.join("\u0000"))}`;
  } catch {
    return null;
  }
}

function setupUpdateWatch() {
  const running = BUILD_COMMIT !== "dev" ? `v:${BUILD_COMMIT}` : null;
  let baseline = null; // first signature read, for whatever `running` cannot answer
  let toastVisible = false; // a refresh toast is currently on screen
  let dismissed = false; // user dismissed - stay quiet for the rest of the session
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
      const refetched = UPDATE_FINGERPRINT_ASSETS.map((u) => fetch(u, { cache: "reload" }).catch(() => {}));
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
    if (navigator.onLine === false) return; // offline: nothing to check, try again later
    const now = Date.now();
    if (now - lastCheck < 60 * 1000) return; // debounce focus/interval bursts
    lastCheck = now;

    const sig = await fetchVersionSignature();
    if (!sig) return; // no reliable answer (e.g. dropped offline mid-check): skip, keep baseline
    // An asset hash (no version.json this time) cannot match a commit, so it uses the first read.
    if (running && sig.startsWith("v:")) {
      if (sig !== running) showUpdateToast();
      return;
    }
    if (baseline === null) {
      baseline = sig;
      return;
    }
    if (sig !== baseline) showUpdateToast(); // anything newer -> offer refresh
  }

  check(); // establish the baseline for this session
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check(); // catch updates on resume
  });
}

async function init() {
  await loadCars();
  // Read again: another tab may have run the battery fix while the car list
  // loaded, and this tab's first render would save the old numbers back.
  prefs = loadPrefs();
  initMyCars(); // after loadCars: the migration snapshots labels and ceilings from it
  setUpBatteryBox(); // after initMyCars, which it needs; before attachEvents, so nothing is typed first
  attachEvents();
  // Boxes can be typed into before this file or the car list loads, and boot()
  // paints stored values over them, so put back what was typed.
  const typedEarly = [...document.querySelectorAll("input[inputmode]")]
    .filter((el) => el.value !== el.defaultValue)
    .map((el) => [el, el.value]);
  boot();
  for (const [el, value] of typedEarly) {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // "standalone": launched from an installed copy, every such session.
  // "installed": the one-time install event, which iOS Safari never fires.
  if (window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone) {
    trackWhenReady("pwa-standalone");
  }
  window.addEventListener("appinstalled", () => trackWhenReady("pwa-installed"));

  if ("serviceWorker" in navigator) {
    const isLocal = ["localhost", "127.0.0.1", "[::1]", ""].includes(location.hostname);
    if (isLocal) {
      // Local dev: drop any service worker and caches so every reload shows file changes.
      navigator.serviceWorker
        .getRegistrations()
        .then((rs) => {
          for (const r of rs) r.unregister();
        })
        .catch(() => {});
      if (self.caches)
        caches
          .keys()
          .then((ks) => {
            for (const k of ks) caches.delete(k);
          })
          .catch(() => {});
    } else {
      navigator.serviceWorker.register("./service-worker.js").catch(() => {});
      setupUpdateWatch();
    }
  }

  // Last, and imported on its own: on a weak signal the service worker can serve
  // modules from two releases, and an import the older file lacks fails the whole
  // module graph. Apart, a mismatch only hides this feature. A cardUi.js without
  // limitBound would show verdicts a charger's minimum overturns, so it hides then too.
  const priceOpts = {
    currency: () => prefs.currency,
    units: () => prefs.units,
    currencies: () => CURRENCIES.map((c) => c.sym),
    apply: applyPriceFill,
    undo: undoPriceFill,
    dropUndo: () => {
      priceUndo = null;
    },
    speedSettable,
  };
  if (typeof Card.limitBound === "function")
    import("./shotImport.js")
      .then(({ initShotImport }) => {
        pricePreviewApi = initShotImport(priceOpts) ?? pricePreviewApi;
      })
      .catch(() => {});
  // Only a cardUi.js with missingCard withholds the verdict for a looked-up
  // price the calculator cannot hold.
  if (typeof Card.missingCard === "function")
    import("./nearImport.js")
      .then(({ initNearImport }) => {
        nearApi = initNearImport(priceOpts);
        if (!pricePreviewApi) pricePreviewApi = nearApi;
      })
      .catch(() => {});
}

init();

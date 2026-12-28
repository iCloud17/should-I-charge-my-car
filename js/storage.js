// storage.js - the user's setup in localStorage (no server, no cookies).
// PERSIST_KEYS decides what is saved; sanitizePrefs checks each of those keys on
// the way back in, because localStorage is user-editable and so untrusted.
// The pure prefs transforms live here too, so each rule is testable without a DOM.

const KEY = "sicc.prefs.v1";

// What survives to the next visit, and the only keys sanitizePrefs reads back.
// Per-stop values (charger rate, fee and speed, battery percentages) are left out
// on purpose: restoring last week's 47% would be a plausible wrong number.
export const PERSIST_KEYS = [
  "carId",
  "linkedCar",
  "customName",
  "carOverrides",
  "mpg",
  "miPerKwh",
  "batteryKwh",
  "gasPrice",
  "units",
  "currency",
  "themeMode",
];

export const DEFAULT_PREFS = {
  carId: null, // no car chosen yet
  linkedCar: null, // carId while a guide's link picked it; picking or editing a car makes it the user's own
  // Canonical units: MPG, mi/kWh, kWh.
  mpg: null,
  miPerKwh: null,
  batteryKwh: null,
  gasPrice: null, // currency per gallon
  yourRate: null, // currency per kWh at the charger; not persisted
  customName: "", // user's nickname for a custom car
  carOverrides: {}, // per-car edited numbers: { [carId]: { mpg, miPerKwh, batteryKwh } }
  units: "imperial", // "imperial" (US) | "uk" | "metric" | "kmL"
  currency: "$",
  themeMode: "auto", // "auto" (follows local time) | "light" | "dark"
  // This stop's values from here down: never persisted.
  sessionFee: 0,
  minCost: 0, // 0 means no minimum per session
  maxCost: 0, // 0 means no maximum per session
  startPct: 0,
  targetPct: 100,
  powerKw: 6.6, // the outlet's kW (Level 2), not the car's
};

// A fresh object every time: spreading DEFAULT_PREFS alone would share its
// mutable carOverrides, so per-car edits would leak into the defaults.
export function defaultPrefs() {
  return { ...DEFAULT_PREFS, carOverrides: {} };
}

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultPrefs();
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return defaultPrefs();
  }
}

// --- Reading back: stored prefs are untrusted input --------------------------
// A value that fails its rule is dropped, per field, so its default applies.
// Numbers are never repaired: the next render would save the invented number as
// the user's own. Text is only narrowed (stripped, truncated), never invented.

const UNIT_SYSTEM_IDS = ["imperial", "uk", "metric", "kmL"];

// The longest dataset id is 59 characters. 64 fits the longest make-and-model
// name (56) plus a copy's " 2", and must match myCars.js MAX_LABEL_LEN. The
// input's maxlength is only a DOM hint, so storage enforces the cap too.
export const MAX_CAR_ID_LEN = 128;
export const MAX_CUSTOM_NAME_LEN = 64;

// Control characters render as nothing or as broken layout. Stripped rather
// than rejected, so one stray byte costs a character, not the whole name.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

// Lazy, guarded and cached: older engines lack Intl.Segmenter or throw from its
// constructor, and at module scope that would stop the whole app.
let graphemes;
function segmenter() {
  if (graphemes === undefined) {
    try {
      graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    } catch {
      graphemes = null;
    }
  }
  return graphemes;
}

// Graphemes where supported, else code points: neither splits a surrogate pair.
function* clippablePieces(s) {
  const seg = segmenter();
  if (!seg) yield* s;
  else for (const { segment } of seg.segment(s)) yield segment;
}

// The longest prefix of `s` within `max` UTF-16 units, cut between whole
// characters: half a surrogate pair paints as a glyph the user cannot delete
// and makes encodeURIComponent throw.
export function clipWholeCharacters(s, max) {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let out = "";
  for (const piece of clippablePieces(s)) {
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

// Exported so myCars.js builds on this rule instead of writing a second one.
export function cleanText(v, max) {
  if (typeof v !== "string") return undefined;
  return clipWholeCharacters(v.replace(CONTROL_CHARS, "").trim(), max);
}

// Above this nothing is a real economy, battery, price or kW, and the 2 dp display rounding overflows.
export const MAX_STORED_NUMBER = 1e6;

// Below this nothing is real either, and the 2 dp display rounding paints it as 0.
export const MIN_STORED_NUMBER = 1e-6;

// Zero and tiny values like 1e-308 fail too: neither is a setting anyone means.
// Exported so every store holding these quantities applies the same rule.
export function positiveNumber(v) {
  return Number.isFinite(v) && v >= MIN_STORED_NUMBER && v <= MAX_STORED_NUMBER ? v : undefined;
}

// One rule per persisted key: return the value to use, or undefined to drop it.
// A test pins that every PERSIST_KEYS entry has a rule here.
const PREF_RULES = {
  // A carId of "__proto__" is safe: it only becomes a computed key, and
  // safeOverrides skips it on load. What is left to check is size and content.
  carId: (v) => cleanText(v, MAX_CAR_ID_LEN) || undefined,
  linkedCar: (v) => cleanText(v, MAX_CAR_ID_LEN) || undefined,
  customName: (v) => cleanText(v, MAX_CUSTOM_NAME_LEN),
  carOverrides: safeOverrides,

  mpg: positiveNumber,
  miPerKwh: positiveNumber,
  batteryKwh: positiveNumber,
  gasPrice: positiveNumber,

  units: (v) => (UNIT_SYSTEM_IDS.includes(v) ? v : undefined),
  currency: safeCurrency,

  // startPct and targetPct are not persisted, so they need no rule.

  // Identity on purpose: theme.js already treats anything but "light" or "dark" as auto.
  themeMode: (v) => v,
};

// Pure. Reads only PERSIST_KEYS, so a hand-edited yourRate or sessionFee in
// storage never loads as if the app had saved it.
export function sanitizePrefs(parsed) {
  const raw = parsed && typeof parsed === "object" ? parsed : {};
  const prefs = defaultPrefs();
  for (const k of PERSIST_KEYS) {
    const rule = PREF_RULES[k];
    const v = rule ? rule(raw[k]) : undefined; // no rule means no trust
    if (v !== undefined) prefs[k] = v;
  }
  return prefs;
}

// Currency gets interpolated into markup, so keep it a short, HTML-safe symbol.
function safeCurrency(cur) {
  const c = String(cur == null ? "$" : cur)
    .replace(/[<>&"'`]/g, "")
    .trim()
    .slice(0, 3);
  return c || "$";
}

// powerKw is legacy (it mixed car and outlet power) and nothing reads it, but it
// stays: mergeCarOverride re-persists every key here, which keeps the rollback
// data alive. Removing it drops a car's powerKw on its next edit. Do not reuse it.
const OVERRIDE_KEYS = ["mpg", "miPerKwh", "batteryKwh", "powerKw"];

// Per-car numbers from storage, held to the same positiveNumber rule as the
// top-level ones. Prototype keys are skipped so a tampered store cannot
// reparent the result.
function safeOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw)) {
    if (id === "__proto__" || id === "constructor" || id === "prototype") continue;
    if (!v || typeof v !== "object") continue;
    const o = {};
    for (const k of OVERRIDE_KEYS) {
      const n = positiveNumber(v[k]);
      if (n !== undefined) o[k] = n;
    }
    if (Object.keys(o).length) out[id] = o;
  }
  return out;
}

// Merge, never replace: a field cleared mid-edit, or the 0 typed on the way to
// 0.5, fails positiveNumber and keeps the saved value instead of erasing it.
export function mergeCarOverride(existing, incoming) {
  const base = existing && typeof existing === "object" ? existing : {};
  const next = incoming && typeof incoming === "object" ? incoming : {};
  const out = {};
  for (const k of OVERRIDE_KEYS) {
    const v = positiveNumber(next[k]) ?? positiveNumber(base[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// The number fields that describe the car: main.js watches exactly these and
// applyCarEdit copies exactly these. powerKw is absent: it is the outlet.
export const CAR_EDIT_FIELDS = ["mpg", "miPerKwh", "batteryKwh"];

// Only CAR_EDIT_FIELDS are read from `inputs`, so the outlet power, gas price or
// a charger fee can never reach a car.
export function applyCarEdit(prefs, carId, inputs) {
  if (!carId) return prefs;
  const src = inputs && typeof inputs === "object" ? inputs : {};
  const incoming = {};
  for (const k of CAR_EDIT_FIELDS) incoming[k] = src[k];
  const existing = prefs.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  return {
    ...prefs,
    linkedCar: null,
    carOverrides: { ...existing, [carId]: mergeCarOverride(existing[carId], incoming) },
  };
}

// Picking a car fills in its numbers, preferring the user's edits. powerKw is
// left alone: clamping it to one car's ceiling here would only ratchet down,
// sticking the outlet at 3.3 for every car picked after a 3.3 kW one.
export function applyCarSelection(prefs, car) {
  const all = prefs.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  const ov = all[car.id];
  const pick = (k) => (ov && typeof ov === "object" && Number.isFinite(ov[k]) ? ov[k] : car[k]);
  return {
    ...prefs,
    carId: car.id,
    linkedCar: null,
    mpg: pick("mpg"),
    miPerKwh: pick("miPerKwh"),
    batteryKwh: pick("batteryKwh"),
  };
}

// Held to the bound the next load applies, so the session never keeps a value
// the store would drop. Non-finite passes through: a blank field is not out of range.
const typedNumber = (k, v) => (Number.isFinite(v) ? (PREF_RULES[k](v) ?? DEFAULT_PREFS[k]) : v);

// One render's model values folded into prefs; savePrefs keeps only PERSIST_KEYS.
// powerKw stays exactly as typed (New charger reads it); caps apply later, in
// chargeDrawKw, or they would stick. startPct and targetPct stay so a unit change
// keeps the sliders.
export function persistableFrom(prefs, m) {
  return {
    ...prefs,
    gasPrice: typedNumber("gasPrice", m.gasPrice),
    yourRate: m.yourRate,
    mpg: typedNumber("mpg", m.mpg),
    miPerKwh: typedNumber("miPerKwh", m.miPerKwh),
    batteryKwh: typedNumber("batteryKwh", m.batteryKwh),
    sessionFee: m.sessionFee,
    minCost: Number.isFinite(m.minCost) ? m.minCost : 0,
    maxCost: Number.isFinite(m.maxCost) ? m.maxCost : 0,
    powerKw: m.powerKw,
    startPct: m.startPct,
    targetPct: m.targetPct,
  };
}

export function savePrefs(prefs) {
  try {
    const toSave = {};
    for (const k of PERSIST_KEYS) toSave[k] = prefs[k];
    localStorage.setItem(KEY, JSON.stringify(toSave));
  } catch {
    /* storage unavailable (private mode); app still works, just won't persist */
  }
}

export function clearPrefs() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

// Find nearby price's keys (js/consent.js). Reset everything clears them here so
// they go even when that feature never loaded. A test pins them to consent.js.
export const LOOKUP_KEYS = ["sicc.consent.v2", "sicc.choices.v1", "sicc.consent.v1"];

export function resetPrefs() {
  clearPrefs();
  for (const key of LOOKUP_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
  const prefs = defaultPrefs();
  savePrefs(prefs);
  return prefs;
}

// --- "New charger": the charger's prefs, and the stop's ----------------------
//
// Every DEFAULT_PREFS key is in exactly one of PERSIST_KEYS, CHARGER_KEYS and
// STOP_KEYS (a test pins it). The rest of the charger (pricing mode, rows,
// "Charge for") lives in main.js, which clears it beside clearCharger.
export const CHARGER_KEYS = ["yourRate", "sessionFee", "minCost", "maxCost", "powerKw"];

// New charger keeps these: the charger next door does not change the battery.
export const STOP_KEYS = ["startPct", "targetPct"];

export function clearCharger(prefs) {
  return restoreCharger(prefs, DEFAULT_PREFS);
}

// Undo "New charger": only the charger's prefs come back, so edits made since
// the clear (car, gas price, units, sliders) are kept.
export function restoreCharger(prefs, before) {
  const out = { ...prefs };
  for (const k of CHARGER_KEYS) out[k] = before[k];
  return out;
}

// Whether "New charger" has anything to clear. Blank (null or NaN) equals a blank
// default, but a blank speed is off its 6.6 and counts. A row counts once it holds
// a number, 0 included; a pricing mode with only blank rows does not.
export function hasChargerInput(prefs, { rows, capTouched }) {
  const blank = (v) => v == null || Number.isNaN(v);
  const moved = CHARGER_KEYS.some((k) => {
    const v = prefs[k],
      d = DEFAULT_PREFS[k];
    return v !== d && !(blank(v) && blank(d));
  });
  return moved || rows.some(Number.isFinite) || capTouched === true;
}

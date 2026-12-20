// storage.js - the user's setup in localStorage (no server, no cookies), plus
// the rules for what may be written and what may be read back.
//
// Two directions, two jobs. OUT: PERSIST_KEYS decides what gets saved. IN:
// sanitizePrefs holds every one of those keys to a rule before the app sees it,
// because localStorage is user-editable, so what comes back is untrusted input
// and not our own data coming home. The long note above PREF_RULES covers what
// that layer drops, what it narrows, and why it never repairs a number.
//
// The pure prefs transforms the app applies in between live here too
// (defaultPrefs, mergeCarOverride, applyCarEdit, applyCarSelection,
// persistableFrom, clearCharger, restoreCharger) rather than in main.js, so
// each rule is testable without a DOM or a store.

const KEY = "sicc.prefs.v1";

// What survives to the next visit: the values that are still true when the app
// reopens. The ones that change at every stop (the charger's rate, its session
// fee, its speed, its time-of-day schedule, where the battery is and how full
// you want it) are deliberately left out, because the user re-enters those on
// the spot.
//
// powerKw used to be the named exception, saved because the outlet you use
// most is usually the same one. Baadal made it charger state on 2026-10-05:
// it is the charger you are plugged into, so a fresh launch starts at 6.6 and
// New charger puts it back there. startPct and targetPct are left out for a
// different reason: a state of charge is a fact about one stop, and restoring
// last week's 47% is a plausible wrong number wearing the user's own
// authority. They keep their defaults below and start every visit there.
//
// Exported because it is also the whitelist on the way back IN: sanitizePrefs
// reads these keys and no others, so the two directions cannot drift apart.
export const PERSIST_KEYS = [
  "carId",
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
  carId: null, // no car chosen yet - the app starts on a clean "pick your car" state
  // Canonical values (MPG, mi/kWh, kWh). Filled in when a car is chosen or entered.
  mpg: null,
  miPerKwh: null,
  batteryKwh: null,
  gasPrice: null, // canonical: currency per gallon (stable - persisted once entered)
  yourRate: null, // currency per kWh at the charger (volatile - NOT persisted)
  customName: "", // user's nickname for a custom car
  carOverrides: {}, // per-car edited numbers: { [carId]: { mpg, miPerKwh, batteryKwh } }
  units: "imperial", // "imperial" (US) | "uk" | "metric" | "kmL"
  currency: "$",
  themeMode: "auto", // "auto" (follows local time) | "light" | "dark"
  // The Charger tile's service fee, then the battery at this stop.
  sessionFee: 0, // volatile - NOT persisted, it changes at every stop
  // The least a session costs ("Minimum cost $3.49 / session"); 0 is none.
  minCost: 0, // volatile, like sessionFee
  // The most a session costs ("Maximum cost $10.25 / session"); 0 is none.
  maxCost: 0, // volatile, like sessionFee
  // Volatile for the same reason, and they sit next to sessionFee because they
  // belong to the same category: this stop, not this user. Every visit opens at
  // empty-to-full, which is a question rather than an answer.
  startPct: 0,
  targetPct: 100,
  // The outlet you're plugged into, not a property of the car. The charger's,
  // so NOT persisted: every visit and every New charger starts at Level 2.
  powerKw: 6.6,
};

// A fresh prefs object. DEFAULT_PREFS is a shared constant and carOverrides
// inside it is mutable, so spreading it alone hands out the SAME overrides
// object every time: saving a per-car edit would write straight into the
// defaults, and "Reset everything" would hand those edits back.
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

// --- Reading back: a stored prefs object is untrusted input -----------------
//
// localStorage is fully user-editable, so what comes back is untrusted input
// rather than our own data coming home. Every persisted key gets a rule below,
// and a value that fails its rule is DROPPED so the documented default takes
// its place.
//
// Numbers are dropped, never repaired. A repaired number is one the user never
// chose, and the next render reads it back out of the field and saves it, so the
// invention becomes their setting. A stored startPct of null did exactly that:
// a range input cannot hold null, falls back to the midpoint of its own min and
// max, and the app came up claiming a 50% starting charge and then wrote the 50
// to storage. Absent beats confidently wrong. A blank field asks a question; a
// fabricated number answers one.
//
// Text is narrowed rather than dropped, which is a different thing from
// repairing: cleanText strips control characters and truncates, safeCurrency
// strips markup characters and falls back to "$". Each takes something away from
// what was stored; none of them invents a value the user never had.
//
// Dropped per field, too. safeOverrides already works this way and it is the
// right discipline: one tampered number must not cost the user the car, the
// currency and the gas price they legitimately saved.

// The unit systems the app can label and convert.
const UNIT_SYSTEM_IDS = ["imperial", "uk", "metric", "kmL"];

// Text caps. The longest id in the bundled dataset is 59 characters, so 128 is
// slack rather than a tight fit. 64 is what a car's NAME now has to hold: every
// saved car is named after its make and model unless the user says otherwise,
// the longest of those in the bundled dataset is 56 characters, and a copy's
// " 2" still fits inside the cap. It is also myCars.js's MAX_LABEL_LEN, which
// holds the same kind of string, so the two figures agree rather than differ by
// an accident of history. The input's maxlength mirrors this and is only a DOM
// hint: a tampered store walks straight past it, so storage enforces it too.
//
// Both are exported because a saved car holds the same two quantities: a
// dataset id, and the user's name for the car. Same quantity, same cap.
export const MAX_CAR_ID_LEN = 128;
export const MAX_CUSTOM_NAME_LEN = 64;

// C0 and C1 control characters survive JSON and reach the page through
// textContent and input values, where they render as nothing or as broken
// layout. Stripped rather than rejected, so one stray byte costs a character
// instead of the whole nickname.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

// Lazy and guarded: at module scope this threw on older engines and took the whole app down with it.
let graphemes;
function segmenter() {
  // Attempted once and the failure cached: a constructor that EXISTS and throws is as fatal here as a missing one.
  if (graphemes === undefined) {
    try {
      graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    } catch {
      graphemes = null;
    }
  }
  return graphemes;
}

// Whole characters where the engine can segment, code points where it cannot: neither splits a pair.
function* clippablePieces(s) {
  const seg = segmenter();
  if (!seg) yield* s;
  else for (const { segment } of seg.segment(s)) yield segment;
}

// The longest prefix of `s` that fits in `max` UTF-16 units, cut between whole
// characters. The cap counts units and a character can be several of them, so
// slicing to it cuts inside one: 63 letters then an emoji stored a name ending
// in half a surrogate pair, which paints as a glyph the user cannot delete and
// throws a URIError out of encodeURIComponent.
//
// It lives at the BOTTOM of the chain rather than beside the copy-name path in
// myCarsUi.js that had it first, because cleanText is the write every stored
// name goes through and that path is one optional caller on top of it. Leaving
// the strong rule in the optional place is the defect shape named below, with
// the weaker site defining the contract.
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

// Exported so a second store can BUILD ON this rule instead of restating it.
// Two sanitizers applying different rules to one quantity is this project's
// recorded defect shape (safeOverrides vs positiveNumber), and the weaker site
// is the one that ends up defining the contract. myCars.js layers extra
// stripping on top of a cleanText call rather than writing its own.
export function cleanText(v, max) {
  if (typeof v !== "string") return undefined;
  return clipWholeCharacters(v.replace(CONTROL_CHARS, "").trim(), max);
}

// Above this nothing is a real economy, battery, price or kW, and the 2 dp display rounding overflows.
export const MAX_STORED_NUMBER = 1e6;

// Below this nothing is a real one either, and the 2 dp display rounding paints
// it as 0. The reciprocal of the ceiling, because the absurdity is symmetric
// and one decade pair is easier to hold than two unrelated figures.
export const MIN_STORED_NUMBER = 1e-6;

// A quantity the app divides by, prices against, or charges into. BOUNDED AT
// BOTH ENDS, and DROPPED rather than clamped to either: clamping hands back a
// number the user never chose, and the next render reads it out of the field
// and saves it.
//
// The floor subsumes the old "above zero" test and covers what that test let
// through. A zero battery, economy or gas price is not a setting anyone means,
// and neither is 1e-308: it is finite and above zero, so it stored happily,
// painted as "0" in the mpg and battery fields, hid the charge time, blanked
// the verdict, and propagated into sicc.prefs.v1.
//
// Exported for the same reason as cleanText: the saved-car numbers are the same
// quantities as the top-level mirrors and the per-car overrides, so they get the
// same predicate rather than a second one that agrees by inspection.
export function positiveNumber(v) {
  return Number.isFinite(v) && v >= MIN_STORED_NUMBER && v <= MAX_STORED_NUMBER ? v : undefined;
}

// One rule per persisted key. A rule returns the value to use, or undefined to
// drop the key. Every key in PERSIST_KEYS must appear here; a test pins that,
// because a key with no rule is a key nothing checks.
const PREF_RULES = {
  // Reaches getCar and, as a computed key, carOverrides. The computed-key form
  // is what keeps a carId of "__proto__" from reparenting that object, and
  // safeOverrides skips those keys on the way back in, so what is left to fix
  // is the size and the content: a string, no control characters, bounded.
  carId: (v) => cleanText(v, MAX_CAR_ID_LEN) || undefined,
  customName: (v) => cleanText(v, MAX_CUSTOM_NAME_LEN),
  carOverrides: safeOverrides,

  // The canonical numbers. safeOverrides holds the per-car copies to this same
  // rule, so the same quantity is checked the same way wherever it is stored.
  mpg: positiveNumber,
  miPerKwh: positiveNumber,
  batteryKwh: positiveNumber,
  gasPrice: positiveNumber,

  units: (v) => (UNIT_SYSTEM_IDS.includes(v) ? v : undefined),
  currency: safeCurrency,

  // startPct and targetPct have no rule here and need none: they left
  // PERSIST_KEYS, and sanitizePrefs reads that list and nothing else, so no
  // stored value for either one is ever looked up. A rule would be unreachable
  // code. The test that walks PERSIST_KEYS goes red the moment either key is put
  // back, rule or no rule, because its table of valid values has no entry for
  // them; adding one there is what turns a missing rule into the failure.
  //
  // It also settles the crossed-pair question this file used to call open. A
  // start above a target could only arrive from storage, and writeDisplayValues
  // pulled the start down to the target and the next render saved that, losing
  // the 90 in a seeded 90/20. Neither number loads now, so both start at the
  // documented 0 and 100, which cannot cross. The user can still drag them into
  // any order they like within a session; the slider handlers hold that line
  // live, and no repaired value reaches storage because nothing is stored.

  // Identity on purpose. theme.js already treats anything that is not "light"
  // or "dark" as auto, in resolveTheme, nextThemeMode and themeLabel alike, so
  // a tampered value paints as auto, labels as Auto and cycles back to auto. A
  // second rule here would be the same decision with two homes and no extra
  // safety.
  themeMode: (v) => v,
};

// Turn whatever was parsed out of storage into prefs the app can use. Pure: no
// DOM and no localStorage, so every rule above is testable on its own and
// loadPrefs stays a thin read-and-parse wrapper.
//
// Only PERSIST_KEYS are read, so a store that has grown extra keys cannot push
// them into prefs. That matters for the deliberately unpersisted ones: without
// the whitelist, a hand-edited yourRate or sessionFee would load as if the app
// had saved it.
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

// The slots a per-car override may hold. `powerKw` is LEGACY: it used to double
// as the car's onboard ceiling, and it's kept only so rolling back to the
// previous release still finds its data.
//
// Nothing READS it. It is not inert, though, and the difference is the whole
// point: mergeCarOverride walks this list, falls through to the saved value for
// any key the caller didn't supply, and applyCarEdit hands the result to
// savePrefs. So every car edit re-persists this key, and that write is the only
// thing keeping the rollback data alive.
//
// Which makes narrowing this list to the three live fields a deletion, not a
// tidy-up: the first edit to any field on a car would drop that car's powerKw,
// and the user decided to keep it. Tests pin it (search the suite for "legacy
// per-car powerKw"), so that goes red rather than quiet, but the reason it is
// pinned is here.
//
// Do not start reusing it - the values in there conflate car and outlet power.
const OVERRIDE_KEYS = ["mpg", "miPerKwh", "batteryKwh", "powerKw"];

// Per-car edited numbers merged back from storage. Every field goes through
// positiveNumber, the SAME rule the top-level mpg, miPerKwh and batteryKwh
// mirrors get, because they are the same quantities: holding the per-car copy
// to merely finite let an mpg of -99, a mi/kWh of -3 and a battery of -4
// survive the load, and applyCarSelection promoted them straight into the
// visible fields, where they sat and re-saved every render. parseNum refuses
// negatives so the verdict stayed blank and nothing wrong was computed, but
// nothing took the junk back out either. One rule, applied once, at the one
// boundary an untrusted value crosses.
//
// The legacy powerKw rides the same rule and is unharmed by it: it holds a real
// positive number (see OVERRIDE_KEYS). It is deliberately NOT held to
// MAX_OUTLET_KW, because that bound describes an outlet, and chargeDrawKw
// applies it where the outlet is used, while this value is a car's onboard
// ceiling.
//
// Prototype-polluting ids are skipped, so a tampered store can't reparent the
// object these land in.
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

// Fold freshly typed numbers into the override already saved for a car.
// Merge, never replace: a field cleared mid-edit parses as non-finite, and
// writing that through would erase a value the user had already saved.
//
// Both sides go through positiveNumber, the SAME rule safeOverrides applies on
// the way back in and the top-level mirrors apply at the top of this file. They
// used to disagree, and 0 lived in the gap: this function asked only whether the
// incoming value was finite, so typing a zero into the MPG box wrote mpg: 0 into
// carOverrides, where it sat in the visible field for the rest of the session
// and vanished on the next load when the stricter read rule finally dropped it.
// A number the user can enter, see accepted, and lose without being told is
// worse than one refused up front. Refusing it here means it never exists.
//
// The INCOMING side is the live guard. The saved-value fallback is the same
// expression for coherence rather than for safety, and the honest version of
// that is: nothing can currently reach it with a bad number, because every
// route into prefs.carOverrides is either safeOverrides or this function's own
// output. Loosening that half alone breaks no test, and it is written this way
// so the loop states one rule instead of two that have to be kept in step.
//
// This deliberately tightens a check that was argued down before, on the
// grounds that applyCarEdit is the only caller and always feeds parseNum output,
// which is NaN for a negative. True, and it does not cover zero: parseNum
// returns 0 for "0" quite happily. batteryKwh settles it: its conversion only
// scales by the charging loss, so a typed 0 arrives here as 0 under every unit
// system. The other two fields go through a conversion whose answer for 0
// differs by system, which is not a guard worth leaning on.
//
// Refusing a value is not the same as fighting the typist. Typing 0.5 passes
// through "0" on the way, and the keep-the-last-good-value rule above is exactly
// what makes that safe: the 0 simply fails to update the override, nothing on
// the typing path writes the box back, and the 0.5 lands when it arrives.
// (writeDisplayValues does rewrite these fields, but on a unit or currency
// change, a car selection or a reset, never in response to a keystroke.)
//
// Pure, so the rule is testable without a DOM or localStorage.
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

// The number fields that describe the CAR, so editing one saves an override
// keyed to the current car. This is the single source of truth: main.js watches
// exactly these inputs and applyCarEdit copies exactly these fields, so the list
// can't drift between the two.
//
// powerKw is deliberately absent. It's the OUTLET you're standing at, not a
// property of the car, and putting it back here writes a station's power into
// the car's saved numbers, where it later reads as the car's own ceiling.
export const CAR_EDIT_FIELDS = ["mpg", "miPerKwh", "batteryKwh"];

// Remember a per-car number edit: merge the car-scoped fields of `inputs` into
// the override saved for `carId` and return the prefs to store. Only
// CAR_EDIT_FIELDS are read from `inputs`, so anything else in the live model
// (the outlet power, the gas price, a charger fee) can never reach a car.
// Pure: returns new prefs, never mutates what it was given.
export function applyCarEdit(prefs, carId, inputs) {
  if (!carId) return prefs;
  const src = inputs && typeof inputs === "object" ? inputs : {};
  const incoming = {};
  for (const k of CAR_EDIT_FIELDS) incoming[k] = src[k];
  const existing = prefs.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  return {
    ...prefs,
    carOverrides: { ...existing, [carId]: mergeCarOverride(existing[carId], incoming) },
  };
}

// Picking a car fills in its numbers, preferring any the user has edited for it.
//
// powerKw is deliberately NOT touched. The car's onboard ceiling belongs where
// the number is used (see carCeilingKw), never written back into storage:
// clamping on the way in only ratchets down, so picking one 3.3 kW car would
// leave the outlet field stuck at 3.3 for every car chosen afterwards.
// Pure: returns new prefs, never mutates what it was given.
export function applyCarSelection(prefs, car) {
  const all = prefs.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  const ov = all[car.id];
  const pick = (k) => (ov && typeof ov === "object" && Number.isFinite(ov[k]) ? ov[k] : car[k]);
  return {
    ...prefs,
    carId: car.id,
    mpg: pick("mpg"),
    miPerKwh: pick("miPerKwh"),
    batteryKwh: pick("batteryKwh"),
  };
}

// Held to the same PREF_RULES bound the next load applies, so a value the store
// would drop never becomes the session's setting. Non-finite passes through: a
// blank field is not an out-of-range number.
const typedNumber = (k, v) => (Number.isFinite(v) ? (PREF_RULES[k](v) ?? DEFAULT_PREFS[k]) : v);

// Fold one render pass's canonical model values back into prefs, giving exactly
// the object that gets saved.
//
// The four persisted numbers are gated here against the rule the next load will
// apply, so nothing is accepted for the session and dropped by morning. Refused
// rather than clamped, for the reason PREF_RULES gives. Per-key rather than a
// loop, because sessionFee and the percentages are legitimately 0, and yourRate
// and powerKw are never saved, so none of them has a rule to be held to.
//
// powerKw is kept EXACTLY as the user typed it, like yourRate and sessionFee,
// 0, 50 and a blank included. It is charger state: hasChargerInput and New
// charger's undo read the prefs this returns, so a gate here would hide a typed
// speed from both.
// MAX_OUTLET_KW and the car's onboard cap apply downstream, in chargeDrawKw,
// where the number is used; a capped value must never reach this function, or
// the cap ratchets into the session and outlives the car.
//
// startPct and targetPct are still folded in, and they are NOT persisted - the
// two facts fit together because this returns the live prefs as well as the
// thing savePrefs reads, and savePrefs copies PERSIST_KEYS only. The in-memory
// copy has a job: writeDisplayValues rehydrates both sliders from prefs on a
// unit or currency change, so dropping them here would snap a user's 40% back
// to 0 the moment they switched to metric.
// Pure: returns new prefs, never mutates what it was given.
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

// "Reset everything": drop what's stored and hand back a genuinely fresh set.
// The clear/build/save sequence lives here so the freshness rule has one home.
// It must build through defaultPrefs(): spreading DEFAULT_PREFS hands out the
// shared carOverrides object, so the next per-car edit writes into the defaults
// and the reset after that gives the user their old overrides straight back.
// Find nearby price's own keys (js/consent.js): whether the user agreed to
// send their location, and how they start a charge. Reset everything clears
// them here, in the start-up graph, so they go even when that feature never
// loaded. A test pins these to consent.js's names.
export const LOOKUP_KEYS = ["sicc.consent.v1", "sicc.choices.v1"];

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
// A reload forgets both lists below and keeps PERSIST_KEYS. Every key in
// DEFAULT_PREFS is on exactly one of the three, and a test pins that, so a key
// added to the defaults has to be put on one side before the suite goes green.
//
// CHARGER_KEYS describe the charger the user is standing at, and "New charger"
// clears them: its rate, its service fee, its minimum and maximum cost and
// its speed, which goes back to Level 2's 6.6. The rest of the charger never
// reaches prefs: the pricing mode, the schedule, tier, fee and tax rows, and
// the "Charge for" slider. main.js keeps those in module variables and the
// DOM, and clears them beside clearCharger.
export const CHARGER_KEYS = ["yourRate", "sessionFee", "minCost", "maxCost", "powerKw"];

// Where the battery is and how full it should get at this stop. New charger
// keeps them: moving to the charger next door does not change the battery.
export const STOP_KEYS = ["startPct", "targetPct"];

// The charger's prefs back at their defaults, and everything else as it was.
// Pure: returns new prefs, never mutates what it was given.
export function clearCharger(prefs) {
  return restoreCharger(prefs, DEFAULT_PREFS);
}

// Undoing a "New charger": the charger's prefs as `before` held them, and
// everything else as it is NOW. The car, the gas price, the units or the
// battery sliders may have changed since the clear, and bringing those back
// would undo edits the user made after it.
// Pure: returns new prefs, never mutates what it was given.
export function restoreCharger(prefs, before) {
  const out = { ...prefs };
  for (const k of CHARGER_KEYS) out[k] = before[k];
  return out;
}

// Whether "New charger" has anything to clear: something the user entered at
// this charger. A charger pref counts once it is off its default; a blank field
// reads back as NaN where the default is null, and both are blank. A blank
// speed is off its 6.6, so it counts. `rows` holds
// the number in each editor row's price, rate or percentage field, NaN where
// blank, and counts once one holds a number, 0 included. So does a "Charge
// for" the user has dragged. A pricing mode alone does not, nor do the blank
// rows it starts with (Baadal, 2026-10-05: "I havent filled in anything yet").
export function hasChargerInput(prefs, { rows, capTouched }) {
  const blank = (v) => v == null || Number.isNaN(v);
  const moved = CHARGER_KEYS.some((k) => {
    const v = prefs[k],
      d = DEFAULT_PREFS[k];
    return v !== d && !(blank(v) && blank(d));
  });
  return moved || rows.some(Number.isFinite) || capTouched === true;
}

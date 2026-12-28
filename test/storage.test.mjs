// storage.test.mjs - assertions for prefs persistence and the per-car override merge.
// Run with:  node --test
// No framework, no dependencies (uses the built-in node:test runner).

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  loadPrefs,
  savePrefs,
  mergeCarOverride,
  defaultPrefs,
  DEFAULT_PREFS,
  applyCarEdit,
  applyCarSelection,
  persistableFrom,
  resetPrefs,
  sanitizePrefs,
  PERSIST_KEYS,
  positiveNumber,
  MAX_STORED_NUMBER,
  MIN_STORED_NUMBER,
  MAX_CUSTOM_NAME_LEN,
  cleanText,
  CHARGER_KEYS,
  STOP_KEYS,
  clearCharger,
  restoreCharger,
  hasChargerInput,
} from "../js/storage.js";
import { chargeDrawKw, MAX_OUTLET_KW } from "../js/cars.js";
// Imported to prove a point rather than to test theme.js: sanitizePrefs
// deliberately leaves themeMode alone, and these are the rules that make that
// safe. See "themeMode is passed through" below.
import { resolveTheme, nextThemeMode } from "../js/theme.js";

const KEY = "sicc.prefs.v1";

// Two cars that sit either side of a Level 2 outlet, so a cap shows up as a
// changed number rather than a coincidence.
const SLOW_CAR = { id: "slow-phev", mpg: 25, miPerKwh: 2.4, batteryKwh: 12, chargeKw: 3.3 };
const FAST_CAR = { id: "fast-phev", mpg: 38, miPerKwh: 2.6, batteryKwh: 18, chargeKw: 7.4 };

// One render pass's canonical model: what readInputs() hands to persistFrom.
function liveModel(over = {}) {
  return {
    gasPrice: 3.899,
    yourRate: 0.48,
    mpg: 38,
    miPerKwh: 2.6,
    batteryKwh: 18.1,
    sessionFee: 1.5,
    powerKw: 6.6,
    startPct: 20,
    targetPct: 90,
    ...over,
  };
}

// A fake localStorage: only the three methods storage.js touches, backed by a Map.
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

// Install a store holding `raw` under the prefs key, as if a previous session
// (or a tamperer) had written it. No argument means an empty store.
function seed(raw) {
  globalThis.localStorage = fakeStorage(raw === undefined ? {} : { [KEY]: raw });
  return globalThis.localStorage;
}

beforeEach(() => {
  seed();
});

// --- mergeCarOverride: the rule that a blank field must not erase a saved one ---

test("mergeCarOverride keeps the saved value when the new one isn't a positive number", () => {
  const existing = { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 };
  for (const bad of [NaN, null, undefined, "31", Infinity, -Infinity, {}, true, 0, -3]) {
    const out = mergeCarOverride(existing, { ...existing, mpg: bad });
    assert.equal(out.mpg, 25, `${String(bad)} must not overwrite a saved value`);
  }
});

test("mergeCarOverride accepts a positive number and nothing else", () => {
  assert.equal(mergeCarOverride({ mpg: 25 }, { mpg: 31.5 }).mpg, 31.5);
  assert.equal(mergeCarOverride({ mpg: 25 }, { mpg: 0.05 }).mpg, 0.05, "small is not the same as absurd");
  assert.equal(mergeCarOverride({ mpg: 25 }, { mpg: 1e-9 }).mpg, 25, "but absurd is refused at both ends now");
  // The QA case, closed at the write end rather than the read end. A zero MPG
  // used to be written, shown in the field all session, and dropped on the next
  // load by the stricter read rule, so the user lost a number they watched the
  // app accept. Now it never lands.
  assert.equal(mergeCarOverride({ mpg: 25 }, { mpg: 0 }).mpg, 25);
  assert.equal(mergeCarOverride({ mpg: 25 }, { mpg: -3 }).mpg, 25);
  // With nothing saved to fall back to, the field is simply absent.
  assert.deepEqual(mergeCarOverride(undefined, { mpg: 0, batteryKwh: -1 }), {});
});

test("typing a decimal that starts with zero is not fought mid-keystroke", () => {
  // The trap in refusing 0 on the way in: "0.5" passes through "0", and parseNum
  // reports that 0 on its own input event. Nothing may snap, clear, or revert -
  // the intermediate value just fails to update the override, and the real one
  // lands when it arrives. Each step below is one keystroke's readInputs.
  const carId = "volt-2018";
  let prefs = applyCarEdit(defaultPrefs(), carId, { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 });
  for (const typed of [NaN, 0, 0, 0.5]) {
    // cleared, "0", "0.", "0.5"
    prefs = applyCarEdit(prefs, carId, { mpg: typed, miPerKwh: 2.4, batteryKwh: 20 });
    assert.ok(prefs.carOverrides[carId].mpg > 0, `a ${String(typed)} must never leave a junk value behind`);
  }
  assert.equal(prefs.carOverrides[carId].mpg, 0.5, "and the value the user meant is what is saved");
  assert.equal(prefs.carOverrides[carId].miPerKwh, 2.4, "with the untouched fields untouched");
});

test("mergeCarOverride handles having no existing override", () => {
  assert.deepEqual(mergeCarOverride(undefined, { mpg: 25, batteryKwh: 20 }), { mpg: 25, batteryKwh: 20 });
  assert.deepEqual(mergeCarOverride(null, { mpg: 25 }), { mpg: 25 });
  assert.deepEqual(mergeCarOverride(undefined, {}), {});
  assert.deepEqual(mergeCarOverride(undefined, undefined), {});
});

test("mergeCarOverride does not mutate its inputs", () => {
  const existing = { mpg: 25 };
  const incoming = { mpg: NaN, batteryKwh: 20 };
  const out = mergeCarOverride(existing, incoming);
  assert.deepEqual(existing, { mpg: 25 });
  assert.deepEqual(incoming, { mpg: NaN, batteryKwh: 20 });
  assert.notEqual(out, existing);
  assert.notEqual(out, incoming);
});

test("mergeCarOverride returns only the known numeric fields", () => {
  const out = mergeCarOverride({ mpg: 25, junk: "keep me out" }, { batteryKwh: 20, miPerKwh: "2.4", somethingElse: 1 });
  assert.deepEqual(out, { mpg: 25, batteryKwh: 20 });
});

test("the write path and the read path accept exactly the same numbers", () => {
  // The coherence pin, in the direction the earlier one did not cover. The read
  // end (safeOverrides) and the write end (mergeCarOverride) are gates on the
  // same quantity, and while they disagreed, whatever the looser one let past
  // lived in the field until a reload quietly took it away. Let them diverge
  // again and 0 walks back in through the same door it used the first time.
  for (const field of ["mpg", "miPerKwh", "batteryKwh"]) {
    for (const v of [...BAD_NUMBERS, -99, -0.5, 0, 1e-9, 42]) {
      const written = mergeCarOverride(undefined, { [field]: v });
      const read = sanitizePrefs({ carOverrides: { a: { [field]: v } } }).carOverrides.a;
      assert.equal(
        Object.hasOwn(written, field),
        read !== undefined && Object.hasOwn(read, field),
        `${field} = ${String(v)}`,
      );
    }
  }
});

test("mergeCarOverride carries the legacy per-car powerKw through untouched", () => {
  // The rollback contract: carOverrides[*].powerKw is data nothing reads, kept
  // alive by this merge alone. The write path never sends a powerKw, so what
  // preserves it is that it's still in OVERRIDE_KEYS and falls through to the
  // saved value - on every car edit, since applyCarEdit's result goes to
  // savePrefs. Narrow OVERRIDE_KEYS to the three live fields and the first edit
  // to ANY field on a car deletes that car's rollback data. This is the test
  // that makes that go red instead of quiet.
  assert.equal(mergeCarOverride({ mpg: 25, powerKw: 3.3 }, { mpg: 31 }).powerKw, 3.3);
  assert.deepEqual(
    mergeCarOverride({ mpg: 25, miPerKwh: 2.4, powerKw: 3.3 }, { mpg: 31, miPerKwh: 2.4, batteryKwh: 20 }),
    { mpg: 31, miPerKwh: 2.4, batteryKwh: 20, powerKw: 3.3 },
  );
});

test("a saved override survives a write made while one field is blank", () => {
  // The regression: the writer rebuilt the whole override from the live DOM, so
  // clearing the MPG box to retype it stored null, safeOverrides dropped it on
  // the next load, and the user's 25 silently reverted to the dataset number.
  const carId = "outlander-phev-2023";
  const first = loadPrefs();
  first.carOverrides[carId] = mergeCarOverride(undefined, { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 });
  savePrefs(first);

  const midEdit = loadPrefs();
  midEdit.carOverrides[carId] = mergeCarOverride(midEdit.carOverrides[carId], {
    mpg: NaN,
    miPerKwh: 2.4,
    batteryKwh: 20, // MPG box is momentarily empty
  });
  savePrefs(midEdit);

  assert.deepEqual(loadPrefs().carOverrides[carId], { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 });
});

// --- safeOverrides, reached through loadPrefs ---

test("loadPrefs drops override fields that aren't finite numbers", () => {
  seed(
    JSON.stringify({
      carOverrides: {
        a: { mpg: 25, miPerKwh: null, batteryKwh: "20" }, // null is what JSON does to NaN
        b: { mpg: "nope" }, // nothing usable left, so the entry goes too
        c: null,
        d: 7,
      },
    }),
  );
  assert.deepEqual(loadPrefs().carOverrides, { a: { mpg: 25 } });
});

test("loadPrefs keeps the legacy per-car powerKw so a rollback still finds it", () => {
  seed(JSON.stringify({ carOverrides: { a: { mpg: 25, powerKw: 3.3 } } }));
  assert.deepEqual(loadPrefs().carOverrides.a, { mpg: 25, powerKw: 3.3 });
});

test("loadPrefs drops override numbers that aren't above zero", () => {
  // The QA case. These are finite, so the old finite-only check kept them, and
  // applyCarSelection then promoted them into the mpg, mi/kWh and battery
  // inputs, where every render read them back and saved them again. parseNum
  // refuses negatives so the verdict stayed blank and nothing wrong was
  // computed, but nothing removed the junk either.
  seed(
    JSON.stringify({
      carOverrides: {
        a: { mpg: -99, miPerKwh: -3, batteryKwh: -4 }, // nothing usable left, so the entry goes
        b: { mpg: 0, miPerKwh: 2.4 }, // a zero economy is a division by zero, not a setting
        c: { mpg: 42, batteryKwh: -1 }, // dropped per field: the good mpg stays
      },
    }),
  );
  assert.deepEqual(loadPrefs().carOverrides, { b: { miPerKwh: 2.4 }, c: { mpg: 42 } });
});

test("the legacy per-car powerKw is held to the same rule, and a real one passes it", () => {
  seed(
    JSON.stringify({
      carOverrides: {
        a: { mpg: 25, powerKw: 3.3 },
        b: { mpg: 25, powerKw: -3.3 }, // being legacy is not an exemption from being a number
        c: { mpg: 25, powerKw: 50 },
      },
    }),
  );
  const out = loadPrefs().carOverrides;
  assert.deepEqual(out.a, { mpg: 25, powerKw: 3.3 }, "the rollback data still round trips");
  assert.deepEqual(out.b, { mpg: 25 });
  // Kept on purpose. MAX_OUTLET_KW bounds the OUTLET, and this value is a car's
  // onboard ceiling, so the outlet rule has no business dropping it. An old
  // release reading it back still ends up bounded, because chargeDrawKw takes
  // the minimum of the outlet, MAX_OUTLET_KW and the car.
  assert.deepEqual(out.c, { mpg: 25, powerKw: 50 });
});

test("a corrupt saved override can't reach the car's visible numbers", () => {
  // End to end, because the gap was only visible downstream: applyCarSelection
  // prefers a saved override over the dataset number, so a stored -99 was what
  // the mpg field showed the moment the car was picked.
  seed(JSON.stringify({ carOverrides: { [SLOW_CAR.id]: { mpg: -99, miPerKwh: -3, batteryKwh: -4 } } }));
  const prefs = applyCarSelection(loadPrefs(), SLOW_CAR);
  assert.equal(prefs.mpg, SLOW_CAR.mpg);
  assert.equal(prefs.miPerKwh, SLOW_CAR.miPerKwh);
  assert.equal(prefs.batteryKwh, SLOW_CAR.batteryKwh);
});

test("loadPrefs ignores prototype-polluting override keys", () => {
  // Built as a raw string on purpose: a __proto__ key in an object literal sets
  // the prototype rather than becoming the own property JSON.parse would create.
  seed(
    '{"carOverrides":{' +
      '"__proto__":{"mpg":99},' +
      '"constructor":{"mpg":98},' +
      '"prototype":{"mpg":97},' +
      '"honda-clarity":{"mpg":42}}}',
  );
  const out = loadPrefs().carOverrides;
  assert.deepEqual(out, { "honda-clarity": { mpg: 42 } });
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(Object.prototype.mpg, undefined);
  assert.equal({}.mpg, undefined);
});

// --- Untrusted input: localStorage is fully user-editable ---
//
// Most of these go through sanitizePrefs directly rather than through the
// store. NaN and Infinity cannot survive JSON.stringify, but nothing obliges a
// hand-edited store to be something we wrote, and sanitizePrefs is the function
// that has to hold either way.

// The numbers that must be finite and above zero, each with the default it
// falls back to when the stored value is not.
const POSITIVE_FIELDS = { mpg: null, miPerKwh: null, batteryKwh: null, gasPrice: null };

const BAD_NUMBERS = [null, undefined, NaN, Infinity, -Infinity, "42", "", -1, 0, true, {}, []];

test("a numeric field holding anything but a positive number falls back to its default", () => {
  for (const [field, fallback] of Object.entries(POSITIVE_FIELDS)) {
    for (const bad of BAD_NUMBERS) {
      const out = sanitizePrefs({ [field]: bad });
      assert.equal(out[field], fallback, `${field} = ${String(bad)}`);
    }
  }
});

test("a numeric field holding a positive number is kept exactly", () => {
  const good = { mpg: 42, miPerKwh: 3.1, batteryKwh: 17, gasPrice: 3.899 };
  const out = sanitizePrefs(good);
  for (const [field, v] of Object.entries(good)) assert.equal(out[field], v, field);
});

test("an override field and its top-level mirror accept exactly the same numbers", () => {
  // The coherence pin. mpg inside carOverrides and mpg at the top level are the
  // same quantity, and for a while they had two sanitizers applying two rules:
  // positive at the top, merely finite per car. Whatever sanitizePrefs keeps in
  // one place it has to keep in the other, and whatever it drops it has to drop
  // in both. Let these diverge again and the looser one becomes the way in.
  for (const field of ["mpg", "miPerKwh", "batteryKwh"]) {
    for (const v of [...BAD_NUMBERS, -99, -3, -0.5, 1e-9, 42, MAX_STORED_NUMBER, MAX_STORED_NUMBER + 1, 1e308]) {
      const keptAtTop = sanitizePrefs({ [field]: v })[field] !== DEFAULT_PREFS[field];
      const perCar = sanitizePrefs({ carOverrides: { a: { [field]: v } } }).carOverrides.a;
      const keptPerCar = perCar !== undefined && Object.hasOwn(perCar, field);
      assert.equal(keptPerCar, keptAtTop, `${field} = ${String(v)}`);
    }
  }
});

// --- The upper bound ---------------------------------------------------------
//
// positiveNumber used to ask only "finite and above zero", so 1e308 was a legal
// battery. The 2 dp display rounding then overflowed and the field rendered the
// literal word Infinity, which savePrefs dropped, leaving the screen and the
// store disagreeing. Rejected rather than clamped, per the rule at the top.

test("the display rounding is what a huge value overflows, so the bound catches it first", () => {
  assert.equal(Math.round(1e308 * 100) / 100, Infinity, "this is what painted the word Infinity");
  assert.equal(positiveNumber(1e308), undefined, "so it never reaches the field");
  assert.equal(String(Math.round(MAX_STORED_NUMBER * 100) / 100), "1000000", "the bound itself still renders");
});

test("the bound accepts its own value and rejects the very next number above it", () => {
  assert.equal(positiveNumber(MAX_STORED_NUMBER), MAX_STORED_NUMBER);
  const justOver = MAX_STORED_NUMBER * (1 + Number.EPSILON);
  assert.ok(justOver > MAX_STORED_NUMBER, "the test needs a genuinely larger double");
  assert.equal(positiveNumber(justOver), undefined);
  assert.equal(positiveNumber(MAX_STORED_NUMBER + 1), undefined);
});

test("every number in the bundled dataset is comfortably inside the bound", () => {
  // The anchor for the values chosen. A bound that refuses a car this app ships
  // with is the wrong bound, and this goes red rather than the user finding out.
  const { cars } = JSON.parse(readFileSync(new URL("../data/phevs.json", import.meta.url), "utf8"));
  assert.ok(cars.length > 400, "the dataset did not load");
  let worst = 0;
  let smallest = Infinity;
  for (const row of cars) {
    for (const k of ["mpg", "miPerKwh", "batteryKwh", "chargeKw"]) {
      assert.equal(positiveNumber(row[k]), row[k], `${row.id} ${k} = ${row[k]} must survive`);
      if (row[k] > worst) worst = row[k];
      if (row[k] < smallest) smallest = row[k];
    }
  }
  assert.ok(worst * 1000 < MAX_STORED_NUMBER, `slack is thin: the dataset peaks at ${worst}`);
  assert.ok(smallest > MIN_STORED_NUMBER * 1000, `slack is thin: the dataset bottoms out at ${smallest}`);
});

// --- The lower bound ---------------------------------------------------------
//
// The ceiling had no opposite number, so 1e308 was refused and 1e-308 was not.
// Seeded as a car's mpg and batteryKwh it painted "0" in both fields, hid the
// charge time, blanked the verdict and propagated into sicc.prefs.v1. The rule
// at the top of storage.js is that a bad value is DROPPED, and that held at one
// end of the range only.

test("a vanishingly small number is dropped the way a vast one is", () => {
  assert.equal(positiveNumber(1e-308), undefined, "the value that painted 0 in both fields");
  assert.equal(positiveNumber(Number.MIN_VALUE), undefined, "including the smallest double there is");
  assert.equal(positiveNumber(0), undefined, "and the floor still subsumes zero");
  assert.equal(positiveNumber(-1e-308), undefined);
  assert.equal(Math.round(1e-308 * 100) / 100, 0, "this is what painted the field as 0");
});

test("the floor accepts its own value and rejects the very next number below it", () => {
  assert.equal(positiveNumber(MIN_STORED_NUMBER), MIN_STORED_NUMBER);
  const justUnder = MIN_STORED_NUMBER * (1 - Number.EPSILON);
  assert.ok(justUnder < MIN_STORED_NUMBER, "the test needs a genuinely smaller double");
  assert.equal(positiveNumber(justUnder), undefined);
});

test("a small but real tariff is not what the floor is for", () => {
  // This predicate also guards the gas price, which is typed in whatever
  // currency the user picked. A cheap off-peak rate is 0.05, and a household
  // tariff in a high-denomination currency (Kuwaiti dinar, roughly 0.002 per
  // kWh) is smaller still. The floor sits three decades below even that one.
  for (const real of [0.05, 0.002, 0.01, 1.16, 3.2]) {
    assert.equal(positiveNumber(real), real, `${real} is a number someone actually has`);
    assert.equal(sanitizePrefs({ gasPrice: real }).gasPrice, real);
  }
});

test("the floor reaches every store that shares the predicate", () => {
  // One predicate, so no call site is left with a weaker second definition.
  const tiny = 1e-308;
  assert.equal(sanitizePrefs({ batteryKwh: tiny }).batteryKwh, DEFAULT_PREFS.batteryKwh);
  assert.equal(sanitizePrefs({ mpg: tiny }).mpg, DEFAULT_PREFS.mpg);
  assert.equal(sanitizePrefs({ gasPrice: tiny }).gasPrice, DEFAULT_PREFS.gasPrice);
  assert.deepEqual(sanitizePrefs({ carOverrides: { a: { mpg: tiny } } }).carOverrides, {});
  assert.deepEqual(mergeCarOverride({ mpg: 42 }, { mpg: tiny }), { mpg: 42 }, "and it keeps the last good one");
});

test("there is still exactly one definition of the bound", () => {
  // A second predicate is how the top-level mirrors and the per-car overrides
  // came to disagree about zero. The floor must not be the next thing to get a
  // private copy somewhere.
  const src = readFileSync(new URL("../js/storage.js", import.meta.url), "utf8");
  const defines = src.match(/^export function positiveNumber\(/gm) ?? [];
  assert.equal(defines.length, 1, "positiveNumber is defined more than once");
  const floors = src.match(/MIN_STORED_NUMBER/g) ?? [];
  assert.equal(floors.length, 2, "the floor is read somewhere other than the one predicate");
});

test("the bound reaches every store that shares the predicate", () => {
  // One predicate, so no call site is left with a weaker second definition.
  const huge = 1e308;
  assert.equal(sanitizePrefs({ batteryKwh: huge }).batteryKwh, DEFAULT_PREFS.batteryKwh);
  assert.equal(sanitizePrefs({ gasPrice: huge }).gasPrice, DEFAULT_PREFS.gasPrice);
  assert.deepEqual(sanitizePrefs({ carOverrides: { a: { mpg: huge } } }).carOverrides, {});
  assert.deepEqual(mergeCarOverride({ mpg: 42 }, { mpg: huge }), { mpg: 42 }, "and it keeps the last good one");
});

test("a typed speed outside (0, 22] reaches prefs as typed, offers New charger, and restoreCharger brings it back", () => {
  // Charger state, never saved, so nothing here bounds it: the 22 kW ceiling is
  // chargeDrawKw's (cars.test.mjs). Rate and fee blank, so the speed alone counts.
  for (const typed of [0, MAX_OUTLET_KW + 0.5, 50]) {
    const p = persistableFrom(defaultPrefs(), liveModel({ powerKw: typed, yourRate: NaN, sessionFee: 0 }));
    assert.equal(p.powerKw, typed, `a typed ${typed} did not reach prefs as typed`);
    assert.equal(hasChargerInput(p, NOTHING_ELSE), true, `a typed ${typed} offers no New charger`);
    assert.equal(restoreCharger(clearCharger(p), p).powerKw, typed, `New charger, then Undo, lost a typed ${typed}`);
  }
});

test("a speed saved by an older release is never read back", () => {
  // Baadal, 2026-10-05: the speed is the charger's, so a fresh launch starts
  // at 6.6. Valid, invalid and absurd all land on the default, and the next
  // save drops the key.
  for (const v of [...BAD_NUMBERS, 1.4, 3.3, 7.2, MAX_OUTLET_KW]) {
    assert.equal(sanitizePrefs({ powerKw: v }).powerKw, 6.6, `powerKw = ${String(v)}`);
  }
  const store = seed(JSON.stringify({ carId: "honda-clarity", powerKw: 1.4 }));
  const out = loadPrefs();
  assert.equal(out.powerKw, 6.6, "last visit's Level 1 came back");
  assert.equal(out.carId, "honda-clarity", "and the car beside it still loads");
  savePrefs({ ...out, powerKw: 1.4 });
  assert.equal("powerKw" in JSON.parse(store.map.get(KEY)), false, "a speed was written to the store");
});

test("neither battery percentage is ever read back out of the store", () => {
  // They left PERSIST_KEYS, and sanitizePrefs reads that list and nothing else,
  // so a stored value for either is not dropped by a rule - it is never looked
  // up. Valid, invalid and absurd all land on the documented default, which is
  // the point: where the battery is and how full you want it are facts about
  // one stop, and last week's answer restored as this week's is a plausible
  // wrong number wearing the user's own authority.
  for (const v of [...BAD_NUMBERS, 5, 37, 95, 100, 101, -0.1, 1e9]) {
    assert.equal(sanitizePrefs({ startPct: v }).startPct, 0, `startPct = ${String(v)}`);
    assert.equal(sanitizePrefs({ targetPct: v }).targetPct, 100, `targetPct = ${String(v)}`);
  }
});

test("a stored startPct of null comes back as 0, never as a made-up 50", () => {
  // The original defect, kept as a regression pin even though what stops it has
  // changed underneath. The slider runs 0 to 100. Handed null it cannot hold the
  // value and falls back to the midpoint of its own min and max, so the app came
  // up claiming a 50% starting charge and the next render saved that 50 as if it
  // were chosen. A rule used to drop the null; now the key is not read at all.
  // Either way the number the user sees is the documented 0.
  seed(JSON.stringify({ ...DEFAULT_PREFS, startPct: null }));
  const out = loadPrefs();
  assert.equal(out.startPct, 0);
  assert.notEqual(out.startPct, 50);
});

test("a crossed pair in the store cannot reach the app at all", () => {
  // This used to be an open product question: a stored start above a stored
  // target is two individually valid numbers in a surprising order, and
  // writeDisplayValues answered it by pulling the start down to the target,
  // after which the render saved that - seed 90/20 and the store held 20/20
  // with the 90 gone. Not persisting either number retires the question rather
  // than answering it. A crossed pair can never be LOADED, so the fix-up has
  // nothing to fix and the repair-then-save loop has no way to start.
  const out = sanitizePrefs({ startPct: 90, targetPct: 20 });
  assert.equal(out.startPct, 0);
  assert.equal(out.targetPct, 100);
  assert.ok(out.startPct < out.targetPct, "every session opens on an uncrossed pair");
});

test("a carId that isn't a usable string falls back to no car", () => {
  for (const bad of [null, 42, true, {}, [], "", "   ", "\u0000\u0007"]) {
    assert.equal(sanitizePrefs({ carId: bad }).carId, null, `carId = ${JSON.stringify(bad)}`);
  }
});

test("a carId is bounded, and real ones pass through untouched", () => {
  assert.equal(sanitizePrefs({ carId: "x".repeat(5000) }).carId.length, 128);
  // The longest id in the bundled dataset, and the custom-car sentinel.
  for (const id of ["mercedes-benz-amg-e53-hybrid-4matic-plus-station-wagon-2026", "__custom__"]) {
    assert.equal(sanitizePrefs({ carId: id }).carId, id);
  }
});

test("a customName that isn't a string falls back to empty", () => {
  for (const bad of [null, 42, true, {}, []]) {
    assert.equal(sanitizePrefs({ customName: bad }).customName, "", `customName = ${String(bad)}`);
  }
});

test("a customName is stripped of control characters and capped", () => {
  assert.equal(sanitizePrefs({ customName: "Nel\u0000lie\u001b\u009f" }).customName, "Nellie");
  assert.equal(sanitizePrefs({ customName: "x".repeat(500) }).customName.length, MAX_CUSTOM_NAME_LEN);
  assert.equal(sanitizePrefs({ customName: "Nellie" }).customName, "Nellie");
});

// The cap counts UTF-16 units and this runs on every name write, so a slice to
// it minted lone surrogates out of ordinary typing.
test("the cap cuts between characters, never inside one", () => {
  const cap = MAX_CUSTOM_NAME_LEN;
  const a = "A".repeat(cap - 1);

  // 63 characters then an emoji: the reported repro.
  const emoji = cleanText(`${a}\u{1F600}`, cap);
  assert.ok(emoji.isWellFormed(), `a lone surrogate survived: ${JSON.stringify(emoji)}`);
  assert.doesNotThrow(() => encodeURIComponent(emoji));
  assert.equal(emoji, a, "the emoji does not fit in the one unit left, so it goes whole");

  // A combining accent goes with the letter it sits on rather than orphaning it.
  assert.equal(cleanText(`${a}e\u0301`, cap), a);

  // A ZWJ sequence is one character and is dropped as one.
  const family = "A".repeat(60);
  assert.equal(cleanText(`${family}\u{1F468}\u200D\u{1F469}\u200D\u{1F467}`, cap), family);

  // Nothing at the boundary means nothing changes.
  assert.equal(cleanText("A".repeat(200), cap).length, cap);
  assert.equal(cleanText("Nellie", cap), "Nellie");
});

// Both ways an engine can fail to segment. A typeof guard covers only the
// first: a constructor that EXISTS and throws sails past it and straight out of
// cleanText, which is the read path for every stored name, not just a new one.
const SEGMENTER_MASKS = [
  [
    "no Intl.Segmenter",
    () => {
      delete Intl.Segmenter;
    },
  ],
  [
    "an Intl.Segmenter that throws",
    () => {
      // biome-ignore lint/complexity/useArrowFunction: the app calls it with new, and an arrow can't be constructed
      Intl.Segmenter = function () {
        throw new Error("no segmenter here");
      };
    },
  ],
];

for (const [what, mask] of SEGMENTER_MASKS) {
  test(`the cap still cuts safely with ${what}`, async () => {
    const real = Intl.Segmenter;
    mask();
    try {
      assert.notEqual(Intl.Segmenter, real, "the mask did not take");
      // Cache-busted so the module EVALUATES again while the mask is on.
      const m = await import(`../js/storage.js?segmenter=${encodeURIComponent(what)}`);
      const cut = m.cleanText(`${"A".repeat(MAX_CUSTOM_NAME_LEN - 1)}\u{1F600}`, MAX_CUSTOM_NAME_LEN);
      assert.ok(cut.isWellFormed(), `a lone surrogate survived: ${JSON.stringify(cut)}`);
      assert.doesNotThrow(() => encodeURIComponent(cut));
      assert.equal(cut, "A".repeat(MAX_CUSTOM_NAME_LEN - 1));
    } finally {
      Intl.Segmenter = real;
    }
  });
}

test("source guard: the nickname cap matches the input's own maxlength", () => {
  // maxlength is a DOM hint a tampered store walks straight past, so storage
  // enforces the same number. If one moves the other has to move with it.
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const input = html.split("\n").find((l) => l.includes('id="carNickname"'));
  assert.ok(input, "the nickname input moved or was renamed");
  assert.match(
    input,
    new RegExp(`maxlength="${MAX_CUSTOM_NAME_LEN}"`),
    `storage caps the nickname at ${MAX_CUSTOM_NAME_LEN}; keep the markup in step`,
  );
});

test("themeMode is passed through, because theme.js is the one place that rule lives", () => {
  // Not an oversight. resolveTheme, nextThemeMode and themeLabel all treat
  // anything that is not "light" or "dark" as auto, so a tampered value paints
  // as auto and cycles back to auto without a second rule in storage.
  const noon = new Date(2026, 0, 1, 12, 0, 0);
  for (const bad of [null, 42, "chartreuse", {}]) {
    const mode = sanitizePrefs({ themeMode: bad }).themeMode;
    assert.equal(resolveTheme(mode, noon), "light", `${String(bad)} paints as auto`);
    assert.equal(nextThemeMode(mode), "auto", `${String(bad)} cycles to auto`);
  }
  assert.equal(sanitizePrefs({ themeMode: "dark" }).themeMode, "dark");
});

test("one bad field never costs a good one", () => {
  // The whole point of checking field by field. safeOverrides already worked
  // this way; everything else now does too.
  seed(
    JSON.stringify({
      carId: 42,
      customName: { evil: true },
      mpg: -5,
      miPerKwh: "3.1",
      batteryKwh: 0,
      gasPrice: 3.899,
      units: "klingon",
      currency: "<>&\"'",
      powerKw: 99999999,
      startPct: null,
      targetPct: 1e9,
      themeMode: "dark",
      carOverrides: { "honda-clarity": { mpg: 42 } },
    }),
  );
  const out = loadPrefs();
  assert.equal(out.carId, null);
  assert.equal(out.customName, "");
  assert.equal(out.mpg, null);
  assert.equal(out.miPerKwh, null);
  assert.equal(out.batteryKwh, null);
  assert.equal(out.units, "imperial");
  assert.equal(out.currency, "$");
  assert.equal(out.powerKw, 6.6);
  assert.equal(out.startPct, 0);
  assert.equal(out.targetPct, 100);
  // The ones that were fine are untouched.
  assert.equal(out.gasPrice, 3.899);
  assert.equal(out.themeMode, "dark");
  assert.deepEqual(out.carOverrides, { "honda-clarity": { mpg: 42 } });
});

test("keys the app never persists cannot be pushed in through the store", () => {
  // yourRate and sessionFee change at every stop and are deliberately not
  // saved. A hand-edited store must not hand them back as if they had been.
  const out = sanitizePrefs({ yourRate: 0.99, sessionFee: 12, injected: "x" });
  assert.equal(out.yourRate, null);
  assert.equal(out.sessionFee, 0);
  assert.equal("injected" in out, false);
});

test("a store carrying __proto__ reaches neither the prefs nor Object.prototype", () => {
  // JSON.parse makes __proto__ an OWN property, so it survives into the parsed
  // object and would be walked by anything iterating the store's own keys.
  // Driving the loop off PERSIST_KEYS instead means the name is never looked up.
  seed('{"__proto__":{"pwned":1},"constructor":{"pwned":1},"carId":"honda-clarity","mpg":42}');
  const out = loadPrefs();
  assert.equal(out.pwned, undefined);
  assert.equal({}.pwned, undefined, "Object.prototype must be untouched");
  assert.equal(out.carId, "honda-clarity", "and the good fields still load");
  assert.equal(out.mpg, 42);
});

test("every persisted key survives sanitation when its value is valid", () => {
  // A key added to PERSIST_KEYS with no rule behind it is dropped on every
  // load, silently resetting itself. Handing each key a plainly valid value
  // and demanding it back is what makes that visible.
  const valid = {
    carId: "honda-clarity",
    linkedCar: "honda-clarity",
    customName: "Nellie",
    carOverrides: { "honda-clarity": { mpg: 42 } },
    mpg: 42,
    miPerKwh: 3.1,
    batteryKwh: 17,
    gasPrice: 3.899,
    units: "uk",
    currency: "£",
    themeMode: "dark",
  };
  const out = sanitizePrefs(valid);
  for (const k of PERSIST_KEYS) {
    assert.ok(k in valid, `PERSIST_KEYS gained ${k}; give it a value here and a rule in storage.js`);
    assert.deepEqual(out[k], valid[k], k);
  }
});

test("sanitizePrefs does not mutate what it was given", () => {
  const raw = { carId: "honda-clarity", carOverrides: { "honda-clarity": { mpg: 42 } }, mpg: -5 };
  const copy = JSON.parse(JSON.stringify(raw));
  sanitizePrefs(raw);
  assert.deepEqual(raw, copy);
});

// --- round trip and persistence contract ---

test("a valid setup round trips through storage byte for byte", () => {
  // The case that matters most: sanitation must be invisible to everyone whose
  // store was never tampered with.
  const store = seed();
  const saved = {
    carId: "honda-clarity",
    linkedCar: "honda-clarity",
    customName: "Nellie",
    carOverrides: { "honda-clarity": { mpg: 42, miPerKwh: 3.1, batteryKwh: 17 } },
    mpg: 42,
    miPerKwh: 3.1,
    batteryKwh: 17,
    gasPrice: 3.899,
    units: "uk",
    currency: "£",
    themeMode: "dark",
  };
  savePrefs({ ...DEFAULT_PREFS, ...saved });
  const before = store.map.get(KEY);

  const out = loadPrefs();
  for (const [k, v] of Object.entries(saved)) assert.deepEqual(out[k], v, k);

  savePrefs(out);
  assert.equal(store.map.get(KEY), before, "a clean load must not rewrite a single byte");
});

test("savePrefs and loadPrefs round trip the stable fields", () => {
  savePrefs({
    ...DEFAULT_PREFS,
    carId: "honda-clarity",
    customName: "Nellie",
    mpg: 42,
    miPerKwh: 3.1,
    batteryKwh: 17,
    gasPrice: 3.899,
    units: "uk",
    currency: "£",
    themeMode: "dark",
    carOverrides: { "honda-clarity": { mpg: 42 } },
  });
  const out = loadPrefs();
  assert.equal(out.carId, "honda-clarity");
  assert.equal(out.customName, "Nellie");
  assert.equal(out.gasPrice, 3.899); // not rounded away
  assert.equal(out.units, "uk");
  assert.equal(out.currency, "£");
  assert.equal(out.themeMode, "dark");
  assert.deepEqual(out.carOverrides, { "honda-clarity": { mpg: 42 } });
});

test("savePrefs writes only the stable keys, not the per-stop ones", () => {
  const store = seed();
  savePrefs({ ...DEFAULT_PREFS, mpg: 25, yourRate: 0.32, sessionFee: 2.5, powerKw: 1.4, startPct: 40, targetPct: 80 });
  const saved = JSON.parse(store.map.get(KEY));
  assert.equal(saved.mpg, 25);
  assert.equal("yourRate" in saved, false);
  assert.equal("sessionFee" in saved, false);
  assert.equal("powerKw" in saved, false, "the speed belongs to one charger");
  assert.equal("startPct" in saved, false, "a state of charge belongs to one stop");
  assert.equal("targetPct" in saved, false);
  assert.equal(loadPrefs().yourRate, null); // comes back as the default, not 0.32
});

test("a store written by the previous release loads clean and self-cleans on the next save", () => {
  // The upgrade path, and it is a real population: the shipped build persisted
  // startPct and targetPct, so every store out there holds them. PERSIST_KEYS is
  // the whitelist in BOTH directions, which is what makes this a removal rather
  // than a migration - sanitizePrefs never looks the keys up, and savePrefs
  // rebuilds the stored object from the same list, so the stale pair is gone the
  // first time anything is saved. Nothing else may shift on the way through.
  const store = seed(
    JSON.stringify({
      carId: "honda-clarity",
      customName: "Nellie",
      carOverrides: { "honda-clarity": { mpg: 42, powerKw: 3.3 } },
      mpg: 42,
      miPerKwh: 3.1,
      batteryKwh: 17,
      gasPrice: 3.899,
      units: "uk",
      currency: "£",
      powerKw: 3.3,
      startPct: 90,
      targetPct: 20,
      themeMode: "dark",
    }),
  );

  const out = loadPrefs();
  assert.equal(out.startPct, 0, "the stored state of charge is not restored");
  assert.equal(out.targetPct, 100);
  assert.equal(out.powerKw, 6.6, "nor the stored speed, which is the charger's");
  // Everything the user legitimately saved is still exactly theirs.
  assert.equal(out.carId, "honda-clarity");
  assert.equal(out.customName, "Nellie");
  assert.equal(out.mpg, 42);
  assert.equal(out.miPerKwh, 3.1);
  assert.equal(out.batteryKwh, 17);
  assert.equal(out.gasPrice, 3.899);
  assert.equal(out.units, "uk");
  assert.equal(out.currency, "£");
  assert.equal(out.themeMode, "dark");
  assert.deepEqual(out.carOverrides, { "honda-clarity": { mpg: 42, powerKw: 3.3 } });

  savePrefs(out);
  const rewritten = JSON.parse(store.map.get(KEY));
  assert.equal("startPct" in rewritten, false, "the stale key is gone, no migration step needed");
  assert.equal("targetPct" in rewritten, false);
  assert.equal("powerKw" in rewritten, false);
  assert.deepEqual(Object.keys(rewritten).sort(), [...PERSIST_KEYS].sort());

  // And a second load is stable: what came back out is what goes back in.
  const again = loadPrefs();
  for (const k of PERSIST_KEYS) assert.deepEqual(again[k], out[k], k);
});

// --- nothing in here may throw: the app has to keep working without storage ---

test("loadPrefs returns defaults when nothing has been saved yet", () => {
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS);
});

test("a returned prefs object never shares carOverrides with the defaults", () => {
  // Saving a per-car edit assigns into prefs.carOverrides. If that's the object
  // living inside DEFAULT_PREFS, the edit leaks into every later "fresh" load
  // and "Reset everything" hands the user their old overrides straight back.
  const first = loadPrefs();
  first.carOverrides["honda-clarity"] = { mpg: 42 };

  assert.deepEqual(DEFAULT_PREFS.carOverrides, {});
  assert.deepEqual(loadPrefs().carOverrides, {});
  assert.deepEqual(defaultPrefs().carOverrides, {});

  const reset = defaultPrefs();
  reset.carOverrides.x = { mpg: 1 };
  assert.deepEqual(defaultPrefs().carOverrides, {});
  assert.deepEqual(DEFAULT_PREFS.carOverrides, {});
});

test("defaultPrefs shares no mutable value with DEFAULT_PREFS", () => {
  // The test above pins carOverrides, which is the only object in DEFAULT_PREFS
  // today. This pins the RULE instead, so adding a second nested value (the
  // saved-cars array is coming) without cloning it in the factory fails here
  // rather than silently reviving the shared-mutable bug.
  const a = defaultPrefs(),
    b = defaultPrefs();
  for (const [k, v] of Object.entries(DEFAULT_PREFS)) {
    if (v && typeof v === "object") {
      assert.notEqual(a[k], v, `${k} is shared with DEFAULT_PREFS`);
      assert.notEqual(a[k], b[k], `${k} is shared between calls`);
    }
  }
});

test("loadPrefs returns defaults on malformed or non-object stored values", () => {
  for (const raw of ["{not json", "null", "42", '"a string"', "[1,2,3]", "", "undefined"]) {
    seed(raw);
    const out = loadPrefs();
    assert.equal(out.carId, null, `carId for ${raw}`);
    assert.equal(out.units, "imperial", `units for ${raw}`);
    assert.equal(out.currency, "$", `currency for ${raw}`);
    assert.deepEqual(out.carOverrides, {}, `carOverrides for ${raw}`);
  }
});

test("loadPrefs returns defaults when localStorage is absent entirely", () => {
  delete globalThis.localStorage;
  assert.doesNotThrow(() => loadPrefs());
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS);
});

test("loadPrefs returns defaults when reading storage throws", () => {
  globalThis.localStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
  };
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS);
});

test("savePrefs swallows a quota error instead of breaking the render", () => {
  let attempts = 0;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      attempts++;
      const e = new Error("exceeded the quota");
      e.name = "QuotaExceededError";
      throw e;
    },
  };
  assert.doesNotThrow(() => savePrefs({ ...DEFAULT_PREFS, mpg: 25 }));
  assert.equal(attempts, 1); // it really did try, it just didn't propagate
});

test("savePrefs does not throw when localStorage is absent entirely", () => {
  delete globalThis.localStorage;
  assert.doesNotThrow(() => savePrefs({ ...DEFAULT_PREFS }));
});

// --- applyCarEdit: which fields a per-car edit is allowed to save ---

test("a car edit made while another field is blank keeps the saved value", () => {
  // The regression: the writer rebuilt the whole override from the live fields,
  // so clearing the MPG box to retype it wrote nothing, and the 25 the user had
  // already saved silently reverted to the dataset number on the next load.
  const carId = "outlander-phev-2023";
  let prefs = defaultPrefs();
  prefs = applyCarEdit(prefs, carId, { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 });
  prefs = applyCarEdit(prefs, carId, { mpg: NaN, miPerKwh: 2.4, batteryKwh: 20 });
  assert.deepEqual(prefs.carOverrides[carId], { mpg: 25, miPerKwh: 2.4, batteryKwh: 20 });
});

test("a car override never takes the outlet power from the live fields", () => {
  // powerKw is the OUTLET you're standing at, not a property of the car. Let a
  // car edit save it and a station's power lands in the car's own numbers,
  // where an older release reads it straight back as the car's ceiling. The
  // other live values (gas price, charger rate, session fee) aren't the car's
  // either, so the same rule keeps them out.
  const carId = "rav4-prime-2023";
  const prefs = applyCarEdit(
    defaultPrefs(),
    carId,
    liveModel({
      mpg: 38,
      miPerKwh: 2.6,
      batteryKwh: 18.1,
      powerKw: 3.3,
    }),
  );
  assert.deepEqual(prefs.carOverrides[carId], { mpg: 38, miPerKwh: 2.6, batteryKwh: 18.1 });
});

test("a car edit leaves an already-saved legacy powerKw untouched", () => {
  // The rollback contract: a powerKw already in the store is data nothing
  // reads, and this is the write that keeps it. Editing the car's MPG carries
  // the old value through unchanged - it must neither drop it nor refresh it
  // with whatever outlet the user happens to be standing at now.
  const carId = "volt-2018";
  const prefs = applyCarEdit(
    { ...defaultPrefs(), carOverrides: { [carId]: { mpg: 42, powerKw: 3.3 } } },
    carId,
    liveModel({ mpg: 45, miPerKwh: 2.9, batteryKwh: 18.4, powerKw: 6.6 }),
  );
  assert.equal(prefs.carOverrides[carId].powerKw, 3.3, "the outlet in hand must not overwrite it");
  assert.equal(prefs.carOverrides[carId].mpg, 45, "while the edit itself lands");
});

test("editing one car's numbers leaves every other car's alone", () => {
  const prefs = applyCarEdit({ ...defaultPrefs(), carOverrides: { "volt-2018": { mpg: 42 } } }, "clarity-2018", {
    mpg: 38,
    miPerKwh: 3.1,
    batteryKwh: 17,
  });
  assert.deepEqual(prefs.carOverrides["volt-2018"], { mpg: 42 });
  assert.equal(prefs.carOverrides["clarity-2018"].mpg, 38);
});

test("a number typed before any car is chosen saves no override", () => {
  assert.deepEqual(applyCarEdit(defaultPrefs(), null, { mpg: 42 }).carOverrides, {});
});

test("applyCarEdit does not mutate the prefs it was given", () => {
  const before = defaultPrefs();
  const after = applyCarEdit(before, "clarity-2018", { mpg: 42, miPerKwh: 3.1, batteryKwh: 17 });
  assert.deepEqual(before.carOverrides, {}, "the caller's prefs are untouched");
  assert.equal(after.carOverrides["clarity-2018"].mpg, 42);
});

test("a tampered car id cannot reach Object.prototype through a car edit", () => {
  // carId comes straight out of the store and is never sanitized on load, so
  // treat it as attacker-controlled. A computed key writes an own property
  // rather than moving the prototype, and safeOverrides drops the entry on the
  // way back in, so nothing dangerous survives the round trip.
  for (const carId of ["__proto__", "constructor", "prototype"]) {
    savePrefs(applyCarEdit(defaultPrefs(), carId, { mpg: 99 }));
    const back = loadPrefs().carOverrides;
    assert.deepEqual(Object.keys(back), [], `${carId} survived a reload`);
    assert.equal(Object.getPrototypeOf(back), Object.prototype, `${carId} moved the prototype`);
    assert.equal(Object.prototype.mpg, undefined, `${carId} polluted the prototype`);
    assert.equal({}.mpg, undefined, `${carId} reached a plain object`);
  }
});

// --- applyCarSelection: what picking a car fills in, and what it must not ---

test("picking a car uses its numbers, or the ones the user saved for it", () => {
  const fresh = applyCarSelection(defaultPrefs(), FAST_CAR);
  assert.equal(fresh.carId, "fast-phev");
  assert.equal(fresh.mpg, 38);
  assert.equal(fresh.batteryKwh, 18);

  const edited = applyCarSelection({ ...defaultPrefs(), carOverrides: { "fast-phev": { mpg: 34 } } }, FAST_CAR);
  assert.equal(edited.mpg, 34, "the number the user measured wins");
  assert.equal(edited.miPerKwh, 2.6, "the fields they never edited come from the dataset");
});

test("picking a car never moves the outlet power the user set", () => {
  // The ratchet: writing a car-capped power into prefs only ever lowers it, so
  // one 3.3 kW car left the field pinned at 3.3 for every car chosen after it,
  // on every outlet, until the user noticed and typed it back.
  let prefs = { ...defaultPrefs(), powerKw: 6.6 };
  prefs = applyCarSelection(prefs, SLOW_CAR);
  assert.equal(prefs.powerKw, 6.6, "the outlet is where you're standing, not what the car accepts");
  prefs = applyCarSelection(prefs, FAST_CAR);
  assert.equal(prefs.powerKw, 6.6, "so the next car isn't stuck at the last one's limit");
  // The cap is still enforced, just where the number is used.
  assert.equal(chargeDrawKw(6.6, SLOW_CAR), 3.3, "the slow car still only pulls 3.3");
});

test("applyCarSelection does not mutate the prefs it was given", () => {
  const before = { ...defaultPrefs(), mpg: 25, carOverrides: { "fast-phev": { mpg: 34 } } };
  const after = applyCarSelection(before, FAST_CAR);
  assert.equal(before.carId, null, "the caller's prefs are untouched");
  assert.equal(before.mpg, 25);
  assert.equal(after.mpg, 34);
});

// --- persistableFrom: exactly what a render pass writes to storage ---

test("a render pass saves the typed values and keeps the raw outlet power for the session", () => {
  const prefs = persistableFrom({ ...defaultPrefs(), carId: "rav4-prime-2023" }, liveModel({ powerKw: 7.2 }));
  assert.equal(prefs.powerKw, 7.2, "the outlet the user typed, never a car-capped value");
  savePrefs(prefs);
  const back = loadPrefs();
  assert.equal(back.powerKw, 6.6, "and, like the charger's rate, it is not saved");
  assert.equal(back.gasPrice, 3.899, "at full precision");
  assert.equal(back.carId, "rav4-prime-2023", "a render pass must not forget which car this is");
  assert.equal(back.yourRate, null, "and the per-stop values still don't persist");
  assert.equal(back.startPct, 0, "including where the battery was at this one stop");
  assert.equal(back.targetPct, 100);
});

test("a render pass still carries the live percentages in memory, where the sliders read them", () => {
  // The half of persistableFrom that is NOT about storage. Changing units or
  // currency re-runs writeDisplayValues, which rehydrates both sliders from
  // prefs, so dropping these from the fold would snap a user's 20/90 back to
  // 0/100 mid-session. Not persisted and not forgotten are different things.
  const prefs = persistableFrom(defaultPrefs(), liveModel());
  assert.equal(prefs.startPct, 20);
  assert.equal(prefs.targetPct, 90);
});

test("the outlet power survives a slow car, a render, and the next car", () => {
  // The whole ratchet loop the app actually runs: pick a car, render, pick
  // another. A cap applied anywhere on that path sticks for the session and
  // outlives the car that caused it.
  let prefs = applyCarSelection({ ...defaultPrefs(), powerKw: 6.6 }, SLOW_CAR);
  assert.equal(chargeDrawKw(prefs.powerKw, SLOW_CAR), 3.3, "the car is still capped where it matters");
  prefs = persistableFrom(prefs, liveModel({ powerKw: prefs.powerKw }));
  prefs = applyCarSelection(prefs, FAST_CAR);
  assert.equal(prefs.powerKw, 6.6, "a Level 2 outlet is not downgraded by one 3.3 kW car");
});

test("persistableFrom does not mutate the prefs it was given", () => {
  const before = { ...defaultPrefs(), powerKw: 6.6 };
  const after = persistableFrom(before, liveModel({ powerKw: 1.4 }));
  assert.equal(before.powerKw, 6.6, "the caller's prefs are untouched");
  assert.equal(after.powerKw, 1.4);
});

// --- The write side is a gate too -------------------------------------------

test("a number the store will not keep never becomes the session's setting", () => {
  const prefs = persistableFrom(
    defaultPrefs(),
    liveModel({
      gasPrice: 2e6,
      mpg: 1e-308,
      batteryKwh: 1e308,
    }),
  );
  assert.equal(prefs.gasPrice, DEFAULT_PREFS.gasPrice, "over the ceiling");
  assert.equal(prefs.mpg, DEFAULT_PREFS.mpg, "under the floor");
  assert.equal(prefs.batteryKwh, DEFAULT_PREFS.batteryKwh, "far over the ceiling");
});

test("what a render pass writes is exactly what the next load reads back", () => {
  // The property itself: anything the write side lets through must survive the
  // round trip, or the screen and the store describe different setups.
  for (const m of [
    liveModel(),
    liveModel({ gasPrice: 2e6, mpg: 1e-308, miPerKwh: 0, batteryKwh: 1e308 }),
    liveModel({ gasPrice: 0.05, yourRate: 0.05 }),
    liveModel({ gasPrice: 0.002, mpg: MIN_STORED_NUMBER, batteryKwh: MAX_STORED_NUMBER }),
    liveModel({ powerKw: 500 }),
  ]) {
    const written = persistableFrom(defaultPrefs(), m);
    savePrefs(written);
    const back = loadPrefs();
    for (const k of ["gasPrice", "mpg", "miPerKwh", "batteryKwh"]) {
      assert.equal(back[k], written[k], `${k} was accepted for the session and dropped on the next load`);
    }
  }
});

test("a small but real rate is not what the gate is for", () => {
  // A cheap off-peak tariff is 0.05, three decades clear of the floor.
  const prefs = persistableFrom(defaultPrefs(), liveModel({ gasPrice: 0.05, yourRate: 0.05 }));
  assert.equal(prefs.gasPrice, 0.05, "a small gas price was refused");
  assert.equal(prefs.yourRate, 0.05, "the volatile energy rate was touched");
  savePrefs(prefs);
  assert.equal(loadPrefs().gasPrice, 0.05, "and it did not survive the reload");
});

test("a blank field is left blank rather than answered with a default", () => {
  // A cleared field reads as NaN, and 6.6 is a real answer to the question the
  // user just wiped, so only a finite value is judged.
  const prefs = persistableFrom(defaultPrefs(), liveModel({ powerKw: NaN, gasPrice: NaN, mpg: NaN }));
  for (const k of ["powerKw", "gasPrice", "mpg"]) {
    assert.equal(Number.isFinite(prefs[k]), false, `${k} was filled in for the user`);
  }
  assert.notEqual(prefs.powerKw, DEFAULT_PREFS.powerKw, "an outlet the user cleared was answered with the default");
});

test("the values that legitimately hold zero are not put through a rule", () => {
  const prefs = persistableFrom(defaultPrefs(), liveModel({ sessionFee: 0, startPct: 0, yourRate: 0 }));
  assert.equal(prefs.sessionFee, 0);
  assert.equal(prefs.startPct, 0);
  assert.equal(prefs.yourRate, 0);
  assert.equal(prefs.targetPct, 90, "and the live percentages still reach the sliders");
});

// --- resetPrefs: "Reset everything" really has to reach everything ---

test("resetting forgets the stored setup", () => {
  savePrefs({ ...DEFAULT_PREFS, carId: "honda-clarity", mpg: 42, gasPrice: 3.899, powerKw: 3.3 });
  const out = resetPrefs();
  assert.equal(out.carId, null);
  assert.equal(out.mpg, null);
  assert.equal(out.gasPrice, null);
  assert.equal(out.powerKw, 6.6, "back to the default outlet");
  assert.equal(loadPrefs().carId, null, "and the store agrees, so a reload stays reset");
});

test("resetting twice never hands back the first session's car overrides", () => {
  // Reset has to build a genuinely fresh object. Spreading DEFAULT_PREFS shares
  // its carOverrides, so a caller writing into the prefs it was just handed is
  // writing into the defaults, and the next "Reset everything" gives the user
  // their old car straight back. The write below is in place on purpose: that's
  // what the app did before the overrides moved behind applyCarEdit, and it's
  // what the next caller to reach for prefs.carOverrides will do.
  const first = resetPrefs();
  first.carOverrides["honda-clarity"] = { mpg: 42 };
  savePrefs(first);
  assert.equal(loadPrefs().carOverrides["honda-clarity"].mpg, 42, "saved, as the app would");

  const second = resetPrefs();
  assert.deepEqual(second.carOverrides, {}, "a reset hands back a clean slate");
  assert.deepEqual(loadPrefs().carOverrides, {}, "and clears what was stored");
  assert.deepEqual(DEFAULT_PREFS.carOverrides, {}, "without ever writing into the defaults");
});

test("resetting still works when storage is unavailable", () => {
  delete globalThis.localStorage;
  let out;
  assert.doesNotThrow(() => {
    out = resetPrefs();
  });
  assert.equal(out.carId, null);
  assert.deepEqual(out.carOverrides, {});
});

// --- "New charger": the charger's prefs, and the stop's ---

// Every pref off its default: the half the user saved, and the half they typed
// at this stop.
function setupAtACharger() {
  return {
    ...defaultPrefs(),
    carId: "honda-clarity",
    linkedCar: "honda-clarity",
    customName: "Nellie",
    carOverrides: { "honda-clarity": { mpg: 42 } },
    mpg: 42,
    miPerKwh: 3.1,
    batteryKwh: 17,
    gasPrice: 3.899,
    units: "uk",
    currency: "£",
    powerKw: 3.3,
    themeMode: "dark",
    yourRate: 0.48,
    sessionFee: 1.5,
    minCost: 3.49,
    maxCost: 10.25,
    startPct: 20,
    targetPct: 90,
  };
}

// The charger state main.js keeps outside prefs, as a fresh page has it.
const NOTHING_ELSE = { rows: [], capTouched: false };

test("CHARGER_KEYS, STOP_KEYS and PERSIST_KEYS partition DEFAULT_PREFS", () => {
  // Every pref is kept by a reload, or cleared by one and New charger, or
  // cleared by a reload and kept by New charger. On no list, a key's fate is
  // nobody's decision. On two, it would be kept and cleared at once.
  const lists = { CHARGER_KEYS, STOP_KEYS, PERSIST_KEYS };
  for (const [a, as] of Object.entries(lists)) {
    for (const [b, bs] of Object.entries(lists)) {
      if (a < b)
        assert.deepEqual(
          as.filter((k) => bs.includes(k)),
          [],
          `on both ${a} and ${b}`,
        );
    }
  }
  assert.deepEqual(
    [...PERSIST_KEYS, ...CHARGER_KEYS, ...STOP_KEYS].sort(),
    Object.keys(DEFAULT_PREFS).sort(),
    "a pref is on no list, is listed twice, or is not a pref at all",
  );
});

test("the charger setup these tests use moves every pref off its default", () => {
  // Guard on the guard: a key left at its default below compares equal
  // whether or not New charger touched it.
  const p = setupAtACharger();
  for (const [k, d] of Object.entries(DEFAULT_PREFS)) assert.notDeepEqual(p[k], d, k);
});

test("a new charger leaves prefs where a reload would, battery levels aside", () => {
  const p = setupAtACharger();
  savePrefs(p);
  const reloaded = loadPrefs();
  const cleared = clearCharger(p);
  for (const k of STOP_KEYS) {
    assert.equal(cleared[k], p[k], `New charger reset ${k}`);
    assert.equal(reloaded[k], DEFAULT_PREFS[k], `a reload kept ${k}`);
  }
  for (const k of STOP_KEYS) {
    delete cleared[k];
    delete reloaded[k];
  }
  assert.deepEqual(cleared, reloaded);
});

test("a new charger writes nothing new to the store", () => {
  // Why it is undone rather than confirmed: nothing that was saved changes.
  const store = seed();
  const p = setupAtACharger();
  savePrefs(p);
  const before = store.map.get(KEY);
  savePrefs(clearCharger(p));
  assert.equal(store.map.get(KEY), before);
});

test("undoing a new charger brings back the charger and keeps what changed since", () => {
  const before = setupAtACharger();
  const edited = { ...clearCharger(before), gasPrice: 4.25, units: "metric", carId: "volt-2018", startPct: 55 };
  const back = restoreCharger(edited, before);
  for (const k of CHARGER_KEYS) assert.equal(back[k], before[k], `${k} did not come back`);
  assert.equal(back.gasPrice, 4.25, "the undo took back a gas price typed after the clear");
  assert.equal(back.units, "metric");
  assert.equal(back.carId, "volt-2018");
  assert.equal(back.startPct, 55, "the undo took back a battery level moved after the clear");
});

test("clearing and restoring the charger do not mutate what they were given", () => {
  const p = setupAtACharger();
  const copy = JSON.parse(JSON.stringify(p));
  const cleared = clearCharger(p);
  const back = restoreCharger(cleared, p);
  assert.deepEqual(p, copy, "the caller's prefs are untouched");
  assert.equal(cleared.yourRate, null, "and the clear still happened");
  assert.equal(back.yourRate, 0.48);
  assert.equal(DEFAULT_PREFS.yourRate, null, "without writing into the defaults");
});

test("a fresh charger card has nothing for New charger to clear", () => {
  assert.equal(hasChargerInput(defaultPrefs(), NOTHING_ELSE), false);
  // A cleared field reads back as NaN, not the null default: the same blank.
  assert.equal(hasChargerInput({ ...defaultPrefs(), yourRate: NaN }, NOTHING_ELSE), false);
  assert.equal(
    hasChargerInput({ ...defaultPrefs(), powerKw: 6.6 }, NOTHING_ELSE),
    false,
    "Level 2, where every charger starts",
  );
});

test("any one charger input is enough to offer New charger", () => {
  const one = [
    ["an energy rate", { yourRate: 0.3 }, {}],
    ["an energy rate of 0, which is still a rate", { yourRate: 0 }, {}],
    ["a service fee", { sessionFee: 1 }, {}],
    ["Level 1's speed", { powerKw: 1.4 }, {}],
    ["a typed 7.2 kW", { powerKw: 7.2 }, {}],
    ["a cleared speed, which New charger puts back at 6.6", { powerKw: NaN }, {}],
    ["a price in one editor row", {}, { rows: [NaN, 0.25] }],
    ["a 0 typed in an editor row, which is still a price", {}, { rows: [0, NaN] }],
    ["a dragged Charge for", {}, { capTouched: true }],
    ["a dragged Charge for over blank rows", {}, { rows: [NaN, NaN], capTouched: true }],
    ["a flat rate typed before Time of day, under its blank starter rows", { yourRate: 0.3 }, { rows: [NaN, NaN] }],
  ];
  for (const [what, prefs, rest] of one) {
    assert.equal(hasChargerInput({ ...defaultPrefs(), ...prefs }, { ...NOTHING_ELSE, ...rest }), true, what);
  }
});

test("a pricing mode and its blank rows never offer New charger", () => {
  // Baadal, 2026-10-05: "why does changing between flat, time of day, and by
  // duration give me the option to reset charger? I havent filled in anything
  // yet". Time of day and By duration each open on two rows with no price, and
  // Flat keeps them. main.js hands over only each row's price, rate or
  // percentage, so a start time or a tax name arrives here as the blank beside
  // it; assets.test.mjs runs that read.
  const blank = [
    ["Time of day's or By duration's two starter rows", [NaN, NaN]],
    ["both modes' starter rows, kept on Flat", [NaN, NaN, NaN, NaN]],
    ["a tax row with a name and no percentage", [NaN]],
    ["a starter row whose time moved, with no price", [NaN, NaN]],
  ];
  for (const [what, rows] of blank) {
    assert.equal(hasChargerInput(defaultPrefs(), { ...NOTHING_ELSE, rows }), false, what);
  }
});

test("the battery sliders alone never offer New charger, which keeps them", () => {
  // Offered for them, the pill would clear nothing a user can see.
  assert.equal(hasChargerInput({ ...defaultPrefs(), startPct: 20, targetPct: 80 }, NOTHING_ELSE), false);
});

test("after a new charger there is nothing left to clear, whatever else is set", () => {
  // The car, gas price, battery levels, units, currency and theme are not the
  // charger, so they never offer New charger, and it never offers itself twice.
  assert.equal(hasChargerInput(clearCharger(setupAtACharger()), NOTHING_ELSE), false);
});

test("the speed is the charger's: New charger puts it back at 6.6 and its undo brings it back", () => {
  // Baadal, 2026-10-05: "option B". Read off the list, not inferred from the
  // partition, which holds with the speed on any one of the three.
  assert.ok(CHARGER_KEYS.includes("powerKw"), "the speed is not on CHARGER_KEYS");
  const atLevel1 = { ...setupAtACharger(), powerKw: 1.4 };
  const cleared = clearCharger(atLevel1);
  assert.equal(cleared.powerKw, 6.6, "New charger left the last charger's Level 1");
  assert.equal(restoreCharger(cleared, atLevel1).powerKw, 1.4, "Undo did not bring back Level 1");
});

// A main.js cached from before the limit boxes reads no minCost or maxCost; a cleared charger must still read as empty.
test("a render without the limits leaves a cleared charger empty", () => {
  const { minCost, maxCost, ...oldInputs } = {
    ...clearCharger(setupAtACharger()),
    sessionFee: 0,
    yourRate: NaN,
    powerKw: 6.6,
  };
  assert.deepEqual([minCost, maxCost], [0, 0], "the setup should clear both limits before the render");
  const p = persistableFrom(clearCharger(setupAtACharger()), oldInputs);
  assert.deepEqual([p.minCost, p.maxCost], [0, 0], "a missing limit is none, not a value off the default");
  assert.equal(
    hasChargerInput(p, NOTHING_ELSE),
    false,
    "New charger's Undo would be dropped at once if the empty charger counted as input",
  );
});

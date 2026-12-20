import { test } from "node:test";
import assert from "node:assert/strict";
import {
  labels,
  economyForDisplay,
  economyToCanonical,
  efficiencyForDisplay,
  gasPriceForDisplay,
  gasPriceToCanonical,
  impMpgFromUsMpg,
  usMpgFromImpMpg,
  kmPerLFromMpg,
  mpgFromKmPerL,
  kmPerKwhFromMiPerKwh,
  miPerKwhFromKmPerKwh,
  efficiencyToCanonical,
  canonicalFromField,
  distanceText,
  batteryForDisplay,
  batteryToCanonical,
  batteryPairs,
  fixTypedBatteries,
  LITERS_PER_GALLON,
  KM_PER_MILE,
  IMP_PER_US_MPG,
} from "../js/units.js";
import { chargeCurve } from "../js/calc.js";
import { numText } from "../js/cardUi.js";

const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${a} ~= ${b}`);

test("imperial gallon is ~20% larger than US gallon", () => {
  approx(IMP_PER_US_MPG, 4.54609 / 3.785411784);
  assert.ok(IMP_PER_US_MPG > 1.2 && IMP_PER_US_MPG < 1.201);
});

test("UK shows imperial-gallon MPG (~20% higher number than US)", () => {
  approx(impMpgFromUsMpg(52), 52 * IMP_PER_US_MPG);
  // A 52 US-MPG car reads ~62.4 UK MPG.
  assert.ok(Math.abs(impMpgFromUsMpg(52) - 62.45) < 0.1);
  approx(usMpgFromImpMpg(impMpgFromUsMpg(52)), 52);
});

test("economy display/canonical is US-invariant and UK round-trips", () => {
  assert.equal(economyForDisplay(52, "imperial"), 52); // US unchanged
  approx(economyForDisplay(52, "uk"), 52 * IMP_PER_US_MPG);
  approx(economyToCanonical(economyForDisplay(52, "uk"), "uk"), 52);
  approx(economyToCanonical(economyForDisplay(4.52, "metric"), "metric"), 4.52);
});

test("UK prices fuel per liter, same as metric; US per gallon", () => {
  // $3.785411784 per US gallon == $1.00 per liter.
  approx(gasPriceForDisplay(LITERS_PER_GALLON, "uk"), 1);
  approx(gasPriceForDisplay(LITERS_PER_GALLON, "metric"), 1);
  assert.equal(gasPriceForDisplay(3.89, "imperial"), 3.89); // US unchanged
  // Round-trips back to canonical $/US-gallon.
  approx(gasPriceToCanonical(1, "uk"), LITERS_PER_GALLON);
  approx(gasPriceToCanonical(gasPriceForDisplay(3.89, "uk"), "uk"), 3.89);
});

test("EV efficiency stays mi/kWh for US and UK, converts only for metric", () => {
  assert.equal(efficiencyForDisplay(3.57, "imperial"), 3.57);
  assert.equal(efficiencyForDisplay(3.57, "uk"), 3.57); // UK uses mi/kWh
  assert.notEqual(efficiencyForDisplay(3.57, "metric"), 3.57);
});

test("labels: UK is miles + MPG + liter; metric is km + L/100km", () => {
  assert.deepEqual(labels("uk"), {
    fuelEconomy: "MPG",
    evEfficiency: "mi/kWh",
    gasVolume: "liter",
    distance: "mi",
  });
  assert.deepEqual(labels("imperial"), {
    fuelEconomy: "MPG",
    evEfficiency: "mi/kWh",
    gasVolume: "gallon",
    distance: "mi",
  });
  assert.equal(labels("metric").distance, "km");
});

test("kmL: economy is km/L (distance per litre) round-tripping US MPG", () => {
  // A 52 US-MPG car reads ~22.1 km/L.
  approx(kmPerLFromMpg(52), (52 * KM_PER_MILE) / LITERS_PER_GALLON);
  assert.ok(Math.abs(kmPerLFromMpg(52) - 22.1) < 0.1);
  approx(mpgFromKmPerL(kmPerLFromMpg(52)), 52);
  approx(economyForDisplay(52, "kmL"), kmPerLFromMpg(52));
  approx(economyToCanonical(economyForDisplay(52, "kmL"), "kmL"), 52);
});

test("kmL: EV efficiency is km/kWh (denpi), round-tripping mi/kWh", () => {
  // 3.57 mi/kWh -> ~5.746 km/kWh.
  approx(kmPerKwhFromMiPerKwh(3.57), 3.57 * KM_PER_MILE);
  assert.ok(Math.abs(kmPerKwhFromMiPerKwh(3.57) - 5.746) < 0.01);
  approx(miPerKwhFromKmPerKwh(kmPerKwhFromMiPerKwh(3.57)), 3.57);
  approx(efficiencyForDisplay(3.57, "kmL"), kmPerKwhFromMiPerKwh(3.57));
  approx(efficiencyToCanonical(efficiencyForDisplay(3.57, "kmL"), "kmL"), 3.57);
  assert.equal(efficiencyForDisplay(3.57, "imperial"), 3.57); // US unchanged
});

test("kmL prices fuel per liter, same as metric (not per gallon)", () => {
  approx(gasPriceForDisplay(LITERS_PER_GALLON, "kmL"), 1);
  approx(gasPriceForDisplay(3.89, "kmL"), gasPriceForDisplay(3.89, "metric"));
  approx(gasPriceToCanonical(gasPriceForDisplay(3.89, "kmL"), "kmL"), 3.89);
});

test("labels: kmL is km + km/L + km/kWh + liter", () => {
  assert.deepEqual(labels("kmL"), {
    fuelEconomy: "km/L",
    evEfficiency: "km/kWh",
    gasVolume: "liter",
    distance: "km",
  });
});

test("gasPriceForDisplay keeps an unset (non-finite) price non-finite in every unit", () => {
  // Regression: null / LITERS_PER_GALLON used to coerce to 0, showing "0.00"
  // in UK/metric/km-L for a price the user never entered.
  for (const sys of ["imperial", "uk", "metric", "kmL"]) {
    assert.ok(!Number.isFinite(gasPriceForDisplay(null, sys)), `null stays non-finite for ${sys}`);
    assert.ok(!Number.isFinite(gasPriceForDisplay(NaN, sys)), `NaN stays non-finite for ${sys}`);
    assert.ok(!Number.isFinite(gasPriceForDisplay(undefined, sys)), `undefined stays non-finite for ${sys}`);
  }
});

test("gasPriceForDisplay still converts a real finite price (including 0)", () => {
  // A finite 0 is a genuine price, not an unset field, so it converts normally.
  assert.equal(gasPriceForDisplay(0, "uk"), 0);
  assert.equal(gasPriceForDisplay(3.89, "imperial"), 3.89);
  approx(gasPriceForDisplay(LITERS_PER_GALLON, "uk"), 1);
  approx(gasPriceForDisplay(LITERS_PER_GALLON, "metric"), 1);
});

// --- Reading a display field back -------------------------------------------
//
// The app paints a canonical value rounded for display and reads the field back
// as canonical on every render. That pair is lossy across a unit change, so the
// rounded text must not be the only thing that remembers the number. The four
// systems below are the real cycle from the units picker.

const ALL_SYSTEMS = ["imperial", "uk", "metric", "kmL"];

// The app's own display rounding: 2 dp for economy and efficiency.
const show = (n) => String(Math.round(n * 100) / 100);

// One writeDisplayValues pass over the economy field.
const paintMpg = (value, system) => ({ text: show(economyForDisplay(value, system)), value });

test("a units round trip leaves the stored value exactly as the user typed it", () => {
  let system = "imperial";
  let stored = 42;
  let field = paintMpg(stored, system);

  // US -> UK -> L/100km -> km/L -> US, touching nothing. Each switch reads the
  // field back in the OLD system, then repaints in the new one.
  for (const next of ["uk", "metric", "kmL", "imperial"]) {
    stored = canonicalFromField(field.text, field, (t) => economyToCanonical(Number(t), system));
    system = next;
    field = paintMpg(stored, system);
  }

  assert.equal(stored, 42, "a units change is not a user edit");
  assert.equal(field.text, "42");
});

test("re-deriving from the painted text alone is what drifted", () => {
  // The teeth behind the test above: without the painted value, one US -> UK ->
  // US pass already moves a typed 42.
  const uk = show(economyForDisplay(42, "uk"));
  const back = economyToCanonical(Number(uk), "uk");
  assert.notEqual(back, 42);
  assert.ok(Math.abs(back - 42) < 0.01, `and it moves quietly: ${back}`);
});

test("efficiency survives the same round trip", () => {
  let system = "imperial";
  let stored = 3.45;
  let field = { text: show(efficiencyForDisplay(stored, system)), value: stored };

  for (const next of ["metric", "kmL", "imperial"]) {
    stored = canonicalFromField(field.text, field, (t) => efficiencyToCanonical(Number(t), system));
    system = next;
    field = { text: show(efficiencyForDisplay(stored, system)), value: stored };
  }

  assert.equal(stored, 3.45);
});

test("a typed value is converted, not taken from what was painted", () => {
  // Typing 5 in L/100km mode stores 47.0429166 US MPG, painted value or not.
  const field = paintMpg(42, "metric");
  const typed = canonicalFromField("5", field, (t) => economyToCanonical(Number(t), "metric"));
  approx(typed, 47.0429166);
});

test("an empty or unset field falls through to the conversion in every system", () => {
  // A blank field is "no value", and the app already reads that as non-finite.
  for (const system of ALL_SYSTEMS) {
    const blank = { text: "", value: null };
    const got = canonicalFromField("", blank, (t) => economyToCanonical(Number(t) || NaN, system));
    assert.ok(!Number.isFinite(got), `blank stays unset in ${system}`);
  }
  assert.equal(
    canonicalFromField("7", undefined, (t) => Number(t)),
    7,
    "no painted record at all",
  );
});

// --- The battery box: usable size on screen, charger energy underneath -------

// One writeDisplayValues pass over the battery field, then the full charge the
// math bills for whatever the field holds afterwards.
const paintBattery = (stored) => ({ text: show(batteryForDisplay(stored)), value: stored });
const fullChargeKwh = (field, shown) =>
  chargeCurve({
    batteryKwh: canonicalFromField(shown, field, (t) => batteryToCanonical(Number(t))),
    startPct: 0,
    targetPct: 100,
    powerKw: 100,
  }).kwhFromCharger;

// A RAV4 from the list shows its usable size in the box, and leaving it alone still bills the EPA's 15.1 kWh.
test("a listed car shows its usable battery size without changing the bill", () => {
  const field = paintBattery(15.1);
  assert.equal(field.text, "13.29", "the box should show the battery size an owner recognises, not the charger's 15.1");
  approx(fullChargeKwh(field, field.text), 15.1);
});

// Someone who types their own battery size gets the charging loss added on top, as the app did before the fix.
test("a typed battery size is billed with charging losses on top", () => {
  const field = paintBattery(15.1);
  const billed = fullChargeKwh(field, "13.3");
  assert.ok(
    Math.abs(billed - 13.3 / 0.88) < 1e-9,
    `a typed 13.3 kWh battery should take about 15.11 kWh from the charger, got ${billed}`,
  );
});

// A battery size someone typed must read back exactly as typed after a reload, not as a rounded neighbour.
test("a typed battery size comes back as typed", () => {
  for (const typed of ["13.3", "8.8", "17.25", "62"]) {
    const stored = batteryToCanonical(Number(typed));
    assert.equal(paintBattery(stored).text, typed, `typing ${typed} and reloading should show ${typed} again`);
  }
});

// An empty battery box means "no battery size", so it must stay empty instead of becoming 0.
test("an empty battery box stays empty", () => {
  assert.equal(numText(batteryForDisplay(null), 2), "", "an unset battery should paint as a blank box, not 0");
  assert.ok(Number.isNaN(batteryToCanonical(NaN)), "a blank box should read back as unset, not 0");
});

// --- The one-time fix for battery sizes typed before the box converted ------

const RAV4_ROW = { id: "rav4", batteryKwh: 15.1 };
const rowOf = (id) => (id === RAV4_ROW.id ? RAV4_ROW : null);
const CUSTOM = "__custom__";

// What an old build left behind: a RAV4 picked from the list with an edited
// battery, a custom car on screen, and saved cars both edited and untouched.
const oldPrefs = () => ({
  carId: CUSTOM,
  mpg: 40,
  miPerKwh: 3,
  batteryKwh: 12,
  carOverrides: {
    rav4: { mpg: 41, miPerKwh: 2.78, batteryKwh: 13.3 },
    [CUSTOM]: { mpg: 40, miPerKwh: 3, batteryKwh: 12 },
  },
});
const oldCars = () => ({
  v: 1,
  activeId: null,
  cars: [
    { id: "a1", carId: CUSTOM, label: "", name: "Mine", batteryKwh: 12 },
    { id: "a2", carId: "rav4", label: "RAV4", name: "", batteryKwh: 15.1 },
    { id: "a3", carId: "rav4", label: "RAV4", name: "Spare" },
  ],
});

// Someone who typed 12 before the update still sees 12 in the box, and is now billed for 12 plus the charging loss.
test("a battery size typed before the update keeps showing as typed", () => {
  const arrived = batteryPairs(oldPrefs(), oldCars());
  const { prefs, cars, prefsChanged, carsChanged } = fixTypedBatteries(oldPrefs(), oldCars(), arrived, rowOf);
  assert.ok(prefsChanged && carsChanged, "there were typed sizes to fix in both stores");
  assert.equal(
    paintBattery(prefs.batteryKwh).text,
    "12",
    "the custom car on screen should still show the 12 its owner typed",
  );
  assert.equal(paintBattery(prefs.carOverrides[CUSTOM].batteryKwh).text, "12", "its saved override should show 12 too");
  assert.equal(
    paintBattery(cars.cars[0].batteryKwh).text,
    "12",
    "the saved custom car should show 12 when switched to",
  );
  assert.equal(
    paintBattery(prefs.carOverrides.rav4.batteryKwh).text,
    "13.3",
    "an edited RAV4 battery should still show the 13.3 that was typed",
  );
  approx(fullChargeKwh(paintBattery(prefs.batteryKwh), "12"), 12 / 0.88);
});

// A number from the car list already includes the loss, so the fix must leave every copy of it alone.
test("list numbers are left alone", () => {
  const arrived = batteryPairs(oldPrefs(), oldCars());
  const { cars } = fixTypedBatteries(oldPrefs(), oldCars(), arrived, rowOf);
  assert.equal(cars.cars[1].batteryKwh, 15.1, "a saved RAV4 holding the list's 15.1 must keep billing 15.1");
  assert.equal(
    "batteryKwh" in cars.cars[2],
    false,
    "a saved car with no number of its own must keep inheriting the list's",
  );
});

// A battery size typed after the update already went through the new conversion, so the fix must never add the loss to it again.
test("a number typed after the update is never fixed", () => {
  const arrived = batteryPairs(oldPrefs(), oldCars());
  const typedLater = batteryToCanonical(12);
  const later = {
    ...oldPrefs(),
    batteryKwh: typedLater,
    carOverrides: { [CUSTOM]: { mpg: 40, miPerKwh: 3, batteryKwh: typedLater } },
  };
  const { prefs } = fixTypedBatteries(later, { v: 1, activeId: null, cars: [] }, arrived, rowOf);
  assert.equal(
    prefs.batteryKwh,
    typedLater,
    "a size typed on the new build is already right and must stay exactly as stored",
  );
  assert.equal(paintBattery(prefs.batteryKwh).text, "12", "and the box should still show the 12 that was typed");
});

// Nothing saved, or only list numbers, means there is nothing to fix and nothing should change.
test("a fresh install or an untouched list car changes nothing", () => {
  const fresh = { carId: null, mpg: null, miPerKwh: null, batteryKwh: null, carOverrides: {} };
  assert.deepEqual(
    batteryPairs(fresh, { v: 1, activeId: null, cars: [] }),
    [],
    "a fresh install has no battery numbers to note",
  );
  const listOnly = { carId: "rav4", mpg: 38, miPerKwh: 2.78, batteryKwh: 15.1, carOverrides: {} };
  const result = fixTypedBatteries(listOnly, { v: 1, activeId: null, cars: [] }, batteryPairs(listOnly, null), rowOf);
  assert.ok(
    !result.prefsChanged && !result.carsChanged,
    "an untouched list car has nothing typed to fix, so nothing is rewritten",
  );
  assert.equal(result.prefs.batteryKwh, 15.1, "and its number stays the list's");
});

// Adjust details works before any car is picked, so a battery size typed there on the old build must keep showing as typed too.
test("a battery size typed with no car picked is fixed too", () => {
  const noCar = { carId: null, mpg: 40, miPerKwh: 3, batteryKwh: 12, carOverrides: {} };
  const { prefs } = fixTypedBatteries(noCar, null, batteryPairs(noCar, null), rowOf);
  assert.equal(paintBattery(prefs.batteryKwh).text, "12", "the 12 typed with no car picked should still show 12");
});

// A US driver reads short distances in feet and longer ones in miles, the way US maps show them.
test("distances read in feet, then miles, for the systems that drive in miles", () => {
  assert.equal(distanceText(0.04, "imperial"), "150 ft", "40 m should read as feet, rounded to 50 ft");
  assert.equal(distanceText(0.06, "imperial"), "200 ft", "60 m should read as 200 ft");
  assert.equal(distanceText(0.15, "imperial"), "500 ft", "just under a tenth of a mile should still read as feet");
  assert.equal(distanceText(0.65, "imperial"), "0.4 mi", "650 m should read as tenths of a mile");
  assert.equal(distanceText(8, "uk"), "5 mi", "the UK drives in miles too");
});

// Metric drivers keep meters, then kilometers.
test("distances read in meters, then kilometers, for metric systems", () => {
  assert.equal(distanceText(0.064, "metric"), "60 m", "short distances should round to 10 m");
  assert.equal(distanceText(0.65, "kmL"), "650 m", "km/L drivers use meters too");
  assert.equal(distanceText(1.234, "metric"), "1.2 km", "a kilometer or more should read in tenths of a km");
  assert.equal(
    distanceText(0.997, "metric"),
    "1 km",
    "a distance that rounds to 1000 m should read as 1 km, not 1000 m",
  );
});

// A charger right next to you is still some way off, and a missing distance shows nothing.
test("a tiny distance never reads as zero, and a missing one reads as nothing", () => {
  assert.equal(
    distanceText(0, "imperial"),
    "50 ft",
    "standing at the charger should read as the smallest step, not 0 ft",
  );
  assert.equal(distanceText(0.001, "metric"), "10 m", "a meter away should read as the smallest step, not 0 m");
  assert.equal(distanceText(null, "metric"), "", "a charger without a known spot should show no distance");
  assert.equal(distanceText(NaN, "imperial"), "", "a broken distance should show nothing rather than NaN");
});

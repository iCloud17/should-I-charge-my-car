// units.js - convert AT THE EDGES, compute in canonical units.
// Canonical: distance = miles, energy = kWh, volume = gallons,
// fuel economy = MPG, EV efficiency = mi/kWh, gas price = $/gallon.

export const LITERS_PER_GALLON = 3.785411784; // US gallon
export const LITERS_PER_IMP_GALLON = 4.54609; // UK imperial gallon
export const KM_PER_MILE = 1.609344;
// Canonical fuel economy is US MPG. The imperial gallon is larger, so the same
// car reads ~20% more miles per (imperial) gallon: mpg_imp = mpg_us * this.
export const IMP_PER_US_MPG = LITERS_PER_IMP_GALLON / LITERS_PER_GALLON;

// --- Fuel economy -----------------------------------------------------------
// US input: MPG (canonical). Metric input: L/100km. UK input: MPG (imperial).
export function mpgFromL100km(l100km) {
  return l100km > 0 ? 235.214583 / l100km : NaN;
}
export function l100kmFromMpg(mpg) {
  return mpg > 0 ? 235.214583 / mpg : NaN;
}
// UK imperial-gallon MPG <-> canonical US MPG.
export function impMpgFromUsMpg(mpgUs) {
  return mpgUs > 0 ? mpgUs * IMP_PER_US_MPG : NaN;
}
export function usMpgFromImpMpg(mpgImp) {
  return mpgImp > 0 ? mpgImp / IMP_PER_US_MPG : NaN;
}
// km/L (distance per litre) <-> canonical US MPG. Used by India / Japan / Korea.
export function kmPerLFromMpg(mpgUs) {
  return mpgUs > 0 ? (mpgUs * KM_PER_MILE) / LITERS_PER_GALLON : NaN;
}
export function mpgFromKmPerL(kmPerL) {
  return kmPerL > 0 ? (kmPerL * LITERS_PER_GALLON) / KM_PER_MILE : NaN;
}

// --- EV efficiency ----------------------------------------------------------
// Imperial input: mi/kWh (canonical). Metric input: kWh/100km.
export function miPerKwhFromKwh100km(kwh100km) {
  return kwh100km > 0 ? 62.137119 / kwh100km : NaN;
}
export function kwh100kmFromMiPerKwh(miPerKwh) {
  return miPerKwh > 0 ? 62.137119 / miPerKwh : NaN;
}
// km/kWh (distance per kWh) <-> canonical mi/kWh. Japan's denpi is km/kWh; it
// pairs with km/L's distance-per-unit framing.
export function kmPerKwhFromMiPerKwh(mi) {
  return mi > 0 ? mi * KM_PER_MILE : NaN;
}
export function miPerKwhFromKmPerKwh(km) {
  return km > 0 ? km / KM_PER_MILE : NaN;
}

// --- Gas price --------------------------------------------------------------
// Imperial input: price per gallon (canonical). Metric input: price per liter.
export function perGallonFromPerLiter(perLiter) {
  return perLiter * LITERS_PER_GALLON;
}
export function perLiterFromPerGallon(perGallon) {
  return perGallon / LITERS_PER_GALLON;
}

// --- Distance ---------------------------------------------------------------
export function milesFromKm(km) {
  return km / KM_PER_MILE;
}
export function kmFromMiles(mi) {
  return mi * KM_PER_MILE;
}
// A distance to read, such as how far a charger is: feet then miles where the
// system drives in miles, meters then km otherwise. Short ones round to 50 ft
// or 10 m, as fine as a phone's location gets, and never read as zero.
export function distanceText(km, system) {
  if (!Number.isFinite(km) || km < 0) return "";
  if (labels(system).distance === "mi") {
    const ft = Math.max(50, Math.round((km * 1000) / 0.3048 / 50) * 50);
    return ft < 528 ? `${ft} ft` : `${Math.round(milesFromKm(km) * 10) / 10} mi`;
  }
  const m = Math.max(10, Math.round(km * 100) * 10);
  return m < 1000 ? `${m} m` : `${Math.round(km * 10) / 10} km`;
}

// Unit labels for the current system.
export function labels(system) {
  if (system === "metric") {
    return { fuelEconomy: "L/100km", evEfficiency: "kWh/100km", gasVolume: "liter", distance: "km" };
  }
  if (system === "kmL") {
    // India / Japan / Korea: km per litre, and km/kWh (denpi) for EV efficiency.
    return { fuelEconomy: "km/L", evEfficiency: "km/kWh", gasVolume: "liter", distance: "km" };
  }
  if (system === "uk") {
    // UK rates economy in imperial-gallon MPG but buys fuel by the litre.
    return { fuelEconomy: "MPG", evEfficiency: "mi/kWh", gasVolume: "liter", distance: "mi" };
  }
  return { fuelEconomy: "MPG", evEfficiency: "mi/kWh", gasVolume: "gallon", distance: "mi" };
}

// Convert a canonical car record's fuel-economy / efficiency values into the
// numbers to SHOW in the current unit system's input fields.
export function economyForDisplay(mpg, system) {
  if (system === "metric") return l100kmFromMpg(mpg);
  if (system === "kmL") return kmPerLFromMpg(mpg);
  if (system === "uk") return impMpgFromUsMpg(mpg);
  return mpg;
}
export function efficiencyForDisplay(miPerKwh, system) {
  if (system === "metric") return kwh100kmFromMiPerKwh(miPerKwh);
  if (system === "kmL") return kmPerKwhFromMiPerKwh(miPerKwh);
  return miPerKwh;
}

// Convert user-entered display values back to canonical for the math.
export function economyToCanonical(value, system) {
  if (system === "metric") return mpgFromL100km(value);
  if (system === "kmL") return mpgFromKmPerL(value);
  if (system === "uk") return usMpgFromImpMpg(value);
  return value;
}
export function efficiencyToCanonical(value, system) {
  if (system === "metric") return miPerKwhFromKwh100km(value);
  if (system === "kmL") return miPerKwhFromKmPerKwh(value);
  return value;
}
// UK and metric both price fuel per liter; only US (imperial) prices per gallon.
export function gasPriceToCanonical(value, system) {
  return system === "imperial" ? value : perGallonFromPerLiter(value);
}
export function gasPriceForDisplay(perGallon, system) {
  // Preserve a non-finite (unset) price so it renders blank, not a divided-down 0.
  if (!Number.isFinite(perGallon)) return perGallon;
  return system === "imperial" ? perGallon : perLiterFromPerGallon(perGallon);
}

// The battery box shows the car's usable battery size, the number owners know.
// Underneath, every stored number, the car list and calc.js keep what a
// charger delivers for a full charge (the list builds it from EPA figures
// measured at the wall), so only the box converts. About 12% is lost as heat
// on the way in, so the battery keeps 0.88 of what the charger delivers.
export const CHARGE_EFFICIENCY = 0.88;
export function batteryForDisplay(chargerKwh) {
  if (!Number.isFinite(chargerKwh)) return chargerKwh;
  return chargerKwh * CHARGE_EFFICIENCY;
}
export function batteryToCanonical(batteryKwh) {
  if (!Number.isFinite(batteryKwh)) return batteryKwh;
  return batteryKwh / CHARGE_EFFICIENCY;
}

// --- One-time fix for battery sizes typed before the box converted ----------
//
// Before December 2026 the app stored what the box showed: a list car's
// number (already what a charger delivers) or a battery size someone typed
// (not). Now every stored number means what a charger delivers, so each
// battery size typed back then needs the loss added, once. The box then shows
// exactly what was typed, and nobody has to do anything.
//
// It runs against the numbers saved when this build arrived, never against
// whatever is saved now. Checking "same as the list?" on every load instead
// would break the next time the car list changes: a saved copy of an old list
// number would stop matching and get the loss added on top of the one it
// already has.

// "" stands in for "no car picked": Adjust details works on that screen too,
// so a battery size can be saved there with no carId.
const isPair = (p) => Array.isArray(p) && typeof p[0] === "string" && Number.isFinite(p[1]) && p[1] > 0;

// The same number on the same car. Stored numbers come back bit for bit, so
// this only has to absorb float noise.
const samePair = (a, b) => a[0] === b[0] && Math.abs(a[1] - b[1]) < 1e-9;

// Every battery number saved anywhere, as [carId, kWh] pairs: the per-model
// overrides, the on-screen mirror, and every saved car.
export function batteryPairs(prefs, carsState) {
  const overrides = prefs?.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  const saved = Array.isArray(carsState?.cars) ? carsState.cars : [];
  const out = [];
  for (const pair of [
    ...Object.entries(overrides).map(([carId, ov]) => [carId, ov?.batteryKwh]),
    [prefs?.carId || "", prefs?.batteryKwh],
    ...saved.map((car) => [car?.carId, car?.batteryKwh]),
  ]) {
    if (isPair(pair) && !out.some((p) => samePair(p, pair))) out.push(pair);
  }
  return out;
}

// A list number sits within 0.01 kWh of its car's row (the list has one
// decimal). Anything else was typed: a custom car, a car the list has since
// dropped, or a number that differs from the row.
const wasTyped = ([carId, kwh], getCar) => {
  const row = getCar(carId);
  return !(row && row.batteryKwh > 0 && Math.abs(kwh - row.batteryKwh) <= 0.01);
};

// Adds the loss to every saved copy of a typed number noted on arrival. Only
// exact copies change, so a number typed after the update, which already went
// through batteryToCanonical, is never touched. Pure: returns new prefs and
// saved-cars state, and which of the two changed.
export function fixTypedBatteries(prefs, carsState, arrived, getCar) {
  const typed = (Array.isArray(arrived) ? arrived : []).filter((p) => isPair(p) && wasTyped(p, getCar));
  let hit = false;
  const fix = (carId, kwh) => {
    if (!typed.some((p) => isPair([carId, kwh]) && samePair(p, [carId, kwh]))) return kwh;
    hit = true;
    return batteryToCanonical(kwh);
  };

  const overrides = prefs?.carOverrides && typeof prefs.carOverrides === "object" ? prefs.carOverrides : {};
  const nextOverrides = {};
  for (const [carId, ov] of Object.entries(overrides)) {
    nextOverrides[carId] =
      ov && typeof ov === "object" && "batteryKwh" in ov ? { ...ov, batteryKwh: fix(carId, ov.batteryKwh) } : ov;
  }
  const nextPrefs = { ...prefs, carOverrides: nextOverrides, batteryKwh: fix(prefs?.carId || "", prefs?.batteryKwh) };
  const prefsChanged = hit;

  hit = false;
  const saved = Array.isArray(carsState?.cars) ? carsState.cars : [];
  const nextCars = {
    ...carsState,
    cars: saved.map((car) =>
      "batteryKwh" in (car || {}) ? { ...car, batteryKwh: fix(car.carId, car.batteryKwh) } : car,
    ),
  };
  return { prefs: nextPrefs, cars: nextCars, prefsChanged, carsChanged: hit };
}

// --- Reading a display field back -------------------------------------------
// The canonical value behind a field, given `painted` ({ text, value }) as it
// was last written. A field still holding exactly that text has not been
// edited, so the value that produced it is handed back rather than re-derived
// from a rounded string: a units change is not a user edit.
export function canonicalFromField(shown, painted, convert) {
  if (painted && Number.isFinite(painted.value) && shown === painted.text) return painted.value;
  return convert(shown);
}

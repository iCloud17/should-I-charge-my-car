// cars.js - load the bundled PHEV dataset and expose lookup helpers.

import { track } from "./analytics.js";

let cars = [];

export async function loadCars() {
  try {
    const res = await fetch("data/phevs.json", { cache: "no-cache" });
    const json = await res.json();
    const list = Array.isArray(json.cars) ? json.cars : [];
    // Make, model, then newest year. Case-insensitive: the EPA spells one model
    // "Plug-in" in some years and "Plug-In" in others.
    const byName = (x, y) => x.localeCompare(y, undefined, { sensitivity: "accent" });
    list.sort((a, b) => byName(a.make, b.make) || byName(a.model, b.model) || b.year - a.year);
    cars = list;
  } catch {
    // An alarm: the picker still takes a car's own numbers, but lists none.
    track("error-cars-list");
    cars = [];
  }
  return cars;
}

export function getCars() {
  return cars;
}

export function getCar(id) {
  return cars.find((c) => c.id === id) || null;
}

export function carLabel(car) {
  return `${car.year} ${car.make} ${car.model}`;
}

// Longest "year make model" label length, used to cap the search field.
export function maxLabelLength() {
  let max = 0;
  for (const c of cars) {
    const n = carLabel(c).length;
    if (n > max) max = n;
  }
  return max;
}

// --- Charge power: what the car accepts vs what the outlet supplies ---

// The car's onboard-charger max, else no limit. Car only: reading the legacy
// per-car prefs powerKw here would turn one outlet into a permanent cap.
export function carCeilingKw(car) {
  if (car && Number.isFinite(car.chargeKw)) return car.chargeKw;
  return Infinity;
}

// The outlet ceiling: three-phase 400 V / 32 A Type 2, above J1772's 19.2 kW.
// The common top, not an absolute one (rare 63 A outlets reach 43 kW): a
// higher field value is priced at 22. A fact about the outlet, never the car.
export const MAX_OUTLET_KW = 22;

// Derive at the point of use and never store it: a stored cap only ratchets
// down, pinning every later car to one slow car. Bounded here, not in the
// field, so typing is never rewritten; this is a custom car's only bound.
export function chargeDrawKw(outletKw, car) {
  return Math.min(outletKw, MAX_OUTLET_KW, carCeilingKw(car));
}

// Compares raw outlet figures with no car cap: a preset names the outlet, so
// Level 2 stays lit on a 1.7 kW car. Capping here would light nothing for most
// cars at the 6.6 default; chargeDrawKw applies the cap in the estimate.
export function presetMatchesKw(fieldKw, presetKw) {
  return Number.isFinite(fieldKw) && Number.isFinite(presetKw) && Math.abs(presetKw - fieldKw) < 0.05;
}

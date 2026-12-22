// chargeResult.js prices one charge from plain values, for the calculator and
// the charger map alike. These run it, so the rules that used to be held by
// source guards over render() are now held by what it returns.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chargeResult } from "../js/chargeResult.js";

const EVENING = 20 * 60;
// 40 mpg, 3 mi/kWh, gas $4: break-even $0.30/kWh.
const car = { gasPrice: 4, mpg: 40, miPerKwh: 3, batteryKwh: 10, startPct: 0, targetPct: 100 };
const flatAt = (yourRate) => ({ ...car, yourRate, sessionFee: 0, minCost: 0, maxCost: 0 });
const run = (over) =>
  chargeResult({
    m: flatAt(0.2),
    cur: "$",
    units: "imperial",
    rateMode: "flat",
    drawKw: 6.6,
    carChosen: true,
    nowMin: EVENING,
    ...over,
  });
const SCHEDULE = [
  { start: 0, rate: 0.25 },
  { start: 16 * 60, rate: 0.45 },
];
const TIERS = [
  { start: 0, rate: 0.2 },
  { start: 60, rate: 0.4 },
];
// Free for two hours, then $5/hr: on a slow 18 kWh charge, stopping at two hours is the best value.
const HOURLY = [{ start: 120, perHour: 5 }];
const SLOW = { m: { ...flatAt(0.2), batteryKwh: 18 }, drawKw: 3.3 };

// Only the checked pricing mode prices: Time of day and By duration ignore the Flat price left in Energy rate.
test("a charge is priced by the checked mode alone", () => {
  const m = flatAt(0.3);
  const flat = run({ m, schedule: SCHEDULE, durTiers: TIERS });
  assert.ok(Math.abs(flat.session.effectivePerKwh - 0.3) < 1e-9, "Flat should bill the Energy rate");
  const tod = run({ m, rateMode: "tod", schedule: SCHEDULE, durTiers: TIERS });
  assert.ok(Math.abs(tod.session.effectivePerKwh - 0.45) < 0.01, "Time of day should bill the evening rate");
  const dur = run({ m, rateMode: "dur", schedule: SCHEDULE, durTiers: TIERS });
  assert.ok(dur.session.effectivePerKwh > 0.2, "By duration should bill its tiers, not the Flat price");
  for (const rateMode of ["tod", "dur"]) {
    const empty = run({ m, rateMode, schedule: [], durTiers: [] });
    assert.equal(empty.hasRate, false, `${rateMode} with no priced row must ask for its rates, not use the Flat price`);
  }
});

// With no battery size there is no charge to integrate, so the mode's own rate (plus tax) is judged.
test("with no battery size, the mode's own rate is judged, not the hidden Flat price", () => {
  const got = run({ m: { ...flatAt(0.3), batteryKwh: NaN }, rateMode: "tod", schedule: SCHEDULE, taxRate: 0.1 });
  assert.ok(Math.abs(got.effective - 0.45 * 1.1) < 1e-9, "an unsized charge should be judged at 0.45 plus 10% tax");
});

// Outside Flat the card quotes the effective rate; "You pay" would show the Flat price left in Energy rate.
test("outside Flat the card shows the effective rate, never the hidden Flat price", () => {
  const got = run({ m: flatAt(0.3), rateMode: "tod", schedule: SCHEDULE });
  const text = JSON.stringify(got.view);
  assert.doesNotMatch(text, /You pay \$0\.30/, "the Flat price hidden in Energy rate must not be quoted");
  assert.match(text, /Effective \$/, "the card should quote the effective rate");
});

// A minimum, maximum or listed price left out of the total makes any "stop here" advice unsafe.
test("no stop-early advice while a limit or a missing price is known", () => {
  const plain = run({ ...SLOW, timeTiers: HOURLY });
  assert.ok(plain.tip, "an hourly fee should offer a best-value stop, or the checks below prove nothing");
  assert.equal(
    run({ ...SLOW, timeTiers: HOURLY, m: { ...SLOW.m, minCost: 3 } }).tip,
    null,
    "a minimum must turn the tip off",
  );
  const missing = [{ component: "parking", label: "Parking" }];
  assert.equal(
    run({ ...SLOW, timeTiers: HOURLY, missingOpen: missing }).tip,
    null,
    "a missing price must turn the tip off",
  );
});

// A Charge briefly card prices the full charge; only a dragged "Charge for" slider shortens it.
test("the session is the full charge until a stop is chosen", () => {
  const full = run({ ...SLOW, timeTiers: HOURLY });
  assert.equal(full.session, full.full, "with no stop chosen the card must price the full charge");
  const stopped = run({ ...SLOW, timeTiers: HOURLY, capMin: 45 });
  assert.ok(Math.abs(stopped.session.minutes - 45) < 1, "a chosen stop should size the session");
  const flat = run({ capMin: 45 });
  assert.equal(
    flat.session,
    flat.full,
    "with no time-based price a stop changes nothing, so the full charge is priced",
  );
});

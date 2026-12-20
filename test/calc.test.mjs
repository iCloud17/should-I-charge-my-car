// calc.test.mjs - assertions for the pure math core.
// Run with:  node --test
// No framework, no dependencies (uses the built-in node:test runner).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  breakevenKwhPrice,
  powerAtSoc,
  verdict,
  rateAtTime,
  cheapestPeriod,
  rateAtElapsed,
  timeFeeCost,
  chargeCurve,
} from "../js/calc.js";

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test("breakevenKwhPrice = gasPrice * miPerKwh / mpg", () => {
  assert.ok(near(breakevenKwhPrice({ gasPrice: 4, mpg: 40, miPerKwh: 2.5 }), 0.25));
  assert.ok(near(breakevenKwhPrice({ gasPrice: 3.89, mpg: 38, miPerKwh: 2.5 }), (3.89 * 2.5) / 38));
});

test("breakevenKwhPrice rejects invalid inputs", () => {
  assert.ok(Number.isNaN(breakevenKwhPrice({ gasPrice: 4, mpg: 0, miPerKwh: 2.5 })));
  assert.ok(Number.isNaN(breakevenKwhPrice({ gasPrice: 4, mpg: 40, miPerKwh: 0 })));
  assert.ok(Number.isNaN(breakevenKwhPrice({ gasPrice: -1, mpg: 40, miPerKwh: 2.5 })));
});

test("powerAtSoc: flat below the knee, tapers above it", () => {
  assert.equal(powerAtSoc(50, 6.6), 6.6); // well below knee
  assert.equal(powerAtSoc(92.5, 6.6), 6.6); // exactly at the knee
  assert.ok(near(powerAtSoc(100, 6.6), 6.6 * 0.25)); // taperEndFactor at 100%
  assert.ok(near(powerAtSoc(96.25, 6.6), 6.6 * 0.625)); // halfway through the CV taper
});

test("verdict buckets around break-even with a 5% band", () => {
  assert.equal(verdict(0.2, 0.25), "worth"); // <= 0.2375
  assert.equal(verdict(0.3, 0.25), "gas"); // >= 0.2625
  assert.equal(verdict(0.25, 0.25), "close"); // inside the band
  // A gap that lands inside the old 8% band but clears the tighter 5% one.
  assert.equal(verdict(0.237, 0.25), "worth");
  assert.equal(verdict(0.263, 0.25), "gas");
  // An explicit margin still overrides the default.
  assert.equal(verdict(0.237, 0.25, 0.08), "close");
  assert.equal(verdict(0.25, NaN), "unknown");
  assert.equal(verdict(NaN, 0.25), "unknown");
});

test("verdict with free gas (break-even 0): charging never wins", () => {
  assert.equal(verdict(0.2, 0), "gas"); // paying anything loses to free gas
  assert.equal(verdict(0, 0), "close"); // both free: a wash
  assert.equal(verdict(0.2, -1), "unknown");
});

// A 2022 Prius Prime at $4.50 gas and $0.35/kWh costs exactly 5% more than gas, and the verdict must not change when only the charge target does.
test("a price exactly at the toss-up edge gives one verdict whatever the charge target", () => {
  const be = breakevenKwhPrice({ gasPrice: 4.5, mpg: 54, miPerKwh: 4 });
  const verdicts = new Set(
    [100, 90, 80, 50].map((targetPct) => {
      const c = chargeCurve({
        batteryKwh: 6.3,
        startPct: 0,
        targetPct,
        powerKw: 3.2,
        rateOf: () => 0.35,
        breakeven: be,
      });
      return verdict(c.effectivePerKwh, be);
    }),
  );
  assert.deepEqual(
    [...verdicts],
    ["gas"],
    `the same $0.35/kWh read as ${[...verdicts].join(" and ")} depending on the target`,
  );
});

test("timeFeeCost integrates tiered by-the-hour fees", () => {
  const tiers = [
    { start: 0, perHour: 2.04 },
    { start: 240, perHour: 5 },
  ];
  assert.equal(timeFeeCost(tiers, 0), 0);
  assert.ok(near(timeFeeCost(tiers, 60), 2.04)); // 1 hr in tier 1
  assert.ok(near(timeFeeCost(tiers, 240), 4 * 2.04)); // exactly 4 hrs
  assert.ok(near(timeFeeCost(tiers, 300), 4 * 2.04 + 5)); // 4 hrs + 1 hr in tier 2
  assert.equal(timeFeeCost([], 120), 0); // no tiers
});

test("rateAtTime picks the active period and wraps past midnight", () => {
  const sched = [
    { start: 0, rate: 0.1 },
    { start: 960, rate: 0.4 },
  ]; // peak from 16:00
  assert.equal(rateAtTime(sched, 600), 0.1); // 10:00, off-peak
  assert.equal(rateAtTime(sched, 1000), 0.4); // 16:40, peak
  assert.equal(rateAtTime(sched, 30), 0.1); // 00:30 wraps to the pre-16:00 rate
});

test("cheapestPeriod finds the lowest rate with a wrap-aware window", () => {
  const cheap = cheapestPeriod([
    { start: 0, rate: 0.3 },
    { start: 960, rate: 0.1 },
  ]);
  assert.equal(cheap.rate, 0.1);
  assert.equal(cheap.start, 960);
  assert.equal(cheap.end, 0); // wraps back to the first period
});

// A new period row starts at midnight, so two rows can share a start, and the cheaper-window hint must name a rate some minute of the day actually pays.
test("the cheapest window is a rate the charger really bills when two periods start at the same time", () => {
  const sched = [
    { start: 0, rate: 0.1 },
    { start: 960, rate: 0.4 },
    { start: 0, rate: 0.5 },
  ];
  const billed = new Set(Array.from({ length: 1440 }, (_, minute) => rateAtTime(sched, minute)));
  const cheap = cheapestPeriod(sched);
  assert.ok(billed.has(cheap.rate), `the hint names $${cheap.rate}/kWh, which no minute of the day is billed at`);
  assert.equal(cheap.rate, 0.4, "the cheapest window is not the cheapest rate that is billed");
  assert.equal(rateAtTime(sched, cheap.start), cheap.rate, "the window's own start is billed at another rate");
});

test("rateAtElapsed steps up by charging duration", () => {
  const tiers = [
    { start: 0, rate: 0.3 },
    { start: 60, rate: 0.5 },
  ];
  assert.equal(rateAtElapsed(tiers, 0), 0.3);
  assert.equal(rateAtElapsed(tiers, 30), 0.3);
  assert.equal(rateAtElapsed(tiers, 90), 0.5);
});

// A full charge bills exactly the energy the battery figure names, and with no fees the average price is the rate.
test("chargeCurve: flat rate with no fees yields effective == rate", () => {
  const c = chargeCurve({
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.3,
    sessionFee: 0,
    timeTiers: [],
    breakeven: NaN,
  });
  assert.ok(
    near(c.kwhFromCharger, 10, 1e-3),
    `a 10 kWh full charge should bill 10 kWh, got ${c.kwhFromCharger}: charging losses are already in the figure`,
  );
  assert.ok(
    near(c.kwhIntoBattery, c.kwhFromCharger, 1e-9),
    "the range reads kwhIntoBattery, so it must be the same energy the charger bills",
  );
  assert.ok(near(c.effectivePerKwh, 0.3, 1e-6), "with no fees the average price should equal the rate");
  assert.ok(c.fullMinutes > 0, "a charge with energy and power should take time");
  assert.equal(c.soc, 100, "an uncapped charge should reach its target");
});

// A one-time fee is spread over the energy actually billed.
test("chargeCurve: a session fee raises the effective price by fee/kWh", () => {
  const c = chargeCurve({
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.3,
    sessionFee: 2,
    timeTiers: [],
    breakeven: NaN,
  });
  assert.ok(
    near(c.effectivePerKwh, 0.3 + 2 / 10, 1e-6),
    `a $2 fee over 10 kWh should add 20 cents per kWh, got ${c.effectivePerKwh}`,
  );
});

test("chargeCurve: tax scales the whole bill (energy + fees)", () => {
  const args = {
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.3,
    sessionFee: 2,
    timeTiers: [{ start: 0, perHour: 1 }],
    breakeven: NaN,
  };
  const untaxed = chargeCurve({ ...args });
  const taxed = chargeCurve({ ...args, taxRate: 0.0825 });
  // Every dollar (energy, session fee, time fee) is multiplied by 1 + tax.
  assert.ok(near(taxed.totalCost, untaxed.totalCost * 1.0825, 1e-9));
  assert.ok(near(taxed.effectivePerKwh, untaxed.effectivePerKwh * 1.0825, 1e-9));
  // The physical charge (energy, time, SoC) is unchanged by tax.
  assert.ok(near(taxed.kwhFromCharger, untaxed.kwhFromCharger, 1e-9));
  assert.ok(near(taxed.minutes, untaxed.minutes, 1e-9));
});

test("chargeCurve: taxRate <= 0 is a no-op", () => {
  const args = {
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.3,
    sessionFee: 1,
    timeTiers: [],
    breakeven: NaN,
  };
  const base = chargeCurve({ ...args });
  const zero = chargeCurve({ ...args, taxRate: 0 });
  const neg = chargeCurve({ ...args, taxRate: -0.1 });
  assert.ok(near(zero.effectivePerKwh, base.effectivePerKwh, 1e-12));
  assert.ok(near(neg.effectivePerKwh, base.effectivePerKwh, 1e-12));
});

test("chargeCurve: tax pushes the worth-it limit earlier", () => {
  const base = {
    batteryKwh: 15,
    startPct: 0,
    targetPct: 100,
    powerKw: 6.6,
    // Cheap for the first hour, then well above break-even: the running
    // average crosses gas partway through, giving a finite worth limit.
    rateOf: (_clock, elapsed) => (elapsed < 60 ? 0.1 : 0.5),
    sessionFee: 0,
    timeTiers: [],
    breakeven: 0.3,
  };
  const untaxed = chargeCurve({ ...base });
  const taxed = chargeCurve({ ...base, taxRate: 0.25 });
  assert.ok(untaxed.everWorth);
  assert.ok(taxed.everWorth);
  // A higher all-in price crosses break-even sooner, so the worth limit shrinks.
  assert.ok(taxed.worthLimitMin <= untaxed.worthLimitMin);
});

test("chargeCurve: capping the time gives a partial charge", () => {
  const args = {
    batteryKwh: 15,
    startPct: 0,
    targetPct: 100,
    powerKw: 6.6,
    rateOf: () => 0.3,
    sessionFee: 0,
    timeTiers: [],
    breakeven: NaN,
  };
  const full = chargeCurve({ ...args, capMinutes: Infinity });
  const partial = chargeCurve({ ...args, capMinutes: 30 });
  assert.ok(near(partial.minutes, 30, 1e-6));
  assert.ok(partial.kwhFromCharger < full.kwhFromCharger);
  assert.ok(partial.soc < full.soc);
  assert.ok(partial.soc > 0);
});

test("chargeCurve: time fee flips worth-it and sets a worth limit", () => {
  const base = {
    batteryKwh: 15,
    startPct: 0,
    targetPct: 100,
    powerKw: 6.6,
    rateOf: () => 0,
    sessionFee: 0.25,
    breakeven: 0.26,
  };
  // Free energy but a steep by-the-hour fee: never beats gas.
  const steep = chargeCurve({ ...base, timeTiers: [{ start: 0, perHour: 2.04 }] });
  assert.equal(steep.everWorth, false);

  // Free energy and a free "time fee": always beats gas, worth limit == full charge.
  const freebie = chargeCurve({ ...base, sessionFee: 0, timeTiers: [{ start: 0, perHour: 0 }] });
  assert.equal(freebie.everWorth, true);
  assert.ok(near(freebie.worthLimitMin, freebie.fullMinutes, 1e-6));
});

test("chargeCurve: best-value stop maximises savings below 100% under a time fee", () => {
  const be = 0.35;
  const c = chargeCurve({
    batteryKwh: 15,
    startPct: 0,
    targetPct: 100,
    powerKw: 6.6,
    rateOf: () => 0,
    sessionFee: 0.25,
    timeTiers: [{ start: 0, perHour: 2 }],
    breakeven: be,
  });
  // Below the knee the marginal kWh (fee/power) beats gas, so savings keep
  // rising; the taper then pushes the marginal past break-even before 100%, so
  // the most-savings stop lands below full - and still beats gas.
  assert.ok(c.bestMin > 0);
  assert.ok(c.bestMin < c.fullMinutes);
  assert.ok(c.bestSoc > 0 && c.bestSoc < 100);
  assert.ok(c.bestEffectivePerKwh < be);
});

test("chargeCurve: with no per-hour fee the best-value stop is the full charge", () => {
  const be = 0.35;
  const c = chargeCurve({
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.2,
    sessionFee: 0.5,
    timeTiers: [],
    breakeven: be,
  });
  // A one-time fee plus a flat sub-gas rate that still nets a saving: every kWh
  // keeps adding savings (marginal 0.20 < 0.35), so the peak is the full charge.
  assert.ok(near(c.bestSoc, 100, 1e-6));
  assert.ok(near(c.bestMin, c.fullMinutes, 1e-6));
});

test("chargeCurve: no best-value stop when charging never beats gas", () => {
  const c = chargeCurve({
    batteryKwh: 10,
    startPct: 0,
    targetPct: 100,
    powerKw: 10,
    rateOf: () => 0.3,
    sessionFee: 2,
    timeTiers: [],
    breakeven: 0.35,
  });
  // The $2 session fee never amortizes at a 0.05/kWh margin, so no stop saves
  // money: best-value fields stay at their honest defaults instead of garbage.
  assert.equal(c.everWorth, false);
  assert.equal(c.bestMin, 0);
  assert.ok(Number.isNaN(c.bestEffectivePerKwh));
});

// --- Price changes are billed at the minute they happen -----------------------

// 160 kWh at 1.2 kW makes each 0.5% step 40 minutes long, so a $1 window from
// 10 to 20 minutes sits wholly inside the first step.
const SLOW_BIG = { batteryKwh: 160, startPct: 0, targetPct: 100, powerKw: 1.2 };
const WINDOW = [
  { start: 0, rate: 0.1 },
  { start: 10, rate: 1 },
  { start: 20, rate: 0.1 },
];
const byElapsed = (tiers) => ({
  rateOf: (_clock, elapsed) => rateAtElapsed(tiers, elapsed),
  rateChangeMin: tiers.map((t) => t.start),
});

// A pricey window shorter than a step still costs what it costs, not the rate the step began at.
test("chargeCurve: a short price window inside one step is billed", () => {
  const c = chargeCurve({ ...SLOW_BIG, ...byElapsed(WINDOW), capMinutes: 40 });
  // 0.2 kWh at $0.10, 0.2 kWh at $1, then 0.4 kWh at $0.10.
  assert.ok(near(c.totalCost, 0.26), `40 minutes cost $${c.totalCost}, not $0.26, so the $1 window went unbilled`);
});

// Unplugging partway into the pricey window bills the cheap part and the pricey part up to the cap.
test("chargeCurve: a cap inside a split step bills each piece up to the cap", () => {
  const c = chargeCurve({ ...SLOW_BIG, ...byElapsed(WINDOW), capMinutes: 15 });
  assert.ok(near(c.kwhFromCharger, 0.3), `15 minutes at 1.2 kW drew ${c.kwhFromCharger} kWh, not 0.3`);
  assert.ok(near(c.totalCost, 0.12), `15 minutes cost $${c.totalCost}, not $0.02 cheap plus $0.10 at $1`);
});

// A time-of-day window recurs every day, including across midnight, however long the charge runs.
test("chargeCurve: a time-of-day window is billed each day the charge passes it", () => {
  const schedule = [
    { start: 0, rate: 0.1 },
    { start: 1430, rate: 0.5 },
  ]; // $0.50 from 23:50 to midnight
  const c = chargeCurve({
    batteryKwh: 100,
    startPct: 0,
    targetPct: 30,
    powerKw: 1,
    startClockMin: 1410, // 30 kWh from 23:30: 30 hours
    rateOf: (clock) => rateAtTime(schedule, clock),
    rateChangeClock: schedule.map((p) => p.start),
  });
  // Two 10-minute windows draw 1/3 kWh at $0.50; the other 29 2/3 kWh cost $0.10.
  assert.ok(near(c.totalCost, 3 + (1 / 3) * 0.4), `the 30-hour charge cost $${c.totalCost}, missing a pricey window`);
});

// A speed typed far below any real charger still prices the charge in a bounded number of price lookups, so the page does not freeze.
test("chargeCurve: a crawl-speed charge with time-of-day prices does not look up a price for every day it would take", () => {
  const schedule = [
    { start: 0, rate: 0.1 },
    { start: 420, rate: 0.3 },
    { start: 1380, rate: 0.1 },
  ];
  let lookups = 0;
  const c = chargeCurve({
    batteryKwh: 15.1,
    startPct: 0,
    targetPct: 80,
    powerKw: 0.000001,
    breakeven: 0.2, // about 1,400 years
    rateOf: (clock) => {
      lookups++;
      return rateAtTime(schedule, clock);
    },
    rateChangeClock: schedule.map((p) => p.start),
  });
  assert.ok(
    lookups < 10000,
    `the charge looked up ${lookups} prices, about one per price change it would cross, which freezes the page`,
  );
  assert.ok(
    c.totalCost > 0 && Number.isFinite(c.totalCost),
    `the crawl-speed charge has no usable cost: ${c.totalCost}`,
  );
});

// A month-long charge, the longest the split covers, still pays its time-of-day window every day.
test("chargeCurve: a time-of-day window is billed every day of a month-long charge", () => {
  const schedule = [
    { start: 0, rate: 0.1 },
    { start: 1430, rate: 0.5 },
  ]; // $0.50 from 23:50 to midnight
  const c = chargeCurve({
    batteryKwh: 744,
    startPct: 0,
    targetPct: 30,
    powerKw: 0.31,
    startClockMin: 0, // 223.2 kWh: exactly 30 days
    rateOf: (clock) => rateAtTime(schedule, clock),
    rateChangeClock: schedule.map((p) => p.start),
  });
  // Thirty 10-minute windows each draw 0.31/6 kWh at $0.40 more than the rest.
  assert.ok(
    near(c.totalCost, 22.32 + 30 * (0.31 / 6) * 0.4),
    `the 30-day charge cost $${c.totalCost}, so some days' pricey window went unbilled`,
  );
});

// The best stop before a rate rise or a time fee is the minute it starts, not a step later.
test("chargeCurve: the best-value stop lands on the price change", () => {
  const be = 0.3;
  const rising = chargeCurve({
    ...SLOW_BIG,
    ...byElapsed([
      { start: 0, rate: 0.2 },
      { start: 60, rate: 0.6 },
    ]),
    breakeven: be,
  });
  assert.ok(near(rising.bestMin, 60), `the best stop is ${rising.bestMin} min, not when the $0.60 rate starts`);
  const fee = chargeCurve({
    ...SLOW_BIG,
    rateOf: () => 0.1,
    timeTiers: [
      { start: 0, perHour: 0 },
      { start: 30, perHour: 6 },
    ],
    breakeven: be,
  });
  assert.ok(near(fee.bestMin, 30), `the best stop is ${fee.bestMin} min, not when the $6/hr fee starts`);
});

// A falling tier can make the most-savings stop a toss-up; the best clear win is the earlier stop.
test("chargeCurve: the best confident stop skips a most-savings stop that is a toss-up", () => {
  // 25 kWh at 6 kW against $0.30 break-even: 20 min at $0.20 saves $0.20, and
  // 170 min saves $0.21 at $0.288/kWh, inside the 5% band around $0.30.
  const c = chargeCurve({
    batteryKwh: 25,
    startPct: 0,
    targetPct: 80,
    powerKw: 6,
    breakeven: 0.3,
    ...byElapsed([
      { start: 0, rate: 0.2 },
      { start: 20, rate: 0.36 },
      { start: 40, rate: 0.29 },
      { start: 170, rate: 0.6 },
    ]),
  });
  assert.ok(near(c.bestMin, 170), `the most-savings stop is ${c.bestMin} min, not 170`);
  assert.equal(
    verdict(c.bestEffectivePerKwh, 0.3),
    "close",
    "the 170-minute stop is no longer a toss-up, so this test checks nothing",
  );
  assert.ok(near(c.bestWorthMin, 20), `the best clear-win stop is ${c.bestWorthMin} min, not 20`);
});

// --- A listed car's battery figure is wall energy, counted once ---------------
//
// The dataset's batteryKwh is EPA electric range x EPA kWh per 100 miles, and
// the EPA measures that at the wall, charging losses included. These pin that
// a charge bills it once, on the dataset's own rows.

const DATASET = JSON.parse(readFileSync(new URL("../data/phevs.json", import.meta.url), "utf8")).cars;
const listedCar = (id) => {
  const car = DATASET.find((c) => c.id === id);
  assert.ok(car, `${id} is no longer in data/phevs.json, so this test checks nothing`);
  return car;
};
const fullCharge = (car, over = {}) =>
  chargeCurve({
    batteryKwh: car.batteryKwh,
    startPct: 0,
    targetPct: 100,
    powerKw: car.chargeKw,
    rateOf: () => 0.18,
    ...over,
  });

// An empty-to-full RAV4 Prime at 18 cents costs what the EPA's own numbers say: 15.1 kWh, $2.72.
test("a listed car's full charge bills its EPA wall energy once", () => {
  const c = fullCharge(listedCar("toyota-rav4-phev-awd-2025"));
  assert.ok(
    near(c.kwhFromCharger, 15.1, 1e-9),
    `42 mi x 36 kWh/100 mi is 15.1 kWh at the wall, but the charge billed ${c.kwhFromCharger.toFixed(2)}`,
  );
  assert.ok(
    near(c.totalCost, 15.1 * 0.18, 1e-9),
    `15.1 kWh at 18 cents is $2.72, but the total was $${c.totalCost.toFixed(2)}`,
  );
});

// The estimated full-charge time stays close to the EPA's measured 240 V time instead of running a fifth over.
test("a listed car's full charge takes about the EPA's 240 V charging time", () => {
  const epaHours = {
    "toyota-rav4-phev-awd-2025": 4.5,
    "toyota-prius-phev-2025": 4.0,
    "chrysler-pacifica-hybrid-2026": 2.0,
  };
  for (const [id, hours] of Object.entries(epaHours)) {
    const ratio = fullCharge(listedCar(id)).fullMinutes / 60 / hours;
    assert.ok(
      ratio > 1 && ratio < 1.1,
      `${id} took ${ratio.toFixed(3)}x the EPA's ${hours} h; only the taper near full should add time`,
    );
  }
});

// Every car on the list bills what its EPA range and efficiency imply for a full charge, and that energy still drives its EPA range.
test("every listed car bills its EPA full-charge energy and reaches its EPA range", () => {
  const sized = DATASET.filter((c) => c.batteryKwh > 0);
  assert.ok(sized.length > 400, `only ${sized.length} sized cars found: the dataset scan broke`);
  for (const car of sized) {
    const c = chargeCurve({
      batteryKwh: car.batteryKwh,
      startPct: 0,
      targetPct: 100,
      powerKw: car.chargeKw || 6.6,
      rateOf: () => 0.2,
    });
    // Range divided by miles per wall kWh is the wall energy; the dataset rounds both, so allow 2%. A second loss factor is 13.6%.
    const epaKwh = car.evRangeMi / car.miPerKwh;
    assert.ok(
      Math.abs(c.kwhFromCharger / epaKwh - 1) < 0.02,
      `${car.id} billed ${c.kwhFromCharger.toFixed(2)} kWh, but ${car.evRangeMi} mi at ${car.miPerKwh} mi/kWh is ${epaKwh.toFixed(2)}`,
    );
    assert.equal(
      Math.round(car.miPerKwh * c.kwhIntoBattery),
      car.evRangeMi,
      `${car.id} no longer adds its EPA range on a full charge`,
    );
  }
});

// A session fee is spread over the energy really billed, so a $1.10 fee on a 17-cent charge is a toss-up, not a clear win.
test("a session fee is spread over the real energy and can tip the verdict", () => {
  const c = fullCharge(listedCar("toyota-rav4-phev-awd-2025"), { rateOf: () => 0.17, sessionFee: 1.1 });
  assert.ok(
    near(c.effectivePerKwh, 0.17 + 1.1 / 15.1, 1e-9),
    `$1.10 over 15.1 kWh adds 7.3 cents, but the effective price was ${c.effectivePerKwh.toFixed(4)}`,
  );
  assert.equal(
    verdict(c.effectivePerKwh, 0.25),
    "close",
    "at a 25 cent break-even, 24.3 cents is within the toss-up band",
  );
});

// A Prius that finishes in under four hours pays nothing at a "free for 4 hours, then $5/hr" station.
test("a charge that finishes inside a free-hours window pays no time fee", () => {
  const prius = listedCar("toyota-prius-phev-2025");
  const be = breakevenKwhPrice({ gasPrice: 4, mpg: prius.mpg, miPerKwh: prius.miPerKwh });
  const c = fullCharge(prius, {
    startPct: 10,
    rateOf: () => 0.2,
    breakeven: be,
    timeTiers: [
      { start: 0, perHour: 0 },
      { start: 240, perHour: 5 },
    ],
  });
  assert.ok(
    c.fullMinutes < 240,
    `10% to full at 2.9 kW should finish inside the free 4 hours, took ${c.fullMinutes.toFixed(0)} min`,
  );
  assert.equal(c.timeFee, 0, "a charge that ends inside the free window must not pay the hourly rate");
  assert.equal(verdict(c.effectivePerKwh, be), "worth", "20 cents with no time fee beats a 28.8 cent break-even");
});

// Two hours on a capped charge credits all the energy drawn, so the battery reaches 45%, not 40%.
test("a time-capped charge credits all the energy drawn to the state of charge", () => {
  const c = fullCharge(listedCar("toyota-rav4-phev-awd-2025"), { capMinutes: 120 });
  assert.ok(near(c.kwhFromCharger, 6.8, 1e-9), `two hours at 3.4 kW draws 6.8 kWh, got ${c.kwhFromCharger}`);
  assert.ok(
    near(c.kwhIntoBattery, c.kwhFromCharger, 1e-9),
    "the range reads kwhIntoBattery, so it must be the energy drawn",
  );
  assert.ok(
    near(c.soc, (6.8 / 15.1) * 100, 1e-6),
    `6.8 of 15.1 kWh is 45%, but the charge reached ${c.soc.toFixed(1)}%`,
  );
});

// The fees guide quotes the calculator's answer for its by-duration example, so
// a change to the pricing has to carry the guide's figures along with it.
test("the fees guide's by-duration example quotes what the calculator charges", () => {
  const guide = readFileSync(new URL("../guides/public-charging-fees/index.html", import.meta.url), "utf8");
  const quoted = guide.match(
    /RAV4 Prime from (\d+)% to (\d+)% averages (\d+)&cent; per kWh, well above its (\d+)&cent; break-even with gas at \$(\d+\.\d+)/,
  );
  assert.ok(quoted, "the guide's RAV4 Prime example sentence moved; point this test at its new wording");
  const [, startPct, targetPct, avgCents, breakevenCents, gasPrice] = quoted.map(Number);
  const car = listedCar("toyota-rav4-prime-4wd-2024");
  const tiers = [
    { start: 0, rate: 0.2 },
    { start: 60, rate: 0.6 },
  ];
  const charge = fullCharge(car, {
    startPct,
    targetPct,
    rateOf: (_clock, elapsed) => rateAtElapsed(tiers, elapsed),
    rateChangeMin: tiers.map((t) => t.start),
  });
  assert.equal(
    Math.round(charge.effectivePerKwh * 100),
    avgCents,
    `the guide says ${avgCents}¢ a kWh, the calculator charges ${(charge.effectivePerKwh * 100).toFixed(1)}¢`,
  );
  assert.equal(
    Math.round(breakevenKwhPrice({ gasPrice, mpg: car.mpg, miPerKwh: car.miPerKwh }) * 100),
    breakevenCents,
    "the guide's break-even for this car is not the calculator's",
  );
});

// --- A charger's minimum and maximum per session -------------------------------

const TEN_KWH = {
  batteryKwh: 10,
  startPct: 0,
  targetPct: 100,
  powerKw: 10,
  sessionFee: 0,
  timeTiers: [],
  breakeven: NaN,
};

// A charge that comes to less than the minimum is billed the minimum, so its price per kWh is the minimum's.
test("chargeCurve: a charge under the minimum costs the minimum", () => {
  const c = chargeCurve({ ...TEN_KWH, rateOf: () => 0.1, minTotal: 3 });
  assert.ok(near(c.totalCost, 3), `a $1.00 charge at a $3.00 minimum should cost $3.00, got ${c.totalCost}`);
  assert.ok(near(c.rawTotal, 1, 1e-3), `the charge alone should still be known as $1.00, got ${c.rawTotal}`);
  assert.equal(c.limitApplied, "min", "the total should say the minimum set it");
  assert.ok(near(c.effectivePerKwh, 0.3, 1e-3), `$3.00 over 10 kWh is $0.30/kWh, got ${c.effectivePerKwh}`);
});

// A charge that comes to more than the maximum is billed the maximum.
test("chargeCurve: a charge over the maximum costs the maximum", () => {
  const c = chargeCurve({ ...TEN_KWH, rateOf: () => 0.5, maxTotal: 4 });
  assert.ok(near(c.totalCost, 4), `a $5.00 charge at a $4.00 maximum should cost $4.00, got ${c.totalCost}`);
  assert.equal(c.limitApplied, "max", "the total should say the maximum set it");
});

// Between the limits, the bill is the charge's own.
test("chargeCurve: a charge between the limits is billed as it comes", () => {
  const c = chargeCurve({ ...TEN_KWH, rateOf: () => 0.3, minTotal: 2, maxTotal: 4 });
  assert.ok(near(c.totalCost, 3, 1e-3), `a $3.00 charge between $2 and $4 should cost $3.00, got ${c.totalCost}`);
  assert.equal(c.limitApplied, null, "no limit set the total");
});

// Unplugging early still costs at least the minimum.
test("chargeCurve: a stop cut short is billed the minimum too", () => {
  const c = chargeCurve({ ...TEN_KWH, rateOf: () => 0.3, minTotal: 2, capMinutes: 6 });
  assert.ok(c.kwhFromCharger < 2, `a 6-minute stop at 10 kW buys about 1 kWh, got ${c.kwhFromCharger}`);
  assert.ok(near(c.totalCost, 2), `a short stop under the $2.00 minimum should cost $2.00, got ${c.totalCost}`);
  assert.equal(c.limitApplied, "min", "the short stop's total should say the minimum set it");
});

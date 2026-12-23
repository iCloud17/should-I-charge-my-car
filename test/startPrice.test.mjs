// A charger's starting price on its map, judged as a floor before its own
// lookup (startPrice.js): what the map looks up first, and what it skips.

import { test } from "node:test";
import assert from "node:assert/strict";
import { startJudge } from "../js/startPrice.js";

// 40 mpg, 3 mi/kWh, gas $4: break-even $0.30/kWh; within 5% is a toss-up.
const TRIP = { m: { gasPrice: 4, mpg: 40, miPerKwh: 3, powerKw: 6.6 }, cur: "$", ceiling: { chargeKw: 6.6 } };
const at = (amount, per = "kwh", extra = {}) => ({
  dc: false,
  startPrice: { amount, per, currency: "$" },
  ...extra,
});

// Per kWh, the starting price is compared with gas as the calculator would.
test("a starting price per kWh beats gas, ties or loses as the calculator says", () => {
  assert.equal(startJudge(at(0.25), TRIP).verdict, "worth", "$0.25 beats the $0.30 break-even");
  assert.equal(startJudge(at(0.3), TRIP).verdict, "close", "$0.30 is a toss-up, which fees could still tip");
  const pricey = startJudge(at(0.4), TRIP);
  assert.equal(pricey.verdict, "gas", "$0.40 already loses before any fee");
  assert.equal(Math.round(pricey.savingsPct), -33, "and says by how much, as a pin would");
});

// By time, the floor is the cheapest a kWh can come: at the fastest the car can draw.
test("a starting price per hour is a floor at the car's fastest charge", () => {
  assert.equal(startJudge(at(3, "hour"), TRIP).verdict, "gas", "$3/hr at 6.6 kW is $0.45/kWh at best");
  assert.equal(
    startJudge(at(1, "hour"), { ...TRIP, ceiling: { chargeKw: 3.3 } }).verdict,
    "close",
    "a slower car pays more a kWh",
  );
  assert.equal(
    startJudge(at(3, "hour"), { ...TRIP, ceiling: null }).verdict,
    "worth",
    "with no car limit, as fast as an outlet goes, so it's never skipped on a guess",
  );
});

// Anything that can't be a floor for this charge is left for its own lookup.
test("a starting price that can't be a floor isn't judged", () => {
  assert.equal(startJudge(at(2, "day"), TRIP), null, "a fee per day depends on how much is charged");
  assert.equal(startJudge(at(15, "hour", { dc: true }), TRIP), null, "a DC charger's speed by time isn't known here");
  assert.equal(startJudge(at(3, "hour", { dc: null }), TRIP), null, "nor one of unknown type");
  assert.equal(startJudge(at(0.4), { ...TRIP, cur: "C$" }), null, "another currency isn't compared");
  assert.equal(startJudge({ dc: false, startPrice: null }, TRIP), null, "no starting price, nothing to judge");
  assert.equal(
    startJudge(at(0.4), { ...TRIP, m: { ...TRIP.m, mpg: 0 } }),
    null,
    "without the car's numbers, no break-even",
  );
});

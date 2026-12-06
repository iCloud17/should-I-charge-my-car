// editorRows.test.mjs - behavior tests for reading the fee/schedule editor rows
// back into the tiers the pricing math uses.
// Run with:  node --test
//
// editorRows.js reads rows out of the page, and dropdown.js (which it imports)
// listens on the document as it loads. A stand-in document with just those two
// calls is enough to run the real readers here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { timeFeeCost, rateAtElapsed } from "../js/calc.js";

const rowsBySelector = new Map();
globalThis.document = {
  addEventListener() {},
  querySelectorAll: (selector) => rowsBySelector.get(selector) ?? [],
};
const { readTimeFee, readDurationTiers } = await import("../js/editorRows.js");

// One editor row whose fields hold the given text, the way the page's inputs do.
function row(fields) {
  return {
    querySelector: (cls) => (cls === ".row-unit" ? { dataset: { value: fields.unit } } : { value: fields[cls] ?? "" }),
  };
}
const timeFeeRow = (start, unit, perHour) => row({ ".tf-start": start, unit, ".tf-rate": perHour });
const durRow = (start, unit, rate) => row({ ".dur-min": start, unit, ".dur-rate": rate });
const showRows = (selector, rows) => rowsBySelector.set(selector, rows);

// A free tier after a paid one ends the paid billing, so 5 hours at $2/hr then free costs 4 hours of fee.
test("a $0/hr time-fee tier stops the paid tier before it", () => {
  showRows("#timeFeeRows .tf-row", [timeFeeRow("0", "hr", "2"), timeFeeRow("4", "hr", "0")]);
  const tiers = readTimeFee();
  assert.equal(timeFeeCost(tiers, 300), 8, "the paid rate kept billing after the free tier began");
});

// A tier row whose rate is still blank is not a tier, free or otherwise.
test("a time-fee row with no rate typed yet is left out", () => {
  showRows("#timeFeeRows .tf-row", [timeFeeRow("0", "hr", "2"), timeFeeRow("4", "hr", "")]);
  assert.deepEqual(readTimeFee(), [{ start: 0, perHour: 2 }], "a blank rate was read as a tier");
});

// The editor asks for a price from 0 min; without it, a later tier must not price the minutes before it.
test("a by-duration schedule with no price from the start is not priced yet", () => {
  showRows("#durRows .dur-row", [durRow("0", "min", ""), durRow("60", "min", "0.6")]);
  assert.deepEqual(readDurationTiers(), [], "the 60-minute rate was left to price the first hour");
});

// With a price from 0 min, every tier reads back in minutes and each prices its own span.
test("a by-duration schedule priced from the start reads back tier by tier", () => {
  showRows("#durRows .dur-row", [durRow("0", "min", "0.2"), durRow("1", "hr", "0.6")]);
  const tiers = readDurationTiers();
  assert.equal(rateAtElapsed(tiers, 45), 0.2, "the first tier does not price minute 45");
  assert.equal(rateAtElapsed(tiers, 75), 0.6, "the 1 hr tier does not price minute 75");
});

// An explicit $0 first tier is a real price (a free first stretch), not a missing one.
test("a free first by-duration tier counts as a price from the start", () => {
  showRows("#durRows .dur-row", [durRow("0", "min", "0"), durRow("30", "min", "0.5")]);
  assert.equal(rateAtElapsed(readDurationTiers(), 10), 0, "a free first tier was not read as free");
});

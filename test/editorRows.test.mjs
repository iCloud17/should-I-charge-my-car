// editorRows.test.mjs - behavior tests for reading the fee/schedule editor rows
// back into the tiers the pricing math uses.
// Run with:  node --test
//
// editorRows.js reads rows out of the page, and dropdown.js (which it imports)
// listens on the document as it loads. A stand-in document with just those two
// calls is enough to run the real readers here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { timeFeeCost } from "../js/calc.js";

const rowsBySelector = new Map();
globalThis.document = {
  addEventListener() {},
  querySelectorAll: (selector) => rowsBySelector.get(selector) ?? [],
};
const { readTimeFee } = await import("../js/editorRows.js");

// One editor row whose fields hold the given text, the way the page's inputs do.
function row(fields) {
  return {
    querySelector: (cls) => (cls === ".row-unit" ? { dataset: { value: fields.unit } } : { value: fields[cls] ?? "" }),
  };
}
const timeFeeRow = (start, unit, perHour) => row({ ".tf-start": start, unit, ".tf-rate": perHour });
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


// The place search Worker's rules (worker/places.js): one line for the whole
// site, a typed place checked before it goes anywhere, and only the spot sent back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { GAP_MS, makeLine, nominatimUrl, placeQuery, spotOf } from "../worker/places.js";

// Searches arriving together leave one at a time, a gap apart, and a line too long turns the next away.
test("the line spaces every search and turns one away when the wait is too long", () => {
  const wait = makeLine(1000, 2500);
  assert.deepEqual([wait(0), wait(0), wait(0)], [0, 1000, 2000], "three at once leave a second apart");
  assert.equal(wait(0), null, "a fourth would wait 3 s, past the 2.5 s cap, so it is turned away");
  assert.equal(wait(5000), 0, "once the line has cleared, the next goes at once");
  assert.ok(GAP_MS >= 1000, "the real gap is never under a second");
});

// Only a sensible typed place is looked up.
test("a typed place is tidied, and nothing or too much is refused", () => {
  const at = (q) => placeQuery(`https://w.example/search?q=${encodeURIComponent(q)}`);
  assert.equal(at("  San   Jose  "), "San Jose", "spaces are tidied");
  assert.equal(at("   "), null, "blank is no place");
  assert.equal(placeQuery("https://w.example/search"), null, "no q is no place");
  assert.equal(at("x".repeat(201)), null, "a very long text is refused");
  assert.match(nominatimUrl("95113"), /countrycodes=us,ca&q=95113$/, "the search asks the US and Canada only");
});

// The app gets back the spot and nothing else, and a bad answer is no place.
test("only a real spot is sent back", () => {
  assert.deepEqual(
    spotOf([{ lat: "37.33", lon: "-121.88", display_name: "San Jose", osm_id: 1 }]),
    [{ lat: 37.33, lon: -121.88 }],
    "the spot comes back as numbers, with nothing more",
  );
  assert.deepEqual(spotOf([]), [], "no match is no place");
  assert.deepEqual(spotOf([{ lat: "91", lon: "0" }]), [], "a spot off the globe is no place");
  assert.deepEqual(spotOf([{ lat: null, lon: "0" }]), [], "a missing number is no place, not zero");
  assert.deepEqual(spotOf({ error: "busy" }), [], "an error answer is no place");
});

// What the charger map keeps on the device (mapPrefs.js): the filters last
// set and who the user agreed to send to. Nothing else, and nothing that
// says where the user was.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAP_CONSENT_KEY,
  MAP_FILTERS_KEY,
  agree,
  clearMapPrefs,
  loadFilters,
  notAgreed,
  saveFilters,
} from "../js/mapPrefs.js";
import { DEFAULT_FILTERS } from "../js/stationArea.js";

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}
beforeEach(() => {
  globalThis.localStorage = fakeStorage();
});

// Filters set once are there next time.
test("the map's filters are remembered", () => {
  assert.deepEqual(loadFilters(), DEFAULT_FILTERS, "the first visit starts on Worth it");
  saveFilters({ ...DEFAULT_FILTERS, show: "custom", customPct: 40, available: true });
  assert.deepEqual(
    loadFilters(),
    { ...DEFAULT_FILTERS, show: "custom", customPct: 40, available: true },
    "the next visit keeps them",
  );
});

// A network added in a later release is asked about on its own; one agreed to is not asked again.
test("only recipients not yet agreed to are asked about", () => {
  assert.deepEqual(notAgreed(["osm", "chargepoint"]), ["osm", "chargepoint"], "nothing is agreed at first");
  agree(["osm", "chargepoint"]);
  assert.deepEqual(notAgreed(["osm", "chargepoint", "flo"]), ["flo"], "a new network must be asked about");
  localStorage.setItem(MAP_CONSENT_KEY, '{"v":1,"agreed":{"osm":"yes","chargepoint":true}}');
  assert.deepEqual(notAgreed(["osm", "chargepoint"]), ["osm"], "only an exact true counts as a yes");
});

// Reset everything leaves no map setting behind, and none of them is a place.
test("clearing removes every map setting", () => {
  saveFilters(DEFAULT_FILTERS);
  agree(["osm"]);
  assert.doesNotMatch([...localStorage.map.values()].join(" "), /lat|lon|\d+\.\d{3}/, "no place may be stored");
  clearMapPrefs();
  assert.equal(localStorage.getItem(MAP_FILTERS_KEY), null, "the filters must go");
  assert.equal(localStorage.getItem(MAP_CONSENT_KEY), null, "the agreement must go");
});

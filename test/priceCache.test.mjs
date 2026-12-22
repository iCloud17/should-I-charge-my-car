// The phone's saved prices (priceCache.js): kept compressed, each price once,
// never anything live, for 80 to 100 days, at most 50,000 chargers, and gone
// when cleared. A fresh copy of the module stands in for the next visit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import * as cp from "../js/providers/chargepoint.js";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
// Each copy of the module listens for other tabs; the newest copy is the last one here.
const otherTabs = [];
globalThis.addEventListener = (type, fn) => {
  if (type === "storage") otherTabs.push(fn);
};
let visits = 0;
const nextVisit = () => import(`../js/priceCache.js?visit=${(visits += 1)}`);
const DAY = 864e5;
const NOW = Date.now();

const info = (id, amount = 0.25) => ({
  deviceId: id,
  name: ["GARAGE", `STATION ${id}`],
  hostName: "Owner",
  accessRestriction: "NONE",
  openCloseStatus: "open",
  portsInfo: {
    ports: [
      {
        level: "L2",
        displayLevel: "AC",
        statusV2: "available",
        powerRange: { max: "6.6", unit: "kW" },
        connectorList: [{ displayPlugType: "J1772", status: "available" }],
      },
    ],
  },
  stationPrice: { currencyCode: "USD", priceSetBy: "Owner", energyFee: { fixedFee: { amount, unit: "KWH" } } },
});
const ref = (id) => ({ provider: "chargepoint", id: String(id) });
const stored = () => {
  const raw = store.get("sicc.priceCache.v1");
  return JSON.parse(raw.startsWith("z:") ? gunzipSync(Buffer.from(raw.slice(2), "base64")).toString() : raw.slice(2));
};

// A price saved on one visit is there on the next, compressed, with each different price kept once.
test("saved prices come back next visit, each price stored once", async () => {
  store.clear();
  const first = await nextVisit();
  await first.load();
  await first.put(cp, ref(1), info(1), NOW);
  await first.put(cp, ref(2), info(2), NOW);
  await first.put(cp, ref(3), info(3, 0.4), NOW);
  await first.save();
  assert.match(store.get("sicc.priceCache.v1"), /^z:/, "the saved prices are compressed");
  assert.equal(Object.keys(stored().p).length, 2, "two chargers with one price share one stored copy");
  const next = await nextVisit();
  await next.load();
  const got = next.get(cp, ref(3), NOW + DAY);
  assert.equal(got.savedAt, NOW, "it says when the price was checked");
  assert.deepEqual(
    cp.quote(got.info).read.items,
    cp.quote(info(3, 0.4)).read.items,
    "the saved price reads exactly as the live one did",
  );
  assert.equal(next.get(cp, ref(9), NOW), null, "a charger never looked up has nothing saved");
});

// What's live (free ports, open or closed) is never kept: a saved price can't claim a charger is free now.
test("nothing live is saved", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW);
  const facts = cp.about(cache.get(cp, ref(1), NOW).info);
  assert.equal(facts.free, null, "how many ports are free isn't saved");
  assert.equal(facts.open, null, "nor whether it's open");
  assert.deepEqual(facts.plugs, ["J1772"], "what the charger is, is");
  await cache.save();
});

// Each price lasts 80 to 100 days at random, so a day's lookups don't all run out together, then goes from the phone.
test("a saved price lasts 80 to 100 days, then is dropped", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW, () => 0);
  await cache.put(cp, ref(2), info(2), NOW, () => 1);
  await cache.save();
  // A visit `days` later, with the phone's clock there.
  const visit = async (days, during) => {
    const realNow = Date.now;
    Date.now = () => NOW + days * DAY;
    try {
      const later = await nextVisit();
      await later.load();
      await during(later);
    } finally {
      Date.now = realNow;
    }
  };
  await visit(79, async (c) => {
    assert.ok(c.get(cp, ref(1)), "the shortest life is 80 days");
    assert.equal(c.get(cp, ref(1), NOW + 81 * DAY), null, "and it's gone once that runs out, even mid-visit");
    await c.save(NOW + 81 * DAY);
    assert.deepEqual(Object.keys(stored().c), ["chargepoint:2"], "a save then leaves it off the phone");
  });
  await visit(99, (c) => assert.ok(c.get(cp, ref(2)), "the longest is 100 days"));
  await visit(81, async (c) => {
    assert.equal(c.get(cp, ref(1)), null, "past its life, a price is dropped");
    await c.save();
  });
  assert.deepEqual(Object.keys(stored().c), ["chargepoint:2"], "and the dropped one is gone from the phone");
});

// Past 50,000 chargers, the ones looked at longest ago go first.
test("at the cap, the least recently seen are dropped", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  for (let i = 0; i < 50000; i += 1) await cache.put(cp, ref(i), info(i), NOW + i);
  cache.get(cp, ref(0), NOW + 60000);
  await cache.put(cp, ref(50000), info(50000), NOW + 70000);
  assert.ok(cache.get(cp, ref(0), NOW + 70001), "a charger just looked at again stays");
  assert.equal(cache.get(cp, ref(1), NOW + 70001), null, "the one seen longest ago is dropped");
  assert.ok(cache.get(cp, ref(50000), NOW + 70001), "the newest stays");
  await cache.save();
  assert.ok(Object.keys(stored().c).length <= 50000, "no more than 50,000 chargers are kept");
});

// Clearing deletes every saved price, on the phone and in memory.
test("clearing deletes the saved prices", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW);
  await cache.save();
  cache.clear();
  assert.equal(store.has("sicc.priceCache.v1"), false, "nothing is left on the phone");
  assert.equal(cache.get(cp, ref(1), NOW), null, "nor in memory");
  const next = await nextVisit();
  await next.load();
  assert.equal(next.get(cp, ref(1), NOW), null, "and the next visit starts empty");
});

// Turning the map off while a save or a lookup is still under way keeps the prices deleted.
test("clearing wins over a save or lookup already under way", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW);
  const saving = cache.save();
  cache.clear();
  await saving;
  assert.equal(store.has("sicc.priceCache.v1"), false, "a save started before the clear doesn't write them back");
  const putting = cache.put(cp, ref(2), info(2), NOW);
  cache.clear();
  await putting;
  await cache.save();
  assert.equal(cache.get(cp, ref(2), NOW), null, "a lookup that lands after the clear isn't kept");
});

// Cleared in another tab, the prices this tab holds are dropped too, so its next save can't restore them.
test("clearing in another tab reaches this one", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW);
  await cache.save();
  store.delete("sicc.priceCache.v1");
  otherTabs.at(-1)({ key: "sicc.priceCache.v1", newValue: null });
  await cache.put(cp, ref(2), info(2, 0.4), NOW);
  await cache.save();
  assert.deepEqual(Object.keys(stored().c), ["chargepoint:2"], "only what was looked up after the clear is saved");
  assert.equal(Object.keys(stored().p).length, 1, "and only its price");
});

// A price no saved charger uses any more isn't kept either.
test("a price left with no charger is dropped", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW, () => 0);
  await cache.put(cp, ref(2), info(2, 0.4), NOW, () => 1);
  await cache.save();
  const realNow = Date.now;
  Date.now = () => NOW + 90 * DAY;
  try {
    const later = await nextVisit();
    await later.load();
    await later.save();
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(Object.keys(stored().c), ["chargepoint:2"], "the run-out charger is gone");
  assert.equal(Object.keys(stored().p).length, 1, "and so is the price only it used");
});

// Where the browser can't compress, fewer are kept, so the calculator's settings still fit.
test("without compression, at most 5,000 chargers are kept", async () => {
  store.clear();
  const compress = globalThis.CompressionStream;
  delete globalThis.CompressionStream;
  try {
    const cache = await nextVisit();
    await cache.load();
    for (let i = 0; i <= 5000; i += 1) await cache.put(cp, ref(i), info(i), NOW + i);
    await cache.save();
    assert.match(store.get("sicc.priceCache.v1"), /^j:/, "saved as plain text");
    assert.ok(Object.keys(stored().c).length <= 5000, "no more than 5,000 chargers");
    assert.ok(cache.get(cp, ref(5000), NOW + 5001), "the newest stays");
  } finally {
    globalThis.CompressionStream = compress;
  }
});

// A long run of lookups is saved as it goes, so closing the app mid-run keeps what was found.
test("a long run of lookups is saved as it goes", async (t) => {
  store.clear();
  const compress = globalThis.CompressionStream;
  delete globalThis.CompressionStream;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const cache = await nextVisit();
    await cache.load();
    for (let i = 0; i < 6; i += 1) {
      await cache.put(cp, ref(i), info(i), NOW);
      t.mock.timers.tick(1000);
    }
    assert.ok(store.has("sicc.priceCache.v1"), "saved five seconds after the first price, while more still come");
  } finally {
    globalThis.CompressionStream = compress;
  }
});

// A save the phone refuses (storage full) leaves no older copy behind to bring back older prices.
test("a refused save drops the older copy", async () => {
  store.clear();
  const cache = await nextVisit();
  await cache.load();
  await cache.put(cp, ref(1), info(1), NOW);
  await cache.save();
  const setItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  try {
    await cache.put(cp, ref(1), info(1, 0.8), NOW + DAY);
    await cache.save();
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
  assert.equal(store.has("sicc.priceCache.v1"), false, "the older price isn't left to come back next visit");
});

// A price that ran out leaves the phone on the next visit by itself, with nothing new looked up.
test("a run-out price is deleted from the phone without a new lookup", async (t) => {
  store.clear();
  const compress = globalThis.CompressionStream;
  delete globalThis.CompressionStream;
  const realNow = Date.now;
  try {
    const cache = await nextVisit();
    await cache.load();
    await cache.put(cp, ref(1), info(1), NOW, () => 0);
    await cache.save();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    Date.now = () => NOW + 90 * DAY;
    const later = await nextVisit();
    await later.load();
    t.mock.timers.tick(5000);
    assert.deepEqual(Object.keys(stored().c), [], "the run-out price is gone from the phone");
  } finally {
    Date.now = realNow;
    globalThis.CompressionStream = compress;
  }
});

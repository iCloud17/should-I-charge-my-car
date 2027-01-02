// The charger map's rules (stationArea.js): what a looked-up price comes to
// for the user's car, what the filter shows, what a pin says, and the order
// and pace of lookups. Prices go through ChargePoint's quote and the shared
// planner first, exactly as a picked charger's do.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as cp from "../js/providers/chargepoint.js";
import { planStationPrice } from "../js/stationPrice.js";
import {
  cleanFilters,
  DEFAULT_FILTERS,
  factLines,
  groupOf,
  judge,
  lookupOrder,
  mergeFacts,
  mergeNear,
  networkFilters,
  pinOf,
  priceSig,
  runQueue,
  shadeOf,
  shows,
  sortRows,
  spreadShades,
  tallyOf,
} from "../js/stationArea.js";

// 40 mpg, 3 mi/kWh, gas $4: break-even $0.30/kWh. 20% to 80% of 10 kWh.
const TRIP = {
  m: { gasPrice: 4, mpg: 40, miPerKwh: 3, batteryKwh: 10, startPct: 20, targetPct: 80, powerKw: 6.6 },
  cur: "$",
  units: "imperial",
  ceiling: { chargeKw: 6.6 },
  carChosen: true,
  nowMin: 12 * 60,
};
const AC = { provider: "chargepoint", id: "1", dc: false, limited: false };
const info = (stationPrice) => ({
  deviceId: 1,
  name: ["GARAGE", "STATION 1"],
  portsInfo: { ports: [{ level: "L2", displayLevel: "AC", powerRange: { max: "6.6", unit: "kW" } }] },
  sharedPower: false,
  reducedPower: false,
  stationPrice,
});
const priced = (energyFee, extra = {}) => ({ currencyCode: "USD", priceSetBy: "Owner", energyFee, ...extra });
const KWH = (amount) => ({ fixedFee: { amount, unit: "KWH" } });
const ACCOUNT = { start: "account" };
// A charger's price, judged as the map does: quote, plan, judge.
const judged = (stationPrice, { choices = ACCOUNT, station = AC, trip = TRIP } = {}) =>
  judge(planStationPrice(cp.quote(info(stationPrice), { choices }), trip.cur, { speedSettable: true }), station, trip);

// A cheap energy rate is worth it, a dear one is not, and the saving is against gas.
test("a looked-up price is judged against gas for this car", () => {
  const cheap = judged(priced(KWH(0.15)));
  assert.equal(cheap.state, "ok", "a plain per-kWh price should be judged");
  assert.equal(cheap.verdict, "worth", "$0.15/kWh against a $0.30 break-even should be worth it");
  assert.ok(
    Math.abs(cheap.savingsPct - 50) < 0.01,
    `half the break-even price should be 50% cheaper, got ${cheap.savingsPct}`,
  );
  const dear = judged(priced(KWH(0.5)));
  assert.equal(dear.verdict, "gas", "$0.50/kWh should lose to gas");
  assert.ok(dear.savingsPct < 0, "a price above break-even should show as pricier");
});

// The map's verdict is the result card's: the same price gives the same card.
test("the judged result is the result card the calculator would show", () => {
  const j = judged(priced(KWH(0.15)));
  assert.equal(j.result.view.verdict, "worth", "the card behind the pin should be the worth-it card");
  assert.match(j.result.view.headline, /Charge it/, "the details sheet shows the calculator's own headline");
});

// Free is a verified zero total, not a rounded 100%.
test("only a charge that costs nothing is free", () => {
  const free = judge(
    { status: "ready", fill: { rateMode: "flat", yourRate: 0, sessionFee: 0, timeTiers: [] }, shown: [], missing: [] },
    AC,
    TRIP,
  );
  assert.equal(free.free, true, "a zero rate and no fees should be free");
  assert.equal(judged(priced(KWH(0.001))).free, false, "a tenth of a cent is cheap, not free");
});

// A question, an unread limit, a price left out, or a DC time price needs a person: no color.
test("a price that needs a person is not judged", () => {
  assert.equal(
    judged(priced(KWH(0.2), { serviceFee: { amount: 0.49, unit: "SESSION" } }), { choices: {} }).state,
    "choice",
  );
  const dcTime = judged(priced({ fixedFee: { amount: 3, unit: "HOUR" } }), { station: { ...AC, dc: true } });
  assert.equal(dcTime.state, "none", "a DC charger billed by the hour can't be judged at an AC speed");
  const noCar = judged(priced(KWH(0.2)), { trip: { ...TRIP, m: { ...TRIP.m, gasPrice: Number.NaN } } });
  assert.equal(noCar.state, "none", "with no gas price there is no verdict to color by");
  const unread = judge(
    { status: "ready", fill: { rateMode: "flat", yourRate: 0.2 }, unreadLimits: [{ kind: "floor" }] },
    AC,
    TRIP,
  );
  assert.equal(unread.state, "none", "a minimum the app couldn't read must stop the verdict");
});

// What a network says to know about a price is said with the verdict, or in place of one.
test("a price's caution is said with or without a verdict", () => {
  const plan = { status: "ready", fill: { rateMode: "flat", yourRate: 0.2 }, caution: "Other app." };
  assert.deepEqual(judge(plan, AC, TRIP).notes, ["Other app."]);
  assert.equal(judge({ ...plan, fill: null }, AC, TRIP).reason, "Other app.");
  assert.notEqual(priceSig({ caution: "Listed: free." }), priceSig({ caution: "Listed: $2/hr." }), "two unlike prices");
});

// Charging partway beats gas when the full charge doesn't: an amber short-stop pin with its time.
test("a short stop that pays is its own pin", () => {
  const hourly = {
    status: "ready",
    fill: { rateMode: "flat", yourRate: 0.2, sessionFee: 0, timeTiers: [{ start: 120, perHour: 5 }] },
    shown: [],
    missing: [],
  };
  const trip = { ...TRIP, m: { ...TRIP.m, batteryKwh: 18, startPct: 0, targetPct: 100 }, ceiling: { chargeKw: 3.3 } };
  const j = judge(hourly, AC, trip);
  assert.ok(j.short, "a stop at two hours should be offered when the full charge isn't worth it");
  const pin = pinOf({ judged: j });
  assert.equal(pin.tone, "short", "a short stop is the light green of a small win, not a full-charge one");
  assert.match(pin.text, /⏱/, "the pin says it is a short stop, not by color alone");
  assert.match(pin.sub, /min|hr/, "the pin says how long the stop is");
  assert.equal(
    shows({ judged: j, station: AC }, { ...DEFAULT_FILTERS, show: "worth" }),
    true,
    "Worth it should show a stop that pays",
  );
});

// Worth it hides losing, unpriced and members-only chargers; All shows everything.
test("the filter shows what it says", () => {
  const at = (pct, extra = {}) => ({
    judged: {
      state: "ok",
      verdict: pct >= 5 ? "worth" : pct <= -5 ? "gas" : "close",
      savingsPct: pct,
      free: false,
      ...extra,
    },
    station: AC,
  });
  const f = (show, more = {}) => ({ ...DEFAULT_FILTERS, show, ...more });
  assert.equal(shows(at(6), f("worth")), true, "6% cheaper is worth it");
  assert.equal(shows(at(2), f("worth")), false, "a toss-up is not worth it");
  assert.equal(shows(at(-30), f("worth")), false, "a loss is not worth it");
  assert.equal(shows({ judged: { state: "none" }, station: AC }, f("worth")), false, "no verdict is not worth it");
  assert.equal(
    shows({ ...at(40), station: { ...AC, limited: true } }, f("worth")),
    false,
    "a members-only charger shows only under All",
  );
  assert.equal(shows(at(-30), f("all")), true, "All shows the red ones");
  assert.equal(shows({ judged: null, station: AC }, f("all")), true, "All shows chargers still being checked");
  assert.equal(shows(at(24.4), f("25")), false, "24.4%, shown as 24%, is not 25%+");
  assert.equal(shows(at(24.6), f("25")), true, "24.6%, shown as 25%, is 25%+, as its pin says");
  assert.equal(shows(at(31), f("custom", { customPct: 30 })), true, "Custom uses the number set");
  assert.equal(shows(at(99), f("free")), false, "Free only means a zero total");
  assert.equal(shows(at(100, { free: true }), f("free")), true, "a zero total is free");
});

// Filters read back from storage are untrusted.
test("stored filters out of range fall back to the defaults", () => {
  assert.deepEqual(cleanFilters({ show: "cheap", customPct: 140, plugs: "yes", available: 1 }), DEFAULT_FILTERS);
  assert.deepEqual(cleanFilters(null), DEFAULT_FILTERS, "nothing stored is the defaults");
  assert.equal(cleanFilters({ show: "custom", customPct: 45 }).customPct, 45, "a valid number is kept");
  assert.deepEqual(
    networkFilters({ ...DEFAULT_FILTERS, show: "free" }).free,
    true,
    "Free only asks the network for free chargers",
  );
  const others = (f) => networkFilters(cleanFilters(f)).others;
  assert.equal(others({}), true, "other networks are on for filters saved before the switch");
  assert.equal(others({ others: false }), false, "and off stays off");
  assert.equal(others({ show: "free" }), false, "their free isn't trusted, so Free only leaves them out");
});

// Every kind of pin reads without color: minus is cheaper than gas, plus pricier, ≈ a toss-up.
test("a pin never says it by color alone", () => {
  const pin = (judged) => pinOf({ judged });
  const worth = pin({ state: "ok", verdict: "worth", savingsPct: 42 });
  const gas = pin({ state: "ok", verdict: "gas", savingsPct: -30 });
  const close = pin({ state: "ok", verdict: "close", savingsPct: -2 });
  assert.equal(worth.text, "\u221242%", "worth it is a minus, cheaper than gas");
  assert.equal(gas.text, "+30%", "use gas is a plus, pricier than gas");
  assert.equal(close.text, "\u2248 +2%", "a toss-up keeps \u2248, or its plus would read as use gas");
  assert.equal(pin({ state: "ok", verdict: "worth", savingsPct: 100, free: true }).text, "Free", "free says so");
  assert.equal(pin({ state: "none" }).text, "?", "no verdict is a question mark");
  assert.equal(pin(null).text, "\u2026", "not checked yet is an ellipsis");
  for (const p of [worth, gas, close]) assert.ok(p.say.length > 3, `the ${p.tone} pin needs words for a screen reader`);
});

// A toss-up says which way it leans: minus is cheaper than gas, plus pricier.
test("a toss-up pin shows its sign", () => {
  const close = (savingsPct) => pinOf({ judged: { state: "ok", verdict: "close", savingsPct, free: false } });
  assert.equal(close(2.4).text, "\u2248 \u22122%", "2% cheaper shows a minus");
  assert.equal(close(-3.1).text, "\u2248 +3%", "3% pricier shows a plus");
  assert.equal(close(0.2).text, "\u2248 0%", "even shows no sign");
  assert.equal(close(2.4).say, "a toss-up, 2% cheaper than gas", "a screen reader hears which way, in words");
  assert.equal(close(-3.1).say, "a toss-up, 3% pricier than gas", "both ways");
});

// One charger per group is looked up, nearest first: unpriced groups, then ones marked free.
test("lookups price each group once, most needed and nearest first", () => {
  const at = (id, km, group, need = 1) => ({ provider: "chargepoint", id, lat: 37 + km / 111, lon: -122, group, need });
  const stations = [
    at("a1", 0.1, "A"),
    at("a2", 0.2, "A"),
    at("b1", 0.3, "B"),
    at("c1", 0.05, "C"),
    at("f1", 0.01, "F", 2),
    at("k1", 0.01, "K", 0),
  ];
  const order = (looked) =>
    lookupOrder(
      stations,
      { lat: 37, lon: -122 },
      new Set(looked),
      (s) => s.group,
      (s) => s.need,
    ).map((s) => s.id);
  assert.deepEqual(order([]), ["c1", "a1", "b1", "f1"], "unpriced groups nearest first, then the one marked free");
  assert.ok(!order([]).includes("a2"), "a group is looked up once, not charger by charger");
  assert.ok(!order([]).includes("k1"), "a charger with a price isn't looked up again");
  assert.deepEqual(order(["chargepoint:a1"]), ["c1", "b1", "f1"], "a group already on its way isn't asked twice");
  assert.notEqual(
    groupOf({ provider: "chargepoint", id: "1" }, {}),
    groupOf({ provider: "chargepoint", id: "2" }, {}),
    "a network with no groups prices every charger alone",
  );
});

// The estimate holds only while the plan that decides the price is the same.
test("two chargers with the same plan have the same price signature", () => {
  const a = planStationPrice(cp.quote(info(priced(KWH(0.2))), { choices: ACCOUNT }), "$", {});
  const b = planStationPrice(cp.quote(info(priced(KWH(0.2))), { choices: ACCOUNT }), "$", {});
  const c = planStationPrice(cp.quote(info(priced(KWH(0.3))), { choices: ACCOUNT }), "$", {});
  assert.equal(priceSig(a), priceSig(b), "the same price should match");
  assert.notEqual(priceSig(a), priceSig(c), "a different rate should not match");
});

// An hourly fee costs more per kWh at a slower speed, so the user's own speed is the one priced.
test("a charger is priced at the calculator's speed unless Apply would set its own", () => {
  const hourly = {
    status: "ready",
    fill: { rateMode: "flat", yourRate: 0.1, sessionFee: 0, timeTiers: [{ start: 0, perHour: 1 }] },
    shown: [],
    missing: [],
  };
  const fast = judge(hourly, AC, TRIP);
  const slow = judge(hourly, AC, { ...TRIP, m: { ...TRIP.m, powerKw: 1.4 } });
  assert.ok(
    slow.result.effective > fast.result.effective,
    "1.4 kW should cost more per kWh than 6.6 kW under an hourly fee",
  );
  const own = judge({ ...hourly, speed: { set: true, kw: 6.6 } }, AC, { ...TRIP, m: { ...TRIP.m, powerKw: 1.4 } });
  assert.equal(
    own.result.effective,
    fast.result.effective,
    "a speed the plan sets, as Apply would, replaces the calculator's",
  );
});

// Two chargers whose minimums differ do not share a price, so an estimate from one is withdrawn.
test("a different minimum or missing price is a different price", () => {
  const base = { status: "ready", fill: { rateMode: "flat", yourRate: 0.2 }, missing: [] };
  const floor = (amount) => ({
    ...base,
    shown: [{ kind: "floor", item: { amount, unit: "session", days: "all", label: "Minimum" } }],
  });
  assert.notEqual(priceSig(floor(2)), priceSig(floor(3)), "a $2 and a $3 minimum are different prices");
  const missing = (listedAs) => ({ ...base, shown: [], missing: [{ component: "parking", listedAs }] });
  assert.notEqual(
    priceSig(missing("$1/hr")),
    priceSig(missing("$2/hr")),
    "different parking prices are different prices",
  );
});

// Lookups are paced and never more than allowed at once; a busy network stops the rest.
test("the lookup queue keeps its pace and stops when the network is busy", async () => {
  let t = 0;
  let running = 0;
  let most = 0;
  const starts = [];
  const opts = {
    inFlight: 2,
    perSecond: 2,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  await runQueue(
    [1, 2, 3, 4],
    async () => {
      starts.push(t);
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
    },
    opts,
  );
  assert.ok(most <= 2, "no more than two lookups at once");
  for (let i = 1; i < starts.length; i += 1)
    assert.ok(starts[i] - starts[i - 1] >= 500, "starts at least 500 ms apart");
  const done = [];
  const busy = Object.assign(new Error("busy"), { kind: "busy" });
  const got = await runQueue(
    [1, 2, 3, 4, 5],
    async (n) => {
      done.push(n);
      if (n === 2) throw busy;
    },
    { ...opts, inFlight: 1, waits: [] },
  );
  assert.equal(got.busy, true, "a busy answer should be reported");
  assert.deepEqual(done, [1, 2], "with no waits left, nothing more starts after a busy answer");
});

// A busy network gets two more chances: everything waits 5 s, then 10 s, and a third busy stops the rest.
test("the lookup queue waits out a busy network twice, then stops", async () => {
  let t = 0;
  const busy = Object.assign(new Error("busy"), { kind: "busy" });
  const clock = { inFlight: 1, perSecond: 2, random: () => 0, now: () => t, sleep: async (ms) => (t += ms) };
  const starts = [];
  let first = true;
  const once = await runQueue(
    [1, 2, 3],
    async (n) => {
      starts.push([n, t]);
      if (first) {
        first = false;
        throw busy;
      }
    },
    clock,
  );
  assert.equal(once.busy, false, "one busy answer is waited out, not reported");
  assert.deepEqual(
    starts,
    [
      [1, 0],
      [2, 5000],
      [3, 5500],
      [1, 6000],
    ],
    "everything waits 5 s, then carries on at its pace and tries the busy one again",
  );
  t = 0;
  const tried = [];
  const always = await runQueue(
    [1, 2, 3, 4],
    async () => {
      tried.push(t);
      throw busy;
    },
    clock,
  );
  assert.equal(always.busy, true, "still busy after two waits is reported");
  assert.deepEqual(tried, [0, 5000, 15000], "it waits 5 s, then 10 s, then nothing more starts");
});

// Lookups already out when a wait began answer busy too: that is the same busy spell, not a second.
test("busy answers from lookups already out count as one", async () => {
  let t = 0;
  const busy = Object.assign(new Error("busy"), { kind: "busy" });
  let out = 0;
  let open;
  const gate = new Promise((r) => {
    open = r;
  });
  const tries = new Map();
  const got = await runQueue(
    [1, 2],
    async (n) => {
      tries.set(n, (tries.get(n) ?? 0) + 1);
      if (tries.get(n) > 1) return;
      out += 1;
      if (out === 2) open();
      await gate;
      throw busy;
    },
    { inFlight: 2, perSecond: 1000, waits: [5000], random: () => 0, now: () => t, sleep: async (ms) => (t += ms) },
  );
  assert.equal(got.busy, false, "two answers in one busy spell use one wait, and both are tried again");
  assert.deepEqual([...tries.values()], [2, 2], "each was tried a second time");
});

// Starts are spread at random between the pace and half again, never faster.
test("the lookup queue jitters its starts but never beats the pace", async () => {
  let t = 0;
  const starts = [];
  const rolls = [0, 1, 0.5, 0];
  await runQueue([1, 2, 3, 4, 5], async () => starts.push(t), {
    inFlight: 1,
    perSecond: 2,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    random: () => rolls.shift(),
  });
  const gaps = starts.slice(1).map((s, i) => s - starts[i]);
  assert.deepEqual(gaps, [500, 750, 625, 500], "each gap is the pace plus a random share of half of it");
});

// Pins that would overlap share one, led by the best; pins a pin apart stay separate.
test("overlapping pins share one, best first", () => {
  const at = (id, x, y, pct) => ({ id, x, y, pct });
  const groups = mergeNear(
    [at("a", 100, 100, 2), at("b", 110, 105, 40), at("c", 300, 100, 10)],
    (i) => i,
    (i) => i.pct,
  );
  assert.equal(groups.length, 2, "two pins 200 px apart stay two");
  assert.deepEqual(
    groups.find((g) => g.length === 2).map((i) => i.id),
    ["b", "a"],
    "the best charger leads the shared pin",
  );
  assert.equal(
    mergeNear(
      [at("a", 0, 0, 1), at("b", 0, 40, 1)],
      (i) => i,
      (i) => i.pct,
    ).length,
    2,
    "one pin above the other, not touching, stays two",
  );
});

// A zoomed-out bubble counts what the filter shows out of all known there, and says when nothing is checked yet.
test("a zoomed-out bubble counts the chargers the filter shows", () => {
  const at = (pct) => ({
    judged: { state: "ok", verdict: pct >= 5 ? "worth" : pct <= -5 ? "gas" : "close", savingsPct: pct, free: false },
    station: AC,
  });
  const f = (show) => ({ ...DEFAULT_FILTERS, show });
  const mixed = [at(40), at(10), at(-30), { judged: null, station: AC }];
  const worth = tallyOf(mixed, f("worth"), "Worth it");
  assert.equal(worth.text, "\u2713 2 of 4", "two of the four known here are worth it");
  assert.equal(worth.tone, "worth", "a bubble with a charger worth it is green");
  assert.equal(worth.say, "2 of 4 chargers here: Worth it", "the count is said in words too");
  assert.equal(tallyOf(mixed, f("25"), "25%+").text, "\u2713 1 of 4", "a stricter filter counts fewer");
  assert.equal(tallyOf(mixed, f("all"), "All").text, "\u2713 2 of 4", "All counts the worth-it ones, not everything");
  const none = tallyOf([at(-30)], f("worth"), "Worth it");
  assert.deepEqual([none.text, none.tone], ["0 of 1", "zero"], "nothing worth it is plain, not green");
  const unchecked = tallyOf([{ judged: null, station: AC }], f("worth"), "Worth it");
  assert.deepEqual([unchecked.text, unchecked.tone], ["1 \u00b7 not checked", "none"], "no price yet says so");
});

// A pin's shade follows its place among its color's pins on screen; a small gap stays a small shade change.
test("pins of one color are shaded by how they compare, gaps in proportion", () => {
  assert.deepEqual(spreadShades([8, 70]), [0, 1], "a 62-point spread uses the whole range");
  assert.deepEqual(
    spreadShades([52, 56, 58]).map((t) => Math.round(t * 100) / 100),
    [0.35, 0.55, 0.65],
    "a 6-point spread uses 30% of the range, around the middle",
  );
  assert.deepEqual(spreadShades([40]), [0.5], "one pin keeps the color's usual shade");
  assert.deepEqual(spreadShades([12, 12]), [0.5, 0.5], "equal pins share the usual shade");
  assert.equal(shadeOf("worth", 0.5).fill, "#15803d", "the middle is today's green");
});

// Relative luminance and contrast, as WCAG measures them.
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (x, y) => (Math.max(lum(x), lum(y)) + 0.05) / (Math.min(lum(x), lum(y)) + 0.05);
const full = (text) => (text === "#fff" ? "#ffffff" : text === "#000" ? "#000000" : text);
const steps = Array.from({ length: 101 }, (_, i) => i / 100);

// Every shade of every color keeps its text readable, on the light map and the dark one: at least 4.5:1.
test("every pin shade keeps its text at 4.5:1 or more", () => {
  for (const tone of ["worth", "close", "gas"]) {
    for (const t of steps) {
      const s = shadeOf(tone, t);
      assert.ok(ratio(s.fill, full(s.text)) >= 4.5, `${tone} at ${t}: ${s.fill} with ${s.text} is too faint`);
      if (s.dimFill)
        assert.ok(
          ratio(s.dimFill, s.dimText) >= 4.5,
          `${tone} at ${t} on the dark map: ${s.dimFill} with ${s.dimText}`,
        );
    }
  }
});

// One price scale: greens darken as they get cheaper, reds deepen as they get pricier, toss-ups are the pale middle.
test("the pins make one scale, palest at the price of gas", () => {
  for (const tone of ["worth", "gas"]) {
    let last = Infinity;
    for (const t of steps) {
      // 0.002: 8-bit rounding can lift one step a hair, far below what an eye sees.
      assert.ok(
        lum(shadeOf(tone, t).fill) <= last + 0.002,
        `${tone} gets darker, never noticeably lighter, along its scale`,
      );
      last = lum(shadeOf(tone, t).fill);
    }
  }
  const middle = Math.min(...steps.map((t) => lum(shadeOf("close", t).fill)));
  assert.ok(middle > lum(shadeOf("worth", 0).fill), "every toss-up is paler than the palest green");
  assert.ok(middle > lum(shadeOf("gas", 0).fill), "and than the palest red");
  const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const [cheapR, cheapG] = rgb(shadeOf("close", 1).fill);
  const [dearR, dearG] = rgb(shadeOf("close", 0).fill);
  assert.ok(cheapG > cheapR, "a toss-up leaning cheaper has a hint of green");
  assert.ok(dearR > dearG, "one leaning pricier, a hint of peach");
  for (const tone of ["close", "gas"])
    for (const t of steps)
      assert.ok(
        lum(shadeOf(tone, t).dimFill) < lum("#15803d"),
        `on the dark map a ${tone} pin stays dimmer than a green one, never glowing past it`,
      );
});

// The charger's sheet says what it is in a few lines, and leaves out what isn't known.
test("a charger's facts become the sheet's lines", () => {
  const facts = {
    ports: 2,
    plugs: ["J1772"],
    levels: ["Level 2"],
    kw: 6.6,
    kwVaries: false,
    free: 0,
    open: true,
    owner: "Santana Row - Federal Realty",
    everyone: true,
    accessibleParking: null,
  };
  assert.deepEqual(
    factLines(facts),
    [
      ["plug", "2 ports \u00b7 J1772 \u00b7 Level 2 \u00b7 6.6 kW"],
      ["now", "0 of 2 free now \u00b7 Open"],
      ["owner", "Run by Santana Row - Federal Realty"],
      ["access", "Open to everyone"],
    ],
    "plugs and power, how many are free (none is still a count), who runs it, who may use it",
  );
  assert.deepEqual(
    factLines({ ...facts, ports: 1, kwVaries: true, free: null, open: null, owner: "", everyone: null }),
    [["plug", "1 port \u00b7 J1772 \u00b7 Level 2 \u00b7 up to 6.6 kW"]],
    "unknown lines are left out, not guessed",
  );
  assert.deepEqual(factLines(null), [], "no facts yet, no lines");
});

// A saved price's details are kept, and the map's live word on free ports fills the gap.
test("a charger's facts come from its price lookup, with the map's live ones filling gaps", () => {
  const fromInfo = { ports: 2, plugs: ["J1772"], levels: ["Level 2"], kw: 6.6, free: null, owner: "Owner", open: null };
  const fromMap = { ports: 2, plugs: [], levels: [], kw: 7.2, free: 1, owner: "", open: null };
  const merged = mergeFacts(fromInfo, fromMap);
  assert.equal(merged.kw, 6.6, "the looked-up power wins over the map's");
  assert.equal(merged.free, 1, "how many are free now comes from the map, live");
  assert.deepEqual(merged.levels, ["Level 2"], "a level only the lookup knows is kept");
  assert.equal(merged.owner, "Owner", "and who runs it");
  assert.equal(mergeFacts(null, fromMap), fromMap, "a charger not looked up says what its map says");
});

// Recommended lists first the worth-it ones nothing beats on both price and distance, then the rest of them, toss-ups, then pricier, each nearest first; the other sorts do one each.
test("the list sorts by recommended, cheapest or closest", () => {
  const r = (id, pct, km) => ({ id, pct, km });
  const rows = [
    r("free5mi", 100, 5),
    r("77at1", 77, 1.2),
    r("45at0", 45, 0.3),
    r("45at0twin", 45, 0.3),
    r("45next door", 45, 0.33),
    r("dearest, nearest", -46, 0.05),
    r("as gas", 0, 0.2),
    r("shows 0%", 0.3, 0.01),
    r("3% toss-up", 3, 0.15),
    r("10at0.4", 10, 0.4),
    r("5at0.5", 5, 0.5),
    r("45at2", 45, 2),
    r("none", -Infinity, 0.1),
  ];
  const order = (how) =>
    sortRows(
      rows,
      how,
      (x) => x.pct,
      (x) => x.km,
      // As verdict() and pinOf() tell them apart: 5% either side of gas is a toss-up.
      (x) => (x.pct === -Infinity ? "none" : x.pct >= 5 ? "worth" : x.pct > -5 ? "close" : "gas"),
    ).map((x) => x.id);
  assert.deepEqual(
    order("best"),
    [
      "45at0",
      "45at0twin",
      "45next door",
      "77at1",
      "free5mi",
      "10at0.4",
      "5at0.5",
      "45at2",
      "shows 0%",
      "3% toss-up",
      "as gas",
      "dearest, nearest",
      "none",
    ],
    "the worth-it ones nothing beats lead, twins within 50 m beside their match; the other worth-it ones follow nearest first, then toss-ups, though nearer and a little cheaper than gas, then pricier ones; no price goes last",
  );
  assert.deepEqual(
    order("cheapest"),
    [
      "free5mi",
      "77at1",
      "45at0",
      "45at0twin",
      "45next door",
      "45at2",
      "10at0.4",
      "5at0.5",
      "3% toss-up",
      "shows 0%",
      "as gas",
      "dearest, nearest",
      "none",
    ],
    "cheapest first, nearer on a tie",
  );
  assert.deepEqual(
    order("closest"),
    [
      "shows 0%",
      "dearest, nearest",
      "none",
      "3% toss-up",
      "as gas",
      "45at0",
      "45at0twin",
      "45next door",
      "10at0.4",
      "5at0.5",
      "77at1",
      "45at2",
      "free5mi",
    ],
    "nearest first, priced or not",
  );
  assert.equal(cleanFilters({ sort: "random" }).sort, "best", "an unknown sort is Recommended");
});

// A charger with a parking fee, judged at `at`; `more`: anything else its info says (time zone, shared power).
const timedFee = (parkingFee, at, more = {}) =>
  judge(
    planStationPrice(
      cp.quote({ ...info(priced(KWH(0.15), { parkingFee })), timeZone: "GMT-8:00", ...more }, { choices: ACCOUNT }),
      "$",
      { speedSettable: true },
    ),
    AC,
    { ...TRIP, at },
  );
// LG Electronics, Santa Clara, as ChargePoint listed it on 2026-12-21: $3/hr parking all weekend, with a 3 hr period.
const WEEKEND = {
  durationBasedTouFee: {
    touFeeList: ["sat", "sun"].map((day) => ({ day, startTime: 0, endTime: 0, fee: { amount: 3, unit: "HOUR" } })),
    duration: 10800,
  },
};
const weekendParking = (at, timeZone = "GMT-8:00") => timedFee(WEEKEND, at, { timeZone });
const PST = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 8, mi);

// A weekend-only fee can't touch a weekday charge, so the map gives the verdict and says the fee was left out.
test("a fee charged at hours this charge misses is left out, and said", () => {
  const monday = weekendParking(PST(2026, 12, 21, 15, 46));
  assert.equal(monday.state, "ok", "a Monday afternoon charge gets a verdict");
  assert.deepEqual(
    monday.notes,
    ["Parking ($3.00/hr Sat, Sun; ChargePoint also lists a 3 hr period) doesn't apply to a charge starting now."],
    "and the sheet says which fee was left out, and why",
  );
  const saturday = weekendParking(PST(2026, 12, 26, 12, 0));
  assert.equal(saturday.state, "none", "on a Saturday it may apply, so no verdict");
  assert.match(
    saturday.result.view.sub,
    /^Not included: Parking \(.*\)\. The map can't tell if it applies, so it gives no verdict\. Check the charger's screen\.$/,
    "and the card says so in the map's words, with nothing to do under Charger",
  );
  assert.equal(
    weekendParking(PST(2026, 12, 27, 20, 0)).state,
    "none",
    "Sunday 8 PM at the charger is still the weekend, whatever the time elsewhere",
  );
  assert.equal(
    weekendParking(PST(2026, 12, 21, 15, 46), "").state,
    "none",
    "with no clock for the charger, it can't tell",
  );
});

// A fee paid at every hour can't be left out, so the card says the map can't price it rather than asking if it applies.
test("a fee charged at every hour is one the map can't price", () => {
  const allDay = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 8 * 3600, fee: { amount: 2, unit: "HOUR" } },
      { day: "alldays", startTime: 8 * 3600, endTime: 0, fee: { amount: 3, unit: "HOUR" } },
    ],
  };
  const r = timedFee(allDay, PST(2026, 12, 21, 12, 0));
  assert.equal(r.state, "none", "no verdict without the fee");
  assert.match(
    r.result.view.sub,
    /^Not included: Parking \(.*\)\. The map can't price it, so it gives no verdict\. Check the charger's screen\.$/,
    "and the card says the map can't price it",
  );
});

// With nothing to charge, the card says so: an unpriced fee doesn't take over its words.
test("a full battery's card keeps its own words beside an unpriced fee", () => {
  const r = judge(
    planStationPrice(
      cp.quote({ ...info(priced(KWH(0.15), { parkingFee: WEEKEND })), timeZone: "GMT-8:00" }, { choices: ACCOUNT }),
      "$",
      { speedSettable: true },
    ),
    AC,
    { ...TRIP, m: { ...TRIP.m, startPct: 80 }, at: PST(2026, 12, 26, 12, 0) },
  );
  assert.equal(r.state, "none", "nothing to charge gives no verdict");
  assert.match(r.result.view.headline, /Nothing to charge/, "the card says there's nothing to charge");
  assert.doesNotMatch(r.result.view.sub, /Not included/, "and its words aren't about the fee");
});

// The fee is left out only at the charger's own speed: one that may be shared could charge slower and run into the fee.
test("a fee is kept when the charger's speed isn't known", () => {
  const monday = PST(2026, 12, 21, 15, 46);
  assert.equal(timedFee(WEEKEND, monday).state, "ok", "at a known speed, the Monday charge misses the weekend fee");
  assert.equal(
    timedFee(WEEKEND, monday, { sharedPower: true }).state,
    "none",
    "with power shared between ports, the map can't be sure, so no verdict",
  );
});

// "$3/hr at other times" beside a free window is paid only outside that window.
test("a fee charged at other times than a free window is left out inside it", () => {
  const otherTimes = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 0, fee: { amount: 3, unit: "HOUR" } },
      { day: "alldays", startTime: 8 * 3600, endTime: 17 * 3600, fee: { amount: 0, unit: "HOUR" } },
    ],
  };
  const noon = timedFee(otherTimes, PST(2026, 12, 21, 12, 0));
  assert.equal(noon.state, "ok", "a charge at noon sits inside the free hours");
  assert.match(noon.notes[0], /doesn't apply to a charge starting now/, "and says the fee was left out");
  assert.equal(
    timedFee(otherTimes, PST(2026, 12, 21, 16, 30)).state,
    "none",
    "a charge at 4:30 PM runs into the paid evening, so no verdict",
  );
});

// A free window that runs past midnight is free into the next morning, not the morning of the day it starts.
test("a free window past midnight frees the next morning", () => {
  const overnight = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 0, fee: { amount: 3, unit: "HOUR" } },
      { day: "mon", startTime: 22 * 3600, endTime: 6 * 3600, fee: { amount: 0, unit: "HOUR" } },
    ],
  };
  assert.equal(
    timedFee(overnight, PST(2026, 12, 22, 2, 0)).state,
    "ok",
    "Tuesday 2 AM is inside Monday night's free window",
  );
  assert.equal(
    timedFee(overnight, PST(2026, 12, 21, 2, 0)).state,
    "none",
    "Monday 2 AM isn't: it's paid, so no verdict",
  );
  assert.equal(
    timedFee(WEEKEND, PST(2026, 12, 21, 15, 46), { timeZone: "GMT-99:99" }).state,
    "none",
    "a clock no place has can't be read, so the fee is kept",
  );
});

// A charger at $0.10/kWh with a $0.60 peak from 3 PM to 9 PM, judged at `trip.at`.
const touAt = (timeZone, trip) =>
  judge(
    planStationPrice(
      cp.quote(
        {
          ...info(
            priced({
              touFeeList: [
                { day: "alldays", startTime: 0, endTime: 0, fee: { amount: 0.1, unit: "KWH" } },
                { day: "alldays", startTime: 15 * 3600, endTime: 21 * 3600, fee: { amount: 0.6, unit: "KWH" } },
              ],
            }),
          ),
          timeZone,
        },
        { choices: ACCOUNT },
      ),
      "$",
      { speedSettable: true },
    ),
    AC,
    { ...TRIP, ...trip },
  );

// Time-of-day energy prices are read on the charger's clock, where the charge happens, not the phone's.
test("a time-of-day price is read on the charger's clock", () => {
  const peak = (timeZone) => touAt(timeZone, { at: PST(2026, 12, 21, 15, 30) });
  assert.equal(TRIP.nowMin, 12 * 60, "the phone says noon, when this charger's price is cheap");
  assert.equal(peak("GMT-8:00").verdict, "gas", "3:30 PM at the charger is its $0.60 peak, so use gas");
  assert.equal(peak("").verdict, "worth", "with no clock for the charger, the phone's noon is used");
});

// A charger's clock saved in winter moves forward an hour when the phone's does in spring.
test("a charger's clock saved before the clocks change moves with the phone's", () => {
  const was = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const april930pm = Date.UTC(2027, 3, 2, 4, 30);
    const february = Date.UTC(2027, 1, 1, 20, 0);
    assert.equal(touAt("GMT-7:00", { at: april930pm }).verdict, "worth", "looked up live at 9:30 PM, the peak is over");
    assert.equal(
      touAt("GMT-8:00", { at: april930pm, savedAt: february }).verdict,
      "worth",
      "saved in winter, the charger's clock moved forward with the phone's, so it's 9:30 PM there too",
    );
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

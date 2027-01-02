// The ChargePoint provider: what it sends, how it reads ChargePoint's
// answers, and the prices it can and can't stand behind. The network is a
// stand-in `fetch`; the answers are shaped like the real ones (Twin Creeks,
// saved from driver.chargepoint.com, and the public Vancouver set).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as cp from "../js/providers/chargepoint.js";

// A station/info answer around a stationPrice, AC 6.6 kW, power not shared.
const info = (stationPrice, extra = {}) => ({
  deviceId: 5420851,
  name: ["TWIN CREEKS", "D - TWIN CREEKS"],
  portsInfo: { ports: [{ level: "L2", displayLevel: "AC", powerRange: { max: "6.6", unit: "kW" } }] },
  sharedPower: false,
  reducedPower: false,
  stationPrice,
  ...extra,
});
// Twin Creeks as ChargePoint listed it (the user's console read, E1).
const TWIN = {
  currencyCode: "USD",
  priceSetBy: "Twin Creeks Sunnyvale",
  energyFee: { fixedFee: { amount: 3, unit: "HOUR" } },
  minFee: { amount: 3.49 },
  guestFee: { amount: 0.99, unit: "SESSION" },
  serviceFee: { amount: 0.49, unit: "SESSION" },
};
const kinds = (q, kind) => q.read.items.filter((i) => i.kind === kind);
const sessionTotal = (q) => kinds(q, "session").reduce((s, i) => s + i.amount, 0);

// A stand-in network: answers per URL, and a log of what was asked and how.
function net(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const a = await answer(url, init, calls.length);
    if (a instanceof Error) throw a;
    return {
      ok: a.status === undefined || (a.status >= 200 && a.status < 300),
      status: a.status ?? 200,
      json: async () => a.body,
    };
  };
  return { fetch, calls };
}
// Chargers about 11 m apart, starting at `at`, the point searched from.
const SUNNYVALE = { lat: 37.41, lon: -122 };
const VANCOUVER = { lat: 49.26, lon: -123.11 };
const LIST = (ids, at = SUNNYVALE) => ({
  station_list: {
    stations: ids.map((id, i) => ({
      device_id: id,
      name1: "SITE",
      name2: `C${i}`,
      lat: at.lat + i / 10000,
      lon: at.lon,
      max_power: { max: 6.6 },
      display_level: "AC",
    })),
  },
});

// --- What is sent ---------------------------------------------------------------

// Only the exact https ChargePoint station page names a station; look-alikes are text.
test("a station link is read only from the exact https ChargePoint station page", () => {
  assert.deepEqual(
    cp.linkStation("look: https://driver.chargepoint.com/stations/5420851 here"),
    { provider: "chargepoint", id: "5420851", host: null },
    "the station's number should be read from its page link",
  );
  assert.equal(
    cp.linkStation("https://driver.chargepoint.com/stations/5420851/").id,
    "5420851",
    "a trailing slash is the same page",
  );
  for (const link of [
    "http://driver.chargepoint.com/stations/5420851",
    "https://driver.chargepoint.com.evil.example/stations/5420851",
    "https://evil.example/driver.chargepoint.com/stations/5420851",
    "https://driver.chargepoint.com/stations/5420851/edit",
    "https://driver.chargepoint.com/mapCenter/37.4/-121.9/18",
  ])
    assert.equal(cp.linkStation(link), null, `"${link}" must not be looked up`);
});

// The point sent is rounded to about 100 m, never the phone's exact fix.
test("the station-list request carries the location rounded to 3 decimals", () => {
  const url = cp.listUrl("us", { lat: 37.4146517, lon: -121.9997406 }, 2);
  const query = JSON.parse(decodeURIComponent(url.split("?")[1])).station_list;
  assert.deepEqual(
    [query.reference_lat, query.reference_lon],
    [37.415, -122],
    "the reference point should be rounded to 3 decimals",
  );
  assert.ok(
    !url.includes("37.41465") && !url.includes("121.99974"),
    "the exact coordinates must not appear anywhere in the request",
  );
});

// The Canadian server is asked only where Canada could be; outside North America nothing is.
test("which servers are asked depends on where the user is", () => {
  assert.deepEqual(cp.hostsFor({ lat: 37.41, lon: -122 }), ["us"], "California is the US server's only");
  assert.deepEqual(
    cp.hostsFor({ lat: 49.26, lon: -123.11 }),
    ["us", "ca"],
    "north of 41.6 degrees both servers are asked",
  );
  assert.deepEqual(cp.hostsFor({ lat: 48.86, lon: 2.35 }), [], "Paris is not served, so nothing is sent");
});

// Every request leaves the user's ChargePoint login, the page and redirects behind.
test("requests go without credentials, referrer, cache or redirects", async () => {
  const { fetch, calls } = net(() => ({ body: info(TWIN) }));
  await cp.stationInfo({ id: "5420851", host: "us" }, { fetch });
  const init = calls[0].init;
  assert.equal(init.credentials, "omit", "a ChargePoint login cookie must never be sent");
  assert.equal(init.referrerPolicy, "no-referrer", "the page the user is on must not be sent");
  assert.equal(init.redirect, "error", "a redirect could lead anywhere, so it must fail");
  assert.equal(init.cache, "no-store", "a station's price must not come from an old cached answer");
});

// --- Reading answers --------------------------------------------------------------

// An answer about another charger is refused, not shown as this one's price.
test("an answer for a different charger is invalid", async () => {
  const { fetch } = net(() => ({ body: info(TWIN, { deviceId: 1 }) }));
  await assert.rejects(
    cp.stationInfo({ id: "5420851", host: "us" }, { fetch }),
    (e) => e.kind === "invalid",
    "another charger's price must not be used",
  );
});

// A pasted link names no server, so the US one is asked first, then the Canadian one.
test("a linked station is looked for on the US server, then the Canadian one", async () => {
  const { fetch, calls } = net((url) => (url.includes("mc-us") ? { status: 404, body: {} } : { body: info(TWIN) }));
  const found = await cp.stationInfo({ id: "5420851", host: null }, { fetch });
  assert.equal(found.deviceId, 5420851, "the Canadian server's answer should be used");
  assert.deepEqual(
    calls.map((c) => new URL(c.url).hostname),
    ["mc-us.chargepoint.com", "mc-ca.chargepoint.com"],
    "the US server first, then Canada",
  );
});

// What a nearby search asks: each server's list, and the US map for partner networks' chargers.
const asked = (calls) =>
  calls.map((c) => `${new URL(c.url).hostname.slice(0, 5)} ${c.url.includes("map_data") ? "map" : "list"}`);
// A map with nothing on it beside a station list.
const NO_PARTNERS = { body: { map_data: { summaries: [] } } };

// Busy means busy: each question once, no automatic retry.
test("a busy answer is reported once and not retried", async () => {
  const { fetch, calls } = net(() => ({ status: 429, body: {} }));
  await assert.rejects(
    cp.nearby({ lat: 37.41, lon: -122 }, { fetch }),
    (e) => e.kind === "busy",
    "a 429 should be reported as busy",
  );
  assert.deepEqual(asked(calls), ["mc-us list", "mc-us map"], "a busy server must not be asked again on its own");
});

// One server failing leaves the other's chargers, marked as maybe incomplete.
test("one server failing still lists the other's chargers, marked partial", async () => {
  const { fetch } = net((url) =>
    url.includes("mc-us") ? { status: 500, body: {} } : { body: LIST([1, 2], VANCOUVER) },
  );
  const found = await cp.nearby({ lat: 49.26, lon: -123.11 }, { fetch });
  assert.deepEqual(
    found.stations.map((s) => s.id).sort(),
    ["1", "2"],
    "the Canadian server's chargers should be listed",
  );
  assert.equal(found.partial, true, "the list should say some chargers may be missing");
});

// A server that doesn't answer in time is left out, not waited for.
test("a server past its deadline is left out of the list", async () => {
  const { fetch } = net((url) => (url.includes("mc-us") ? new Promise(() => {}) : { body: LIST([7], VANCOUVER) }));
  const found = await cp.nearby({ lat: 49.26, lon: -123.11 }, { fetch, deadlineMs: 30 });
  assert.deepEqual(
    found.stations.map((s) => s.id),
    ["7"],
    "the answering server's chargers should be listed",
  );
  assert.equal(found.partial, true, "the list should say a server didn't answer");
});

// The user is at the charger, so only chargers within half a mile are listed, from one search.
test("a nearby search asks once and lists only chargers within half a mile", async () => {
  const body = LIST([1, 2, 3]);
  body.station_list.stations[1].lat = SUNNYVALE.lat + 0.0069; // about 770 m north
  body.station_list.stations[2].lat = SUNNYVALE.lat + 0.0076; // about 850 m north
  const { fetch, calls } = net((url) => (url.includes("map_data") ? NO_PARTNERS : { body }));
  const found = await cp.nearby(SUNNYVALE, { fetch });
  assert.deepEqual(asked(calls), ["mc-us list", "mc-us map"], "the search must not widen past half a mile");
  assert.deepEqual(
    found.stations.map((s) => s.id),
    ["1", "2"],
    "a charger past half a mile must be left out, one just inside kept",
  );
  assert.ok(found.km > 0.79 && found.km < 0.81, "the reach reported should be half a mile");
});

// --- How the user starts ----------------------------------------------------------

// ChargePoint's fees depend on how the user starts, so nothing is priced until they say.
test("a station with a service or guest fee asks how the user starts", () => {
  const q = cp.quote(info(TWIN));
  assert.equal(q.status, "needsChoice", "the fee can't be known without the answer");
  assert.deepEqual(
    q.choices[0].options.map((o) => o.id),
    ["account", "card", "other"],
    "the three ways to start should be offered",
  );
});

// The app's lower service fee and minimum apply only to the exact FAQ pair.
test("with the ChargePoint app the service fee and minimum are the app's", () => {
  const q = cp.quote(info(TWIN), { choices: { start: "account" } });
  assert.equal(q.status, "ready", "with the answer the price is known");
  assert.equal(sessionTotal(q), 0.25, "the app pays $0.25 where guests pay $0.49 (AC)");
  assert.equal(
    kinds(q, "floor")[0].amount,
    3.25,
    "the $3.49 minimum includes the guest service fee, so the app's is $3.25",
  );
});

// A bank card pays the guest's service fee and the guest fee on top.
test("tapping a bank card adds the guest fee to the guest service fee", () => {
  const q = cp.quote(info(TWIN), { choices: { start: "card" } });
  assert.equal(Math.round(sessionTotal(q) * 100) / 100, 1.48, "$0.49 service fee + $0.99 guest fee");
  assert.equal(kinds(q, "floor")[0].amount, 3.49, "the guest's minimum is the one ChargePoint lists");
});

// Another network's card is priced by that network, which ChargePoint's map doesn't show.
test("another network's app or card leaves the price unknown", () => {
  const q = cp.quote(info(TWIN), { choices: { start: "other" } });
  assert.equal(q.status, "unsupported", "ChargePoint's map can't price another network's card");
});

// A free station still charges a guest fee whose currency ChargePoint doesn't give.
test("a free station tapped with a bank card isn't priced as free", () => {
  const q = cp.quote(info({ free: true, guestFee: { amount: 1, unit: "SESSION" } }), { choices: { start: "card" } });
  assert.equal(q.status, "unsupported", "the guest fee may apply, so the charge isn't known to be free");
  assert.equal(
    cp.quote(info({ free: true, guestFee: { amount: 1, unit: "SESSION" } }), { choices: { start: "account" } }).status,
    "ready",
    "with the app a free station is free",
  );
});

// --- Prices it can't stand behind ----------------------------------------------------

// Parking charged at some hours or after a period is listed as missing, never filled or zeroed.
test("time-of-day and period parking are missing, and leave station time incomplete", () => {
  for (const parkingFee of [
    {
      touFeeList: [
        { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 10, unit: "HOUR" } },
        { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 0, unit: "HOUR" } },
      ],
    },
    {
      durationBasedTouFee: {
        duration: 7200,
        touFeeList: [{ day: "alldays", startTime: 0, endTime: 0, fee: { amount: 5, unit: "HOUR" } }],
      },
    },
    {
      chargingBasedTouFee: {
        gracePeriod: 300,
        touFeeList: [{ day: "alldays", startTime: 25200, endTime: 82800, fee: { amount: 0.05, unit: "MINUTE" } }],
      },
    },
  ]) {
    const q = cp.quote(
      info({ currencyCode: "CAD", energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } }, parkingFee }),
    );
    assert.equal(q.status, "partial", `${Object.keys(parkingFee)[0]} should leave the price partial`);
    assert.equal(q.missing.length, 1, `${Object.keys(parkingFee)[0]} should be listed as not included`);
    assert.equal(q.complete.time, false, "station time must not be zeroed while parking is missing");
    assert.equal(kinds(q, "time").length, 0, "the missing parking must not be filled as station time");
  }
});

// Energy that changes by day can't be one schedule, so it is missing and kept as the user had it.
test("energy that differs by day is missing, not filled", () => {
  const q = cp.quote(
    info({
      currencyCode: "USD",
      energyFee: {
        touFeeList: [
          { day: "mon", startTime: 0, endTime: 0, fee: { amount: 0.3, unit: "KWH" } },
          { day: "sat", startTime: 0, endTime: 0, fee: { amount: 0.5, unit: "KWH" } },
        ],
      },
    }),
  );
  assert.equal(q.missing[0]?.component, "energy", "the energy price should be listed as not included");
  assert.equal(q.missing[0].addable, false, "an energy price can't be added to station time");
  assert.equal(q.complete.energy, false, "the user's energy rate must be kept");
});

// A zero flat fee by the hour is nothing at all, not a price part we can't read.
test("a zero hourly flat fee is ignored", () => {
  const q = cp.quote(
    info({
      currencyCode: "USD",
      energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } },
      flatFee: { amount: 0, unit: "HOUR", duration: 3600 },
    }),
  );
  assert.equal(q.status, "ready", "a zero fee must not make the price incomplete");
  assert.equal(q.complete.session, true, "the session fees are still known");
});

// A guest fee or a tax alone is not the price of charging.
test("an answer with no energy or parking price is invalid, not free", () => {
  for (const sp of [
    { currencyCode: "USD", guestFee: { amount: 1, unit: "SESSION" } },
    { currencyCode: "CAD", taxes: [{ name: "GST", percent: 5 }] },
    { currencyCode: "USD", minFee: { amount: 2 } },
  ]) {
    assert.equal(
      cp.quote(info(sp), { choices: { start: "account" } }).status,
      "invalid",
      `${Object.keys(sp)[1]} alone must not read as a free charge`,
    );
  }
});

// Without a currency the amounts can't be filled at all.
test("prices with no currency are invalid", () => {
  assert.equal(
    cp.quote(info({ energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } } })).status,
    "invalid",
    "an amount in an unknown currency must not be filled",
  );
});

// A part ChargePoint lists that this reader doesn't know may cost money, so nothing is filled.
test("a price part this reader doesn't know leaves the price unknown", () => {
  const sp = {
    currencyCode: "USD",
    energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } },
    flatFee: { amount: 1, unit: "SESSION" },
  };
  for (const [what, extra] of [
    ["an unknown energy part", { energyFee: { ...sp.energyFee, surgeFee: { amount: 1 } } }],
    [
      "parking priced per kWh",
      { parkingFee: { touFeeList: [{ day: "alldays", startTime: 0, endTime: 0, fee: { amount: 0.1, unit: "KWH" } }] } },
    ],
    [
      "a duration fee with no duration",
      { parkingFee: { durationBasedFee: { initialFee: { amount: 1.5, unit: "HOUR" }, nextFee: {} } } },
    ],
    ["a tax in hours", { taxes: [{ name: "Tax", percent: 7, amount: 7, unit: "HOUR" }] }],
    ["a minimum per hour", { minFee: { amount: 5, unit: "HOUR" } }],
    ["a maximum in an unknown unit", { maxFee: { amount: 5, unit: "KWH" } }],
    [
      "a window from noon to noon",
      {
        energyFee: {
          touFeeList: [{ day: "alldays", startTime: 43200, endTime: 43200, fee: { amount: 0.3, unit: "KWH" } }],
        },
      },
    ],
  ]) {
    const q = cp.quote(info({ ...sp, ...extra }));
    assert.equal(q.status, "invalid", `${what} must leave the price unknown, not partly filled`);
    assert.ok(
      q.notes.some((n) => /can't read/.test(n)),
      `the user should be told about ${what}`,
    );
  }
  assert.equal(
    cp.quote(info({ ...sp, taxes: [{ name: "GST 5%", percent: 5, amount: 5, unit: "PERCENT" }] })).status,
    "ready",
    "a tax as ChargePoint sends it is read",
  );
});

// Money in a currency the calculator doesn't use, or "free" beside a fee, is no price.
test("an unsupported currency or a contradictory free station is invalid", () => {
  assert.equal(
    cp.quote(info({ free: true, minFee: { amount: 2 }, guestFee: { amount: 1, unit: "SESSION" } }), {
      choices: { start: "account" },
    }).status,
    "invalid",
    "free with a $2 minimum can't both be true",
  );
  assert.equal(
    cp.quote(info({ currencyCode: "XYZ", energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } } })).status,
    "invalid",
    "XYZ prices must not be filled as dollars",
  );
  assert.equal(
    cp.quote(info({ free: true, energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } }, currencyCode: "USD" })).status,
    "invalid",
    "free and $0.30/kWh can't both be true",
  );
});

// A free station's guest fee is shown without a currency ChargePoint never gave.
test("a free station's guest fee is shown without a currency symbol", async () => {
  const { planPriceFill, describePlan } = await import("../js/priceText.js");
  const q = cp.quote(info({ free: true, guestFee: { amount: 1, unit: "SESSION" } }), { choices: { start: "account" } });
  const words = describePlan(planPriceFill(q.read, "C$"), "C$");
  assert.ok(
    words.shown.some((l) => /^Guest fee: 1 per session \(the currency isn't given\)/.test(l)),
    "the amount must not be shown as C$",
  );
});

// A guest fee by the hour isn't a session fee, so it is not added as one (E25b).
test("a guest fee in the wrong unit is not added as a session fee", () => {
  const q = cp.quote(info({ ...TWIN, guestFee: { amount: 3, unit: "HOUR" } }), { choices: { start: "card" } });
  assert.notEqual(Math.round(sessionTotal(q) * 100) / 100, 3.49, "an hourly guest fee must not be added per session");
  assert.equal(q.status, "invalid", "a guest fee we can't read leaves the price unknown");
});

// A port without a kW figure, or in another unit, leaves the speed unknown.
test("the speed is known only when every port gives it in kW", () => {
  const ports = (list) => ({
    portsInfo: {
      ports: list.map((max, i) => ({
        level: "L2",
        displayLevel: "AC",
        powerRange: i === 2 ? { max, unit: "W" } : { max, unit: "kW" },
      })),
    },
  });
  assert.equal(
    cp.quote(info(TWIN, ports(["7.2", "7.2"])), { choices: { start: "account" } }).station.powerKw,
    7.2,
    "two ports at 7.2 kW: 7.2",
  );
  assert.equal(
    cp.quote(info(TWIN, ports(["7.2", undefined])), { choices: { start: "account" } }).station.powerKw,
    null,
    "a port with no figure leaves it unknown",
  );
  assert.equal(
    cp.quote(info(TWIN, ports(["7.2", "7.2", "7200"])), { choices: { start: "account" } }).station.powerKw,
    null,
    "a figure in W isn't a kW speed",
  );
});

// A cap for a period is shown as that, never as the most a session costs.
test("a maximum per period is labelled with its period", () => {
  const q = cp.quote(
    info({
      currencyCode: "USD",
      energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } },
      maxFee: { amount: 25, unit: "HOUR", duration: 18000 },
    }),
  );
  assert.match(kinds(q, "cap")[0].label, /per 5 hr/, "the 5-hour period should be in its label");
});

// The station's speed facts come from its ports and ChargePoint's flags.
test("the station's speed facts are read from its ports", () => {
  const q = cp.quote(info(TWIN), { choices: { start: "account" } });
  assert.deepEqual(
    [q.station.level, q.station.powerKw, q.station.shared, q.station.reduced],
    ["ac", 6.6, false, false],
    "an AC 6.6 kW port, power not shared or reduced",
  );
  const unflagged = cp.quote(info(TWIN, { sharedPower: undefined }), { choices: { start: "account" } });
  assert.equal(unflagged.station.shared, null, "a missing flag is unknown, never assumed false");
});

// --- Round 9: what is sent again ---------------------------------------------------

// Look farther asks for a wider reach, and chargers out to it are listed.
test("a nearby search asked to look farther lists chargers out to that reach", async () => {
  const body = LIST([1, 2]);
  body.station_list.stations[1].lat = SUNNYVALE.lat + 0.0076; // about 850 m north
  const { fetch } = net(() => ({ body }));
  const found = await cp.nearby(SUNNYVALE, { fetch, km: 3.2 });
  assert.deepEqual(
    found.stations.map((s) => s.id),
    ["1", "2"],
    "a charger past half a mile must be listed when looking farther",
  );
  assert.equal(found.km, 3.2, "the reach reported should be the one asked for");
});

// A busy server beside an empty one is the answer, and no server is asked twice.
test("a busy server beside an empty one is reported busy, each asked once", async () => {
  const { fetch, calls } = net((url) => (url.includes("mc-us") ? { status: 429, body: {} } : { body: LIST([]) }));
  await assert.rejects(
    cp.nearby({ lat: 49.26, lon: -123.11 }, { fetch }),
    (e) => e.kind === "busy",
    "with nothing found, the busy server is the answer",
  );
  assert.deepEqual(asked(calls), ["mc-us list", "mc-ca list"], "each asked once, and no partners' map in Canada");
});

// A server that failed means an empty list may be incomplete, and the list says so.
test("an empty list beside a failed server is reported partial", async () => {
  const { fetch } = net((url) => (url.includes("mc-us") ? { status: 500, body: {} } : { body: LIST([]) }));
  const found = await cp.nearby({ lat: 49.26, lon: -123.11 }, { fetch });
  assert.deepEqual([found.stations.length, found.partial], [0, true], "no chargers, and a server didn't answer");
});

// Only "not found here" sends a linked station's question on to the next server.
test("a linked station is asked of the next server only after a not-found", async () => {
  for (const status of [429, 500]) {
    const { fetch, calls } = net(() => ({ status, body: {} }));
    await assert.rejects(cp.stationInfo({ id: "5420851", host: null }, { fetch }), `a ${status} should end the lookup`);
    assert.equal(calls.length, 1, `a ${status} must not send the number to the Canadian server too`);
  }
});

// The deadline stops the request itself, not just the waiting.
test("a request past its deadline is aborted", async () => {
  let signal = null;
  const fetch = (_url, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  await assert.rejects(
    cp.stationInfo({ id: "5420851", host: "us" }, { fetch, deadlineMs: 20 }),
    (e) => e.kind === "slow",
    "a slow answer should be reported as slow",
  );
  assert.equal(signal.aborted, true, "the request should be stopped, not left running");
});

// The consent is read before the search goes out.
test("no search is sent once the consent is gone", async () => {
  const { fetch, calls } = net(() => ({ body: LIST([1]) }));
  await assert.rejects(
    cp.nearby(SUNNYVALE, { fetch, allowed: () => false }),
    (e) => e.name === "AbortError",
    "the search should stop",
  );
  assert.equal(calls.length, 0, "no request may go after the consent was withdrawn");
});

// A server switched off is never asked.
test("a server switched off is not asked", () => {
  const was = cp.LIVE.ca;
  cp.LIVE.ca = false;
  try {
    assert.deepEqual(
      cp.hostsFor({ lat: 49.26, lon: -123.11 }),
      ["us"],
      "the Canadian server must not be asked while it is off",
    );
  } finally {
    cp.LIVE.ca = was;
  }
});

// An empty fee object is a part this reader can't read, not one that isn't there.
test("an empty fee object leaves the price unknown", () => {
  for (const sp of [
    { energyFee: {}, parkingFee: { fixedFee: { amount: 2, unit: "HOUR" } } },
    { energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } }, parkingFee: {} },
  ]) {
    assert.equal(
      cp.quote(info({ currencyCode: "USD", ...sp })).status,
      "invalid",
      `${JSON.stringify(sp)} must not read as a complete $0 part`,
    );
  }
});

// An all-day price beside time windows is said to be for the other times.
test("an all-day parking price beside windows is labelled as the other times", () => {
  const q = cp.quote(
    info({
      currencyCode: "CAD",
      energyFee: { fixedFee: { amount: 0.3, unit: "KWH" } },
      parkingFee: {
        touFeeList: [
          { day: "alldays", startTime: 0, endTime: 0, fee: { amount: 1, unit: "HOUR" } },
          { day: "alldays", startTime: 21600, endTime: 79200, fee: { amount: 2, unit: "HOUR" } },
        ],
      },
    }),
  );
  assert.match(q.missing[0].listedAs, /C\$1\.00\/hr at other times/, "the $1 is the price outside 6 AM–10 PM");
});

// --- The charger map ---------------------------------------------------------------

const BOX = { south: 37.32841, west: -121.89723, north: 37.34159, east: -121.87897 };
const mapQuery = (url) => JSON.parse(decodeURIComponent(url.split("?")[1])).map_data;

// The map's box leaves the phone rounded, and the filters are ChargePoint's own.
test("the map request carries a rounded box and the map's filters", () => {
  const q = mapQuery(
    cp.mapUrl("us", BOX, { free: true, plugs: ["j1772"], available: false }, { width: 390, height: 500 }),
  );
  assert.deepEqual(
    [q.sw_lat, q.sw_lon, q.ne_lat, q.ne_lon],
    [37.328, -121.897, 37.342, -121.879],
    "edges rounded to 3 decimals",
  );
  assert.equal(q.filter.price_free, true, "Free only asks for free chargers");
  assert.equal(q.filter.connector_l1 && q.filter.connector_l2, true, "J1772 asks for Level 1 and Level 2");
  assert.equal(q.filter.dc_fast_charging, false, "DC chargers are not asked for");
  assert.match(
    cp.mapUrl("us", BOX, {}, { width: 390, height: 500 }),
    /^https:\/\/mc-us\.chargepoint\.com\/map-prod\/get\?/,
    "the map asks the path that lists starting prices",
  );
  assert.equal(
    q.screen_width,
    Math.round((BOX.east - BOX.west) * 60000),
    "a street box is asked big enough for single chargers (60,000 px a degree)",
  );
  const wide = { south: 37.36, west: -122.06, north: 37.43, east: -121.92 };
  const out = mapQuery(cp.mapUrl("us", wide, {}, { width: 390, height: 500 }));
  assert.equal(out.screen_width, 8192, "a zoomed-out box is asked as a bigger screen, up to 8,192 px");
  assert.equal(out.screen_height, Math.round(500 * (8192 / 390)), "keeping the map's shape");
  const tiny = mapQuery(cp.mapUrl("us", BOX, {}, { width: 4000, height: 3000 }));
  assert.equal(tiny.screen_width, 8000, "never less than twice the map's own size");
  const country = mapQuery(
    cp.mapUrl("us", { south: 24.5, west: -125, north: 49.5, east: -66.5 }, {}, { width: 1100, height: 730 }),
  );
  assert.deepEqual(
    [country.screen_width, country.screen_height],
    [1100, 730],
    "a box too wide for single chargers at any size is asked at the map's own, so its clusters don't pile up",
  );
});

// Single chargers become pins; clusters become counts; anything unreadable is left out.
test("a map answer is read into chargers or clusters", () => {
  const read = cp.readMapData(
    {
      map_data: {
        stations: [
          {
            device_id: 126329,
            lat: 37.33,
            lon: -121.88,
            name1: "SAN JOSE",
            name2: "EE STATION 1",
            address1: "50 N 4th St",
            city: "San Jose",
            max_power: { max: 6.6 },
            display_level: "AC",
            payment_type: "paid",
            access_restriction: "NONE",
          },
          { device_id: "x", lat: 37.33, lon: -121.88 },
          { device_id: 2, lat: "no", lon: -121.88 },
          {
            device_id: 3,
            lat: 37.33,
            lon: -121.88,
            display_level: "DC Fast",
            payment_type: "free",
            access_restriction: "PRIVATE",
          },
        ],
      },
    },
    "us",
  );
  assert.equal(read.stations.length, 2, "a charger with no id or no position can't be a pin");
  assert.deepEqual(
    [read.stations[0].id, read.stations[0].dc, read.stations[0].free, read.stations[0].limited],
    ["126329", false, false, false],
    "a paid AC public charger",
  );
  assert.deepEqual(
    [read.stations[1].dc, read.stations[1].free, read.stations[1].limited],
    [true, true, true],
    "a free DC private one",
  );
  const ported = cp.readMapData(
    {
      map_data: {
        stations: [
          {
            device_id: 9,
            lat: 37.33,
            lon: -121.88,
            max_power: { max: 6.6 },
            display_level: "AC",
            access_restriction: "NONE",
            ports: [
              { port_type: 3, status_v2: "available", parking_accessibility: "NONE" },
              { port_type: 3, status_v2: "in_use", parking_accessibility: "NONE" },
            ],
          },
        ],
      },
    },
    "us",
  ).stations[0];
  assert.deepEqual(
    [ported.facts.ports, ported.facts.plugs, ported.facts.kw, ported.facts.free, ported.facts.everyone],
    [2, ["J1772"], 6.6, 1, true],
    "the map's own words say what a charger is and how many ports are free now",
  );
  const blobs = cp.readMapData(
    { map_data: { blobs: [{ lat: 37.3, lon: -121.9, port_count: { available: 4, in_use: 2, other: 0 } }] } },
    "us",
  );
  assert.deepEqual(blobs.clusters, [{ lat: 37.3, lon: -121.9, count: 6 }], "a cluster keeps its place and port count");
  assert.equal(
    cp.readMapData({ station_list: {} }, "us"),
    null,
    "an answer that isn't a map is not read as an empty one",
  );
});

// map-prod/get lists chargers and clusters together, names and address nested, with starting prices.
test("an older map answer is read the same, with each charger's starting price", () => {
  const charger = (device_id, pricing, extra = {}) => ({
    device_id,
    lat: 37.33,
    lon: -121.88,
    station_name: ["SAN JOSE", `EE STATION ${device_id}`],
    address: { address1: "50 N 4th St", city: "San Jose", state_name: "California" },
    display_level: "AC",
    payment_type: "paid",
    currency_iso_code: "USD",
    pricing,
    ...extra,
  });
  const read = cp.readMapData(
    {
      map_data: {
        summaries: [
          charger(1, "0.22000/kwh"),
          charger(2, "2.00000/hr", { currency_iso_code: "CAD" }),
          charger(3, "2.00/24hr"),
          charger(4, "pricing_detail"),
          charger(5, "pricing_free", { payment_type: "free", currency_iso_code: undefined }),
          charger(6, "0.30/session"),
          charger(7, "0.30/kwh", { currency_iso_code: "XYZ" }),
          { lat: 37.4, lon: -122.1, ne_lat: 37.41, sw_lat: 37.39, port_count: { available: 1, in_use: 2, other: 0 } },
        ],
      },
    },
    "us",
  );
  const [first] = read.stations;
  assert.deepEqual(
    [first.site, first.label, first.address],
    ["SAN JOSE", "EE STATION 1", "50 N 4th St, San Jose"],
    "names and address read as from v2",
  );
  assert.deepEqual(
    read.stations.map((s) => s.startPrice),
    [
      { amount: 0.22, per: "kwh", currency: "$" },
      { amount: 2, per: "hour", currency: "C$" },
      { amount: 2, per: "day", currency: "$" },
      null,
      null,
      null,
      null,
    ],
    "a fee per kWh, hour or day in a known currency is a starting price; anything else is none",
  );
  assert.deepEqual(read.clusters, [{ lat: 37.4, lon: -122.1, count: 3 }], "an entry with no charger id is a cluster");
});

// Chargers are grouped as likely the same price only where the price check found that held.
test("chargers group by place, type and name less their number", () => {
  const s = (site, label, extra = {}) => ({
    host: "us",
    address: "3060 Olsen Drive, San Jose",
    dc: false,
    powerKw: 6.6,
    free: false,
    site,
    label,
    ...extra,
  });
  const g = (a, b) => cp.priceGroup(a) === cp.priceGroup(b);
  assert.ok(
    g(s("SAN JOSE", "EE STATION 1"), s("SAN JOSE", "EE STATION 4")),
    "numbered chargers of one bank share a group",
  );
  assert.ok(
    g(s("SAN JOSE", "CITY HALL 1W"), s("SAN JOSE", "CITY HALL 1N")),
    "a number with a letter is still a number",
  );
  assert.ok(g(s("SHC.", "HPG STF 9&10"), s("SHC.", "HPG STF 12&13")), "paired numbers are numbers");
  // Santana Row: one address, one owner, three prices, by garage level (93-charger check, 2026-12-20).
  assert.ok(
    !g(s("700 NETAPPS", "P4 STATION 02"), s("700 NETAPPS", "P5 STATION 04")),
    "different garage levels stay apart",
  );
  assert.ok(!g(s("700 NETAPPS", "P4 STATION 02"), s("700 SANTANA ROW", "P2 STATION 03")), "different banks stay apart");
  assert.ok(!g(s("A", "STATION 1"), s("A", "STATION 2", { free: true })), "free and paid stay apart");
  assert.ok(!g(s("A", "STATION 1"), s("A", "STATION 2", { dc: true })), "AC and DC stay apart");
  assert.ok(!g(s("A", "STATION 1"), s("A", "STATION 2", { address: "1 Other St" })), "different addresses stay apart");
  assert.ok(
    !g(s("A", "STATION 1", { plugTypes: "3" }), s("A", "STATION 2", { plugTypes: "1+3" })),
    "different plugs stay apart",
  );
  assert.ok(!g(s("A", "STATION 1"), s("A", "STATION 2", { limited: true })), "public and restricted stay apart");
  assert.ok(!g(s("A", "STATION 1"), s("A", "STATION 2", { network: "Other" })), "different networks stay apart");
  assert.equal(cp.priceGroup(s("A", "STATION 1", { address: "" })), null, "no address, no group");
  assert.equal(cp.priceGroup(s("ChargePoint charger", "")), null, "no name, no group");
});

// The map search asks each covering server once, merges, and says when one failed.
test("the map search merges the servers' answers", async () => {
  const one = (id) => ({ device_id: id, lat: 49.26, lon: -123.11, display_level: "AC" });
  const { fetch, calls } = net((url) =>
    url.startsWith(cp.HOSTS.us) ? { body: { map_data: { stations: [one(1), one(2)] } } } : { status: 500 },
  );
  const box = { south: 49.25, west: -123.12, north: 49.27, east: -123.1 };
  const got = await cp.mapSearch(box, { plugs: ["j1772"] }, { fetch, size: { width: 400, height: 400 } });
  assert.equal(new Set(calls.map((c) => new URL(c.url).host)).size, 2, "north of 41.6 degrees both servers are asked");
  assert.deepEqual(
    got.stations.map((s) => s.id),
    ["1", "2"],
    "the answering server's chargers are listed",
  );
  assert.equal(got.partial, true, "a failed server is reported, so the map can say some may be missing");
  const full = net(() => ({
    body: { map_data: { stations: Array.from({ length: 1000 }, (_, i) => one(i + 1)) } },
  }));
  const south = { south: 37.3, west: -121.9, north: 37.32, east: -121.88 };
  const most = await cp.mapSearch(south, {}, { fetch: full.fetch, size: { width: 400, height: 400 } });
  assert.equal(most.partial, true, "1,000 chargers is ChargePoint's most, so some may be missing");
  await assert.rejects(
    cp.mapSearch(box, {}, { fetch, size: { width: 400, height: 400 }, allowed: () => false }),
    /Abort/,
    "nothing is sent once the consent is gone",
  );
});

// The older path is unofficial: if it breaks, the map still fills from v2; a busy server isn't asked twice.
test("the map search falls back to v2 when the older path breaks, not when it's busy", async () => {
  const south = { south: 37.3, west: -121.9, north: 37.32, east: -121.88 };
  const size = { width: 400, height: 400 };
  const one = { device_id: 1, lat: 37.31, lon: -121.89, display_level: "AC" };
  const gone = net((url) =>
    url.includes("/map-prod/get?") ? { status: 404 } : { body: { map_data: { stations: [one] } } },
  );
  const got = await cp.mapSearch(south, {}, { fetch: gone.fetch, size });
  assert.deepEqual(
    got.stations.map((s) => s.id),
    ["1"],
    "v2 fills the map",
  );
  assert.equal(got.fellBack, true, "and the search says it fell back, for the alarm");
  assert.equal(gone.calls[0].init.method, undefined, "the older path is asked with a plain GET");
  assert.equal(gone.calls[1].init.method, "POST", "v2 as it always was");
  const changed = net((url) => ({
    body: url.includes("/map-prod/get?") ? { other: {} } : { map_data: { stations: [one] } },
  }));
  assert.equal(
    (await cp.mapSearch(south, {}, { fetch: changed.fetch, size })).fellBack,
    true,
    "an unreadable answer falls back too",
  );
  const fine = net(() => ({
    body: { map_data: { summaries: [{ ...one, pricing: "0.30/kwh", currency_iso_code: "USD" }] } },
  }));
  assert.equal(
    (await cp.mapSearch(south, {}, { fetch: fine.fetch, size })).fellBack,
    false,
    "a working older path is used alone",
  );
  const busy = net(() => ({ status: 429 }));
  await assert.rejects(cp.mapSearch(south, {}, { fetch: busy.fetch, size }), /busy/, "busy is said");
  assert.equal(busy.calls.length, 1, "and the same busy server isn't asked again on v2");
});

// A charger's own info says what it is: its plugs, power, how many are free, who runs it.
test("a charger's info is read into what it is", () => {
  const port = (status, kw = "6.6") => ({
    level: "L2",
    statusV2: status,
    powerRange: { max: kw, unit: "kW" },
    parkingAccessibility: "NONE",
    connectorList: [{ displayPlugType: "J1772" }],
  });
  const facts = cp.about({
    portsInfo: { ports: [port("available"), port("in_use")] },
    openCloseStatus: "open",
    hostName: "Santana Row- Federal Realty ",
    accessRestriction: "NONE",
  });
  assert.deepEqual(
    facts,
    {
      ports: 2,
      plugs: ["J1772"],
      levels: ["Level 2"],
      kw: 6.6,
      kwVaries: false,
      free: 1,
      open: true,
      owner: "Santana Row - Federal Realty",
      everyone: true,
      accessibleParking: null,
    },
    "two Level 2 J1772 ports, one free, open, run by Santana Row, for everyone",
  );
  assert.equal(
    cp.about({ portsInfo: { ports: [port("available"), {}] } }).free,
    null,
    "a port with no status means the count isn't known",
  );
  assert.equal(
    cp.about({ portsInfo: { ports: [port("available", "7.2"), port("available")] } }).kwVaries,
    true,
    "ports of different power say so",
  );
  assert.deepEqual(
    cp.about(null),
    {
      ports: null,
      plugs: [],
      levels: [],
      kw: null,
      kwVaries: false,
      free: null,
      open: null,
      owner: "",
      everyone: null,
      accessibleParking: null,
    },
    "no info is nothing known, not a guess",
  );
});

// --- Partner networks' chargers ----------------------------------------------------

// One partner's filter lists them all. Canada's server isn't asked: none of its prices could be trusted.
test("partner chargers are asked for on the US server only, and only when wanted", () => {
  const filter = (host, filters) => mapQuery(cp.mapUrl(host, BOX, filters, { width: 390, height: 500 })).filter;
  assert.equal(filter("us", { others: true }).network_flo, true, "the US map should list partners' chargers");
  assert.equal(filter("us", { others: true }).network_chargepoint, false, "this filter on would hide them");
  assert.ok(!("network_flo" in filter("us", { others: false })), "switched off, the request is as it was");
  assert.ok(!("network_flo" in filter("ca", { others: true })), "Canada's request is as it was");
});

const partner = (device_id, network_id, name, extra = {}) => ({
  device_id,
  network_id,
  lat: 37.41,
  lon: -122,
  station_name: [name],
  address: { address1: "1 Main St", city: "Sunnyvale" },
  display_level: "AC",
  payment_type: "paid",
  currency_iso_code: "USD",
  ...extra,
});

// A partner's charger is named for its site, its network known, its "free" and starting price not believed.
test("partner chargers on the map are read with their network, site and code", () => {
  const { stations } = cp.readMapData(
    {
      map_data: {
        summaries: [
          partner(1, undefined, "SAN JOSE"),
          partner(2, 851, "BAE909204-1 431406 - Avalon Dogpatch", { payment_type: "free", pricing: "0.10/kwh" }),
          partner(3, 291, "105130 290 Dillon ave"),
          partner(4, 61, "AUA-10240 NYC GOV ONLY - Manhattan"),
          partner(5, 421, "Riverview One Garage"),
          partner(6, 751, "530206 : 333 West Wacker Drive"),
          partner(7, 851, "-W-2220-009010-1 11999 San Vicente Blvd"),
          partner(8, 151, "12867 City Hall East"),
          partner(9, 99999, "X1 Somewhere new"),
          partner(10, 61, "AUA-10241 Plaza (Stations Removed)"),
        ],
      },
    },
    "us",
  );
  assert.deepEqual(
    stations.map((s) => [s.id, s.network, s.site, s.code, s.limited]),
    [
      ["1", "", "SAN JOSE", undefined, false],
      ["2", "Blink", "Avalon Dogpatch", "BAE909204-1", false],
      ["3", "EV Connect", "290 Dillon ave", "105130", false],
      ["4", "FLO", "NYC GOV ONLY - Manhattan", "AUA-10240", true],
      ["5", "OBE Power", "Riverview One Garage", undefined, false],
      ["6", "EvGateway", "333 West Wacker Drive", "530206", false],
      ["7", "Blink", "11999 San Vicente Blvd", "W-2220-009010-1", false],
    ],
    "old Shell, unknown networks and removed chargers are left out, and house numbers stay",
  );
  assert.deepEqual([stations[1].free, stations[1].startPrice], [false, null], "neither is believed from the map");
});

// v2, the fallback, names networks instead of numbering them; its own and Mercedes-Benz chargers stay.
test("the fallback map reads partner chargers by name", () => {
  const named = (device_id, network_display_name) => ({
    device_id,
    network_display_name,
    lat: 37.4,
    lon: -122,
    name1: "A1 Site",
  });
  const { stations } = cp.readMapData(
    {
      map_data: {
        stations: [
          named(1, "ChargePoint Network"),
          named(2, "Mercedes-Benz Charging Network"),
          named(3, "FLO US Network"),
          named(4, "Shell Recharge"),
          named(5, "BLINK"),
          named(6, "EV Connect"),
          named(7, "EvGateway"),
          named(8, "OBE Power"),
        ],
      },
    },
    "us",
  );
  assert.deepEqual(
    stations.map((s) => [s.network, s.site, Boolean(s.partner)]),
    [
      ["", "A1 Site", false],
      ["Mercedes-Benz Charging Network", "A1 Site", false],
      ["FLO", "Site", true],
      ["Blink", "Site", true],
      ["EV Connect", "Site", true],
      ["EvGateway", "Site", true],
      ["OBE Power", "Site", true],
    ],
  );
});

// The US server lists a few partner chargers in Canada, in US dollars. ChargePoint's own there stay.
test("partner chargers in Canada are left out", () => {
  const at = (id, lat, lon, network_id = 851) => ({ ...partner(id, network_id, `BAE60000${id}-1 Site`), lat, lon });
  const own = { ...at(4, 43.6446, -79.3868), network_id: undefined };
  const { stations } = cp.readMapData(
    {
      map_data: {
        summaries: [
          at(1, 43.6446, -79.3868), // Toronto
          at(2, 49.279, -123.137), // Vancouver
          at(3, 45.5, -73.57), // Montréal
          own,
          at(5, 42.3314, -83.0458), // Detroit
          at(6, 42.8864, -78.8784), // Buffalo
          at(7, 48.992, -122.747), // Blaine, WA
          at(8, 44.47, -73.21), // Burlington, VT
          at(9, 48.38, -89.25), // Thunder Bay
        ],
      },
    },
    "us",
  );
  assert.deepEqual(
    stations.map((s) => s.id),
    ["4", "5", "6", "7", "8"],
  );
});

// Chargers at one site can share a price only if the map says the same of it, and they are the same hardware.
test("partner chargers share a price only when the map lists them alike", () => {
  const group = (name, extra) =>
    cp.priceGroup(cp.readMapData({ map_data: { summaries: [partner(1, 851, name, extra)] } }, "us").stations[0]);
  const paid = { pricing: "pricing_detail" };
  const one = group("BAE607900-1 818 Stewart", paid);
  assert.equal(group("BAE607881-1 818 Stewart", paid), one);
  assert.notEqual(
    group("BAE606587-1 818 Stewart", { payment_type: "free", pricing: "pricing_free" }),
    one,
    "one is free",
  );
  assert.notEqual(group("07-2127-006132-1 818 Stewart", paid), one, "another make of charger");
});

// The map's area is sent again, to v2, only while the yes still stands.
test("a map search that fails isn't sent again once its permission is withdrawn", async () => {
  let yes = true;
  const { fetch, calls } = net(() => {
    yes = false;
    return { status: 404, body: {} };
  });
  await assert.rejects(cp.mapSearch(BOX, {}, { fetch, size: { width: 390, height: 500 }, allowed: () => yes }));
  assert.equal(calls.length, 1);
  yes = true;
  await assert.rejects(cp.nearby(SUNNYVALE, { fetch, allowed: () => yes }));
  assert.ok(!calls.some((c) => c.url.includes("/map-prod/v2?") && c.url.includes("map_data")), "nor a nearby one");
});

// An answer cut off at 1,000 is still cut off after the chargers that aren't listed are dropped.
test("a full map answer says some chargers may be missing", async () => {
  const many = Array.from({ length: 1000 }, (_, i) => partner(i + 1, 151, `${i} Old Shell`));
  const { fetch } = net(() => ({ body: { map_data: { summaries: many } } }));
  const got = await cp.mapSearch(BOX, { others: true }, { fetch, size: { width: 390, height: 500 } });
  assert.deepEqual([got.stations.length, got.partial], [0, true]);
});

// The chargers listed today stay, and the nearest partners' join them, named by the code on the post.
test("a nearby search adds the nearest partner chargers", async () => {
  const near = Array.from({ length: 25 }, (_, i) =>
    partner(100 + i, 851, `BAE6000${i + 10}-1 Plaza`, { lat: 37.41 + (25 - i) / 10000 }),
  );
  const far = partner(99, 851, "BAE600099-1 Far", { lat: 37.43 });
  const answer = (url) =>
    url.includes("map_data") ? { body: { map_data: { summaries: [...near, far] } } } : { body: LIST([1]) };
  const { fetch, calls } = net(answer);
  const { stations, partial } = await cp.nearby(SUNNYVALE, { fetch });
  await cp.nearby({ lat: SUNNYVALE.lat + 0.0003, lon: SUNNYVALE.lon }, { fetch });
  const maps = calls.filter((c) => c.url.includes("map_data"));
  assert.equal(maps[0].url, maps[1].url, "the same place to 100 m sends the same box, so nothing closer is given away");
  const theirs = stations.filter((s) => s.network === "Blink");
  assert.ok(stations.some((s) => s.id === "1") && !partial, "ChargePoint's own list is kept whole");
  assert.equal(theirs.length, 20, "the 20 nearest, as many as ChargePoint's own list");
  assert.deepEqual([theirs[0].site, theirs[0].label], ["Plaza", "BAE600034-1"], "nearest first, its code as its name");
  assert.ok(!stations.some((s) => s.id === "99"), "past half a mile isn't listed");

  const bare = partner(1, 421, "Riverview One Garage", { lat: 37.41 });
  const codeless = net((url) =>
    url.includes("map_data") ? { body: { map_data: { summaries: [bare] } } } : { body: LIST([]) },
  );
  const [only] = (await cp.nearby(SUNNYVALE, { fetch: codeless.fetch })).stations;
  assert.equal(only.label, "Riverview One Garage", "one with no code goes by its site");

  const failing = net((url) => (url.includes("map_data") ? { status: 500, body: {} } : { body: LIST([1]) }));
  const alone = await cp.nearby(SUNNYVALE, { fetch: failing.fetch });
  assert.deepEqual([alone.stations.length, alone.partial], [1, true], "their failure never costs ChargePoint's list");
});

// The one switch that takes partner networks out again, should ChargePoint object.
test("with others off, no partner charger is asked for anywhere", async () => {
  cp.can.others = false;
  try {
    const { fetch, calls } = net(() => ({ body: LIST([1]) }));
    await cp.nearby(SUNNYVALE, { fetch });
    assert.deepEqual(asked(calls), ["mc-us list"]);
    assert.ok(!cp.mapUrl("us", BOX, { others: true }, { width: 390, height: 500 }).includes("network_flo"));
  } finally {
    cp.can.others = true;
  }
});

const BLINK = { network: { name: "BLINK", inNetwork: false } };
const theirs = (stationPrice) => info({ currencyCode: "USD", ...stationPrice }, BLINK);
const perKwh = { fixedFee: { amount: 0.3, unit: "KWH" } };
// The fee after charging often comes without its unit.
const idle = (amount, whileCharging = 0) => ({
  chargingBasedFee: { whileCharging: { amount: whileCharging, unit: "HOUR" }, whileNotCharging: { amount } },
});

// Real shapes of partners' prices: only one price per kWh, with no fee by the hour while charging, is believed.
test("a partner's price gets a verdict only as one price per kWh", () => {
  const session = { amount: 0.49, unit: "SESSION" };
  const perDay = { amount: 0.49, unit: "HOUR", duration: 86400 };
  for (const [what, price, fee] of [
    ["a price per kWh", { energyFee: perKwh }, 0],
    ["with a session fee", { energyFee: perKwh, flatFee: session }, 0.49],
    ["with a session fee given per 24 hours", { energyFee: perKwh, flatFee: perDay }, 0.49],
    ["with a fee after charging", { energyFee: perKwh, parkingFee: idle(5) }, 0],
    ["with no fee after charging", { energyFee: perKwh, parkingFee: idle(0) }, 0],
  ]) {
    const q = cp.quote(theirs(price));
    assert.equal(q.status, "ready", what);
    assert.equal(sessionTotal(q), fee, `${what}: its session fee`);
    assert.match(q.caution, /price in the ChargePoint app; Blink's own app may differ/, what);
  }
  const clock = (day, startTime, endTime, amount) => ({ day, startTime, endTime, fee: { amount, unit: "KWH" } });
  for (const [what, price, said] of [
    ["free", { free: true }, /^Listed: free\./],
    ["free energy", { energyFee: { fixedFee: { amount: 0, unit: "KWH" } } }, /^Listed: free\./],
    [
      "energy by the hour",
      { energyFee: { fixedFee: { amount: 2.5, unit: "HOUR" } }, flatFee: session },
      /^Listed: \$2\.50\/hr, \$0\.49 per session\./,
    ],
    [
      "a fee by the hour while charging",
      { energyFee: perKwh, parkingFee: idle(5, 1) },
      /^Listed: \$0\.30\/kWh, \$1\.00\/hr, \$5\.00\/hr idle fee once charging stops\./,
    ],
    ["only a session fee", { flatFee: session }, /^Listed: \$0\.49 per session\./],
    [
      "prices by the clock",
      { energyFee: { touFeeList: [clock("alldays", 0, 43200, 0.2), clock("alldays", 43200, 0, 0.4)] } },
      /^Listed: \$0\.20\/kWh 12:00 AM–12:00 PM, \$0\.40\/kWh 12:00 PM–12:00 AM\./,
    ],
    [
      "a flat fee per hour",
      { energyFee: perKwh, flatFee: { amount: 0.49, unit: "HOUR", duration: 3600 } },
      /^Listed: \$0\.30\/kWh, a fee the app can't read\./,
    ],
    [
      "only a fee that can't be read",
      { flatFee: { amount: 0.49, unit: "HOUR", duration: 3600 } },
      /^Listed: a fee the app can't read\./,
    ],
  ]) {
    const q = cp.quote(theirs(price));
    assert.equal(q.status, "invalid", what);
    assert.match(q.caution, said, what);
    assert.match(q.caution, /there's no verdict\. Check the charger's screen or Blink's app\.$/, what);
  }
  assert.ok(!("caution" in cp.quote(info(TWIN))), "ChargePoint's own chargers are read as they were");
  const canadian = info({ currencyCode: "CAD", energyFee: { fixedFee: { amount: 1.5, unit: "HOUR" } } });
  canadian.network = { name: "FLO Network", inNetwork: false };
  assert.equal(cp.quote(canadian).status, "ready", "so is a pasted link to a network the map doesn't list");
});

// Its name is what the preview's heading says, so it reads as the map's does.
test("a partner charger is named by its site, then its code", () => {
  const named = (name, extra) => cp.quote({ ...theirs({ energyFee: perKwh }), name, ...extra }).station.name;
  assert.equal(named(["BAE908186-1 431512  The James"]), "The James · BAE908186-1");
  assert.equal(
    named(["303 SECOND ST.", "KILROY REALTY 1"], { network: undefined }),
    "303 SECOND ST. · KILROY REALTY 1",
  );
});

// A price kept on the phone is a partner's still, so it is believed no more than a live one.
test("a partner's saved price keeps the same rule", () => {
  const { own, shared } = cp.forCache(theirs({ energyFee: { fixedFee: { amount: 2.5, unit: "HOUR" } } }));
  assert.equal(cp.quote(cp.fromCache(JSON.parse(JSON.stringify(own)), shared)).status, "invalid");
  const free = cp.forCache(theirs({ free: true }));
  const older = { ...free.own, network: undefined, stationPrice: free.shared }; // as the version before other networks reads it
  assert.equal(cp.quote(older).status, "invalid", "an older version open in another tab finds no price in it");
  assert.ok(!("network" in cp.forCache(info(TWIN)).own), "ChargePoint's own take no more room");
});

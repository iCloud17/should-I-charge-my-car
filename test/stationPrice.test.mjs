// Prices looked up from a network, planned for the calculator: which parts
// are replaced, what is only shown, when the speed is set, and the consent
// and remembered answers that live in their own keys.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as cp from "../js/providers/chargepoint.js";
import {
  PROVIDERS,
  planStationPrice,
  describeStationPlan,
  stationFromLink,
  nearbyProviders,
} from "../js/stationPrice.js";
import {
  CONSENT_KEY,
  CHOICES_KEY,
  hasConsent,
  giveConsent,
  revokeConsent,
  rememberedChoices,
  rememberChoices,
  clearAll,
} from "../js/consent.js";

const info = (stationPrice, extra = {}) => ({
  deviceId: 1,
  name: ["SITE", "A"],
  portsInfo: { ports: [{ level: "L2", displayLevel: "AC", powerRange: { max: "6.6", unit: "kW" } }] },
  sharedPower: false,
  reducedPower: false,
  stationPrice,
  ...extra,
});
const plan = (sp, { cur = "$", start = "account", extra = {}, settable = true } = {}) =>
  planStationPrice(cp.quote(info(sp, extra), { choices: { start } }), cur, { speedSettable: settable });
const KWH = (amount) => ({ fixedFee: { amount, unit: "KWH" } });

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}
beforeEach(() => {
  globalThis.localStorage = fakeStorage();
});

// --- Which parts are replaced ------------------------------------------------------

// A part listed in full replaces the last charger's entry, even where it costs nothing.
test("a part the network lists in full replaces the user's entry", () => {
  const p = plan({ currencyCode: "USD", energyFee: KWH(0.3) });
  assert.equal(p.fill.sessionFee, 0, "no session fee listed, in full, means $0, not the last charger's fee");
  assert.deepEqual(p.fill.timeTiers, [], "no station time listed, in full, clears the last charger's rows");
  assert.equal(p.fill.yourRate, 0.3, "the energy rate should be filled");
});

// A part with a price missing keeps what the user entered.
test("a part with a price not included keeps the user's entry", () => {
  const p = plan({
    currencyCode: "USD",
    energyFee: KWH(0.3),
    parkingFee: {
      touFeeList: [
        { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 2, unit: "HOUR" } },
        { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 0, unit: "HOUR" } },
      ],
    },
  });
  assert.equal(p.fill.timeTiers, undefined, "station time must not be cleared while parking is missing");
  assert.equal(p.missing.length, 1, "the parking should be passed on as not included");
  assert.equal(p.missing[0].who, "ChargePoint", "the notice should say who lists it");
  assert.ok(
    describeStationPlan(p, "$").shown.some((l) => /^Not included: Parking/.test(l)),
    "the preview should name it",
  );
});

// A listed price with a third decimal is shown as listed, the same as from a screenshot.
test("a price the network lists to a tenth of a cent is shown unrounded", () => {
  const p = plan({
    currencyCode: "USD",
    energyFee: KWH(0.3),
    parkingFee: {
      touFeeList: [
        { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 0.275, unit: "HOUR" } },
        { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 0, unit: "HOUR" } },
      ],
    },
  });
  const parking = describeStationPlan(p, "$").shown.find((l) => /^Not included: Parking/.test(l));
  assert.match(parking, /\$0\.275\/hr/, "the preview should show the price the network lists, not $0.28");
});

// Energy is $0 only when the network's list is certain and has no energy price (R4-5).
test("an energy rate of 0 comes only from a certain list with no energy price", () => {
  const parkingOnly = plan({ currencyCode: "USD", parkingFee: { fixedFee: { amount: 2, unit: "HOUR" } } });
  assert.deepEqual(
    [parkingOnly.fill.rateMode, parkingOnly.fill.yourRate],
    ["flat", 0],
    "a parking-only station charges nothing per kWh",
  );
  assert.ok(
    describeStationPlan(parkingOnly, "$").checks.some((l) => /lists no energy price/.test(l)),
    "the preview should say why the rate is 0",
  );
  const unsure = plan({
    currencyCode: "USD",
    energyFee: { mystery: 1 },
    parkingFee: { fixedFee: { amount: 2, unit: "HOUR" } },
  });
  assert.equal(unsure.fill, null, "an energy part we can't read must not become a $0 rate, or any fill");
});

// Nothing usable means nothing to apply.
test("an answer with no usable price fills nothing", () => {
  const p = plan({ currencyCode: "USD", guestFee: { amount: 1, unit: "SESSION" } });
  assert.equal(p.fill, null, "Apply must stay off");
  assert.ok(
    describeStationPlan(p, "$").checks.some((l) => /no price we can use/.test(l)),
    "the user should be told why",
  );
});

// --- Currency and the start question --------------------------------------------------

// Prices in another currency are said before the start question (G3).
test("another currency blocks before the start question is answered", () => {
  const q = cp.quote(info({ currencyCode: "CAD", energyFee: KWH(0.3), serviceFee: { amount: 0.49, unit: "SESSION" } }));
  assert.equal(q.status, "needsChoice", "the station needs the start answer");
  const p = planStationPrice(q, "$");
  assert.equal(p.blocked?.kind, "currency", "the C$ prices should block in a $ calculator first");
  assert.equal(p.fill, null, "nothing is filled until the question is answered");
  assert.equal(planStationPrice(q, "C$").blocked, null, "in C$ only the question remains");
});

// --- Speed ------------------------------------------------------------------------

// The speed is set only when it can't be anything else, for a car whose limit is known (R4-3).
test("the charger speed is set only for an unshared AC charger and a listed car", () => {
  const sp = { currencyCode: "USD", energyFee: KWH(0.3) };
  const ports = (level, max, display = level === "DC" ? "DC Fast" : "AC", unit = "kW") => ({
    portsInfo: { ports: [{ level, displayLevel: display, powerRange: { max: String(max), unit } }] },
  });
  assert.equal(
    plan(sp, { extra: ports("L2", 7.2) }).fill.powerKw,
    7.2,
    "an AC 7.2 kW port, flags false, a listed car: set",
  );
  assert.equal(
    plan(sp, { extra: ports("L2", 7.2), settable: false }).fill.powerKw,
    undefined,
    "my own car, or a speed the user changed: kept",
  );
  assert.equal(
    plan(sp, { extra: { ...ports("L2", 7.2), sharedPower: undefined } }).fill.powerKw,
    undefined,
    "power that may be shared: shown only",
  );
  assert.equal(
    plan(sp, { extra: { ...ports("L2", 7.2), reducedPower: true } }).fill.powerKw,
    undefined,
    "power turned down: shown only",
  );
  assert.equal(plan(sp, { extra: ports("DC", 62.5) }).fill.powerKw, undefined, "a DC fast charger isn't an AC speed");
  assert.equal(plan(sp, { extra: ports("L2", 50) }).fill.powerKw, undefined, "over 22 kW isn't AC charging");
  assert.equal(
    plan(sp, { extra: ports("L2", 7.2, "AC", null) }).fill.powerKw,
    undefined,
    "a figure with no unit isn't known to be kW",
  );
  assert.ok(
    describeStationPlan(plan(sp, { extra: ports("DC", 62.5) }), "$").shown.some((l) => /DC fast/.test(l)),
    "the listed speed should still be shown",
  );
});

// --- The registry -----------------------------------------------------------------------

// A link is read by the provider that knows it; a location is served only where covered.
test("the registry finds the provider for a link and for a place", () => {
  assert.equal(
    stationFromLink("https://driver.chargepoint.com/stations/42")?.provider,
    "chargepoint",
    "a ChargePoint link is ChargePoint's",
  );
  assert.equal(stationFromLink("https://example.com/stations/42"), null, "an unknown link is no provider's");
  assert.deepEqual(
    nearbyProviders({ lat: 37.41, lon: -122 }).map((p) => p.id),
    ["chargepoint"],
    "California is covered",
  );
  assert.deepEqual(nearbyProviders({ lat: 51.5, lon: -0.12 }), [], "London isn't, so nothing is asked");
});

// The lookup asks every network the same questions, and a network missing an
// answer would only fail when someone taps. stationPrice.js lists the contract.
test("every network answers each question the lookup asks it", () => {
  const ids = PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "two networks share an id, so consent or a link goes to the wrong one");
  const nowhere = { lat: 0, lon: 0 };
  for (const p of PROVIDERS) {
    const who = p.id || "a network";
    assert.ok(typeof p.id === "string" && p.id, `${who} has no id to keep its consent under`);
    for (const name of ["label", "recipient"]) {
      assert.ok(typeof p[name] === "string" && p[name], `${who} has no ${name}, so the screen names no one`);
    }
    for (const name of ["servers", "area"]) {
      if (name in p) assert.ok(typeof p[name] === "string" && p[name], `${who}'s ${name} reads blank in the consent`);
    }
    assert.ok(p.can?.nearby || p.can?.link, `${who} can be reached by neither a search nor a link`);
    if (p.can.nearby) {
      assert.equal(typeof p.covers(nowhere), "boolean", `${who} can't say whether to search a place`);
      assert.equal(typeof p.nearby, "function", `${who} offers a nearby search it can't run`);
      if ("inArea" in p) assert.equal(typeof p.inArea(nowhere), "boolean", `${who} can't say where it works`);
    }
    if (p.can.link) assert.equal(p.linkStation("no link here"), null, `${who} found a station in text with no link`);
    if (p.can.map) {
      assert.equal(typeof p.mapSearch, "function", `${who} offers the charger map a search it can't run`);
      assert.equal(typeof p.covers(nowhere), "boolean", `${who} can't say whether the map's middle is in its area`);
      if ("priceGroup" in p) assert.equal(typeof p.priceGroup, "function", `${who}'s likely-same-price rule can't run`);
      assert.ok(
        p.pace?.inFlight >= 1 && p.pace.inFlight <= 4 && p.pace.perSecond > 0 && p.pace.perSecond <= 5,
        `${who} has no sane pace for the map's price lookups`,
      );
    }
    assert.equal(typeof p.stationInfo, "function", `${who} can't fetch the charger a user picks`);
    const empty = p.quote({}, {});
    assert.equal(empty.status, "invalid", `${who} read a price out of an empty answer`);
    assert.ok(Array.isArray(empty.choices), `${who}'s quote has no choices list, which the lookup reads`);
  }
});

// --- Consent and remembered answers ---------------------------------------------------------

// Only exactly "yes" counts: anything else in the key reads as not given.
test("consent reads as given only from its exact shape", () => {
  for (const raw of [
    "true",
    "{}",
    '{"v":2,"providers":{"chargepoint":true}}',
    '{"v":1,"providers":{"chargepoint":"yes"}}',
    '{"v":1,"providers":[]}',
    "not json",
  ]) {
    globalThis.localStorage = fakeStorage({ [CONSENT_KEY]: raw });
    assert.equal(hasConsent("chargepoint"), false, `${raw} must not count as consent`);
  }
  globalThis.localStorage = fakeStorage();
  giveConsent("chargepoint", true);
  assert.equal(hasConsent("chargepoint"), true, "a yes should be kept");
});

// Stop removes only that network's yes, and the key goes when none is left.
test("revoking consent removes it, and the key with the last one", () => {
  giveConsent("chargepoint", true);
  revokeConsent("chargepoint");
  assert.equal(hasConsent("chargepoint"), false, "after Stop nothing may be sent");
  assert.equal(globalThis.localStorage.getItem(CONSENT_KEY), null, "no empty key should be left behind");
});

// Consent lives in its own key, so saving the prefs can't bring it back.
test("consent is not part of the saved preferences", async () => {
  const { PERSIST_KEYS } = await import("../js/storage.js");
  assert.ok(
    !PERSIST_KEYS.some((k) => /consent|choice/i.test(k)),
    "a stale tab saving its prefs must not restore a revoked consent",
  );
});

// A remembered answer is used only if the network still offers it.
test("remembered answers are kept only for options still offered", () => {
  rememberChoices("chargepoint", { start: "card" });
  assert.deepEqual(
    rememberedChoices("chargepoint", { start: ["account", "card"] }),
    { start: "card" },
    "a remembered answer still offered should come back",
  );
  assert.deepEqual(
    rememberedChoices("chargepoint", { start: ["account"] }),
    {},
    "an answer no longer offered must not be used",
  );
  globalThis.localStorage = fakeStorage({ [CHOICES_KEY]: '{"v":1,"providers":{"chargepoint":{"start":["card"]}}}' });
  assert.deepEqual(rememberedChoices("chargepoint", { start: ["card"] }), {}, "a tampered answer must not be used");
});

// A yes given before Find nearby said it keeps prices isn't used: the user is asked again, once.
test("a yes from before prices were kept is asked for again", () => {
  globalThis.localStorage = fakeStorage({ "sicc.consent.v1": '{"v":1,"providers":{"chargepoint":true}}' });
  assert.equal(hasConsent("chargepoint"), false, "the old yes didn't cover saved prices, so it doesn't count");
  giveConsent("chargepoint", true);
  assert.equal(hasConsent("chargepoint"), true, "a yes given now counts");
  clearAll();
  assert.equal(globalThis.localStorage.getItem("sicc.consent.v1"), null, "Reset leaves no old yes behind");
  assert.equal(hasConsent("chargepoint"), false, "nor the new one");
});

// A yes from a prompt that didn't say prices are kept (an older Find nearby) counts for that tap only.
test("a yes to words that didn't say prices are kept isn't kept", () => {
  globalThis.localStorage = fakeStorage();
  assert.equal(giveConsent("chargepoint"), false, "the caller is told the yes wasn't kept");
  assert.equal(hasConsent("chargepoint"), false, "so the next search asks again, with today's words");
});

// The old yes is deleted, not just ignored: when the app loads and on Stop.
test("the yes from before prices were kept is deleted on load and on Stop", async () => {
  const OLD = { "sicc.consent.v1": '{"v":1,"providers":{"chargepoint":true}}' };
  globalThis.localStorage = fakeStorage(OLD);
  await import("../js/consent.js?fresh=load");
  assert.equal(globalThis.localStorage.getItem("sicc.consent.v1"), null, "loading the app deletes the old yes");
  globalThis.localStorage = fakeStorage(OLD);
  revokeConsent("chargepoint");
  assert.equal(globalThis.localStorage.getItem("sicc.consent.v1"), null, "Stop deletes it too");
});

// Reset everything leaves no consent and no remembered answer.
test("clearing removes the consent and the remembered answers", () => {
  giveConsent("chargepoint", true);
  rememberChoices("chargepoint", { start: "account" });
  clearAll();
  assert.equal(globalThis.localStorage.getItem(CONSENT_KEY), null, "no consent may survive Reset");
  assert.equal(globalThis.localStorage.getItem(CHOICES_KEY), null, "no remembered answer may survive Reset");
});

// Reset everything clears the lookup keys from the start-up code, which knows their names.
test("Reset everything clears the consent and answers even without the feature", async () => {
  const { LOOKUP_KEYS, resetPrefs } = await import("../js/storage.js");
  assert.deepEqual(
    LOOKUP_KEYS,
    [CONSENT_KEY, CHOICES_KEY, "sicc.consent.v1"],
    "storage.js must name the same keys consent.js uses, and the yes from before saved prices",
  );
  giveConsent("chargepoint", true);
  rememberChoices("chargepoint", { start: "card" });
  resetPrefs();
  assert.equal(hasConsent("chargepoint"), false, "no consent may survive Reset");
  assert.equal(globalThis.localStorage.getItem(CHOICES_KEY), null, "no remembered answer may survive Reset");
});

// A key that only looks like an answer ("constructor") is ignored, not run.
test("a remembered answer under an inherited name is ignored", () => {
  globalThis.localStorage = fakeStorage({
    [CHOICES_KEY]: '{"v":1,"providers":{"chargepoint":{"constructor":"account","start":"card"}}}',
  });
  assert.deepEqual(
    rememberedChoices("chargepoint", { start: ["account", "card"] }),
    { start: "card" },
    "only the real question's answer should come back",
  );
});

// When the browser won't store the yes, the caller is told so.
test("a consent that can't be stored is reported", () => {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {},
  };
  assert.equal(giveConsent("chargepoint", true), false, "the caller must know nothing was kept");
});

// --- Round 9 -------------------------------------------------------------------------

// A price the planner can't place is one the user must enter; the result waits for them.
test("energy the planner can't place must be entered by the user", () => {
  const sp = {
    currencyCode: "USD",
    energyFee: {
      touFeeList: [
        { day: "alldays", startTime: 0, endTime: 32400, fee: { amount: 0.2, unit: "KWH" } },
        { day: "alldays", startTime: 61200, endTime: 0, fee: { amount: 0.4, unit: "KWH" } },
      ],
    },
    flatFee: { amount: 1, unit: "SESSION" },
  };
  const p = plan(sp);
  const energy = p.missing.find((m) => m.component === "energy");
  assert.ok(energy?.needsEntry, "a schedule with a gap must be entered, not left as the last charger's rate");
  assert.equal(p.fill?.rateMode, undefined, "nothing is filled for the energy");
  assert.equal(p.fill?.sessionFee, 1, "the session fee is still filled");
});

// Nothing placed means nothing applied: no zeroed parts, no speed (246651, 4785923).
test("a station whose prices all need entering fills nothing", () => {
  const p = plan(
    {
      currencyCode: "CAD",
      parkingFee: {
        touFeeList: [
          { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 10, unit: "HOUR" } },
          { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 5, unit: "HOUR" } },
        ],
      },
    },
    { cur: "C$" },
  );
  assert.equal(p.fill, null, "Apply must stay off: no $0 rate or fee may be filled from nothing");
  assert.ok(
    describeStationPlan(p, "C$").shown.some((l) => /^Not included: Parking/.test(l)),
    "the prices must stay in view to type in",
  );
});

// An answer in a shape this code doesn't know is no price.
test("a quote with an unknown status is invalid", () => {
  const p = planStationPrice(
    {
      status: "maybe",
      station: {},
      read: { items: [{ kind: "energy", amount: 0.3, unit: "kWh", days: "all" }] },
      choices: [],
      missing: [],
      notes: [],
    },
    "$",
  );
  assert.equal(p.fill, null, "an unknown status must not fill anything");
});

// Any provider keeping the contract plans the same way: three ways to start, link only.
test("a provider keeping the contract is planned like ChargePoint", () => {
  const fake = {
    status: "needsChoice",
    station: {
      ref: { provider: "fake", id: "7" },
      name: "Fake 7",
      level: "ac",
      powerKw: 7.2,
      shared: false,
      reduced: false,
    },
    currency: "USD",
    read: { items: [], unread: [], currency: "$", currencies: ["$"] },
    choices: [
      {
        id: "plan",
        label: "Which plan are you on?",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
          { id: "c", label: "C" },
        ],
        remember: true,
      },
    ],
    complete: { energy: false, session: false, time: false },
    missing: [],
    notes: [],
  };
  const asked = planStationPrice(fake, "$");
  assert.deepEqual(
    asked.choices[0].options.map((o) => o.id),
    ["a", "b", "c"],
    "the provider's own question should be asked",
  );
  assert.equal(asked.fill, null, "nothing is filled before it is answered");
  const answered = planStationPrice(
    {
      ...fake,
      status: "ready",
      read: {
        ...fake.read,
        items: [{ kind: "energy", amount: 0.25, unit: "kWh", label: "Energy", days: "all", clock: null }],
      },
      complete: { energy: true, session: true, time: true },
    },
    "$",
    { speedSettable: true },
  );
  assert.deepEqual(
    [answered.fill.yourRate, answered.fill.sessionFee, answered.fill.powerKw],
    [0.25, 0, 7.2],
    "a ready quote fills like ChargePoint's",
  );
});

// --- Round 10 ----------------------------------------------------------------------

// ChargePoint's own fees aren't the price of charging: with only those placed, nothing is filled.
test("a guest or service fee alone doesn't make a price to apply", () => {
  const parking = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 10, unit: "HOUR" } },
      { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 5, unit: "HOUR" } },
    ],
  };
  const sp = {
    currencyCode: "CAD",
    parkingFee: parking,
    guestFee: { amount: 1, unit: "SESSION" },
    serviceFee: { amount: 0.49, unit: "SESSION" },
  };
  for (const start of ["account", "card"]) {
    assert.equal(
      plan(sp, { cur: "C$", start }).fill,
      null,
      `starting by ${start}, the fees alone must not enable Apply on a priced charger`,
    );
  }
  assert.ok(
    plan({ currencyCode: "USD", flatFee: { amount: 2, unit: "SESSION" } }).fill?.sessionFee === 2,
    "an owner's own session fee is a price",
  );
});

// A day-varying energy price must be entered; the preview never says "enter 0".
test("a missing energy price is asked for, never zeroed", () => {
  const p = plan({
    currencyCode: "USD",
    energyFee: {
      touFeeList: [
        { day: "mon", startTime: 0, endTime: 0, fee: { amount: 0.38, unit: "KWH" } },
        { day: "sat", startTime: 0, endTime: 0, fee: { amount: 0.45, unit: "KWH" } },
      ],
    },
    flatFee: { amount: 0.49, unit: "SESSION" },
  });
  const checks = describeStationPlan(p, "$").checks.join(" ");
  assert.doesNotMatch(checks, /enter 0/, "the preview must not suggest a $0 energy rate");
  assert.match(
    checks,
    /enter today's energy yourself, then tap I've entered it/,
    "it should say what the result waits for",
  );
  assert.doesNotMatch(checks, /say it doesn't apply/, "energy always applies, so that choice must not be offered");
});

// A zero the owner lists outright is a price; it fills, unlike one inferred from silence.
test("an owner's listed $0 while charging is a price to apply", () => {
  const sp = {
    currencyCode: "CAD",
    parkingFee: {
      chargingBasedFee: {
        whileCharging: { amount: 0, unit: "HOUR" },
        whileNotCharging: { amount: 6, unit: "HOUR" },
        gracePeriod: 1800,
      },
    },
    serviceFee: { amount: 0.49, unit: "SESSION" },
  };
  const p = plan(sp, { cur: "C$" });
  assert.deepEqual(
    [p.fill?.rateMode, p.fill?.yourRate, p.fill?.timeTiers],
    ["flat", 0, []],
    "free while charging: $0 energy, no station time",
  );
  assert.ok(
    describeStationPlan(p, "C$").shown.some((l) => /Idle fee/.test(l)),
    "the idle fee after charging should be shown",
  );
});

// Parking paid at every hour always applies: it is entered, never ruled out.
test("parking charged at every hour must be entered, not dismissed", () => {
  const everyHour = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 21600, fee: { amount: 1, unit: "HOUR" } },
      { day: "alldays", startTime: 21600, endTime: 79200, fee: { amount: 2, unit: "HOUR" } },
      { day: "alldays", startTime: 79200, endTime: 0, fee: { amount: 1, unit: "HOUR" } },
    ],
  };
  const someHours = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 21600, fee: { amount: 0, unit: "HOUR" } },
      { day: "alldays", startTime: 21600, endTime: 79200, fee: { amount: 2, unit: "HOUR" } },
      { day: "alldays", startTime: 79200, endTime: 0, fee: { amount: 0, unit: "HOUR" } },
    ],
  };
  const base = { currencyCode: "CAD", flatFee: { amount: 0, unit: "SESSION" } };
  const all = plan({ ...base, parkingFee: everyHour }, { cur: "C$" });
  assert.equal(all.missing[0].needsEntry, true, "parking at every hour can't be \"doesn't apply\"");
  const some = plan({ ...base, parkingFee: someHours }, { cur: "C$" });
  assert.ok(
    !some.missing[0].needsEntry && some.missing[0].addable,
    "parking at some hours only can be added or ruled out",
  );
  assert.ok(some.fill, "a $0 session fee the owner lists, with parking at some hours, fills (the subtotal flow)");
});

// --- Round 11 ----------------------------------------------------------------------

// With nothing to apply, the charger's limits stay in view with its prices, to type in.
test("a station with nothing to apply still shows its limits", () => {
  const p = plan(
    {
      currencyCode: "CAD",
      parkingFee: {
        touFeeList: [
          { day: "alldays", startTime: 0, endTime: 28800, fee: { amount: 10, unit: "HOUR" } },
          { day: "alldays", startTime: 28800, endTime: 0, fee: { amount: 5, unit: "HOUR" } },
        ],
      },
      minFee: { amount: 5 },
      maxFee: { amount: 100, unit: "SESSION" },
    },
    { cur: "C$" },
  );
  const shown = describeStationPlan(p, "C$").shown.join(" | ");
  assert.equal(p.fill, null, "nothing is applied");
  assert.match(shown, /Minimum: C\$5\.00/, "the minimum should still be shown");
  assert.match(shown, /Maximum: C\$100\.00/, "the maximum should still be shown");
});

// An energy price of $0 by the hour, listed outright, is a price.
test("a listed $0 energy price by the hour counts as the owner's price", () => {
  const p = plan({
    currencyCode: "USD",
    energyFee: { fixedFee: { amount: 0, unit: "HOUR" } },
    serviceFee: { amount: 0.25, unit: "SESSION" },
  });
  assert.ok(p.fill, "free energy by the hour, listed outright, should fill");
});

// With only ChargePoint's own fee to fill, nothing is applied and the minimum is listed once.
test("a station with only the network's fee lists its minimum once", () => {
  const p = planStationPrice(
    {
      status: "ready",
      station: { ref: { provider: "chargepoint", id: "7" }, name: "A" },
      currency: "USD",
      choices: [],
      missing: [],
      notes: [],
      read: {
        items: [
          { kind: "session", amount: 0.25, unit: "session", label: "Guest fee", days: "all" },
          { kind: "floor", amount: 3.49, unit: "session", label: "Minimum", days: "all" },
        ],
        unread: [],
        currency: "$",
        currencies: ["$"],
      },
    },
    "$",
  );
  const words = describeStationPlan(p, "$");
  assert.equal(p.fill, null, "the network's own fee alone is not the price of charging");
  assert.equal(
    words.shown.join(" | ").match(/3\.49/g)?.length,
    1,
    `the minimum should be listed exactly once, got: ${words.shown.join(" | ")}`,
  );
  assert.equal(words.used.length, 0, "nothing should be listed as filled when nothing is applied");
});

// --- The Minimum cost box --------------------------------------------------------

// ChargePoint lists every limit, so a charger with none clears the last charger's limits.
test("a charger that lists no limits clears both limit boxes", () => {
  const p = plan({ currencyCode: "USD", flatFee: { amount: 2, unit: "SESSION" } });
  assert.deepEqual(
    [p.fill?.minCost, p.fill?.maxCost],
    [0, 0],
    "limits left from the last charger must not price this one",
  );
  const used = describeStationPlan(p, "$").used;
  assert.ok(
    used.includes("Minimum cost: none") && used.includes("Maximum cost: none"),
    "the preview should say Apply clears both limits",
  );
});

// A session maximum is filled from the preview's limits; a maximum per some hours isn't one, so the box is cleared.
test("only a per-session maximum keeps the Maximum cost box from clearing", () => {
  const session = plan({
    currencyCode: "USD",
    flatFee: { amount: 2, unit: "SESSION" },
    maxFee: { amount: 10.25, unit: "SESSION" },
  });
  assert.equal(session.fill?.maxCost, undefined, "the charger's own maximum fills the box, not a zero");
  assert.ok(
    describeStationPlan(session, "$").used.some((l) => /10\.25/.test(l)),
    "the maximum should be listed with what Apply fills",
  );
  const period = plan({
    currencyCode: "USD",
    flatFee: { amount: 2, unit: "SESSION" },
    maxFee: { amount: 25, unit: "HOUR", duration: 300 },
  });
  assert.equal(
    period.fill?.maxCost,
    0,
    "a maximum per 5 hours can't go in a per-session box, so the last charger's must go",
  );
});

// A listed minimum is filled from the preview's limits, so the plan must not zero it.
test("a charger that lists a minimum doesn't clear the Minimum cost box", () => {
  const p = plan({ currencyCode: "USD", flatFee: { amount: 2, unit: "SESSION" }, minFee: { amount: 3.49 } });
  assert.equal(p.fill?.minCost, undefined, "the charger's own minimum fills the box, not a zero");
  assert.ok(
    describeStationPlan(p, "$").used.some((l) => /3\.49/.test(l)),
    "the minimum should be listed with what Apply fills",
  );
});

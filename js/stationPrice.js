// stationPrice.js - prices looked up from a charging network, planned by the
// same rules as a screenshot (priceText.js), plus what a network's answer
// knows and a screenshot doesn't: which parts of the price it lists in full,
// a question about the user's own situation ("How do you start a charge
// here?"), the charger's speed, and prices it lists that the calculator
// can't hold.
//
// Every network is a provider module with one contract, so another network
// is one more file in PROVIDERS and in the two offline file lists.
// test/stationPrice.test.mjs checks each one keeps it.
//
//   { id, label,                     // label: the network's name on screen
//     recipient,                     // who is told, in the consent text
//     servers?, area?,               // where a nearby search goes and works, as the
//                                    // consent says it ("US and Canada")
//     can: { nearby, link, map?, others? },   // others: it lists other networks' chargers too
//     covers(here),                  // nearby: whether it is asked about this point
//     inArea?(here),                 // in its area with its servers off: "not here yet"
//     linkStation(text) -> ref|null, // link: a pasted station link, read on the phone
//     nearby(here, { signal, allowed, km? }) -> { stations, partial, km? }
//                                    // asks allowed() before every send; lists
//                                    // only chargers within `km`, by default
//                                    // about half a mile, the user being at
//                                    // the charger; km: how far it looked
//     stationInfo(ref, { signal }) -> info
//     quote(info, { choices }) -> quote,      // see chargepoint.js quote()
//     about?(info) -> facts,                  // what the charger is: chargepoint.js about()
//     forCache?(info) -> { own, shared },     // what a phone may keep (priceCache.js), never
//     fromCache?(own, shared) -> info }       // anything live; shared: the price, stored once
//
// A ref is { provider: id, id }, plus anything the provider needs to find it
// again. A listed station is a ref with site, label, address, km, powerKw, dc
// and network (whose charger it is, when not the provider's own); a map's may add startPrice { amount, per: "kwh" | "hour" | "day",
// currency }, its map's main fee, which the fees it leaves out only raise. A failed request throws an error whose kind is "offline",
// "slow", "busy" or "invalid" to be told so (see chargepoint.js LookupError);
// any other reads as an answer that couldn't be read. The consent text says a
// nearby search sends the approximate location and a pick the charger's number.
//
// A provider checks its own network's answers; nothing here reads a raw one.

import * as chargepoint from "./providers/chargepoint.js";
import { planPriceFill, describePlan } from "./priceText.js";
import { moneyText } from "./currency.js";

export const PROVIDERS = [chargepoint];

export const providerById = (id) => PROVIDERS.find((p) => p.id === id) ?? null;

// The station a pasted text links to, from the first provider that knows the
// link, or null. Nothing is sent to read it.
export function stationFromLink(text) {
  for (const p of PROVIDERS) {
    if (!p.can.link) continue;
    const ref = p.linkStation(text);
    if (ref) return ref;
  }
  return null;
}

export const nearbyProviders = (here) => PROVIDERS.filter((p) => p.can.nearby && p.covers(here));

// The calculator's speed is an AC outlet's, up to 22 kW. A listed speed is
// set only when it can be nothing else: every port AC and agreeing, and the
// network saying outright that the power isn't shared or turned down.
const MAX_AC_KW = 22;

function speedOf(station, settable) {
  const kw = station?.powerKw;
  if (!(kw > 0)) return null;
  const kwText = `${Math.round(kw * 10) / 10} kW`;
  if (station.level !== "ac") {
    return {
      kw,
      set: false,
      text:
        station.level === "dc"
          ? `Charger speed: up to ${kwText} (DC fast). The calculator's speed is for AC chargers, so it isn't set.`
          : `Charger speed: up to ${kwText}. Its ports don't agree, so it isn't set.`,
    };
  }
  if (kw > MAX_AC_KW)
    return {
      kw,
      set: false,
      text: `Charger speed: up to ${kwText}. Above ${MAX_AC_KW} kW isn't AC charging, so it isn't set.`,
    };
  if (station.shared !== false || station.reduced !== false) {
    return {
      kw,
      set: false,
      text: `Charger speed: up to ${kwText}, which may be shared with other ports or turned down, so it isn't set.`,
    };
  }
  if (!settable)
    return {
      kw,
      set: false,
      text: `Charger speed: ${kwText}. Set only for a car from the list while the speed is still 6.6 kW, so yours is kept.`,
    };
  return { kw, set: true, text: `Charger speed: ${kwText}` };
}

const words = (extra = {}) => ({ used: [], shown: [], checks: [], ...extra });

// "Not included: Parking (C$2.00/hr 6:00 AM–10:00 PM). <why>", on every
// path, so a price the calculator can't hold is always in view.
function notIncluded(missing) {
  return missing.map((m) => `Not included: ${m.label}${m.listedAs ? ` (${m.listedAs})` : ""}. ${m.reason}`);
}

const STATUSES = new Set(["ready", "partial", "needsChoice", "unsupported", "invalid"]);

// A few words for prices the planner couldn't place: "$0.30/kWh, $0.40/kWh (Sat, Sun)".
function itemsText(items, cur) {
  const unit = { kWh: "/kWh", hr: "/hr", min: "/min", session: " per session" };
  return items
    .map((i) => `${moneyText(cur, i.amount)}${unit[i.unit] ?? ""}${i.days && i.days !== "all" ? ` (${i.days})` : ""}`)
    .join(", ");
}

// A plan for the preview from one quote, in the calculator's currency `cur`.
// `speedSettable` is whether the calculator's speed may be set now (a car
// from the list, the speed untouched). The plan is planPriceFill's, plus:
// - station, status, choices, missing, caution: from the quote (`quote.ownerZero`:
//   the owner listed a zero outright, which counts as a price);
// - speed: { kw, set, text } or null;
// - more: extra lines for the preview ({ used, shown, checks }).
export function planStationPrice(quote, cur, { speedSettable = false } = {}) {
  // An answer this code doesn't know how to read is no price at all.
  if (!STATUSES.has(quote?.status))
    quote = {
      ...quote,
      status: "invalid",
      notes: [...(quote?.notes ?? []), "The answer couldn't be read."],
      read: { items: [], unread: [] },
    };
  const more = words();
  more.checks.push(...(quote.notes ?? []), ...(quote.caution ? [quote.caution] : []));
  const who = providerById(quote.station?.ref?.provider)?.label ?? "";
  const missing = (quote.missing ?? []).map((m) => ({ ...m, who }));
  const base = {
    station: quote.station,
    status: quote.status,
    choices: quote.choices ?? [],
    missing,
    caution: quote.caution ?? "",
    speed: null,
    more,
  };

  // Nothing to plan yet (a question first), or nothing to plan from. Prices
  // in another currency are still said first, before any question (G3).
  if (quote.status === "needsChoice" || quote.status === "unsupported" || quote.status === "invalid") {
    const blocked = quote.status === "invalid" ? null : planPriceFill(quote.read, cur).blocked;
    // What could be read is still shown, in its own currency, so the user
    // can type it in from the charger's screen (G8).
    const own = quote.read?.currency;
    if (quote.status === "invalid" && own && quote.read.items?.length) {
      const listed = describePlan(planPriceFill({ ...quote.read, currency: own }, own), own);
      more.shown.push(...listed.used, ...listed.shown);
    }
    if (quote.status === "invalid") more.shown.push(...notIncluded(missing));
    return { ...base, fill: null, blocked, used: [], shown: [], checks: [], unreadLimits: [] };
  }

  const plan = { ...planPriceFill(quote.read, cur), ...base };
  if (plan.blocked) return plan;

  // A part the answer lists in full costs nothing beyond what it lists, so
  // the last charger's entry for it is replaced. A part it lists only in
  // part keeps the user's entry, and is named in the preview.
  // Apply needs a price of the owner's placed: energy, station time or the
  // owner's session fee. ChargePoint's own service and guest fees, a tax or a
  // zero inferred from what isn't listed are not the price of charging, so
  // with only those nothing is filled, zeroed or sped up (246651, 4785923,
  // with either way of starting), and the prices stay in view to type in.
  const items = quote.read.items;
  const owner =
    quote.ownerZero === true ||
    (Boolean(plan.fill) &&
      (Boolean(plan.fill.rateMode) ||
        plan.fill.timeTiers?.length > 0 ||
        (plan.fill.sessionFee !== undefined && items.some((i) => i.kind === "session" && i.owner))));
  if (!owner) {
    // What could be read is listed to type in, with what couldn't, and the
    // limits and idle fee the charger lists, as plain prices.
    // Limits are listed below, once, as plain prices.
    if (plan.fill) more.shown.push(...describePlan({ ...plan, shown: [] }, cur).used);
    for (const s of plan.shown.filter((x) => ["floor", "cap", "idle"].includes(x.kind)))
      more.shown.push(`${s.item.label}: ${itemsText([s.item], cur)}`);
    plan.shown = [];
    plan.fill = null;
    more.shown.push(...notIncluded(missing));
    return plan;
  }
  const fill = { ...(plan.fill ?? {}) };
  const notUsed = (kinds) => plan.shown.some((s) => kinds.includes(s.kind));
  const done = quote.complete ?? {};
  // A price the network lists but the planner couldn't place is one the user
  // has to enter: the result waits for them to say they have (R4-2).
  const placed = {
    energy: Boolean(fill.rateMode),
    time: fill.timeTiers !== undefined,
    session: fill.sessionFee !== undefined,
  };
  for (const [component, kind, label] of [
    ["energy", "energy", "Energy"],
    ["time", "time", "Station time"],
    ["session", "session", "Session fee"],
  ]) {
    const listed = items.filter((i) => i.kind === kind && i.amount > 0);
    if (!placed[component] && listed.length && !missing.some((m) => m.component === component)) {
      missing.push({
        component,
        label,
        listedAs: itemsText(listed, cur),
        reason: "The calculator couldn't fit it as listed, so enter today's yourself.",
        addable: false,
        needsEntry: true,
        who,
      });
    }
  }
  for (const m of missing) if (m.component === "energy") m.needsEntry = true;
  if (
    !fill.rateMode &&
    done.energy &&
    !items.some((i) => i.kind === "energy") &&
    !missing.some((m) => m.component === "energy")
  ) {
    Object.assign(fill, { rateMode: "flat", yourRate: 0 });
    plan.checks = plan.checks.filter((c) => c.kind !== "noEnergy");
    more.checks.push(`${who || "The network"} lists no energy price for this charger, so the energy rate is ${cur}0.`);
  }
  if (
    fill.sessionFee === undefined &&
    done.session &&
    !notUsed(["sessionNotUsed"]) &&
    !plan.checks.some((c) => c.kind === "daySession")
  )
    fill.sessionFee = 0;
  if (fill.timeTiers === undefined && done.time && !items.some((i) => i.kind === "time")) fill.timeTiers = [];
  // A read limit is filled from the preview's limits; none listed clears its
  // box. A maximum per some hours isn't one per session, so it clears it too.
  if (done.limits && !items.some((i) => i.kind === "floor")) fill.minCost = 0;
  if (done.limits && !items.some((i) => i.kind === "cap" && i.unit === "session")) fill.maxCost = 0;

  const speed = speedOf(quote.station, speedSettable);
  plan.speed = speed;
  if (speed?.set) {
    fill.powerKw = speed.kw;
    more.used.push(speed.text);
  } else if (speed) more.shown.push(speed.text);

  more.shown.push(...notIncluded(missing));
  // A missing energy price is a price: never "enter 0".
  if (missing.some((m) => m.component === "energy")) plan.checks = plan.checks.filter((c) => c.kind !== "noEnergy");
  for (const m of missing.filter((x) => x.needsEntry)) {
    more.checks.push(
      `After Apply, enter today's ${m.label.toLowerCase()} yourself, then tap I've entered it. The result waits until you do.`,
    );
  }
  if (missing.some((m) => !m.needsEntry))
    more.checks.push(
      "After Apply, the result shows a subtotal, without a verdict, until you add each price not included or say it doesn't apply.",
    );

  plan.fill = Object.keys(fill).length ? fill : null;
  return plan;
}

// The preview's sentences for a station plan: the planner's, then the
// station's own.
export function describeStationPlan(plan, cur) {
  const w = plan.fill || plan.blocked ? describePlan(plan, cur) : { used: [], shown: [], checks: [], blocked: "" };
  return {
    used: [...w.used, ...plan.more.used],
    shown: [...w.shown, ...plan.more.shown],
    checks: [...w.checks, ...plan.more.checks],
    blocked: w.blocked,
  };
}

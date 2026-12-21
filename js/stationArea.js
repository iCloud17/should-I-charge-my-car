// stationArea.js - the charger map's rules, apart from any network and from
// the page: which chargers to look up first, what a looked-up price comes to
// for this car and this stop, whether the filter shows it, and what its pin
// says. A network keeps the contract in stationPrice.js; these rules never
// read a network's own answers.

import { verdict } from "./calc.js";
import { chargeDrawKw } from "./cars.js";
import { chargeResult } from "./chargeResult.js";
import { limitAmounts, limitsFromAmounts } from "./priceText.js";

// --- The filter ------------------------------------------------------------------

// "worth" is the calculator's own line: at least 5% cheaper than gas.
export const SHOW = ["worth", "25", "50", "free", "custom", "all"];
export const DEFAULT_FILTERS = { show: "worth", customPct: 30, plugs: true, available: false, accessible: false };

// Filters read back from storage are untrusted: anything off is the default.
export function cleanFilters(raw) {
  const f = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const pct = Number(f.customPct);
  return {
    show: SHOW.includes(f.show) ? f.show : DEFAULT_FILTERS.show,
    customPct: Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : DEFAULT_FILTERS.customPct,
    plugs: typeof f.plugs === "boolean" ? f.plugs : DEFAULT_FILTERS.plugs,
    available: f.available === true,
    accessible: f.accessible === true,
  };
}

// The filters as a network is asked them: neutral words each network maps
// onto its own. "plugs" is every plug a plug-in hybrid charges on in the US
// and Canada; there is no per-car plug data.
export const networkFilters = (f) => ({
  free: f.show === "free",
  plugs: f.plugs ? ["j1772"] : [],
  available: f.available,
  accessible: f.accessible,
});

// Whether the filter shows a charger. Anything not judged a sure price for
// this charge, and a charger marked as not for everyone, shows only under All.
export function shows(entry, f) {
  if (f.show === "all") return true;
  const j = entry?.judged;
  if (j?.state !== "ok" || entry.station?.limited) return false;
  if (f.show === "free") return j.free;
  if (f.show === "worth") return j.verdict === "worth" || Boolean(j.short);
  const need = f.show === "custom" ? f.customPct : Number(f.show);
  // shortcut: a short stop's saving is the tip's whole percent, unrounded would need bestValueTip to return it.
  return (j.short ? j.short.pct : j.savingsPct) >= need;
}

// --- Looking up ------------------------------------------------------------------

export function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// A charger's group within its own network; null-grouped chargers stand alone.
export const groupOf = (station, provider) => {
  const key = typeof provider?.priceGroup === "function" ? provider.priceGroup(station) : null;
  return `${station.provider}:${key ?? `#${station.id}`}`;
};

// What to look up next: one charger of each group no charger of has been
// looked up yet, nearest group first, so every pin gets a color soon; then
// the rest, nearest first, so each estimate is checked. `looked` holds the
// keys (provider:id) already looked up or on their way.
export function lookupOrder(stations, center, looked, groupOfStation) {
  const key = (s) => `${s.provider}:${s.id}`;
  const near = [...stations].sort((a, b) => kmBetween(center, a) - kmBetween(center, b));
  const started = new Set(near.filter((s) => looked.has(key(s))).map(groupOfStation));
  const first = [];
  for (const s of near) {
    const g = groupOfStation(s);
    if (looked.has(key(s)) || started.has(g)) continue;
    started.add(g);
    first.push(s);
  }
  const firstKeys = new Set(first.map(key));
  return [...first, ...near.filter((s) => !looked.has(key(s)) && !firstKeys.has(key(s)))];
}

// Runs `work(item)` over `items`, at most `inFlight` at once and starts
// at least `1000 / perSecond` ms apart, until all are done, the signal aborts,
// or a task throws an error whose kind is "busy": then nothing more starts.
// Each gap is up to half again as long, at random, so starts never beat the
// pace or keep a fixed beat. Other errors are the task's own business.
// Resolves { busy }.
export async function runQueue(
  items,
  work,
  {
    inFlight = 2,
    perSecond = 2,
    signal,
    now = Date.now,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    random = Math.random,
  } = {},
) {
  const gap = 1000 / perSecond;
  let next = 0;
  let nextStart = now();
  let busy = false;
  const lane = async () => {
    while (!busy && !signal?.aborted && next < items.length) {
      const item = items[next++];
      const at = Math.max(now(), nextStart);
      nextStart = at + gap * (1 + random() / 2);
      if (at > now()) await sleep(at - now());
      if (busy || signal?.aborted) return;
      try {
        await work(item);
      } catch (error) {
        if (error?.kind === "busy") busy = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, inFlight) }, lane));
  return { busy };
}

// Pins that would overlap on screen share one, led by the best by `rank`:
// a garage's chargers, or two sites across a driveway. `pointOf(item)` is its
// screen position in px; two pins join when closer than `w` across and `h`
// down, about a pin's size.
export function mergeNear(items, pointOf, rank, w = 64, h = 30) {
  const groups = [];
  for (const item of [...items].sort((a, b) => rank(b) - rank(a))) {
    const p = pointOf(item);
    const near = groups.find((g) => Math.abs(g.x - p.x) < w && Math.abs(g.y - p.y) < h);
    if (near) near.items.push(item);
    else groups.push({ x: p.x, y: p.y, items: [item] });
  }
  return groups.map((g) => g.items);
}

// --- What a looked-up price comes to ----------------------------------------------

// A plan from planStationPrice, judged for this car and stop exactly as Apply
// then the result card would. `trip`: { m (car, gas and stop numbers, canonical),
// cur, units, ceiling (the car's onboard limit, for chargeDrawKw), carChosen,
// nowMin }. Returns { state: "ok" | "choice" | "none", ... }: "choice" when the
// network asks how the user pays; "none" with a `reason` when the price can't
// be judged without a person.
export function judge(plan, station, trip) {
  if (plan?.status === "needsChoice") return { state: "choice" };
  if (!plan?.fill || plan.blocked)
    return none(plan?.blocked ? "Its price is in another currency." : "No price to judge.");
  if (plan.unreadLimits?.length) return none("It lists a minimum or maximum the app couldn't read.");
  const limits = limitsFromAmounts(limitAmounts(plan));
  if (limits.unsure.length) return none("It lists a minimum or maximum the app couldn't place.");
  const fill = plan.fill;
  const byTime = fill.rateMode === "dur" || fill.timeTiers?.some((t) => t.perHour > 0);
  if (station?.dc && byTime) return none("A DC charger billed by time: its speed isn't known here.");

  const m = {
    ...trip.m,
    yourRate: fill.rateMode === "flat" ? fill.yourRate : Number.NaN,
    sessionFee: fill.sessionFee ?? 0,
    minCost: limits.min > 0 ? limits.min : (fill.minCost ?? 0),
    maxCost: limits.max > 0 ? limits.max : (fill.maxCost ?? 0),
  };
  // As the calculator reads its rows: by-duration tiers price only from 0 min.
  const durTiers = fill.durTiers?.some((t) => t.start === 0) ? fill.durTiers : [];
  const r = chargeResult({
    m,
    cur: trip.cur,
    units: trip.units,
    rateMode: fill.rateMode ?? "flat",
    schedule: fill.schedule ?? [],
    durTiers,
    timeTiers: fill.timeTiers ?? [],
    taxRate: (fill.taxes ?? []).reduce((sum, t) => sum + (t.pct > 0 ? t.pct : 0), 0) / 100,
    // The charger's own speed only where Apply would set it; else the calculator's.
    drawKw: chargeDrawKw(plan.speed?.set ? plan.speed.kw : trip.m.powerKw, trip.ceiling),
    missingOpen: plan.missing ?? [],
    carChosen: trip.carChosen,
    nowMin: trip.nowMin,
  });
  if (!r.view.counted) return { state: "none", reason: r.view.headline, result: r };
  const v = verdict(r.effective, r.be);
  return {
    state: "ok",
    result: r,
    verdict: v,
    savingsPct: (1 - r.effective / r.be) * 100,
    free: r.full.totalCost === 0,
    short: r.view.showBriefly && r.tip ? { min: r.tip.min, pct: r.tip.pct } : null,
  };
}
const none = (reason) => ({ state: "none", reason });

// The part of a plan that decides its price, to tell whether an estimate held.
export const priceSig = (plan) =>
  JSON.stringify([
    plan?.status,
    plan?.fill,
    plan?.blocked,
    plan?.unreadLimits,
    plan ? limitAmounts(plan) : null,
    (plan?.missing ?? []).map((m) => [m.component, m.listedAs]),
  ]);

// --- The pin --------------------------------------------------------------------

// What a charger's pin says and how it looks. `tone` picks the color and is
// never the only signal: the symbol and the text say the same.
export function pinOf(entry) {
  const j = entry?.judged;
  if (!j) return { tone: "none", text: "\u2026", sub: "", say: "price not checked yet" };
  if (j.state !== "ok") return { tone: "none", text: "?", sub: "", say: "no verdict" };
  const pct = (n) => `${Math.round(Math.abs(n))}%`;
  if (j.short) {
    return {
      tone: "close",
      text: `\u23f1 ${j.short.pct}%`,
      sub: minutes(j.short.min),
      say: `worth it for a ${minutes(j.short.min)} stop, ${j.short.pct}% cheaper than gas`,
    };
  }
  if (j.free) return { tone: "worth", text: "\u2713 Free", sub: "", say: "free" };
  if (j.verdict === "worth")
    return {
      tone: "worth",
      text: `\u2713 ${pct(j.savingsPct)}`,
      sub: "",
      say: `worth it, ${pct(j.savingsPct)} cheaper than gas`,
    };
  if (j.verdict === "gas")
    return {
      tone: "gas",
      text: `\u2715 +${pct(j.savingsPct)}`,
      sub: "",
      say: `use gas, ${pct(j.savingsPct)} pricier than gas`,
    };
  return { tone: "close", text: `\u2248 ${pct(j.savingsPct)}`, sub: "", say: "a toss-up with gas" };
}
// What a zoomed-out bubble says about the chargers under it: how many the
// filter shows, of all the map knows there. All counts the worth-it ones, as
// "12 of 12" would say nothing. `name` is the filter's name, for the words.
export function tallyOf(items, f, name) {
  const total = items.length;
  const here = `charger${total === 1 ? "" : "s"} here`;
  if (!items.some((e) => e.judged))
    return { tone: "none", text: `${total} \u00b7 not checked`, say: `${total} ${here}, prices not checked` };
  const by = f.show === "all" ? { ...f, show: "worth" } : f;
  const shown = items.filter((e) => shows(e, by)).length;
  return {
    tone: shown ? "worth" : "zero",
    text: `${shown ? "\u2713 " : ""}${shown} of ${total}`,
    say: `${shown} of ${total} ${here}: ${f.show === "all" ? "Worth it" : name}`,
  };
}

const minutes = (min) => (min >= 90 ? `${Math.round((min / 60) * 10) / 10} hr` : `${Math.round(min)} min`);

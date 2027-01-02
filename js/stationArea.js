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
export const SORTS = ["best", "cheapest", "closest"];
// Every charger at first, so a first look never seems to be missing any.
export const DEFAULT_FILTERS = {
  show: "all",
  customPct: 30,
  plugs: true,
  others: true,
  available: false,
  accessible: false,
  sort: "best",
};

// Filters read back from storage are untrusted: anything off is the default.
export function cleanFilters(raw) {
  const f = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const pct = Number(f.customPct);
  return {
    show: SHOW.includes(f.show) ? f.show : DEFAULT_FILTERS.show,
    customPct: Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : DEFAULT_FILTERS.customPct,
    plugs: typeof f.plugs === "boolean" ? f.plugs : DEFAULT_FILTERS.plugs,
    others: f.others !== false,
    available: f.available === true,
    accessible: f.accessible === true,
    sort: SORTS.includes(f.sort) ? f.sort : DEFAULT_FILTERS.sort,
  };
}

// The list's order. "best": Recommended, the worth-it chargers that nothing
// beats on both price and distance, nearest first, then the other worth-it
// ones, then toss-ups, then the pricier ones, each nearest first; "cheapest";
// "closest". `rankOf` is how much cheaper than gas (-Infinity: no price),
// `kmOf` how far, `toneOf` its pin's tone (pinOf). Chargers with no price go
// last, nearest first.
export function sortRows(rows, how, rankOf, kmOf, toneOf) {
  const byKm = [...rows].sort((a, b) => kmOf(a) - kmOf(b) || rankOf(b) - rankOf(a));
  if (how === "closest") return byKm;
  const priced = byKm.filter((r) => rankOf(r) > -Infinity);
  const unpriced = byKm.filter((r) => rankOf(r) === -Infinity);
  if (how === "cheapest") return [...priced.sort((a, b) => rankOf(b) - rankOf(a) || kmOf(a) - kmOf(b)), ...unpriced];
  // Nearest first, a charger leads unless one nearer is as cheap or cheaper (a
  // twin at the same price within 50 m, as at one garage, leads with it). A
  // toss-up or one pricier than gas never leads, though nothing nearer beats it.
  const worth = priced.filter((r) => toneOf(r) === "worth" || toneOf(r) === "short");
  const tossUps = priced.filter((r) => toneOf(r) === "close");
  const front = new Set();
  let best = -Infinity;
  let bestKm = 0;
  for (const r of worth) {
    if (rankOf(r) < best || (rankOf(r) === best && kmOf(r) > bestKm + 0.05)) continue;
    if (rankOf(r) > best) bestKm = kmOf(r);
    best = rankOf(r);
    front.add(r);
  }
  return [
    ...front,
    ...worth.filter((r) => !front.has(r)),
    ...tossUps,
    ...priced.filter((r) => !worth.includes(r) && !tossUps.includes(r)),
    ...unpriced,
  ];
}

// The filters as a network is asked them: neutral words each network maps
// onto its own. "plugs" is every plug a plug-in hybrid charges on in the US
// and Canada; there is no per-car plug data.
export const networkFilters = (f) => ({
  free: f.show === "free",
  plugs: f.plugs ? ["j1772"] : [],
  // Other networks' "free" isn't trusted, so Free only doesn't ask for them.
  others: f.others && f.show !== "free",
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
  // As the pin shows it: one that reads 25% is 25%+. A short stop's is already whole.
  return Math.round(j.short ? j.short.pct : j.savingsPct) >= need;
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

// What to look up next: one charger per unit (a likely-same-price group, or
// a charger alone), nearest first, most needed first. `needOf(s)`: 0 needs no
// lookup, then the lower the sooner. A unit with any charger in `looked` (looked up or on its way)
// waits on that one.
export function lookupOrder(stations, center, looked, unitOf, needOf) {
  const key = (s) => `${s.provider}:${s.id}`;
  const started = new Set(stations.filter((s) => looked.has(key(s))).map(unitOf));
  const units = new Map();
  for (const s of stations) {
    const need = needOf(s);
    const u = unitOf(s);
    if (!need || started.has(u)) continue;
    const km = kmBetween(center, s);
    const best = units.get(u);
    if (!best || need < best.need || (need === best.need && km < best.km)) units.set(u, { s, need, km });
  }
  return [...units.values()].sort((a, b) => a.need - b.need || a.km - b.km).map((u) => u.s);
}

// Runs `work(item)` over `items`, at most `inFlight` at once and starts
// at least `1000 / perSecond` ms apart, until all are done or the signal
// aborts. Each gap is up to half again as long, at random, so starts never
// beat the pace or keep a fixed beat. A task that throws an error whose kind
// is "busy" is tried again after everything waits `waits[0]` ms, then
// `waits[1]`; one more and nothing more starts. Other errors are the task's
// own business. Resolves { busy }.
export async function runQueue(
  items,
  work,
  {
    inFlight = 2,
    perSecond = 2,
    waits = [5000, 10000],
    signal,
    now = Date.now,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    random = Math.random,
  } = {},
) {
  const queue = [...items];
  const gap = 1000 / perSecond;
  let next = 0;
  let nextStart = now();
  let busy = false;
  let tries = 0;
  let waitFrom = Number.NEGATIVE_INFINITY;
  let waitUntil = Number.NEGATIVE_INFINITY;
  const lane = async () => {
    while (!busy && !signal?.aborted && next < queue.length) {
      const item = queue[next++];
      // A wait that began while this lane slept: it takes a new turn after it.
      do {
        const at = Math.max(now(), nextStart, waitUntil);
        nextStart = at + gap * (1 + random() / 2);
        if (at > now()) await sleep(at - now());
      } while (now() < waitUntil);
      if (busy || signal?.aborted) return;
      const started = now();
      try {
        await work(item);
      } catch (error) {
        if (error?.kind !== "busy") continue;
        // Busy answers to tasks already out when a wait began are that wait's.
        if (started > waitFrom) {
          if (tries === waits.length) busy = true;
          else {
            waitFrom = now();
            waitUntil = waitFrom + waits[tries++];
          }
        }
        if (!busy) queue.push(item);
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
// nowMin, at?: the time now, savedAt?: when the price was looked up }.
// Returns { state: "ok" | "choice" | "none", ... }:
// "choice" when the network asks how the user pays; "none" with a `reason`,
// or the card's own words, when the price can't be judged without a person.
// `notes`: a fee left out as this charge doesn't touch its hours.
export function judge(plan, station, trip) {
  if (plan?.status === "needsChoice") return { state: "choice" };
  if (!plan?.fill || plan.blocked)
    return none(plan?.blocked ? "Its price is in another currency." : plan?.caution || "No price to judge.");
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
  // You charge on the charger's clock: its time-of-day prices and fee hours
  // are read there, the phone's clock only when the charger's can't be read.
  const at = trip.at ?? Date.now();
  const clock = chargerClock(plan.station?.timeZone, at, trip.savedAt ?? at);
  const args = {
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
    nowMin: clock === null ? trip.nowMin : clock % 1440,
  };
  let r = chargeResult(args);
  // A fee charged only at hours this charge (from now until it's done) doesn't
  // touch, on the charger's clock, doesn't apply; the charge's length doesn't
  // depend on it. Only at the charger's own speed: the calculator's could make
  // the charge look shorter than it is.
  const skipped = args.missingOpen.filter(
    (x) => plan.speed?.set && x.paidHours && clock !== null && !touches(x.paidHours, clock, r.session.minutes),
  );
  const open = args.missingOpen.filter((x) => !skipped.includes(x));
  if (skipped.length) r = chargeResult({ ...args, missingOpen: open });
  const said = (x) => `${x.label}${x.listedAs ? ` (${x.listedAs})` : ""}`;
  const notes = skipped.map((x) => `${said(x)} doesn't apply to a charge starting now.`);
  if (plan.caution) notes.push(plan.caution);
  if (!r.view.counted) {
    // The map has no place to add a price or say it doesn't apply, as the calculator does.
    if (r.view.limitBound?.kind === "missing") {
      const many = open.length > 1;
      const cant = open.every((x) => x.needsEntry)
        ? `can't price ${many ? "them" : "it"}`
        : `can't tell if ${many ? "they apply" : "it applies"}`;
      r.view.sub = `Not included: ${open.map(said).join("; ")}. The map ${cant}, so it gives no verdict. Check the charger's screen.`;
    }
    return { state: "none", result: r, notes };
  }
  const v = verdict(r.effective, r.be);
  return {
    state: "ok",
    result: r,
    verdict: v,
    savingsPct: (1 - r.effective / r.be) * 100,
    free: r.full.totalCost === 0,
    short: r.view.showBriefly && r.tip ? { min: r.tip.min, pct: r.tip.pct } : null,
    notes,
  };
}
const none = (reason) => ({ state: "none", reason });

// The minute of the week (Monday 0:00 is 0) at `at` on the charger's clock,
// which ChargePoint gives as "GMT-8:00", summer time included, as it was at
// `savedAt`; null when it can't be read. A clock change since then moves it as
// it moved the phone's (by the rules where the phone is now, so not a trip).
// shortcut: an hour off when the phone's place changes clocks on other days
// than the charger's (Arizona, Hawaii, Saskatchewan, abroad), until checked
// live; fee hours keep an hour's margin.
function chargerClock(timeZone, at, savedAt) {
  const zone = /^GMT([+-])(\d{1,2}):(\d{2})$/.exec(timeZone ?? "");
  if (!zone || zone[2] > 14 || zone[3] > 59) return null;
  const moved = new Date(savedAt).getTimezoneOffset() - new Date(at).getTimezoneOffset();
  const local = new Date(at + ((zone[1] === "-" ? -1 : 1) * (zone[2] * 60 + Number(zone[3])) + moved) * 60000);
  return ((local.getUTCDay() + 6) % 7) * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
}

// Whether a charge of `minutes` from minute `start` of the week touches a
// fee's paid hours ([day (Monday 0), from, to] in minutes, `to` 0 meaning
// midnight); true when unsure.
function touches(paidHours, start, minutes) {
  if (!(minutes > 0)) return true;
  return paidHours.some(([day, from, to]) => {
    const a = day * 1440 + from - 60;
    const b = day * 1440 + (to > from ? to : to + 1440) + 60;
    // The week wraps: a Sunday-night charge runs into Monday.
    return [-10080, 0, 10080].some((w) => a + w < start + minutes && start < b + w);
  });
}

// The part of a plan that decides its price, to tell whether an estimate held.
export const priceSig = (plan) =>
  JSON.stringify([
    plan?.status,
    plan?.fill,
    plan?.blocked,
    plan?.unreadLimits,
    plan ? limitAmounts(plan) : null,
    (plan?.missing ?? []).map((m) => [m.component, m.listedAs]),
    plan?.caution,
  ]);

// --- The pin --------------------------------------------------------------------

// What a charger's pin says and how it looks. `tone` picks the color and is
// never the only signal: a minus is cheaper than gas, a plus pricier, and a
// toss-up, which can lean either way, keeps its ≈.
export function pinOf(entry) {
  const j = entry?.judged;
  if (!j) return { tone: "none", text: "\u2026", sub: "", say: "price not checked yet" };
  if (j.state !== "ok") return { tone: "none", text: "?", sub: "", say: "no verdict" };
  const pct = (n) => `${Math.round(Math.abs(n))}%`;
  if (j.short) {
    return {
      tone: "short",
      text: `\u23f1 \u2212${j.short.pct}%`,
      sub: minutes(j.short.min),
      say: `worth it for a ${minutes(j.short.min)} stop, ${j.short.pct}% cheaper than gas`,
    };
  }
  if (j.free) return { tone: "worth", text: "Free", sub: "", say: "free" };
  if (j.verdict === "worth")
    return {
      tone: "worth",
      text: `\u2212${pct(j.savingsPct)}`,
      sub: "",
      say: `worth it, ${pct(j.savingsPct)} cheaper than gas`,
    };
  if (j.verdict === "gas")
    return {
      tone: "gas",
      text: `+${pct(j.savingsPct)}`,
      sub: "",
      say: `use gas, ${pct(j.savingsPct)} pricier than gas`,
    };
  const lean = Math.round(j.savingsPct);
  const sign = lean > 0 ? "\u2212" : lean < 0 ? "+" : "";
  return {
    tone: "close",
    text: `\u2248 ${sign}${pct(lean)}`,
    sub: "",
    say: lean ? `a toss-up, ${pct(lean)} ${lean > 0 ? "cheaper" : "pricier"} than gas` : "a toss-up, the same as gas",
  };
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

// --- Shades within a color ----------------------------------------------------

// Where each of one color's pins sits, 0 (palest) to 1 (darkest), from how
// strong each is (`values`: higher is darker). The whole range is used only
// when they differ by `full` points or more; closer ones are squeezed toward
// the middle in proportion, so a small gap never looks big. One pin, or all
// equal, sits in the middle: the color's usual shade.
export function spreadShades(values, full = 20) {
  const lo = Math.min(...values);
  const spread = Math.max(...values) - lo;
  if (!(spread > 0)) return values.map(() => 0.5);
  const squeeze = Math.min(1, spread / full);
  return values.map((v) => 0.5 + ((v - lo) / spread - 0.5) * squeeze);
}

// One price scale, palest in the middle (about what gas costs) and deeper
// toward each end, as OKLCH stops [at, L, C, H]. Greens are solid: light,
// the shade where the text turns white (both black and white pass 4.5:1
// there), the usual green, and dark; their light end stays clear of the
// pale middle. Toss-ups are that middle, leaning peach when pricier and
// green when cheaper; reds are tints that deepen as they get pricier. Both
// keep dark text, and have dim versions (DIM) for the dark map, where a pale
// pin would glow.
const TEXT_TURNS = 0.3;
const RAMPS = {
  worth: [
    [0, 0.8, 0.09, 150.1],
    [TEXT_TURNS, 0.5514, 0.1234, 150.1],
    [0.5, 0.5273, 0.1371, 150.1],
    [1, 0.36, 0.1028, 150.1],
  ],
  close: [
    [0, 0.93, 0.05, 60],
    [0.5, 0.95, 0.035, 95],
    [1, 0.93, 0.05, 125],
  ],
  gas: [
    [0, 0.9, 0.06, 27.3],
    [1, 0.75, 0.14, 27.3],
  ],
};
const DIM = {
  close: [
    [0, 0.31, 0.03, 60],
    [0.5, 0.31, 0.03, 95],
    [1, 0.31, 0.03, 125],
  ],
  gas: [
    [0, 0.27, 0.045, 27.3],
    [1, 0.36, 0.12, 27.3],
  ],
};

// A pin's fill and text color at `t` along its color's gradient; a tinted
// color also gives its dark-map fill and text (dimFill, dimText).
export function shadeOf(tone, t) {
  const [L, C, H] = along(RAMPS[tone], t);
  if (!DIM[tone]) return { fill: oklchHex(L, C, H), text: t >= TEXT_TURNS ? "#fff" : "#000" };
  const dim = along(DIM[tone], t);
  return { fill: oklchHex(L, C, H), text: "#000", dimFill: oklchHex(...dim), dimText: oklchHex(0.91, 0.05, dim[2]) };
}

function along(stops, t) {
  const i = Math.max(
    1,
    stops.findIndex(([at]) => at >= t),
  );
  const [a, b] = [stops[i - 1], stops[i]];
  const u = (t - a[0]) / (b[0] - a[0]);
  return [1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * u);
}

// OKLCH to an sRGB hex color (Björn Ottosson's OKLab matrices).
function oklchHex(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const gamma = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  return `#${rgb
    .map((x) =>
      Math.round(Math.min(1, Math.max(0, gamma(x))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

// --- What a charger is ------------------------------------------------------------

// A charger's facts from its looked-up info, with the gaps filled from what
// its map says, live: a saved price never knows how many ports are free now.
export function mergeFacts(fromInfo, fromMap) {
  if (!fromInfo || !fromMap) return fromInfo ?? fromMap ?? null;
  const known = (v) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length);
  const keys = Object.keys({ ...fromMap, ...fromInfo });
  return Object.fromEntries(keys.map((k) => [k, known(fromInfo[k]) ? fromInfo[k] : fromMap[k]]));
}

// A network's facts (stationPrice.js about()) as the lines the charger's sheet
// shows, each [icon, text]; a line with nothing known is left out.
export function factLines(f) {
  if (!f) return [];
  const n = f.ports;
  const lines = [
    [
      "plug",
      [
        n && `${n} port${n === 1 ? "" : "s"}`,
        ...f.plugs,
        ...f.levels,
        f.kw && `${f.kwVaries ? "up to " : ""}${f.kw} kW`,
      ],
    ],
    [
      "now",
      [
        f.free != null && n && `${f.free} of ${n} free now`,
        f.open === true ? "Open" : f.open === false ? "Closed now" : "",
      ],
    ],
    ["owner", [f.owner && `Run by ${f.owner}`]],
    [
      "access",
      [
        f.everyone === true ? "Open to everyone" : f.everyone === false ? "Not open to everyone" : "",
        f.accessibleParking && "Accessible parking",
      ],
    ],
  ];
  return lines.map(([icon, parts]) => [icon, parts.filter(Boolean).join(" \u00b7 ")]).filter(([, text]) => text);
}

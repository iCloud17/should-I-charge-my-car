// cardUi.js - the pure rules behind the result card: which of the four states
// it is in, every string it paints, what the effective rate says it includes,
// how a clock time reads, and how a number is trimmed for display.
//
// Split out of main.js for the reason everything else in this project is split
// out: a rule a test cannot import is a rule nothing holds. main.js touches the
// DOM at load, so anything left in it can only be scanned as text. Everything
// here takes values and returns values, touches no DOM, and is exercised in
// test/cardUi.test.mjs.

import { verdict, rateAtTime, cheapestPeriod, chargeCurve } from "./calc.js";
import { money, formatDuration } from "./ui.js";
import { gasPriceForDisplay, kmFromMiles, labels } from "./units.js";
import { presetMatchesKw } from "./cars.js";
const BRIEF_MAX_MIN = 60;

// What the effective rate includes beyond the entered price. Sales tax is not a
// fee, so it is named as itself; "fees" stays plural because it covers the
// per-session and per-hour ones together.
//
// feesLeftOut: the charger has fees, but with no battery size or no charge
// power there is no kWh to spread them over, so the rate is judged without
// them (effectivePerKwh) and says so rather than claiming to include them.
export function inclusionNote(hasTax, hasFee, feesLeftOut = false) {
  if (feesLeftOut) return hasTax ? " incl. tax, before fees" : " before fees";
  if (hasTax && hasFee) return " incl. tax and fees";
  if (hasTax) return " incl. tax";
  if (hasFee) return " incl. fees";
  return "";
}

// The price per kWh the card judges. A sized charge uses its all-in average
// (energy, fees and tax). With no battery size or charge power there is no kWh
// to spread the session and hourly fees over, so it is the energy rate the
// charge starts on, plus tax, which is per kWh either way. That rate comes from
// the active mode: outside Flat, Energy rate is hidden and can hold an old price.
export function effectivePerKwh({ hasRate, kwh, session, rateOf, startClockMin, taxRate }) {
  if (!hasRate) return NaN;
  return kwh > 0 ? session.effectivePerKwh : rateOf(startClockMin, 0) * (1 + taxRate);
}

export function numText(n, d) {
  if (!Number.isFinite(n)) return "";
  const f = Math.pow(10, d);
  return String(Math.round(n * f) / f);
}

// A dash for an unknown time, the same mark money() leaves in the sentence
// this is painted into.
export function fmtClock(min) {
  if (!Number.isFinite(min)) return "-";
  min = ((Math.round(min) % 1440) + 1440) % 1440;
  let h = Math.floor(min / 60);
  const m = min % 60;
  const ap = h < 12 ? "AM" : "PM";
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, "0")} ${ap}`;
}

// --- The result card as a value ---------------------------------------------
//
// cardFor is the four-arm decision chain of render() with the DOM taken out:
// same order, same conditions, same strings. Order matters. No gas price (or no
// car) first, then no charger price, then nothing to charge (the battery is at
// the target, or "Charge for" is at 0), then the real verdict. Inside the first
// arm, a priced and sized charge can still show its cost without a gas price,
// and a priced charge with nothing to charge says so there, because a gas price
// could only lead to that card.
//
// counted is true from the verdict arm only. The analytics funnel counts the
// verdicts shown, and render() gates those events on this flag rather than
// working out a second time which arm answered.
//
// null text means "leave what is already there". Three of the four arms hide an
// element without rewriting it, so its previous text survives behind
// [hidden] { display: none }. Returning "" instead would blank those nodes,
// which is a visible change the moment one is shown again.
const hiddenLine = () => ({ hidden: true, text: null });
const hiddenTip = () => ({ hidden: true, lead: null, sub: null });

function missingGasOrChargerPrompt(rateMode) {
  if (rateMode === "tod") {
    return "Start with your gas price or time-of-day rates. Add both to see which is cheaper.";
  }
  if (rateMode === "dur") {
    return "Start with your gas price or duration tiers. Add both to see which is cheaper.";
  }
  return "Start with your gas price or the energy rate. Add both to see which is cheaper.";
}

function chargerPricePrompt(rateMode) {
  if (rateMode === "tod") return "Add time-of-day rates to see what this charge costs.";
  if (rateMode === "dur") return "Add duration tiers to see what this charge costs.";
  return "Enter the energy rate to see what this charge costs.";
}

// The car figures a break-even still needs, named as their fields are labelled.
function missingFigures(m, units) {
  const L = labels(units);
  const names = [];
  if (!(m.mpg > 0)) names.push(`\u201cGas ${L.fuelEconomy}\u201d`);
  if (!(m.miPerKwh > 0)) names.push(`\u201cElectric ${L.evEfficiency}\u201d`);
  return names.join(" and ");
}

// Whether the "For this charge" row can turn the energy added into a distance.
const hasDistance = (miPerKwh) => Number.isFinite(miPerKwh) && miPerKwh > 0;

function rangeText(kwhIn, miPerKwh, units) {
  const kwhStr = `${kwhIn.toFixed(1)} kWh`;
  if (hasDistance(miPerKwh)) {
    const dist = miPerKwh * kwhIn;
    const distDisp = units === "metric" || units === "kmL" ? kmFromMiles(dist) : dist;
    return `${Math.round(distDisp)} ${labels(units).distance} \u00b7 ${kwhStr}`;
  }
  return kwhStr;
}

const nothingToCharge = (m) =>
  Number.isFinite(m.startPct) && Number.isFinite(m.targetPct) && !(m.targetPct > m.startPct);
const batteryFull = (m) => m.targetPct >= 100 || m.startPct >= 100;
// Whether a charge to a higher target could be sized at all: without a battery
// size and a charge power there is no energy or time to put a cost on.
const canSizeCharge = (m, drawKw) => m.batteryKwh > 0 && drawKw > 0;

// What to add so the fees count, named for what is actually missing. A list
// car always has a battery size, so there it is the charge power.
function sizingWanted(m, drawKw) {
  const battery = "your battery size under Adjust details";
  const power = "a charge power under Charger speed";
  const noBattery = !(m.batteryKwh > 0);
  const noPower = !(drawKw > 0);
  return noBattery && noPower ? `${battery} and ${power}` : noPower ? power : battery;
}

function feesLeftOutHint(m, drawKw) {
  return `Add ${sizingWanted(m, drawKw)} to include the fees.`;
}

// Battery is already at (or above) the charge target - there's nothing to
// charge, so a gas/charge verdict would be misleading. Show a neutral state.
// Built here once because the gas and no-gas arms both return it. Without a
// gas price, raising the target can only show a cost, so the sub does not
// promise a comparison there. And when that charge cannot be sized it shows no
// cost either, so the sub asks for the gas price as well, which together with
// a higher target gets a verdict on the rate alone.
function nothingToChargeCard(m, hasGas, showBriefly, canSize, ask = "add your gas price") {
  const atFull = batteryFull(m);
  return {
    verdict: "none",
    headline: atFull ? "\uD83D\uDD0B Battery's full" : "\uD83D\uDD0B Nothing to charge",
    sub: atFull
      ? "Already full, so there's nothing to charge."
      : !hasGas && !canSize
        ? `At your ${Math.round(m.targetPct)}% target. Raise \u201cCharge to\u201d and ${ask} to compare.`
        : `Already at your ${Math.round(m.targetPct)}% target. Raise \u201cCharge to\u201d ${hasGas ? "to compare" : "to see what it costs"}.`,
    detailLine: hiddenLine(),
    timeline: hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly,
    counted: false,
  };
}

// "Charge for" is at 0: a full charge would buy energy, but the one selected
// buys none. Not the same as a charge that cannot be sized at all (no battery
// size), where the full charge buys nothing either and the entered rate still
// gets a verdict.
const buysNoEnergy = (session, full) => full.kwhFromCharger > 0 && !(session.kwhFromCharger > 0);

// The empty state's ellipsis, in the muted colour because nothing was
// compared. Both arms return it, so it is built here once.
function noChargeSelectedCard(showBriefly) {
  return {
    verdict: "none",
    headline: "\u2026",
    sub: "Slide \u201cCharge for\u201d up to see what it costs.",
    detailLine: hiddenLine(),
    timeline: hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly,
    counted: false,
  };
}

// Whether the selected charge would buy energy once priced: the target is above
// the start and "Charge for" is above 0. A charge with no battery size is not
// ruled out, because the entered rate alone still gets a verdict.
const selectionBuysEnergy = (m, session, full) => !nothingToCharge(m) && !buysNoEnergy(session, full);

// The break-even does not depend on the charge, so it heads the card whatever
// is selected. The sub names what is still missing for a yes/no: the charger's
// price, plus "Charge to" or "Charge for" when the selected charge would buy
// nothing once priced. A full battery has nothing to raise, so it asks for
// nothing.
function breakEvenSub(m, session, full, rateMode) {
  if (selectionBuysEnergy(m, session, full)) {
    if (rateMode === "tod") return "Break-even price. Add your time-of-day rates below for a yes/no.";
    if (rateMode === "dur") return "Break-even price. Add your duration tiers below for a yes/no.";
    return "Break-even price. Enter the charger's energy rate for a yes/no.";
  }
  if (nothingToCharge(m) && batteryFull(m)) return "Break-even price. Already full, so there's nothing to charge.";
  const longer = nothingToCharge(m) ? "Raise \u201cCharge to\u201d" : "Slide \u201cCharge for\u201d up";
  const price =
    rateMode === "tod" ? "add time-of-day rates" : rateMode === "dur" ? "add duration tiers" : "enter the energy rate";
  return `Break-even price. ${longer} and ${price} for a yes/no.`;
}

// The charger's minimum and maximum per session, as the result uses them:
// the Minimum cost and Maximum cost boxes under Fees, typed or put there by a
// filled price, and any limit the filled price showed but we couldn't read
// (`noted.unread`). A box with an amount answers an unread limit of its kind.
// A minimum above the maximum can't both hold, so neither is billed and the
// result asks for the boxes to be corrected (`crossed`). Null when there are none.
export function chargerLimits(minCost, maxCost, noted) {
  const crossed = minCost > 0 && maxCost > 0 && minCost > maxCost;
  const min = minCost > 0 && !crossed ? minCost : null;
  const max = maxCost > 0 && !crossed ? maxCost : null;
  // Crossed boxes are the limits the user means, so nothing is left unread.
  const unread = crossed
    ? []
    : [].concat(noted?.unread ?? []).filter((kind) => !(kind === "floor" && min) && !(kind === "cap" && max));
  if (min === null && max === null && !unread.length && !crossed) return null;
  return { min, max, ...(unread.length ? { unread } : {}), ...(crossed ? { crossed } : {}) };
}

// The charger's minimum or maximum per session binds this charge: a total
// under the minimum costs the minimum, one over the maximum costs the
// maximum. chargeCurve (calc.js) bills the limit, so the verdict judges what
// the user pays and `applied` says the total is the limit's. A total still
// past a limit came from a calc.js cached from before it billed them, and a
// verdict on it would compare the wrong price with gas. Null when neither
// binds or the charge isn't sized.
export function limitBound(limits, session) {
  if (!limits || !(session.kwhFromCharger > 0) || !Number.isFinite(session.totalCost)) return null;
  if (session.limitApplied === "min" || session.limitApplied === "max") {
    return { kind: session.limitApplied, amount: session.totalCost, total: session.rawTotal, applied: true };
  }
  const total = session.totalCost;
  if (limits.min > 0 && total < limits.min - 0.005) return { kind: "min", amount: limits.min, total };
  if (limits.max > 0 && total > limits.max + 0.005) return { kind: "max", amount: limits.max, total };
  return null;
}

// The card while a limit binds that the total doesn't hold: the bound leads,
// and no verdict is given.
function limitCard(bound, { cur, session, drawKw }) {
  const atLeast = bound.kind === "min";
  return {
    verdict: "none",
    headline: `${atLeast ? "At least" : "At most"} ${money(bound.amount, cur)}`,
    sub: atLeast
      ? `This charger's minimum per session. This charge comes to ${money(bound.total, cur)}, so you'd pay the minimum. Charge longer to compare it with gas.`
      : `This charger's maximum per session. This charge comes to ${money(bound.total, cur)}, so you'd pay the maximum, which the comparison with gas doesn't include.`,
    detailLine: hiddenLine(),
    timeline:
      Number.isFinite(session.minutes) && session.minutes > 0
        ? {
            hidden: false,
            text: `Est. ${formatDuration(session.minutes)} to ${Math.round(session.soc)}% at ${numText(drawKw, 2)} kW`,
          }
        : hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly: false,
    counted: false,
    limitBound: bound,
  };
}

// A minimum or maximum the user chose to apply without (the screenshot showed
// one we couldn't read, or two that contradict each other) can turn the
// verdict one way only: a minimum can only add to the cost, so "Use gas"
// stands, while "Charge it" or a toss-up may not; a maximum can only take
// away, the other way round. Where the verdict could turn, the card says what
// the limit would have to be for charging to cost less than gas, from the
// break-even price, instead of a verdict. With both unknown, either way could
// turn; with the charge unsized there is no total to compare. Against free
// gas charging can't win whatever the limits, so the verdict stands. Null
// when nothing turns.
function unreadLimitAt(limits, v, be, sized) {
  const kinds = [].concat(limits?.unread ?? []);
  if (!kinds.length || !(be > 0)) return null;
  const floor = kinds.includes("floor");
  const cap = kinds.includes("cap");
  if (!sized) return floor && cap ? "both" : floor ? "floor" : "cap";
  if (floor && cap) return "both";
  if (floor && v !== "gas") return "floor";
  if (cap && v !== "worth") return "cap";
  return null;
}

function unreadLimitCard(kind, v, { m, be, cur, session, drawKw }) {
  const sized = session.kwhFromCharger > 0 && Number.isFinite(session.totalCost);
  const total = session.totalCost;
  const under = be * session.kwhFromCharger;
  const what = kind === "floor" ? "minimum" : kind === "cap" ? "maximum" : "minimum and maximum";
  const tossUp = sized && kind !== "both" && (v === "close" || (kind === "floor" ? total >= under : total <= under));
  const canSize = m.batteryKwh > 0 && drawKw > 0;
  const sub = !sized
    ? canSize
      ? `We couldn't read this charger's ${what}, and this charge couldn't be priced in full. Check the charger's prices.`
      : `We couldn't read this charger's ${what}, so its price per kWh alone can't say whether this beats gas. Add ${sizingWanted(m, drawKw)} to price the whole charge.`
    : kind === "both"
      ? `This charge comes to ${money(total, cur)}, not counting this charger's minimum and maximum, which we couldn't be sure of. It costs less than gas if the session comes to under ${money(under, cur)}; check them on the charger's screen or app.`
      : tossUp
        ? `This charge comes to ${money(total, cur)}, about the same as gas. This charger's ${what}, which we couldn't read, can only ${kind === "floor" ? "add to" : "lower"} it.`
        : `Charging costs less than gas if this charger's ${what} is under ${money(under, cur)}. This charge comes to ${money(total, cur)}${kind === "floor" ? "" : " before the maximum"}; we couldn't read the ${what}, so check it on the charger's screen or app.`;
  return {
    verdict: "none",
    headline: tossUp
      ? kind === "floor"
        ? "\u2248 Toss-up, or gas"
        : "\u2248 Toss-up, or charge it"
      : kind === "both"
        ? "Check the limits"
        : `Check the ${what}`,
    sub,
    detailLine: hiddenLine(),
    timeline:
      Number.isFinite(session.minutes) && session.minutes > 0
        ? {
            hidden: false,
            text: `Est. ${formatDuration(session.minutes)} to ${Math.round(session.soc)}% at ${numText(drawKw, 2)} kW`,
          }
        : hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly: false,
    counted: false,
    limitBound: { kind: "unread", limit: kind === "both" ? ["floor", "cap"] : [kind] },
  };
}

// A known minimum or maximum binds a total, and a charge with no size has none,
// so where the limit could turn the verdict (a minimum can only add, a maximum
// only take away) the card asks for the size instead. Null otherwise.
function unsizedLimitCard(limits, v, { m, be, cur, session, drawKw }) {
  // Against free gas charging can't win whatever the limits, as unreadLimitAt says.
  if (session.kwhFromCharger > 0 || !(be > 0)) return null;
  const kind = limits?.min > 0 && v !== "gas" ? "min" : limits?.max > 0 && v !== "worth" ? "max" : null;
  if (!kind) return null;
  const amount = kind === "min" ? limits.min : limits.max;
  return {
    verdict: "none",
    headline: `${kind === "min" ? "At least" : "At most"} ${money(amount, cur)}`,
    sub: `This charger's ${kind === "min" ? "minimum" : "maximum"} per session. Add ${sizingWanted(m, drawKw)} to price this charge and compare it with gas.`,
    detailLine: hiddenLine(),
    timeline: hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly: false,
    counted: false,
    limitBound: { kind, amount },
  };
}

// What a looked-up charger lists that the calculator couldn't hold, in a few
// words: "Parking (C$10.00/hr 8:00 AM–12:00 AM)".
export function missingText(m) {
  return `${m.label}${m.listedAs ? ` (${m.listedAs})` : ""}`;
}

// The card while a price the charger lists isn't in the total: the total is
// a subtotal, and no verdict is given until the user adds that price or says
// it doesn't apply. It comes before a minimum's card: the minimum may not
// bind once the missing price is in.
export function missingCard(missing, { cur, session, drawKw, hasRate }) {
  const sized = hasRate && session.kwhFromCharger > 0 && Number.isFinite(session.totalCost);
  const what = missing.map(missingText).join("; ");
  const it = missing.length > 1 ? "them" : "it";
  const does = missing.length > 1 ? "they don't" : "it doesn't";
  return {
    verdict: "none",
    headline: sized ? `Subtotal ${money(session.totalCost, cur)}` : "Prices not included",
    sub: `Not included: ${what}. Add ${it} or say ${does} apply, under Charger, to see whether this beats gas.`,
    detailLine: hiddenLine(),
    timeline:
      sized && Number.isFinite(session.minutes) && session.minutes > 0
        ? {
            hidden: false,
            text: `Est. ${formatDuration(session.minutes)} to ${Math.round(session.soc)}% at ${numText(drawKw, 2)} kW`,
          }
        : hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly: false,
    counted: false,
    limitBound: { kind: "missing" },
  };
}

// Minimum cost above Maximum cost: neither can be right, with or without a gas price.
function crossedLimitsCard() {
  return {
    verdict: "none",
    headline: "Check the limits",
    sub: "Minimum cost is more than Maximum cost, so neither is used. Correct one under Fees to see what this charge costs.",
    detailLine: hiddenLine(),
    timeline: hiddenLine(),
    touNote: hiddenLine(),
    timeNote: hiddenLine(),
    worthTip: hiddenTip(),
    showBriefly: false,
    counted: false,
    limitBound: { kind: "crossed" },
  };
}

export function cardFor(model) {
  const {
    m,
    be,
    cur,
    units,
    hasRate,
    session,
    full,
    drawKw,
    effective,
    showEffective,
    inclNote,
    rateMode,
    schedule,
    hasTimeTiers,
    worthLimitMin,
    fullNotWorth,
    tip,
    showBriefly,
    now,
    carChosen,
    feesLeftOut,
    limits = null,
    notIncluded = [],
  } = model;
  const bound = limitBound(limits, session);
  const unbilled = bound && !bound.applied ? bound : null;
  if (limits?.crossed && hasRate && selectionBuysEnergy(m, session, full)) return crossedLimitsCard();

  if (!Number.isFinite(be)) {
    const haveCar = m.mpg > 0 && m.miPerKwh > 0;
    // A chosen car missing a figure is costed like a car with no gas price,
    // and asked for the figure rather than for a car.
    const missing = !haveCar && carChosen ? missingFigures(m, units) : "";
    const costable = haveCar || missing !== "";
    const chargeIsSized = session.kwhFromCharger > 0;
    if (costable && hasRate && nothingToCharge(m)) {
      return nothingToChargeCard(
        m,
        false,
        showBriefly,
        canSizeCharge(m, drawKw),
        missing ? `fill in ${missing}` : undefined,
      );
    }
    if (costable && hasRate && buysNoEnergy(session, full)) return noChargeSelectedCard(showBriefly);
    if (hasRate && chargeIsSized) {
      if (notIncluded.length) return missingCard(notIncluded, model);
      if (unbilled) return limitCard(unbilled, model);
      // No gas price means no verdict, but the cost of the stop never needed one.
      return {
        verdict: "none",
        headline: money(session.totalCost, cur),
        sub: haveCar
          ? "Cost of this charge. Add your gas price to see if it beats filling up."
          : missing
            ? `Cost of this charge. Fill in ${missing} under Adjust details to compare it with gas.`
            : "Cost of this charge. Pick your car to compare it with gas.",
        detailLine: {
          hidden: false,
          text: showEffective
            ? `Effective ${money(effective, cur)}/kWh${inclNote}`
            : `You pay ${money(m.yourRate, cur)}/kWh`,
        },
        timeline:
          Number.isFinite(session.minutes) && session.minutes > 0
            ? {
                hidden: false,
                text: `Est. ${formatDuration(session.minutes)} to ${Math.round(session.soc)}% at ${numText(drawKw, 2)} kW`,
              }
            : hiddenLine(),
        touNote: hiddenLine(),
        timeNote: hiddenLine(),
        worthTip: hiddenTip(),
        showBriefly,
        counted: false,
        limitBound: bound,
      };
    }
    return {
      verdict: "close",
      headline: "\u2026",
      sub: haveCar
        ? !hasRate && chargeIsSized
          ? missingGasOrChargerPrompt(rateMode)
          : "Enter your local gas price to see the break-even."
        : missing
          ? !hasRate && chargeIsSized
            ? chargerPricePrompt(rateMode)
            : `${Number.isFinite(m.gasPrice) ? "Fill" : "Add your gas price and fill"} in ${missing} under Adjust details to see the break-even.`
          : "Pick your car to start.",
      detailLine: hiddenLine(),
      timeline: hiddenLine(),
      touNote: hiddenLine(),
      timeNote: hiddenLine(),
      worthTip: hiddenTip(),
      showBriefly,
      counted: false,
    };
  }

  if (!hasRate) {
    // No charger price yet - the break-even IS the headline answer.
    return {
      verdict: "worth",
      headline: `${money(be, cur)}/kWh`,
      sub: breakEvenSub(m, session, full, rateMode),
      detailLine: hiddenLine(),
      timeline: hiddenLine(),
      touNote: hiddenLine(),
      timeNote: hiddenLine(),
      worthTip: hiddenTip(),
      showBriefly,
      counted: false,
    };
  }

  if (nothingToCharge(m)) return nothingToChargeCard(m, true, showBriefly);
  if (buysNoEnergy(session, full)) return noChargeSelectedCard(showBriefly);
  if (notIncluded.length) return missingCard(notIncluded, model);
  if (unbilled) return limitCard(unbilled, model);

  const v = verdict(effective, be);
  const unsized = unsizedLimitCard(limits, v, model);
  if (unsized) return unsized;
  const unread = unreadLimitAt(limits, v, be, session.kwhFromCharger > 0 && Number.isFinite(session.totalCost));
  if (unread) return unreadLimitCard(unread, v, model);

  // Layman framing: the gas price that would cost the same per mile, plus how
  // much cheaper/pricier charging is per mile. Everyone intuits gas prices.
  const gasPerMile = m.gasPrice / m.mpg;
  const elecPerMile = effective / m.miPerKwh;
  const equivGas = (effective * m.mpg) / m.miPerKwh; // canonical $/gallon
  const equivDisp = gasPriceForDisplay(equivGas, units);
  const gasUnit = units === "imperial" ? "/gal" : "/L";
  const pct = gasPerMile > 0 ? Math.round((Math.abs(gasPerMile - elecPerMile) / gasPerMile) * 100) : 0;
  // "Pricier" as a percentage reads as confusing once it hits 100% (2x),
  // so at/above 100% we switch to a rounded multiplier ("~2x", "~2.5x",
  // "~3x") in 0.5 steps; under 100% the percentage is clear, so keep it.
  // Gate on the rounded pct (not mult >= 2) so floating-point values a hair
  // under 2x (e.g. 1.9999) still show "~2x" instead of "100% pricier".
  const mult = gasPerMile > 0 ? elecPerMile / gasPerMile : NaN;
  const pricier = pct >= 100 ? `~${Math.round(mult * 2) / 2}x the price` : `${pct}% pricier`;

  // Time-of-day suggestion based on the current clock time. Suppressed when a
  // best-value tip is showing, so the card gives one clear action, not two.
  let touNote = hiddenLine();
  if (rateMode === "tod" && schedule && schedule.length && !tip) {
    const nowRate = rateAtTime(schedule, now);
    const cheap = cheapestPeriod(schedule);
    touNote = {
      hidden: false,
      text:
        cheap && nowRate > cheap.rate + 1e-9
          ? `\u23F0 Cheaper from ${fmtClock(cheap.start)}: ${money(cheap.rate, cur)}/kWh (now ${money(nowRate, cur)})`
          : `\u2705 You're in the cheapest window now (${money(nowRate, cur)}/kWh)`,
    };
  }

  // Best-value tip: when a shorter charge is the smart move (rising duration
  // tiers, or a per-hour time fee whose $/kWh bottoms out below 100%), surface
  // the sweet spot in a distinct green block (miles + saving). Otherwise fall
  // back to the plain worth-limit note or hide it. The "Charge for" slider
  // answers "how far can I go."
  let timeNote = hiddenLine();
  let worthTip = hiddenTip();
  if (tip) {
    worthTip = {
      hidden: false,
      lead: `\uD83D\uDCA1 Best value: charge about ${formatDuration(tip.min)}`,
      sub: `~${tip.range} ${tip.rangeUnit} \u00b7 like ${tip.equiv}${tip.unit} gas, ${tip.pct}% cheaper`,
    };
  } else if (fullNotWorth && full.fullMinutes > 0) {
    // A charge with no size takes no time and buys nothing, so it can't be one that loses.
    timeNote = { hidden: false, text: `\u23F1\uFE0F Even a short charge here costs more than gas.` };
  } else if (worthLimitMin != null && worthLimitMin < full.fullMinutes - 0.5) {
    const why = hasTimeTiers ? "the time fee beats gas" : "the rate climbs past gas";
    timeNote = {
      hidden: false,
      text: `\u23F1\uFE0F Worth it up to about ${formatDuration(worthLimitMin)} of charging (~${Math.round(full.worthLimitSoc)}%). Longer, and ${why}.`,
    };
  }

  return {
    verdict: showBriefly ? "close" : v === "unknown" ? "close" : v,
    // "Briefly" for a genuinely short stop, "partway" once it runs long.
    headline: showBriefly
      ? tip.min <= BRIEF_MAX_MIN + 1e-6
        ? "\u26A1 Charge briefly"
        : "\u26A1 Charge partway"
      : v === "worth"
        ? "\u26A1 Charge it"
        : v === "gas"
          ? "\u26FD Use gas"
          : "\u2248 Toss-up",
    // The sub always describes the CURRENT selection (updates live with the
    // slider), so it never disagrees with the price shown for it just below.
    sub: !(m.gasPrice > 0)
      ? "Gas is free here, so charging can't win."
      : v === "worth"
        ? `Like ${money(equivDisp, cur)}${gasUnit} gas, ${pct}% cheaper`
        : v === "gas"
          ? mult > 100
            ? "Charging here costs far more than gas."
            : `Like ${money(equivDisp, cur)}${gasUnit} gas, ${pricier}`
          : pct > 0
            ? `About the same as gas (~${money(equivDisp, cur)}${gasUnit}), leaning ${elecPerMile < gasPerMile ? "cheaper" : "pricier"} ${pct}%`
            : `About the same as gas (~${money(equivDisp, cur)}${gasUnit})`,
    detailLine: {
      hidden: false,
      text: showEffective
        ? `Effective ${money(effective, cur)}/kWh${inclNote} \u00b7 break-even ${money(be, cur)}/kWh`
        : `You pay ${money(m.yourRate, cur)}/kWh \u00b7 break-even ${money(be, cur)}/kWh`,
    },
    // "How long" at a glance, using your saved battery / power / charge target.
    // With no battery size or charge power there is no time to give, and the
    // fees are left out of the verdict (inclusionNote), so the line says what
    // lets them in.
    timeline: feesLeftOut
      ? { hidden: false, text: feesLeftOutHint(m, drawKw) }
      : !showBriefly && v !== "gas" && Number.isFinite(session.minutes) && session.minutes > 0
        ? {
            hidden: false,
            text: `Est. ${formatDuration(session.minutes)} to ${Math.round(session.soc)}% at ${numText(drawKw, 2)} kW`,
          }
        : hiddenLine(),
    touNote,
    timeNote,
    worthTip,
    showBriefly,
    counted: true,
    limitBound: bound,
  };
}

export function advancedFor(model) {
  const { m, cur, units, session, effective, timeFee, drawKw, crossed = false } = model;

  const kwhIn = session.kwhIntoBattery;
  const hasKwh = Number.isFinite(kwhIn) && kwhIn > 0;
  const range = hasKwh ? rangeText(kwhIn, m.miPerKwh, units) : "-";
  const capped = Number.isFinite(drawKw) && Number.isFinite(m.powerKw) && drawKw < m.powerKw - 0.05;
  const hasTime = Number.isFinite(session.minutes) && session.minutes > 0;
  const timeFeeRow = timeFee > 0 ? { hidden: false, text: money(timeFee, cur) } : { hidden: true, text: null };
  const limitWord = session.limitApplied === "min" ? " (minimum)" : session.limitApplied === "max" ? " (maximum)" : "";
  // Crossed limit boxes leave no total anyone would pay (cardFor asks to fix them).
  const totalRow =
    !crossed && Number.isFinite(effective) && session.kwhFromCharger > 0 && Number.isFinite(session.totalCost)
      ? { hidden: false, text: `${money(session.totalCost, cur)}${limitWord}` }
      : { hidden: true, text: null };

  return {
    // Without a mi/kWh figure the row can only show energy, so it is not
    // called range. That energy is what the charger delivers and bills, more
    // than the usable size the Battery box shows, so it is named as the
    // charger's. A dash names no unit, so the default heading stands.
    rangeLabel: { hidden: false, text: hasKwh && !hasDistance(m.miPerKwh) ? "Energy from charger" : "Range added" },
    range: { hidden: false, text: range },
    timeLabel: {
      hidden: false,
      text: capped && hasTime ? `Time at ${numText(drawKw, 2)} kW (est.)` : "Time to charge (est.)",
    },
    time: { hidden: false, text: formatDuration(session.minutes) },
    timeFee: timeFeeRow,
    total: totalRow,
  };
}

// --- Best-value stop ----------------------------------------------------------
//
// The partial charge that saves the most against gas when charging longer gets
// pricier: rising by-duration tiers, or a by-the-hour time fee past the taper.
// The stop is chargeCurve's bestWorthMin, the stop that saves the most among
// those that are a clear win, walking the ALL-IN price (energy, every fee and
// tax), the same price the verdict and break-even use. By duration used
// to stop where a tier's bare energy rate first passed break-even, which left
// out tax and the time fee: a tier already pricier than gas after tax read as
// cheap, so the tip vanished or named a later, worse stop, and with a time fee
// it could recommend a stop that cost more than gas ("-68% cheaper").
//
// A tip is only offered when its stop is a confident win against gas (a free
// stop counts). By duration offers it whenever a full charge runs past the
// worth-it limit, for a stop at least half a minute early, as the gate is; a
// time fee alone only when the stop beats topping off by 3 points or more and
// is at least 2 minutes early. Null otherwise.
export function bestValueTip({ full, curveArgs, m, units, cur, breakeven, rateMode, hasTimeTiers, worthLimitMin }) {
  const durGate = rateMode === "dur" && worthLimitMin != null && worthLimitMin < full.fullMinutes - 0.5;
  if (!durGate && !hasTimeTiers) return null;
  if (!(breakeven > 0) || !(m.mpg > 0) || !(m.miPerKwh > 0)) return null;
  // An older cached calc.js has no bestWorthMin; its bestMin is the old stop.
  const stopMin = full.bestWorthMin ?? full.bestMin;
  const earlyBy = durGate ? 0.5 : 2;
  if (!(stopMin > 0) || !(stopMin < full.fullMinutes - earlyBy)) return null;
  const best = chargeCurve({ ...curveArgs, capMinutes: stopMin });
  const eff = best.effectivePerKwh;
  if (!(eff >= 0) || verdict(eff, breakeven) !== "worth") return null;

  const gpm = m.gasPrice / m.mpg;
  const pctOf = (e) => (gpm > 0 ? Math.round(((gpm - e / m.miPerKwh) / gpm) * 100) : 0);
  const pct = pctOf(eff);
  const fullPct = Number.isFinite(full.effectivePerKwh) ? pctOf(full.effectivePerKwh) : 0;
  if (!durGate && pct - fullPct < 3) return null;

  const equivGas = (eff * m.mpg) / m.miPerKwh; // canonical $/gallon
  const distMiles = m.miPerKwh * best.kwhIntoBattery; // canonical miles added
  const metricDist = units === "metric" || units === "kmL";
  return {
    min: stopMin,
    soc: Math.round(best.soc),
    range: Math.round(metricDist ? kmFromMiles(distMiles) : distMiles),
    rangeUnit: labels(units).distance,
    equiv: money(gasPriceForDisplay(equivGas, units), cur),
    unit: units === "imperial" ? "/gal" : "/L",
    pct,
  };
}

// The "Charge for" readout. formatDuration writes "-" when there is no
// estimate, but a handle dragged to 0 is a known zero.
export function chargeForReadout(minutes, soc) {
  return `${minutes === 0 ? "0 min" : formatDuration(minutes)} (~${Math.round(soc)}%)`;
}

// The Charger speed row's value and which preset is pressed, from one match:
// a preset the field matches by its name and printed rate ("Level 2",
// "6.6 kW"), any other number as itself ("7.2 kW"), a blank as "Not set". So
// the row, the highlight and aria-pressed cannot disagree. `presets` is
// [{ name, kw }] in page order.
export function speedSummary(fieldKw, presets) {
  const pressed = presets.map((p) => presetMatchesKw(fieldKw, p.kw));
  const on = presets[pressed.indexOf(true)];
  if (on) return { name: on.name, rate: `${numText(on.kw, 2)} kW`, pressed };
  return { name: null, rate: Number.isFinite(fieldKw) ? `${numText(fieldKw, 2)} kW` : "Not set", pressed };
}

// Where the "Charge for" handle sits and what the note under it says, both
// decided on one rounding of the full charge, so a finished charge cannot read
// as a partial one. The track ends at the full charge, so there is nothing past
// it to drag to. It spans at least a minute, so a full charge under half a
// minute still gets a track, with the handle at its end. It claims no saving
// for a shorter charge: whether one is cheaper per kWh is the card's to say.
export function chargeForSlider(fullChargeMin, curMin, hasTimeFee) {
  const max = Math.max(1, Math.round(fullChargeMin));
  const value = curMin >= fullChargeMin ? max : Math.max(0, Math.min(max, Math.round(curMin)));
  return {
    max,
    value,
    note:
      value >= max
        ? "Full charge to your target."
        : hasTimeFee
          ? "Stopping early: less energy, but less time fee."
          : "Stopping early: less energy.",
  };
}

// What "Charge for" remembers after a render. A shown slider keeps what was
// dragged. A hidden one forgets a length that buys no energy (0), so it cannot
// come back with the slider and override what the card asked for: it starts
// over as if never dragged. A dragged length above 0 is kept, as before.
export function rememberedChargeFor(shown, capTouched, chargeCapMin) {
  if (!shown && capTouched && !(chargeCapMin > 0)) return { capTouched: false, chargeCapMin: null };
  return { capTouched, chargeCapMin };
}

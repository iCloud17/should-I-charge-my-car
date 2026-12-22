// chargeResult.js - what one charge at one charger comes to, from plain values:
// the pricing behind the result card. The calculator passes what its form holds;
// the charger map passes a looked-up price. Both get the same card, so a map pin
// and the card under it can never disagree.

import { breakevenKwhPrice, chargeCurve, verdict, rateAtTime, rateAtElapsed } from "./calc.js";
import { cardFor, effectivePerKwh, inclusionNote } from "./cardUi.js";
import * as Card from "./cardUi.js";

// Newer exports are read with fallbacks: a named import that a stale cached
// cardUi.js lacks would stop the app from starting.
const bestValueTip = Card.bestValueTip || (() => null);
// An older cardUi.js: the minimum and maximum still bill.
const chargerLimits =
  Card.chargerLimits ||
  ((minCost, maxCost, noted) =>
    minCost > 0 || maxCost > 0 || noted
      ? { ...noted, min: minCost > 0 ? minCost : null, max: maxCost > 0 ? maxCost : null }
      : null);

// m: { gasPrice, yourRate, mpg, miPerKwh, batteryKwh, sessionFee, minCost, maxCost,
//      startPct, targetPct } in canonical units.
// rateMode "flat" | "tod" | "dur", with schedule [{ start, rate }] or durTiers
// [{ start, rate }] for the last two; timeTiers [{ start, perHour }]; taxRate a
// fraction; drawKw the speed after the car's limit; notedLimits a limit read but
// not placed; missingOpen listed prices not yet entered; capMin where "Charge
// for" stops (Infinity for a full charge); nowMin the clock, read once.
export function chargeResult({
  m,
  cur,
  units,
  rateMode,
  schedule = [],
  durTiers = [],
  timeTiers = [],
  taxRate = 0,
  drawKw,
  notedLimits = null,
  missingOpen = [],
  capMin = Infinity,
  carChosen,
  nowMin,
}) {
  const be = breakevenKwhPrice({ gasPrice: m.gasPrice, mpg: m.mpg, miPerKwh: m.miPerKwh });

  // The one active pricing model becomes rateOf: tod by clock time from now,
  // dur by elapsed charging time, flat a single rate. The time fee goes on top.
  const hasTimeTiers = timeTiers.some((t) => t.perHour > 0); // a $0/hr row alone is no fee
  const hasTax = taxRate > 0;
  let rateOf = null;
  let hasRate = false;
  let startClockMin = 0;
  const tod = rateMode === "tod" && schedule.length ? schedule : null;
  const dur = rateMode === "dur" && durTiers.length ? durTiers : null;
  if (tod) {
    rateOf = (clock) => rateAtTime(tod, clock);
    hasRate = true;
    startClockMin = nowMin;
  } else if (dur) {
    rateOf = (_clock, elapsed) => rateAtElapsed(dur, elapsed);
    hasRate = true;
  }
  if (!rateOf) {
    // Only flat mode reads the price field, so tod or dur with no rows yet has
    // no price and shows the break-even prompt.
    if (rateMode === "flat") hasRate = Number.isFinite(m.yourRate) && m.yourRate >= 0;
    rateOf = () => (hasRate ? m.yourRate : 0);
  }

  // Where the energy rate changes, so the curve bills each change at its minute.
  const limits = chargerLimits(m.minCost, m.maxCost, notedLimits);
  const curveArgs = {
    batteryKwh: m.batteryKwh,
    startPct: m.startPct,
    targetPct: m.targetPct,
    powerKw: drawKw,
    rateOf,
    sessionFee: m.sessionFee,
    timeTiers,
    taxRate,
    breakeven: be,
    startClockMin,
    rateChangeMin: dur ? dur.map((t) => t.start) : [],
    rateChangeClock: tod ? tod.map((p) => p.start) : [],
    minTotal: limits?.min ?? 0,
    maxTotal: limits?.max ?? Infinity,
  };

  // Full charge first: its duration is the far end of the "charge for" slider.
  const full = chargeCurve({ ...curveArgs, capMinutes: Infinity });

  // Stopping early changes the price only when it rises with time: a time fee
  // or by-duration tiers. Otherwise the "Charge for" slider is pointless.
  const canStopEarly = hasTimeTiers || rateMode === "dur";

  // A per-session minimum or maximum, or a listed price left out of the total,
  // makes every "stop here" tip unsafe: a stop under the minimum costs more per kWh.
  const blocked = Boolean(limits) || missingOpen.length > 0;
  const worthLimitMin = !blocked && canStopEarly && full.everWorth ? full.worthLimitMin : null;
  const fullNotWorth = !blocked && canStopEarly && !full.everWorth;

  // The partial charge that saves the most vs gas, all-in; cardUi.js owns the rule.
  const vFull = verdict(full.effectivePerKwh, be);
  const tip = blocked
    ? null
    : bestValueTip({ full, curveArgs, m, units, cur, breakeven: be, rateMode, hasTimeTiers, worthLimitMin });
  // Suggest the partial charge when the full one is not a clear win but the stop is.
  const showBriefly = !!(tip && vFull !== "worth");

  // A Charge briefly card shows the full charge's cost; its tip prices the stop.
  const cap = canStopEarly && capMin < full.fullMinutes - 0.5 ? capMin : Infinity;
  const session = cap === Infinity ? full : chargeCurve({ ...curveArgs, capMinutes: cap });

  const kwh = session.kwhFromCharger;
  const timeFee = session.timeFee;
  // With no kWh only the energy rate is judged, so fees are named as left out.
  const feesLeftOut = !(kwh > 0) && (m.sessionFee > 0 || hasTimeTiers);
  const hasFees = m.sessionFee > 0 || timeFee > 0 || hasTax || feesLeftOut;
  // One wording for both cards, so they cannot drift apart.
  const inclNote = inclusionNote(hasTax, m.sessionFee > 0 || timeFee > 0, feesLeftOut);

  const effective = effectivePerKwh({ hasRate, kwh, session, rateOf, startClockMin, taxRate });
  // A total set by a minimum or maximum is not rate times energy, so quote per kWh.
  const showEffective = rateMode !== "flat" || hasFees || Boolean(session.limitApplied);

  const view = cardFor({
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
    schedule: tod,
    hasTimeTiers,
    worthLimitMin,
    fullNotWorth,
    tip,
    showBriefly,
    feesLeftOut,
    limits,
    notIncluded: missingOpen,
    carChosen,
    now: nowMin,
  });

  return {
    be,
    full,
    session,
    tip,
    limits,
    hasRate,
    hasTimeTiers,
    hasTax,
    timeFee,
    effective,
    view,
    showChargeFor: canStopEarly && full.fullMinutes > 0,
  };
}

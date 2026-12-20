// calc.js - pure math. No DOM, no globals. All inputs are pre-normalized to
// canonical units by units.js: distance = miles, energy = kWh, volume = gallons,
// gas price = currency per gallon, electricity price = currency per kWh.

/**
 * The core number: the highest electricity price ($/kWh) at which charging still
 * costs the same per mile as burning gasoline. Pay less than this → charging wins.
 *
 *   gas cost/mile = gasPrice / mpg
 *   elec cost/mile = pricePerKwh / miPerKwh
 *   set equal  →  pricePerKwh = gasPrice * (miPerKwh / mpg)
 */
export function breakevenKwhPrice({ gasPrice, mpg, miPerKwh }) {
  if (!(mpg > 0) || !(miPerKwh > 0) || !(gasPrice >= 0)) return NaN;
  return gasPrice * (miPerKwh / mpg);
}

/**
 * Available charge power at a given state of charge (SoC), in kW.
 *
 * Batteries don't charge linearly: power is roughly flat up to a "knee" SoC
 * (constant-power / CC phase), then tapers as the BMS switches to constant
 * voltage (CV phase), so the last portion takes disproportionately longer.
 * Level 2 AC charging holds near full power until roughly 90-95% SoC, so the
 * knee defaults to 92.5%. We model the CV phase as a linear taper from full
 * power at the knee down to
 * `taperEndFactor` * full power at 100%. This is an approximation, but it
 * captures the key effect: topping off to 100% costs lots of time for little
 * energy - which matters when there are per-minute or idle fees.
 */
export function powerAtSoc(soc, powerKw, kneePct = 92.5, taperEndFactor = 0.25) {
  if (soc <= kneePct) return powerKw;
  const t = Math.min(1, (soc - kneePct) / (100 - kneePct)); // 0..1 through CV phase
  return powerKw * (1 - (1 - taperEndFactor) * t);
}

/**
 * Simple verdict bucket comparing a price against break-even, with a margin
 * band. The band defaults to 5%: closer than that and the difference is smaller
 * than the wobble in the inputs (mpg and mi/kWh are EPA estimates that swing
 * with weather and driving), so we call it a wash rather than overclaim a win.
 */
export function verdict(pricePerKwh, breakeven, marginPct = 0.05) {
  if (Number.isNaN(pricePerKwh) || !Number.isFinite(breakeven) || breakeven < 0) return "unknown";
  if (breakeven === 0) return pricePerKwh > 0 ? "gas" : "close"; // free gas: charging can't win
  const band = breakeven * marginPct;
  // A price averaged over a charge lands a hair either side of an exact edge; it counts as the edge.
  const edge = 1e-9;
  if (pricePerKwh <= breakeven - band + edge) return "worth";
  if (pricePerKwh >= breakeven + band - edge) return "gas";
  return "close";
}

// --- Time-of-use (TOU) pricing --------------------------------------------

/**
 * The rate in effect at a given minute-of-day for a wrap-around TOU schedule.
 * `schedule` is a non-empty array of { start, rate } where start is minutes from
 * midnight (0..1439). A period runs until the next period's start; the last
 * period wraps past midnight back to the first.
 */
// The periods that actually bill, by start: of two rows with the same start the
// later one wins, so both lookups below agree on which rate a minute pays.
function billedPeriods(schedule) {
  const byStart = new Map();
  for (const p of schedule || []) if (Number.isFinite(p.start) && Number.isFinite(p.rate)) byStart.set(p.start, p);
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}

export function rateAtTime(schedule, minute) {
  const s = billedPeriods(schedule);
  if (!s.length) return NaN;
  let current = s[s.length - 1]; // before the first start → previous day's last period
  for (const p of s) {
    if (p.start <= minute) current = p;
    else break;
  }
  return current.rate;
}

/** The cheapest period in a schedule, with its wrap-aware window [start, end). */
export function cheapestPeriod(schedule) {
  const s = billedPeriods(schedule);
  if (!s.length) return null;
  let bestIdx = 0;
  for (let i = 1; i < s.length; i++) if (s[i].rate < s[bestIdx].rate) bestIdx = i;
  const end = s[(bestIdx + 1) % s.length].start;
  return { start: s[bestIdx].start, end, rate: s[bestIdx].rate };
}

/**
 * The rate for a duration-based tier schedule at a given ELAPSED session time
 * (minutes since plug-in). Tiers are { start, rate } where start is elapsed
 * minutes; a tier applies from its start until the next tier's start. No wrap.
 */
export function rateAtElapsed(tiers, minutes) {
  const s = (tiers || [])
    .filter((p) => Number.isFinite(p.start) && Number.isFinite(p.rate))
    .sort((a, b) => a.start - b.start);
  if (!s.length) return NaN;
  let current = s[0];
  for (const p of s) {
    if (p.start <= minutes) current = p;
    else break;
  }
  return current.rate;
}

// --- Time-connected fee (charged by the hour while plugged in) --------------
/**
 * Total time-based fee for staying plugged in `minutes`, given tiers
 * [{ start, perHour }] where start is the elapsed connected minute the tier
 * kicks in and perHour is the currency-per-hour rate from that point until the
 * next tier. Example (ChargePoint): first 4 hrs at $2.04/hr, then $5/hr =
 * [{ start: 0, perHour: 2.04 }, { start: 240, perHour: 5 }].
 */
export function timeFeeCost(tiers, minutes) {
  const s = (tiers || [])
    .filter((t) => Number.isFinite(t.start) && Number.isFinite(t.perHour))
    .sort((a, b) => a.start - b.start);
  if (!s.length || !(minutes > 0)) return 0;
  let cost = 0;
  for (let i = 0; i < s.length; i++) {
    const from = Math.max(s[i].start, 0);
    const to = i + 1 < s.length ? s[i + 1].start : Infinity;
    if (minutes <= from) break;
    const spanMin = Math.min(minutes, to) - from; // minutes billed at this tier
    if (spanMin > 0) cost += (spanMin / 60) * s[i].perHour;
  }
  return cost;
}

// --- Unified charge curve ---------------------------------------------------

/**
 * One integration pass over a charging session that answers everything the UI
 * needs about stopping early:
 *  - the partial result if you unplug at `capMinutes` (energy, time, all-in
 *    effective $/kWh, and the SoC you'd reach),
 *  - the full charge time to `targetPct` (the far end of the "charge for" slider),
 *  - the worth-it limit: the longest you can charge while the all-in effective
 *    price still beats `breakeven`,
 *  - the best-value point (`bestMin`/`bestSoc`/`bestEffectivePerKwh`): the stop
 *    that maximises total money saved versus gas. Every kWh whose marginal cost
 *    still beats gas adds savings, so with a per-hour time fee plus the charge
 *    taper this peak sits below 100%. Only set when some stop actually saves
 *    money (needs `breakeven` > 0); otherwise `bestMin` stays 0.
 *  - the best confident stop (`bestWorthMin`/`bestWorthSoc`): the same, among
 *    stops whose all-in price `verdict` calls a clear win ("worth"). A falling
 *    tier can put the most-savings stop inside the toss-up band, a cent ahead
 *    of an early stop that is a clear win; the tip names the clear win.
 *
 * The session is walked in 0.5% steps, and a step is split wherever a price
 * or fee changes inside it: `rateChangeMin` (elapsed minutes, e.g. by-duration
 * tier starts), `rateChangeClock` (minutes of the day, e.g. time-of-day period
 * starts, repeating every day from `startClockMin`, for the first 31 days of
 * charging) and the time-fee tier
 * starts. Each piece is billed at its own rate and a stop can land exactly on
 * a change. Without them, a step was billed at the rate where it began, so a
 * stop landed up to a step past a price rise, those minutes were billed at the
 * old rate, and a short price window inside one step was missed. Both lists
 * are optional; a caller that leaves them out (such as an older cached
 * main.js) gets the step-start rates it always got.
 *
 * `batteryKwh` is the energy a charger delivers to fill the battery from empty
 * to full, charging losses included. For a car from the list it is the EPA's
 * electric range times its kWh per 100 miles, which the EPA measures at the
 * wall outlet. So no loss factor goes on top: a 0.88 here used to count the
 * losses a second time and billed 13.6% too much energy and time. The share
 * of it this charge adds is what the charger bills, and `kwhIntoBattery` and
 * `kwhFromCharger` are the same number. Both stay in the result because the
 * service worker can pair this file with an older cached cardUi.js or main.js,
 * which read `kwhIntoBattery` for the range.
 *
 * `rateOf(clockMin, elapsedMin)` returns the energy $/kWh at a point in the
 * session (constant for flat pricing). Fees included: a one-time `sessionFee`
 * and a by-the-hour `timeTiers` fee. Everything is billed against energy pulled
 * from the charger, so this matches breakevenKwhPrice. `taxRate` is a fraction
 * (e.g. 0.0825 for 8.25%) applied to the whole bill - energy plus every fee -
 * matching how chargers add sales tax on top of the listed prices.
 *
 * `minTotal` and `maxTotal` are the charger's minimum and maximum per session,
 * held against the bill with tax: a charge that comes to less is billed the
 * minimum, one that comes to more the maximum. `rawTotal` is the bill before
 * them and `limitApplied` says which one set `totalCost` ("min", "max" or null).
 */
export function chargeCurve({
  batteryKwh,
  startPct,
  targetPct,
  powerKw,
  rateOf = () => 0,
  sessionFee = 0,
  timeTiers = [],
  taxRate = 0,
  breakeven = NaN,
  capMinutes = Infinity,
  startClockMin = 0,
  kneePct = 92.5,
  taperEndFactor = 0.25,
  rateChangeMin = [],
  rateChangeClock = [],
  minTotal = 0,
  maxTotal = Infinity,
}) {
  const taxFactor = 1 + (taxRate > 0 ? taxRate : 0);
  const lo = minTotal > 0 ? minTotal : 0;
  const hi = maxTotal > 0 ? maxTotal : Infinity;
  const bill = (raw) => Math.min(hi, Math.max(lo, raw));
  const billed = (raw) => {
    const total = bill(raw);
    return {
      totalCost: total,
      rawTotal: raw,
      limitApplied: total > raw + 1e-9 ? "min" : total < raw - 1e-9 ? "max" : null,
    };
  };
  const start = Math.max(0, Math.min(100, startPct));
  const target = Math.max(0, Math.min(100, targetPct));
  const empty = {
    kwhIntoBattery: 0,
    kwhFromCharger: 0,
    minutes: 0,
    soc: start,
    energyCost: 0,
    timeFee: 0,
    totalCost: sessionFee * taxFactor,
    rawTotal: sessionFee * taxFactor,
    limitApplied: null,
    effectivePerKwh: NaN,
    fullMinutes: 0,
    fullSoc: start,
    worthLimitMin: 0,
    worthLimitSoc: start,
    everWorth: false,
    bestMin: 0,
    bestSoc: start,
    bestEffectivePerKwh: NaN,
    bestWorthMin: 0,
    bestWorthSoc: start,
  };
  if (!(target > start) || !(batteryKwh > 0) || !(powerKw > 0)) return empty;

  const stepPct = 0.5;
  const kwhPerStep = batteryKwh * (stepPct / 100);
  const socOf = (kwhIn) => start + (kwhIn / batteryKwh) * 100;
  const clockOf = (min) => (((startClockMin + min) % 1440) + 1440) % 1440;

  // Where a price or fee changes, for splitting steps (see above). EPS keeps a
  // change that a piece just ended on (to rounding) from making an empty piece.
  const EPS = 1e-7;
  const elapsedChanges = [...(rateChangeMin || []), ...(timeTiers || []).map((t) => t.start)]
    .filter((x) => Number.isFinite(x) && x > 0)
    .sort((a, b) => a - b);
  const clockChanges = (rateChangeClock || []).filter(Number.isFinite).map((c) => ((c % 1440) + 1440) % 1440);
  // A time-of-day price recurs every day, so a charge slowed to a crawl (a
  // speed of 0.000001 kW typed in) crossed a million of them on every keypress
  // and froze the page. No real charge runs a month, so past that a step is
  // billed at the price where it starts, as before the split, and the work
  // stays bounded whatever speed is typed.
  const clockSplitEndMin = 31 * 1440;
  const nextChange = (min) => {
    let next = Infinity;
    for (const x of elapsedChanges)
      if (x > min + EPS) {
        next = x;
        break;
      }
    if (min >= clockSplitEndMin) return next;
    const clock = clockOf(min);
    for (const c of clockChanges) {
      let wait = (((c - clock) % 1440) + 1440) % 1440;
      if (wait <= EPS) wait += 1440; // starting now (or just passed): next is tomorrow
      next = Math.min(next, min + wait);
    }
    return next;
  };

  // One energy total, reported as both kwhFromCharger and kwhIntoBattery.
  let kwh = 0,
    minutes = 0,
    energyCost = 0;
  let snap = null; // partial result at the cap
  let everWorth = false,
    worthLimitMin = 0,
    worthLimitSoc = start;
  // Most-savings point. bestSav starts at 0 so it's only recorded when a stop
  // actually saves money vs gas; if nothing does, bestMin stays 0 / bestEff NaN.
  let bestSav = 0,
    bestMin = 0,
    bestSoc = start,
    bestEff = NaN;
  let bestWorthSav = 0,
    bestWorthMin = 0,
    bestWorthSoc = start;

  for (let soc = start; soc < target; soc += stepPct) {
    const frac = Math.min(stepPct, target - soc) / stepPct;
    const p = powerAtSoc(soc, powerKw, kneePct, taperEndFactor);
    const kwhStep = kwhPerStep * frac;
    const stepMin = (kwhStep / p) * 60;

    // Power is constant across the step, so a piece's energy is its share of
    // the step's time.
    let minLeft = stepMin,
      kwhLeft = kwhStep;
    while (minLeft > 0) {
      const toChange = nextChange(minutes) - minutes;
      const whole = !(toChange < minLeft - EPS);
      const pieceMin = whole ? minLeft : toChange;
      const kwhPiece = whole ? kwhLeft : kwhStep * (pieceMin / stepMin);
      minLeft = whole ? 0 : minLeft - pieceMin;
      kwhLeft -= kwhPiece;
      // Read the rate just inside the piece, past any rounding at its start.
      const at = minutes + Math.min(pieceMin / 2, 1e-6);
      const r = rateOf(clockOf(at), at);
      const rate = Number.isFinite(r) ? r : 0;

      // If the cap lands inside this piece, snapshot the partial charge there.
      if (!snap && minutes + pieceMin >= capMinutes) {
        const f2 = pieceMin > 0 ? Math.max(0, capMinutes - minutes) / pieceMin : 0;
        const kwhCap = kwh + kwhPiece * f2;
        const energyCap = energyCost + rate * kwhPiece * f2;
        const timeFeeCap = timeFeeCost(timeTiers, capMinutes);
        const cost = billed((sessionFee + energyCap + timeFeeCap) * taxFactor);
        snap = {
          kwhIntoBattery: kwhCap,
          kwhFromCharger: kwhCap,
          minutes: capMinutes,
          soc: socOf(kwhCap),
          energyCost: energyCap,
          timeFee: timeFeeCap,
          ...cost,
          effectivePerKwh: kwhCap > 0 ? cost.totalCost / kwhCap : NaN,
        };
      }

      kwh += kwhPiece;
      energyCost += rate * kwhPiece;
      minutes += pieceMin;

      // Walk the all-in price along the charge (needs a break-even to compare to):
      //  - best value: the stop that maximises total money saved vs gas. Every kWh
      //    whose marginal cost still beats gas adds savings, so the peak sits where
      //    the marginal kWh crosses break-even (past the taper knee, below 100%).
      //    Savings change linearly inside a piece, so the peak is at a piece end.
      //  - worth limit: the last point whose running average still beats gas.
      if (breakeven > 0 && kwh > 0) {
        const total = bill((sessionFee + energyCost + timeFeeCost(timeTiers, minutes)) * taxFactor);
        const eff = total / kwh;
        const sav = breakeven * kwh - total;
        if (sav > bestSav) {
          bestSav = sav;
          bestMin = minutes;
          bestSoc = socOf(kwh);
          bestEff = eff;
        }
        if (sav > bestWorthSav && verdict(eff, breakeven) === "worth") {
          bestWorthSav = sav;
          bestWorthMin = minutes;
          bestWorthSoc = socOf(kwh);
        }
        if (eff <= breakeven) {
          everWorth = true;
          worthLimitMin = minutes;
          worthLimitSoc = socOf(kwh);
        }
      }
    }
  }

  const fullMinutes = minutes;
  const fullTimeFee = timeFeeCost(timeTiers, fullMinutes);
  const fullCost = billed((sessionFee + energyCost + fullTimeFee) * taxFactor);
  const full = {
    kwhIntoBattery: kwh,
    kwhFromCharger: kwh,
    minutes: fullMinutes,
    soc: target,
    energyCost,
    timeFee: fullTimeFee,
    ...fullCost,
    effectivePerKwh: kwh > 0 ? fullCost.totalCost / kwh : NaN,
  };
  const display = snap || full; // cap beyond the full charge → show the full charge
  return {
    ...display,
    fullMinutes,
    fullSoc: target,
    worthLimitMin,
    worthLimitSoc,
    everWorth,
    bestMin,
    bestSoc,
    bestEffectivePerKwh: bestEff,
    bestWorthMin,
    bestWorthSoc,
  };
}

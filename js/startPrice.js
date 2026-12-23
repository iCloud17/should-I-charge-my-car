// startPrice.js - what a charger's starting price on its network's map says
// before its own lookup. It is the main fee alone; the fees it leaves out only
// raise it. So the map looks up first the chargers whose starting price beats
// gas, and, until tapped, not those whose starting price already doesn't.

import { breakevenKwhPrice, verdict } from "./calc.js";
import { chargeDrawKw } from "./cars.js";

// A station's startPrice judged as a floor per kWh for this trip (stationArea
// judge()'s `trip`): { verdict, savingsPct }, or null when it can't be one (no
// starting price, another currency, a fee per day, by time at a DC charger or
// one of unknown type). By time, the floor is at the fastest the car can draw,
// since a lookup may price the charge at the calculator's speed, not the charger's.
// shortcut: a session cap can bring a long charge under it (1 of about 100 checked); the tap's lookup corrects it.
export function startJudge(station, trip) {
  const p = station?.startPrice;
  if (!p || !(p.amount >= 0) || p.currency !== trip.cur) return null;
  const kw = chargeDrawKw(Infinity, trip.ceiling);
  const floor = p.per === "kwh" ? p.amount : p.per === "hour" && station.dc === false && kw > 0 ? p.amount / kw : NaN;
  const be = breakevenKwhPrice(trip.m);
  const v = verdict(floor, be);
  return v === "unknown" ? null : { verdict: v, savingsPct: (1 - floor / be) * 100 };
}

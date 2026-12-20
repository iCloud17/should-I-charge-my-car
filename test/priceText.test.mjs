// priceText.test.mjs - reading a charger's prices out of screenshot or pasted
// text, and what the calculator fills from them. Run with:  node --test

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readPriceText,
  planPriceFill,
  currencyFits,
  sessionLimits,
  describePlan,
  limitsFromAmounts,
  MAX_PRICE_TEXT,
} from "../js/priceText.js";

const planFor = (text, currency = "$") => planPriceFill(readPriceText(text), currency);
const shownKinds = (plan) => plan.shown.map((s) => s.kind);

// The text on-phone OCR read off a real ChargePoint price screen (SFMTA
// Moscone Center), including its one misread: "$2.25" came out as "3225".
const CHARGEPOINT_MOSCONE = `(J
CCSF-SFMTA MOSCONE CTR1 X
Prices set by ChargePoint
ChargePoint service fee $0.25/session

(i ] As a ChargePoint account holder you are
receiving lower service fees. Learn More
Prices set by City and County of San
Francisco - SFMTA
Energy rate
All days $0.27/kWh
Other
Session fee $2.00/session
Maximum cost
Includes ChargePoint service  $10.25/session
fee
Minimum cost
Includes ChargePoint service fee 3225
Need pricing help?
® Ways to Charge Vv
</ 0.24 mi Start Charge
`;

// A real ChargePoint screen fills the flat energy rate and both per-session fees.
test("a ChargePoint price screen fills its energy rate and adds up its session fees", () => {
  const plan = planFor(CHARGEPOINT_MOSCONE);
  assert.equal(plan.fill.rateMode, "flat", "an all-days energy rate should be a flat price");
  assert.equal(plan.fill.yourRate, 0.27, "the energy rate should be the screen's $0.27/kWh");
  assert.equal(plan.fill.sessionFee, 2.25, "the ChargePoint service fee and the session fee should add up to $2.25");
});

// A price cap is shown to the user and never added to the bill as a fee.
test("a maximum cost is shown, not charged as another session fee", () => {
  const plan = planFor(CHARGEPOINT_MOSCONE);
  const cap = plan.shown.find((s) => s.kind === "cap");
  assert.ok(cap, "the maximum cost should be listed for the user to see");
  assert.equal(cap.item.amount, 10.25, "the cap shown should be the screen's $10.25");
  assert.notEqual(plan.fill.sessionFee, 12.5, "the cap must not be added to the session fees");
});

// An amount OCR could not read is reported, never turned into a price.
test("a misread amount with no currency or unit is flagged, not used", () => {
  const plan = planFor(CHARGEPOINT_MOSCONE);
  const unread = plan.shown.find((s) => s.kind === "unread");
  assert.ok(unread, "the unreadable minimum cost should be reported");
  assert.equal(unread.item.label, "Minimum cost", "the report should name the line the user needs to check");
  assert.ok(
    plan.used.every((i) => i.amount !== 3225),
    "the misread 3225 must never become a price",
  );
});

// Text that is not a price, like a distance or a button, is ignored.
test("a distance and button labels are not read as prices", () => {
  const read = readPriceText("0.24 mi Start Charge\nWays to Charge\n6.6 kW");
  assert.deepEqual(read.items, [], "nothing on these lines is a price");
});

// A pasted page far longer than any price screen is refused at once, so it can't freeze the phone.
test("text far longer than any price screen is refused, not read", () => {
  const page = "$1.".repeat(70000);
  const read = readPriceText(page);
  assert.equal(read.tooLong, true, "a 210,000-character paste should be refused as too long");
  assert.equal(planFor(page).fill, null, "nothing may be filled from text too long to read");
});

// A real price screen padded right up to the limit is still read in full.
test("price text at the length limit is still read", () => {
  const text = CHARGEPOINT_MOSCONE + " ".repeat(MAX_PRICE_TEXT - CHARGEPOINT_MOSCONE.length);
  assert.equal(text.length, MAX_PRICE_TEXT, "the test text should sit exactly at the limit");
  assert.equal(planFor(text).fill.yourRate, 0.27, "text at the limit should still fill the screen's energy rate");
  assert.equal(readPriceText(`${text} `).tooLong, true, "one character over the limit should be refused");
});

// Time-of-day energy prices become the calculator's daily schedule.
test("energy prices by time of day fill the time-of-day schedule", () => {
  const plan = planFor(`Energy rate
12:00 AM - 4:00 PM $0.20/kWh
4:00 PM - 9:00 PM $0.45/kWh
9:00 PM - 12:00 AM $0.20/kWh`);
  assert.equal(plan.fill.rateMode, "tod", "prices that change with the clock should use Time of day");
  assert.deepEqual(
    plan.fill.schedule,
    [
      { start: 0, rate: 0.2 },
      { start: 960, rate: 0.45 },
      { start: 1260, rate: 0.2 },
    ],
    "each period should start at its own time with its own price",
  );
});

// A part of the day with no price is never guessed.
test("time-of-day prices that leave a gap are not filled", () => {
  const plan = planFor("4:00 PM - 9:00 PM $0.45/kWh");
  assert.equal(
    plan.fill?.rateMode,
    undefined,
    "the energy rate should be left for the user when part of the day has no price",
  );
  assert.ok(
    plan.checks.some((c) => c.kind === "gapEnergy"),
    "the user should be told the schedule has a gap",
  );
});

// An "other times" price fills the hours a peak window does not cover.
test("a general price fills the hours outside a peak window", () => {
  const plan = planFor("Peak 4:00 PM - 9:00 PM $0.45/kWh\nAll other times $0.25/kWh");
  assert.deepEqual(
    plan.fill.schedule,
    [
      { start: 960, rate: 0.45 },
      { start: 1260, rate: 0.25 },
    ],
    "the off-peak price should take over when the peak window ends",
  );
});

// Hourly connected-time prices fill the station-time rows, tier by tier.
test("a connected-time rate that rises after a few hours fills the station-time rows", () => {
  const plan = planFor(`Station time rate while connected
$1.00/hr for the first 2 hrs
$5.00/hr thereafter`);
  assert.deepEqual(
    plan.fill.timeTiers,
    [
      { start: 0, perHour: 1 },
      { start: 120, perHour: 5 },
    ],
    "the second rate should start where the first two hours end",
  );
  assert.ok(
    !plan.checks.some((c) => c.kind === "timeBasisAssumed"),
    "a rate that says 'while connected' needs no assumption about what time it counts",
  );
});

// A per-minute fee is entered per hour, the way the calculator takes it.
test("a per-minute fee becomes the matching per-hour rate", () => {
  const plan = planFor("Time fee $0.10/min");
  assert.ok(Math.abs(plan.fill.timeTiers[0].perHour - 6) < 1e-9, "10 cents a minute should be 6 an hour");
  assert.ok(
    plan.checks.some((c) => c.kind === "perMinute"),
    "the user should be told the minute price was converted",
  );
});

// A fee for staying after charging is shown, never put in station time.
test("an idle fee is shown and kept out of the station-time rows", () => {
  const plan = planFor("Energy $0.48/kWh\nIdle fee $0.40/min after 10 min grace period");
  assert.equal(
    plan.fill.timeTiers,
    undefined,
    "an idle fee must not fill station time, which bills the minutes spent charging",
  );
  assert.ok(shownKinds(plan).includes("idle"), "the idle fee should be listed for the user to see");
});

// A weekday-only price is shown, because the calculator has one schedule for every day.
test("an energy price for some days only is shown, not filled", () => {
  const plan = planFor("Weekdays $0.35/kWh");
  assert.equal(plan.fill?.rateMode, undefined, "a weekday price must not be used on every day");
  assert.ok(shownKinds(plan).includes("dayRestricted"), "the weekday price should be listed for the user to see");
});

// When both member and guest prices show, the walk-up guest price is the one filled.
test("the guest price is filled and the member price only shown", () => {
  const plan = planFor("Members $0.35/kWh\nGuests $0.45/kWh");
  assert.equal(plan.fill.yourRate, 0.45, "a driver without the membership pays the guest price");
  assert.ok(shownKinds(plan).includes("member"), "the member price should be listed for the user to see");
});

// Prices in another currency than the calculator's are not filled.
test("euro prices are refused while the calculator is set to dollars", () => {
  const plan = planFor("Energy 0,59 €/kWh");
  assert.equal(plan.fill, null, "a euro price must not be entered as dollars");
  assert.deepEqual(
    plan.blocked,
    { kind: "currency", read: "€", symbol: "€", app: "$" },
    "the user should be told which currencies differ",
  );
});

// A decimal comma reads as a decimal point.
test("a euro price with a decimal comma fills when the calculator is in euros", () => {
  const plan = planFor("Energy 0,59 €/kWh", "€");
  assert.equal(plan.fill.yourRate, 0.59, "0,59 should be read as 0.59");
});

// A plain dollar sign fits the calculator's Canadian and Australian dollars.
test("a dollar sign fits any of the calculator's dollars, and nothing else", () => {
  assert.ok(currencyFits("$", "C$"), "a Canadian app shows prices with a plain $");
  assert.ok(currencyFits("$", "A$"), "an Australian app shows prices with a plain $");
  assert.ok(!currencyFits("€", "$"), "euros are not dollars");
});

// UK pence prices read as pounds.
test("a price in pence reads as pounds", () => {
  const plan = planFor("Tariff 79p/kWh", "£");
  assert.equal(plan.fill.yourRate, 0.79, "79p should be £0.79");
});

// OCR that turns "$" into "S" still reads the price.
test("an S in front of a price is read as a dollar sign", () => {
  const plan = planFor("Energy S0.27/kWh");
  assert.equal(plan.fill.yourRate, 0.27, "S0.27 is OCR's spelling of $0.27");
});

// Listed taxes fill the tax rows; prices that include tax add none.
test("listed sales taxes fill the tax rows", () => {
  const plan = planFor("Energy $0.30/kWh\nState tax 6.25%\nCity tax 1%");
  assert.deepEqual(
    plan.fill.taxes.map((t) => t.pct),
    [6.25, 1],
    "each tax line should become its own tax row",
  );
});

// Tax already in the price is never added again.
test("prices that include VAT add no tax rows", () => {
  const plan = planFor("Energy €0.59/kWh incl. VAT\nVAT 19%", "€");
  assert.deepEqual(plan.fill.taxes, [], "VAT inside the price must not be added on top");
  assert.ok(
    plan.checks.some((c) => c.kind === "taxIncluded"),
    "the user should be told the prices already include tax",
  );
});

// A minimum the fees already meet is marked as never changing the price.
test("a minimum cost no higher than the session fees is marked as never changing the price", () => {
  const plan = planFor("Session fee $2.00/session\nMinimum cost $1.50\nEnergy $0.30/kWh");
  const floor = plan.shown.find((s) => s.kind === "floor");
  assert.ok(floor?.neverBinds, "a $1.50 minimum cannot bind when the fees alone are $2.00");
});

// Two different flat energy prices with nothing to tell them apart are left for the user.
test("two unexplained energy prices are not guessed between", () => {
  const plan = planFor("Energy $0.30/kWh\nEnergy $0.40/kWh");
  assert.equal(plan.fill?.rateMode, undefined, "the calculator should not pick one of two prices on its own");
  assert.ok(
    plan.checks.some((c) => c.kind === "severalEnergy"),
    "the user should be asked which price applies",
  );
});

// Energy prices that change after a set charging time fill the by-duration tiers.
test("an energy price that rises after two hours fills the by-duration tiers", () => {
  const plan = planFor("$0.30/kWh for the first 2 hours\n$0.50/kWh after 2 hours");
  assert.equal(plan.fill.rateMode, "dur", "a price that changes with charging time should use By duration");
  assert.deepEqual(
    plan.fill.durTiers,
    [
      { start: 0, rate: 0.3 },
      { start: 120, rate: 0.5 },
    ],
    "the higher price should start at 120 minutes",
  );
});

// A price whose purpose the text does not say is shown, not added to the bill.
test("an amount with no label is shown, not added to the bill", () => {
  const plan = planFor("Energy $0.30/kWh\n$4.00");
  assert.equal(plan.fill.sessionFee, undefined, "an unexplained amount must not become a fee");
  assert.ok(shownKinds(plan).includes("unknown"), "the unexplained amount should be listed for the user to see");
});

// A price that starts after the first hours is not read as the price for those hours.
test("an hourly fee after the first 2 hours is free before and charged after", () => {
  const plan = planFor("Energy $0.30/kWh\nTime fee $2.00/hr after the first 2 hours");
  assert.deepEqual(
    plan.fill.timeTiers,
    [
      { start: 0, perHour: 0 },
      { start: 120, perHour: 2 },
    ],
    "the first 2 hours should cost nothing by the hour, and $2.00/hr after",
  );
});

// A free period before a price is entered as free time, then the price.
test("a free first 2 hours then an hourly price fills free, then the price", () => {
  for (const text of [
    "Energy $0.30/kWh\nFree for the first 2 hours, then $2.00/hr",
    "Energy $0.30/kWh\nFirst 2 hours free\n$2.00/hr thereafter",
  ]) {
    const plan = planFor(text);
    assert.deepEqual(
      plan.fill.timeTiers,
      [
        { start: 0, perHour: 0 },
        { start: 120, perHour: 2 },
      ],
      `the free hours should not be billed in: ${text}`,
    );
  }
});

// An energy price that starts after a while keeps the earlier price before it.
test("a higher energy price after the first 30 min starts at 30 min", () => {
  const plan = planFor("$0.25/kWh\n$0.45/kWh after the first 30 min");
  assert.deepEqual(
    plan.fill.durTiers,
    [
      { start: 0, rate: 0.25 },
      { start: 30, rate: 0.45 },
    ],
    "the higher price should only apply after 30 minutes",
  );
});

// A price that ends with nothing said about what comes after is not filled.
test("an hourly price for the first hours only is not filled", () => {
  const plan = planFor("Energy $0.30/kWh\nTime fee $1.00/hr for the first 4 hrs");
  assert.equal(plan.fill.timeTiers, undefined, "what is charged after 4 hours is unknown, so nothing should be filled");
  assert.ok(
    plan.checks.some((c) => c.kind === "tierEndUnknown"),
    "the user should be told the price after 4 hours is missing",
  );
});

// A range whose start has no AM/PM takes the end's.
test("a peak written as 4:00-9:00 PM starts at 4 PM", () => {
  for (const text of ["Peak 4:00-9:00 PM $0.45/kWh\nOff-peak $0.25/kWh", "Peak 4-9 PM $0.45/kWh\nOff-peak $0.25/kWh"]) {
    const plan = planFor(text);
    assert.deepEqual(
      plan.fill.schedule,
      [
        { start: 960, rate: 0.45 },
        { start: 1260, rate: 0.25 },
      ],
      `the peak should run 4 PM to 9 PM in: ${text}`,
    );
  }
});

// A weekday-only peak leaves the energy price for the user, even with an off-peak price beside it.
test("an energy schedule with a weekday-only peak is not filled", () => {
  for (const text of [
    "Mon-Fri 4-9 PM $0.45/kWh\nAll other times $0.25/kWh",
    "Weekdays\nPeak 4:00 PM - 9:00 PM $0.45/kWh\nOff-peak $0.25/kWh",
  ]) {
    const plan = planFor(text);
    assert.equal(plan.fill?.rateMode, undefined, `the off-peak price must not be used for every hour in: ${text}`);
  }
});

// Every common way of saying a price includes tax adds no tax on top.
test("prices that say they include VAT add no tax rows, however it is worded", () => {
  for (const [text, cur] of [
    ["Energy 0,59 €/kWh\nPrices include 19% VAT", "€"],
    ["Ad-hoc 0,59 €/kWh\nPreise inkl. 19% MwSt.", "€"],
    ["Energy 79p/kWh\nPrices inc. 20% VAT", "£"],
    ["Energy 0,59 €/kWh\nVAT (19%) included", "€"],
  ]) {
    assert.deepEqual(planFor(text, cur).fill.taxes, [], `the VAT is already in the price in: ${text}`);
  }
});

// A tax written on the price's own line is still read.
test("a sales tax on the same line as the price fills a tax row", () => {
  const plan = planFor("Energy $0.30/kWh + 8.25% sales tax");
  assert.deepEqual(
    plan.fill.taxes.map((t) => t.pct),
    [8.25],
    "the 8.25% should become a tax row",
  );
});

// When the screen marks its prices with "$", an amount without it is a misread.
test("an amount without the currency sign the other prices have is not used", () => {
  const plan = planFor("Energy rate\nAll days $0.27/kWh\nSession fee 32.00/session");
  assert.equal(plan.fill.sessionFee, undefined, "32.00 is $2.00 misread, and must not become a fee");
  assert.ok(shownKinds(plan).includes("unread"), "the user should be asked to check the session fee");
});

// The label of an amount that could not be read stays with that amount.
test("an unreadable minimum does not turn the next price into a minimum", () => {
  const plan = planFor("Minimum cost 3225\nSession fee $1.00\nEnergy $0.30/kWh");
  assert.equal(plan.fill.sessionFee, 1, "the session fee should still be filled");
  assert.equal(plan.fill.yourRate, 0.3, "the energy rate should still be filled");
});

// Two prices on one line each keep their own label.
test("a session fee and an idle fee on one line are told apart", () => {
  const plan = planFor("Session fee $1.00 Idle fee $0.40/min\nEnergy $0.30/kWh");
  assert.equal(plan.fill.sessionFee, 1, "the session fee should be filled");
  assert.ok(shownKinds(plan).includes("idle"), "the idle fee should be shown, not filled");
});

// Two different prices for the same charging time are not guessed between.
test("two by-duration prices that start at the same time are not filled", () => {
  const plan = planFor(
    "CCS $0.40/kWh for the first 30 min\nCHAdeMO $0.35/kWh for the first 30 min\n$0.50/kWh thereafter",
  );
  assert.equal(plan.fill?.rateMode, undefined, "the calculator should not pick one of two first-30-minute prices");
});

// A screenshot that lists no fees or taxes leaves the user's own untouched.
test("a screenshot with only an energy price leaves fees and taxes as the user had them", () => {
  const plan = planFor("Energy $0.30/kWh");
  assert.equal(plan.fill.sessionFee, undefined, "a session fee the screenshot doesn't list should not be set");
  assert.equal(plan.fill.taxes, undefined, "tax rows the screenshot doesn't list should not be cleared");
  assert.equal(plan.fill.timeTiers, undefined, "station time the screenshot doesn't list should not be cleared");
});

// The text on-phone OCR read off a real logged-in ChargePoint screen (Twin
// Creeks, Sunnyvale), where the energy is billed by the hour. OCR read the
// minimum's "$3.25" as "33.25".
const CHARGEPOINT_TWIN_CREEKS = `TWIN CREEKS D - TWIN
< CREEKS ©
969 E Caribbean Dr, Sunnyvale,
California
Overview
® Price A
Prices set by ChargePoint
ChargePoint service fee $0.25/session
(i) As a ChargePoint account holder you are
receiving lower service fees. Learn More
Prices set by Twin Creeks Sunnyvale
Energy rate
All days $3.00/hr
Other
Minimum cost
Includes ChargePoint service fee 33.25
Need pricing help?
<J/ 0.55 mi Start Charge
`;

// An energy rate charged by the hour fills station time and a $0 per-kWh rate.
test("a ChargePoint energy rate by the hour fills station time with no per-kWh price", () => {
  const plan = planFor(CHARGEPOINT_TWIN_CREEKS);
  assert.equal(plan.fill.rateMode, "flat", "the per-kWh rate should be set, not left for the user");
  assert.equal(plan.fill.yourRate, 0, "the energy costs nothing per kWh when it is billed by the hour");
  assert.deepEqual(
    plan.fill.timeTiers,
    [{ start: 0, perHour: 3 }],
    "the $3.00/hr energy rate should be the station time",
  );
  assert.equal(plan.fill.sessionFee, 0.25, "the account holder's $0.25 service fee should be filled");
  assert.ok(shownKinds(plan).includes("unread"), "the misread minimum should be flagged for the user to check");
});

// --- What the panel review found (each would fill a wrong price) ---------------

// "Taxes not included" means the tax comes on top, so the tax is filled.
test("a screen that says taxes are not included fills the tax", () => {
  for (const line of ["Taxes not included", "Prices do not include tax", "Prices plus tax"]) {
    const plan = planFor(`Energy $0.30/kWh\n${line}\nSales tax 5%`);
    assert.deepEqual(
      plan.fill.taxes,
      [{ label: "Sales tax", pct: 5 }],
      `"${line}" means the 5% is added, not already in the prices`,
    );
  }
});

// A tax the screen says is already in the prices is still not added again.
test("a tax that is already included is not added", () => {
  const plan = planFor("Energy €0.30/kWh\nVAT 20% included", "€");
  assert.deepEqual(plan.fill.taxes, [], "a price that already includes VAT must not be taxed twice");
});

// "Min." before an amount is the charger's minimum, never a fee added to every charge.
test("a minimum labelled Min. is shown, not added as a session fee", () => {
  const plan = planFor("Energy $0.30/kWh\nMin. $1.00 per session");
  assert.equal(plan.fill.sessionFee, undefined, "the minimum must not become a fee on every charge");
  assert.ok(shownKinds(plan).includes("floor"), "the minimum should be shown as a minimum");
});

// "min" as minutes or a per-minute unit is not a minimum.
test("minutes and per-minute prices are not read as a minimum", () => {
  assert.ok(
    !shownKinds(planFor("Energy $0.30/kWh\nIdle fee $0.40/min after 10 min")).includes("floor"),
    "a per-minute idle fee is not a minimum",
  );
  assert.ok(
    !shownKinds(planFor("Energy $0.30/kWh\nFirst 30 min $1.00/hr")).includes("floor"),
    "a first-30-minutes price is not a minimum",
  );
});

// Two time-of-day prices that cover the same hours leave those hours' price unknown.
test("energy windows that overlap are not filled", () => {
  const plan = planFor("Energy $0.15/kWh\n9am-5pm $0.40/kWh\n3pm-9pm $0.60/kWh");
  assert.equal(plan.fill?.rateMode, undefined, "3 PM to 5 PM has two prices, so no schedule can be right");
  assert.ok(
    plan.checks.some((c) => c.kind === "overlapEnergy"),
    "the user should be told why the schedule wasn't filled",
  );
});

// A session fee for some days only would be charged every day once filled.
test("session fees for certain days only are shown, not added up", () => {
  const plan = planFor("Energy $0.30/kWh\nWeekdays session fee $1.00\nWeekends session fee $2.00");
  assert.equal(plan.fill.sessionFee, undefined, "$1 on weekdays and $2 on weekends is not a $3 fee");
  assert.ok(
    plan.checks.some((c) => c.kind === "daySession"),
    "the user should be asked to enter today's fee",
  );
});

// A fee while charging is part of the charge, not an idle fee after it.
test("parking while charging is station time", () => {
  const plan = planFor("Energy $0.30/kWh\nParking while charging $2.00/hr");
  assert.deepEqual(
    plan.fill.timeTiers,
    [{ start: 0, perHour: 2 }],
    "a fee for the time spent charging belongs in station time",
  );
});

// Hourly prices under different headings may add up or follow each other.
test("hourly prices under different headings are not guessed", () => {
  const plan = planFor("Energy rate\n$1.50/hr\nStation time\n$5.00/hr");
  assert.equal(
    plan.fill?.timeTiers,
    undefined,
    "two hourly fees under two headings must not be chained or summed by guess",
  );
  assert.ok(
    plan.checks.some((c) => c.kind === "timeSections"),
    "the user should be asked to enter station time",
  );
});

// Tiers on one line, or on lines straight after each other, are still one fee.
test("hourly tiers listed together still fill station time", () => {
  assert.deepEqual(
    planFor("Energy $0.30/kWh\n$1.00/hr for the first 2 hrs, $5.00/hr after").fill.timeTiers,
    [
      { start: 0, perHour: 1 },
      { start: 120, perHour: 5 },
    ],
    "tiers on one line are one fee",
  );
  assert.deepEqual(
    planFor("Energy $0.30/kWh\n0-2 hrs $1.00/hr\n2+ hrs $5.00/hr").fill.timeTiers,
    [
      { start: 0, perHour: 1 },
      { start: 120, perHour: 5 },
    ],
    "tiers on lines that follow each other are one fee",
  );
});

// A price marked as US dollars never fills a Canadian-dollar calculator.
test("prices in US dollars are kept out of another dollar", () => {
  const plan = planFor("Energy USD 0.27/kWh", "C$");
  assert.equal(plan.fill, null, "US dollars must not fill a C$ calculator");
  assert.equal(plan.blocked?.read, "US$", "the user should be told the prices are US dollars");
  assert.equal(plan.blocked?.symbol, "$", "the calculator's symbol for them should be known, so it can be offered");
  assert.equal(planFor("Energy $0.27/kWh", "C$").blocked, null, "a bare $ may be any dollar, so it still fits");
});

// A screen with two currencies leaves every price's currency in doubt.
test("prices in two currencies are not filled", () => {
  const plan = planFor("Energy US$0.27/kWh\nSession fee C$2.00/session", "C$");
  assert.equal(plan.fill, null, "nothing should be filled when the currencies disagree");
  assert.equal(plan.blocked?.kind, "currencies", "the user should be told the prices are in two currencies");
});

// A bare $ next to a named dollar is that dollar.
test("a bare $ beside C$ prices is read as C$", () => {
  const plan = planFor("Energy $0.27/kWh\nSession fee C$2.00/session", "C$");
  assert.deepEqual(
    plan.fill,
    { rateMode: "flat", yourRate: 0.27, sessionFee: 2 },
    "both prices should fill as Canadian dollars",
  );
});

// Prices written with no space between them are both read.
test("two prices written together are both read", () => {
  assert.deepEqual(
    readPriceText("Fees $1.00$2.00 per session").items.map((i) => i.amount),
    [1, 2],
    "the second price must not be lost",
  );
});

// The minimum and maximum a whole session costs are kept for the result; ones per period are not.
test("only per-session limits are kept for the result", () => {
  const read = (t) => sessionLimits(planFor(t));
  assert.deepEqual(
    read("Energy $0.30/kWh\nMinimum cost $3.25/session\nMaximum cost $10.25/session"),
    { min: 3.25, max: 10.25 },
    "both session limits should be kept",
  );
  assert.equal(
    read("Energy $0.30/kWh\nMaximum $25.00 per 5 hours"),
    null,
    "a cap per 5 hours is not a cap on the session",
  );
  assert.equal(read("Energy $0.30/kWh"), null, "no limits, nothing kept");
});

// --- Round 5 review: more ways a screenshot could fill a wrong price ------------

// A minimum OCR misread ("$3.25" as "33.25") is offered as a guess, never used as read.
test("an unreadable minimum is flagged with the likely amount", () => {
  const plan = planFor(CHARGEPOINT_TWIN_CREEKS);
  assert.deepEqual(
    plan.unreadLimits.map((u) => [u.kind, u.guess]),
    [["floor", 3.25]],
    "the minimum should be flagged, with $3.25 offered from the misread 33.25",
  );
  assert.equal(sessionLimits(plan), null, "a minimum we couldn't read must not be kept as if it were read");
});

// With no decimal point there is no safe guess, but the minimum is still flagged.
test("an unreadable minimum with no safe guess is still flagged", () => {
  const plan = planFor(CHARGEPOINT_MOSCONE);
  assert.deepEqual(
    plan.unreadLimits.map((u) => [u.kind, u.guess]),
    [["floor", null]],
    "the user should still be asked about the minimum",
  );
});

// A limit per period, per day, for some days, or one that contradicts another is not a session's.
test("limits that aren't for every session are not kept", () => {
  for (const text of [
    "Energy $0.30/kWh\nMaximum per 5 hours\n$25",
    "Energy $0.30/kWh\nDaily maximum\n$5",
    "Energy $0.30/kWh\nMaximum $12/24h",
    "Energy $0.30/kWh\nWeekdays maximum $5/session\nWeekends maximum $10/session",
    "Energy $0.30/kWh\nMinimum $5.00/session\nMaximum $3.00/session",
  ])
    assert.equal(
      sessionLimits(planFor(text)),
      null,
      `"${text.split("\n").slice(1).join(" / ")}" is not a limit on every session`,
    );
});

// A currency code beside a bare $ names that dollar.
test("a currency code before a $ names that dollar", () => {
  assert.equal(planFor("Energy USD $0.27/kWh", "C$").blocked?.read, "US$", "USD $0.27 is US dollars, not any dollar");
  assert.equal(planFor("Energy CAD $0.27/kWh", "$").blocked?.read, "C$", "CAD $0.27 is Canadian dollars");
});

// Two named currencies leave every price in doubt, even when they share a symbol.
test("two named currencies are not filled", () => {
  assert.equal(
    planFor("Energy CAD 0.27/kWh\nSession fee USD $2/session", "C$").blocked?.kind,
    "currencies",
    "CAD and USD on one screen must not both fill",
  );
  assert.equal(
    planFor("Energy 2 SEK/kWh\nSession fee 4 NOK/session", "kr").blocked?.kind,
    "currencies",
    "kronor of two countries must not both fill",
  );
});

// Windows at the same price that overlap are one longer window.
test("overlapping windows at one price keep that price until the last one ends", () => {
  const plan = planFor("Energy $0.10/kWh\n9am-5pm $0.40/kWh\n3pm-9pm $0.40/kWh");
  const at = (min) => [...plan.fill.schedule].reverse().find((p) => p.start <= min)?.rate;
  assert.equal(at(18 * 60), 0.4, "6 PM is inside 3-9 PM, so it costs $0.40");
  assert.equal(at(22 * 60), 0.1, "10 PM is outside both windows");
});

// A time that can't be read is not an all-day price.
test("a window with an impossible time is not filled", () => {
  const plan = planFor("Energy $0.10/kWh\n9am-55pm $0.40/kWh");
  assert.equal(plan.fill?.rateMode, undefined, "9am to 55pm is a misread, so neither price can be placed");
  assert.ok(
    plan.checks.some((c) => c.kind === "badClock"),
    "the user should be told a time couldn't be read",
  );
});

// A session fee for some hours only is not charged on every session.
test("session fees for some hours only are not added up", () => {
  const plan = planFor("Energy $0.30/kWh\nSession fee $2.00 4pm-9pm\nSession fee $1.00 9pm-4pm");
  assert.equal(plan.fill.sessionFee, undefined, "$2 in the evening and $1 at night is not a $3 fee");
});

// "Min." between two prices labels the second one.
test("a Min. label between prices marks the next price as the minimum", () => {
  for (const text of [
    "Energy $0.30/kWh\nSession fee $2.00/session Min. $5.00/session",
    "Energy $0.30/kWh\nSession fee $1.00 Min. $5.00/session",
  ]) {
    const plan = planFor(text);
    assert.equal(
      plan.fill.sessionFee,
      text.includes("$2.00") ? 2 : 1,
      `only the session fee is a fee in "${text.split("\n")[1]}"`,
    );
    assert.deepEqual(sessionLimits(plan), { min: 5, max: null }, "the $5.00 should be the minimum");
    assert.equal(plan.fill.timeTiers, undefined, '"Min." is a label, not a per-minute price');
  }
});

// A number that runs on ("$1,000.00") or ends in a misread letter ("$2.2S") is not a price.
test("a price that is part of a longer number is reported, not cut short", () => {
  for (const text of ["Energy $0.30/kWh\nSession fee $1,000.00", "Energy $0.30/kWh\nSession fee $2.2S/session"]) {
    const plan = planFor(text);
    assert.equal(
      plan.fill.sessionFee,
      undefined,
      `"${text.split("\n")[1]}" must not fill the first digits it could read`,
    );
    assert.ok(shownKinds(plan).includes("unread"), "the line should be flagged for the user to check");
  }
});

// Two hourly fees named on one line are two headings too.
test("hourly fees under two names on one line are not chained", () => {
  const plan = planFor("Energy $1.50/hr Parking while charging $5/hr after 4 hours");
  assert.equal(plan.fill?.timeTiers, undefined, "an energy fee and a parking fee are not one fee in two tiers");
  assert.ok(
    plan.checks.some((c) => c.kind === "timeSections"),
    "the user should be asked to enter station time",
  );
});

// A tax the screen says is not included is added even when another one is.
test("each tax is added or not by what its own line says", () => {
  const plan = planFor("Energy €0.30/kWh\nTax included 5%\nLocal tax not included 9%", "€");
  assert.deepEqual(
    plan.fill.taxes,
    [{ label: "Local tax not included", pct: 9 }],
    "only the 9% not in the prices is added",
  );
  assert.deepEqual(
    planFor("Energy $0.30/kWh\nAll prices include tax\nSales tax 5%").fill.taxes,
    [],
    "a tax the prices include is not added again",
  );
});

// --- Round 6 review ------------------------------------------------------------

// A currency code after a price names its dollar, as one before it does.
test("a currency code after a price names that price's currency", () => {
  assert.equal(planFor("Energy $0.27/kWh CAD").blocked?.read, "C$", "$0.27/kWh CAD is Canadian dollars");
  assert.equal(planFor("Energy $0.27/kWh USD", "C$").blocked?.read, "US$", "$0.27/kWh USD is US dollars");
  assert.equal(
    planFor("Energy $0.27/kWh (CAD)\nSession fee USD 2.00", "C$").blocked?.kind,
    "currencies",
    "CAD and USD on one screen must not both fill",
  );
  assert.equal(
    planFor("Energy $0.27 CAD/kWh", "C$").fill?.yourRate,
    0.27,
    "the unit after the code still makes it a per-kWh price",
  );
});

// A line that starts by naming another fee is another fee, even with no label line between.
test("a fee named at the start of the next line is not a tier of the one above", () => {
  const plan = planFor("Energy $1.50/hr\nParking while charging $5/hr after 4 hours");
  assert.equal(plan.fill?.timeTiers, undefined, "energy by the hour and parking are not one fee in two tiers");
  assert.ok(
    plan.checks.some((c) => c.kind === "timeSections"),
    "the user should be asked to enter station time",
  );
  assert.deepEqual(
    planFor("Station time $1.00/hr for the first 2 hrs\n$5.00/hr after").fill.timeTiers,
    [
      { start: 0, perHour: 1 },
      { start: 120, perHour: 5 },
    ],
    "an unnamed next line is still the next tier",
  );
});

// An unnamed line after an idle fee goes on with that idle fee.
test("the tier after an idle fee is still the idle fee", () => {
  const plan = planFor("Parking $1.00/hr for the first 2 hrs\n$5.00/hr after");
  assert.equal(
    plan.fill?.timeTiers,
    undefined,
    "$5.00/hr after a parking fee must not become station time from the start",
  );
});

// "Parking while connected" is charged from the moment you plug in, so it belongs in the bill like parking while charging.
test("parking while connected is station time from the start", () => {
  const plan = planFor("Energy $0.20/kWh\nParking while connected $1.00/hr");
  assert.deepEqual(
    plan.fill?.timeTiers,
    [{ start: 0, perHour: 1 }],
    "a fee for the time plugged in was left out as if it came after charging",
  );
});

// "After charging stops" says when a fee starts, even on a line that also says "while plugged in", so it must not be billed from the moment you plug in.
test("a parking fee that starts after charging stops is left out, whatever else the line says", () => {
  for (const fee of [
    "Parking while plugged in after charging stops €3/hr",
    "Idle fee while connected €3/hr",
    "Idle fee while plugged in €3/hr",
  ]) {
    const plan = planFor(`Energy €0.29/kWh\n${fee}`, "€");
    assert.equal(plan.fill?.timeTiers, undefined, `"${fee}" was billed as station time from the start`);
    assert.ok(
      plan.shown.some((x) => x.kind === "idle"),
      `"${fee}" was not shown as an after-charging fee`,
    );
  }
});

// A fee called only "Parking" may run while you charge, so the preview must not claim it only applies after charging.
test("a fee called only parking is not described as after charging", () => {
  for (const text of [
    "Energy $0.20/kWh\nParking\nAll days $1.00/hr",
    "Energy $0.20/kWh\nParking $1.00/hr for the first 2 hrs\n$5.00/hr after",
  ]) {
    const shown = describePlan(planFor(text), "$").shown.join("\n");
    assert.doesNotMatch(shown, /after charging/, `the preview claimed to know when parking applies for:\n${text}`);
    assert.match(
      shown,
      /couldn't tell whether/,
      `the preview did not ask the user to check the parking fee for:\n${text}`,
    );
  }
});

// "¥1,500" is fifteen hundred yen, not one and a half, so a grouped amount must never be filled as a decimal.
test("a thousands-grouped amount is not filled as a decimal", () => {
  const capped = planFor("Energy ¥55/kWh\nMaximum cost ¥1,500/session", "¥");
  assert.notEqual(sessionLimits(capped)?.max, 1.5, "a ¥1,500 maximum was filled as ¥1.50");
  assert.ok(
    capped.unreadLimits.some((u) => u.kind === "cap"),
    "the result should ask about the maximum it couldn't read for sure",
  );
  assert.notEqual(
    planFor("Energy ₩300/kWh\nSession fee ₩1,000", "₩").fill?.sessionFee,
    1,
    "a ₩1,000 session fee was filled as ₩1",
  );
  assert.equal(
    planFor("Energy 0,590 €/kWh", "€").fill?.yourRate,
    0.59,
    "a decimal comma after a zero is still a decimal",
  );
});

// A screen can put "Maximum cost" on one line and "¥1,500/session" on the next, and the unread amount must keep its label instead of lending it to the next fee.
test("a grouped amount under its label keeps the label, so the next fee is not taken for the limit", () => {
  const plan = planFor("Energy ¥55/kWh\nMaximum cost\n¥1,500/session\nService fee ¥100", "¥");
  assert.notEqual(sessionLimits(plan)?.max, 100, "the ¥100 service fee was filled as the maximum");
  assert.equal(plan.fill?.sessionFee, 100, "the service fee was not filled as a service fee");
  assert.ok(
    plan.unreadLimits.some((u) => u.kind === "cap"),
    "the result should ask about the maximum it couldn't read for sure",
  );
  for (const text of [
    "Energy ¥55/kWh\nMaximum ¥1,500/session",
    "Energy ¥55/kWh\nMaximum cost ¥1,500/session (incl. 10% tax)",
  ]) {
    assert.ok(
      planFor(text, "¥").unreadLimits.some((u) => u.kind === "cap"),
      `the result does not ask about the maximum it couldn't read for:\n${text}`,
    );
  }
  assert.ok(
    planFor("Energy ₩300/kWh\nSession fee ₩1,000 + 10% VAT", "₩").shown.some((x) => x.kind === "unread"),
    "a ₩1,000 fee beside a tax vanished instead of being flagged",
  );
  const beside = planFor("Energy ¥55/kWh\nMaximum cost ¥1,500/session + tax 8.25%", "¥").unreadLimits.find(
    (u) => u.kind === "cap",
  );
  assert.equal(
    beside?.guess ?? null,
    null,
    `the preview offers ¥${beside?.guess} as the maximum, read from the tax beside it`,
  );
  for (const text of [
    "Energy ¥55/kWh\nMaximum cost\n1,500/session\nService fee ¥100",
    "Energy ¥55/kWh\nMaximum cost\n¥1,OOO/session\nService fee ¥100",
    "Energy ¥55/kWh\nMaximum cost\n¥1,500/session Service fee ¥100",
  ]) {
    assert.notEqual(
      sessionLimits(planFor(text, "¥"))?.max,
      100,
      `the ¥100 service fee was filled as the maximum for:\n${text}`,
    );
  }
});

// Only money is in doubt: a tax or a duration written with a decimal comma means what it always did.
test("a decimal comma in a tax or a duration still reads as a decimal", () => {
  assert.deepEqual(
    planFor("Energy €0.29/kWh\nTax 8,875%", "€").fill?.taxes,
    [{ label: "Tax", pct: 8.875 }],
    "an 8,875% tax was not filled as 8.875%",
  );
  assert.match(
    describePlan(planFor("Energy €0.29/kWh\nTime fee €1.50/hr after the first 1,500 hours", "€"), "€").used.join(" "),
    /90 min/,
    "1,500 hours was not read as an hour and a half",
  );
});

// "All days" is every session; a week's, a month's, a night's or an idle fee's limit is not.
test("a limit for all days is a session's, and one for a longer period or an idle fee is not", () => {
  assert.deepEqual(
    sessionLimits(planFor("Energy $0.30/kWh\nAll days minimum $3.25/session")),
    { min: 3.25, max: null },
    "all days means every session",
  );
  for (const line of ["Max idle fee $15", "Monthly maximum $50", "Maximum $40 per week", "Maximum $15 overnight"]) {
    assert.equal(
      sessionLimits(planFor(`Energy $0.30/kWh\n${line}`)),
      null,
      `"${line}" is not the most a session costs`,
    );
  }
});

// A limit's period stays in its sentence, so it doesn't read as a session's.
test("a limit for a period is shown with its period", () => {
  const words = describePlan(planFor("Energy $0.30/kWh\nMaximum $25 per 5 hours"), "$");
  assert.match(
    words.shown.join(" "),
    /\$25\.00 \(per 5 hours\)/,
    "the $25 is for 5 hours, and the sentence should say so",
  );
});

// Every unread money limit is asked about, with a guess where one is safe.
test("each unread minimum and maximum is flagged, and only for what a session costs", () => {
  const kinds = (text) => readPriceText(`Energy $0.30/kWh\n${text}`).unreadLimits.map((u) => [u.kind, u.guess]);
  assert.deepEqual(kinds("Minimum cost\n33.25"), [["floor", 3.25]], "an amount alone under its label belongs to it");
  assert.deepEqual(
    kinds("Minimum cost 33.25\nMaximum cost 310.25"),
    [
      ["floor", 3.25],
      ["cap", 10.25],
    ],
    "both limits should be asked about",
  );
  assert.deepEqual(
    kinds("Minimum cost 3.25"),
    [["floor", 3.25]],
    "an amount with cents whose $ was dropped can be offered",
  );
  for (const line of ["Minimum per day 33.25", "Minimum stay 30 min", "Minimum power 6.6 kW"]) {
    assert.deepEqual(kinds(line), [], `"${line}" is not a minimum for what a session costs`);
  }
});

// A time no clock shows is a misread, not a window.
test("impossible or empty clock times are not filled", () => {
  for (const window of ["14am-6pm", "00:00-24:30", "9am-9am"]) {
    const plan = planFor(`Energy $0.10/kWh\n${window} $0.40/kWh`);
    assert.ok(
      plan.checks.some((c) => c.kind === "badClock"),
      `"${window}" should be reported as unreadable`,
    );
    assert.equal(plan.fill?.rateMode, undefined, `"${window}" must not fill a schedule`);
  }
});

// --- Round 7 review ------------------------------------------------------------

// A mark and a code that name different currencies leave the price in doubt.
test("a currency mark and code that disagree fill nothing", () => {
  assert.equal(
    planFor("Energy C$0.27/kWh USD").blocked?.kind,
    "currencies",
    "C$ and USD on one price can't both be right",
  );
  assert.equal(planFor("Energy $0.27/kWh EUR").blocked?.kind, "currencies", "a $ price labelled EUR is in doubt");
});

// Two minimums, or a minimum above the maximum, can't both be right, so neither is kept.
test("limits that disagree are kept as neither, and named as in doubt", () => {
  assert.deepEqual(
    limitsFromAmounts({ floor: [9, 2], cap: [] }),
    { min: null, max: null, unsure: ["floor"] },
    "two different minimums can't both be the minimum",
  );
  assert.deepEqual(
    limitsFromAmounts({ floor: [9], cap: [5] }),
    { min: null, max: null, unsure: ["floor", "cap"] },
    "a $9 minimum with a $5 maximum is a misread",
  );
  const words = describePlan(planFor("Energy $0.30/kWh\nMinimum cost $9.00/session\nMaximum cost $5.00/session"), "$");
  assert.match(
    words.shown.join(" "),
    /disagrees with another limit/,
    "the preview should say why neither limit is used",
  );
});

// "Min. 33.25" is a misread minimum too, and is asked about like "Minimum 33.25".
test("a bare Min. label with a misread amount is flagged", () => {
  assert.deepEqual(
    readPriceText("Energy $0.30/kWh\nMin. 33.25").unreadLimits.map((u) => [u.kind, u.guess]),
    [["floor", 3.25]],
    "the minimum should be asked about, with $3.25 offered",
  );
});

// The preview says a session minimum is billed and compared with gas, and names it with one colon.
test("the preview says a short charge costs the minimum", () => {
  const words = describePlan(planFor("Energy $0.30/kWh\nMinimum Cost: $3.49/session"), "$");
  const line = words.used.find((l) => l.includes("3.49"));
  assert.ok(line, "the minimum should be listed with what will be filled");
  assert.match(line, /^Minimum Cost: \$3\.49/, "the label should read once, without a doubled colon");
  assert.match(line, /costs the minimum/, "the preview should say a charge under it costs the minimum");
  assert.doesNotMatch(words.shown.join(" "), /doesn't compare it with gas/, "the minimum is compared with gas now");
});

// With nothing to fill, a minimum is only shown, never listed as filled.
test("a minimum with no price to fill is only shown", () => {
  const words = describePlan(planFor("Minimum Cost: $3.49 per session"), "$");
  assert.ok(
    !words.used.some((l) => l.includes("3.49")),
    "a minimum alone can't be applied, so it must not be listed as filled",
  );
  assert.ok(
    words.shown.some((l) => l.includes("3.49")),
    "the minimum should still be in view to type in",
  );
});

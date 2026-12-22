// Browser checks for wrong answers the code review found. Each one drives the
// page the way a user would and checks what the page then shows or keeps.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  counted,
  fillRow,
  isShown,
  OWN_CAR,
  openDetails,
  PRIUS,
  pasteStation,
  pickCar,
  pickFromMenu,
  station,
  text,
  type,
  useApp,
  VERDICT,
  val,
} from "./app.mjs";

const app = useApp();

const priusWithGas = (page) => pickCar(page, PRIUS).then(() => type(page, "gasPrice", "4.10"));
const savedPrius = async (page) => {
  await pickCar(page, PRIUS);
  await page.click("#addCarBtn");
  await type(page, "gasPrice", "4");
};

// Prices typed while the car list is still loading survive its arrival and price the verdict.
test("typing before the car list arrives keeps what was typed", async () => {
  const storage = await app.visitedWith(priusWithGas);
  const { page, release } = await app.fresh({ list: "held", storage });
  await page.goto(app.base, { waitUntil: "domcontentloaded" });
  await page.fill("#gasPrice", "3.29");
  await page.fill("#yourRate", "0.30");
  release();
  await page.waitForFunction(() => document.querySelector("#carName")?.textContent.includes("Prius"));
  assert.equal(await val(page, "gasPrice"), "3.29", "the typed gas price is kept");
  assert.equal(await val(page, "yourRate"), "0.30", "the typed rate is kept");
  // 2024 Prius Prime: 48 mpg, 3.45 mi/kWh, so break-even at $3.29 is 3.29 * 3.45 / 48 = $0.236.
  assert.match(await text(page, "detailLine"), /break-even \$0\.24\/kWh/, "the verdict uses the typed gas price");
});

// Prices typed on the first paint, before the app's script has loaded, survive startup too.
test("typing before the app's script loads keeps what was typed", async () => {
  const storage = await app.visitedWith(priusWithGas);
  const { ctx, page } = await app.fresh({ storage });
  let release = () => {};
  const held = new Promise((done) => {
    release = done;
  });
  await ctx.route("**/js/main.js*", async (route) => {
    await held;
    return route.continue();
  });
  await page.goto(app.base, { waitUntil: "commit" });
  await page.waitForSelector("#gasPrice", { state: "attached" });
  await page.$eval("#gasPrice", (el) => {
    el.value = "3.29";
  });
  await page.$eval("#yourRate", (el) => {
    el.value = "0.30";
  });
  release();
  await page.waitForFunction(() => document.querySelector("#carName")?.textContent.includes("Prius"));
  assert.equal(await val(page, "gasPrice"), "3.29", "the early gas price is kept");
  assert.equal(await val(page, "yourRate"), "0.30", "the early rate is kept");
});

// A saved custom car with only an MPG keeps its blank figures blank when picked again through search.
test("a saved custom car picked through search keeps its blanks", async () => {
  const { page } = await app.open();
  await pickCar(page, OWN_CAR);
  await openDetails(page, "tweak");
  await type(page, "mpg", "40");
  await type(page, "miPerKwh", "");
  await type(page, "batteryKwh", "");
  await page.click("#addCarBtn");
  await pickCar(page, PRIUS);
  await pickCar(page, OWN_CAR);
  await openDetails(page, "tweak");
  assert.equal(await val(page, "mpg"), "40", "the custom MPG comes back");
  assert.equal(await val(page, "miPerKwh"), "", "the blank mi/kWh stays blank");
  assert.equal(await val(page, "batteryKwh"), "", "the blank battery stays blank");
  await type(page, "mpg", "42");
  const custom = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("sicc.cars.v1")).cars.find((c) => c.carId === "__custom__"),
  );
  assert.equal(custom?.mpg, 42, "the edit is saved to the custom car");
  assert.equal(custom?.miPerKwh, undefined, "no mi/kWh is invented for it");
  assert.equal(custom?.batteryKwh, undefined, "no battery is invented for it");
});

// A saved listed car keeps its own charging limit and name when the car list fails to load.
test("a saved car still works when the car list fails", async () => {
  const storage = await app.visitedWith(savedPrius);
  const { page } = await app.open({ list: "fail", storage });
  await type(page, "yourRate", "0.10");
  const shown = `${await text(page, "timeline")} ${await text(page, "advTimeLabel")}`;
  assert.match(shown, /2\.9 kW/, "the car's 2.9 kW limit still caps the charge");
  assert.doesNotMatch(await text(page, "carName"), /Select your car/, "the tile names the saved car");
});

// With the car list failing, the name box is not offered, since nothing typed there could be saved.
test("a car that can't be renamed on this load offers no name box", async () => {
  const storage = await app.visitedWith(savedPrius);
  const { page } = await app.open({ list: "fail", storage });
  await openDetails(page, "carTile");
  assert.equal(await isShown(page, "nicknameField"), false, "the name box is hidden");
});

// A tab loaded without the car list does not write back cars another tab removed.
test("a car removed in another tab stays removed", async () => {
  const storage = await app.visitedWith(savedPrius);
  const { ctx, page } = await app.open({ list: "fail", storage });
  const other = await ctx.newPage();
  await other.goto(`${app.base}404.html`);
  await page.evaluate(() => {
    window.heard = new Promise((done) => addEventListener("storage", () => setTimeout(done), { once: true }));
  });
  await other.evaluate(() => localStorage.setItem("sicc.cars.v1", JSON.stringify({ v: 1, cars: [], activeId: null })));
  await page.evaluate(() => window.heard);
  await openDetails(page, "carTile");
  await openDetails(page, "tweak");
  await type(page, "mpg", "52");
  const cars = await page.evaluate(() => JSON.parse(localStorage.getItem("sicc.cars.v1")).cars.length);
  assert.equal(cars, 0, "the edit here saves no car back");
});

// A minimum the verdict can't weigh (no battery size) leads the card instead of a cheap-looking rate.
test("a minimum charge on a car with no battery size leads the card", async () => {
  const { page } = await app.open();
  await pickCar(page, OWN_CAR);
  await openDetails(page, "tweak");
  await type(page, "mpg", "40");
  await type(page, "miPerKwh", "3");
  await type(page, "batteryKwh", "");
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.10");
  assert.match(await text(page, "headline"), /Charge it/, "a cheap rate alone says Charge it");
  await openDetails(page, "chargerFees");
  await type(page, "minCost", "10");
  assert.equal(await text(page, "headline"), "At least $10.00", "the minimum it can't weigh leads");
});

// A minimum above the maximum asks the user to check the limits instead of pricing anything.
test("crossed limits ask to be checked", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.05");
  await openDetails(page, "chargerFees");
  await type(page, "minCost", "10");
  await type(page, "maxCost", "1");
  assert.equal(await text(page, "headline"), "Check the limits", "the card asks to check the limits");
  assert.equal(await text(page, "advTotal"), "", "no total is shown");
});

// Crossed limits with no gas price still ask to be checked, and never claim they couldn't be read.
test("crossed limits without a gas price ask to be checked", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "yourRate", "0.30");
  await openDetails(page, "chargerFees");
  await type(page, "minCost", "10");
  await type(page, "maxCost", "1");
  assert.equal(await text(page, "headline"), "Check the limits", "the card asks to check the limits");
  assert.doesNotMatch(await text(page, "priceNote"), /couldn't read/, "the typed limits are not called unreadable");
});

// In yen, a comma groups thousands in money but stays a decimal point in a battery size or a tax.
test("yen reads commas as thousands only in money", async () => {
  const { page } = await app.open();
  await pickFromMenu(page, "currencyBtn", "Yen");
  await openDetails(page, "chargerFees");
  await type(page, "maxCost", "1,500");
  assert.equal(await val(page, "maxCost"), "1500", "a typed ¥1,500 stays fifteen hundred");
  await pickCar(page, OWN_CAR);
  await openDetails(page, "tweak");
  await type(page, "batteryKwh", "8,800");
  assert.equal(await val(page, "batteryKwh"), "8.8", "a battery of 8,800 stays 8.8 kWh");
  await page.click("#taxAdd");
  await fillRow(page, "#taxRows .tax-pct", 0, "8,875");
  assert.equal(await page.$eval("#taxRows .tax-pct", (el) => el.value), "8.875", "a tax of 8,875% stays 8.875%");
});

// A looked-up parking fee, once entered and confirmed, withholds the verdict again when its row is cleared.
test("clearing entered parking withholds the verdict again", async () => {
  const { ctx, page } = await app.open();
  await pickCar(page, OWN_CAR);
  await openDetails(page, "tweak");
  await type(page, "mpg", "40");
  await type(page, "miPerKwh", "3");
  await type(page, "batteryKwh", "8.8");
  await type(page, "gasPrice", "4");
  await pasteStation(ctx, page, station([1, 2, 1]));
  await page.locator("#priceMissing").waitFor({ state: "visible", timeout: 5000 });
  await openDetails(page, "chargerFees");
  if (!(await page.locator("#timeFeeRows .tf-rate").count())) await page.click("#timeFeeAdd");
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "2");
  await page.locator("#priceMissing button", { hasText: "I've entered it" }).click();
  assert.match(await text(page, "headline"), VERDICT, "with parking entered the card gives a verdict");
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "");
  assert.doesNotMatch(await text(page, "headline"), VERDICT, "with the parking cleared there is no verdict");
  assert.doesNotMatch(await text(page, "priceMissing"), /You entered/, "the parking is no longer marked entered");
});

// With two station-time tiers, clearing only the first still reopens the entered parking.
test("clearing one of two parking tiers withholds the verdict again", async () => {
  const { ctx, page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await pasteStation(ctx, page, station([1, 2, 1]));
  await page.locator("#priceMissing").waitFor({ state: "visible", timeout: 5000 });
  await openDetails(page, "chargerFees");
  if (!(await page.locator("#timeFeeRows .tf-rate").count())) await page.click("#timeFeeAdd");
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "2");
  await page.click("#timeFeeAdd");
  await fillRow(page, "#timeFeeRows .tf-start", 1, "5");
  await fillRow(page, "#timeFeeRows .tf-rate", 1, "1");
  await page.locator("#priceMissing button", { hasText: "I've entered it" }).click();
  assert.match(await text(page, "headline"), VERDICT, "with parking entered the card gives a verdict");
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "");
  assert.doesNotMatch(await text(page, "headline"), VERDICT, "with the first tier cleared there is no verdict");
  assert.doesNotMatch(await text(page, "priceMissing"), /You entered/, "the parking is no longer marked entered");
});

// Confirmed parking can be confirmed again after retyping it, and changing a tier's unit reopens it.
test("entered parking can be re-confirmed and reopens on a unit change", async () => {
  const { ctx, page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await pasteStation(ctx, page, station([1, 2, 1]));
  await page.locator("#priceMissing").waitFor({ state: "visible", timeout: 5000 });
  await openDetails(page, "chargerFees");
  if (!(await page.locator("#timeFeeRows .tf-rate").count())) await page.click("#timeFeeAdd");
  const confirm = page.locator("#priceMissing button", { hasText: "I've entered it" });
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "2");
  await confirm.click();
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "");
  await fillRow(page, "#timeFeeRows .tf-rate", 0, "2");
  assert.equal(await confirm.isEnabled(), true, "the same price typed back can be confirmed again");
  await confirm.click();
  await page.click("#timeFeeAdd");
  await fillRow(page, "#timeFeeRows .tf-start", 1, "5");
  await fillRow(page, "#timeFeeRows .tf-rate", 1, "1");
  if ((await confirm.isVisible()) && (await confirm.isEnabled())) await confirm.click();
  const unit = page.locator("#timeFeeRows .row-unit").nth(1);
  const other = (await unit.getAttribute("data-value")) === "hr" ? "min" : "hr";
  await unit.click();
  await page.locator("#timeFeeRows .row-unit-item", { hasText: other }).click();
  assert.doesNotMatch(await text(page, "headline"), VERDICT, "a changed unit withholds the verdict");
  assert.doesNotMatch(await text(page, "priceMissing"), /You entered/, "a changed unit reopens the parking");
});

// A daytime-only parking fee that was added and then cleared can still be marked as not applying.
test("parking added then cleared can still be marked as not applying", async () => {
  const { ctx, page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await pasteStation(ctx, page, station([0, 2, 0]));
  await page.locator("#priceMissing").waitFor({ state: "visible", timeout: 5000 });
  const add = page.locator("#priceMissing button", { hasText: "to station time" });
  assert.ok((await add.count()) > 0, "the lookup offers to add the daytime parking");
  await add.click();
  await openDetails(page, "chargerFees");
  for (let i = (await page.locator("#timeFeeRows .tf-rate").count()) - 1; i >= 0; i--) {
    await fillRow(page, "#timeFeeRows .tf-rate", i, "");
  }
  const notApply = page.locator("#priceMissing button", { hasText: "It doesn't apply to my stay" });
  assert.ok((await notApply.count()) > 0, "after clearing it, 'It doesn't apply' is still offered");
  assert.equal(await add.count(), 0, "it is not offered for adding a second time");
  await notApply.click();
  assert.match(await text(page, "headline"), VERDICT, "saying it doesn't apply gives a verdict");
});

// A part of the app whose code fails to load, or a car list that fails, raises its alarm.
test("a part of the app that fails to load raises its alarm", async () => {
  const { ctx, page } = await app.fresh({ list: "fail" });
  await ctx.route(/\/js\/(shotImport|nearImport|mapView)\.js$/, (route) => route.abort());
  await page.goto(app.base, { waitUntil: "networkidle" });
  const alarms = ["e-error-load-shot", "e-error-load-near", "e-error-load-map", "e-error-cars-list"];
  await page.waitForFunction((names) => names.every((n) => window.counted.includes(n)), alarms, { timeout: 8000 });
  assert.deepEqual(
    (await counted(page)).filter((p) => p.startsWith("e-error")).sort(),
    [...alarms].sort(),
    "each failed part raises its own alarm, and nothing else is counted as an error",
  );
});

// An uncaught error from one of our files counts its file and line, never its text; one from elsewhere counts nothing.
test("an uncaught error counts where it came from, never what it said", async () => {
  const { page } = await app.open();
  const raise = (filename, lineno) =>
    page.evaluate(
      ([f, l]) =>
        window.dispatchEvent(new ErrorEvent("error", { filename: f, lineno: l, message: "price 0.25 at 37.41" })),
      [filename, lineno],
    );
  await raise(`${new URL(app.base).origin}/js/mapView.js`, 42);
  await page.evaluate(() =>
    window.dispatchEvent(new PromiseRejectionEvent("unhandledrejection", { promise: Promise.resolve(), reason: 1 })),
  );
  assert.deepEqual(
    (await counted(page)).filter((p) => p.startsWith("e-error")),
    ["e-error-mapview-42", "e-error-promise"],
    "our file and line, and an unhandled rejection, never the message",
  );
  const before = await counted(page);
  await raise("https://other.example/js/main.js", 7);
  assert.deepEqual(await counted(page), before, "another site's script adds no count at all");
});

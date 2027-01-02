// A tour of each feature on the page, checked by what the user sees and what a
// reload keeps. These guard the wiring in js/main.js while it is reorganised.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as cp from "../js/providers/chargepoint.js";
import {
  answerDialog,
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

// Station 1's price, saved on this phone a day ago (by the map or the nearby list), as priceCache.js keeps it.
const savedStation = () => {
  const { own, shared } = cp.forCache(station());
  const at = Date.now() - 864e5;
  const saved = {
    v: 1,
    c: { "chargepoint:1": { o: own, p: "0", t: at, e: at + 90 * 864e5, s: at } },
    p: { 0: shared },
  };
  return { "sicc.priceCache.v1": `j:${JSON.stringify(saved)}` };
};
const pasteLink = (page) =>
  page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "https://driver.chargepoint.com/stations/1");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });

// A listed car, a gas price and a flat rate give the hand-calculated verdict.
test("a cheaper rate than break-even says Charge it", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.25");
  // Break-even 4 * 3.45 / 48 = $0.2875; $0.25 is 13% under it.
  assert.match(await text(page, "headline"), /Charge it/, "the verdict is Charge it");
  assert.match(await text(page, "detailLine"), /break-even \$0\.29\/kWh/, "the break-even is $0.29/kWh");
});

// The theme button steps auto, light, dark and the choice survives a reload.
test("the theme button cycles and is remembered", async () => {
  const { page } = await app.open();
  const theme = () => page.$eval("html", (el) => el.dataset.theme);
  await page.click("#themeToggle");
  assert.equal(await theme(), "light", "the first tap picks light");
  await page.click("#themeToggle");
  assert.equal(await theme(), "dark", "the second tap picks dark");
  assert.match(await page.getAttribute("#themeToggle", "aria-label"), /dark/i, "the button says dark");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await theme(), "dark", "dark survives a reload");
});

// Choosing metric units converts the car's figures and is remembered.
test("the units menu converts the figures and is remembered", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await pickFromMenu(page, "unitBtn", "Metric (L/100km)");
  await openDetails(page, "tweak");
  assert.match(await text(page, "mpgLabel"), /L\/100km/, "the gas box is labelled in L/100km");
  // 48 mpg is 235.215 / 48 = 4.9 L/100km.
  assert.equal(await val(page, "mpg"), "4.9", "48 mpg shows as 4.9 L/100km");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await text(page, "unitBtn"), "L/100km", "the units survive a reload");
  assert.equal(
    await page.getByRole("button", { name: "Units: L/100km" }).count(),
    1,
    "a screen reader hears the units",
  );
});

// Choosing a currency relabels the money boxes and is remembered.
test("the currency menu relabels prices and is remembered", async () => {
  const { page } = await app.open();
  await pickFromMenu(page, "currencyBtn", "Euro");
  assert.match(await text(page, "gasPriceLabel"), /€/, "the gas price is in euros");
  assert.match(await text(page, "yourRateLabel"), /€\/kWh/, "the energy rate is in euros");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await text(page, "currencyBtn"), "€", "the currency survives a reload");
  assert.equal(
    await page.getByRole("button", { name: "Currency: €" }).count(),
    1,
    "a screen reader hears the currency",
  );
});

// The car search can be driven by keyboard alone.
test("a car can be picked from the search with the keyboard", async () => {
  const { page } = await app.open();
  await openDetails(page, "carTile");
  await page.click("#carSearch");
  await page.keyboard.type("prius prime 2024");
  // "My own car" is always the first option, so the Prius is the second.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.match(await text(page, "carName"), /Prius Prime/, "the tile names the picked car");
  assert.equal(await isShown(page, "carResults"), false, "the list closes after the pick");
});

// A car can be saved, named, switched away from and back to, and removed.
test("saved cars can be added, named, switched and removed", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await page.click("#addCarBtn");
  const chips = page.locator("#myCarsRow .my-cars__chip");
  assert.equal(await chips.count(), 1, "the car appears in the saved row");
  await pickCar(page, OWN_CAR);
  await page.click("#addCarBtn");
  assert.equal(await chips.count(), 2, "a second car joins the row");
  await chips.filter({ hasText: "Prius" }).click();
  assert.match(await text(page, "carName"), /Prius/, "tapping the chip switches back to it");
  await page.fill("#carNickname", "Commuter");
  await page.$eval("#carNickname", (el) => el.blur());
  assert.match(await chips.filter({ hasText: "Commuter" }).textContent(), /Commuter/, "the chip shows the new name");
  assert.match(await text(page, "carName"), /Commuter/, "the tile shows the new name");
  await page.click("#removeCarBtn");
  await answerDialog(page, "removeCarYes");
  assert.equal(await chips.count(), 1, "removing leaves one car");
  assert.doesNotMatch(await page.locator("#myCarsRow").textContent(), /Commuter/, "the removed car is gone");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await chips.count(), 1, "the saved row survives a reload");
});

// A saved car tapped while the search list is open closes the list, and a later
// Escape goes back to that car, not the one the user left.
test("switching cars with the search list open closes it", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await page.click("#addCarBtn");
  await pickCar(page, OWN_CAR);
  await page.click("#addCarBtn");
  await page.click("#carSearch");
  await page.keyboard.type("rav");
  assert.equal(await isShown(page, "myCarsActions"), false, "Add and Remove stayed reachable under the open list");
  // el.click() leaves focus in the field, as a tap on a button does in Safari.
  await page.locator("#myCarsRow .my-cars__chip", { hasText: "Prius" }).evaluate((el) => el.click());
  assert.equal(await isShown(page, "carResults"), false, "switching cars left the search list open");
  assert.equal(await isShown(page, "myCarsActions"), true, "the switch left Add and Remove out of reach");
  await page.keyboard.type("x");
  await page.keyboard.press("Escape");
  assert.match(await val(page, "carSearch"), /Prius/, "Escape went back to the car the user had just left");
});

// Reset everything returns the page to a first visit, saved cars included.
test("reset everything starts over", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await page.click("#addCarBtn");
  await type(page, "gasPrice", "4");
  await page.click("#resetBtn");
  await answerDialog(page, "resetYes");
  assert.equal(await text(page, "carName"), "Select your car", "no car is selected");
  assert.equal(await isShown(page, "myCarsRow"), false, "no saved cars remain");
  assert.notEqual(await val(page, "gasPrice"), "4", "the typed gas price is gone");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await text(page, "carName"), "Select your car", "the reset survives a reload");
});

// New charger clears the charger's prices but keeps the car and gas price, and can be undone.
test("new charger clears the charger and can be undone", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.25");
  await openDetails(page, "chargerFees");
  await type(page, "sessionFee", "1");
  await page.click("#newChargerBtn");
  assert.equal(await val(page, "yourRate"), "", "the rate is cleared");
  assert.equal(await val(page, "sessionFee"), "0", "the session fee is back to 0");
  assert.equal(await val(page, "gasPrice"), "4", "the gas price is kept");
  assert.match(await text(page, "carName"), /Prius/, "the car is kept");
  await page.click("#chargerUndoBtn");
  assert.equal(await val(page, "yourRate"), "0.25", "undo brings the rate back");
  assert.equal(await val(page, "sessionFee"), "1", "undo brings the session fee back");
});

// A price looked up from a pasted station link fills the rate, and can be undone.
test("a pasted station link fills the rate and can be undone", async () => {
  const { ctx, page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.40");
  await pasteStation(ctx, page, station());
  await page.locator("#shotUndoBtn").waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await val(page, "yourRate"), "0.1", "the looked-up rate is filled");
  assert.match(await text(page, "headline"), /Charge it/, "the verdict uses it");
  await page.click("#shotUndoBtn");
  assert.equal(await val(page, "yourRate"), "0.4", "undo puts the typed rate back");
  await page.waitForTimeout(6000);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("sicc.priceCache.v1")),
    null,
    "a pasted link's price isn't kept: nothing there could delete it",
  );
});

// When ChargePoint doesn't answer, a price this phone saved before stands in, and says it's a saved one.
test("a pasted station link falls back to the saved price when ChargePoint doesn't answer", async () => {
  const { ctx, page } = await app.open({ storage: savedStation() });
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await ctx.route("https://mc-*.chargepoint.com/**", (route) =>
    route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }),
  );
  await pasteLink(page);
  await page.click("#nearAskYes");
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  assert.match(
    await text(page, "sheetStatusText"),
    /ChargePoint didn't answer, so this is the price this phone saved on/,
    "the saved price is offered, and says it is one",
  );
});

// Offline, the price this phone saved still stands in, instead of only "You're offline".
test("offline, a pasted station link uses the saved price", async () => {
  const { ctx, page } = await app.open({ storage: savedStation() });
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await ctx.setOffline(true);
  await pasteLink(page);
  await page.click("#nearAskYes");
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  assert.match(
    await text(page, "sheetStatusText"),
    /this is the price this phone saved on/,
    "the saved price is offered, and says it is one",
  );
});

// Someone who agreed before Find nearby kept prices is asked once more, and told it keeps them now.
test("a yes from before saved prices is asked again", async () => {
  const { page } = await app.open({ storage: { "sicc.consent.v1": '{"v":1,"providers":{"chargepoint":true}}' } });
  await page.click("#nearFindBtn");
  assert.equal(await isShown(page, "nearAsk"), true, "the question comes back instead of a search");
  assert.match(
    await text(page, "nearAskText"),
    /kept on this device for up to 100 days/,
    "and says prices are kept now",
  );
});

// A charger picked from the nearby list keeps its price on this device, as the question says, until Stop deletes it.
test("nearby prices are kept until Stop using my location", async () => {
  const { ctx, page } = await app.open();
  await ctx.grantPermissions(["geolocation"]);
  await ctx.setGeolocation({ latitude: 37.41, longitude: -122 });
  const list = { station_list: { stations: [{ device_id: 1, name1: "SITE", name2: "A", lat: 37.4101, lon: -122 }] } };
  await ctx.route("https://mc-*.chargepoint.com/**", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(route.request().url().includes("station/info") ? station() : list),
    }),
  );
  await page.click("#nearFindBtn");
  assert.match(
    await text(page, "nearAskText"),
    /kept on this device for up to 100 days; Stop using my location deletes them/,
    "the question says prices are kept, and how to delete them",
  );
  await page.click("#nearAskYes");
  await page.locator("#nearSites .near__row").click();
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  await page.waitForFunction(() => localStorage.getItem("sicc.priceCache.v1"), null, { timeout: 10000 });
  await page.click("#priceSheetClose");
  await page.click("#nearStopBtn");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("sicc.priceCache.v1")),
    null,
    "Stop deletes the saved prices",
  );
  assert.match(await text(page, "shotStatusText"), /prices saved on this device are deleted/, "and says so");
});

// A nearby charger is picked, checked and applied in one sheet over the page, which closes back to the page.
test("nearby chargers are picked and applied in one sheet", async () => {
  const { ctx, page } = await app.open();
  await ctx.grantPermissions(["geolocation"]);
  await ctx.setGeolocation({ latitude: 37.41, longitude: -122 });
  const list = { station_list: { stations: [{ device_id: 1, name1: "SITE", name2: "A", lat: 37.4101, lon: -122 }] } };
  await ctx.route("https://mc-*.chargepoint.com/**", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(route.request().url().includes("station/info") ? station() : list),
    }),
  );
  const row = page.locator("#nearSites .near__row");
  const sheetOpen = () => page.$eval("#priceSheet", (d) => d.matches(":modal"));

  await page.click("#nearFindBtn");
  assert.equal(await sheetOpen(), true, "the location question opens in the sheet");
  await page.click("#nearAskYes");
  await row.waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await sheetOpen(), true, "the chargers are listed in the sheet, over the page");
  await page.click("#priceSheetClose");
  assert.equal(await sheetOpen(), false, "the close button closes the sheet");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "nearFindBtn", "focus goes back to Find");

  await page.click("#nearFindBtn");
  await row.waitFor({ state: "visible", timeout: 8000 });
  await page.keyboard.press("Escape");
  assert.equal(await sheetOpen(), false, "Escape closes the sheet");

  await page.click("#nearFindBtn");
  await row.click();
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  assert.equal(await sheetOpen(), true, "the picked charger's price is checked in the same sheet");
  await page.click("#shotBackBtn");
  await row.waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await sheetOpen(), true, "the back arrow goes back to the list, still in the sheet");
  await row.click();
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  await page.keyboard.press("Escape");
  await row.waitFor({ state: "visible", timeout: 8000 });
  assert.equal(await sheetOpen(), true, "Escape or the Back gesture goes back to the list too, not out of the sheet");
  await row.click();
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  await page.click("#shotApplyBtn");
  assert.equal(await sheetOpen(), false, "Apply closes the sheet");
  assert.equal(await isShown(page, "shotUndoBtn"), true, "Undo is offered in the page, by the charger");
  const sent = await counted(page);
  for (const name of ["e-near-tapped", "e-near-listed", "e-near-applied"])
    assert.ok(sent.includes(name), `${name} is counted`);
  assert.ok(!sent.includes("e-shot-ready"), "a looked-up price isn't counted as a screenshot's");
});

// An answer from ChargePoint the app can't read raises an alarm: its unofficial API may have changed.
test("an unreadable nearby answer raises its alarm", async () => {
  const { ctx, page } = await app.open();
  await ctx.grantPermissions(["geolocation"]);
  await ctx.setGeolocation({ latitude: 37.41, longitude: -122 });
  await ctx.route("https://mc-*.chargepoint.com/**", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: "{}" }),
  );
  await page.click("#nearFindBtn");
  await page.click("#nearAskYes");
  await page.waitForFunction(() => window.counted.includes("e-chargepoint-unreadable"), null, { timeout: 8000 });
  assert.ok(!(await counted(page)).includes("e-near-listed"), "and nothing is counted as listed");
});

// Pasted price text that can be applied is counted as a read that worked.
test("pasted price text that can be applied is counted as ready", async () => {
  const { page } = await app.open();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "$0.25/kWh");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  const sent = await counted(page);
  assert.ok(sent.includes("e-shot-text"), "the pasted text is counted as read");
  assert.ok(sent.includes("e-shot-ready"), "and as ready to apply");
});

// With nothing close by, Look farther searches again wider and lists what it finds.
test("look farther finds a charger past half a mile", async () => {
  const { ctx, page } = await app.open();
  await ctx.grantPermissions(["geolocation"]);
  await ctx.setGeolocation({ latitude: 37.41, longitude: -122 });
  const far = { device_id: 1, name1: "SITE", name2: "FAR", lat: 37.425, lon: -122 };
  let searches = 0;
  await ctx.route("https://mc-*.chargepoint.com/**", (route) => {
    const map = route.request().url().includes("map_data");
    if (!map) searches += 1;
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(map ? { map_data: { summaries: [] } } : { station_list: { stations: [far] } }),
    });
  });

  await page.click("#nearFindBtn");
  await page.click("#nearAskYes");
  const button = page.locator("#nearErrorActions button", { hasText: "Look within" });
  await button.waitFor({ state: "visible", timeout: 8000 });
  assert.match(await text(page, "nearErrorText"), /within 0\.5 mi/, "the message says how far it looked");
  await button.click();
  await page.locator("#nearSites .near__row").waitFor({ state: "visible", timeout: 8000 });
  assert.equal(searches, 2, "looking farther searched again");
  assert.equal(await isShown(page, "nearFarther"), false, "a wide list offers no wider search");
});

// Time-of-day pricing uses the period the clock is in.
test("time-of-day pricing gives a verdict", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await page.click("#rateModeName-tod");
  assert.equal(await isShown(page, "touEditor"), true, "the time-of-day editor opens");
  const rows = await page.locator("#touRows .tou-rate").count();
  for (let i = 0; i < rows; i++) await fillRow(page, "#touRows .tou-rate", i, "0.10");
  assert.match(await text(page, "headline"), /Charge it/, "a cheap rate all day says Charge it");
});

// Pricing by duration uses its tiers.
test("pricing by duration gives a verdict", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await page.click("#rateModeName-dur");
  assert.equal(await isShown(page, "durEditor"), true, "the duration editor opens");
  const rows = await page.locator("#durRows .dur-rate").count();
  for (let i = 0; i < rows; i++) await fillRow(page, "#durRows .dur-rate", i, "0.80");
  assert.match(await text(page, "headline"), /Use gas/, "an expensive rate throughout says Use gas");
});

// A tax row raises the session total by its percentage.
test("a tax raises the total", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.20");
  const money = async () => Number((await text(page, "advTotal")).replace(/[^\d.]/g, ""));
  const before = await money();
  await openDetails(page, "chargerFees");
  await page.click("#taxAdd");
  await fillRow(page, "#taxRows .tax-pct", 0, "10");
  const after = await money();
  assert.ok(before > 0, "a total is shown before the tax");
  assert.ok(Math.abs(after - before * 1.1) < 0.011, `the total rises by 10% (${before} to ${after})`);
});

// A charger speed preset sets the power and shows as chosen.
test("a speed preset sets the charger power", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await openDetails(page, "speedSection");
  const level1 = page.locator('#powerPresets .preset[data-kw="1.4"]');
  await level1.click();
  assert.equal(await val(page, "powerKw"), "1.4", "the power box shows 1.4 kW");
  assert.equal(await level1.getAttribute("aria-pressed"), "true", "Level 1 shows as chosen");
  assert.match(await text(page, "speedName"), /Level 1/, "the summary names Level 1");
});

// Starting from a fuller battery adds less range.
test("the battery sliders change the range added", async () => {
  const { page } = await app.open();
  await pickCar(page, PRIUS);
  await type(page, "gasPrice", "4");
  await type(page, "yourRate", "0.20");
  await openDetails(page, "advanced");
  const before = await text(page, "advKwh");
  await page.$eval("#startPct", (el) => {
    el.value = "50";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.match(await text(page, "startPctOut"), /50/, "the slider shows 50%");
  assert.notEqual(await text(page, "advKwh"), before, "the range added changes");
});

// An info button shows and hides its note.
test("an info button toggles its note", async () => {
  const { page } = await app.open();
  await openDetails(page, "carTile");
  await page.click("#carInfoBtn");
  assert.equal(await isShown(page, "carInfoNote"), true, "the note opens");
  assert.equal(await page.getAttribute("#carInfoBtn", "aria-expanded"), "true", "the button says it is open");
  await page.click("#carInfoBtn");
  assert.equal(await isShown(page, "carInfoNote"), false, "the note closes");
});

// Primary buttons and the update toast's action stay readable in both themes.
test("action buttons reach 4.5:1 contrast in both themes", async () => {
  const { page } = await app.open();
  const ratios = await page.evaluate(() => {
    const lum = (rgb) => {
      const scale = rgb.startsWith("color(") ? 1 : 255;
      const [r, g, b] = rgb
        .replace(/^color\(srgb/, "")
        .match(/[\d.]+/g)
        .slice(0, 3)
        .map((c) => {
          const v = Number(c) / scale;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const out = {};
    for (const theme of ["dark", "light"]) {
      document.documentElement.dataset.theme = theme;
      for (const cls of ["btn btn--primary", "toast__action"]) {
        const el = document.createElement("button");
        el.className = cls;
        el.textContent = "Apply";
        document.body.append(el);
        const cs = getComputedStyle(el);
        out[`${theme} ${cls}`] = ratio(cs.color, cs.backgroundColor);
        el.remove();
      }
    }
    return out;
  });
  for (const [name, r] of Object.entries(ratios)) assert.ok(r >= 4.5, `${name} is ${r.toFixed(2)}:1`);
});

// A first visit with nothing entered decides nothing.
test("an empty page gives no verdict", async () => {
  const { page } = await app.open();
  assert.doesNotMatch(await text(page, "headline"), VERDICT, "nothing is decided before any input");
});

async function openFromGuide(page, car) {
  await page.goto(`${app.base}guides/phev-charging-cost/`);
  await page.getByRole("link", { name: car }).click();
  await page.waitForLoadState("networkidle");
}

// Tapping a car in a guide's table lands on the calculator with it picked, so one price gives the guide's answer.
test("a guide's car link opens the calculator with that car", async () => {
  const { ctx, page } = await app.fresh();
  await openFromGuide(page, "Toyota RAV4 Prime");
  assert.equal(await val(page, "carSearch"), "2025 Toyota RAV4 PHEV AWD", "the tapped car is picked");
  await type(page, "yourRate", "0.18");
  assert.match(await text(page, "headline"), /\$2\.72/, "a full charge costs what the guide says");

  await openFromGuide(page, "Jeep Wrangler");
  assert.equal(await val(page, "carSearch"), "2026 Jeep Wrangler 4dr 4xe", "a second car can be compared");
  const tab = await ctx.newPage();
  await openFromGuide(tab, "BMW X5");
  assert.equal(await val(tab, "carSearch"), "2026 BMW X5 xDrive50e", "and a third, in another tab");

  await pickCar(page, PRIUS);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await val(page, "carSearch"), PRIUS[1], "a reload keeps the car picked after the links");
  assert.equal(await page.locator(".toast").count(), 0, "a used link says nothing on a reload");
});

// Whoever already has a car keeps it, now and on the next visit, whether they saved it, only picked it, or typed it.
test("a guide's car link never replaces the visitor's own car", async () => {
  const own = {
    "a saved car": async (page) => {
      await openFromGuide(page, "Toyota Prius");
      await openDetails(page, "carTile");
      await page.click("#addCarBtn");
    },
    "a guide's car with an edited MPG": async (page) => {
      await openFromGuide(page, "Toyota Prius");
      await openDetails(page, "carTile");
      await openDetails(page, "tweak");
      await type(page, "mpg", "44");
    },
    "a guide's car picked again by hand": async (page) => {
      await openFromGuide(page, "Toyota Prius");
      await pickCar(page, ["prius phev 2025", "2025 Toyota Prius PHEV"]);
    },
    "a picked car": (page) => pickCar(page, PRIUS),
    "a car of their own": async (page) => {
      await pickCar(page, OWN_CAR);
      await type(page, "mpg", "31");
    },
    "numbers typed with no car": async (page) => {
      await openDetails(page, "tweak");
      await type(page, "mpg", "31");
    },
  };
  for (const [what, setup] of Object.entries(own)) {
    const { page } = await app.open();
    await setup(page);
    const before = [await val(page, "carSearch"), await val(page, "mpg")];
    await openFromGuide(page, "Jeep Wrangler");
    const after = async () => [await val(page, "carSearch"), await val(page, "mpg")];
    assert.deepEqual(await after(), before, `${what} is still picked after the link`);
    assert.match(await page.locator(".toast").innerText(), /^Kept/, `${what}: the visitor is told why`);
    await page.reload({ waitUntil: "networkidle" });
    assert.deepEqual(await after(), before, `${what} is still picked on the next visit`);
  }
});

// An old or mistyped link must not cost a visitor the car they had.
test("a link to a car that isn't in the list changes nothing", async () => {
  const storage = await app.visitedWith((page) => pickCar(page, PRIUS));
  const { page } = await app.fresh({ storage });
  await page.goto(`${app.base}#car=no-such-car`, { waitUntil: "networkidle" });
  assert.equal(await val(page, "carSearch"), PRIUS[1], "the car from the last visit is still picked");
});

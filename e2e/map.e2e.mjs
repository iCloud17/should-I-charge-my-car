// The charger map in a browser: it asks before sending anything, colors and
// filters chargers by whether charging beats gas for the user's car, shows a
// charger's card with directions, and remembers the filter. ChargePoint and
// the map tiles are stubbed; nothing leaves the test.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as cp from "../js/providers/chargepoint.js";
import { answerDialog, counted, isShown, text, useApp } from "./app.mjs";

const app = useApp();
const AT = { latitude: 37.3349, longitude: -121.8881 };
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4/fs3AAXIAuOZvmS8AAAAAElFTkSuQmCC",
  "base64",
);
const STORAGE = { "sicc.prefs.v1": JSON.stringify({ carId: "toyota-rav4-prime-4wd-2024", gasPrice: 4.59 }) };
// The map opens on All chargers; a test of filtering saves Worth it first, as a user's choice is kept.
const WORTH_IT = { "sicc.mapFilters.v1": JSON.stringify({ v: 1, filters: { show: "worth" } }) };

// Two chargers in one bank and one dear charger across the street.
const STATIONS = [
  { id: 11, name2: "STATION 1", lat: 37.3351, rate: 0.1 },
  { id: 12, name2: "STATION 2", lat: 37.33512, rate: 0.1 },
  { id: 20, name2: "EXPENSIVE 1", lat: 37.3365, rate: 0.6, address1: "9 Other St" },
];
const mapStation = (s) => ({
  device_id: s.id,
  lat: s.lat,
  lon: -121.8881,
  name1: "GARAGE",
  name2: s.name2,
  address1: s.address1 ?? "1 Main St",
  city: "San Jose",
  max_power: { max: 6.6 },
  display_level: "AC",
  payment_type: s.free ? "free" : "paid",
  access_restriction: "NONE",
  ...(s.blink && { network_id: 851, name1: s.blink, name2: undefined }),
});
const info = (s) => ({
  deviceId: s.id,
  name: ["GARAGE", s.name2],
  portsInfo: {
    ports: [
      {
        level: "L2",
        displayLevel: "AC",
        statusV2: "available",
        powerRange: { max: "6.6", unit: "kW" },
        connectorList: [{ displayPlugType: "J1772" }],
      },
    ],
  },
  openCloseStatus: "open",
  hostName: "Garage Owner",
  accessRestriction: "NONE",
  sharedPower: false,
  reducedPower: false,
  timeZone: "GMT-8:00",
  ...(s.blink && { name: [s.blink], network: { name: "BLINK", inNetwork: false } }),
  stationPrice: {
    currencyCode: "USD",
    priceSetBy: "Owner",
    energyFee: s.energy ?? { fixedFee: { amount: s.rate, unit: "KWH" } },
    ...(s.parking && { parkingFee: s.parking }),
  },
});

// Prices this phone saved `days` ago, or `at` a time, as priceCache.js keeps them (plain, as where the browser can't compress).
const savedPrices = (list) => {
  const c = {};
  const p = {};
  list.forEach(({ station, days, at = Date.now() - days * 864e5 }, i) => {
    const { own, shared } = cp.forCache(info(station));
    p[i.toString(36)] = shared;
    c[`chargepoint:${station.id}`] = { o: own, p: i.toString(36), t: at, e: at + 90 * 864e5, s: at };
  });
  return { "sicc.priceCache.v1": `j:${JSON.stringify({ v: 1, c, p })}` };
};

async function stubbed(ctx, stations = STATIONS) {
  const sent = { chargepoint: [], tiles: 0 };
  await ctx.grantPermissions(["geolocation"]);
  await ctx.setGeolocation(AT);
  await ctx.route("https://tile.openstreetmap.org/**", (route) => {
    sent.tiles += 1;
    return route.fulfill({ contentType: "image/png", body: TILE });
  });
  await ctx.route("https://mc-*.chargepoint.com/**", async (route) => {
    const url = route.request().url();
    sent.chargepoint.push(url);
    const id = Number(new URL(url).searchParams.get("deviceId"));
    const station = stations.find((s) => s.id === id);
    // `slow`: answers after that many ms; `fails`: answers with that error.
    if (url.includes("station/info") && station?.slow) await new Promise((r) => setTimeout(r, station.slow));
    // As ChargePoint does: partner networks' chargers only when a partner filter is on.
    const listed = stations.filter((s) => !s.blink || decodeURIComponent(url).includes('"network_flo":true'));
    const body = url.includes("station/info")
      ? info(station)
      : { [url.includes("station_list") ? "station_list" : "map_data"]: { stations: listed.map(mapStation) } };
    return route.fulfill({
      status: (url.includes("station/info") && station?.fails) || 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(body),
    });
  });
  return sent;
}
const rows = (page) => page.$$eval("#mapList .map-row", (r) => r.map((b) => b.getAttribute("aria-label")));
const settled = (page) =>
  page.waitForFunction(
    () =>
      document.querySelectorAll("#mapList .map-row").length > 0 &&
      !/Checking/.test(document.querySelector("#mapStatus").textContent),
    null,
    { timeout: 10000 },
  );

// Counts per area replace the pins below zoom 14, or 13 on a phone.
const tallied = async (page) => Boolean(await page.$(".map-cluster[class*='map-tally']"));
// Clicks a zoom button until `there` holds; a click mid-animation can be dropped, so it's repeated.
async function zoomUntil(page, button, there) {
  for (let i = 0; i < 6 && !(await there()); i += 1) {
    const moved = page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    await page.click(button);
    await moved;
  }
  assert.ok(await there(), `${button} took the map where the test needs it`);
}

// Nothing goes to the tile server or ChargePoint until the user agrees.
test("the map asks before it sends anything", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  await page.click("#mapOpenBtn");
  assert.equal(await isShown(page, "mapAsk"), true, "the map first says who it will send to");
  assert.match(await text(page, "mapAskText"), /OpenStreetMap/, "it names the map tiles' server");
  assert.match(await text(page, "mapAskText"), /ChargePoint/, "it names the price network");
  await page.click("#mapAskNo");
  assert.deepEqual([sent.tiles, sent.chargepoint.length], [0, 0], "Cancel sends nothing at all");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "mapOpenBtn", "focus goes back to the button");
});

// Worth it shows the cheap chargers, All shows the dear one too, and a charger's card gives directions.
test("the map shows the chargers worth charging at, and the rest on request", async () => {
  const { ctx, page } = await app.open({ storage: { ...STORAGE, ...WORTH_IT } });
  const sent = await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);

  const worth = await rows(page);
  assert.equal(worth.length, 2, "Worth it lists the two cheap chargers and hides the dear one");
  assert.ok(
    worth.every((r) => /worth it, \d+% cheaper than gas/.test(r)),
    "each row says why in words, not color alone",
  );
  assert.equal(
    await page.locator(".leaflet-marker-icon .map-pin").count(),
    1,
    "the two chargers side by side share one pin",
  );
  const lookups = sent.chargepoint.filter((u) => u.includes("station/info")).length;
  assert.equal(lookups, 2, "one lookup per group: the two side-by-side chargers share one");
  assert.ok(
    sent.chargepoint.some((u) => u.includes("map_data")),
    "one map search finds the chargers",
  );

  await page.click("#mapFilterBtn");
  await page.check('input[name="mapShow"][value="all"]');
  await page.click("#mapFiltersApply");
  const all = await rows(page);
  assert.equal(all.length, 3, "All shows the dear charger too");
  assert.ok(
    all.some((r) => /use gas/.test(r)),
    "the dear charger says it loses to gas",
  );

  await page.locator("#mapList .map-row").first().click();
  await page.locator("#mapDetailCard").waitFor({ state: "visible" });
  assert.match(await text(page, "mapDetailCard"), /Charge it/, "the details show the calculator's own card");
  assert.match(
    await text(page, "mapDetailFacts"),
    /1 port · J1772 · Level 2 · 6\.6 kW.*1 of 1 free now · Open.*Run by Garage Owner.*Open to everyone/s,
    "the details say what the charger is, not only its price",
  );
  assert.equal(
    await page.evaluate(() => document.querySelector("#mapDetail .sheet__body").lastElementChild.className),
    "map-detail__go",
    "the directions stay at the very bottom",
  );
  const google = await page.getAttribute("#mapGoogle", "href");
  assert.match(google, /google\.com\/maps\/dir\/\?api=1&destination=37\.335/, "Google Maps gets the charger's place");
  assert.match(
    await page.getAttribute("#mapApple", "href"),
    /maps\.apple\.com\/directions\?destination=37\.335/,
    "so does Apple Maps",
  );
});

// The filter set last time is there next time, and the agreement is not asked again.
test("the map remembers the filter and the agreement", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.click("#mapFilterBtn");
  await page.check('input[name="mapShow"][value="all"]');
  await page.click("#mapFiltersApply");
  await page.reload({ waitUntil: "networkidle" });
  await page.click("#mapOpenBtn");
  assert.equal(await isShown(page, "mapAsk"), false, "an agreement given once is not asked again");
  await settled(page);
  assert.match(await text(page, "mapFilterBtnText"), /All chargers/, "the filter is the one set last time");
  await page.click("#mapClose");
  await page.click("#mapOpenBtn");
  await page.click("#mapStopBtn");
  await page.click("#mapOpenBtn");
  assert.equal(await isShown(page, "mapAsk"), true, "after Turn off the price map, the map asks again");
});

// Changing the gas price in the calculator recolors the map the next time it opens, with no new lookups.
test("the map follows the calculator's gas price", async () => {
  const { ctx, page } = await app.open({ storage: { ...STORAGE, ...WORTH_IT } });
  const sent = await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal((await rows(page)).length, 2, "at $4.59 gas the two $0.10 chargers are worth it");
  const lookups = sent.chargepoint.filter((u) => u.includes("station/info")).length;
  await page.click("#mapClose");
  await page.fill("#gasPrice", "1.00");
  await page.dispatchEvent("#gasPrice", "input");
  await page.click("#mapOpenBtn");
  await page.waitForFunction(() => /\$1(\.00)?\/gal/.test(document.querySelector("#mapBasis").textContent));
  await page.waitForFunction(() => document.querySelectorAll("#mapList .map-row").length === 0, null, {
    timeout: 10000,
  });
  assert.match(await text(page, "mapCount"), /^0 shown/, "at $1.00 gas no charger is worth it any more");
  assert.equal(
    sent.chargepoint.filter((u) => u.includes("station/info")).length,
    lookups,
    "the prices already looked up are judged again, not fetched again",
  );
});

// Zoomed out, the chargers become one bubble that counts how many pass the filter, and a tap zooms back in.
test("zoomed out, the map counts the chargers worth it in each area", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  // One step at a time: a click during the zoom animation is dropped. A phone counts from 12.
  for (const z of [15, 14, 13, 12]) {
    await page.click(".leaflet-control-zoom-out");
    await page.waitForFunction(
      (z) =>
        document.querySelector(`.leaflet-tile[src*=".org/${z}/"]`) && !document.querySelector(".leaflet-zoom-anim"),
      z,
    );
  }
  const bubble = page.locator(".leaflet-marker-icon .map-tally--worth");
  await bubble.waitFor();
  assert.equal(await bubble.textContent(), "\u2713 2 of 3", "two of the three chargers here are worth it");
  assert.equal(await page.locator(".leaflet-marker-icon .map-pin").count(), 0, "zoomed out, no single pins");
  const marker = page.locator('.leaflet-marker-icon[data-key^="area:"]').first();
  assert.equal(
    await marker.getAttribute("aria-label"),
    "2 of 3 chargers here: Worth it, zoom in",
    "a screen reader hears the whole count, not just the numbers",
  );
  await marker.focus();
  await page.keyboard.press("Enter");
  await page.locator(".leaflet-marker-icon .map-pin").first().waitFor();
  assert.equal(await page.locator(".map-tally--worth").count(), 0, "Enter zooms in to the chargers' own pins");
  await page.waitForFunction(() => document.activeElement?.querySelector(".map-pin"));
  assert.match(
    await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
    /worth it/,
    "focus moves from the area to its best charger's pin, not lost",
  );
});

// A typed place moves the map there and searches it; the same place isn't asked twice, and an unknown one says so.
test("the map finds chargers around a place the user types", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  const asked = [];
  await ctx.route("https://places.shouldichargemycar.workers.dev/**", (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    asked.push(q);
    const found = q === "95113" ? [{ lat: 37.3352, lon: -121.8881 }] : [];
    return route.fulfill({
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(found),
    });
  });
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const searches = () => sent.chargepoint.filter((u) => u.includes("map_data")).length;
  const before = searches();

  const mapSearch = () => page.waitForRequest((r) => r.url().includes("map_data"));
  let searched = mapSearch();
  await page.fill("#mapPlace", "95113");
  await page.press("#mapPlace", "Enter");
  await searched;
  await settled(page);
  assert.equal(searches(), before + 1, "finding a place searches for chargers there");

  searched = mapSearch();
  await page.click("#mapPlaceBtn");
  await searched;
  await settled(page);
  assert.deepEqual(asked, ["95113"], "the same place is not sent to the place search twice");
  assert.equal(searches(), before + 2, "but its chargers are searched again");

  await page.fill("#mapPlace", "nowhere at all");
  await page.click("#mapPlaceBtn");
  await page.waitForFunction(() => /wasn't found/.test(document.querySelector("#mapStatus").textContent));
  assert.equal(searches(), before + 2, "an unknown place searches nothing");
});

// Greens on screen are shaded by how they compare: the cheapest darkest, the dearest palest, the text readable.
test("the map shades each green by how cheap it is next to the others", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx, [
    { id: 31, name2: "CHEAP", lat: 37.3349, rate: 0.05 },
    { id: 32, name2: "MIDDLE", lat: 37.3359, rate: 0.12 },
    { id: 33, name2: "DEAR", lat: 37.3339, rate: 0.25 },
  ]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await page.waitForFunction(() => document.querySelectorAll(".leaflet-marker-icon .map-pin").length === 3, null, {
    timeout: 10000,
  });
  await page.waitForFunction(() => !/Checking/.test(document.querySelector("#mapStatus").textContent));
  const pins = await page.$$eval(".leaflet-marker-icon:has(.map-pin)", (els) =>
    Object.fromEntries(
      els.map((el) => {
        const pin = el.querySelector(".map-pin");
        const [r, g, b] = getComputedStyle(pin).backgroundColor.match(/\d+/g).map(Number);
        return [el.dataset.key, { light: 0.2126 * r + 0.7152 * g + 0.0722 * b, text: getComputedStyle(pin).color }];
      }),
    ),
  );
  const [cheap, middle, dear] = ["31", "32", "33"].map((id) => pins[`chargepoint:${id}`]);
  assert.ok(cheap.light < middle.light && middle.light < dear.light, "darkest is the cheapest, palest the dearest");
  assert.equal(cheap.text, "rgb(255, 255, 255)", "the dark green keeps white text");
  assert.equal(dear.text, "rgb(0, 0, 0)", "the pale green turns its text black");
});

// Prices looked up once come back on the next visit without asking again, and Turn off deletes them.
test("the map keeps the prices it looked up, until turned off", async () => {
  const { ctx, page } = await app.open({ storage: { ...STORAGE, ...WORTH_IT } });
  const sent = await stubbed(ctx);
  const lookups = () => sent.chargepoint.filter((u) => u.includes("station/info")).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const first = lookups();
  await page.waitForFunction(() => localStorage.getItem("sicc.priceCache.v1"), null, { timeout: 10000 });
  await page.reload({ waitUntil: "networkidle" });
  await page.click("#mapOpenBtn");
  await settled(page);
  assert.equal(lookups(), first, "the next visit shows the saved prices without asking ChargePoint again");
  assert.equal((await rows(page)).length, 2, "and they judge the same");
  await page.click("#mapStopBtn");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("sicc.priceCache.v1")),
    null,
    "turning the map off deletes the saved prices",
  );
});

// A charger its map marks free shows as free straight away, and its price is checked last; a price saved too long ago is looked up like a new one.
test("chargers marked free are shown free at once and checked last", async () => {
  const old = { id: 44, name2: "OLD", lat: 37.335, rate: 0.1, address1: "5 Old St" };
  const { ctx, page } = await app.open({ storage: { ...STORAGE, ...savedPrices([{ station: old, days: 100 }]) } });
  const sent = await stubbed(ctx, [
    { id: 41, name2: "FREEBIE", lat: 37.3349, rate: 0, free: true },
    { id: 42, name2: "NEAR", lat: 37.3352, rate: 0.1 },
    { id: 43, name2: "FAR", lat: 37.337, rate: 0.12, address1: "9 Other St" },
    old,
  ]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const order = sent.chargepoint
    .filter((u) => u.includes("station/info"))
    .map((u) => new URL(u).searchParams.get("deviceId"));
  assert.deepEqual(
    order,
    ["44", "42", "43", "41"],
    "the run-out saved price is asked again with the unpriced, nearest first, and the one marked free last",
  );
  assert.ok(
    (await rows(page)).some((r) => /FREEBIE.*free/.test(r)),
    "and it shows as free",
  );
});

// A charger priced by its group says whose price it is; the live check asks for it alone, at most once a minute.
test("a group price says where it came from, and can be checked live once a minute", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  const asked = (id) => sent.chargepoint.filter((u) => u.includes(`station/info?deviceId=${id}`)).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal(asked(12), 0, "the second charger of the group isn't looked up");
  await page.locator("#mapList .map-row", { hasText: "STATION 2" }).click();
  await page.locator("#mapDetailSource").waitFor({ state: "visible" });
  assert.match(
    await text(page, "mapDetailSourceText"),
    /Same price as STATION 1 \(same site, plug and power\)\. STATION 1's price was checked live just now\./,
    "the sheet says whose price it shows, and how fresh",
  );
  assert.equal(asked(12), 0, "opening it asks nothing");
  await page.click("#mapLiveBtn");
  await page.waitForFunction(() => /^Live price/.test(document.querySelector("#mapDetailSourceText").textContent));
  assert.equal(asked(12), 1, "the live check asks for this charger");
  assert.equal(
    await page.getAttribute("#mapLiveBtn", "aria-disabled"),
    "true",
    "right after, the button shows it must wait",
  );
  // Forced: a test browser won't tap an aria-disabled button, though a person can, and is told why.
  await page.click("#mapLiveBtn", { force: true });
  assert.match(await text(page, "mapDetailSourceText"), /check again in a minute/, "a second check right away waits");
  assert.equal(asked(12), 1, "and sends nothing");
});

// The filter panel says what each pin means, beside the choices it filters.
test("the filter panel explains the pins", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal(await page.locator(".map-view__map .map-key").count(), 0, "the key no longer covers the map");
  await page.click("#mapFilterBtn");
  assert.match(
    await text(page, "mapKey"),
    /Worth it.*Toss-up.*Use gas.*Not checked.*No verdict.*Minus: cheaper than gas\. Plus: pricier/s,
    "it names every pin and what the signs mean",
  );
});

// The list's sort is Recommended at first, can be changed, and stays changed.
test("the list sorts by recommended first, and remembers another sort", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx, [
    { id: 51, name2: "CHEAP FAR", lat: 37.337, rate: 0.05, address1: "9 Far St" },
    { id: 52, name2: "NEAR", lat: 37.335, rate: 0.2 },
  ]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const names = async () => (await rows(page)).map((r) => (r.includes("CHEAP FAR") ? "far" : "near"));
  assert.deepEqual(await names(), ["near", "far"], "each wins on something, so both lead, nearest first");
  assert.equal(await page.inputValue("#mapSort"), "best", "Recommended is the first sort");
  await page.selectOption("#mapSort", "cheapest");
  assert.deepEqual(await names(), ["far", "near"], "Cheapest puts the cheaper one first");
  await page.reload({ waitUntil: "networkidle" });
  await page.click("#mapOpenBtn");
  await settled(page);
  assert.equal(await page.inputValue("#mapSort"), "cheapest", "the sort is remembered");
  assert.deepEqual(await names(), ["far", "near"], "and used");
});

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

// On an iPhone, once prices show, a tip says how to keep them; closed once, it's gone for good. Elsewhere it never shows.
test("iPhones get a one-time tip to keep saved prices", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE, userAgent: IPHONE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal(await isShown(page, "mapInstallTip"), true, "an iPhone is told to add the app to its Home Screen");
  assert.match(
    await text(page, "mapInstallTip"),
    /Share, then Add to Home Screen\) and use it from there/,
    "with the steps, and to use the app from there: what the browser saved doesn't move over",
  );
  await page.click("#mapInstallTipX");
  assert.equal(await isShown(page, "mapInstallTip"), false, "the X closes it");
  await page.reload({ waitUntil: "networkidle" });
  await page.click("#mapOpenBtn");
  await settled(page);
  assert.equal(await isShown(page, "mapInstallTip"), false, "and it doesn't come back");
  const other = await app.open({ storage: STORAGE, userAgent: ANDROID });
  await stubbed(other.ctx);
  await other.page.click("#mapOpenBtn");
  await other.page.click("#mapAskYes");
  await settled(other.page);
  assert.equal(await isShown(other.page, "mapInstallTip"), false, "Android phones don't need it");
});

// On Android, directions offer Google Maps and Android's own chooser of map apps, not Apple Maps.
test("Android offers other map apps instead of Apple Maps", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE, userAgent: ANDROID });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.locator("#mapList .map-row").first().click();
  await page.locator("#mapDetailCard").waitFor({ state: "visible" });
  assert.equal(await text(page, "mapApple"), "Other map apps", "the second button says it");
  assert.match(
    await page.getAttribute("#mapApple", "href"),
    /^geo:37\.335\d*,-121\.888\d*\?q=/,
    "and opens Android's map apps",
  );
});

// A charger tapped before its price arrives says where the price came from once it does.
test("the sheet says where a price came from once it arrives", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx, [{ id: 61, name2: "SLOW", lat: 37.3349, rate: 0.1, slow: 3000 }]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await page.locator("#mapList .map-row", { hasText: "SLOW" }).click();
  assert.match(
    await text(page, "mapDetailNote"),
    /Checking this charger's price/,
    "tapped while its price is on its way",
  );
  await page.waitForFunction(
    () => /^Live price, checked just now/.test(document.querySelector("#mapDetailSourceText").textContent),
    null,
    { timeout: 5000 },
  );
  assert.equal(await page.getAttribute("#mapLiveBtn", "aria-busy"), null, "and the live button stops spinning");
});

// A live check that fails waits a minute too, so a failing charger isn't asked again and again.
test("a failed live check also waits a minute", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx, [STATIONS[0], { ...STATIONS[1], fails: 500 }]);
  const asked = () => sent.chargepoint.filter((u) => u.includes("station/info?deviceId=12")).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.locator("#mapList .map-row", { hasText: "STATION 2" }).click();
  await page.locator("#mapDetailSource").waitFor({ state: "visible" });
  await page.click("#mapLiveBtn");
  await page.waitForFunction(() => /couldn't be checked/.test(document.querySelector("#mapDetailNote").textContent));
  // Forced: a test browser won't tap an aria-disabled button, though a person can, and is told why.
  await page.click("#mapLiveBtn", { force: true });
  assert.match(await text(page, "mapDetailSourceText"), /check again in a minute/, "a second try right away waits");
  assert.equal(asked(), 1, "and sends nothing");
});

// A new price for the charger a group was priced by moves the whole group, not just that charger.
test("a group follows its lead charger's new price", async () => {
  const { ctx, page } = await app.open({
    storage: { ...STORAGE, ...savedPrices([{ station: STATIONS[0], days: 1 }]) },
  });
  const now = STATIONS.slice(0, 2).map((s) => ({ ...s, rate: 0.3 }));
  const sent = await stubbed(ctx, now);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const pct = async (name) => (await rows(page)).find((r) => r.includes(name))?.match(/\d+% cheaper/)?.[0];
  assert.equal(await pct("STATION 2"), await pct("STATION 1"), "at first both show the saved price");
  const before = await pct("STATION 1");
  await page.locator("#mapList .map-row", { hasText: "STATION 1" }).click();
  await page.click("#mapLiveBtn");
  await page.waitForFunction(() => /^Live price/.test(document.querySelector("#mapDetailSourceText").textContent));
  await page.click("#mapDetailClose");
  assert.notEqual(await pct("STATION 1"), before, "the live check found a new price");
  assert.equal(await pct("STATION 2"), await pct("STATION 1"), "and the rest of its group shows it too");
  assert.equal(sent.chargepoint.filter((u) => u.includes("deviceId=12")).length, 0, "without a lookup of its own");
});

// A charger new to a later search takes its group's price, already known, without a lookup of its own.
test("a charger found later takes its group's known price", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const stations = [STATIONS[0]];
  const sent = await stubbed(ctx, stations);
  await ctx.route("https://places.shouldichargemycar.workers.dev/**", (route) =>
    route.fulfill({
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify([{ lat: AT.latitude, lon: AT.longitude }]),
    }),
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  stations.push(STATIONS[1]);
  await page.fill("#mapPlace", "here");
  await page.click("#mapPlaceBtn");
  await page.waitForFunction(() => document.querySelectorAll("#mapList .map-row").length === 2, null, {
    timeout: 5000,
  });
  assert.ok(
    (await rows(page)).every((r) => /worth it, \d+% cheaper/.test(r)),
    "the new charger shows its group's price",
  );
  assert.equal(sent.chargepoint.filter((u) => u.includes("deviceId=12")).length, 0, "without a lookup of its own");
});

// A new search while prices are still being checked leaves no charger gray: the new search checks what the old one hadn't.
test("a new search mid-check still prices every charger", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const stations = [1, 2, 3, 4, 5, 6].map((n) => ({
    id: 70 + n,
    name2: `SPOT ${n}`,
    lat: 37.3349 + n * 0.0002,
    rate: 0.1,
    address1: `${n} Spot St`,
    slow: 600,
  }));
  await stubbed(ctx, stations);
  await ctx.route("https://places.shouldichargemycar.workers.dev/**", (route) =>
    route.fulfill({
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify([{ lat: AT.latitude, lon: AT.longitude }]),
    }),
  );
  const firstLookup = page.waitForRequest((r) => r.url().includes("station/info"));
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await firstLookup;
  await page.fill("#mapPlace", "here");
  await page.click("#mapPlaceBtn");
  await page.waitForFunction(() => /Checking/.test(document.querySelector("#mapStatus").textContent));
  await settled(page);
  const labels = await rows(page);
  assert.equal(labels.length, 6, "every charger is listed");
  assert.ok(
    labels.every((r) => !/not checked/.test(r)),
    `and every one has its price: ${labels.filter((r) => /not checked/.test(r)).join("; ")}`,
  );
});

// While the map is still finding the user, its buttons work and nothing breaks, then or on the next open.
test("the map's buttons work before it knows where you are", async () => {
  const { ctx, page } = await app.open({ storage: { ...STORAGE, ...WORTH_IT } });
  await stubbed(ctx);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = () => {};
  });
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await page.waitForFunction(() => /Finding where you are/.test(document.querySelector("#mapStatus").textContent));
  assert.equal(
    await text(page, "mapFilterBtnText"),
    "Worth it",
    "the filter button names the saved filter from the start",
  );
  await page.click("#mapFilterBtn");
  await page.click("#mapFiltersApply");
  await page.selectOption("#mapSort", "closest");
  await page.click("#mapClose");
  await page.click("#mapOpenBtn");
  assert.match(await text(page, "mapStatus"), /Finding where you are/, "the next open looks for the user again");
  assert.deepEqual(errors, [], "and nothing broke");
});

// A price saved late last night was checked yesterday, not today, though under a day ago.
test("a saved price's age counts calendar days", async () => {
  const lateLastNight = new Date(2026, 11, 20, 23, 0).getTime();
  const { ctx, page } = await app.open({
    storage: { ...STORAGE, ...savedPrices([{ station: STATIONS[0], at: lateLastNight }]) },
  });
  await page.clock.setFixedTime(lateLastNight + 2 * 3600e3);
  await stubbed(ctx, STATIONS.slice(0, 1));
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.locator("#mapList .map-row", { hasText: "STATION 1" }).click();
  await page.locator("#mapDetailSource").waitFor({ state: "visible" });
  assert.match(
    await text(page, "mapDetailSourceText"),
    /checked Dec 20 \(1 day ago\)/,
    "it says yesterday's date, a day ago",
  );
});

// When another charger of the group was checked on its own at the old price, the lead's new price doesn't spread: the group splits.
test("a lead's new price doesn't spread past a charger checked on its own", async () => {
  const third = { id: 13, name2: "STATION 3", lat: 37.33514, rate: 0.1 };
  const { ctx, page } = await app.open({
    storage: {
      ...STORAGE,
      ...savedPrices([
        { station: STATIONS[0], days: 1 },
        { station: STATIONS[1], days: 1 },
      ]),
    },
  });
  await stubbed(ctx, [{ ...STATIONS[0], rate: 0.8 }, STATIONS[1], third]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.locator("#mapList .map-row", { hasText: "STATION 1" }).click();
  await page.click("#mapLiveBtn");
  await page.waitForFunction(() => /^Live price/.test(document.querySelector("#mapDetailSourceText").textContent));
  await page.click("#mapDetailClose");
  const row = (await rows(page)).find((r) => r.includes("STATION 3"));
  assert.match(row, /price not checked yet/, "the third charger doesn't take a price the group no longer agrees on");
});

// A weekend parking fee: on a Saturday the sheet says once why there's no verdict; on a Monday it's left out, and said.
test("a weekend-only fee gives no verdict on a Saturday and is left out on a Monday", async () => {
  const parking = {
    durationBasedTouFee: {
      touFeeList: ["sat", "sun"].map((day) => ({ day, startTime: 0, endTime: 0, fee: { amount: 3, unit: "HOUR" } })),
      duration: 10800,
    },
  };
  const sheetAt = async (when) => {
    const { ctx, page } = await app.open({ storage: STORAGE });
    await page.clock.setFixedTime(when);
    await stubbed(ctx, [{ ...STATIONS[0], parking }]);
    await page.click("#mapOpenBtn");
    await page.click("#mapAskYes");
    await page.waitForFunction(
      () =>
        /shown/.test(document.querySelector("#mapCount").textContent) &&
        !/Checking|Finding/.test(document.querySelector("#mapStatus").textContent),
    );
    await page.locator("#mapList .map-row").first().click();
    await page.locator("#mapDetailCard").waitFor({ state: "visible" });
    return page;
  };
  const saturday = await sheetAt(new Date("2026-12-26T12:00:00-08:00"));
  assert.match(await text(saturday, "mapDetailCard"), /^Subtotal/, "on a Saturday the card is a subtotal");
  assert.doesNotMatch(await text(saturday, "mapDetailNote"), /Subtotal/, "said once, not again below it");
  assert.match(
    await text(saturday, "mapDetailCard"),
    /The map can't tell if it applies, so it gives no verdict\. Check the charger's screen\./,
    "in words the map can act on",
  );
  const monday = await sheetAt(new Date("2026-12-21T15:46:00-08:00"));
  assert.match(await text(monday, "mapDetailCard"), /Charge it/, "on a Monday afternoon it gets a verdict");
  assert.match(
    await text(monday, "mapDetailNote"),
    /Parking \(\$3\.00\/hr Sat, Sun; ChargePoint also lists a 3 hr period\) doesn't apply to a charge starting now\./,
    "and says the weekend fee was left out",
  );
});

// The map opens on every charger; while a filter hides some, the button turns green and a chip for each filter takes it off.
test("the map opens on every charger and shows which filters hide some", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  const searches = () => sent.chargepoint.filter((u) => u.includes("map_data")).length;
  const greenButton = () => page.$eval("#mapFilterBtn", (b) => b.classList.contains("map-filter--on"));
  const chips = () => page.$$eval("#mapChipsList .map-chip", (c) => c.map((b) => b.getAttribute("aria-label")));
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal((await rows(page)).length, 3, "a first look lists every charger, the dear one too");
  assert.equal(await greenButton(), false, "nothing is filtered, so the button stays plain");
  assert.equal(await isShown(page, "mapChips"), false, "and no chips show");

  await page.click("#mapFilterBtn");
  await page.check('input[name="mapShow"][value="worth"]');
  await page.check("#mapAvailable");
  await page.click("#mapFiltersApply");
  await settled(page);
  assert.equal(await greenButton(), true, "with filters on, the button turns green");
  assert.deepEqual(
    await chips(),
    ["Remove filter: Worth it", "Remove filter: Available now"],
    "each filter on is a chip that says what it does",
  );

  const before = searches();
  await page.click('#mapChipsList .map-chip[aria-label="Remove filter: Available now"]');
  await settled(page);
  assert.equal(searches(), before + 1, "taking off Available now asks the network again, as it filters there");
  assert.deepEqual(await chips(), ["Remove filter: Worth it"], "only that filter goes");
  assert.equal((await rows(page)).length, 2, "Worth it still hides the dear charger");

  await page.click("#mapChipsList .map-chip");
  assert.equal((await rows(page)).length, 3, "taking off the last filter shows every charger again");
  assert.equal(await greenButton(), false, "the button turns plain again");
  assert.equal(await isShown(page, "mapChips"), false, "the chips go");
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "mapFilterBtn",
    "focus moves to the filter button",
  );
});

// Other networks' chargers sit beside ChargePoint's, named, with a verdict only for a price that held up.
test("other networks' chargers are on the map until switched off", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const hourly = { fixedFee: { amount: 2.5, unit: "HOUR" } };
  const sent = await stubbed(ctx, [
    STATIONS[0],
    { id: 31, blink: "BAE600001-1 The James", lat: 37.33505, rate: 0.12 },
    { id: 32, blink: "BAE600002-1 Plaza", lat: 37.3365, energy: hourly, address1: "9 Other St" },
  ]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.match(
    sent.chargepoint.find((u) => u.includes("station/info")),
    /deviceId=11$/,
    "ChargePoint's own is looked up first, though a Blink one is nearer",
  );
  const listed = await rows(page);
  assert.ok(
    listed.some((r) => /^GARAGE STATION 1, ChargePoint, worth it/.test(r)),
    "each row names its network",
  );
  assert.ok(
    listed.some((r) => /^The James, Blink, worth it/.test(r)),
    "a price per kWh gets a verdict, by site name",
  );
  assert.ok(
    listed.some((r) => /^Plaza, Blink, no verdict/.test(r)),
    "a price by the hour doesn't",
  );

  await page.click('#mapList .map-row[data-key="chargepoint:31"]');
  assert.match(
    await text(page, "mapDetailWhere"),
    /^Blink · BAE600001-1 · /,
    "the card leads with the network and the code on the charger",
  );
  assert.match(
    await text(page, "mapDetailNote"),
    /price in the ChargePoint app; Blink's own app/,
    "and says whose price",
  );
  assert.match(
    await text(page, "mapDetailMatesHead"),
    /^2 chargers here · Blink, ChargePoint$/,
    "a shared pin names both",
  );
  await page.click("#mapDetailClose");
  await page.click('#mapList .map-row[data-key="chargepoint:32"]');
  assert.match(await text(page, "mapDetailNote"), /^Listed: \$2\.50\/hr\. .*no verdict/, "what it lists is still said");
  await page.click("#mapDetailClose");

  await page.click("#mapFilterBtn");
  assert.equal(await page.isChecked("#mapOthers"), true, "on at first");
  await page.uncheck("#mapOthers");
  assert.equal(await text(page, "mapFiltersApply"), "Show 1 charger", "the button counts without them");
  await page.click("#mapFiltersApply");
  await settled(page);
  assert.equal((await rows(page)).length, 1, "off leaves ChargePoint's own");
  await page.click("#mapFilterBtn");
  await page.check("#mapOthers");
  assert.equal(await text(page, "mapFiltersApply"), "Show chargers", "no count for chargers not loaded");
  await page.keyboard.press("Escape");
  assert.ok(
    !sent.chargepoint
      .filter((u) => u.includes("map_data"))
      .at(-1)
      .includes("network_flo"),
    "asked as before",
  );
  await page.click(`#mapChipsList .map-chip[aria-label="Remove filter: ChargePoint's own"]`);
  await settled(page);
  assert.equal((await rows(page)).length, 3, "its chip brings them back");
});

// One switch in the code takes other networks out, and the panel's switch with them.
test("with other networks off in the code, the map is ChargePoint's alone", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await ctx.route("**/js/providers/chargepoint.js", async (route) => {
    const body = await (await route.fetch()).text();
    return route.fulfill({ contentType: "text/javascript", body: body.replace("others: true }", "others: false }") });
  });
  await page.reload();
  const sent = await stubbed(ctx, [STATIONS[0], { id: 31, blink: "BAE600001-1 The James", lat: 37.33505, rate: 0.12 }]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal((await rows(page)).length, 1);
  assert.ok(!sent.chargepoint.some((u) => u.includes("network_flo")), "they aren't asked for");
  await page.click("#mapFilterBtn");
  assert.equal(await page.isVisible("#mapOthers"), false, "and the panel has no switch for them");
});

// In the nearby list they sit beside ChargePoint's, by the code on the post, with the same words on their price.
test("Find nearby price lists other networks' chargers too", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx, [STATIONS[0], { id: 31, blink: "BAE600001-1 431512 The James", lat: 37.33505, rate: 0.12 }]);
  await page.click("#nearFindBtn");
  await page.click("#nearAskYes");
  const row = page.locator("#nearSites .near__row", { hasText: "BAE600001-1" });
  await row.waitFor({ state: "visible", timeout: 8000 });
  assert.match(await row.getAttribute("aria-label"), /^BAE600001-1, .* · Blink$/, "its network is on the row");
  assert.equal(
    await page.locator("#nearSites .near__row", { hasText: "ChargePoint" }).count(),
    1,
    "as on ChargePoint's",
  );
  await row.click();
  await page.locator("#shotApplyBtn:enabled").waitFor({ timeout: 8000 });
  const sheet = await page.innerText("#priceSheet");
  assert.match(sheet, /The James · BAE600001-1, from ChargePoint/, "named by its site, then its code");
  assert.match(sheet, /price in the ChargePoint app; Blink's own app may differ/, "and says whose price it is");
});

// Pins that aren't worth it are pale tints on the light map and dim on the dark one, so they never outshine the greens.
test("quieter pins follow the theme; greens stay solid", async () => {
  const colors = async (themeMode) => {
    const prefs = { carId: "toyota-rav4-prime-4wd-2024", gasPrice: 4.59, themeMode };
    const { ctx, page } = await app.open({ storage: { "sicc.prefs.v1": JSON.stringify(prefs) } });
    await stubbed(ctx, [...STATIONS, { id: 21, name2: "DEAREST", lat: 37.3335, rate: 1.2, address1: "7 Far St" }]);
    await page.click("#mapOpenBtn");
    await page.click("#mapAskYes");
    await settled(page);
    return page.evaluate(() => {
      const lum = (css) => {
        const [r, g, b] = css.match(/\d+/g).map((n) => {
          const c = Number(n) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const of = (sel) => {
        const s = getComputedStyle(document.querySelector(sel));
        const [r, g] = s.backgroundColor.match(/\d+/g).map(Number);
        return { fill: lum(s.backgroundColor), text: lum(s.color), redness: r - g };
      };
      return {
        halo: getComputedStyle(document.querySelector('[data-key="chargepoint:20"] .map-pin')).boxShadow,
        red: of('[data-key="chargepoint:20"] .map-pin'),
        dearest: of('[data-key="chargepoint:21"] .map-pin'),
        green: of(".leaflet-marker-icon .map-pin--worth"),
        keyTossUp: of("#mapKey .map-pin--close"),
      };
    });
  };
  const light = await colors("light");
  assert.ok(light.red.fill > 0.4 && light.red.text < 0.05, "on the light map a red pin is a pale tint with dark text");
  assert.ok(light.dearest.fill < light.red.fill, "the pricier red is a deeper tint");
  assert.ok(
    light.halo.includes("rgb(255, 255, 255)") && light.halo.includes("rgb(31, 41, 55)"),
    "a white and a dark line around it: one always stands out from the map",
  );
  assert.ok(light.keyTossUp.fill > 0.7, "and the key's toss-up is the pale middle");
  const dark = await colors("dark");
  assert.ok(
    dark.red.fill < 0.05 && dark.red.text > 0.5,
    "on the dark map it's dim with light text, so it doesn't glow",
  );
  assert.ok(dark.dearest.redness > dark.red.redness, "the pricier one still deepens there, by its own shade");
  assert.ok(dark.keyTossUp.fill < 0.05, "and so is the key's toss-up");
  assert.equal(dark.green.fill, light.green.fill, "a green pin is the same solid green in both");
  assert.ok(dark.green.fill > dark.red.fill, "and stands out more than a red one on the dark map");
});

// A toss-up leans by its own saving against gas: one alone a little cheaper than gas is tinted toward green.
test("a lone toss-up a little cheaper than gas leans green", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx, [{ id: 31, name2: "NEAR EVEN", lat: 37.3349, rate: 0.325 }]);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const pin = await page.$eval(".leaflet-marker-icon .map-pin", (el) => ({
    text: el.textContent,
    rgb: getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number),
  }));
  assert.match(pin.text, /≈ −\d%/, "the charger is a toss-up, a little cheaper than gas");
  assert.ok(pin.rgb[1] > pin.rgb[0], `its tint leans green, not cream or peach: rgb(${pin.rgb})`);
});

// A verdict that depends on the time is judged again as time passes, with nothing sent: a weekend fee comes into play late on Friday.
test("verdicts follow the clock while the map stays open", async () => {
  const parking = {
    durationBasedTouFee: {
      touFeeList: ["sat", "sun"].map((day) => ({ day, startTime: 0, endTime: 0, fee: { amount: 3, unit: "HOUR" } })),
      duration: 10800,
    },
  };
  const { ctx, page } = await app.open({ storage: STORAGE });
  await page.clock.setFixedTime(new Date("2026-12-25T18:00:00-08:00"));
  const sent = await stubbed(ctx, [{ ...STATIONS[0], parking }]);
  const lookups = () => sent.chargepoint.filter((u) => u.includes("station/info")).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.match((await rows(page))[0], /worth it/, "Friday 6 PM: the charge ends well before the weekend fee");
  const asked = lookups();

  await page.clock.setFixedTime(new Date("2026-12-25T23:30:00-08:00"));
  await page.locator("#mapList .map-row").first().click();
  await page.locator("#mapDetailCard").waitFor({ state: "visible" });
  assert.match(await text(page, "mapDetailCard"), /^Subtotal/, "at 11:30 PM the sheet no longer gives a verdict");
  assert.doesNotMatch(await text(page, "mapDetailNote"), /doesn't apply/, "nor says the fee doesn't apply");
  await page.click("#mapDetailClose");
  assert.match((await rows(page))[0], /no verdict/, "and the list follows");

  await page.clock.setFixedTime(new Date("2026-12-28T18:00:00-08:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  assert.match((await rows(page))[0], /worth it/, "back on screen on Monday evening, it's worth it again");
  assert.equal(lookups(), asked, "all from the price already looked up: nothing more is sent");
});

// A search that fails after a filter change leaves no chargers from before on the list or the map.
test("a failed search after a filter change shows no old chargers", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await ctx.route(/map_data/, (route) =>
    route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }),
  );
  await page.click("#mapFilterBtn");
  await page.check("#mapAvailable");
  await page.click("#mapFiltersApply");
  await page.waitForFunction(() => /couldn't be found|busy/.test(document.querySelector("#mapStatus").textContent));
  assert.equal((await rows(page)).length, 0, "the list from before the filter is gone");
  assert.equal(await page.locator(".leaflet-marker-icon .map-pin").count(), 0, "and so are its pins");
});

// Reset everything deletes the map's saved filter and sort, and the map stops showing them at once.
test("Reset everything clears the map's filter and sort", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.click("#mapFilterBtn");
  await page.check('input[name="mapShow"][value="worth"]');
  await page.click("#mapFiltersApply");
  await page.selectOption("#mapSort", "cheapest");
  await page.click("#mapClose");
  await page.click("#resetBtn");
  await answerDialog(page, "resetYes");
  assert.equal(
    await page.$eval("#mapFilterBtn", (b) => b.classList.contains("map-filter--on")),
    false,
    "no filter is shown as on",
  );
  assert.equal(await isShown(page, "mapChips"), false, "no chip is left");
  assert.equal(await page.inputValue("#mapSort"), "best", "the sort is back to Recommended");
});

// A time-of-day price saved in winter is read on the charger's summer clock once the clocks have moved forward.
test("a time-of-day price saved in winter follows the clocks forward", async () => {
  const energy = {
    touFeeList: [
      { day: "alldays", startTime: 0, endTime: 0, fee: { amount: 0.1, unit: "KWH" } },
      { day: "alldays", startTime: 15 * 3600, endTime: 21 * 3600, fee: { amount: 0.6, unit: "KWH" } },
    ],
  };
  const station = { ...STATIONS[0], energy };
  const { ctx, page } = await app.open({
    storage: { ...STORAGE, ...savedPrices([{ station, at: Date.parse("2027-02-01T12:00:00-08:00") }]) },
    timezoneId: "America/Los_Angeles",
  });
  await page.clock.setFixedTime(new Date("2027-04-01T21:30:00-07:00"));
  const sent = await stubbed(ctx, [station]);
  // A half-hour top-up, so an hour off puts it all in the peak.
  await page.$eval("#startPct", (el) => {
    el.value = "90";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.match(
    (await rows(page))[0],
    /worth it/,
    "9:30 PM is past the 9 PM peak, though the price was saved in winter",
  );
  assert.equal(
    sent.chargepoint.filter((u) => u.includes("station/info")).length,
    0,
    "the verdict came from the saved price: nothing was looked up",
  );
});

// Zoomed out, the map checks no prices and says so on the map; its button zooms in and checks them.
test("zoomed out, the map offers to zoom in to check prices", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const list = [...STATIONS];
  const sent = await stubbed(ctx, list);
  const lookups = () => sent.chargepoint.filter((u) => u.includes("station/info")).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const before = lookups();
  list.push({ id: 40, name2: "NEW 1", lat: 37.3345, rate: 0.1, address1: "5 New St" });
  await zoomUntil(page, ".leaflet-control-zoom-out", () => tallied(page));
  assert.equal(await text(page, "mapSearchBtn"), "Zoom in to check prices", "the map says why there are no prices");
  assert.equal(await isShown(page, "mapMoreBtn"), false, "and offers no Check more prices");
  assert.equal(lookups(), before, "zoomed out, nothing is looked up");

  const priced = page.waitForResponse((r) => r.url().includes("station/info?deviceId=40"), { timeout: 10000 });
  await page.click("#mapSearchBtn");
  await priced;
  assert.equal(await tallied(page), false, "one tap zooms in to the chargers' own pins");
  assert.equal(await isShown(page, "mapSearchBtn"), false, "and searches there");
  assert.ok((await counted(page)).includes("e-map-zoom-in"), "the tap is counted");
});

// A phone's narrow map checks prices one zoom step further out than a laptop's, over about as much ground.
test("a phone checks prices one zoom step further out than a laptop", async () => {
  for (const [width, counts] of [
    [420, 12],
    [1200, 13],
  ]) {
    const { ctx, page } = await app.open({ storage: STORAGE });
    await page.setViewportSize({ width, height: 900 });
    await stubbed(ctx);
    await page.click("#mapOpenBtn");
    await page.click("#mapAskYes");
    await settled(page);
    // One step at a time, each waited out: a click during the zoom animation is dropped.
    let z = 16;
    while (!(await tallied(page)) && z > 10) {
      z -= 1;
      await page.click(".leaflet-control-zoom-out");
      await page.waitForFunction(
        (z) =>
          document.querySelector(`.leaflet-tile[src*=".org/${z}/"]`) && !document.querySelector(".leaflet-zoom-anim"),
        z,
      );
    }
    assert.equal(z, counts, `a ${width} px wide page shows counts, not prices, from zoom ${counts}`);
  }
});

// ChargePoint saying it's busy raises an alarm: the map may be asking too fast.
test("a busy ChargePoint raises its alarm", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await ctx.route(/map_data/, (route) =>
    route.fulfill({ status: 429, headers: { "access-control-allow-origin": "*" } }),
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await page.waitForFunction(() => /busy/.test(document.querySelector("#mapStatus").textContent));
  assert.ok((await counted(page)).includes("e-chargepoint-busy"), "the busy answer is counted");
});

// The charger whose card you open stays marked on the clear map, named, until you tap the map itself.
test("the charger you open stays marked on the map", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const chosen = page.locator(".leaflet-marker-icon .map-pin--chosen");
  assert.equal(await chosen.count(), 0, "nothing is marked before a charger is opened");
  await page.click('#mapList .map-row[data-key="chargepoint:20"]');
  await page.locator("#mapDetail[open]").waitFor();
  assert.equal(await chosen.count(), 1, "the opened charger's pin is marked");
  assert.equal(
    await chosen.locator(".map-pin__name").innerText(),
    "GARAGE\nChargePoint",
    "and named, with its network",
  );
  assert.match(
    await page.getAttribute('.leaflet-marker-icon[data-key="chargepoint:20"]', "aria-label"),
    /selected/,
    "a screen reader hears which one is chosen",
  );
  assert.equal(
    await page.$eval("#mapDetail", (d) => getComputedStyle(d, "::backdrop").backgroundColor),
    "rgba(0, 0, 0, 0)",
    "the map around the card isn't dimmed",
  );
  const box = await page.locator("#mapBox").boundingBox();
  await page.mouse.click(box.x + 20, box.y + 20);
  await page.locator("#mapDetail[open]").waitFor({ state: "detached" });
  assert.equal(await chosen.count(), 1, "a tap beside the card closes it and the pin stays marked");
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await page.waitForFunction(() => !document.querySelector(".map-pin--chosen"));
});

// On a phone the list is a sheet over the map: low, half or whole, by a tap on its grip or a drag.
test("on a phone the list is a sheet a tap or a drag moves", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const at = () =>
    page.evaluate(() => {
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      return {
        stop: document.querySelector("#mapBody").dataset.sheet,
        says: document.querySelector("#mapSheetBtn").getAttribute("aria-label"),
        top: box("#mapSheet").top,
        body: box("#mapBody").height,
        row: box("#mapList .map-row").bottom,
        zoom: box(".leaflet-control-zoom-out").bottom,
      };
    });
  // Each height eases in, so it's read once it has settled.
  const settle = (stop) =>
    page.waitForFunction((stop) => {
      const sheet = document.querySelector("#mapSheet");
      return (
        document.querySelector("#mapBody").dataset.sheet === stop && `${sheet.offsetHeight}px` === sheet.style.height
      );
    }, stop);
  let now = await at();
  assert.equal(now.stop, "low", "it opens low, so the map comes first");
  assert.ok(
    now.row <= now.body && now.body - now.top < now.body / 2,
    "low, it shows the first charger and little more",
  );
  assert.ok(now.zoom <= now.top, "the zoom buttons sit above it");
  assert.equal(now.says, "Show more of the list", "its grip says what a tap does");
  await page.click("#mapSheetBtn");
  await settle("half");
  now = await at();
  assert.ok(Math.abs(now.body - now.top - now.body / 2) <= 2, "a tap raises it to half the map");
  await page.click("#mapSheetBtn");
  await settle("full");
  assert.equal((await at()).says, "Show the map", "a second tap shows the whole list");
  await page.click("#mapSheetBtn");
  await settle("low");
  assert.ok((await counted(page)).includes("e-map-list-opened"), "pulling the list up is counted");

  const grip = await page.locator("#mapSheetBtn").boundingBox();
  const drag = async (dy) => {
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 5; i += 1)
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + (dy * i) / 5);
    await page.mouse.up();
  };
  await drag(-120);
  await settle("half");
  const half = await page.locator("#mapSheetBtn").boundingBox();
  await page.mouse.move(half.x + half.width / 2, half.y + half.height / 2);
  await page.mouse.down();
  await page.mouse.move(half.x + half.width / 2, half.y + 300, { steps: 5 });
  await page.mouse.up();
  await settle("low");

  await page.setViewportSize({ width: 1200, height: 800 });
  assert.equal(await page.isVisible("#mapSheetBtn"), false, "on a laptop there's no sheet to move");
  const side = await page.evaluate(() => [
    document.querySelector("#mapList").getBoundingClientRect().right,
    document.querySelector("#mapBox").getBoundingClientRect().left,
  ]);
  assert.ok(side[0] <= side[1], "the list sits beside the map");
});

// A blue dot marks where the phone is; Show where I am brings the map back there and searches, and stays put if the phone can't say.
test("the map shows where you are and brings you back", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  const searches = () => sent.chargepoint.filter((u) => u.includes("map_data")).length;
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal(await page.locator(".map-you").count(), 1, "a blue dot marks where the phone is");
  for (const button of [".leaflet-control-zoom-in", "#mapLocateBtn"]) {
    const { width, height } = await page.locator(button).boundingBox();
    assert.deepEqual([width, height], [44, 44], `${button} is a 44 px touch target`);
  }

  const box = await page.locator("#mapBox").boundingBox();
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x - 150, middle.y - 150, { steps: 5 });
  await page.mouse.up();
  await page.locator("#mapSearchBtn").waitFor({ state: "visible" });
  const before = searches();
  const searched = page.waitForResponse((r) => r.url().includes("map_data"));
  await page.click("#mapLocateBtn");
  await searched;
  assert.equal(searches(), before + 1, "Show where I am searches around you again");
  const dot = await page.locator(".map-you").boundingBox();
  assert.ok(
    Math.abs(dot.x + dot.width / 2 - middle.x) < 3 && Math.abs(dot.y + dot.height / 2 - middle.y) < 3,
    "with you in the middle of the map",
  );

  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (_found, failed) => failed({ code: 1 });
  });
  await page.click("#mapLocateBtn");
  await page.waitForFunction(() => /didn't come through/.test(document.querySelector("#mapStatus").textContent));
  assert.ok((await rows(page)).length > 0, "a location that doesn't come through leaves the map where it was");

  await page.click("#mapStopBtn");
  assert.equal(await page.locator(".map-you").count(), 0, "Turn off the price map leaves no dot behind");
});

// Show where I am asks again, without reading the location, once the map was turned off in another tab.
test("Show where I am asks first if the map was turned off elsewhere", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.evaluate(() => {
    window.located = 0;
    const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = (...args) => {
      window.located += 1;
      real(...args);
    };
    localStorage.removeItem("sicc.mapConsent.v1");
  });
  await page.click("#mapLocateBtn");
  assert.equal(await isShown(page, "mapAsk"), true, "the map asks again");
  assert.equal(await page.evaluate(() => window.located), 0, "before reading where the phone is");
});

// A location that arrives after the map was turned off elsewhere moves nothing: no map pictures are fetched around it.
test("a location that arrives after the map was turned off elsewhere isn't used", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (found) => {
      window.answer = () => found({ coords: { latitude: 37.45, longitude: -122.15 } });
    };
  });
  await page.click("#mapLocateBtn");
  await page.evaluate(() => {
    localStorage.removeItem("sicc.mapConsent.v1");
    window.answer();
  });
  const tiles = sent.tiles;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 800)));
  assert.equal(await isShown(page, "mapAsk"), true, "the map asks again");
  assert.equal(sent.tiles, tiles, "and fetches no map pictures around the new spot");
});

// Zooming out while prices are being checked stops the ones not yet sent; they wait for a search closer in.
test("zooming out mid-check sends no more lookups", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  const list = Array.from({ length: 8 }, (_, i) => ({
    id: 50 + i,
    name2: `SLOW ${i}`,
    lat: 37.3349 + i * 0.0003,
    rate: 0.1,
    address1: `${i} Slow St`,
    slow: 6000,
  }));
  const sent = await stubbed(ctx, list);
  const lookups = () => sent.chargepoint.filter((u) => u.includes("station/info")).length;
  const first = page.waitForRequest((r) => r.url().includes("station/info"));
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await first;
  // Zoomed out well before the first four answer.
  await zoomUntil(page, ".leaflet-control-zoom-out", () => tallied(page));
  await page.waitForFunction(() => !/Checking/.test(document.querySelector("#mapStatus").textContent), null, {
    timeout: 20000,
  });
  assert.ok(lookups() <= 4, `only those already under way finish (${lookups()} of ${list.length} sent)`);
  assert.match(await text(page, "mapStatus"), /Zoom in to check prices/, "and the map says why the rest wait");
});

// The map counts that it was tapped, started, showed a price and gave directions; nothing about a place.
test("the map counts its use, never a place", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await page.click("#mapOpenBtn");
  await page.click("#mapAskNo");
  assert.deepEqual(
    (await counted(page)).filter((p) => p.startsWith("e-map")),
    ["e-map-tapped"],
    "the tap is counted before agreeing, and a No starts nothing",
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  await page.locator("#mapList .map-row").first().click();
  await page.$eval("#mapGoogle", (a) => a.addEventListener("click", (e) => e.preventDefault()));
  await page.click("#mapGoogle");
  const sent = await counted(page);
  for (const name of ["e-map-started", "e-map-priced", "e-map-directions"])
    assert.ok(sent.includes(name), `${name} is counted`);
  assert.deepEqual(
    sent.filter((p) => /\d/.test(p)),
    [],
    "no count carries a number, so no place, charger or price",
  );
});

// An answer from ChargePoint the app can't read raises an alarm: its unofficial map API may have changed.
test("an unreadable map answer raises its alarm", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await ctx.route(/map_data/, (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: "{}" }),
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await page.waitForFunction(() => /couldn't be found/.test(document.querySelector("#mapStatus").textContent));
  assert.ok((await counted(page)).includes("e-chargepoint-unreadable"), "the unreadable answer is counted");
});

// map-prod/get's answer: v2's chargers with names and address nested, and each one's starting price.
const olderMap = (stations) => ({
  map_data: {
    summaries: stations.map((s) => {
      const { name1, name2, address1, city, ...rest } = mapStation(s);
      return {
        ...rest,
        station_name: [name1, name2],
        address: { address1, city },
        pricing: s.pricing ?? "pricing_detail",
        currency_iso_code: "USD",
      };
    }),
  },
});

// A starting price that beats gas is checked first; one already pricier than gas shows so and waits for a tap.
test("the map checks first where the starting price beats gas, and a dear one only when tapped", async () => {
  const stations = [
    { id: 31, name2: "UNKNOWN 1", lat: 37.3349, rate: 0.2, address1: "1 Near St" },
    { id: 32, name2: "CHEAP 1", lat: 37.3356, rate: 0.1, address1: "2 Mid St", pricing: "0.10000/kwh" },
    { id: 33, name2: "DEAR 1", lat: 37.3352, rate: 0.9, address1: "3 Dear St", pricing: "0.90000/kwh" },
  ];
  const { ctx, page } = await app.open({ storage: STORAGE });
  const sent = await stubbed(ctx, stations);
  await ctx.route(/map_data/, (route) =>
    route.fulfill({
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(olderMap(stations)),
    }),
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  const looked = () =>
    sent.chargepoint.filter((u) => u.includes("station/info")).map((u) => new URL(u).searchParams.get("deviceId"));
  assert.deepEqual(looked(), ["32", "31"], "the one whose starting price beats gas goes before a nearer unknown one");
  assert.ok(
    (await rows(page)).some((r) => /DEAR 1.*use gas, \d+% pricier than gas/.test(r)),
    "the dear one already says it loses to gas, from its starting price",
  );
  const tapped = page.waitForRequest((r) => r.url().includes("deviceId=33"));
  await page.locator("#mapList .map-row", { hasText: "DEAR 1" }).click();
  await tapped;
  assert.deepEqual(looked(), ["32", "31", "33"], "tapping it checks its full price");
});

// If the older map path breaks, v2 still fills the map, and the alarm counts it.
test("the map fills from v2 when the older path breaks, and counts it", async () => {
  const { ctx, page } = await app.open({ storage: STORAGE });
  await stubbed(ctx);
  await ctx.route(/map-prod\/get\?/, (route) =>
    route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "gone" }),
  );
  await page.click("#mapOpenBtn");
  await page.click("#mapAskYes");
  await settled(page);
  assert.equal((await rows(page)).length, 3, "every charger is still listed");
  assert.ok((await counted(page)).includes("e-chargepoint-legacy-failed"), "and the fall back is counted");
});

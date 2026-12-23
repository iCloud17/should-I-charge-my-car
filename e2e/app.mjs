// Shared setup for the browser tests: serves the repo on a free local port and
// opens the app in headless Chromium, one fresh browser context per page load.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { after, afterEach, before } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

export const VERDICT = /Use gas|Charge it|Toss-up/;
export const PRIUS = ["prius prime 2024", "2024 Toyota Prius Prime"];
export const OWN_CAR = ["my own", "My own car"];

// Registers the server, browser and per-test cleanup hooks for the calling file.
export function useApp() {
  const app = { base: "", contexts: [] };
  let server;
  let browser;

  before(async () => {
    server = createServer(async (req, res) => {
      const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
      const file = join(ROOT, path.endsWith("/") ? `${path}index.html` : path);
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    app.base = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch();
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  // Every test also fails on an uncaught error in any page it opened.
  afterEach(async () => {
    const opened = app.contexts.splice(0);
    for (const { ctx } of opened) await ctx.close();
    assert.deepEqual(
      opened.flatMap((o) => o.errors),
      [],
      "the page threw no uncaught errors",
    );
  });

  // A new browser context with no service worker and no analytics. The car list
  // can fail or be held back until release(), and localStorage can be carried
  // over from another visit; `userAgent` poses as a phone, `timezoneId` sets its clock's place.
  app.fresh = async ({ list = "ok", storage = null, userAgent, timezoneId } = {}) => {
    const ctx = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 420, height: 900 },
      ...(userAgent ? { userAgent } : {}),
      ...(timezoneId ? { timezoneId } : {}),
    });
    const errors = [];
    app.contexts.push({ ctx, errors });
    if (storage) {
      await ctx.addInitScript((s) => {
        if (sessionStorage.getItem("seeded")) return;
        for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
        sessionStorage.setItem("seeded", "1");
      }, storage);
    }
    let release = () => {};
    const held = new Promise((done) => {
      release = done;
    });
    await ctx.route("**/data/phevs.json*", async (route) => {
      if (list === "fail") return route.fulfill({ status: 404, body: "" });
      if (list === "held") await held;
      return route.continue();
    });
    await ctx.route("**/goatcounter*/**", (route) => route.abort());
    // GoatCounter's own script (//gc.zgo.at/count.js) replaces goatcounter.count,
    // so it would swap out the recording one below wherever it can load (CI).
    await ctx.route(/\/\/gc\.zgo\.at\//, (route) => route.abort());
    // A GoatCounter that keeps what it's asked to count, for counted().
    await ctx.addInitScript(() => {
      window.counted = [];
      window.goatcounter = { count: (o) => window.counted.push(o.path) };
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.log("PAGEERROR", e.stack?.slice(0, 1500));
    });
    return { ctx, page, release };
  };

  // Loads the app and waits until the car list and modules have arrived.
  app.open = async (opts) => {
    const loaded = await app.fresh(opts);
    await loaded.page.goto(app.base, { waitUntil: "networkidle" });
    return loaded;
  };

  // localStorage after an earlier visit that did `setup`.
  app.visitedWith = async (setup) => {
    const { page } = await app.open();
    await setup(page);
    return page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
  };

  return app;
}

// The visible text of an element, or "" while it sits inside something hidden.
export const text = (page, id) => page.$eval(`#${id}`, (el) => (el.closest("[hidden]") ? "" : el.textContent.trim()));
export const val = (page, id) => page.$eval(`#${id}`, (el) => el.value);
// The event names the app sent GoatCounter on this page, in order.
export const counted = (page) => page.evaluate(() => window.counted);

export const isShown = (page, id) => page.$eval(`#${id}`, (el) => el.closest("[hidden]") === null);

// Types into a box and leaves it, the way a user finishes an entry.
export async function type(page, id, value) {
  await page.fill(`#${id}`, String(value));
  await page.$eval(`#${id}`, (el) => el.blur());
}

export async function openDetails(page, id) {
  await page.$eval(`#${id}`, (d) => {
    d.open = true;
  });
}

export async function pickCar(page, [query, label]) {
  await openDetails(page, "carTile");
  await page.fill("#carSearch", "");
  await page.type("#carSearch", query);
  const item = page.locator("#carResults .combo__item", { hasText: label }).first();
  await item.waitFor({ state: "visible", timeout: 5000 });
  await item.click();
}

// Taps a dialog's button and waits until the app has handled the dialog closing.
export async function answerDialog(page, buttonId) {
  await page.$eval(`#${buttonId}`, (b) => {
    const dialog = b.closest("dialog");
    window.dialogDone = new Promise((done) => dialog.addEventListener("close", () => setTimeout(done), { once: true }));
  });
  await page.click(`#${buttonId}`);
  await page.evaluate(() => window.dialogDone);
}

export async function pickFromMenu(page, button, label) {
  await page.click(`#${button}`);
  await page.locator("[role=option]:visible", { hasText: label }).first().click();
}

// Fills one row of a price editor and leaves it.
export async function fillRow(page, selector, index, value) {
  const box = page.locator(selector).nth(index);
  await box.fill(String(value));
  await box.dispatchEvent("input");
  await box.blur();
}

// A ChargePoint station at $0.10/kWh. With `parking`, it also bills per hour at
// one rate overnight (midnight to 6am), one in the day, and one in the evening.
export function station(parking) {
  const touFeeList = [
    [0, 21600],
    [21600, 79200],
    [79200, 0],
  ].map(([startTime, endTime], i) => ({
    day: "alldays",
    startTime,
    endTime,
    fee: { amount: parking?.[i], unit: "HOUR" },
  }));
  const energyFee = { fixedFee: { amount: 0.1, unit: "KWH" } };
  return {
    deviceId: 1,
    name: ["SITE", "A"],
    portsInfo: { ports: [{ level: "L2", displayLevel: "AC", powerRange: { max: "6.6", unit: "kW" } }] },
    sharedPower: false,
    reducedPower: false,
    stationPrice: { currencyCode: "USD", energyFee, ...(parking && { parkingFee: { touFeeList } }) },
  };
}

// Pastes a ChargePoint station link, agrees to the lookup and applies the price,
// with the station API answered by `info`.
export async function pasteStation(ctx, page, info) {
  await ctx.route("https://mc-*.chargepoint.com/**", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify(info),
    }),
  );
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "https://driver.chargepoint.com/stations/1");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.click("#nearAskYes");
  await page.locator("#shotPanel").waitFor({ state: "visible", timeout: 8000 });
  const radio = page.locator("#shotChoices .shot__radio").first();
  if (await radio.isVisible()) await radio.click();
  await page.click("#shotApplyBtn");
}

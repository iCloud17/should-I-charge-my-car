// serviceWorker.test.mjs - how the offline worker answers a page or asset
// request when the network is slow or gone. Run with:  node --test
// Runs the real service-worker.js against a fake network, cache and clock.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SCOPE = "https://shouldichargemycar.com/";
const SOURCE = readFileSync(new URL("../service-worker.js", import.meta.url), "utf8");

// A response the worker can clone and cache, tagged with which document it is.
const page = (name) => ({ ok: true, status: 200, name, clone() { return this; } });

// Loads the worker with a cache holding `cached` (paths under the scope) and a
// network whose every request waits until the test settles it.
function loadWorker(cached) {
  const handlers = {};
  const timers = [];
  const pending = new Map();
  const store = new Map(Object.entries(cached).map(([path, res]) => [new URL(path, SCOPE).href, res]));
  const keyOf = (req) => new URL(typeof req === "string" ? req : req.url, SCOPE).href;
  const withoutSearch = (href) => href.split("?")[0];
  const context = vm.createContext({
    URL,
    Promise,
    Response: { error: () => ({ type: "error" }) },
    self: {
      location: new URL("service-worker.js", SCOPE),
      registration: { scope: SCOPE },
      addEventListener: (type, fn) => { handlers[type] = fn; },
    },
    caches: {
      // Cache Storage's own rule: ignoreSearch matches an entry whatever its query string.
      match: async (req, opts = {}) => {
        if (!opts.ignoreSearch) return store.get(keyOf(req));
        const want = withoutSearch(keyOf(req));
        return [...store].find(([href]) => withoutSearch(href) === want)?.[1];
      },
      open: async () => ({ put: async (req, res) => store.set(keyOf(req), res) }),
    },
    fetch: (req) => new Promise((resolve, reject) => pending.set(keyOf(req), { resolve, reject })),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (id) => { timers[id - 1] = null; },
  });
  vm.runInContext(SOURCE, context);

  return {
    request(path, mode = "navigate") {
      let answer;
      handlers.fetch({ request: { url: new URL(path, SCOPE).href, method: "GET", mode }, respondWith: (p) => { answer = p; } });
      return answer;
    },
    slowNetwork: () => timers.splice(0).forEach((fn) => fn && fn()),
    networkAnswers: (path, res) => pending.get(new URL(path, SCOPE).href).resolve(res),
    networkFails: (path) => pending.get(new URL(path, SCOPE).href).reject(new TypeError("Failed to fetch")),
  };
}

// What a request has settled to so far, or "still waiting".
const settled = (p) => Promise.race([p, new Promise((r) => setImmediate(() => r("still waiting")))]);

// A guide slower than the timeout is still the guide: the cached calculator under its address renders broken.
test("a slow guide waits for the network instead of showing the cached calculator", async () => {
  const sw = loadWorker({ "index.html": page("calculator") });
  const answer = sw.request("guides/phev-charging-cost/");
  sw.slowNetwork();
  assert.equal(await settled(answer), "still waiting", "a guide with nothing cached was answered with something else when the network ran slow");
  sw.networkAnswers("guides/phev-charging-cost/", page("guide"));
  assert.equal((await answer).name, "guide", "the guide's own page should arrive once the network answers");
});

// The calculator itself must keep opening instantly on weak signal, from the copy installed with the app.
test("the calculator's own address still falls back to the cached app on a slow network", async () => {
  const sw = loadWorker({ "index.html": page("calculator") });
  const answer = sw.request("");
  sw.slowNetwork();
  assert.equal((await settled(answer)).name, "calculator", "a slow network should get the cached calculator, not a wait");
});

// Offline, a guide never opened before has no copy, and an honest error beats the calculator in disguise.
test("offline, a guide never opened before is an error, not the calculator", async () => {
  const sw = loadWorker({ "index.html": page("calculator") });
  const answer = sw.request("guides/public-charging-fees/");
  sw.networkFails("guides/public-charging-fees/");
  assert.equal((await answer).type, "error", "an uncached guide offline was answered with the calculator's page");
});

// Shared links carry tracking tags, and a guide read before should still open offline through one.
test("offline, a guide opened before still opens from a link with a tracking tag", async () => {
  const sw = loadWorker({ "index.html": page("calculator"), "guides/phev-charge-or-gas/": page("guide") });
  const answer = sw.request("guides/phev-charge-or-gas/?utm_source=reddit");
  sw.networkFails("guides/phev-charge-or-gas/?utm_source=reddit");
  assert.equal((await answer).name, "guide", "the cached guide was missed because the link added a query string");
});

// A stylesheet with nothing cached is better late than never: an error at the timeout leaves the page unstyled.
test("a slow asset with nothing cached waits for the network instead of failing", async () => {
  const sw = loadWorker({});
  const answer = sw.request("css/guide.css", "no-cors");
  sw.slowNetwork();
  assert.equal(await settled(answer), "still waiting", "an uncached asset failed at the timeout instead of waiting for the network");
  sw.networkAnswers("css/guide.css", page("guide.css"));
  assert.equal((await answer).name, "guide.css", "the asset should arrive once the network answers");
});

// A server hiccup on the car list must not hide the copy the app already has: the saved cars are read off it.
test("a server error serves the cached copy instead", async () => {
  const sw = loadWorker({ "data/phevs.json": page("car list") });
  const answer = sw.request("data/phevs.json", "cors");
  sw.networkAnswers("data/phevs.json", { ok: false, status: 503, name: "503 page" });
  assert.equal((await answer).name, "car list", "a 503 replaced the cached car list");
});

// A server error with nothing cached is still the server's answer, and better than an empty failure.
test("a server error with nothing cached passes through", async () => {
  const sw = loadWorker({});
  const answer = sw.request("data/phevs.json", "cors");
  sw.networkAnswers("data/phevs.json", { ok: false, status: 503, name: "503 page" });
  assert.equal((await answer).name, "503 page", "a 503 with no cached copy was not passed on");
});

// A guide that was taken down answers 404, and an old cached copy must not bring it back.
test("a 404 stands even when an old copy is cached", async () => {
  const sw = loadWorker({ "guides/old-guide/": page("old guide") });
  const answer = sw.request("guides/old-guide/");
  sw.networkAnswers("guides/old-guide/", { ok: false, status: 404, name: "not found" });
  assert.equal((await answer).name, "not found", "a removed guide came back from the cache");
});

// --- Android's share sheet -----------------------------------------------------
//
// Loads the worker with named caches and a Response that records what it was
// built from, so a share can be followed from the POST to what the app reads.
function loadShareWorker(existingCaches = []) {
  const handlers = {};
  const caches = new Map(existingCaches.map((name) => [name, new Map()]));
  class FakeResponse {
    constructor(body, init = {}) { this.body = body; this.headers = init.headers || {}; this.status = init.status ?? 200; }
    static redirect(url, status) { return { redirectTo: url, status }; }
    static error() { return { type: "error" }; }
  }
  const context = vm.createContext({
    URL,
    Promise,
    Response: FakeResponse,
    self: {
      location: new URL("service-worker.js", SCOPE),
      registration: { scope: SCOPE },
      clients: { claim: async () => {} },
      addEventListener: (type, fn) => { handlers[type] = fn; },
    },
    caches: {
      open: async (name) => {
        if (!caches.has(name)) caches.set(name, new Map());
        const store = caches.get(name);
        return { put: async (key, res) => store.set(String(key), res), match: async (key) => store.get(String(key)), addAll: async () => {} };
      },
      keys: async () => [...caches.keys()],
      delete: async (name) => caches.delete(name),
      match: async () => undefined,
    },
    fetch: () => new Promise(() => {}),
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  vm.runInContext(SOURCE, context);
  return {
    share(file) {
      let answer;
      const request = { url: new URL("share-target", SCOPE).href, method: "POST", mode: "navigate", formData: async () => new Map([["screenshot", file]]) };
      handlers.fetch({ request, respondWith: (p) => { answer = p; } });
      return answer;
    },
    async activate() {
      let done;
      handlers.activate({ waitUntil: (p) => { done = p; } });
      await done;
    },
    kept: (name, path) => caches.get(name)?.get(new URL(path, SCOPE).href),
    cacheNames: () => [...caches.keys()],
  };
}

// A screenshot shared from Android is kept for the app, which opens ready to read it.
test("a shared screenshot is kept for the app and opens it", async () => {
  const sw = loadShareWorker();
  const shot = { type: "image/png", name: "Screenshot.png" };
  const answer = await sw.share(shot);
  assert.equal(answer.status, 303, "the share should open the app with a normal page load");
  assert.equal(answer.redirectTo, `${SCOPE}?shared=screenshot`, "the app should open knowing a screenshot is waiting");
  assert.equal(sw.kept("sicc-share", "__shared-screenshot")?.body, shot, "the screenshot itself should be waiting for the app to read");
});

// Something shared that is not an image opens the app without keeping anything.
test("a shared item that is not an image is not kept", async () => {
  const sw = loadShareWorker();
  const answer = await sw.share({ type: "text/plain", name: "notes.txt" });
  assert.equal(answer.redirectTo, `${SCOPE}?shared=other`, "the app should open and say only screenshots can be shared");
  assert.equal(sw.kept("sicc-share", "__shared-screenshot"), undefined, "nothing should be kept for the app to read");
});

// An app update that clears old caches keeps a screenshot that has not been read yet.
test("a worker update keeps a shared screenshot the app has not read yet", async () => {
  const sw = loadShareWorker(["sicc", "sicc-share", "sicc-v3"]);
  await sw.activate();
  assert.ok(sw.cacheNames().includes("sicc-share"), "a waiting screenshot must survive the update");
  assert.ok(!sw.cacheNames().includes("sicc-v3"), "an old versioned cache should still be dropped");
});

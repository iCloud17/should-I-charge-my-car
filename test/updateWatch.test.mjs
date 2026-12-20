// updateWatch.test.mjs - behavior tests for the "new version" toast: when a tab
// is offered a refresh, and what Refresh does before it reloads.
// Run with:  node --test
//
// The watch asks version.json for the live commit, builds its toast through
// document and reloads through window.location, so each test gets a stand-in
// page and fetch. Checks repeat on a timer, so timers and the clock are mocked.

import { test } from "node:test";
import assert from "node:assert/strict";
import { setupUpdateWatch } from "../js/updateWatch.js";

const node = () => ({
  className: "",
  children: [],
  on: {},
  setAttribute() {},
  append(...c) {
    this.children.push(...c);
  },
  addEventListener(type, fn) {
    this.on[type] = fn;
  },
});

// setupUpdateWatch on a fresh stand-in page. `answers` is what version.json
// says on each check, in order: a commit, or a function that returns the
// response (or throws, as a dropped connection does).
function watch(t, built, answers) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: Date.parse("2026-12-03T12:00:00Z") });
  const tab = { toasts: [], refetched: [], reloads: 0 };
  let asked = 0;
  globalThis.document = {
    visibilityState: "visible",
    createElement: node,
    body: { appendChild: (el) => tab.toasts.push(el) },
    addEventListener() {},
  };
  globalThis.window = {
    location: {
      reload: () => {
        tab.reloads += 1;
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!url.startsWith("./version.json")) {
      tab.refetched.push({ url, cache: opts?.cache });
      return { ok: true };
    }
    const answer = answers[Math.min(asked++, answers.length - 1)];
    return typeof answer === "function" ? answer() : { ok: true, json: async () => ({ commit: answer }) };
  });
  setupUpdateWatch(built);
  return tab;
}

const settle = () => new Promise((r) => setImmediate(r));

// The tab's next scheduled check, 15 minutes on.
async function nextCheck(t) {
  t.mock.timers.tick(15 * 60 * 1000);
  await settle();
}

const refreshButton = (tab) => tab.toasts[0]?.children.find((c) => c.className === "toast__action");

// A tab started from a cached copy of the last release is offered the new one
// on its very first check, not taught that the new one is what it runs.
test("a tab running an older release is offered the live one straight away", async (t) => {
  const tab = watch(t, "aaa111", ["bbb222"]);
  await settle();
  assert.equal(tab.toasts.length, 1, "a tab running aaa111 while bbb222 is live raised no refresh toast");
});

// The release the tab runs is not news, and the next one still is.
test("a tab running the live release stays quiet until the next one ships", async (t) => {
  const tab = watch(t, "aaa111", ["aaa111", "bbb222"]);
  await settle();
  assert.equal(tab.toasts.length, 0, "a tab offered the very release it is running");
  await nextCheck(t);
  assert.equal(tab.toasts.length, 1, "a release shipped while the tab was open raised no refresh toast");
});

// An unstamped build (a local run) cannot know its commit, so the first answer
// still stands in for it.
test("an unstamped build takes its first answer as the release it runs", async (t) => {
  const tab = watch(t, "dev", ["bbb222", "bbb222", "ccc333"]);
  await settle();
  await nextCheck(t);
  assert.equal(tab.toasts.length, 0, "an unstamped build offered the release it first read");
  await nextCheck(t);
  assert.equal(tab.toasts.length, 1, "an unstamped build missed a release that shipped after it started");
});

// No answer is not news: an error page, an unstamped deploy, a captive portal's
// HTML or a dropped connection must not read as a new release.
test("a check with no usable answer offers nothing, and the next real one still counts", async (t) => {
  const tab = watch(t, "aaa111", [
    () => ({ ok: false }),
    () => ({ ok: true, json: async () => ({ commit: "dev" }) }),
    () => ({ ok: true, json: async () => ({}) }),
    () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token '<'");
      },
    }),
    () => {
      throw new TypeError("Failed to fetch");
    },
    "bbb222",
  ]);
  await settle();
  for (let i = 0; i < 4; i++) await nextCheck(t);
  assert.equal(tab.toasts.length, 0, "a check that got no commit offered a refresh anyway");
  await nextCheck(t);
  assert.equal(tab.toasts.length, 1, "after a run of failed checks, a real new release raised no toast");
});

// Refresh has to get past the browser's 10-minute copy of each file, or the
// reload rebuilds the old release and the toast comes straight back.
test("Refresh fetches the app files fresh, then reloads", async (t) => {
  const tab = watch(t, "aaa111", ["bbb222"]);
  await settle();
  refreshButton(tab).on.click();
  const urls = tab.refetched.map((f) => f.url);
  assert.ok(
    urls.includes("./index.html") && urls.includes("./js/main.js"),
    "Refresh did not refetch the page and its main script",
  );
  assert.ok(
    tab.refetched.every((f) => f.cache === "reload"),
    "Refresh fetched a file that the browser may answer from its stale copy",
  );
  await settle();
  assert.equal(tab.reloads, 1, "Refresh fetched the files but never reloaded the page");
});

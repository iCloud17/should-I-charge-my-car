import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { track, _resetSentEvents } from "../js/analytics.js";

// A fake GoatCounter that records the events it was asked to count.
function fakeCounter() {
  const calls = [];
  return { calls, count: (o) => calls.push(o) };
}

beforeEach(() => {
  _resetSentEvents();
  delete globalThis.goatcounter;
});

// An event fired before GoatCounter's script ran is sent once the script loads, and only once.
test("track holds an event until GoatCounter loads, then sends it once", () => {
  let loaded = null;
  globalThis.document = {
    querySelector: (sel) =>
      sel === "script[data-goatcounter]" ? { addEventListener: (_, fn) => (loaded = fn) } : null,
  };
  try {
    assert.equal(track("car-selected"), true, "a held event reads as handled");
    track("car-selected");
    track("verdict-shown");
    const gc = fakeCounter();
    globalThis.goatcounter = gc;
    loaded();
    assert.deepEqual(
      gc.calls.map((c) => c.path),
      ["e-car-selected", "e-verdict-shown"],
      "each held event is sent once when the script loads",
    );
  } finally {
    delete globalThis.document;
  }
});

// With no page to wait on (blocked script, tests), track still never throws and sends nothing.
test("track never throws when there is no GoatCounter script to wait for", () => {
  globalThis.document = {};
  try {
    assert.doesNotThrow(() => track("map-tapped"), "a page without the script must not break the caller");
  } finally {
    delete globalThis.document;
  }
});

test("track sends a categorical event with the e- prefix when loaded", () => {
  const gc = fakeCounter();
  globalThis.goatcounter = gc;
  assert.equal(track("verdict-charge-it"), true);
  assert.deepEqual(gc.calls, [{ path: "e-verdict-charge-it", title: "verdict-charge-it", event: true }]);
});

test("track fires each path at most once per session", () => {
  const gc = fakeCounter();
  globalThis.goatcounter = gc;
  assert.equal(track("car-selected"), true);
  assert.equal(track("car-selected"), true); // dedup: still truthy, but no resend
  assert.equal(gc.calls.length, 1);
});

test("track never throws if GoatCounter.count blows up", () => {
  globalThis.goatcounter = {
    count: () => {
      throw new Error("boom");
    },
  };
  assert.doesNotThrow(() => track("pwa-standalone"));
  assert.equal(track("pwa-standalone"), true); // swallowed, treated as handled
});

test("track refuses a name that was built rather than written, and never retries it", () => {
  // The source guard in assets.test.mjs bans a backtick and a + in the
  // argument, which `track(name)` and `[a, b].join("-")` both walk past. The
  // allowlist is what makes the rule structural rather than a lint.
  const gc = fakeCounter();
  globalThis.goatcounter = gc;
  const nickname = "Priya's Volt";
  assert.equal(track(`car-${nickname}`), true, "a refused name must read as handled, not as not-yet-loaded");
  assert.equal(track(["car", nickname].join("-")), true, "a joined name must be refused like a template one");
  assert.deepEqual(gc.calls, [], "a user's car name reached GoatCounter");
});

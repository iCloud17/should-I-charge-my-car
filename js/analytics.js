// analytics.js - GoatCounter events that say only which feature or outcome was
// used, never the user's numbers. Each fires at most once per session.

const sent = new Set();
// Names tracked before GoatCounter's script ran: sent when it loads, or never
// if it doesn't (blocked, offline).
let waiting = [];

function send(gc, path) {
  try {
    gc.count({ path: `e-${path}`, title: path, event: true });
  } catch (_) {
    /* sent-or-not unknown; analytics must never break the app */
  }
}

function sendWaiting() {
  const gc = globalThis.goatcounter;
  if (gc && typeof gc.count === "function") for (const path of waiting) send(gc, path);
  waiting = [];
}

// Always true; a name GoatCounter can't take yet waits for its script.
// Never throws: analytics must never break the app.
export function track(path) {
  // The name is all GoatCounter receives, so a built name is refused, not
  // published; so is a non-string, which the test would read as "null".
  if (typeof path !== "string" || !/^[a-z0-9-]{1,40}$/.test(path)) return true;
  if (sent.has(path)) return true;
  sent.add(path);
  const gc = globalThis.goatcounter;
  if (gc && typeof gc.count === "function") send(gc, path);
  else if (waiting.push(path) === 1) {
    try {
      document.querySelector("script[data-goatcounter]")?.addEventListener("load", sendWaiting, { once: true });
    } catch (_) {
      /* no page to wait on */
    }
  }
  return true;
}

// The same as track() now that track() waits for GoatCounter; kept for a
// main.js from before that still calls it with a retry budget.
export function trackWhenReady(path) {
  track(path);
}

// Test-only.
export function _resetSentEvents() {
  sent.clear();
  waiting = [];
}

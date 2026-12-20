// analytics.js - GoatCounter events that say only which feature or outcome was
// used, never the user's numbers. Each fires at most once per session.

const sent = new Set();

// False only when GoatCounter is not loaded yet, so the caller may retry.
// Never throws: analytics must never break the app.
export function track(path) {
  // The name is all GoatCounter receives, so a built name is refused, not
  // published. True so it is not retried every 300ms forever.
  if (!/^[a-z0-9-]{1,40}$/.test(path)) return true;
  if (sent.has(path)) return true;
  try {
    const gc = globalThis.goatcounter;
    if (!gc || typeof gc.count !== "function") return false; // not loaded yet
    gc.count({ path: `e-${path}`, title: path, event: true });
    sent.add(path);
    return true;
  } catch (_) {
    return true;
  } // sent-or-not unknown; don't retry on error
}

// GoatCounter loads async, so a boot-time event polls rather than waiting for
// a user action to retry it. `schedule` is injectable for tests.
export function trackWhenReady(path, tries = 30, schedule = setTimeout) {
  if (track(path) || tries <= 0) return;
  schedule(() => trackWhenReady(path, tries - 1, schedule), 300);
}

// Test-only.
export function _resetSentEvents() {
  sent.clear();
}

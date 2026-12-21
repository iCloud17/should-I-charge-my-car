// places.js - the rules of the place search behind the map's Find button,
// apart from Cloudflare so they run in plain Node tests. Every search from
// every user waits its turn in one line, so the whole site asks OpenStreetMap's
// Nominatim at most once a second, as its usage policy asks of each site:
// https://operations.osmfoundation.org/policies/nominatim/

export const NOMINATIM = "https://nominatim.openstreetmap.org/search";
export const ORIGINS = ["https://shouldichargemycar.com"];
// A little over a second, so clock drift never puts two in one second.
export const GAP_MS = 1100;
// Past this, a search is turned away rather than kept waiting.
export const MAX_WAIT_MS = 10000;

// The typed place from the request, tidied; null when there is none to look up.
export function placeQuery(url) {
  const q = new URL(url).searchParams.get("q")?.trim().replace(/\s+/g, " ");
  return q && q.length <= 200 ? q : null;
}

// The one line: each call reserves the next free slot and returns how long to
// wait for it, or null when that wait would pass `maxWait`.
export function makeLine(gap = GAP_MS, maxWait = MAX_WAIT_MS) {
  let next = 0;
  return (now) => {
    const at = Math.max(now, next);
    if (at - now > maxWait) return null;
    next = at + gap;
    return at - now;
  };
}

// One place.
// shortcut: US and Canada only, ChargePoint's area; widen when a network elsewhere joins the map.
export const nominatimUrl = (q) => `${NOMINATIM}?format=jsonv2&limit=1&countrycodes=us,ca&q=${encodeURIComponent(q)}`;

// Only the spot reaches the app, in the shape Nominatim answers: [] or [{ lat, lon }].
export function spotOf(answer) {
  const first = Array.isArray(answer) ? answer[0] : null;
  const lat = Number(first?.lat);
  const lon = Number(first?.lon);
  if (first?.lat == null || first?.lon == null || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return [];
  return [{ lat, lon }];
}

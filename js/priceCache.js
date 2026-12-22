// priceCache.js - the prices this phone has looked up, kept on this device so
// the map and Find nearby price don't ask again: each charger's own details
// with a pointer to its price, and each different price once (one owner's
// price is often shared by many chargers). Gzipped where the browser can, in
// one localStorage key. Nothing here is ever sent anywhere.
//
// A saved price lives 80 to 100 days, at random so a day's lookups don't all
// run out together; then it goes, and the charger is looked up again when
// next seen.
// A network opts in with forCache(info) -> { own, shared } and
// fromCache(own, shared) -> info, and saves only what isn't live.

export const PRICE_CACHE_KEY = "sicc.priceCache.v1";
// Plain text, where the browser can't compress, is about 10 times bigger: a
// smaller cap leaves room in the site's 5 MB for the calculator's own settings.
const cap = () => (typeof CompressionStream === "function" ? 50000 : 5000);
const DAY = 864e5;

let loading = null;
let chargers = new Map(); // "provider:id" -> { o: own, p: price id, t: saved, e: expires, s: last seen }
let prices = new Map(); // price id -> shared
let byText = new Map(); // a price's JSON -> its id, to store each once
let nextId = 0;
let timer = null;
let saves = 0;
// Bumped by clear(), so a read still under way can't bring cleared prices back.
let generation = 0;

const keyOf = (provider, ref) => `${provider.id}:${ref.id}`;

// Read once, when the map or Find nearby price opens; later calls share it.
export const load = () => {
  if (!loading) loading = read();
  return loading;
};

async function read(now = Date.now()) {
  const mine = generation;
  try {
    const raw = localStorage.getItem(PRICE_CACHE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw.startsWith("z:") ? await gunzip(raw.slice(2)) : raw.slice(2));
    if (data?.v !== 1 || mine !== generation) return;
    prices = new Map(Object.entries(data.p ?? {}));
    const all = Object.entries(data.c ?? {});
    chargers = new Map(all.filter(([, c]) => prices.has(c?.p) && c.e > now));
    prune();
    // What ran out goes from the phone too, not just from memory.
    if (chargers.size < all.length && !timer) timer = setTimeout(save, 5000);
    byText = new Map([...prices].map(([id, shared]) => [JSON.stringify(shared), id]));
    nextId = Math.max(0, ...[...prices.keys()].map((id) => Number.parseInt(id, 36) + 1).filter(Number.isFinite));
  } catch {
    chargers = new Map();
    prices = new Map();
    byText = new Map();
  }
}

// A charger's saved details, or null: { info, savedAt }. Read after load().
export function get(provider, ref, now = Date.now()) {
  const c = typeof provider?.fromCache === "function" ? chargers.get(keyOf(provider, ref)) : null;
  // One that ran out during a long visit is as good as gone.
  if (!c || c.e <= now) return null;
  c.s = now;
  return { info: provider.fromCache(c.o, prices.get(c.p)), savedAt: c.t };
}

// After the read, so a price saved early isn't replaced by the older copy.
export async function put(provider, ref, info, now = Date.now(), random = Math.random) {
  if (typeof provider?.forCache !== "function") return;
  const mine = generation;
  await load();
  if (mine !== generation) return;
  const { own, shared } = provider.forCache(info);
  const text = JSON.stringify(shared);
  let id = byText.get(text);
  if (id === undefined) {
    id = (nextId++).toString(36);
    byText.set(text, id);
    prices.set(id, shared);
  }
  chargers.set(keyOf(provider, ref), { o: own, p: id, t: now, e: now + (80 + 20 * random()) * DAY, s: now });
  if (chargers.size > cap()) trim();
  // Five seconds after the first, however long the run of lookups goes on: a
  // full cache takes a phone about a quarter second to compress.
  if (!timer) timer = setTimeout(save, 5000);
}

// Over the cap, the least recently seen go, a twentieth at a time so this rarely runs.
function trim() {
  const oldest = [...chargers].sort(([, a], [, b]) => a.s - b.s).slice(0, chargers.size - cap() * 0.95);
  for (const [key] of oldest) chargers.delete(key);
  prune();
}

// Each price no charger uses any more goes too.
function prune() {
  const used = new Set([...chargers.values()].map((c) => c.p));
  for (const [id, shared] of prices)
    if (!used.has(id)) {
      prices.delete(id);
      byText.delete(JSON.stringify(shared));
    }
}

// Writes now, unless cleared meanwhile or a newer save started. A full or
// refused store drops the older copy, which would bring back older prices.
export async function save(now = Date.now()) {
  clearTimeout(timer);
  timer = null;
  const mine = generation;
  const turn = ++saves;
  for (const [key, c] of chargers) if (c.e <= now) chargers.delete(key);
  prune();
  const text = JSON.stringify({ v: 1, c: Object.fromEntries(chargers), p: Object.fromEntries(prices) });
  try {
    const value = typeof CompressionStream === "function" ? `z:${await gzip(text)}` : `j:${text}`;
    if (mine === generation && turn === saves) localStorage.setItem(PRICE_CACHE_KEY, value);
  } catch {
    if (mine !== generation || turn !== saves) return;
    try {
      localStorage.removeItem(PRICE_CACHE_KEY);
    } catch {
      /* nothing kept to drop */
    }
  }
}

// Forgets this tab's copy; anything still being read, looked up or saved is dropped.
function forget() {
  generation += 1;
  clearTimeout(timer);
  timer = null;
  chargers = new Map();
  prices = new Map();
  byText = new Map();
}

export function clear() {
  forget();
  try {
    localStorage.removeItem(PRICE_CACHE_KEY);
  } catch {
    /* nothing kept to clear */
  }
}

// Cleared in another tab (Turn off the price map, Reset): this tab forgets
// too, so its next save can't bring them back.
globalThis.addEventListener?.("storage", (e) => {
  if ((e.key === PRICE_CACHE_KEY || e.key === null) && e.newValue === null) forget();
});

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function gunzip(base64) {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

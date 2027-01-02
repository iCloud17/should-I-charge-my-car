// chargepoint.js - prices from ChargePoint's public station map, the same map
// driver.chargepoint.com shows without a login: the chargers near a point, one
// charger's details, and that charger's prices as the price items
// priceText.js plans a fill from, so a looked-up price and a screenshot are
// checked by the same rules. The contract every provider keeps is in
// stationPrice.js.
//
// No login and no cookies: every request omits credentials and the referrer,
// so a ChargePoint login in this browser is never used and the page the user
// is on is not sent. The query builders and readers are pure and exported for
// tests; the requests take `fetch` so tests can stand in for the network.
//
// What an answer can hold was learned from real answers: the Twin Creeks
// station the user recorded on driver.chargepoint.com, and 802 Vancouver
// stations a public project saved. A part not described here, or one that
// doesn't have the shape described, is reported and never guessed at.

import { moneyText, SYMBOL_OF_ISO } from "../currency.js";

export const id = "chargepoint";
export const label = "ChargePoint";
export const recipient = "ChargePoint";
// Where the asking goes and where it works, in the words the consent uses.
export const servers = "ChargePoint's US and Canadian servers";
export const area = "US and Canada";
// others: its map also lists its partner networks' chargers; false leaves them out everywhere.
export const can = { nearby: true, link: true, map: true, others: true };
// The charger map's price lookups: at most this many at once, and this many
// started a second, about 4 with runQueue's jitter. A guess at politeness,
// not a limit ChargePoint states; one lookup takes about 0.2 s.
export const pace = { inFlight: 4, perSecond: 5 };

// ChargePoint's map servers. The US one serves the US; Canada has its own,
// which a public Vancouver project reads its station prices from.
export const HOSTS = { us: "https://mc-us.chargepoint.com", ca: "https://mc-ca.chargepoint.com" };
// Each server is used only once it is known to answer this site's requests,
// checked from the live site's own page. Off, it is never asked.
export const LIVE = { us: true, ca: true };

// Which servers to ask about a point: the US one in North America, and the
// Canadian one too north of 41.6° (the southern tip of Canada), since a border
// is not a line of latitude. Elsewhere ChargePoint uses servers this app has
// not been checked against, so nothing is asked.
// Whether a point is where ChargePoint's US and Canadian servers would serve,
// whichever of them is switched on.
export const inArea = ({ lat, lon }) => lat >= 14 && lat <= 72 && lon >= -170 && lon <= -50;

export function hostsFor({ lat, lon }) {
  if (!inArea({ lat, lon })) return [];
  return (lat > 41.6 ? ["us", "ca"] : ["us"]).filter((h) => LIVE[h]);
}

export const covers = (here) => hostsFor(here).length > 0;

// A charger its map gives no name.
const NO_NAME = "ChargePoint charger";
const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;

// The map's filter, all off: every network, connector and payment type.
const NO_FILTER = {
  price_free: false,
  status_available: false,
  dc_fast_charging: false,
  disabled_parking: false,
  van_accessible: false,
  network_chargepoint: false,
  network_mercedes: false,
  connector_l1: false,
  connector_l2: false,
  connector_l2_nema_1450: false,
  connector_l2_tesla: false,
  connector_chademo: false,
  connector_combo: false,
  connector_tesla: false,
};

// The partner networks whose chargers are listed, by the number map-prod/get
// gives each and the name v2 does. Any other is left out: old Shell entries
// can outlive their chargers, EVgo and IONNA are nearly all DC fast, OpConnect
// gives no prices, and none of 30 checked in Canada passed quote()'s rule (2026-12-31).
const PARTNERS = new Map([
  [851, "Blink"],
  ["BLINK", "Blink"],
  [61, "FLO"],
  ["FLO US Network", "FLO"],
  [291, "EV Connect"],
  ["EV Connect", "EV Connect"],
  [751, "EvGateway"],
  ["EvGateway", "EvGateway"],
  [421, "OBE Power"],
  ["OBE Power", "OBE Power"],
]);
// Who v2 names on ChargePoint's own chargers. map-prod/get names and numbers no one on them.
const OWN = new Set(["", "ChargePoint Network", "Mercedes-Benz Charging Network"]);
// A partner charger's one name: its code, sometimes a long number, then the
// site. "BAE909204-1 431406 - Avalon Dogpatch" is BAE909204-1 at Avalon Dogpatch.
function splitName(name) {
  const [, code, site = name] = /^-?(\S*\d\S*)\s+(?:-?\s*\d{6,}\S*\s+)?(?:[-:]\s+)?(\S.*)$/.exec(name) ?? [];
  return { site, code };
}

// Most of Canada, as [south, west, north, east]. The US server lists a few
// partner chargers there too, in US dollars; they are left out.
// shortcut: border towns such as Windsor, and Quebec City and the Atlantic
// provinces, aren't covered (none listed there, 2027-01-02); that takes a real border.
const CANADA = [
  [49.01, -130, 70, -95.2],
  [48.25, -90, 70, -82.3],
  [48.3, -124, 49.01, -123.25],
  [42.65, -82.3, 70, -79.1],
  [43.6, -79.1, 70, -76.5],
  [45.02, -76.5, 70, -71.5],
];
const inCanada = (lat, lon) => CANADA.some(([s, w, n, e]) => lat > s && lat < n && lon > w && lon < e);

// A square about `km` each way from `here`. The point is rounded to 3
// decimals (about 100 m) first: it is what leaves the phone.
function boxAround(here, km) {
  const lat = round(here.lat, 3);
  const lon = round(here.lon, 3);
  const dLat = km / 111.32;
  const dLon = km / (111.32 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
  return { lat, lon, north: lat + dLat, south: lat - dLat, east: lon + dLon, west: lon - dLon };
}

// The station-list request for a square about `km` each way from `here`.
export function listUrl(host, here, km) {
  const { lat, lon, north, south, east, west } = boxAround(here, km);
  const query = {
    station_list: {
      screen_width: 645,
      screen_height: 661,
      ne_lat: round(north, 5),
      ne_lon: round(east, 5),
      sw_lat: round(south, 5),
      sw_lon: round(west, 5),
      page_size: 20,
      page_offset: "",
      sort_by: "distance",
      reference_lat: lat,
      reference_lon: lon,
      include_map_bound: true,
      filter: NO_FILTER,
      bound_output: true,
    },
  };
  return `${HOSTS[host]}/map-prod/v2?${encodeURIComponent(JSON.stringify(query))}`;
}

export function infoUrl(host, deviceId) {
  return `${HOSTS[host]}/map-prod/v3/station/info?deviceId=${encodeURIComponent(deviceId)}`;
}

const text = (v) =>
  typeof v === "string"
    ? v
        // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120)
    : "";
const idOf = (v) =>
  Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === "string" && /^\d{1,12}$/.test(v) ? v : null;

function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// The chargers in a station-list answer, nearest first, or null when the
// answer is not a station list at all.
export function readStationList(json, here, host) {
  const list = json?.station_list?.stations;
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const s of list) {
    const deviceId = idOf(s?.device_id);
    if (!deviceId) continue;
    const lat = Number(s.lat);
    const lon = Number(s.lon);
    const power = Number(s.max_power?.max);
    const level = String(s.display_level || "").toUpperCase();
    const network = text(s.network_display_name);
    out.push({
      provider: id,
      id: deviceId,
      host,
      site: text(s.name1) || NO_NAME,
      label: text(s.name2),
      address: [text(s.address1), text(s.city)].filter(Boolean).join(", "),
      km: Number.isFinite(lat) && Number.isFinite(lon) ? kmBetween(here, { lat, lon }) : null,
      powerKw: power > 0 && power < 1000 ? power : null,
      dc: level.startsWith("DC") ? true : level === "AC" ? false : null,
      network: network && network !== "ChargePoint Network" ? network : "",
    });
  }
  return out.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
}

// A station link the user pasted, as the station it names, or null. Only
// https://driver.chargepoint.com/stations/<id>: a look-alike host, another
// path or plain http names nothing. Read on the phone; nothing is sent.
export function linkStation(value) {
  const found = String(value ?? "").match(/https?:\/\/[^\s<>"']+/g) ?? [];
  for (const candidate of found) {
    let url;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.hostname !== "driver.chargepoint.com") continue;
    const m = url.pathname.match(/^\/stations\/(\d{1,12})\/?$/);
    if (m) return { provider: id, id: m[1], host: null };
  }
  return null;
}

// Why a request failed, in words the lookup can act on.
export class LookupError extends Error {
  constructor(kind, message, status = null) {
    super(message);
    this.kind = kind; // "offline" | "slow" | "busy" | "http" | "shape" | "invalid"
    this.status = status;
  }
}

// Each server gets this long for the list before the list goes on without
// it, and one station's details get this long in all.
export const HOST_DEADLINE_MS = 6000;
export const DETAIL_DEADLINE_MS = 10000;

// One request, ended by the caller's signal or by its own deadline: either
// way the request itself is stopped, not just stopped being waited for.
async function request(fetchImpl, url, init, signal, deadlineMs) {
  const own = new AbortController();
  const stop = () => own.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener?.("abort", stop, { once: true });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    own.abort();
  }, deadlineMs);
  // Raced as well, so a fetch that doesn't honour the signal still ends.
  const ended = new Promise((_, reject) =>
    own.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }),
  );
  ended.catch(() => {});
  try {
    let res;
    try {
      res = await Promise.race([
        fetchImpl(url, {
          ...init,
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          redirect: "error",
          signal: own.signal,
        }),
        ended,
      ]);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (late) throw new LookupError("slow", "ChargePoint took too long");
      throw new LookupError("offline", "ChargePoint could not be reached");
    }
    if (res.status === 429) throw new LookupError("busy", "ChargePoint is busy", 429);
    if (!res.ok) throw new LookupError("http", `ChargePoint answered ${res.status}`, res.status);
    try {
      return await Promise.race([res.json(), ended]);
    } catch {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      throw new LookupError(late ? "slow" : "shape", "ChargePoint's answer was not readable");
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", stop);
  }
}

// How far around the user to look unless asked for more. They are standing at
// the charger to read its price, so half a mile covers a big garage or lot
// without listing the chargers down the road.
const NEARBY_KM = 0.8;

// The chargers within `km` of `here`, nearest first. Each server asked
// may fail, as long as one answers; `partial` says one didn't, so the list can
// say some chargers may be missing. A busy server is never asked again on its
// own. `km` is how far the search reached, for a list that comes back empty.
export async function nearby(
  here,
  {
    fetch: fetchImpl = globalThis.fetch,
    signal,
    deadlineMs = HOST_DEADLINE_MS,
    allowed = () => true,
    km = NEARBY_KM,
  } = {},
) {
  const hosts = hostsFor(here);
  if (!hosts.length) return { stations: [], partial: false, km: 0 };
  // The consent is read again before every send.
  if (!allowed()) throw new DOMException("Aborted", "AbortError");
  const asked = hosts.map(async (host) => {
    const answer = await request(
      fetchImpl,
      listUrl(host, here, km),
      { method: "POST", headers: { "content-type": "application/json" } },
      signal,
      deadlineMs,
    );
    const list = readStationList(answer, here, host);
    if (!list) throw new LookupError("shape", "Not a station list");
    return list;
  });
  if (can.others && hosts.includes("us") && !inCanada(here.lat, here.lon))
    asked.push(partnersNear(here, km, { fetchImpl, signal, deadlineMs, allowed }));
  const answers = await Promise.allSettled(asked);
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const lists = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  const failed = answers.filter((a) => a.status === "rejected").map((a) => a.reason);
  const busy = failed.find((e) => e?.kind === "busy");
  if (!lists.length) throw busy ?? failed[0];
  const seen = new Set();
  // The request asks for a square, whose corners reach past `km`. A
  // charger with no position is kept: it was inside the square.
  const stations = lists
    .flat()
    .filter((s) => (s.km == null || s.km <= km) && !seen.has(s.id) && seen.add(s.id))
    .sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
  if (!stations.length && busy) throw busy;
  return { stations, partial: failed.length > 0, km };
}

// The 20 nearest partner chargers, from the map: with partners in it, the
// station list gives 20 in no order, so the nearest can be missing, and
// ChargePoint's own are crowded out.
async function partnersNear(here, km, options) {
  const url = mapUrl("us", boxAround(here, km), { others: true }, { width: 400, height: 400 });
  const { stations } = await askMap(url, "us", options);
  return stations
    .filter((s) => s.partner)
    .map((s) => ({ ...s, label: s.code || s.label || s.site, km: kmBetween(here, s) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 20);
}

// --- The charger map ------------------------------------------------------------

// The map's box, as the request for every charger in it. ChargePoint lists
// single chargers only while the box is small for the screen size sent,
// about street level, and clusters otherwise. A phone's map is small, so it is
// sent at twice its size, as python-chargepoint sends 2048 px. Its edges are
// rounded to 3 decimals (about 100 m) before they leave the phone. Asked on
// the older map-prod/get, which answers the same request with the same
// chargers plus each one's starting price (checked against v2 for 292
// chargers and 34 clusters, 2026-12-22); mapSearch falls back to v2.
export function mapUrl(host, bounds, filters, size) {
  const filter = {
    ...NO_FILTER,
    price_free: Boolean(filters.free),
    status_available: Boolean(filters.available),
    disabled_parking: Boolean(filters.accessible),
    // Level 1 and Level 2 are J1772 here; set together, ChargePoint lists
    // chargers with either and leaves DC-only and Tesla-only ones out.
    connector_l1: Boolean(filters.plugs?.includes("j1772")),
    connector_l2: Boolean(filters.plugs?.includes("j1772")),
    // Any one partner's filter lists every partner's chargers beside ChargePoint's
    // own; network_chargepoint or network_mercedes on too would hide them.
    ...(can.others && filters.others && host === "us" && { network_flo: true }),
  };
  // Listed one by one at 45,500 px a degree, clustered at 41,000, by box size
  // not count (measured 2026-12-22): a zoomed-out map is asked as a bigger
  // screen at 60,000, up to 8,192 px. A box of 0.2 degrees or more gets
  // clusters even so; asked at the map's own size they are about 90 for the
  // whole US, not 3,000 piled on each other.
  const deg = bounds.east - bounds.west;
  const scale = deg >= 0.2 ? 1 : Math.max(2, Math.min((deg * 60000) / size.width, 8192 / size.width));
  const query = {
    map_data: {
      screen_width: Math.round(size.width * scale),
      screen_height: Math.round(size.height * scale),
      ne_lat: round(bounds.north, 3),
      ne_lon: round(bounds.east, 3),
      sw_lat: round(bounds.south, 3),
      sw_lon: round(bounds.west, 3),
      filter,
      bound_output: true,
    },
  };
  return `${HOSTS[host]}/map-prod/get?${encodeURIComponent(JSON.stringify(query))}`;
}

// A charger's starting price on map-prod/get: its main fee and unit
// ("0.22000/kwh", "2.00000/hr", "2.00/24hr"), which matched its own price in
// about 100 of 100 checked. The fees it leaves out only add to it;
// "pricing_free" and "pricing_detail" carry no amount, and v2 lists none.
const START_PRICE = /^(\d+(?:\.\d+)?)\/(kwh|hr|24hr)$/;
const PER = { kwh: "kwh", hr: "hour", "24hr": "day" };
function startPriceOf(s) {
  const m = START_PRICE.exec(typeof s.pricing === "string" ? s.pricing : "");
  const currency = SYMBOL_OF_ISO[s.currency_iso_code] ?? null;
  return m && currency ? { amount: Number(m[1]), per: PER[m[2]], currency } : null;
}

// A map answer's plug codes, by name. shortcut: only J1772 (3) is confirmed;
// another code still keeps its chargers in their own price group, unnamed.
const PLUG_NAMES = { 3: "J1772" };

// The chargers in a map answer, or its clusters when the box was too big for
// single chargers, or null when the answer is not a map at all. v2 lists them
// as `stations` and `blobs`; map-prod/get lists both as `summaries` (a cluster
// has no device_id), with the names and address nested.
export function readMapData(json, host) {
  const data = json?.map_data;
  if (!data || typeof data !== "object") return null;
  const summaries = Array.isArray(data.summaries) ? data.summaries : [];
  const clusters = [...(Array.isArray(data.blobs) ? data.blobs : []), ...summaries.filter((s) => s?.device_id == null)]
    .map((b) => ({
      lat: Number(b?.lat),
      lon: Number(b?.lon),
      count:
        Number(b?.port_count?.available ?? 0) + Number(b?.port_count?.in_use ?? 0) + Number(b?.port_count?.other ?? 0),
    }))
    .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon));
  const stations = [];
  const listed = [
    ...(Array.isArray(data.stations) ? data.stations : []),
    ...summaries.filter((x) => x?.device_id != null),
  ];
  for (const s of listed) {
    const deviceId = idOf(s?.device_id);
    const lat = Number(s?.lat);
    const lon = Number(s?.lon);
    if (!deviceId || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const [name1, name2] = Array.isArray(s.station_name) ? s.station_name : [s.name1, s.name2];
    const where = s.address && typeof s.address === "object" ? s.address : s;
    const power = Number(s.max_power?.max);
    const level = String(s.display_level || "").toUpperCase();
    const shown = text(s.network_display_name);
    const partner = PARTNERS.get(s.network_id ?? shown);
    const name = text(name1);
    if (partner ? inCanada(lat, lon) || /\bremoved\b/i.test(name) : s.network_id || !OWN.has(shown)) continue;
    const { site, code } = partner ? splitName(name) : { site: name };
    const ports = Array.isArray(s.ports) ? s.ports : [];
    // A partner's charger says who may use it only in its name: "NYC GOV ONLY".
    const limited = partner ? /\bonly\b/i.test(name) : Boolean(s.access_restriction) && s.access_restriction !== "NONE";
    stations.push({
      provider: id,
      id: deviceId,
      host,
      lat,
      lon,
      site: site || NO_NAME,
      label: text(name2),
      // listed: what the map says of its price and, by its code, its hardware, for priceGroup().
      ...(partner && { partner: true, code, listed: `${s.pricing ?? s.payment_type} ${code?.replace(/\d+/g, "#")}` }),
      address: [text(where.address1), text(where.city)].filter(Boolean).join(", "),
      powerKw: power > 0 && power < 1000 ? power : null,
      dc: level.startsWith("DC") ? true : level === "AC" ? false : null,
      // A partner's "free" and prices by the hour are often wrong here (quote()).
      free: !partner && s.payment_type === "free",
      startPrice: partner ? null : startPriceOf(s),
      limited,
      network: partner ?? (shown === "ChargePoint Network" ? "" : shown),
      plugTypes: [...new Set(ports.map((p) => p?.port_type))].sort().join("+"),
      // What the map itself says, live: about()'s words, for a charger not looked up.
      facts: {
        ports: ports.length || null,
        plugs: [...new Set(ports.map((p) => PLUG_NAMES[p?.port_type]).filter(Boolean))],
        levels: level.startsWith("DC") ? ["DC fast"] : [],
        kw: power > 0 && power < 1000 ? power : null,
        kwVaries: false,
        free:
          ports.length && ports.every((p) => p?.status_v2)
            ? ports.filter((p) => p.status_v2 === "available").length
            : null,
        open: null,
        owner: "",
        everyone: s.access_restriction ? !limited : null,
        accessibleParking: ports.some((p) => p?.parking_accessibility && p.parking_accessibility !== "NONE") || null,
      },
    });
  }
  // An answer of 1,000 is ChargePoint's most: some may be left out.
  return { stations, clusters, full: listed.length >= 1000 };
}

// What a charger's name says about where it is, less its own number:
// "SAN JOSE EE STATION 2" and "STATION 4" share "SAN JOSE EE STATION".
// Trailing words that start with a digit or "#" are numbers ("1W", "#3",
// "104-105"); "P2", a garage level, is kept.
export const nameStem = (name) =>
  String(name ?? "")
    .trim()
    .replace(/(?:\s+[#\d][^\s]*)+$/, "")
    .toUpperCase();

// Chargers likely to share a price: the same address, type, speed, plugs,
// free or paid, who may use it, network, and name less its number. A check
// of 93 chargers at 20 places found this rule right for all 93; without the
// name it was wrong for 5. No address or name: no evidence, so no group.
export const priceGroup = (s) =>
  s.address && s.site !== NO_NAME
    ? [
        s.host,
        s.address.toLowerCase(),
        s.dc,
        s.powerKw,
        s.plugTypes ?? "",
        s.free,
        Boolean(s.limited),
        s.network ?? "",
        s.listed ?? "",
        nameStem(`${s.site} ${s.label}`),
      ].join("|")
    : null;

// One server's answer for a box. map-prod/get is unofficial: if it is gone or
// changed, v2 answers (`onFallback`). Not if busy, slow or offline: same server.
async function askMap(url, host, { fetchImpl, signal, deadlineMs, allowed, onFallback }) {
  const ask = async (u, init) => {
    const read = readMapData(await request(fetchImpl, u, init, signal, deadlineMs), host);
    if (!read) throw new LookupError("shape", "Not a map answer");
    return read;
  };
  try {
    // A plain GET: the browser sends it with no preflight first.
    return await ask(url, {});
  } catch (error) {
    if (signal?.aborted || !allowed() || !(error?.kind === "http" || error?.kind === "shape")) throw error;
    onFallback?.();
    return ask(url.replace("/map-prod/get?", "/map-prod/v2?"), {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
  }
}

// Every charger in `bounds`, from each server that covers its middle. As for
// nearby(): one server may fail as long as one answers, `partial` says one
// didn't, and the consent is read again before sending. `applied` lists the
// filters ChargePoint applied itself; `fellBack`, that map-prod/get failed
// and v2 answered instead, without starting prices.
export async function mapSearch(
  bounds,
  filters,
  { fetch: fetchImpl = globalThis.fetch, signal, deadlineMs = HOST_DEADLINE_MS, allowed = () => true, size },
) {
  const middle = { lat: (bounds.north + bounds.south) / 2, lon: (bounds.east + bounds.west) / 2 };
  const hosts = hostsFor(middle);
  const applied = ["free", "available", "accessible", "plugs"];
  if (!hosts.length) return { stations: [], clusters: [], partial: false, applied };
  if (!allowed()) throw new DOMException("Aborted", "AbortError");
  let fellBack = false;
  const onFallback = () => {
    fellBack = true;
  };
  const answers = await Promise.allSettled(
    hosts.map((host) =>
      askMap(mapUrl(host, bounds, filters, size), host, { fetchImpl, signal, deadlineMs, allowed, onFallback }),
    ),
  );
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const done = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
  const failed = answers.filter((a) => a.status === "rejected").map((a) => a.reason);
  if (!done.length) throw failed.find((e) => e?.kind === "busy") ?? failed[0];
  const seen = new Set();
  return {
    stations: done.flatMap((d) => d.stations).filter((s) => !seen.has(s.id) && seen.add(s.id)),
    clusters: done.flatMap((d) => d.clusters),
    partial: failed.length > 0 || done.some((d) => d.full),
    applied,
    fellBack,
  };
}

// One station's details, prices included, checked to be the station asked
// for. A pasted link carries no server, so the US one is asked first, then
// the Canadian one.
// Only a server saying it doesn't know the station sends the question on to
// the next one; busy, broken or slow ends it.
export async function stationInfo(
  station,
  { fetch: fetchImpl = globalThis.fetch, signal, deadlineMs = DETAIL_DEADLINE_MS } = {},
) {
  const hosts = (station.host ? [station.host] : ["us", "ca"]).filter((h) => LIVE[h]);
  let lastError = new LookupError("http", "No ChargePoint server to ask");
  for (const host of hosts) {
    try {
      const info = await request(fetchImpl, infoUrl(host, station.id), { method: "GET" }, signal, deadlineMs);
      if (!info || typeof info !== "object" || Array.isArray(info)) throw new LookupError("shape", "Not a station");
      if (idOf(info.deviceId) !== String(station.id))
        throw new LookupError("invalid", "ChargePoint answered for another charger");
      return info;
    } catch (error) {
      if (signal?.aborted || !(error?.kind === "http" && error.status === 404)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

// --- One charger's prices -----------------------------------------------------

// ChargePoint's own service fee, from its FAQ "What is the service fee?":
// drivers who start with the ChargePoint app, card or car pay $0.25 (AC) or
// $0.49 (DC); guests pay $0.49 or $0.99. The public map shows the guest
// amount; the user's ChargePoint app showed $0.25 for the same Twin Creeks
// charger the map shows at $0.49. Only these exact pairs are mapped: the FAQ
// is for US dollars, and any other amount is the station's own business.
const SERVICE_FEE = { USD: { ac: { guest: 0.49, account: 0.25 }, dc: { guest: 0.99, account: 0.49 } } };

// How the user starts a charge decides ChargePoint's fees. Asked, never
// assumed: a wrong guess can turn the verdict either way.
export const START = {
  id: "start",
  label: "How do you start a charge here?",
  options: [
    { id: "account", label: "ChargePoint app, card or car" },
    { id: "card", label: "Tap a bank card at the charger" },
    { id: "other", label: "Another network's app or card", exit: true },
  ],
  remember: true,
};

const KNOWN_PARTS = new Set([
  "currencyCode",
  "free",
  "energyFee",
  "parkingFee",
  "flatFee",
  "serviceFee",
  "guestFee",
  "minFee",
  "maxFee",
  "taxes",
  "estimatedFeeOptions",
  "priceSetBy",
]);
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const amountOf = (fee) =>
  isObject(fee) && typeof fee.amount === "number" && Number.isFinite(fee.amount) && fee.amount >= 0 ? fee.amount : null;
const same = (a, b) => Math.abs(a - b) < 1e-9;
const spanText = (min) => (min % 60 === 0 ? `${min / 60} hr` : `${Math.round(min)} min`);

function clockText(min) {
  const h24 = Math.floor(min / 60) % 24;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(Math.round(min % 60)).padStart(2, "0")} ${h24 < 12 ? "AM" : "PM"}`;
}

// A fee by time as a price per hour, or null when it is not by time.
function perHourOf(fee) {
  const amount = amountOf(fee);
  if (amount === null) return null;
  if (fee.unit === "HOUR") return amount;
  if (fee.unit === "MINUTE") return amount * 60;
  return null;
}

// What the station's ports say about its speed: AC or DC, the most each port
// gives, and whether ChargePoint says their power is shared or reduced.
function portsOf(info) {
  const ports = Array.isArray(info?.portsInfo?.ports) ? info.portsInfo.ports : [];
  const kinds = new Set(
    ports.map((p) => {
      const level = String(p?.level || "").toUpperCase();
      const shown = String(p?.displayLevel || "").toUpperCase();
      if (level === "DC" || shown.startsWith("DC")) return "dc";
      if (/^L[12]$/.test(level) || shown === "AC") return "ac";
      return "?";
    }),
  );
  const level = kinds.size === 1 && !kinds.has("?") ? [...kinds][0] : null;
  // Every port's own figure, in kW: one port without one, or in another unit,
  // and the charger's speed isn't known.
  const powerOf = (p) => {
    const unit = p?.powerRange?.unit;
    const n = Number(p?.powerRange?.max);
    return /^kw$/i.test(String(unit ?? "")) && n > 0 && n < 1000 ? n : null;
  };
  const each = ports.map(powerOf);
  const powers = [...new Set(each)];
  return {
    level,
    powerKw: ports.length && !each.includes(null) && powers.length === 1 ? powers[0] : null,
    shared: typeof info?.sharedPower === "boolean" ? info.sharedPower : null,
    reduced: typeof info?.reducedPower === "boolean" ? info.reducedPower : null,
  };
}

// What a charger is, from its info, in words any network could give: its
// ports, plugs, level and power, how many are free right now, whether it's
// open, who runs it, and who may use it. Anything not given is left out.
export function about(info) {
  const ports = Array.isArray(info?.portsInfo?.ports) ? info.portsInfo.ports : [];
  const levels = { L1: "Level 1", L2: "Level 2", DC: "DC fast" };
  const kws = ports
    .map((p) => (/^kw$/i.test(String(p?.powerRange?.unit ?? "")) ? Number(p.powerRange.max) : Number.NaN))
    .filter((n) => n > 0 && n < 1000);
  const known = ports.filter((p) => p?.statusV2 || p?.status);
  const open = text(info?.openCloseStatus).toLowerCase();
  return {
    ports: ports.length || null,
    plugs: [...new Set(ports.flatMap((p) => (p?.connectorList ?? []).map((c) => text(c?.displayPlugType))))].filter(
      Boolean,
    ),
    levels: [...new Set(ports.map((p) => levels[String(p?.level).toUpperCase()]))].filter(Boolean),
    kw: kws.length ? Math.max(...kws) : null,
    kwVaries: new Set(kws).size > 1,
    free:
      known.length === ports.length && ports.length
        ? known.filter((p) => (p.statusV2 ?? p.status) === "available").length
        : null,
    open: open === "open" ? true : open === "closed" ? false : null,
    // A partner's charger names its network here, not who runs it.
    owner: text(info?.hostName === info?.network?.name ? "" : info?.hostName).replace(/\s+-\s*|\s*-\s+/g, " - "),
    everyone: info?.accessRestriction ? info.accessRestriction === "NONE" : null,
    accessibleParking: ports.some((p) => p?.parkingAccessibility && p.parkingAccessibility !== "NONE") || null,
  };
}

// What a phone keeps of a charger's info (priceCache.js): its price, shared
// by every charger with the same one, and the rest of what quote() and
// about() read. Never what's live: which ports are free, open or closed.
export function forCache(info) {
  const ports = Array.isArray(info?.portsInfo?.ports) ? info.portsInfo.ports : [];
  const partner = info?.network?.inNetwork === false;
  const price = info?.stationPrice ?? null;
  return {
    own: {
      deviceId: info?.deviceId,
      name: info?.name,
      timeZone: info?.timeZone,
      sharedPower: info?.sharedPower,
      reducedPower: info?.reducedPower,
      hostName: info?.hostName,
      accessRestriction: info?.accessRestriction,
      // Whose it is, for a partner's: quote() trusts less of its price.
      ...(partner && { network: { name: info.network.name, inNetwork: false } }),
      portsInfo: {
        ports: ports.map((p) => ({
          level: p?.level,
          displayLevel: p?.displayLevel,
          powerRange: p?.powerRange,
          parkingAccessibility: p?.parkingAccessibility,
          connectorList: (p?.connectorList ?? []).map((c) => ({ displayPlugType: c?.displayPlugType })),
        })),
      },
    },
    // Wrapped, so an older version left open in another tab can't take it for ChargePoint's own.
    shared: partner && price ? { partnerPrice: price } : price,
  };
}

export const fromCache = (own, shared) => ({ ...own, stationPrice: shared?.partnerPrice ?? shared ?? undefined });

// "Mon–Fri", "Sat, Sun": a set of days in a few words.
function daysText(days) {
  const idx = days.map((d) => DAYS.indexOf(d)).sort((a, b) => a - b);
  const runs = [];
  for (const i of idx) {
    const run = runs[runs.length - 1];
    if (run && i === run[1] + 1) run[1] = i;
    else runs.push([i, i]);
  }
  return runs
    .map(([a, b]) => (b - a >= 2 ? `${DAY_NAMES[a]}–${DAY_NAMES[b]}` : DAY_NAMES.slice(a, b + 1).join(", ")))
    .join(", ");
}

// A time-of-day list ({day, startTime, endTime, fee}, times in seconds after
// midnight, 0 to 0 meaning all day) as windows grouped by the days that share
// them, or null when an entry is not one this reader knows.
function touWindows(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const ok = (s) => Number.isInteger(s) && s >= 0 && s <= 86400 && s % 60 === 0;
  const entries = [];
  for (const e of list) {
    if (!(e?.day === "alldays" || DAYS.includes(e?.day)) || !ok(e.startTime) || !ok(e.endTime)) return null;
    // 0 to 0 is all day; 12:00 to 12:00 is nothing we can read.
    if (e.startTime === e.endTime && e.startTime !== 0) return null;
    if (amountOf(e.fee) === null || !["KWH", "HOUR", "MINUTE"].includes(e.fee.unit)) return null;
    entries.push({
      day: e.day,
      start: e.startTime / 60,
      end: e.endTime / 60,
      fee: { amount: e.fee.amount, unit: e.fee.unit },
    });
  }
  const groups = new Map();
  for (const day of DAYS) {
    const mine = entries
      .filter((e) => e.day === day || e.day === "alldays")
      .map(({ start, end, fee }) => ({ start, end, fee }))
      .sort((a, b) => a.start - b.start || a.end - b.end || a.fee.amount - b.fee.amount);
    const key = JSON.stringify(mine);
    if (!groups.has(key)) groups.set(key, { days: [], windows: mine });
    groups.get(key).days.push(day);
  }
  return [...groups.values()].map((g) => ({
    days: g.days.length === 7 ? "all" : daysText(g.days),
    windows: g.windows,
  }));
}

// When a fee is charged, on the charger's clock: [day (Monday 0), from, to] in
// minutes, `to` 0 meaning midnight; for the map to tell a charge that misses
// them all (stationArea.js judge). `list` passed touWindows. An all-day entry
// beside clock windows is the price outside them (as windowsText reads it),
// so a free window there isn't paid.
function paidHours(list) {
  const allDay = (e) => e.startTime === 0 && (e.endTime === 0 || e.endTime === 86400);
  const mine = (day) => list.filter((e) => e.day === day || e.day === "alldays");
  const clocksOf = (day) =>
    mine(day)
      .filter((e) => !allDay(e))
      .map((e) => [e.startTime / 60, e.endTime / 60, amountOf(e.fee) > 0]);
  return DAYS.flatMap((day, d) => {
    const clocks = clocksOf(day);
    const paid = clocks.filter(([, , fee]) => fee).map(([from, to]) => [d, from, to]);
    if (!mine(day).some((e) => allDay(e) && amountOf(e.fee) > 0)) return paid;
    // The paid rest of the day: the gaps between this day's windows and the
    // morning end of yesterday's that ran past midnight.
    const spans = [
      ...clocks.map(([from, to]) => [from, to > from ? to : 1440]),
      ...clocksOf(DAYS[(d + 6) % 7])
        .filter(([from, to]) => to > 0 && to <= from)
        .map(([, to]) => [0, to]),
    ];
    let reach = 0;
    for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
      if (from > reach) paid.push([d, reach, from]);
      reach = Math.max(reach, to);
    }
    if (reach < 1440) paid.push([d, reach, 0]);
    return paid;
  });
}

// Whether windows (minutes, `end` 0 meaning midnight) cover all 24 hours.
function coversDay(windows) {
  const spans = windows
    .flatMap((w) => {
      if (w.start === 0 && (w.end === 0 || w.end === 1440)) return [[0, 1440]];
      const end = w.end === 0 ? 1440 : w.end;
      return end > w.start
        ? [[w.start, end]]
        : [
            [w.start, 1440],
            [0, end],
          ];
    })
    .sort((a, b) => a[0] - b[0]);
  let reach = 0;
  for (const [from, to] of spans) {
    if (from > reach) return false;
    reach = Math.max(reach, to);
  }
  return reach >= 1440;
}

const clockOf = (w) =>
  w.start === 0 && (w.end === 0 || w.end === 1440) ? null : { start: w.start, end: w.end % 1440 };

// The one price a day-and-time list charges at every hour of every day, or
// null. ChargePoint puts an all-day entry (0 to 0) beside time windows as the
// price outside them; when it matches the windows that cover the rest of the
// day, it is one price, never an extra one on top.
function allDayFee(groups) {
  if (groups.length !== 1 || groups[0].days !== "all" || !groups[0].windows.length) return null;
  const windows = groups[0].windows;
  const fee = windows[0].fee;
  if (!windows.every((w) => same(w.fee.amount, fee.amount) && w.fee.unit === fee.unit)) return null;
  if (windows.some((w) => !clockOf(w))) return fee;
  const spans = windows
    .flatMap((w) => {
      const end = w.end === 0 ? 1440 : w.end;
      return end > w.start
        ? [[w.start, end]]
        : [
            [w.start, 1440],
            [0, end],
          ];
    })
    .sort((a, b) => a[0] - b[0]);
  let reach = 0;
  for (const [from, to] of spans) {
    if (from > reach) return null;
    reach = Math.max(reach, to);
  }
  return reach >= 1440 ? fee : null;
}

// How a list of windows reads in the preview: "C$10.00/hr 8:00 AM–12:00 AM".
function windowsText(groups, cur) {
  return groups
    .flatMap((g) =>
      g.windows
        .filter((w) => w.fee.amount > 0)
        .map((w) => {
          const clock = clockOf(w);
          const unit = w.fee.unit === "KWH" ? "/kWh" : w.fee.unit === "MINUTE" ? "/min" : "/hr";
          // An all-day entry beside clock windows is the price outside them.
          const otherTimes = !clock && g.windows.some((x) => clockOf(x)) ? "at other times" : "";
          const when = [
            clock ? `${clockText(clock.start)}–${clockText(clock.end)}` : otherTimes,
            g.days === "all" ? "" : g.days,
          ]
            .filter(Boolean)
            .join(" ");
          return `${moneyText(cur, w.fee.amount)}${unit}${when ? ` ${when}` : ""}`;
        }),
    )
    .join(", ");
}

function timeItem(perHour, label, extra = {}) {
  return {
    kind: "time",
    amount: perHour,
    unit: "hr",
    perHour,
    label,
    days: "all",
    clock: null,
    duration: { from: 0, to: Infinity },
    guest: false,
    chargingTime: false,
    energyLabel: false,
    connected: false,
    free: perHour === 0,
    section: 0,
    ...extra,
  };
}

// Fees by the hour counted from the start of the session, added up where
// they overlap: ChargePoint lists energy by the hour, parking and the fee
// while charging as separate parts of one price, so they add.
function sumTimeParts(parts) {
  const cuts = [...new Set(parts.flatMap((p) => [p.from, p.to]).filter(Number.isFinite))].sort((a, b) => a - b);
  if (cuts[0] !== 0) cuts.unshift(0);
  const tiers = [];
  cuts.forEach((from, i) => {
    const to = i + 1 < cuts.length ? cuts[i + 1] : Infinity;
    const on = parts.filter((p) => p.from <= from && p.to > from);
    const perHour = on.reduce((sum, p) => sum + p.perHour, 0);
    const last = tiers[tiers.length - 1];
    if (last && same(last.perHour, perHour)) last.to = to;
    else tiers.push({ from, to, perHour, on });
  });
  if (tiers.every((t) => t.perHour === 0)) return [];
  return tiers.map((t) =>
    timeItem(t.perHour, [...new Set(t.on.map((p) => p.label))].join(" + ") || "Station time", {
      duration: { from: t.from, to: t.to },
      chargingTime: t.on.some((p) => p.basis === "charging" || p.basis === "energy"),
      energyLabel: t.on.some((p) => p.basis === "energy"),
      connected: t.on.some((p) => p.basis === "connected"),
    }),
  );
}

// A partner's prices in one line: "$2.50/hr, $0.49 per session". `unread`: some couldn't be read.
function listedText(items, missing, cur, unread) {
  const said = items
    .filter((i) => i.amount > 0)
    .sort((a, b) => (a.kind === "idle") - (b.kind === "idle"))
    .map((i) => {
      const after =
        i.kind === "idle"
          ? ` ${i.label[0].toLowerCase()}${i.label.slice(1)}`
          : i.duration?.from
            ? ` after ${spanText(i.duration.from)}`
            : "";
      const at = i.clock ? ` ${clockText(i.clock.start)}–${clockText(i.clock.end)}` : "";
      return `${moneyText(cur, i.amount)}${i.kind === "session" ? " per session" : `/${i.unit}`}${after}${at}`;
    });
  return (
    [...said, ...missing.map((m) => m.listedAs), ...(unread ? ["a fee the app can't read"] : [])].join(", ") || "free"
  );
}

// One station's prices, for the way the user starts a charge
// (`choices.start`: "account", "card" or "other"; missing until asked).
//
// Returns { status, station, currency, read, choices, complete, missing,
// notes }:
// - status: "ready"; "partial" when a paid part is missing; "needsChoice"
//   until the user says how they start; "unsupported" when it can't be priced
//   for that choice; "invalid" when the answer has no usable price.
// - read: the price items, as readPriceText returns them for a screenshot.
// - complete: per part (energy, session, time, limits), whether a part this
//   answer doesn't list costs nothing, so the calculator's old entry is
//   replaced. For limits: no minimum or session maximum listed means none.
// - missing: paid parts that can't be entered and may apply from the start,
//   shown with what ChargePoint lists, never filled as anything.
// - caution: for a partner network's charger, what to know about its price, or
//   why there is no verdict; the map says it too.
export function quote(info, { choices = {} } = {}) {
  const sp = info?.stationPrice;
  const items = [];
  const notes = [];
  const missing = [];
  const unknown = { energy: [], session: [], time: [], other: [] };
  const ports = portsOf(info);
  // Only the networks the map lists are held to a partner's stricter rule: a
  // pasted link to another's charger reads as it always has.
  const partner = info?.network?.inNetwork === false && PARTNERS.get(text(info.network.name));
  const names = Array.isArray(info?.name) ? info.name.map(text).filter(Boolean) : [];
  const { site, code: post } = splitName(names.join(" "));
  const name = (partner ? [site, post].filter(Boolean) : names).join(" · ");
  const station = { ref: { provider: id, id: idOf(info?.deviceId) }, name, timeZone: text(info?.timeZone), ...ports };
  const result = (status, currency = null, extra = {}) => ({
    status,
    station,
    currency,
    read: {
      items,
      unread: [],
      taxIncluded: false,
      currency: currency ? (SYMBOL_OF_ISO[currency] ?? null) : null,
      currencies: currency && SYMBOL_OF_ISO[currency] ? [SYMBOL_OF_ISO[currency]] : [],
      noMark: false,
      freeAssumed: false,
      exactCurrency: true,
    },
    choices: [],
    complete: { energy: false, session: false, time: false, limits: false },
    missing,
    notes,
    ...extra,
  });

  const restricted = text(info?.accessRestriction);
  if (restricted && restricted !== "NONE")
    notes.push(
      `ChargePoint marks this charger's access as limited (${restricted.toLowerCase().replace(/_/g, " ")}). Its prices may not be for you.`,
    );
  if (!isObject(sp)) {
    notes.push("ChargePoint doesn't list a price for this charger. Check its screen or the ChargePoint app.");
    return result("invalid");
  }

  const free = sp.free === true;
  const code = typeof sp.currencyCode === "string" && /^[A-Z]{3}$/.test(sp.currencyCode) ? sp.currencyCode : null;
  const cur = (code && SYMBOL_OF_ISO[code]) || "";
  for (const key of Object.keys(sp)) if (!KNOWN_PARTS.has(key)) unknown.other.push(key);

  // A zero the owner lists outright ($0/hr while charging, no session fee) is
  // a price, unlike a zero inferred from what isn't listed.
  let ownerZero = false;

  // Energy: by the kWh (one price, or by the time of day), or by the hour.
  const timeParts = [];
  let energyListed = false;
  const energy = sp.energyFee;
  if (energy !== undefined && energy !== null) {
    if (!isObject(energy) || !Object.keys(energy).length) unknown.energy.push("energyFee");
    else {
      for (const key of Object.keys(energy))
        if (!["fixedFee", "touFeeList"].includes(key)) unknown.energy.push(`energyFee.${key}`);
      if (energy.fixedFee !== undefined) {
        const f = energy.fixedFee;
        if (f?.unit === "KWH" && amountOf(f) !== null) {
          energyListed = true;
          items.push({
            kind: "energy",
            amount: f.amount,
            unit: "kWh",
            label: "Energy",
            days: "all",
            clock: null,
            duration: null,
            section: 0,
          });
        } else if (perHourOf(f) !== null) {
          energyListed = true;
          if (perHourOf(f) === 0) ownerZero = true;
          timeParts.push({
            from: 0,
            to: Infinity,
            perHour: perHourOf(f),
            label: "Energy",
            basis: "energy",
            minute: f.unit === "MINUTE",
          });
        } else unknown.energy.push("energyFee.fixedFee");
      }
      if (energy.touFeeList !== undefined) {
        const groups = touWindows(energy.touFeeList);
        const flat = groups && allDayFee(groups);
        if (!groups) unknown.energy.push("energyFee.touFeeList");
        else if (flat?.unit === "KWH") {
          energyListed = true;
          items.push({
            kind: "energy",
            amount: flat.amount,
            unit: "kWh",
            label: "Energy",
            days: "all",
            clock: null,
            duration: null,
            section: 0,
          });
        } else if (flat) {
          energyListed = true;
          if (perHourOf(flat) === 0) ownerZero = true;
          timeParts.push({
            from: 0,
            to: Infinity,
            perHour: perHourOf(flat),
            label: "Energy",
            basis: "energy",
            minute: flat.unit === "MINUTE",
          });
        } else if (
          groups.length === 1 &&
          groups[0].days === "all" &&
          groups[0].windows.every((w) => w.fee.unit === "KWH")
        ) {
          // Prices by the clock, the same every day: the calculator's schedule.
          energyListed = true;
          for (const w of groups[0].windows) {
            items.push({
              kind: "energy",
              amount: w.fee.amount,
              unit: "kWh",
              label: "Energy",
              days: "all",
              clock: clockOf(w),
              duration: null,
              section: 0,
            });
          }
        } else {
          // Different on some days, or by the hour at some times: one schedule
          // for every day can't hold it.
          energyListed = true;
          missing.push({
            component: "energy",
            label: "Energy",
            listedAs: windowsText(groups, cur),
            addable: false,
            reason: "It changes by day or time in a way the calculator can't follow.",
          });
        }
      }
    }
  }
  if (free)
    items.push({
      kind: "energy",
      amount: 0,
      unit: "kWh",
      label: "Free charging",
      days: "all",
      clock: null,
      duration: null,
      section: 0,
    });

  // Parking. By the hour from the start, by the hour after a while, and by
  // the hour while charging are added up into station time. By the time of
  // day, after a period, or once charging stops at clock times, ChargePoint's
  // own estimates disagree about when they apply, so they are listed as
  // missing: never filled, never treated as free.
  const parking = sp.parkingFee;
  if (parking !== undefined && parking !== null) {
    if (!isObject(parking) || !Object.keys(parking).length) unknown.time.push("parkingFee");
    else {
      const known = [
        "fixedFee",
        "durationBasedFee",
        "chargingBasedFee",
        "touFeeList",
        "durationBasedTouFee",
        "chargingBasedTouFee",
      ];
      for (const key of Object.keys(parking)) if (!known.includes(key)) unknown.time.push(`parkingFee.${key}`);
      if (parking.fixedFee !== undefined) {
        const perHour = perHourOf(parking.fixedFee);
        if (perHour === null) unknown.time.push("parkingFee.fixedFee");
        else {
          if (perHour === 0) ownerZero = true;
          timeParts.push({
            from: 0,
            to: Infinity,
            perHour,
            label: "Parking",
            basis: "connected",
            minute: parking.fixedFee.unit === "MINUTE",
          });
        }
      }
      const byDuration = parking.durationBasedFee;
      if (byDuration !== undefined) {
        const first = perHourOf(byDuration?.initialFee);
        const after = perHourOf(byDuration?.nextFee);
        const span = byDuration?.initialFee?.duration;
        if (first === null || after === null || !(Number.isInteger(span) && span > 0))
          unknown.time.push("parkingFee.durationBasedFee");
        else {
          const minute = [byDuration.initialFee.unit, byDuration.nextFee.unit].includes("MINUTE");
          timeParts.push({ from: 0, to: span / 60, perHour: first, label: "Parking", basis: "connected", minute });
          timeParts.push({
            from: span / 60,
            to: Infinity,
            perHour: after,
            label: "Parking",
            basis: "connected",
            minute,
          });
        }
      }
      const byCharging = parking.chargingBasedFee;
      if (byCharging !== undefined) {
        const whileCharging = perHourOf(byCharging?.whileCharging);
        const idle = amountOf(byCharging?.whileNotCharging);
        const grace = byCharging?.gracePeriod;
        // A partner's idle fee can come without its unit: it is the charging fee's, beside it.
        const idleUnit = byCharging?.whileNotCharging?.unit ?? (partner && byCharging?.whileCharging?.unit);
        if (whileCharging === null || idle === null || !["HOUR", "MINUTE"].includes(idleUnit))
          unknown.time.push("parkingFee.chargingBasedFee");
        else {
          if (whileCharging > 0)
            timeParts.push({
              from: 0,
              to: Infinity,
              perHour: whileCharging,
              label: "Parking while charging",
              basis: "charging",
              minute: byCharging.whileCharging.unit === "MINUTE",
            });
          else ownerZero = true;
          if (idle > 0) {
            const after = Number.isInteger(grace) && grace > 0 ? ` (after a ${spanText(grace / 60)} grace period)` : "";
            items.push({
              kind: "idle",
              amount: idle,
              unit: idleUnit === "MINUTE" ? "min" : "hr",
              label: `Idle fee once charging stops${after}`,
            });
          }
        }
      }
      if (parking.touFeeList !== undefined) {
        const groups = touWindows(parking.touFeeList);
        const flat = groups && allDayFee(groups);
        if (!groups || groups.some((g) => g.windows.some((w) => w.fee.unit === "KWH")))
          unknown.time.push("parkingFee.touFeeList");
        else if (flat) {
          if (perHourOf(flat) > 0)
            timeParts.push({
              from: 0,
              to: Infinity,
              perHour: perHourOf(flat),
              label: "Parking",
              basis: "connected",
              minute: flat.unit === "MINUTE",
            });
          else ownerZero = true;
        } else if (groups.some((g) => g.windows.some((w) => w.fee.amount > 0))) {
          const paid = groups.flatMap((g) => g.windows).filter((w) => w.fee.amount > 0 && w.fee.unit !== "KWH");
          const rates = [...new Set(paid.map((w) => perHourOf(w.fee)))];
          // Paid at every hour of every day, at rates that change: it always
          // applies, so the user enters today's rate; never "doesn't apply".
          const everyHour = groups.every((g) => g.windows.every((w) => w.fee.amount > 0) && coversDay(g.windows));
          missing.push({
            needsEntry: everyHour,
            component: "time",
            label: "Parking",
            listedAs: windowsText(groups, cur),
            paidHours: paidHours(parking.touFeeList),
            perHour: rates.length === 1 ? rates[0] : null,
            addable: rates.length === 1,
            perMinute: rates.length === 1 && paid.every((w) => w.fee.unit === "MINUTE") ? paid[0].fee.amount : null,
            reason: groups.some((g) => g.windows.some((w) => !(w.fee.amount > 0)))
              ? "It's charged at some times of day only, and the calculator's station time costs the same at every hour."
              : "It changes with the time of day, and the calculator's station time costs the same at every hour.",
          });
        }
      }
      for (const key of ["durationBasedTouFee", "chargingBasedTouFee"]) {
        const part = parking[key];
        if (part === undefined) continue;
        const groups = touWindows(part?.touFeeList);
        const period = key === "durationBasedTouFee" ? part?.duration : null;
        if (
          !groups ||
          groups.some((g) => g.windows.some((w) => w.fee.unit === "KWH")) ||
          (key === "durationBasedTouFee" && !(Number.isInteger(period) && period > 0))
        ) {
          unknown.time.push(`parkingFee.${key}`);
          continue;
        }
        const paid = groups.flatMap((g) => g.windows).filter((w) => w.fee.amount > 0 && w.fee.unit !== "KWH");
        if (!paid.length) continue;
        const rates = [...new Set(paid.map((w) => perHourOf(w.fee)))];
        const also = key === "durationBasedTouFee" ? `; ChargePoint also lists a ${spanText(period / 60)} period` : "";
        missing.push({
          component: "time",
          label: "Parking",
          listedAs: `${windowsText(groups, cur)}${also}`,
          paidHours: paidHours(part.touFeeList),
          perHour: rates.length === 1 ? rates[0] : null,
          addable: rates.length === 1,
          perMinute: rates.length === 1 && paid.every((w) => w.fee.unit === "MINUTE") ? paid[0].fee.amount : null,
          reason: "ChargePoint's own estimates disagree about when it applies.",
        });
      }
    }
  }
  items.push(...sumTimeParts(timeParts));
  if (timeParts.some((p) => p.minute && p.perHour > 0))
    notes.push("Per-minute prices were turned into per-hour prices (x60).");

  // Per session: the owner's flat fee, ChargePoint's service fee, and the
  // guest fee for tapping a bank card without an account.
  const flat = sp.flatFee;
  // A partner's session fee can come as one per 24 hours.
  const perSession = flat?.unit === "SESSION" || (partner && flat?.unit === "HOUR" && flat.duration === 86400);
  const ownerSession = perSession ? amountOf(flat) : null;
  if (flat !== undefined && flat !== null) {
    if (ownerSession !== null) {
      if (ownerSession > 0)
        items.push({
          kind: "session",
          amount: ownerSession,
          unit: "session",
          label: "Session fee",
          days: "all",
          owner: true,
        });
      else ownerZero = true;
    } else if (amountOf(flat) !== 0) unknown.session.push("flatFee"); // a zero flatFee by the hour with a period is nothing
  }
  const service = amountOf(sp.serviceFee);
  const serviceOk =
    sp.serviceFee === undefined || sp.serviceFee === null || (service !== null && sp.serviceFee.unit === "SESSION");
  if (!serviceOk) unknown.session.push("serviceFee");
  const guest = amountOf(sp.guestFee);
  const guestOk =
    sp.guestFee === undefined || sp.guestFee === null || (guest !== null && sp.guestFee.unit === "SESSION");
  if (!guestOk) unknown.session.push("guestFee");

  // Taxes. "GST 5%", "GST 896063047" and "GST #80580 6569 RT0045" all name a GST.
  const taxes = [];
  if (sp.taxes !== undefined && sp.taxes !== null) {
    if (!Array.isArray(sp.taxes)) unknown.other.push("taxes");
    else
      for (const t of sp.taxes) {
        const pct = typeof t?.percent === "number" ? t.percent : NaN;
        // As ChargePoint sends them: a name, a percent, and the same figure
        // again as an amount in PERCENT.
        const shapeOk =
          isObject(t) &&
          Object.keys(t).every((k) => ["name", "percent", "amount", "unit"].includes(k)) &&
          (t.unit === undefined || t.unit === "PERCENT") &&
          (t.amount === undefined || t.amount === pct);
        if (!shapeOk || !(pct >= 0 && pct < 50)) {
          unknown.other.push("taxes");
          continue;
        }
        const nameText =
          text(t.name)
            .replace(/\s*#.*$/, "")
            .replace(/\s*\b\d{6,}\b/g, "")
            .replace(/\s*\d+(?:[.,]\d+)?\s*%/g, "")
            .trim() || "Tax";
        taxes.push({ kind: "tax", pct, label: nameText });
      }
  }

  // A minimum is per session; a maximum per session, or per a period in hours.
  const minOk =
    sp.minFee === undefined ||
    sp.minFee === null ||
    (amountOf(sp.minFee) !== null && (sp.minFee.unit === undefined || sp.minFee.unit === "SESSION"));
  if (!minOk) unknown.other.push("minFee");
  const max = sp.maxFee;
  const maxKind =
    max === undefined || max === null
      ? "none"
      : amountOf(max) === null
        ? "bad"
        : max.unit === "SESSION"
          ? "session"
          : max.unit === "HOUR" && Number.isInteger(max.duration) && max.duration > 0
            ? "period"
            : "bad";
  if (maxKind === "bad") unknown.other.push("maxFee");

  // A price needs something to stand on: an energy or parking price, a
  // session fee of the owner's, or free charging. A service fee, a guest fee,
  // a tax or a limit alone is not the price of charging.
  const basis =
    free ||
    energyListed ||
    timeParts.length > 0 ||
    missing.length > 0 ||
    items.some((i) => i.kind === "idle") ||
    ownerSession > 0;
  // A part this reader doesn't know may cost money, so with one the price
  // isn't known at all: nothing is filled, and what was read is shown so the
  // user can type it in from the charger's screen.
  const flagged = Object.values(unknown).flat();
  const listedOnly = () =>
    result("invalid", cur ? code : null, {
      caution: `Listed: ${listedText(items, missing, cur, flagged.length)}. Prices like this from other networks can be wrong here, so there's no verdict. Check the charger's screen or ${partner}'s app.`,
    });
  if (flagged.length && partner && cur) return listedOnly();
  if (flagged.length) {
    notes.push(
      `ChargePoint lists a price part this calculator can't read (${[...new Set(flagged)].join(", ")}), so nothing is filled. Enter the price from the charger's screen or the ChargePoint app.`,
    );
    return result("invalid", code && SYMBOL_OF_ISO[code] ? code : null);
  }
  if (!basis) {
    notes.push(
      "ChargePoint's answer has no price we can use for this charger. Check its screen or the ChargePoint app.",
    );
    return result("invalid", code);
  }
  if (!code && !free) {
    notes.push("ChargePoint didn't say which currency these prices are in.");
    return result("invalid");
  }
  if (code && !SYMBOL_OF_ISO[code]) {
    notes.push(`ChargePoint gives these prices in ${code}, which this calculator doesn't use.`);
    return result("invalid");
  }
  // "Free" beside a fee of the owner's can't both be true.
  if (
    free &&
    (energyListed ||
      timeParts.some((p) => p.perHour > 0) ||
      missing.length ||
      ownerSession > 0 ||
      (service !== null && service > 0) ||
      amountOf(sp.minFee) > 0)
  ) {
    notes.push(
      "ChargePoint lists this charger as free but also lists fees, so we can't tell what you'd pay. Check the charger's screen or the ChargePoint app.",
    );
    return result("invalid");
  }

  // ChargePoint's copy of a partner's price per kWh held up in all 15 checks
  // (2026-12-28), but its prices by the hour and its "free" often didn't. So
  // only one price per kWh, at every hour, gets a verdict; the rest is listed.
  const energies = items.filter((i) => i.kind === "energy");
  const sure = energies.length === 1 && energies[0].amount > 0 && !energies[0].clock;
  if (partner && (!sure || missing.length || items.some((i) => i.kind === "time"))) return listedOnly();

  // How the user starts decides the service and guest fees, so it is asked
  // whenever they could be charged.
  const startMatters = (service !== null && service > 0) || (guest !== null && guest > 0);
  const choice = START.options.find((o) => o.id === choices.start)?.id ?? null;
  const choiceList = startMatters ? [{ ...START, value: choice }] : [];
  if (startMatters && !choice) return { ...result("needsChoice", code), choices: choiceList };
  if (choice === "other") {
    notes.push("Another network's prices for this charger aren't on ChargePoint's map. Check that network's app.");
    return { ...result("unsupported", code), choices: choiceList };
  }
  if (free && choice === "card" && guest > 0) {
    notes.push(
      "The owner doesn't charge here, but a guest fee may apply when you tap a bank card, and ChargePoint doesn't say its currency. Check the charger's screen.",
    );
    return { ...result("unsupported", code), choices: choiceList };
  }

  let serviceCut = 0;
  if (service !== null && service > 0 && serviceOk) {
    let amount = service;
    const pair = SERVICE_FEE[code]?.[ports.level];
    if (choice === "account" && pair && same(service, pair.guest)) {
      amount = pair.account;
      serviceCut = pair.guest - pair.account;
      notes.push(
        `With the ChargePoint app, card or car, the service fee is ${moneyText(cur, pair.account)}; guests pay ${moneyText(cur, pair.guest)}.`,
      );
    } else if (choice === "account" && !(pair && same(service, pair.account))) {
      notes.push(
        "This is the service fee ChargePoint shows guests. With the ChargePoint app it may be lower; check the app.",
      );
    }
    items.push({ kind: "session", amount, unit: "session", label: "Service fee", days: "all" });
  }
  if (guest !== null && guest > 0 && guestOk) {
    if (choice === "card" && !free)
      items.push({ kind: "session", amount: guest, unit: "session", label: "Guest fee", days: "all" });
    // A free charger's answer names no currency, so its guest fee has none.
    else
      items.push({
        kind: "note",
        amount: guest,
        unit: "session",
        label: "Guest fee",
        noCurrency: !code,
        note: "Only when you tap a bank card without a ChargePoint account; not included.",
      });
  }
  items.push(...taxes);

  // Limits, shown, and kept on the result. A minimum and a session maximum
  // include the service fee, so with the app they are lower by the same amount:
  // the ChargePoint app showed Twin Creeks' $3.49 minimum as $3.25.
  const lessService = (n) => (n >= serviceCut ? round(n - serviceCut, 2) : n);
  const min = amountOf(sp.minFee);
  const limit = { days: "all", clock: null };
  if (min !== null && min > 0)
    items.push({ kind: "floor", amount: lessService(min), unit: "session", label: "Minimum", ...limit });
  if (maxKind === "session")
    items.push({ kind: "cap", amount: lessService(amountOf(max)), unit: "session", label: "Maximum", ...limit });
  if (maxKind === "period")
    items.push({
      kind: "cap",
      amount: amountOf(max),
      unit: null,
      line: `per ${spanText(max.duration / 60)}`,
      label: `Maximum per ${spanText(max.duration / 60)}`,
      ...limit,
    });

  // A part is complete when everything this answer says about it was read.
  // Then what it doesn't list costs nothing (and replaces the last charger's
  // entry); otherwise the user's own entry is left alone.
  const complete = {
    energy: !unknown.energy.length && !missing.some((m) => m.component === "energy"),
    session: !unknown.session.length,
    time: !unknown.time.length && !missing.some((m) => m.component === "time"),
    // A minimum or maximum this reader couldn't read made the answer invalid above.
    limits: true,
  };
  return {
    ...result(missing.length ? "partial" : "ready", code),
    choices: choiceList,
    complete,
    ownerZero,
    ...(partner && {
      caution: `This is the price in the ChargePoint app; ${partner}'s own app may differ. Tax and idle fees may be extra, and access may be limited.`,
    }),
  };
}

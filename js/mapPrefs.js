// mapPrefs.js - what the charger map keeps on this device: the filters last
// set, and which recipients the user agreed to send to for the map (the map
// tiles and each price network). Each in its own localStorage key, never in
// the prefs, as consent.js does, so a build that has never heard of the map
// can't write them back. Read back strictly: anything off is the default.
// The prices it looked up are kept apart, in priceCache.js.

import { clear as clearPriceCache } from "./priceCache.js";
import { cleanFilters } from "./stationArea.js";

export const MAP_FILTERS_KEY = "sicc.mapFilters.v1";
export const MAP_CONSENT_KEY = "sicc.mapConsent.v1";
export const MAP_KEY_KEY = "sicc.mapKey.v1";
export const INSTALL_TIP_KEY = "sicc.installTip.v1";

const ID = /^[a-z][a-z0-9-]{0,23}$/;

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw.length > 2000) return null;
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) && v.v === 1 ? v : null;
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify({ v: 1, ...value }));
    return true;
  } catch {
    return false;
  }
}

export const loadFilters = () => cleanFilters(readJson(MAP_FILTERS_KEY)?.filters);
export const saveFilters = (filters) => write(MAP_FILTERS_KEY, { filters: cleanFilters(filters) });

// Whether the map's key is open: open until the user hides it.
export const loadKeyOpen = () => readJson(MAP_KEY_KEY)?.open !== false;
export const saveKeyOpen = (open) => write(MAP_KEY_KEY, { open: Boolean(open) });

// Whether the user closed the Home Screen tip, for good.
export const installTipClosed = () => readJson(INSTALL_TIP_KEY)?.closed === true;
export const closeInstallTip = () => write(INSTALL_TIP_KEY, { closed: true });

// The ids (of `ids`) the user has not agreed to yet for the map. A network
// added in a later release is in this list until asked about on its own.
export function notAgreed(ids) {
  const given = readJson(MAP_CONSENT_KEY)?.agreed;
  const yes = given && typeof given === "object" && !Array.isArray(given) ? given : {};
  return ids.filter((id) => !(ID.test(id) && yes[id] === true));
}

// False when the yes couldn't be kept: it still counts for this visit.
export function agree(ids) {
  const given = readJson(MAP_CONSENT_KEY)?.agreed;
  const agreed = {};
  for (const [id, yes] of Object.entries(given && typeof given === "object" ? given : {}))
    if (ID.test(id) && yes === true) agreed[id] = true;
  for (const id of ids) if (ID.test(id)) agreed[id] = true;
  return write(MAP_CONSENT_KEY, { agreed });
}

export function clearMapPrefs() {
  clearPriceCache();
  try {
    localStorage.removeItem(MAP_FILTERS_KEY);
    localStorage.removeItem(MAP_CONSENT_KEY);
    localStorage.removeItem(MAP_KEY_KEY);
    localStorage.removeItem(INSTALL_TIP_KEY);
  } catch {
    /* nothing kept to clear */
  }
}

export function stopMapConsent() {
  try {
    localStorage.removeItem(MAP_CONSENT_KEY);
  } catch {
    /* nothing kept to clear */
  }
}

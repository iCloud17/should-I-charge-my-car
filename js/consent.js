// consent.js - whether the user has said this app may ask a price network
// about the chargers around them, and the answers they gave that network's
// questions ("How do you start a charge here?"). Each in its own
// localStorage key, never in the prefs: a tab left open from before the user
// said stop writes its whole prefs blob on its next keystroke, and a consent
// kept in there would come back with it.
//
// localStorage is user-editable, so what comes back is held to a strict shape
// and anything else reads as "not given". Read again before every request,
// never cached, so a stop in another tab counts at once.

// v2: Find nearby price now keeps the prices it finds, so a yes given before
// it said so (v1) is asked for again, and the old key is deleted.
export const CONSENT_KEY = "sicc.consent.v2";
export const CHOICES_KEY = "sicc.choices.v1";
const OLD_KEY = "sicc.consent.v1";

function dropOld() {
  try {
    localStorage.removeItem(OLD_KEY);
  } catch {
    /* nothing kept to drop */
  }
}
dropOld();

const ID = /^[a-z][a-z0-9-]{0,23}$/;

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw.length > 2000) return null;
    const v = JSON.parse(raw);
    return v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      v.v === 1 &&
      v.providers &&
      typeof v.providers === "object" &&
      !Array.isArray(v.providers)
      ? v
      : null;
  } catch {
    return null;
  }
}

// True when it was written; storage can be full or blocked.
function write(key, providers) {
  try {
    if (Object.keys(providers).length) localStorage.setItem(key, JSON.stringify({ v: 1, providers }));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// The providers the user has said yes to, as { [id]: true }, with anything
// that isn't exactly that left out.
function given() {
  const out = {};
  for (const [id, yes] of Object.entries(readJson(CONSENT_KEY)?.providers ?? {}))
    if (ID.test(id) && yes === true) out[id] = true;
  return out;
}

export const hasConsent = (provider) => given()[provider] === true;

// False when the yes couldn't be kept: the caller may still act on this
// one tap, but nothing later can count it. `keepsPrices`: the words the user
// agreed to said found prices are kept (v2). Without it, from a caller left
// over from before (an update half loaded), the yes isn't kept.
export function giveConsent(provider, keepsPrices) {
  if (!ID.test(provider) || keepsPrices !== true) return false;
  return write(CONSENT_KEY, { ...given(), [provider]: true }) && hasConsent(provider);
}

export function revokeConsent(provider) {
  const now = given();
  delete now[provider];
  write(CONSENT_KEY, now);
  dropOld();
}

// The remembered answers for one provider, as { [choiceId]: optionId }, kept
// only where `allowed[choiceId]` lists the option, so an answer to a question
// the provider no longer asks, or an option it no longer offers, is dropped.
export function rememberedChoices(provider, allowed) {
  const saved = readJson(CHOICES_KEY)?.providers?.[provider];
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const out = {};
  for (const [choice, option] of Object.entries(saved)) {
    // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs Safari 15.4, and the app runs on 14
    const options = Object.prototype.hasOwnProperty.call(allowed, choice) ? allowed[choice] : null;
    if (typeof option === "string" && Array.isArray(options) && options.includes(option)) out[choice] = option;
  }
  return out;
}

export function rememberChoices(provider, choices) {
  if (!ID.test(provider)) return;
  const all = readJson(CHOICES_KEY)?.providers ?? {};
  const clean = {};
  for (const [choice, option] of Object.entries(choices))
    if (ID.test(choice) && typeof option === "string" && ID.test(option)) clean[choice] = option;
  const next = {};
  for (const [id, saved] of Object.entries(all))
    if (ID.test(id) && id !== provider && saved && typeof saved === "object" && !Array.isArray(saved)) next[id] = saved;
  if (Object.keys(clean).length) next[provider] = clean;
  write(CHOICES_KEY, next);
}

// Reset everything: no consent and no remembered answer survives it.
export function clearAll() {
  try {
    localStorage.removeItem(CONSENT_KEY);
    localStorage.removeItem(OLD_KEY);
    localStorage.removeItem(CHOICES_KEY);
  } catch {
    /* nothing kept to clear */
  }
}

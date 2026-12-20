// ui.js - presentation helpers: DOM lookup, formatting, and the pure rules
// behind the widgets' keys. No charging math or persistence (calc.js, storage.js).
// Most take a value and return one so they test under node with no document.

export const $ = (id) => document.getElementById(id);

// In yen, won and rupee prices "1,500" is fifteen hundred, not 1.5. Pass the
// currency for money only: a battery size or a tax is not written that way.
const COMMA_GROUPS = new Set(["\u00A5", "\u20A9", "\u20B9"]);

export function parseNum(value, currency) {
  if (value == null) return NaN;
  // Forgive a leading currency symbol, but not stray characters: "12x3" is NaN
  // so the field clears rather than silently becoming 123.
  let s = String(value)
    .trim()
    .replace(/^(?:[\s$€£¥₹₩₽]|[RAC]\$|Fr\.?|kr)+/, "");
  if (!/^-?[\d.,]+$/.test(s)) return NaN;
  if (COMMA_GROUPS.has(currency) && /^[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}$/.test(s)) s = s.replace(/,/g, "");
  // The last separator is the decimal point, so decimal-comma locales work.
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(/,/g, ".");
  else s = s.replace(/,/g, "");
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(s)) return NaN;
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

// Prices, rates, fees and tax commit at PRICE_DIGITS, as painted: rounding $3.899
// to $3.90 can flip a close verdict, while a 4th decimal is far inside the 5% toss-up band.
export const EXACT_NUMBER_FIELDS =
  "#gasPrice, #yourRate, #sessionFee, #minCost, #maxCost, .tou-rate, .dur-rate, .tf-rate, .tax-pct";
export const PRICE_DIGITS = 3;
export function committedNumText(value, digits, currency) {
  const n = parseNum(value, currency);
  if (!Number.isFinite(n)) return "";
  const f = 10 ** digits;
  return String(Math.round(n * f) / f);
}

export function money(value, currency = "$", digits = 2) {
  if (!Number.isFinite(value)) return "-";
  const fixed = value.toFixed(digits);
  // toFixed goes exponential at 1e21; never show "$1e+60".
  if (fixed.includes("e") || fixed.includes("E")) {
    return `${currency}${Math.round(value).toLocaleString("en-US")}`;
  }
  return `${currency}${fixed}`;
}

// Escape a string for safe interpolation into innerHTML templates.
export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return "-";
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

// `current` is -1 while the caret is still in the text field. Both ends wrap.
export function nextOptionIndex(current, count, key) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const at = Number.isInteger(current) && current >= 0 && current < count ? current : -1;
  if (key === "ArrowDown") return at === -1 || at === count - 1 ? 0 : at + 1;
  if (key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  return at;
}

// "close" is for soft keyboards: phones send no arrow keys, so nothing is ever
// active and Enter would otherwise be dead over an open list.
export function enterAction(expanded, activeIndex) {
  if (!expanded) return "ignore";
  return Number.isInteger(activeIndex) && activeIndex >= 0 ? "commit" : "close";
}

// `current` is the attribute's space-separated ids, or null when it is absent.
export function describedByWith(current, id) {
  return [current, id].filter(Boolean).join(" ");
}

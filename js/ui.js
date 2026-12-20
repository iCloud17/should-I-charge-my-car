// ui.js - the presentation layer's small helpers: DOM lookup, formatting, and
// the pure interaction rules behind the widgets (which arrow key moves where,
// what Enter does).
//
// No charging math and no persistence: those are calc.js and storage.js, and
// nothing here should grow an opinion about break-even, fees or verdicts.
//
// Several of these touch no DOM at all - parseNum, money, formatDuration,
// nextOptionIndex, enterAction. That's deliberate, not a sign they're in the
// wrong file: they are rules about what the user sees and what a keystroke
// does, written as a value in and a value out so the whole module can be tested
// under node with no document.

export const $ = (id) => document.getElementById(id);

// Yen, won and rupee prices are written with thousands commas and a decimal
// point, so in those currencies "1,500" is fifteen hundred, not 1.5. Pass the
// currency for money only: a battery size or a tax is not written that way.
const COMMA_GROUPS = new Set(["\u00A5", "\u20A9", "\u20B9"]);

export function parseNum(value, currency) {
  if (value == null) return NaN;
  // Forgive a leading currency symbol / whitespace, but do NOT guess through
  // stray characters: "$3,89" and "1.000,50" are fine, "12x3" and "3.8.9" are
  // not a number and return NaN (so the field clears rather than silently
  // becoming 123 / 3.8).
  let s = String(value)
    .trim()
    .replace(/^(?:[\s$€£¥₹₩₽]|[RAC]\$|Fr\.?|kr)+/, "");
  if (!/^-?[\d.,]+$/.test(s)) return NaN; // digits + separators only
  if (COMMA_GROUPS.has(currency) && /^[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}$/.test(s)) s = s.replace(/,/g, "");
  // Whichever separator appears last is the decimal point; the other is a
  // thousands grouping. This lets decimal-comma locales enter prices.
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(/,/g, ".");
  else s = s.replace(/,/g, "");
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(s)) return NaN; // exactly one decimal point
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN; // positive-only (0 and above)
}

// What a number field holds once it is committed (blur or Enter): the number
// typed, with a decimal comma made a dot, rounded to `digits` decimals and
// trailing zeros dropped. Empty when it is no number at all, so junk never
// stays in the field.
//
// Prices, rates, fees and tax (EXACT_NUMBER_FIELDS) commit at up to
// PRICE_DIGITS decimals, the same as they are painted. Committing every field
// at 2 turned a typed $3.899 gas price into $3.90, a 0.257/kWh rate into 0.26
// and 8.875% tax into 8.88%, and that is enough to flip a close verdict. A
// fourth decimal moves a price by at most 0.0005, far inside the 5% toss-up
// band, so 3 is as many as any box keeps.
export const EXACT_NUMBER_FIELDS =
  "#gasPrice, #yourRate, #sessionFee, #minCost, #maxCost, .tou-rate, .dur-rate, .tf-rate, .tax-pct";
export const PRICE_DIGITS = 3;
export function committedNumText(value, digits, currency) {
  const n = parseNum(value, currency);
  if (!Number.isFinite(n)) return "";
  const f = Math.pow(10, digits);
  return String(Math.round(n * f) / f);
}

export function money(value, currency = "$", digits = 2) {
  if (!Number.isFinite(value)) return "-";
  const fixed = value.toFixed(digits);
  // toFixed switches to exponential for |value| >= 1e21; fall back to a plain
  // grouped number so the UI never shows "$1e+60".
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

// Arrow-key movement for a listbox, as a value in and a value out so it can be
// tested without a DOM. `current` is the active option's index, or -1 for
// "nothing active yet", which is the state a combobox sits in while the caret is
// still in the text field. Both ends wrap, so the last car in a 441-row list is
// one ArrowUp away instead of 440 ArrowDowns.
export function nextOptionIndex(current, count, key) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const at = Number.isInteger(current) && current >= 0 && current < count ? current : -1;
  if (key === "ArrowDown") return at === -1 || at === count - 1 ? 0 : at + 1;
  if (key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  return at;
}

// What Enter does in that same listbox, again as values in and a value out so
// the rule can be tested without a DOM. "commit" takes the active option.
// "close" dismisses a list the user can see but has nothing active in, which is
// every soft keyboard: phones send no arrow keys, so activeIndex never leaves
// -1 and Enter would otherwise be a dead key over an open list. "ignore" hands
// the key back to the page when the list is not showing.
export function enterAction(expanded, activeIndex) {
  if (!expanded) return "ignore";
  return Number.isInteger(activeIndex) && activeIndex >= 0 ? "commit" : "close";
}

// An aria-describedby value with `id` added after the ids it already lists,
// which `current` holds space separated (null when the attribute is absent).
export function describedByWith(current, id) {
  return [current, id].filter(Boolean).join(" ");
}

// priceText.js - reads a charger's prices out of text: the words read off a
// screenshot on this phone, or text the user pasted (for example copied with
// iPhone Live Text). Pure: no DOM, no OCR, no network.
//
// Two steps, each testable on its own:
//   readPriceText(text)              what each price line says and what it is for
//   planPriceFill(read, appCurrency) what the calculator can fill from that, what
//                                    it can only show, and what to double-check
//
// The rule: fill only what maps exactly onto the calculator's own fields, show
// everything else, and never treat an amount that could not be read as zero or
// as some other number. OCR turned "$2.25" into "3225" on a real ChargePoint
// screenshot, so a number only counts as a price when it carries a currency or
// a price unit (/kWh, /session, /hr, /min).

// Currency marks as they appear on screens, and the calculator's symbol for
// each. Longest first, so "US$" wins over "$" and "Fr." over "Fr".
const CURRENCIES = [
  ["US$", "$"],
  ["AU$", "A$"],
  ["CA$", "C$"],
  ["R$", "R$"],
  ["A$", "A$"],
  ["C$", "C$"],
  ["USD", "$"],
  ["EUR", "€"],
  ["GBP", "£"],
  ["CHF", "Fr"],
  ["CAD", "C$"],
  ["AUD", "A$"],
  ["JPY", "¥"],
  ["INR", "₹"],
  ["KRW", "₩"],
  ["SEK", "kr"],
  ["NOK", "kr"],
  ["DKK", "kr"],
  ["BRL", "R$"],
  ["RUB", "₽"],
  ["Fr.", "Fr"],
  ["Fr", "Fr"],
  ["kr", "kr"],
  ["Rs.", "₹"],
  ["Rs", "₹"],
  ["$", "$"],
  ["€", "€"],
  ["£", "£"],
  ["¥", "¥"],
  ["₹", "₹"],
  ["₩", "₩"],
  ["₽", "₽"],
];
const CURRENCY_OF = new Map(CURRENCIES);
// The ISO code a mark names, where it names one. A bare "$", "kr" or "¥" is
// left without one: it may be any of several currencies.
const ISO_OF = new Map([
  ["US$", "USD"],
  ["USD", "USD"],
  ["AU$", "AUD"],
  ["A$", "AUD"],
  ["AUD", "AUD"],
  ["CA$", "CAD"],
  ["C$", "CAD"],
  ["CAD", "CAD"],
  ["R$", "BRL"],
  ["BRL", "BRL"],
  ["EUR", "EUR"],
  ["€", "EUR"],
  ["GBP", "GBP"],
  ["£", "GBP"],
  ["CHF", "CHF"],
  ["Fr", "CHF"],
  ["Fr.", "CHF"],
  ["JPY", "JPY"],
  ["INR", "INR"],
  ["₹", "INR"],
  ["Rs", "INR"],
  ["Rs.", "INR"],
  ["KRW", "KRW"],
  ["₩", "KRW"],
  ["SEK", "SEK"],
  ["NOK", "NOK"],
  ["DKK", "DKK"],
  ["RUB", "RUB"],
  ["₽", "RUB"],
]);
// "USD $0.27", "CAD $0.27": a code just before a bare "$" names that dollar.
const CODE_BEFORE_DOLLAR = /\b(USD|CAD|AUD|US|CA|AU)\s*$/;
// "$0.27/kWh CAD", "$0.27 (USD)": a code just after a price (and its unit)
// names its currency too.
const CODE_AFTER = /^\s*\(?\s*(USD|CAD|AUD|EUR|GBP|CHF|JPY|INR|KRW|SEK|NOK|DKK|BRL|RUB)\s*\)?(?![A-Za-z])/;
const DOLLAR_OF_CODE = {
  USD: ["$", "USD"],
  US: ["$", "USD"],
  CAD: ["C$", "CAD"],
  CA: ["C$", "CAD"],
  AUD: ["A$", "AUD"],
  AU: ["A$", "AUD"],
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CUR_ALT = CURRENCIES.map(([mark]) => esc(mark)).join("|");
const NUM = "[\\dOo]{1,5}(?:[.,][\\dOo]{1,4})?";

// A currency mark then a number: "$0.27", "€ 0,59", "USD 2.00". OCR reads a
// "$" as "S" often enough that "S0.27" counts too, but only before a decimal
// amount, so a word that starts with S never does.
const PRICE_BEFORE = new RegExp(`(${CUR_ALT})\\s?(${NUM})`, "g");
const PRICE_S_FOR_DOLLAR = /S(\d{1,4}[.,]\d{2})(?!\d)/g;
// A number then a currency mark: "0,59 €", "3,50 kr".
const PRICE_AFTER = /(\d{1,5}(?:[.,]\d{1,4})?)\s?(€|£|kr|Fr\.?|CHF|EUR|GBP|SEK|NOK|DKK|USD|CAD|AUD|₽|₹|¥)(?![A-Za-z])/g;
// UK pence: "79p/kWh", "79p per kWh".
const PRICE_PENCE = /(\d{1,3}(?:[.,]\d{1,2})?)\s?p(?=\s*(?:\/|per\b))/g;
// A bare number with a price unit, when OCR dropped the currency: "0.27/kWh".
const PRICE_UNIT_ONLY = /(\d{1,4}[.,]\d{1,4})(?=\s*(?:\/|per\s)\s*(?:k\s?W+\s?h|session|hr|hour|min))/gi;

const UNIT_AFTER =
  /^\s*(?:\/|per\b|a\b)?\s*(k\s?W+\s?h|kilowatt[- ]?hours?|sessions?|sess\b|charges?\b|visits?\b|hours?\b|hrs?\b|h\b|minutes?\b|mins?\b)/i;
const PERCENT = /(\d{1,2}(?:[.,]\d{1,3})?)\s?%/g;

// Idle-fee words that can only mean time after charging. "Parking" alone can
// mean either, so it is kept apart (see `parkingOnly`).
const AFTER_CHARGING =
  /\bidle\b|overstay|over-stay|blocking|\bgrace\b|occupan|\bdwell|after (?:charging|the session|session)|late fee/i;

// Words that say what a price is for. Checked against the price's own line and
// the label lines just above it, because a screen often puts the label on one
// line and the amount on the next ("Maximum cost" over "$10.25/session").
const WORDS = {
  cap: /\bmax(?:imum)?\b/i,
  floor: /\bminimum\b|\bmin\.?\s+(?:cost|fee|charge|price|amount|spend)\b/i,
  idle: new RegExp(`${AFTER_CHARGING.source}|\\bparking\\b`, "i"),
  reserve: /reserv|deposit|pre-?auth|authori[sz]ation|\bhold\b/i,
  guest: /non-?members?|\bguests?\b|pay as you go|ad[ -]?hoc|without (?:a )?membership|walk-?up/i,
  member: /\bmembers?\b|membership|subscri|\bplan\b|\bpass\+?\b|loyalty/i,
  sessionFee:
    /session|service|connection|connect\b|\bstart|\bflat\b|transaction|plug-?in|activation|\baccess\b|initiation|unlock/i,
  tax: /\btax(?:es)?\b|\bvat\b|\bgst\b|\bhst\b|\bpst\b|\bqst\b|\bmwst\b|\bust\b/i,
  taxIncluded:
    /\b(?:incl(?:\.|uded|udes|uding|usive)?|inc\.|include[sd]?|inkl\.?)\s*(?:of\s*)?(?:all\s*)?(?:\d{1,2}(?:[.,]\d{1,3})?\s?%\s*)?(?:vat|tax|taxes|gst|hst|mwst|ust)\b|\b(?:vat|tax|taxes|gst|hst|mwst|ust)\b[^.\n]{0,15}?\b(?:incl(?:\.|uded|usive)?|inkl\.?|included)(?![a-z])/i,
  // "Taxes not included", "excl. VAT", "plus tax": the opposite of included.
  taxNegated: /\b(?:not|excl\.?|excluding|excludes?|exclusive|without|plus)\b|\+\s*(?:tax|vat|gst)\b/i,
  // A fee by the hour for the time spent charging, not after it.
  whileCharging: /\b(?:while|during)\s+(?:charging|connected|plugged in)\b/i,
  connected: /connected|plugged|station time|time rate|per hour|hourly|plug-?in time/i,
  chargingTime: /while charging|charging time|time charging|during charging|\benergy\b/i,
  cost: /\b(?:fee|fees|cost|price|rate|tax|vat|minimum|maximum)\b/i,
};

const DAYS_ALL = /\b(?:all days|every ?day|daily|7 days|all week|mon(?:day)?\s*(?:-|to)\s*sun(?:day)?)\b/i;
const DAY = "(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?";
const DAYS_SOME = new RegExp(`\\b${DAY}\\s*(?:-|to)\\s*${DAY}\\b|\\b(?:weekdays?|weekends?)\\b|\\b${DAY}\\b`, "i");

const TIME = "(\\d{1,2}(?::\\d{2})?\\s*[AaPp]\\.?\\s*[Mm]\\.?|\\d{1,2}:\\d{2}|midnight|noon)";
// The start may be a bare hour when the end says AM or PM ("4-9 PM").
const TIME_START = "(\\d{1,2}(?::\\d{2})?(?:\\s*[AaPp]\\.?\\s*[Mm]\\.?)?|midnight|noon)";
const CLOCK_RANGE = new RegExp(`${TIME_START}\\s*(?:-|to|until)\\s*${TIME}`, "i");
const HAS_MERIDIEM = /[ap]\.?\s*m\.?$/i;
const ALL_DAY = /\b(?:all day|24 ?hours?|24\/7|anytime|any time)\b/i;

const DUR_UNIT = "(h|hr|hrs|hour|hours|min|mins|minute|minutes)\\b";
const DUR_AFTER_FIRST = new RegExp(
  `\\b(?:after|beyond|over|then)\\s+(?:the\\s+)?first\\s+(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}`,
  "i",
);
const FREE_FIRST = new RegExp(
  `\\bfree\\b[^$€£\\d]{0,25}?\\bfirst\\s+(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}|\\bfirst\\s+(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}\\s*(?:are\\s+|is\\s+)?free\\b`,
  "i",
);
const DUR_FIRST = new RegExp(`\\b(?:first|up to|for the first)\\s+(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}`, "i");
const DUR_AFTER = new RegExp(`\\b(?:after|over|beyond|from)\\s+(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}`, "i");
const DUR_RANGE = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(?:-|to)\\s*(\\d+(?:[.,]\\d+)?)\\s*${DUR_UNIT}`, "i");
const DUR_PLUS = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*\\+\\s*${DUR_UNIT}`, "i");
const DUR_THEREAFTER = /\bthereafter\b|\bafter that\b|\bafterwards\b|\beach additional\b|\bafter\s*$/i;

// --- Matching without lookbehind -------------------------------------------
//
// Several patterns must not start right after a certain character: a price
// is not the tail of a word ("US$" is a mark, "BUS 2" is not) or of a longer
// number. That is a one-character lookbehind, which Safari before 16.4 cannot
// parse, and this module is part of the app's start-up, so one would stop the
// whole calculator loading there. Instead each pattern keeps the characters it
// may not follow, and scan() skips a match that starts after one of them and
// looks again one character on, which finds exactly what the lookbehind did.
const NOT_AFTER = {
  priceBefore: /[A-Za-z]/,
  sForDollar: /[A-Za-z0-9]/,
  number: /[\d.,]/,
  unitOnly: /[\d.,$€£¥₹₩₽A-Za-z]/,
  clock: /[\d.,$€£]/,
  duration: /[\d.:$€£]/,
};

function* scan(text, re, notAfter) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (let m = g.exec(text); m; m = g.exec(text)) {
    if (m.index > 0 && notAfter.test(text[m.index - 1])) {
      g.lastIndex = m.index + 1;
      continue;
    }
    yield m;
    if (m[0] === "") g.lastIndex += 1;
  }
}

// The first match scan() accepts, or null, like String.prototype.match.
function firstMatch(text, re, notAfter) {
  for (const m of scan(text, re, notAfter)) return m;
  return null;
}

const toNumber = (s) => Number(String(s).replace(/[Oo]/g, "0").replace(",", "."));
// A price of "1,500" is fifteen hundred in one country and one and a half in
// another, so it is read as neither, and its line as unread.
const grouped = (s) => /^[1-9]\d{0,2},\d{3}$/.test(String(s).replace(/[Oo]/g, "0"));
const moneyNumber = (s) => (grouped(s) ? NaN : toNumber(s));
const hasGroupedPrice = (line) =>
  line.includes(",") &&
  [
    ...[...scan(line, PRICE_BEFORE, NOT_AFTER.priceBefore)].map((m) => m[2]),
    ...[...scan(line, PRICE_AFTER, NOT_AFTER.number)].map((m) => m[1]),
    ...[...scan(line, PRICE_UNIT_ONLY, NOT_AFTER.unitOnly)].map((m) => m[1]),
  ].some(grouped);
const minutesOf = (n, unit) => (/^h/i.test(unit) ? n * 60 : n);

// Minutes after midnight for "4:00 PM", "16:00", "4pm", "midnight", "noon".
function clockMinutes(text) {
  const t = text.trim().toLowerCase();
  if (t === "midnight") return 0;
  if (t === "noon") return 720;
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/);
  if (!m) return NaN;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (min > 59) return NaN;
  if (m[3]) {
    // "14am" is a misread: with AM or PM the hour is 1 to 12.
    if (h < 1 || h > 12) return NaN;
    if (h === 12) h = 0;
    if (m[3] === "p") h += 12;
  }
  // 24:00 is the end of the day; nothing comes after it.
  if (h > 24 || (h === 24 && min > 0)) return NaN;
  return h * 60 + min;
}

// "Min." or "Min:" right before another price labels that price; it is not
// this one's unit. A per-minute unit comes after "/" or "per".
const MIN_LABEL_AHEAD = /^\s*min(?:imum)?\b\.?\s*:?\s*(?:[$€£¥₹₩₽]|[A-Z]{2,3}\$|\d)/i;

function unitOf(text) {
  const m = text.match(UNIT_AFTER);
  if (!m) return { unit: null, length: 0 };
  if (MIN_LABEL_AHEAD.test(text)) return { unit: null, length: 0 };
  const u = m[1].toLowerCase().replace(/\s/g, "");
  const unit =
    /^k/.test(u) || /^kilowatt/.test(u)
      ? "kWh"
      : /^(sess|charge|visit)/.test(u)
        ? "session"
        : /^(h|hr|hour)/.test(u)
          ? "hr"
          : "min";
  return { unit, length: m[0].length };
}

// Every price on one line, left to right, with its currency and unit.
export function findPrices(line) {
  const found = [];
  const add = (index, length, amount, currency, mark = null, iso = mark ? (ISO_OF.get(mark) ?? null) : null) => {
    if (!Number.isFinite(amount)) return;
    if (found.some((p) => index < p.end && index + length > p.index)) return;
    const rest = line.slice(index + length);
    let after = unitOf(rest);
    // Part of a longer number ("$1,000.00" read as $1) or a misread digit
    // ("$2.2S"): not a price, so the line is reported as unread.
    if (/^[.,]\d/.test(rest) || (/^[A-Za-z0-9]/.test(rest) && !after.unit && !MIN_LABEL_AHEAD.test(rest))) return;
    let length2 = after.length;
    let clash = null;
    const code = rest.slice(after.length).match(CODE_AFTER);
    if (code) {
      const symbol = SYMBOL_OF_ISO[code[1]];
      // The code names this price's currency when it can be the mark's: a bare
      // "$" is any dollar, "kr" any krona. A mark that already names one keeps
      // it, and the two are checked against each other below.
      if (!iso && (currency === null || currency === symbol || (currency === "$" && DOLLAR_CODES.has(code[1])))) {
        iso = code[1];
        currency = symbol;
      } else if (iso !== code[1]) {
        // "C$0.27/kWh USD", "$0.27/kWh EUR": the mark and the code disagree,
        // so this price's currency is in doubt, and so is every price's.
        clash = [iso ?? currency ?? mark, code[1]];
      }
      length2 += code[0].length;
      if (!after.unit) {
        const unitAfterCode = unitOf(rest.slice(length2));
        if (unitAfterCode.unit) after = { unit: unitAfterCode.unit, length: 0 };
        length2 += unitAfterCode.length;
      }
    }
    found.push({
      index,
      end: index + length + length2,
      amount,
      currency,
      mark,
      iso,
      unit: after.unit,
      ...(clash ? { clash } : {}),
    });
  };
  for (const m of scan(line, PRICE_BEFORE, NOT_AFTER.priceBefore)) {
    if (!/\d/.test(m[2])) continue;
    const code = m[1] === "$" ? line.slice(0, m.index).match(CODE_BEFORE_DOLLAR)?.[1] : null;
    if (code)
      add(
        m.index,
        m[0].length,
        moneyNumber(m[2]),
        DOLLAR_OF_CODE[code][0],
        DOLLAR_OF_CODE[code][1],
        DOLLAR_OF_CODE[code][1],
      );
    else add(m.index, m[0].length, moneyNumber(m[2]), CURRENCY_OF.get(m[1]), m[1]);
  }
  for (const m of scan(line, PRICE_S_FOR_DOLLAR, NOT_AFTER.sForDollar))
    add(m.index, m[0].length, moneyNumber(m[1]), "$");
  for (const m of scan(line, PRICE_AFTER, NOT_AFTER.number)) {
    add(m.index, m[0].length, moneyNumber(m[1]), CURRENCY_OF.get(m[2].replace(/\.$/, "")) || m[2], m[2]);
  }
  for (const m of scan(line, PRICE_PENCE, NOT_AFTER.number)) add(m.index, m[0].length, toNumber(m[1]) / 100, "£");
  for (const m of scan(line, PRICE_UNIT_ONLY, NOT_AFTER.unitOnly)) add(m.index, m[0].length, moneyNumber(m[1]), null);
  return found.sort((a, b) => a.index - b.index);
}

function clockWindow(text) {
  if (ALL_DAY.test(text)) return null;
  const m = firstMatch(text, CLOCK_RANGE, NOT_AFTER.clock);
  if (!m) return null;
  let end = clockMinutes(m[2]);
  let start = clockMinutes(m[1]);
  // A start with no AM/PM ("4:00-9:00 PM", "4-9 PM") takes the end's, and is
  // the morning when that would put it after the end ("11-2 PM").
  const named = /midnight|noon/i;
  if (!HAS_MERIDIEM.test(m[1].trim()) && !named.test(m[1]) && HAS_MERIDIEM.test(m[2].trim())) {
    const pm = /p/i.test(m[2].match(HAS_MERIDIEM)[0]);
    start = clockMinutes(`${m[1].trim()} ${pm ? "pm" : "am"}`);
    if (pm && start > end && end !== 0) start = clockMinutes(`${m[1].trim()} am`);
  } else if (!m[1].includes(":") && !HAS_MERIDIEM.test(m[1].trim()) && !named.test(m[1])) {
    return null; // a bare number then a 24-hour time is not a clock range
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { invalid: true };
  // "9am-9am" is all day or a misread; either way it isn't a window to fill.
  if (start === end % 1440 && start !== 0) return { invalid: true };
  if (end === 0) end = 1440;
  return { start: start % 1440, end };
}

function durationWindow(text) {
  let m = firstMatch(text, DUR_RANGE, NOT_AFTER.duration);
  if (m) return { from: minutesOf(toNumber(m[1]), m[3]), to: minutesOf(toNumber(m[2]), m[3]) };
  // "after the first 2 hours" starts at 2 hours, so it is tried before "first 2 hours".
  m = text.match(DUR_AFTER_FIRST);
  if (m) return { from: minutesOf(toNumber(m[1]), m[2]), to: Infinity };
  m = text.match(DUR_AFTER);
  if (m) return { from: minutesOf(toNumber(m[1]), m[2]), to: Infinity };
  m = text.match(DUR_FIRST);
  if (m) return { from: 0, to: minutesOf(toNumber(m[1]), m[2]) };
  m = firstMatch(text, DUR_PLUS, NOT_AFTER.duration);
  if (m) return { from: minutesOf(toNumber(m[1]), m[2]), to: Infinity };
  if (DUR_THEREAFTER.test(text)) return { thereafter: true };
  return null;
}

function daysOf(text) {
  if (DAYS_ALL.test(text)) return "all";
  const m = text.match(DAYS_SOME);
  return m ? m[0] : "all";
}

// Minutes of a "free for the first N" period in `text`, or null.
function freeMinutes(text) {
  const m = text.match(FREE_FIRST);
  if (!m) return null;
  return m[1] ? minutesOf(toNumber(m[1]), m[2]) : minutesOf(toNumber(m[3]), m[4]);
}

// Words that name a price. Text between two prices on one line that holds one
// is the next price's label ("Session fee $1.00 Idle fee $0.40/min"); without
// one it qualifies the price before it ("$1.00/hr for the first 2 hrs, ...").
const NAMES_A_PRICE = new RegExp(
  [
    WORDS.cost,
    WORDS.idle,
    WORDS.member,
    WORDS.guest,
    WORDS.reserve,
    WORDS.cap,
    WORDS.floor,
    /\benergy\b|\bkwh\b|\bsession\b|\bservice\b/i,
    /(?:^|[^\d\s/])\s*\bmin(?:imum)?\b\.?\s*:?\s*$/i,
  ]
    .map((r) => r.source)
    .join("|"),
  "i",
);

// The label lines a price belongs to: the nearest two non-price lines above it.
const nearestLabels = (buffer) => buffer.slice(-2).join(" ");

// Name a price by the label that says what it is, for the preview.
function labelFor(buffer, local) {
  const own = local
    .replace(/[^\p{L}\p{N}%:\-+ ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const above = [...buffer].reverse().find((l) => WORDS.cost.test(l) && !/\d/.test(l));
  if (above && (WORDS.cap.test(above) || WORDS.floor.test(above) || !WORDS.cost.test(own))) return above.trim();
  return own || (above ? above.trim() : "");
}

// "Min." or "Minimum" as the label right before an amount, or alone on the
// label line above it. Not "30 min" or "/min", which are durations and units.
const MIN_LABEL_BEFORE = /(?:^|[^\d/\s])\s*\bmin(?:imum)?\b\.?\s*:?\s*$/i;
const MIN_LABEL_LINE = /^\W*min(?:imum)?\b\.?\W*$/i;

// What one price is for, from its unit and the words around it. `before` is
// the text right before the amount and `labelLine` the label line above it.
function classify(price, ctx, before = "", labelLine = "") {
  const memberOnly = WORDS.member.test(ctx) && !WORDS.guest.test(ctx);
  if (WORDS.cap.test(ctx)) return "cap";
  if (WORDS.floor.test(ctx) || MIN_LABEL_BEFORE.test(before) || MIN_LABEL_LINE.test(labelLine)) return "floor";
  if (WORDS.reserve.test(ctx)) return "reserve";
  if (price.unit === "kWh") return memberOnly ? "member" : "energy";
  if (price.unit === "hr" || price.unit === "min") {
    if (WORDS.idle.test(ctx) && (AFTER_CHARGING.test(ctx) || !WORDS.whileCharging.test(ctx))) return "idle";
    return memberOnly ? "member" : "time";
  }
  if (WORDS.idle.test(ctx)) return "idle";
  if (price.unit === "session" || WORDS.sessionFee.test(ctx)) return memberOnly ? "member" : "session";
  return "unknown";
}

export function normalizeText(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[‐-―−]/g, "-")
    .replace(/[“”«»]/g, '"')
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
}

// The most text read as a charger's prices. A price screen is a few hundred
// characters; a whole pasted page could hold up a phone for seconds.
export const MAX_PRICE_TEXT = 10000;

// What the text says: every price with what it is for, every tax, and the cost
// lines whose amount could not be read. Text over MAX_PRICE_TEXT is not read:
// it gives nothing, with tooLong set.
export function readPriceText(text) {
  if (String(text ?? "").length > MAX_PRICE_TEXT) return { ...readPriceText(""), tooLong: true };
  const lines = normalizeText(text);
  const items = [];
  const unread = [];
  let buffer = [];
  let lastTo = { energy: 0, time: 0 };
  let taxIncluded = false;
  let pendingFree = null; // a "first N free" line waiting for the price that follows it
  let freeAssumed = false;
  // A label line between two price lines starts a new section: "Energy rate"
  // over one hourly price and "Parking" over another are two fees, where
  // "$1.00/hr for the first 2 hrs" then "$5.00/hr after" on the next line is
  // one fee in two tiers.
  let section = 0;
  let sawPrice = false;
  let lastLead = null;
  let lastKind = null;
  let lastParkingOnly = false;

  const taxItem = (pct, label, ctx, line) => ({
    kind: WORDS.taxIncluded.test(ctx) && !WORDS.taxNegated.test(ctx) ? "taxIncluded" : "tax",
    pct,
    label,
    line,
    // "Local tax not included 9%": this tax is added even where another is in the prices.
    added: WORDS.taxNegated.test(line),
  });

  for (const line of lines) {
    const prices = findPrices(line);
    const percents = [...scan(line, PERCENT, NOT_AFTER.number)];
    if (WORDS.taxIncluded.test(line) && !WORDS.taxNegated.test(line)) taxIncluded = true;
    // A line with a price that can't be read for sure is unread as a whole:
    // guessing which of its prices the label belongs to could invent a limit.
    const ambiguous = hasGroupedPrice(line);

    if (
      !prices.length &&
      !ambiguous &&
      percents.length &&
      (WORDS.tax.test(line) || WORDS.tax.test(nearestLabels(buffer)))
    ) {
      const ctx = `${nearestLabels(buffer)} ${line}`;
      for (const p of percents) {
        const label =
          line
            .slice(0, p.index)
            .replace(/[^\p{L}\p{N}]+$/u, "")
            .trim() ||
          nearestLabels(buffer).trim() ||
          "Tax";
        items.push(taxItem(toNumber(p[1]), label, ctx, line));
      }
      buffer = [];
      continue;
    }

    if (!prices.length || ambiguous) {
      const free = freeMinutes(line);
      if (free !== null) pendingFree = free;
      const amountUnderLabel =
        /^[^A-Za-z]*\d[^A-Za-z]*$/.test(line) &&
        buffer.length > 0 &&
        WORDS.cost.test(buffer[buffer.length - 1]) &&
        !/\d/.test(buffer[buffer.length - 1]);
      const limitLabel = /^\W*(?:min|max)(?:imum)?\b\.?/i.test(line);
      if (
        ambiguous ||
        ((WORDS.cost.test(line) || amountUnderLabel || limitLabel) &&
          /\d{2,}|\d[.,]\d/.test(line) &&
          !firstMatch(line, CLOCK_RANGE, NOT_AFTER.clock) &&
          free === null)
      ) {
        // A cost line whose amount could not be read. Its label belongs to that
        // amount, so it does not label the next price.
        const label =
          [...buffer, line].reverse().find((l) => WORDS.cost.test(l) && !/\d/.test(l)) ||
          line.slice(0, line.search(/\d/)).replace(/[^\p{L}\p{N}]+$/u, "") ||
          line;
        unread.push({ label: label.trim(), line });
        buffer = [];
        continue;
      }
      buffer.push(line);
      continue;
    }

    const above = nearestLabels(buffer);
    // "Energy $1.50/hr" then "Parking while charging $5/hr after 4 hours": the
    // second line names another fee before its price, so it is another section
    // too. A line that leads with no name ("then $5/hr") or the same one
    // continues the fee above.
    const lead = line.slice(0, prices[0].index).match(NAMES_A_PRICE)?.[0]?.toLowerCase() ?? null;
    // "Parking $1.00/hr for the first 2 hrs" then "$5.00/hr after": a line
    // with no name of its own goes on with the fee above it.
    const continues = sawPrice && !buffer.length && lead === null;
    if (sawPrice && (buffer.length || (lead !== null && lead !== lastLead))) section += 1;
    if (lead !== null || buffer.length) lastLead = lead;
    sawPrice = true;
    // Which price on the line owns the text between two prices (see NAMES_A_PRICE).
    const between = prices.slice(1).map((p, i) => line.slice(prices[i].end, p.index));
    const nextOwns = between.map((t) => NAMES_A_PRICE.test(t));
    prices.forEach((price, i) => {
      if (i > 0 && nextOwns[i - 1]) section += 1;
      const lineStart = i === 0 ? 0 : prices[i - 1].end;
      const before = i === 0 || nextOwns[i - 1] ? line.slice(lineStart, price.index) : "";
      const after = i + 1 < prices.length ? (nextOwns[i] ? "" : between[i]) : line.slice(price.end);
      const local = `${before} ${after}`.trim();
      const ctx = `${above} ${local}`;
      let kind = classify(price, ctx, before, buffer[buffer.length - 1] ?? "");
      if (i === 0 && continues && kind === "time" && lastKind === "idle") kind = "idle";
      const item = {
        kind,
        amount: price.amount,
        currency: price.currency,
        mark: price.mark,
        iso: price.iso,
        clash: price.clash ?? null,
        section,
        // The words around the price, kept to tell a session's limit from a
        // period's ("Maximum per 5 hours" on the line above "$25").
        context: ctx,
        unit: price.unit,
        perHour: price.unit === "min" ? price.amount * 60 : price.unit === "hr" ? price.amount : null,
        label: labelFor(buffer, before),
        line,
        days: daysOf(ctx),
        clock: null,
        badClock: false,
        duration: null,
        guest: WORDS.guest.test(ctx),
        chargingTime: WORDS.chargingTime.test(ctx),
        // ChargePoint lists a by-the-hour price under "Energy rate" when the
        // energy itself is billed by charging time, not by kWh.
        energyLabel: /\benergy\b/i.test(ctx),
        connected: WORDS.connected.test(ctx),
        // An idle fee named only "Parking" may be charged while charging too.
        parkingOnly: kind === "idle" && (WORDS.idle.test(ctx) ? !AFTER_CHARGING.test(ctx) : lastParkingOnly),
      };
      const clock = clockWindow(ctx);
      if (clock?.invalid) item.badClock = true;
      else item.clock = clock;
      if (kind === "energy" || kind === "time") {
        // "Free for the first 2 hours, then $2.00/hr" on one line, or a
        // "First 2 hours free" line above a price.
        const freeHere = freeMinutes(before);
        let d = freeHere === null ? durationWindow(local) || durationWindow(above) : { thereafter: true };
        const free = freeHere ?? (!d || d.thereafter ? pendingFree : null);
        if (free !== null) {
          if (freeHere === null) freeAssumed = true;
          items.push({
            ...item,
            amount: 0,
            perHour: item.perHour === null ? null : 0,
            label: "Free period",
            duration: { from: 0, to: free },
            free: true,
          });
          lastTo[kind] = free;
          pendingFree = null;
          d = { thereafter: true };
        }
        if (d && d.thereafter) item.duration = { from: lastTo[kind], to: Infinity };
        else if (d) item.duration = d;
        if (item.duration && Number.isFinite(item.duration.to)) lastTo[kind] = item.duration.to;
      }
      items.push(item);
      lastKind = kind;
      lastParkingOnly = item.parkingOnly;
    });

    // A percentage on a price line: a tax if it says so, otherwise shown only.
    for (const p of percents) {
      if (WORDS.tax.test(line))
        items.push(
          taxItem(
            toNumber(p[1]),
            line
              .slice(p.index + p[0].length)
              .replace(/[^\p{L} ]/gu, " ")
              .trim() || "Tax",
            line,
            line,
          ),
        );
      else items.push({ kind: "percent", pct: toNumber(p[1]), label: "", line });
    }
    buffer = [];
  }
  if (pendingFree !== null)
    unread.push({ label: "Free period", line: lines.find((l) => freeMinutes(l) !== null) || "" });

  // A screen that prints a currency mark prints it on every price, so where
  // some prices have one, an amount without one is a misread ("$" read as "3").
  const hasMark = items.some((i) => i.currency);
  const kept = [];
  for (const i of items) {
    if (hasMark && i.amount !== undefined && !i.currency && !i.free)
      unread.push({ label: i.label || "Price", line: i.line });
    else kept.push(i);
  }
  const { currency, currencies, exact } = currencyOfItems(kept);
  const noMark = !hasMark && kept.some((i) => i.amount !== undefined && !i.free);
  // A minimum or maximum the screen shows but OCR couldn't read: the preview
  // asks about it before Apply, since a short charge may cost it.
  // One for a period, some days or hours, or an idle fee is only shown, the
  // same as when it is read.
  const unreadLimits = unread
    .filter(
      (u) =>
        WORDS.cap.test(`${u.label} ${u.line}`) ||
        WORDS.floor.test(`${u.label} ${u.line}`) ||
        MIN_LABEL_LINE.test(u.label),
    )
    .filter((u) => !limitIsScoped(`${u.label} ${u.line}`) && isMoneyLimit(u))
    .map((u) => ({
      kind: WORDS.cap.test(`${u.label} ${u.line}`) ? "cap" : "floor",
      label: u.label,
      line: u.line,
      guess: hasGroupedPrice(u.line) ? null : (misreadDollar(u.line) ?? plainCents(u.line)),
    }));
  return {
    items: kept,
    unread,
    unreadLimits,
    taxIncluded,
    currency,
    currencies,
    noMark,
    freeAssumed,
    // The screen names its currency ("USD", "C$", "€"), so only that one fits.
    exactCurrency: exact,
  };
}

// The calculator's symbol for each code.
const SYMBOL_OF_ISO = {
  USD: "$",
  CAD: "C$",
  AUD: "A$",
  BRL: "R$",
  EUR: "€",
  GBP: "£",
  CHF: "Fr",
  JPY: "¥",
  INR: "₹",
  KRW: "₩",
  SEK: "kr",
  NOK: "kr",
  DKK: "kr",
  RUB: "₽",
};
const DOLLAR_CODES = new Set(["USD", "CAD", "AUD"]);

// The currency of the prices read. A named currency ("CAD", "C$", "€") is
// exact; a bare "$", "kr" or "¥" is any of several, and beside one named
// currency it is that one ("C$2.00" and "$0.30/kWh"). Two named currencies,
// or a bare mark that can't be the named one, leave every price in doubt.
function currencyOfItems(items) {
  const clash = items.find((i) => i.clash);
  if (clash) return { currency: null, currencies: clash.clash, exact: true };
  const codes = [...new Set(items.map((i) => i.iso).filter(Boolean))];
  const bare = [...new Set(items.filter((i) => i.currency && !i.iso).map((i) => i.currency))];
  if (codes.length > 1) return { currency: SYMBOL_OF_ISO[codes[0]] ?? null, currencies: codes, exact: true };
  if (codes.length === 1) {
    const symbol = SYMBOL_OF_ISO[codes[0]];
    const fits = (b) => b === symbol || (b === "$" && DOLLAR_CODES.has(codes[0]));
    const odd = bare.filter((b) => !fits(b));
    return { currency: symbol, currencies: odd.length ? [symbol, ...odd] : [symbol], exact: true };
  }
  return { currency: bare[0] ?? null, currencies: bare, exact: false };
}

// "Includes ChargePoint service fee 33.25": a "$" read as "3" (or "S", "8")
// in front of an amount with cents. The amount after it, to offer the user;
// never used unless they confirm it.
function misreadDollar(line) {
  const m = [...String(line).matchAll(/(?:^|[^\d.,])[3S8](\d{1,3}[.,]\d{2})(?![\d.,])/g)].pop();
  return m ? toNumber(m[1]) : null;
}

// "Minimum cost 3.25": an amount with cents whose "$" OCR dropped. Offered
// the same way. "3225", with no decimal point, could be $32.25 or $3.225, so
// it gets no guess.
function plainCents(line) {
  const m = [...String(line).matchAll(/(?:^|[^\d.,])(\d{1,3}[.,]\d{2})(?![\d.,])/g)].pop();
  return m ? toNumber(m[1]) : null;
}

// The read currency fits the calculator's when they are the same mark, or when
// the screen shows a plain "$" and the calculator is set to a dollar.
export function currencyFits(read, app) {
  if (!read || read === app) return true;
  return read === "$" && ["$", "A$", "C$"].includes(app);
}

const sameRate = (a, b) => Math.abs(a - b) < 1e-9;

// Energy prices into one of the calculator's modes, or a reason it cannot.
function energyPlan(energy, checks) {
  if (!energy.length) return null;
  const withClock = energy.filter((e) => e.clock);
  const withDur = energy.filter((e) => e.duration);
  const plain = energy.filter((e) => !e.clock && !e.duration);

  if (withClock.length && withDur.length) {
    checks.push({ kind: "mixedEnergy" });
    return null;
  }
  if (withClock.length) {
    if (plain.length > 1) {
      checks.push({ kind: "severalEnergy" });
      return null;
    }
    const fallback = plain[0]?.amount ?? null;
    // Two windows that share a minute at different prices leave that
    // minute's price unknown ("9-5 $0.40" and "3-9 $0.60").
    const priceAt = new Array(1440).fill(null);
    for (const e of withClock) {
      const end = e.clock.end > e.clock.start ? e.clock.end : e.clock.end + 1440;
      for (let t = e.clock.start; t < end; t += 1) {
        const k = t % 1440;
        if (priceAt[k] !== null && !sameRate(priceAt[k], e.amount)) {
          checks.push({ kind: "overlapEnergy" });
          return null;
        }
        priceAt[k] = e.amount;
      }
    }
    // Minutes no window covers take the general price, if there is one.
    if (priceAt.includes(null)) {
      if (fallback === null) {
        checks.push({ kind: "gapEnergy" });
        return null;
      }
      for (let k = 0; k < 1440; k += 1) if (priceAt[k] === null) priceAt[k] = fallback;
    }
    // The schedule starts a row where the screen starts a window and wherever
    // the price changes round the clock (the calculator carries the last price
    // of the day past midnight), each at the price the minute map holds.
    const starts = new Set(withClock.map((e) => e.clock.start % 1440));
    for (let k = 0; k < 1440; k += 1) if (!sameRate(priceAt[k], priceAt[(k + 1439) % 1440])) starts.add(k);
    if (priceAt.every((p) => sameRate(p, priceAt[0]))) return { rateMode: "flat", yourRate: priceAt[0] };
    const schedule = [...starts].sort((a, b) => a - b).map((start) => ({ start, rate: priceAt[start] }));
    return { rateMode: "tod", schedule };
  }
  if (withDur.length) {
    if (plain.length > 1) {
      checks.push({ kind: "severalEnergy" });
      return null;
    }
    const tiers = new Map();
    for (const e of withDur) {
      if (tiers.has(e.duration.from) && !sameRate(tiers.get(e.duration.from), e.amount)) {
        checks.push({ kind: "overlapEnergy" });
        return null;
      }
      tiers.set(e.duration.from, e.amount);
    }
    // A general price fills the start, when no tier does, or what comes after
    // the last tier that ends.
    const last = withDur.reduce((a, b) => (b.duration.from > a.duration.from ? b : a));
    if (plain.length && !tiers.has(0)) tiers.set(0, plain[0].amount);
    else if (plain.length && Number.isFinite(last.duration.to) && !tiers.has(last.duration.to))
      tiers.set(last.duration.to, plain[0].amount);
    if (!tiers.has(0)) {
      checks.push({ kind: "noFirstTier" });
      return null;
    }
    for (const e of withDur) {
      if (Number.isFinite(e.duration.to) && !tiers.has(e.duration.to)) {
        checks.push({ kind: "tierEndUnknown", minutes: e.duration.to });
        return null;
      }
    }
    return {
      rateMode: "dur",
      durTiers: [...tiers].map(([start, rate]) => ({ start, rate })).sort((a, b) => a.start - b.start),
    };
  }
  const rates = [...new Set(plain.map((e) => e.amount))];
  if (rates.length === 1) return { rateMode: "flat", yourRate: rates[0] };
  checks.push({ kind: "severalEnergy" });
  return null;
}

// Hourly fees into the calculator's station-time rows, or null when they
// cannot be entered exactly.
function timePlan(time, checks) {
  // Hourly prices under different headings may add up (energy by the hour
  // plus parking) or follow each other; the screen doesn't say which.
  if (new Set(time.map((t) => t.section)).size > 1) {
    checks.push({ kind: "timeSections" });
    return null;
  }
  const tiers = new Map();
  for (const t of time) {
    const start = t.duration?.from ?? 0;
    if (tiers.has(start) && !sameRate(tiers.get(start), t.perHour)) {
      checks.push({ kind: "severalTime" });
      return null;
    }
    tiers.set(start, t.perHour);
  }
  for (const t of time) {
    const end = t.duration?.to;
    if (Number.isFinite(end) && !tiers.has(end)) {
      checks.push({ kind: "tierEndUnknown", minutes: end });
      return null;
    }
  }
  // "$2.00/hr after the first 2 hours": nothing is charged by the hour before it.
  if (!tiers.has(0)) {
    checks.push({ kind: "freeBefore", minutes: Math.min(...tiers.keys()) });
    tiers.set(0, 0);
  }
  if (time.some((t) => t.chargingTime)) checks.push({ kind: "chargingTimeOnly" });
  else if (!time.some((t) => t.connected || t.free)) checks.push({ kind: "timeBasisAssumed" });
  if (time.some((t) => t.unit === "min")) checks.push({ kind: "perMinute" });
  return [...tiers].map(([start, perHour]) => ({ start, perHour })).sort((a, b) => a.start - b.start);
}

// What the calculator can fill from a read, what it can only show, and what
// the user should check before applying. `fill` holds only what the screenshot
// set: a group it did not mention (energy, service fee, station time, tax) is
// left out, so Apply leaves the user's own entry there alone. `fill` is null
// when nothing can be filled; `blocked` says why the whole read cannot be used.
export function planPriceFill(read, appCurrency) {
  const shown = [];
  const checks = [];
  const used = [];
  const plan = { fill: null, used, shown, checks, blocked: null, currency: read.currency };

  // Two currencies on one screen leave every price's currency in doubt.
  if (read.currencies.length > 1) {
    plan.blocked = { kind: "currencies", currencies: read.currencies };
    return plan;
  }
  const fits = read.exactCurrency
    ? !read.currency || read.currency === appCurrency
    : currencyFits(read.currency, appCurrency);
  if (!fits) {
    // `read` names the currency for the user ("US$" when the screen said so);
    // `symbol` is the calculator's symbol for it, which the preview can offer.
    plan.blocked = {
      kind: "currency",
      read: read.exactCurrency && read.currency === "$" ? "US$" : read.currency,
      symbol: read.currency,
      app: appCurrency,
    };
    return plan;
  }
  if (read.noMark) checks.push({ kind: "noCurrencyMark" });
  if (read.freeAssumed) checks.push({ kind: "freeFirst" });

  // A price for some days or hours only leaves the rest of the schedule
  // unknown, so none of that kind is filled once one is set aside.
  const usable = (i) => i.days === "all" && !i.badClock;
  if (read.items.some((i) => i.badClock)) checks.push({ kind: "badClock" });
  const energyAll = read.items.filter((i) => i.kind === "energy");
  const energyRestricted = energyAll.filter((i) => !usable(i));
  for (const e of energyRestricted) shown.push({ kind: "dayRestricted", item: e });
  const energy = energyRestricted.length ? [] : energyAll;
  if (energyRestricted.length) {
    for (const e of energyAll.filter(usable)) shown.push({ kind: "energyNotUsed", item: e });
    if (energyRestricted.some((e) => e.days !== "all")) checks.push({ kind: "dayEnergy" });
  }

  const timeAll = read.items.filter((i) => i.kind === "time");
  const timeRestricted = timeAll.filter((i) => !usable(i) || i.clock);
  for (const t of timeRestricted) shown.push({ kind: "timeWindow", item: t });
  const time = timeRestricted.length ? [] : timeAll;
  if (timeRestricted.length) {
    for (const t of timeAll.filter((i) => usable(i) && !i.clock)) shown.push({ kind: "timeNotUsed", item: t });
    checks.push({ kind: "dayTime" });
  }

  // A fee for some days only ("Weekend session fee") would be charged every
  // day once filled, so none of them is filled when any is day-limited.
  const sessionAll = read.items.filter((i) => i.kind === "session");
  const sessionRestricted = sessionAll.filter((i) => !usable(i) || i.clock);
  const sessions = sessionRestricted.length ? [] : sessionAll;
  if (sessionRestricted.length) {
    for (const x of sessionAll)
      shown.push({
        kind: usable(x) && !x.clock ? "sessionNotUsed" : x.clock ? "timeWindow" : "dayRestricted",
        item: x,
      });
    checks.push({ kind: "daySession" });
  }
  const taxes = read.items.filter((i) => i.kind === "tax");

  const fill = {};
  const e = energyPlan(energy, checks);
  if (e) {
    Object.assign(fill, e);
    used.push(...energy);
  } else for (const x of energy) shown.push({ kind: "energyNotUsed", item: x });

  if (time.length) {
    const t = timePlan(time, checks);
    if (t === null) for (const x of time) shown.push({ kind: "timeNotUsed", item: x });
    else {
      fill.timeTiers = t;
      used.push(...time);
    }
  }
  // The screen's energy rate is by the hour and there is no per-kWh price, so
  // the energy itself costs nothing per kWh: all of it is in station time.
  if (!energyAll.length && !energyRestricted.length && fill.timeTiers && time.some((x) => x.energyLabel)) {
    Object.assign(fill, { rateMode: "flat", yourRate: 0 });
    checks.push({ kind: "energyByTime" });
  } else if (!energyAll.length) checks.push({ kind: "noEnergy" });

  if (sessions.length) {
    fill.sessionFee = sessions.reduce((sum, s) => sum + s.amount, 0);
    used.push(...sessions);
  }

  // A tax is added unless the screen says the prices include tax, and a tax
  // whose own line says "not included" is added even then.
  const added = taxes.filter((x) => !read.taxIncluded || x.added);
  const inPrices = taxes.filter((x) => !added.includes(x));
  for (const x of inPrices) shown.push({ kind: "taxIncluded", item: x });
  if (added.length) {
    fill.taxes = added.map((x) => ({ label: x.label, pct: x.pct }));
    used.push(...added);
  } else if (read.taxIncluded) {
    fill.taxes = [];
    checks.push({ kind: "taxIncluded" });
  }
  for (const x of read.items.filter((i) => i.kind === "taxIncluded")) shown.push({ kind: "taxIncluded", item: x });

  const fees = fill.sessionFee ?? 0;
  for (const x of read.items) {
    if (x.kind === "cap") shown.push({ kind: "cap", item: x });
    if (x.kind === "floor") shown.push({ kind: "floor", item: x, neverBinds: x.amount <= fees + 1e-9 });
    if (x.kind === "idle") shown.push({ kind: "idle", item: x });
    if (x.kind === "reserve") shown.push({ kind: "reserve", item: x });
    if (x.kind === "member") shown.push({ kind: "member", item: x });
    if (x.kind === "unknown") shown.push({ kind: "unknown", item: x });
    if (x.kind === "percent") shown.push({ kind: "percent", item: x });
    if (x.kind === "note") shown.push({ kind: "note", item: x });
  }
  for (const u of read.unread) shown.push({ kind: "unread", item: u });

  // Limits the screen shows but OCR couldn't read; the preview asks about them.
  plan.unreadLimits = read.unreadLimits ?? [];
  const anything = fill.rateMode || fill.timeTiers || fill.sessionFee !== undefined || fill.taxes?.length;
  plan.fill = anything ? fill : null;
  return plan;
}

// The charger's minimum and maximum for a whole session, which the result
// keeps showing after Apply ({ min, max }, either may be null), or null. Only
// a limit for every session counts: one per hour, day or period ("$25 per 5
// hours", "Daily maximum", "$12/24h"), for some days or hours only, two that
// disagree, or a minimum above the maximum stays in the preview.
const PER_PERIOD =
  /\bper\s+\d|\/\s*\d+\s*h\b|\b\d+\s*h(?:rs?|ours?)?\b|\bhours?\b|\bhrs?\b|\b(?:per|a|an|each|every)\s+(?:day|week|month|year|night)\b|\/\s*(?:day|week|month|year|night)\b|\b\d+\s*days?\b|\b(?:daily|weekly|monthly|yearly|annual|nightly|overnight)\b|\b(?:week|month|year|night)s?\b/i;
// "Minimum cost", "Max fee", or an amount that looks like dollars and cents: a
// limit on what the session costs. "Minimum stay 30 min" and "Minimum power
// 6.6 kW" limit something else.
const MONEY_LIMIT = /\b(?:cost|costs|fee|fees|price|charge|spend|amount|total)\b/i;
const OTHER_LIMIT =
  /\b(?:stay|power|speed|length|duration|time|soc|battery)\b|\d\s*(?:k\s?wh?|mins?|minutes?|h|hrs?|hours?|%)(?![a-z])/i;
function isMoneyLimit(u) {
  if (hasGroupedPrice(u.line)) return true;
  const words = `${u.label} ${u.line}`;
  if (OTHER_LIMIT.test(words)) return false;
  return MONEY_LIMIT.test(words) || misreadDollar(u.line) !== null;
}

// A limit on part of the price (an idle or parking fee's) or for a period, or
// for some days or hours: not the most a whole session costs.
function limitIsScoped(words) {
  return (
    PER_PERIOD.test(words) ||
    WORDS.idle.test(words) ||
    daysOf(words) !== "all" ||
    Boolean(firstMatch(words, CLOCK_RANGE, NOT_AFTER.clock))
  );
}
function isSessionLimit(item) {
  if (!item || !(item.amount > 0) || item.days !== "all" || item.clock || item.badClock) return false;
  const words = `${item.label ?? ""} ${item.context ?? ""}`;
  if (WORDS.idle.test(words)) return false;
  if (item.unit === "session") return !PER_PERIOD.test(words);
  return item.unit == null && !PER_PERIOD.test(`${words} ${item.line ?? ""}`);
}
// Every session minimum and maximum the plan read: { floor: [...], cap: [...] }.
export function limitAmounts(plan) {
  const of = (kind) => [
    ...new Set((plan?.shown ?? []).filter((s) => s.kind === kind && isSessionLimit(s.item)).map((s) => s.item.amount)),
  ];
  return { floor: of("floor"), cap: of("cap") };
}

// The limits from a set of amounts: one of a kind is kept; two different
// ones of a kind, or a minimum above the maximum, are kept as neither and
// named in `unsure`, so the result asks about them instead of acting as if
// the screen showed none.
export function limitsFromAmounts({ floor, cap }) {
  const unsure = new Set();
  const one = (kind, list) => {
    const amounts = [...new Set(list)];
    if (amounts.length > 1) unsure.add(kind);
    return amounts.length === 1 ? amounts[0] : null;
  };
  let min = one("floor", floor);
  let max = one("cap", cap);
  if (min !== null && max !== null && min > max) {
    unsure.add("floor").add("cap");
    min = max = null;
  }
  return { min, max, unsure: [...unsure] };
}

export function sessionLimits(plan) {
  const { min, max } = limitsFromAmounts(limitAmounts(plan));
  return min === null && max === null ? null : { min, max };
}

// --- Plain words for the preview ---------------------------------------------

const amountText = (n, digits) => String(Math.round(n * 10 ** digits) / 10 ** digits);
const moneyText = (cur, n) =>
  `${cur}${Math.abs(Math.round(n * 100) - n * 100) < 1e-6 ? n.toFixed(2) : amountText(n, 3)}`;
const unitText = { kWh: "/kWh", session: " per session", hr: "/hr", min: "/min" };
// "per 5 hours", "daily": the period a limit is for, where its words say, so
// "Maximum: $25.00 (per 5 hours)" doesn't read as a session's.
const PERIOD_WORDS =
  /\b(?:per|for|every|each)\s+\d+(?:[.,]\d+)?\s*(?:h|hrs?|hours?|days?|mins?|minutes?)\b|\/\s*\d+\s*h\b|\b(?:per|a|each|every)\s+(?:day|week|month|year|night)\b|\b(?:daily|weekly|monthly|nightly|overnight)\b/i;
function periodOf(item) {
  if (item.label && PERIOD_WORDS.test(item.label)) return "";
  const m = `${item.context ?? ""} ${item.line ?? ""}`.match(PERIOD_WORDS);
  return m ? ` (${m[0].toLowerCase()})` : "";
}
const priceText = (cur, item) => `${moneyText(cur, item.amount)}${unitText[item.unit] ?? ""}`;
const spanText = (min) => (min % 60 === 0 ? `${min / 60} hr` : `${min} min`);

function clockText(min) {
  let h = Math.floor(min / 60) % 24;
  const m = min % 60;
  const ap = h < 12 ? "AM" : "PM";
  h %= 12;
  return `${h === 0 ? 12 : h}:${String(m).padStart(2, "0")} ${ap}`;
}

function tiersText(cur, tiers, unit) {
  return tiers
    .map((t, i) => {
      const price = `${moneyText(cur, t.rate ?? t.perHour)}${unit}`;
      if (i === 0 && t.start === 0)
        return tiers.length > 1 ? `${price} for the first ${spanText(tiers[1].start)}` : price;
      return `${i === 0 ? "" : "then "}${price} after ${spanText(t.start)}`;
    })
    .join(", ");
}

const CHECK_TEXT = {
  noEnergy: "No energy price found. If the charger bills only by time, enter 0 for the energy rate.",
  severalEnergy: "More than one energy price. Enter the one that applies to you.",
  gapEnergy: "The time-of-day prices leave part of the day without a price. Enter the schedule yourself.",
  overlapEnergy: "Two energy prices cover the same time of day. Enter the schedule yourself.",
  mixedEnergy:
    "The energy price changes with both the clock and the charging time. The calculator follows one; enter it yourself.",
  noFirstTier: "No energy price for the start of the charge. Enter the by-duration tiers yourself.",
  severalTime: "More than one hourly price for the same time. Enter the station time rows yourself.",
  chargingTimeOnly:
    "The hourly price counts charging time. We used it for the whole time you're plugged in, which is the same if you unplug when charging stops.",
  energyByTime: "The energy is charged by the hour, so it goes in Station time and the per-kWh energy rate is 0.",
  timeBasisAssumed: "We assumed the hourly price counts the whole time you're plugged in.",
  perMinute: "Per-minute prices were turned into per-hour prices (x60).",
  taxIncluded: "The prices include tax, so no tax was added.",
  badClock: "A time on the screen couldn't be read, so the price for it isn't filled. Enter it yourself.",
  daySession:
    "Some session fees are for certain days only, and the calculator charges one every day. Enter today's yourself.",
  timeSections:
    "There are hourly prices under different headings, and the screen doesn't say whether they add up or follow each other. Enter the station time yourself.",
  dayEnergy:
    "Some energy prices are for certain days only, and the calculator uses one schedule for every day. Enter the energy price yourself.",
  dayTime: "Some hourly prices are for certain days or hours only. Enter the station time yourself.",
  noCurrencyMark: "No currency sign was read. Check that the prices are in your currency.",
  freeFirst: "We read the free period as coming first, then the price after it.",
};

// Sentences for the preview: what will be filled, what is only shown, what to
// check, and why nothing can be filled. `cur` is the calculator's symbol.
export function describePlan(plan, cur) {
  const fill = plan.fill;
  const used = [];
  if (fill?.rateMode === "flat") used.push(`Energy rate: ${moneyText(cur, fill.yourRate)}/kWh`);
  if (fill?.rateMode === "tod")
    used.push(
      `Time of day: ${fill.schedule.map((p) => `${moneyText(cur, p.rate)}/kWh from ${clockText(p.start)}`).join(", ")}`,
    );
  if (fill?.rateMode === "dur") used.push(`By duration: ${tiersText(cur, fill.durTiers, "/kWh")}`);
  if (fill?.sessionFee === 0) used.push(`Service fee: ${moneyText(cur, 0)} per session`);
  if (fill?.sessionFee > 0) {
    const parts = plan.used.filter((i) => i.kind === "session");
    const sum = `${moneyText(cur, fill.sessionFee)} per session`;
    used.push(
      parts.length > 1
        ? `Service fee: ${sum} (${parts.map((p) => `${moneyText(cur, p.amount)} ${p.label || "fee"}`).join(" + ")})`
        : `Service fee: ${sum}`,
    );
  }
  if (fill?.timeTiers?.length) used.push(`Station time: ${tiersText(cur, fill.timeTiers, "/hr")}`);
  else if (fill?.timeTiers) used.push("Station time: none");
  if (fill?.minCost === 0) used.push("Minimum cost: none");
  if (fill?.maxCost === 0) used.push("Maximum cost: none");
  if (fill?.taxes?.length) used.push(`Tax: ${fill.taxes.map((t) => `${t.label} ${amountText(t.pct, 3)}%`).join(", ")}`);
  else if (fill?.taxes) used.push("Tax: none, it's already in the prices");

  const fees = fill?.sessionFee ?? 0;
  const limits = sessionLimits(plan);
  const unsure = limitsFromAmounts(limitAmounts(plan)).unsure;
  const disagrees = (kind, item) => unsure.includes(kind) && isSessionLimit(item);
  // The session's minimum and maximum are billed (calc.js), so they go with
  // the prices filled; with nothing to fill they are only shown.
  const billedLimit = ({ kind, item, neverBinds }) =>
    !disagrees(kind, item) &&
    !neverBinds &&
    isSessionLimit(item) &&
    ((kind === "floor" && limits?.min === item.amount) || (kind === "cap" && limits?.max === item.amount));
  const labelOf = (item) => (item.label ? `${item.label.trimEnd().replace(/:+$/, "").trimEnd()}: ` : "");
  const billedLines = plan.shown
    .filter(billedLimit)
    .map(
      ({ kind, item }) =>
        `${labelOf(item)}${priceText(cur, item)}.${
          !fill
            ? ""
            : kind === "floor"
              ? " A charge that comes to less costs the minimum."
              : " A charge that comes to more costs the maximum."
        }`,
    );
  if (fill) used.push(...billedLines);
  const shown = (fill ? [] : billedLines).concat(
    plan.shown
      .filter((s) => !billedLimit(s))
      .map(({ kind, item, neverBinds }) => {
        const label = labelOf(item);
        switch (kind) {
          case "cap":
            return disagrees("cap", item)
              ? `${label}${priceText(cur, item)}. It disagrees with another limit on the screen, so it isn't used; the result will ask you to check the limits.`
              : `${label}${priceText(cur, item)}${periodOf(item)}. Not for every session, so the calculator doesn't apply it; a long charge may show more than you'd pay.`;
          case "floor":
            return disagrees("floor", item)
              ? `${label}${priceText(cur, item)}. It disagrees with another limit on the screen, so it isn't used; the result will ask you to check the limits.`
              : neverBinds
                ? `${label}${priceText(cur, item)}. The fees alone are ${moneyText(cur, fees)}, so it doesn't change the price.`
                : `${label}${priceText(cur, item)}${periodOf(item)}. Not for every session, so the calculator doesn't apply it.`;
          case "idle":
            return item.parkingOnly
              ? `${label}${priceText(cur, item)}. We couldn't tell whether this is charged while you charge or only after, so it isn't included; check the charger's screen.`
              : `${label}${priceText(cur, item)}. Only if you stay plugged in after charging; not included.`;
          case "reserve":
            return `${label}${priceText(cur, item)}. A reservation or deposit, not part of the charge.`;
          case "member":
            return `${label}${priceText(cur, item)}. A member price; not used.`;
          case "unknown":
            return `${priceText(cur, item)}: we couldn't tell what this is for, so it isn't used.`;
          case "note":
            return item.noCurrency
              ? `${label}${amountText(item.amount, 2)}${unitText[item.unit] ?? ""} (the currency isn't given). ${item.note}`
              : `${label}${priceText(cur, item)}. ${item.note}`;
          case "unread":
            return `${label}we couldn't read the amount ("${item.line}"). Check the screenshot.`;
          case "dayRestricted":
            return `${label}${priceText(cur, item)} (${item.days}). The calculator uses one price for every day.`;
          case "timeWindow":
            return `${label}${priceText(cur, item)}. Only at some times or on some days; not included.`;
          case "taxIncluded":
            return `${label}${amountText(item.pct ?? 0, 3)}%. Already in the prices.`;
          case "percent":
            return `${amountText(item.pct, 3)}% ("${item.line}"): we couldn't tell what this is for, so it isn't used.`;
          default:
            return `${label}${priceText(cur, item)}. Not used.`;
        }
      }),
  );

  const checks = plan.checks.map((c) => CHECK_TEXT[c.kind] ?? "").filter(Boolean);
  for (const c of plan.checks) {
    if (c.kind === "tierEndUnknown")
      checks.push(`No price shown after ${spanText(c.minutes)}, so that price isn't filled. Enter it yourself.`);
    if (c.kind === "freeBefore")
      checks.push(
        `Nothing by the hour before ${spanText(c.minutes)}, so we entered ${moneyText(cur, 0)}/hr until then.`,
      );
  }
  const blocked =
    plan.blocked?.kind === "currency"
      ? `These prices are in ${plan.blocked.read}, and the calculator shows ${plan.blocked.app}.`
      : plan.blocked?.kind === "currencies"
        ? `The prices are in more than one currency (${plan.blocked.currencies.join(", ")}). Enter the price yourself.`
        : null;
  return { used, shown, checks, blocked };
}

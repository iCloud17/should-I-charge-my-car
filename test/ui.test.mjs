import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseNum,
  money,
  nextOptionIndex,
  enterAction,
  describedByWith,
  committedNumText,
  PRICE_DIGITS,
} from "../js/ui.js";

test("parseNum reads a plain dot decimal", () => {
  assert.equal(parseNum("3.89"), 3.89);
  assert.equal(parseNum("0.30"), 0.3);
  assert.equal(parseNum("389"), 389);
});

test("parseNum accepts a decimal comma (comma-locale phones)", () => {
  assert.equal(parseNum("3,89"), 3.89);
  assert.equal(parseNum("0,30"), 0.3);
});

test("parseNum treats the last separator as the decimal, the other as thousands", () => {
  assert.equal(parseNum("1,000.50"), 1000.5); // US grouping
  assert.equal(parseNum("1.000,50"), 1000.5); // EU grouping
});

// Yen, won and rupee amounts run into the thousands and are written with grouping commas, so a typed "1,500" must be fifteen hundred there.
test("a thousands comma typed in yen, won or rupees is fifteen hundred, not 1.5", () => {
  assert.equal(parseNum("1,500", "\u00A5"), 1500, "a ¥1,500 maximum was read as ¥1.50");
  assert.equal(parseNum("1,700", "\u20A9"), 1700, "a ₩1,700 gas price was read as ₩1.70");
  assert.equal(parseNum("1,50,000", "\u20B9"), 150000, "an Indian lakh grouping was not read as a whole number");
  assert.equal(committedNumText("1,500", PRICE_DIGITS, "\u00A5"), "1500", "leaving the box rewrote ¥1,500 as 1.5");
  assert.equal(parseNum("18,5", "\u20B9"), 18.5, "a comma that can't be grouping still reads as a decimal");
  assert.equal(parseNum("0,590", "\u00A5"), 0.59, "a leading zero is never a thousands group");
});

// A price pasted with its own symbol must be read in every currency the app offers, not cleared for the ones outside $, €, £ and ¥.
test("a price pasted with any of the app's currency symbols is read", () => {
  for (const [text, cur, n] of [
    ["\u20A91,000", "\u20A9", 1000],
    ["\u20B91,500", "\u20B9", 1500],
    ["C$1.65", "C$", 1.65],
    ["A$1.95", "A$", 1.95],
    ["R$5.89", "R$", 5.89],
    ["Fr1.80", "Fr", 1.8],
    ["kr20,50", "kr", 20.5],
    ["\u20BD60", "\u20BD", 60],
  ]) {
    assert.equal(parseNum(text, cur), n, `"${text}" was not read as ${n}`);
  }
});

// Euro gas prices have three decimals ("1,789 €/L"), so the decimal comma must keep working outside yen, won and rupees.
test("a decimal comma with three digits still reads as a decimal in other currencies", () => {
  assert.equal(parseNum("1,789", "\u20AC"), 1.789, "a 1,789 €/L gas price was read as 1789");
  assert.equal(parseNum("3,899", "$"), 3.899, "a dollar price typed with a decimal comma changed meaning");
  assert.equal(parseNum("1,789"), 1.789, "with no currency given the old rule must stand");
});

test("parseNum rejects blanks, negatives, and non-numbers", () => {
  assert.ok(Number.isNaN(parseNum("")));
  assert.ok(Number.isNaN(parseNum("   ")));
  assert.ok(Number.isNaN(parseNum(null)));
  assert.ok(Number.isNaN(parseNum("-5")));
  assert.ok(Number.isNaN(parseNum("abc")));
});

test("parseNum does NOT guess through stray characters or malformed numbers", () => {
  assert.ok(Number.isNaN(parseNum("12x3"))); // not 123
  assert.ok(Number.isNaN(parseNum("3.8.9"))); // not 3.8
  assert.ok(Number.isNaN(parseNum("1a")));
  assert.ok(Number.isNaN(parseNum("6.6 kW")));
});

test("parseNum tolerates a leading currency symbol and surrounding spaces", () => {
  assert.equal(parseNum(" 3,89 "), 3.89);
  assert.equal(parseNum("$3.89"), 3.89);
  assert.equal(parseNum("3."), 3); // trailing dot mid-typing
  assert.equal(parseNum(".5"), 0.5); // leading dot
});

test("money renders the chosen currency symbol (single- and multi-char)", () => {
  assert.equal(money(3.5, "€"), "€3.50");
  assert.equal(money(0.3, "£"), "£0.30");
  assert.equal(money(12, "Fr"), "Fr12.00");
  assert.equal(money(1.2, "R$"), "R$1.20");
  assert.equal(money(1.2), "$1.20"); // defaults to $
});

test("money returns a dash for non-finite values regardless of symbol", () => {
  assert.equal(money(NaN, "€"), "-");
  assert.equal(money(Infinity, "£"), "-");
});

// --- nextOptionIndex: the arrow-key rules behind the car picker's active row ---

test("nextOptionIndex enters the list from the text field at the near end", () => {
  assert.equal(nextOptionIndex(-1, 5, "ArrowDown"), 0, "down lands on the first row");
  assert.equal(nextOptionIndex(-1, 5, "ArrowUp"), 4, "up lands on the last row");
});

test("nextOptionIndex steps one row at a time", () => {
  assert.equal(nextOptionIndex(0, 5, "ArrowDown"), 1);
  assert.equal(nextOptionIndex(3, 5, "ArrowDown"), 4);
  assert.equal(nextOptionIndex(4, 5, "ArrowUp"), 3);
  assert.equal(nextOptionIndex(1, 5, "ArrowUp"), 0);
});

test("nextOptionIndex wraps at both ends", () => {
  assert.equal(nextOptionIndex(4, 5, "ArrowDown"), 0, "past the last row is the first");
  assert.equal(nextOptionIndex(0, 5, "ArrowUp"), 4, "before the first row is the last");
});

test("nextOptionIndex handles a single option, where wrapping is a no-op", () => {
  assert.equal(nextOptionIndex(-1, 1, "ArrowDown"), 0, "the My own car row alone");
  assert.equal(nextOptionIndex(0, 1, "ArrowDown"), 0);
  assert.equal(nextOptionIndex(0, 1, "ArrowUp"), 0);
});

test("nextOptionIndex reports nothing active when there is nothing to activate", () => {
  for (const count of [0, -1, NaN, undefined, 2.5]) {
    assert.equal(nextOptionIndex(0, count, "ArrowDown"), -1, `count ${count}`);
  }
});

// Typing re-filters the list under the caret, so an index saved before the
// keystroke can point past the end of the new, shorter list.
test("nextOptionIndex treats an out-of-range current index as nothing active", () => {
  assert.equal(nextOptionIndex(9, 3, "ArrowDown"), 0);
  assert.equal(nextOptionIndex(9, 3, "ArrowUp"), 2);
  assert.equal(nextOptionIndex(-4, 3, "ArrowDown"), 0);
});

test("nextOptionIndex leaves the active row alone for keys it does not own", () => {
  assert.equal(nextOptionIndex(2, 5, "Home"), 2, "Home moves the caret, not the list");
  assert.equal(nextOptionIndex(2, 5, "End"), 2);
  assert.equal(nextOptionIndex(2, 5, "a"), 2);
  assert.equal(nextOptionIndex(-1, 5, "Enter"), -1);
});

// --- enterAction: what the Enter/Go/Done key does in the car picker ---

test("enterAction commits the active option", () => {
  assert.equal(enterAction(true, 0), "commit", "the My own car row");
  assert.equal(enterAction(true, 7), "commit");
});

test("enterAction closes an open list that has nothing active", () => {
  // The soft-keyboard case: no arrow key ever ran, so the index is still -1.
  // Before this rule existed the key did nothing at all over a visible list.
  assert.equal(enterAction(true, -1), "close");
});

test("enterAction ignores the key when the list is not showing", () => {
  assert.equal(enterAction(false, -1), "ignore");
  // Closed wins even if a stale index is still sitting around.
  assert.equal(enterAction(false, 3), "ignore", "a closed list has nothing to commit");
});

test("enterAction treats a non-integer active index as nothing active", () => {
  for (const bad of [null, undefined, NaN, 1.5, "2"]) {
    assert.equal(enterAction(true, bad), "close", `activeIndex ${String(bad)}`);
  }
});

// --- describedByWith: an info note added to a field's description ---

// main.js wires every (i) note this way. The kW field's markup already points
// at its unit, and the note has to land after it as a second id: run together,
// the two make one id that names nothing, and the field loses both.
test("describedByWith puts the note after the ids already there, as its own id", () => {
  assert.equal(describedByWith(null, "powerInfoNote"), "powerInfoNote", "no aria-describedby yet");
  assert.equal(describedByWith("", "powerInfoNote"), "powerInfoNote", "an empty one");
  assert.equal(
    describedByWith("powerKwUnit", "powerInfoNote"),
    "powerKwUnit powerInfoNote",
    "the kW field's unit, then the note",
  );
});

// A typed price keeps the decimals that make it the price on the pump or the charger.
test("a committed price keeps up to 3 decimals instead of rounding to cents", () => {
  assert.equal(committedNumText("3.899", PRICE_DIGITS), "3.899", "a $3.899 gas price was rounded on commit");
  assert.equal(committedNumText("0.257", PRICE_DIGITS), "0.257", "a 0.257/kWh rate was rounded on commit");
  assert.equal(committedNumText("8.875", PRICE_DIGITS), "8.875", "8.875% tax was rounded on commit");
});

// No box keeps more than 3 decimals: a 4th moves a price by under a twentieth of a cent.
test("a committed price past 3 decimals rounds to 3", () => {
  assert.equal(committedNumText("0.2486", PRICE_DIGITS), "0.249", "a 4-decimal rate kept its 4th decimal");
  assert.equal(committedNumText("0.12345678", PRICE_DIGITS), "0.123", "a long price was not cut to 3 decimals");
});

// The decimal comma a comma-locale keypad types reads back as the same number with a dot.
test("a committed number turns a decimal comma into a dot", () => {
  assert.equal(committedNumText("3,899", PRICE_DIGITS), "3.899", "the decimal comma was not normalized");
  assert.equal(committedNumText("42,346", 2), "42.35", "the decimal comma was not normalized at 2 decimals");
});

// Fields that are not prices (mpg, mi/kWh, battery, power) still commit at 2 decimals.
test("a committed non-price number rounds to 2 decimals and drops trailing zeros", () => {
  assert.equal(committedNumText("42.346", 2), "42.35", "a 2-decimal field kept more than 2 decimals");
  assert.equal(committedNumText("6.60", 2), "6.6", "a trailing zero survived the commit");
});

// Anything that is not a number leaves the field empty rather than kept as junk.
test("a committed field with no number in it is emptied", () => {
  assert.equal(committedNumText("abc", PRICE_DIGITS), "", "junk stayed in a price field");
  assert.equal(committedNumText("12x3", 2), "", "junk stayed in a number field");
});

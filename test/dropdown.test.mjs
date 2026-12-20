// dropdown.test.mjs - behavior tests for the shared listbox dropdown's focus
// and keyboard handling.
// Run with:  node --test
//
// dropdown.js wires itself to the document as it loads, so a small stand-in
// page is built first: elements that hold children, take focus, and deliver
// the events the dropdown listens for.

import { test } from "node:test";
import assert from "node:assert/strict";

const docListeners = {};
const page = {
  activeElement: null,
  addEventListener(type, fn) {
    (docListeners[type] ??= []).push(fn);
  },
  createElement: () => new El(),
};

class El {
  constructor(id = "") {
    this.id = id;
    this.children = [];
    this.parent = null;
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.className = "";
    this.textContent = "";
  }
  set innerHTML(_) {
    this.children = [];
  }
  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  contains(el) {
    for (let n = el; n; n = n.parent) if (n === this) return true;
    return false;
  }
  all() {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(sel) {
    if (sel === ".combo__item") return this.all().filter((c) => c.className.split(" ").includes("combo__item"));
    const m = sel.match(/^\[aria-selected="(\w+)"\]$/);
    return m ? this.all().filter((c) => c.attrs["aria-selected"] === m[1]) : [];
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  closest() {
    return this;
  }
  // Focus moves the way a browser moves it: the element losing it hears where
  // it went, and that event bubbles to its ancestors.
  focus() {
    moveFocus(this);
  }
}

function moveFocus(to) {
  const from = page.activeElement;
  page.activeElement = to;
  for (let n = from; n; n = n.parent)
    for (const fn of n.listeners.focusout ?? []) fn({ target: from, relatedTarget: to });
}
const click = (el) => {
  for (const fn of el.listeners.click ?? []) fn({ target: el });
  for (const fn of docListeners.click ?? []) fn({ target: el });
};
const press = (key) => {
  for (const fn of docListeners.keydown ?? []) fn({ key, preventDefault() {} });
};

globalThis.document = page;
const { createDropdown } = await import("../js/dropdown.js");

// A page with a currency picker and one other control after it.
function setup() {
  const body = new El("body");
  const btn = body.appendChild(new El("currencyBtn"));
  const ul = body.appendChild(new El("currencyMenu"));
  ul.hidden = true;
  const next = body.appendChild(new El("nextField"));
  let value = "USD";
  const dd = createDropdown({
    trigger: btn,
    menu: ul,
    options: () => [
      { value: "USD", label: "$" },
      { value: "EUR", label: "€" },
      { value: "GBP", label: "£" },
    ],
    getValue: () => value,
    onChange: (v) => {
      value = v;
    },
  });
  page.activeElement = body;
  return { body, btn, ul, next, dd, value: () => value };
}

// Tabbing out of an open menu closes it, so the next control is not sitting under a menu that still owns the keys.
test("moving focus out of an open menu closes it", () => {
  const { btn, ul, next } = setup();
  btn.focus();
  click(btn);
  assert.equal(ul.hidden, false, "the menu did not open");
  next.focus();
  assert.equal(ul.hidden, true, "the menu stayed open after focus moved to another control");
  assert.equal(btn.getAttribute("aria-expanded"), "false", "the trigger still reports the menu as open");
});

// Shift+Tab from an option back to the trigger keeps the menu open, and the next move off the trigger closes it.
test("leaving an open menu by way of its trigger closes it", () => {
  const { btn, ul, next } = setup();
  btn.focus();
  click(btn);
  btn.focus();
  assert.equal(ul.hidden, false, "stepping back from an option to the trigger closed the menu");
  next.focus();
  assert.equal(ul.hidden, true, "the menu stayed open after focus left the trigger for another control");
  assert.equal(btn.getAttribute("aria-expanded"), "false", "the trigger still reports the menu as open");
});

// Arrow keys pressed on another control move nothing in a menu that is still open.
test("arrow keys outside an open menu leave focus where it is", () => {
  const { btn, ul, next } = setup();
  click(btn);
  // Focus lands somewhere without a focus event the menu hears, e.g. a script focusing another field.
  page.activeElement = next;
  press("ArrowDown");
  assert.equal(page.activeElement, next, "the key pulled focus back into the menu");
  assert.equal(ul.hidden, false, "the menu was closed by a key that was not its own");
});

// Inside the menu the keys still work: down moves to the next option and Enter picks it.
test("arrow keys and Enter inside the menu still choose an option", () => {
  const { btn, ul, value } = setup();
  btn.focus();
  click(btn);
  press("ArrowDown");
  press("Enter");
  assert.equal(value(), "EUR", "the option after the current one was not chosen");
  assert.equal(ul.hidden, true, "the menu stayed open after a choice");
  assert.equal(page.activeElement, btn, "focus did not return to the trigger");
});

// Where a click does not focus the button (Safari), clicking the trigger closes the open menu rather than reopening it.
test("clicking the trigger of an open menu closes it even when the click moves focus nowhere", () => {
  const { btn, ul } = setup();
  click(btn);
  moveFocus(null);
  click(btn);
  assert.equal(ul.hidden, true, "the menu reopened on the click meant to close it");
});

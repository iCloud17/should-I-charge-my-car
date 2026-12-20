// carPicker.test.mjs - behavior tests for the car search field and its results
// list: opening, closing, picking, Escape, and the add/remove row under it.
// Run with:  node --test
//
// carPicker.js wires itself to elements by id, so a small stand-in page is
// built first: elements that hold children, take focus, and deliver the events
// the picker listens for. Blur closes on a timer, so timers are mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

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
    this.value = "";
    this.classList = { toggle() {} };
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
  removeAttribute(k) {
    delete this.attrs[k];
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  fire(type, props = {}) {
    for (const fn of this.listeners[type] ?? []) fn({ target: this, preventDefault() {}, ...props });
  }
  contains(el) {
    for (let n = el; n; n = n.parent) if (n === this) return true;
    return false;
  }
  closest(sel) {
    const cls = sel.slice(1);
    for (let n = this; n; n = n.parent) if (n.className.split(" ").includes(cls)) return n;
    return null;
  }
  querySelectorAll(sel) {
    return this.children.filter((c) => c.className.split(" ").includes(sel.slice(1)));
  }
  scrollIntoView() {}
  select() {}
  focus() {
    if (page.activeElement === this) return;
    page.activeElement?.fire("blur");
    page.activeElement = this;
    this.fire("focus");
  }
  blur() {
    if (page.activeElement !== this) return;
    page.activeElement = null;
    this.fire("blur");
  }
}

const els = {};
const page = {
  activeElement: null,
  getElementById: (id) => els[id] ?? null,
  createElement: () => new El(),
};
globalThis.document = page;
const { initCarPicker } = await import("../js/carPicker.js");
const { CUSTOM_CAR_ID } = await import("../js/myCars.js");

const CARS = [
  { id: "prius-23", year: 2023, make: "Toyota", model: "Prius Prime" },
  { id: "rav4-21", year: 2021, make: "Toyota", model: "RAV4 Prime" },
];

// A page with the search field, its list, and the add/remove row the list covers.
function setup() {
  for (const id of ["carSearch", "carResults", "myCarsActions", "addCarBtn"]) els[id] = new El(id);
  els.carResults.hidden = true;
  els.myCarsActions.appendChild(els.addCarBtn);
  page.activeElement = null;
  const picked = [];
  const picker = initCarPicker({ cars: () => CARS, onPick: (id) => picked.push(id) });
  const field = els.carSearch;
  const type = (text) => {
    field.value = text;
    field.fire("input");
  };
  const press = (key) => field.fire("keydown", { key });
  const rows = () => els.carResults.querySelectorAll(".combo__item");
  return { field, list: els.carResults, actions: els.myCarsActions, picker, picked, type, press, rows };
}

// Tabbing through the field must not hide Add and Remove before Tab can reach them.
test("focusing the search field alone leaves the list shut and the actions in reach", () => {
  const p = setup();
  p.field.focus();
  assert.equal(p.list.hidden, true, "a Tab passing through opened the results list");
  assert.equal(p.actions.hidden, false, "a Tab passing through hid the add and remove row");
});

// The open list covers the add/remove row, so a tap there must not land on a hidden button.
test("an open list takes the actions out of reach and closing it gives them back", () => {
  const p = setup();
  p.field.focus();
  p.type("prime");
  assert.equal(p.list.hidden, false, "typing did not open the results list");
  assert.equal(p.actions.hidden, true, "the add and remove row stayed reachable under the open list");
  p.press("Escape");
  assert.equal(p.list.hidden, true, "Escape left the list open");
  assert.equal(p.actions.hidden, false, "closing the list left the add and remove row hidden");
});

// Focus on a button that is about to vanish would drop the keyboard user on the page body.
test("opening the list from the actions row moves focus to the search field", () => {
  const p = setup();
  els.addCarBtn.focus();
  p.field.fire("click");
  assert.equal(page.activeElement, p.field, "focus stayed on a button the open list just hid");
});

// Escape undoes the typing, not the car: it puts back what the field showed before.
test("Escape puts back the car the field showed before typing", () => {
  const p = setup();
  p.field.value = "2023 Toyota Prius Prime";
  p.field.focus();
  p.type("rav");
  p.press("Escape");
  assert.equal(p.field.value, "2023 Toyota Prius Prime", "Escape kept the half-typed search");
});

// A switch made elsewhere closes the list, and the next Escape returns to that new car.
test("after a close the field's new text is what Escape puts back", () => {
  const p = setup();
  p.field.focus();
  p.type("prius");
  p.field.value = "My commuter";
  p.picker.close();
  assert.equal(p.list.hidden, true, "close() left the list open");
  p.type("rav");
  p.press("Escape");
  assert.equal(p.field.value, "My commuter", "Escape went back past the car the switch had shown");
});

// The keyboard path picks the highlighted car and keeps focus where the user is typing.
test("arrow keys and Enter pick a car and keep focus in the field", () => {
  const p = setup();
  p.field.focus();
  p.press("ArrowDown");
  p.press("ArrowDown");
  assert.equal(
    p.field.attrs["aria-activedescendant"],
    p.rows()[1].id,
    "the screen reader was not told which row is active",
  );
  p.press("Enter");
  assert.deepEqual(p.picked, ["prius-23"], "Enter did not pick the highlighted car");
  assert.equal(p.list.hidden, true, "picking a car left the list open");
  assert.equal(page.activeElement, p.field, "Enter dropped focus out of the search field");
});

// The pointer path picks the row under it, including the "My own car" row.
test("pressing on a row picks it", () => {
  const p = setup();
  p.field.focus();
  p.type("rav4");
  p.list.fire("mousedown", { target: p.rows()[0] });
  assert.deepEqual(p.picked, [CUSTOM_CAR_ID], "pressing the My own car row did not pick it");
  assert.equal(p.list.hidden, true, "picking a row left the list open");
});

// A search with no match still offers the way out, and the message itself is not a choice.
test("a search with no match offers only the My own car row", () => {
  const p = setup();
  p.field.focus();
  p.type("tesla");
  assert.equal(p.rows().length, 1, "a search with no match offered a row other than My own car");
  assert.match(els.carResults.children.at(-1).textContent, /No match/, "a search with no match said nothing");
});

// Leaving the field closes the list, but coming straight back keeps it open mid-search.
test("blur closes the list unless focus comes straight back", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const p = setup();
    p.field.focus();
    p.type("pri");
    p.field.blur();
    mock.timers.tick(50);
    p.field.focus();
    mock.timers.tick(500);
    assert.equal(p.list.hidden, false, "a quick refocus still let the blur close the list mid-search");
    p.field.blur();
    mock.timers.tick(500);
    assert.equal(p.list.hidden, true, "leaving the field never closed the list");
  } finally {
    mock.timers.reset();
  }
});

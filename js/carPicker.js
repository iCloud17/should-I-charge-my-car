// carPicker.js - the car search field and its results list. A combobox, not a
// menu: focus stays in the text field, so the active row is tracked by hand and
// published as aria-activedescendant (unlike dropdown.js, where rows take focus).

import { $, nextOptionIndex, enterAction } from "./ui.js";
import { carLabel } from "./cars.js";
import { CUSTOM_CAR_ID } from "./myCars.js";
import { showsCarListActions, pickerOpenQuery } from "./myCarsUi.js";
import { filterCars } from "./carSearch.js";
import { track } from "./analytics.js";

const optionId = (i) => `carOption-${i}`;

// `cars()` is the list to search. `onPick(id)` gets the chosen row's car id,
// CUSTOM_CAR_ID for the "My own car" row.
export function initCarPicker({ cars, onPick }) {
  const field = $("carSearch");
  const list = $("carResults");
  const actions = $("myCarsActions");
  // -1 when no row is active. Mouse hover deliberately does not move it.
  let activeIndex = -1;
  // The text Escape puts back, sampled only on focus and close. Not on open:
  // typing opens the list after the keystroke is already in the value.
  let restoreValue = "";
  // The pending deferred close from a blur, held so a refocus can cancel it.
  let blurTimer = null;

  const optionEls = () => [...list.querySelectorAll(".combo__item")];

  // The attribute a screen reader follows and the styling, set together so they cannot drift.
  function setActive(index) {
    const items = optionEls();
    activeIndex = index >= 0 && index < items.length ? index : -1;
    items.forEach((li, i) => {
      const on = i === activeIndex;
      li.classList.toggle("combo__item--active", on);
      li.setAttribute("aria-selected", on ? "true" : "false");
    });
    const active = activeIndex >= 0 ? items[activeIndex] : null;
    if (!active) {
      field.removeAttribute("aria-activedescendant");
      return;
    }
    field.setAttribute("aria-activedescendant", active.id);
    // "nearest" scrolls the 46vh results panel and leaves the page alone.
    active.scrollIntoView({ block: "nearest" });
  }

  // Hidden, not disabled, so the row leaves the tab order (see showsCarListActions).
  // Only the row is written here; renderMyCars owns the controls' own flags.
  function paintActions(listOpen) {
    // Focus cannot stay on a row about to be display:none; the open list belongs to the search field.
    if (listOpen && actions.contains(document.activeElement)) field.focus();
    actions.hidden = !showsCarListActions(listOpen);
  }

  function open(query) {
    list.innerHTML = "";

    const custom = document.createElement("li");
    custom.className = "combo__item combo__item--custom";
    custom.id = optionId(0);
    custom.dataset.id = CUSTOM_CAR_ID;
    custom.setAttribute("role", "option");
    custom.setAttribute("aria-selected", "false");
    custom.textContent = "\u270F\uFE0F My own car (enter numbers)";
    list.appendChild(custom);

    const results = filterCars(cars(), query);
    results.forEach((car, i) => {
      const li = document.createElement("li");
      li.className = "combo__item";
      li.id = optionId(i + 1); // the custom row is always option 0
      li.dataset.id = car.id;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");
      li.textContent = carLabel(car);
      list.appendChild(li);
    });
    if (!results.length && query.trim()) {
      const none = document.createElement("li");
      none.className = "combo__none";
      // A listbox may only hold options, so this message is a disabled one,
      // without .combo__item so the arrow keys skip it.
      none.setAttribute("role", "option");
      none.setAttribute("aria-disabled", "true");
      none.setAttribute("aria-selected", "false");
      // Points at the custom row above, in the same words as the (i) note.
      none.textContent = "No match. Pick \u201cMy own car\u201d at the top to enter your own.";
      list.appendChild(none);
    }

    list.hidden = false;
    field.setAttribute("aria-expanded", "true");
    paintActions(true);
    // The rows underneath just changed, so any previously active one is gone.
    setActive(-1);
  }

  // Every way the list closes comes through here, so the actions row always returns.
  function close() {
    clearTimeout(blurTimer);
    list.hidden = true;
    field.setAttribute("aria-expanded", "false");
    paintActions(false);
    // An active option in a hidden listbox points a screen reader at a row it cannot reach.
    field.removeAttribute("aria-activedescendant");
    activeIndex = -1;
    // Whatever the field reads now is the baseline the next search starts from.
    restoreValue = field.value;
  }

  // One commit path for mouse and keyboard. Enter keeps focus in the field so
  // a keyboard user is not dropped on <body>.
  function choose(li, keepFocus) {
    const id = li?.dataset.id;
    if (!id) return;
    onPick(id);
    close();
    if (!keepFocus) field.blur();
  }

  // Bookkeeping only: opening here hid the actions row for a Tab passing through.
  field.addEventListener("focus", () => {
    track("car-search-focused"); // diagnostic: did they engage the first step at all?
    // A pending blur close would shut the list mid-typing and bank a half query.
    clearTimeout(blurTimer);
    // boot() fills this field without a close, so first focus banks that label.
    restoreValue = field.value;
    field.select();
  });

  // Click, type or arrow to open. Click also fires on tap.
  field.addEventListener("click", () => {
    if (list.hidden) open(pickerOpenQuery(field.value));
  });
  field.addEventListener("input", () => open(field.value));
  // Deferred so a mousedown on a row lands before the list goes away.
  field.addEventListener("blur", () => {
    blurTimer = setTimeout(close, 120);
  });

  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest(".combo__item");
    if (!li) return;
    e.preventDefault(); // select before the input's blur hides the list
    choose(li, false);
  });

  // open() and close() stay the only writers of aria-expanded.
  field.addEventListener("keydown", (e) => {
    const closed = list.hidden;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); // otherwise the caret jumps to one end of the text
      if (closed) open(pickerOpenQuery(field.value));
      setActive(nextOptionIndex(activeIndex, optionEls().length, e.key));
    } else if (e.key === "Enter") {
      const action = enterAction(!closed, activeIndex);
      if (action === "ignore") return;
      e.preventDefault();
      // Nothing active means a soft keyboard (no arrow keys), so just close the list.
      if (action === "close") close();
      else choose(optionEls()[activeIndex], true);
    } else if (e.key === "Escape") {
      if (closed) return;
      e.preventDefault();
      field.value = restoreValue;
      close();
    }
    // Home and End stay with the text caret.
  });

  return { close };
}

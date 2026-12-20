// myCarsUi.js - pure rules for the saved-cars UI: what shows, what a car is
// called, and where a key moves the chip selection. No DOM, no storage.
// myCars.js owns what a saved car is; this file only reads it.

import { CUSTOM_CAR_ID } from "./myCars.js";
import { clipWholeCharacters } from "./storage.js";

// Null for the custom car, which has no row. Never throws: the dataset may not
// have loaded yet, and a failed lookup should cost the label, not the chip.
function rowFor(getCar, carId) {
  if (typeof getCar !== "function" || !carId || carId === CUSTOM_CAR_ID) return null;
  try {
    const row = getCar(carId);
    return row && typeof row === "object" ? row : null;
  } catch {
    return null;
  }
}

function trimmed(v) {
  return typeof v === "string" ? v.trim() : "";
}

// --- The disclosure rule ----------------------------------------------------

// From two saved cars, any saved car gets a name field (see showsNameField).
export function showsCarChrome(count) {
  return Number.isInteger(count) && count >= 2;
}

// A dead store reads every car as unsaved, so taps would do nothing. Stays shown at the cap to explain it.
export function showsAddControl(live, hasCar) {
  return Boolean(live) && Boolean(hasCar);
}

// Never "save": the numbers already save on every keystroke. This is list membership.
export function addControlLabel(isSaved) {
  return isSaved ? "Add a copy" : "Add this car";
}

// The default as the last term means no record is ever created nameless.
export function newCarName(copyName, typedName, defaultName) {
  return trimmed(copyName) || trimmed(typedName) || trimmed(defaultName);
}

// From the first saved car, so adding a car always visibly produces a chip.
export function showsChipRow(count) {
  return Number.isInteger(count) && count >= 1;
}

// Needs a selected saved car: removeActiveCar does nothing without one.
export function showsRemoveLink(count, isSaved) {
  return Number.isInteger(count) && count >= 1 && Boolean(isSaved);
}

// The open results list sits over this row, so hide it to keep taps off it.
export function showsCarListActions(listOpen) {
  return !listOpen;
}

// The custom car's label matches no car, so a fresh open searches from blank.
export function pickerOpenQuery(fieldValue) {
  return fieldValue === "My own car" ? "" : fieldValue;
}

// A named car keeps its field at one car; the count clause needs a saved car to write to.
export function showsNameField(count, isCustom, hasName, isSaved) {
  return (showsCarChrome(count) && Boolean(isSaved)) || Boolean(isCustom) || Boolean(hasName);
}

// --- What a car is called ---------------------------------------------------

// Stored on the record, not computed at paint, so renaming one car never moves
// another's label. Make and model only: the heading above already shows the
// year. An orphan's stored label loses its leading year (carLabel's prefix).
export function defaultCarName(saved, getCar) {
  if (saved?.carId === CUSTOM_CAR_ID) return "My own car";
  const row = rowFor(getCar, saved?.carId);
  const fromRow = trimmed(`${trimmed(row?.make)} ${trimmed(row?.model)}`);
  if (fromRow) return fromRow;
  return trimmed(saved?.label).replace(/^\d{4}\s+/, "") || "Car";
}

// Fills names on read and never writes: a write on load fires a storage event
// at every other tab, and tabs answering each other's writes never stop.
export function withDefaultNames(cars, getCar) {
  const list = Array.isArray(cars) ? cars : [];
  return list.map((c) => (trimmed(c?.name) ? c : { ...c, name: defaultCarName(c, getCar) }));
}

// --- What a chip is called --------------------------------------------------

// The fallback covers a name mid-retype or a record that skipped the read path.
export function chipBaseLabel(saved, getCar) {
  return trimmed(saved?.name) || defaultCarName(saved, getCar);
}

// Empty for a custom or orphaned car with no stored label.
export function chipFullName(saved, getCar) {
  const row = rowFor(getCar, saved?.carId);
  if (row) return `${row.year} ${row.make} ${row.model}`;
  return trimmed(saved?.label);
}

// Visible text first so voice control can match it (WCAG 2.5.3 Label in Name).
export function chipAccessibleName(visible, full) {
  const v = trimmed(visible);
  const f = trimmed(full);
  if (!f || f === v) return v;
  return `${v}, ${f}`;
}

export function buildChips(cars, getCar) {
  const list = Array.isArray(cars) ? cars : [];
  return list.map((c) => {
    const label = chipBaseLabel(c, getCar);
    return { id: c.id, label, accessibleName: chipAccessibleName(label, chipFullName(c, getCar)) };
  });
}

// The tile's record, not activeId: an older build can leave the two on different cars.
export function checkedChipId(saved) {
  return saved?.id ?? null;
}

// Via buildChips, so a message names a car the way its chip does.
export function chipLabelFor(cars, id, getCar) {
  return buildChips(cars, getCar).find((c) => c.id === id)?.label ?? "";
}

// --- What a copy is called --------------------------------------------------

// A trailing number is stripped only when the rest is the default name, so
// copies chain as "Car 3" (not "Car 2 2") while a typed "Model 3" stays whole.
export function copyBaseName(saved, getCar) {
  const plain = defaultCarName(saved, getCar);
  const name = trimmed(saved?.name);
  if (!name) return plain;
  const numbered = name.match(/^(.+?)\s+\d+$/);
  return numbered && numbered[1] === plain ? plain : name;
}

// Collisions are checked against what the chips show.
export function takenCarNames(cars, getCar) {
  return new Set(buildChips(cars, getCar).map((c) => c.label));
}

// The smallest free number from 2 (a number a removal freed is fair game).
// At the cap the base is clipped, never the number.
export function nextCopyName(base, taken, max) {
  const b = trimmed(base);
  if (!b) return "";
  const used = new Set(taken || []);
  const cap = Number.isInteger(max) && max > 0 ? max : 0;
  let n = 1;
  let name = "";
  // Terminates: distinct numbers give distinct names, and `used` is finite.
  do {
    n += 1;
    const tail = ` ${n}`;
    name = `${cap ? clipWholeCharacters(b, cap - tail.length).trimEnd() : b}${tail}`;
  } while (used.has(name));
  return name;
}

// --- What the car tile says -------------------------------------------------

// prefs.customName only ever described the custom car (migrateCars moves it
// there), so it answers empty for every other car.
export function legacyNameSlot(isCustom, customName) {
  return isCustom ? trimmed(customName) : "";
}

// Empty is right for a nameless saved car: falling back to the slot showed
// another car's name, and the next keystroke saved it onto this one.
export function nameFieldValue(saved, isCustom, customName) {
  return trimmed(saved?.name) || legacyNameSlot(isCustom, customName);
}

// A record pointing at a carId the dataset dropped is still a car ("orphan"),
// not the empty state. Custom is checked first because it has no row.
export function carTileSource(carId, car, saved) {
  if (!carId) return "none";
  if (carId === CUSTOM_CAR_ID) return "custom";
  if (car) return "dataset";
  return saved ? "orphan" : "none";
}

// Open with no car, or with one the card cannot price yet (MPG or mi/kWh blank, or not above 0).
export function carTileStartsOpen(source, mpg, miPerKwh) {
  const positive = (n) => Number.isFinite(n) && n > 0;
  return source === "none" || !(positive(mpg) && positive(miPerKwh));
}

// fallbackName (legacyNameSlot's answer) is consulted last, so a custom car
// with no record still reads `customName || "My car"`. `car` is null for a custom car.
export function carSummaryLabel(saved, car, fallbackName) {
  const name = trimmed(saved?.name);
  if (name) return name;
  if (car) return `${car.make} ${car.model}`;
  return saved?.label || fallbackName || "My car";
}

// --- Keyboard ---------------------------------------------------------------

// Unlike nextOptionIndex's combobox: Home/End are the group's (no caret), both
// arrow axes move because the row wraps, and an out-of-range index starts at 0.
export function nextChipIndex(current, count, key) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const at = Number.isInteger(current) && current >= 0 && current < count ? current : 0;
  if (key === "ArrowRight" || key === "ArrowDown") return at === count - 1 ? 0 : at + 1;
  if (key === "ArrowLeft" || key === "ArrowUp") return at === 0 ? count - 1 : at - 1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return at;
}

// --- Messages ---------------------------------------------------------------

// The store refuses at the cap rather than evicting, so name the limit and the
// way out. `limit` is the store's MAX_MY_CARS, passed in so the two cannot drift.
export function atCapMessage(limit) {
  return `You can save up to ${limit} cars. Remove one first to add another.`;
}

// Total over addMyCar's reasons, so no refusal goes unreported.
export function addRefusalMessage(reason, limit) {
  if (reason === "full") return atCapMessage(limit);
  return "That car could not be added. Try picking it again.";
}

// "added", not "saved": the typed numbers were saved; only the add failed.
export function addWriteFailedMessage(reason) {
  return `That car was not added. ${writeRefusalCause(reason)}`;
}

// Paired with removedMessage: the live region is all a screen reader hears of either.
export function addedMessage(label) {
  const l = trimmed(label);
  return l ? `Added ${l}.` : "Added this car.";
}

export function removedMessage(label) {
  const l = trimmed(label);
  return l ? `Removed ${l}.` : "Removed this car.";
}

// Reporting this removal as done would claim data was deleted while it is still on disk.
export function removeWriteFailedMessage(reason) {
  return `That car was not removed. ${writeRefusalCause(reason)}`;
}

export function nameWriteFailedMessage(reason) {
  return `That name was not saved. ${writeRefusalCause(reason)}`;
}

// "to this car" because the legacy per-model override did take them; the record is what missed out.
export function numbersWriteFailedMessage(reason) {
  return `Those numbers were not saved to this car. ${writeRefusalCause(reason)}`;
}

// The car stays on screen (a chip checked beside another car's numbers is
// worse); only which car opens next time was not saved.
export function selectionWriteFailedMessage(reason) {
  return `That car is shown, but was not saved as your selection. ${writeRefusalCause(reason)}`;
}

// "read-only" means a newer build wrote the data and a reload fixes it, so do
// not send that user to privacy settings. Unknown reasons get the storage sentence.
function writeRefusalCause(reason) {
  if (reason === "read-only") return "Reload to catch up with a newer version of this app.";
  return "This browser may be blocking site data.";
}

// Takes the chip label, not the year-make-model, which two copies of one model share.
export function removeConfirmQuestion(label) {
  const l = trimmed(label);
  return l ? `Remove ${l}?` : "Remove this car?";
}

// Another tab removed the car while the confirm was open. The question closes
// rather than moving to another car: the answer was about this one.
export function removeGoneMessage(label) {
  const l = trimmed(label);
  return l ? `${l} was already removed in another tab.` : "That car was already removed in another tab.";
}

// Names the saved cars because they are the one loss not on screen. `count` is
// what is on disk; anything that is not a count gets the question with no number.
export function resetConfirmQuestion(count) {
  if (!Number.isInteger(count) || count < 1) return "Clear your car, prices and settings?";
  if (count === 1) return "Delete your saved car and reset everything?";
  return `Delete your ${count} saved cars and reset everything?`;
}

export function resetDoneMessage() {
  return "Everything was reset.";
}

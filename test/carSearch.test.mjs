// carSearch.test.mjs - what the car search field finds for what people type.
// Run with:  node --test

import { test } from "node:test";
import assert from "node:assert/strict";

import { filterCars } from "../js/carSearch.js";

const CARS = [
  { year: 2024, make: "Lexus", model: "NX 450h Plus AWD" },
  { year: 2022, make: "Lexus", model: "RX 450h AWD" },
  { year: 2023, make: "Audi", model: "Q5 TFSIe quattro" },
  { year: 2023, make: "Toyota", model: "Prius Prime" },
  { year: 2021, make: "Toyota", model: "RAV4 Prime" },
];
const found = (query) => filterCars(CARS, query).map((c) => `${c.year} ${c.model}`);

// Badges are typed the way they are written on the car, not the way the EPA lists them.
test("a badge typed with a plus sign or a space finds the car", () => {
  assert.deepEqual(
    found("450h+"),
    ["2024 NX 450h Plus AWD"],
    "450h+ missed the 450h Plus or also listed the plain 450h",
  );
  assert.deepEqual(found("tfsi e"), ["2023 Q5 TFSIe quattro"], "TFSI e did not find the TFSIe");
});

// People type the bits they remember, in whatever order.
test("every typed word must match, in any order and any case", () => {
  assert.deepEqual(found("PRIME 2023"), ["2023 Prius Prime"], "year and model in reverse order missed the car");
  assert.deepEqual(found("toyota prime"), ["2023 Prius Prime", "2021 RAV4 Prime"], "a make and a word lost a match");
  assert.deepEqual(found("toyota tesla"), [], "a word in no label still matched a car");
});

// An empty or blank field lists the whole dataset in its own order.
test("a blank search lists every car", () => {
  assert.equal(filterCars(CARS, "  ").length, CARS.length, "a blank search hid some cars");
});

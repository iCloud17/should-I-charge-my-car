// The EPA vehicles.csv reader the data scripts share.
import { test } from "node:test";
import assert from "node:assert/strict";
import { csvRows } from "../scripts/epaCsv.mjs";

// A quoted field keeps its commas and its doubled quotes as written.
test("a quoted model name reads the way the EPA wrote it", () => {
  const csv = 'make,model,year\nBMW,"330e, ""xDrive"" Sedan",2021\n';
  assert.deepEqual(
    csvRows(csv, ["model", "year"]),
    [{ model: '330e, "xDrive" Sedan', year: "2021" }],
    "the model name should survive its comma and quotes",
  );
});

// A renamed column stops the script instead of seeding blank values.
test("a column missing from the header is an error, not a blank", () => {
  const csv = "make,modelName,year\nBMW,330e,2021\n";
  assert.throws(() => csvRows(csv, ["make", "model"]), /model/, "a renamed column should stop the seed");
});

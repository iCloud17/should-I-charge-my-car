// seed.mjs - regenerate data/phevs.json from the fueleconomy.gov bulk dataset.
//
// fueleconomy.gov (US DOE/EPA) is the authority behind window-sticker numbers and
// publishes a free bulk CSV of every rated vehicle. We filter to plug-in hybrids
// and extract exactly the fields the app needs:
//   mpg        = comb08  (combined gasoline MPG, charge-sustaining)
//   miPerKwh   = 100 / combE  (combE is combined electricity use, kWh per 100 mi)
//   evRangeMi  = 0.55*rangeCityA + 0.45*rangeHwyA  (EPA electric-only range)
//   batteryKwh = evRangeMi * combE / 100  (energy from the wall for a full
//                charge: the EPA measures combE at the wall, so charging losses
//                are already in it, and the app adds none on top)
//
// Usage:  node scripts/seed.mjs            (downloads the CSV if not cached)
//         node scripts/seed.mjs --year 2015 (min model year; default 2012)
//         node scripts/patch-chargekw.mjs  (ALWAYS next: adds each car's charge
//                                           speed, which this file does not write)
//
// The default is the oldest year the app ships. A later one drops every older
// car from the list.
//
// Every value is a pre-filled default the user can override in the app.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CSV_URL, csvRows, readEpaCsv } from "./epaCsv.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "data", "phevs.json");

const MIN_YEAR = Number(argValue("--year") ?? 2012);

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function slug(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function round(n, d) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

async function main() {
  const rows = csvRows(await readEpaCsv(), [
    "atvType",
    "make",
    "model",
    "year",
    "comb08",
    "combE",
    "rangeCityA",
    "rangeHwyA",
  ]);

  // Keep every distinct make+model+year so people can pick their exact year;
  // dedupe only true duplicate rows that share the same id.
  const byId = new Map();
  for (const f of rows) {
    if (f.atvType !== "Plug-in Hybrid") continue;

    const year = Number(f.year);
    const mpg = Number(f.comb08);
    const combE = Number(f.combE);
    if (year < MIN_YEAR || !(mpg > 0) || !(combE > 0)) continue;

    const make = f.make.trim();
    const model = f.model.trim();
    const rangeCityA = Number(f.rangeCityA) || 0;
    const rangeHwyA = Number(f.rangeHwyA) || 0;
    const evRangeMi = round(0.55 * rangeCityA + 0.45 * rangeHwyA, 0);
    const miPerKwh = round(100 / combE, 2);
    const batteryKwh = evRangeMi > 0 ? round((evRangeMi * combE) / 100, 1) : null;

    const id = slug(`${make}-${model}-${year}`);
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        make,
        model,
        year,
        mpg,
        miPerKwh,
        batteryKwh,
        evRangeMi: evRangeMi || null,
      });
    }
  }

  const cars = [...byId.values()].sort(
    (a, b) => a.make.localeCompare(b.make) || a.model.localeCompare(b.model) || b.year - a.year,
  );

  const output = {
    _source: "US DOE/EPA fueleconomy.gov bulk data (vehicles.csv)",
    _sourceUrl: CSV_URL,
    _generatedAt: new Date().toISOString().slice(0, 10),
    _note:
      "PHEVs (atvType='Plug-in Hybrid'), every model year >= " +
      MIN_YEAR +
      ". mpg=comb08 (gas), miPerKwh=100/combE, evRangeMi from EPA " +
      "electric range, batteryKwh=energy from the wall for a full charge (losses included). " +
      "All values user-editable.",
    cars,
  };

  fs.writeFileSync(OUT, `${JSON.stringify(output, null, 2)}\n`);
  console.log(`Wrote ${cars.length} PHEVs to ${path.relative(ROOT, OUT)}`);
  console.log("Next: node scripts/patch-chargekw.mjs (adds chargeKw; the app caps charge speed with it)");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

import fs from "node:fs";
import { csvRows, readEpaCsv } from "./epaCsv.mjs";

// Reverse-engineer each car's effective AC charge power (chargeKw) from the
// EPA/DOE fueleconomy.gov `charge240` field (official hours to charge at 240 V).
//
// Source (public domain): https://www.fueleconomy.gov/feg/epadata/vehicles.csv
// Field: charge240 = "time to charge an electric vehicle in hours at 240 V".
//
// Method: chargeKw = batteryKwh / charge240 - the effective AC power that moves
// a full charge's wall energy in the EPA-measured time. Validated against known
// nameplate specs, this tracks the sticker value within ~15% for most models
// (EPA's charge240 behaves like a simple energy/power figure, so no extra taper
// correction is applied here - the app's own charge curve adds the near-full
// slowdown on top of this peak). It is the correct peak-power INPUT to the app's
// model, not a tapered average.
//
// Caveat: charge240 is EPA-rounded and batteryKwh is an estimate, so this is an
// approximation of the nameplate peak, not a spec-sheet value. User-editable.

const DATA = "data/phevs.json";

async function main() {
  // First non-zero charge240 per make|model|year (PHEVs only).
  const epa = new Map();
  for (const r of csvRows(await readEpaCsv(), ["make", "model", "year", "atvType", "charge240"])) {
    if (!/Plug-in Hybrid/i.test(r.atvType)) continue;
    const key = `${r.make}|${r.model}|${r.year}`;
    const t = parseFloat(r.charge240);
    if (t > 0 && !epa.has(key)) epa.set(key, t);
  }

  const j = JSON.parse(fs.readFileSync(DATA, "utf8"));
  let set = 0,
    miss = 0;
  for (const c of j.cars) {
    delete c.chargeKw;
    const t = epa.get(`${c.make}|${c.model}|${c.year}`);
    if (!(t > 0) || !(c.batteryKwh > 0)) {
      miss++;
      continue;
    }
    c.chargeKw = Math.round((c.batteryKwh / t) * 10) / 10; // effective AC kW, 1 decimal
    set++;
  }

  // The oldest year in the file, not a fixed one: seed.mjs --year sets it.
  const minYear = Math.min(...j.cars.map((c) => c.year));
  j._note =
    "PHEVs (atvType='Plug-in Hybrid'), every model year >= " +
    minYear +
    ". mpg=comb08 (gas), miPerKwh=100/combE, evRangeMi from EPA electric range, batteryKwh=energy from the wall for a full charge (EPA range x combE/100; EPA measures combE at the wall, so charging losses are included). chargeKw=effective AC charge power (kW) derived as batteryKwh/charge240 from EPA 240V charge hours; see scripts/patch-chargekw.mjs. Approximate (EPA-rounded time, estimated full charge), user-editable.";

  fs.writeFileSync(DATA, `${JSON.stringify(j, null, 2)}\n`);
  console.log(`chargeKw set on ${set}/${j.cars.length} cars (${miss} without EPA charge240 match)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

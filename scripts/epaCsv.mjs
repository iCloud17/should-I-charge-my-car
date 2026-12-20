// epaCsv.mjs - the EPA vehicles.csv that seed.mjs and patch-chargekw.mjs both
// read: downloaded once, cached beside this file, and read by column name.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CSV_URL = "https://www.fueleconomy.gov/feg/epadata/vehicles.csv";
const CSV_CACHE = path.join(path.dirname(fileURLToPath(import.meta.url)), ".vehicles.cache.csv");

export async function readEpaCsv() {
  if (fs.existsSync(CSV_CACHE)) {
    console.log(`Using cached CSV: ${CSV_CACHE}`);
    return fs.readFileSync(CSV_CACHE, "utf8");
  }
  console.log(`Downloading ${CSV_URL} ...`);
  const res = await fetch(CSV_URL);
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const text = await res.text();
  fs.writeFileSync(CSV_CACHE, text);
  console.log(`Cached to ${CSV_CACHE} (${(text.length / 1e6).toFixed(1)} MB)`);
  return text;
}

// A doubled quote inside a quoted field is one literal quote.
export function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

// Each row as { name: value } for the columns asked for. A column the header
// lacks throws, since a renamed one would otherwise read as blank in every row.
export function csvRows(text, names) {
  const [head, ...lines] = text.split(/\r?\n/);
  const header = parseCsvLine(head);
  const missing = names.filter((n) => !header.includes(n));
  if (missing.length) throw new Error(`vehicles.csv has no ${missing.join(", ")} column`);
  const at = names.map((n) => header.indexOf(n));
  return lines.filter(Boolean).map((line) => {
    const f = parseCsvLine(line);
    return Object.fromEntries(names.map((n, i) => [n, f[at[i]] ?? ""]));
  });
}

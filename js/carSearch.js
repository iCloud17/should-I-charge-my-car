// carSearch.js - matching for the car search field. Case and punctuation are
// ignored and "+" reads as "plus", so "450h+" finds "450h Plus"; every typed
// word must appear.

const normalize = (s) =>
  String(s)
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function filterCars(cars, query) {
  const q = normalize(query);
  if (!q) return cars;
  const words = q.split(" ");
  return cars.filter((c) => {
    const label = normalize(`${c.year} ${c.make} ${c.model}`);
    return words.every((w) => label.includes(w));
  });
}

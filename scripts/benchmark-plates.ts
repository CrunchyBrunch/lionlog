// Offline evaluation only. Input is an already frozen LionLog catalog directory.
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { validatePsuSnapshotStructure } from "../infrastructure/psu/snapshot-contract.ts";
import { PsuMenuProvider } from "../infrastructure/psu/psu-menu-provider.ts";
import { resolveStations, stationLabel } from "../domain/stations.ts";
import { guide, usualAmounts } from "../domain/food-guide.ts";
import type { MenuItem } from "../domain/dining.ts";
import { eligible, optionsFor, rankPlates, role, sameFood, targetError, type MealRequest } from "../domain/recommendation.ts";
import { plateTotals, type Goals, type Portions } from "../domain/plate.ts";

const goals: Goals[] = process.argv.includes("--grid")
  ? [350, 500, 650, 800].flatMap(calories => [20, 30, 40, 50].map(proteinG => ({ calories, proteinG })))
  : [
  { proteinG: 35 }, { calories: 560, proteinG: 48 },
  { calories: 560, proteinG: 48, carbsG: 45, fatG: 21 },
  { calories: 400, proteinG: 65 }, { carbsG: 0 }, { fatG: 15 }, { calories: 650 },
];

function measure(request: MealRequest, portions: Portions) {
  const totals = plateTotals(request.menu.items, portions);
  const values: Goals = {};
  const errors: Goals = {};
  for (const {key, value, missing} of totals) {
    if (request.goals[key] === undefined) continue;
    assert.equal(missing, 0);
    values[key] = value;
    errors[key] = Math.abs(request.goals[key] - value);
  }
  return { error: targetError(values, request.goals), errors };
}

// Choose one main, then add the single most helpful side, up to twice.
function greedy(request: MealRequest) {
  const pool = request.menu.items.filter(item => eligible(item, request));
  let plate: Portions = {};
  let error = Infinity;
  for (const kind of ["main", "side", "side"]) {
    let next = plate;
    for (const item of pool) {
      const station = stationLabel(request.stations.get(item.venueId)!);
      if (role(item, station) !== kind || pool.some(other => plate[other.id] && sameFood(other, item))) continue;
      for (const amount of optionsFor(item, station)) {
        const attempt = { ...plate, [item.id]: amount };
        const result = measure(request, attempt);
        if (result.error < error) { next = attempt; error = result.error; }
      }
    }
    if (next === plate) break;
    plate = next;
  }
  return plate;
}

const root = process.argv[2];
if (!root) throw new Error("Pass a frozen LionLog menu-data/v2 directory.");
function read(file: string) { return JSON.parse(readFileSync(path.join(root, file), "utf8")); }
const results = [];
let skipped = 0;
for (const entry of read("catalog.json").snapshots) {
  assert.match(entry.snapshotUrl, /^\.\/snapshots\/[\d-]+\/\d+\/[a-z-]+\.json$/);
  const snapshot = validatePsuSnapshotStructure(read(entry.snapshotUrl));
  const provider = new PsuMenuProvider({ listMenus: async () => [], readMenu: async () => snapshot },
    { now: () => new Date(snapshot.retrievedAt) });
  const { menu, venues } = await provider.getMenuSelection({ ...snapshot.query, venueIds: [] });
  const stations = resolveStations(venues, "all").allowed;
  assert.equal(menu.source.mode, "cached");
  const counter = (item: MenuItem) => stationLabel(stations.get(item.venueId) ?? "");
  for (const goal of goals) {
    const request: MealRequest = { menu, goals: goal, stations, excluded: [], avoid: [], locks: {} };
    const baseline = greedy(request);
    const start = performance.now();
    const ranked = rankPlates(request);
    const ms = performance.now() - start;
    if (!ranked.length) { assert.deepEqual(baseline, {}); skipped++; continue; }
    for (const plate of ranked) {
      assert.ok(Object.keys(plate).length <= 3);
      for (const [id, n] of Object.entries(plate)) {
        const item = menu.items.find(food => food.id === id)!;
        assert.ok(eligible(item, request) && (optionsFor(item, counter(item)).includes(n) || usualAmounts(item, guide(item, counter(item)).part, guide(item, counter(item)).look).includes(n)));
      }
    }
    const names = menu.items.filter(i => ranked[0][i.id]).map(i => i.food.name);
    results.push({ menu: entry.snapshotUrl, goal, ms, names, greedy: measure(request, baseline), ranked: measure(request, ranked[0]) });
  }
}
function stats(values: number[]) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return { n: values.length, mean: values.reduce((a, b) => a + b, 0) / values.length,
    median: (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2, worst: values.at(-1) };
}
console.log({ skipped, timedMs: stats(results.map(r => r.ms)),
  better: results.filter(r => r.ranked.error < r.greedy.error).length,
  worse: results.filter(r => r.ranked.error > r.greedy.error).length });
for (const method of ["greedy", "ranked"] as const) {
  console.log(method, stats(results.map(r => r[method].error)));
  for (const key of ["calories", "proteinG", "carbsG", "fatG"] as const) {
    const errors = results.flatMap(r => r[method].errors[key] ?? []);
    if (errors.length) console.log(key, stats(errors));
  }
}
console.log("Worst ranked", results.sort((a, b) => b.ranked.error - a.ranked.error)[0]);
if (process.argv.includes("--details")) console.log(JSON.stringify(results));

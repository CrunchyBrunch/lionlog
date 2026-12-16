import test from "node:test";
import assert from "node:assert/strict";
import { rankPlates, eligible, isNotice, optionsFor, targetError, type MealRequest } from "../domain/recommendation.ts";
import { plateTotals, type Goals } from "../domain/plate.ts";
import { readScope, resolveStations, stationGroup } from "../domain/stations.ts";
import { restoreDraft, restoreFilters, restoreGoals, plateKey, serializeDraft } from "../application/plate-storage.ts";
import { menuForDisplay } from "../application/service-date.ts";
import type { MenuItem, Menu } from "../domain/dining.ts";

const query = { hallId: "psu:campus:13", mealPeriodId: "dinner", serviceDate: "2026-12-14", venueIds: [] };
function item(name: string, venueId: string, label: string, calories: number, proteinG: number | null, carbsG: number, fatG: number): MenuItem {
  return { id: name, food: { id: name, name, ingredients: name === "Fresh Greens" ? "Greens, peanuts" : "Listed", servings: [{ id: name, displayLabel: label,
    sourceUnit: null, sourceQuantity: null, nutrition: { calories, proteinG, carbsG, fatG } }] }, venueId, availability: query };
}
const main = item("Grilled Chicken", "a", "1 EACH", 313, 42.2, 0.3, 14.8);
const potato = item("Baked Potato", "b", "1 EACH", 214, 5, 41.9, 3.8);
const greens = item("Fresh Greens", "b", "3 OZ", 32, 1.1, 2.3, 2.4);
const muffin = item("Corn Muffin", "b", "1 EACH", 182, 3.8, 29.3, 5.7);
const other = item("Turkey Burger", "c", "1 EACH", 560, 48, 45, 21);
const venues = ["SOUTH SIDE BUFFET ENTREES (0)", "SOUTH SIDE BUFFET SIDES (0)", "Grill"].map((displayName, i) =>
  ({ displayName, id: "abc"[i], hallId: query.hallId }));
const buffet = ["South Side Buffet"];
const menu: Menu = { query, items: [main, potato, greens, muffin, other], source: { mode: "live", label: "Published",
  snapshotId: "one", freshUntil: "2026-12-15T00:00:00Z", retainUntil: "2026-12-16T00:00:00Z" } };
const request: MealRequest = { menu, stations: resolveStations(venues, buffet).allowed,
  goals: { calories: 560, proteinG: 48 }, locks: {}, excluded: [], avoid: [] };

test("whole posted servings, stable alternatives and one physical buffet beat an out-of-scope exact fit", () => {
  const result = rankPlates(request);
  assert.deepEqual(result, rankPlates(request));
  assert.deepEqual(result[0], { [main.id]: 1, [potato.id]: 1, [greens.id]: 1 });
  assert.deepEqual(plateTotals(menu.items, result[0]).map(t => t.value), [559, 48.3, 44.5, 21]);
  assert.ok(result.length > 1 && result.every(p => !(other.id in p)));
  assert.deepEqual(optionsFor(main), [1]);
  for (const label of ["1/2 OZ", "2 1/2 OZ", "2.5 OZ"]) {
    const side = item("Rice", "b", label, 90, 3, 12, 2);
    assert.deepEqual(optionsFor(side), [1, 0.5, 1.5]);
    assert.equal(plateTotals([side], { Rice: 1.5 })[0].value, 135);
  }
});

test("station choices fail closed and retain surviving categories without guessing other buffets", () => {
  assert.deepEqual([...resolveStations(venues.slice(1), buffet).allowed.keys()], ["b"]);
  assert.equal(resolveStations(venues.slice(2), buffet).allowed.size, 0);
  assert.equal(resolveStations(venues, readScope(null)).allowed.size, 3);
  for (const raw of ["bad", "[]", '["missing"]', "[3]"]) {
    assert.deepEqual(rankPlates({ ...request, stations: resolveStations(venues, readScope(raw)).allowed }), []);
  }
  const partial = resolveStations(venues.slice(2), [...buffet, stationGroup(venues[2])]);
  assert.deepEqual(partial.missing, buffet);
  assert.deepEqual([...partial.allowed.keys()], ["c"]);
  assert.equal(resolveStations(venues.map(v => ({ ...v, hallId: "other" })), buffet).allowed.size, 0);
});

test("all target subsets, including zero grams, preserve blanks and known values", () => {
  const targets = { calories: 560, proteinG: 48, fatG: 0, carbsG: 45 };
  for (let mask = 0; mask < 16; mask++) {
    const goals: Goals = Object.fromEntries(Object.entries(targets).filter((_, i) => mask & (1 << i)));
    assert.deepEqual(restoreGoals(JSON.stringify(goals)), goals);
    assert.equal(rankPlates({ ...request, goals }).length > 0, mask !== 0);
  }
  assert.deepEqual(restoreGoals('{"calories":0,"proteinG":0}'), { proteinG: 0 });
  assert.equal(targetError({ proteinG: 39 }, { proteinG: 40 }), targetError({ proteinG: 41 }, { proteinG: 40 }));
  assert.equal(targetError({ fatG: 1 }, { fatG: 0 }), 0.2);
  assert.ok(eligible(item("Water", "a", "8 OZ", 0, 0, 0, 0), request));
});

test("locks, food exclusions, diet labels and requested nutrients are hard constraints", () => {
  const locked = { ...request, locks: { [greens.id]: 1.5 } };
  const plates = rankPlates(locked);
  assert.ok(plates.length > 1 && plates.every(p => p[greens.id] === 1.5));
  for (const invalid of [{ locks: { absent: 1 } }, { locks: { [other.id]: 1 } },
    { locks: { [greens.id]: -1 } }, { excluded: ["fresh greens"] }, { excluded: ["grilled chicken"] },
    { avoid: ["vegan" as const] }, { avoid: ["peanuts" as const] }]) assert.deepEqual(rankPlates({ ...locked, ...invalid }), []);
  const unknown = item("Tofu", "a", "1 scoop", 150, null, 0, 7);
  assert.ok(!eligible(unknown, request));
  assert.ok(eligible(unknown, { ...request, goals: { carbsG: 0 } }));
  assert.ok(!eligible({ ...main, availability: { ...query, serviceDate: "2026-12-13" } }, request));
  assert.ok(!eligible(item("Tofu", "a", "Serving information unavailable", 20, 1, 3, 0), request));
  assert.ok(restoreFilters("broken").invalid);
  assert.ok(isNotice("*Fruit and yogurt selection varies daily"));
  assert.ok(isNotice("We Proudly Serve Starbucks"));
  assert.ok(!eligible(item("CYO Burger", "a", "1 SERVG", 0, 0, 0, 0), request));
});

test("only fresh snapshots generate, partial menus remain scoped, stale and expired cannot generate", () => {
  const cached = { ...menu, source: { ...menu.source, mode: "cached" as const, completeness: "partial" as const, omittedObservationCount: 1 } };
  assert.deepEqual(rankPlates({ ...request, menu: cached }), rankPlates(request));
  for (const day of [15, 16]) {
    const display = menuForDisplay(cached, new Date(Date.UTC(2026, 11, day, 1)));
    assert.equal(display.source.mode, day === 15 ? "stale" : "unavailable");
    assert.deepEqual(rankPlates({ ...request, menu: display }), []);
  }
});

test("draft and locks bind to validated IDs, amounts, mode and revision", () => {
  const portions = { [main.id]: 1, [greens.id]: 1.5 };
  const raw = JSON.stringify({ portions, locks: { [main.id]: 1, [greens.id]: 2 }, key: plateKey(menu), pickup: true });
  assert.deepEqual(restoreDraft(raw, menu), { portions, locks: { [main.id]: 1 }, pickup: true, edited: true });
  assert.equal(restoreDraft(raw, { ...menu, items: [main] }), null);
  assert.equal(restoreDraft(raw, { ...menu, source: { ...menu.source, snapshotId: "two" } }), null);
  assert.equal(restoreDraft(raw, { ...menu, source: { ...menu.source, mode: "sample" } }), null);
  assert.deepEqual(restoreDraft(raw, { ...menu, source: { ...menu.source, mode: "cached" } }), restoreDraft(raw, menu));
});

test("a validated rollback restores the previous draft without importing its foods into the replacement", () => {
  const draft = { portions: { [main.id]: 1 }, locks: { [main.id]: 1 }, pickup: true, edited: true };
  const next = { ...menu, source: { ...menu.source, snapshotId: "two" } };
  const a = serializeDraft(null, plateKey(menu), draft);
  const b = serializeDraft(a, plateKey(next), { ...draft, portions: { [potato.id]: 1 }, locks: {} });
  assert.deepEqual(restoreDraft(b, menu), draft);
  assert.deepEqual(restoreDraft(b, next)?.portions, { [potato.id]: 1 });
});

test("two stations with identical cleaned labels stay independently selectable", () => {
  const grill = venues[2];
  const similar = { ...grill, id: "second", displayName: "Grill (0)" };
  const saved = JSON.stringify([stationGroup(grill)]);
  const selection = resolveStations([grill, similar], readScope(saved));
  assert.equal(selection.groups.size, 2);
  assert.deepEqual([...selection.allowed.keys()], [grill.id]);
  assert.equal(resolveStations([similar], readScope(saved)).allowed.size, 0);
});

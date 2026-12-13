import test from "node:test";
import assert from "node:assert/strict";
import type { Menu, MenuItem } from "../domain/dining.ts";
import { findFoods, plateTotals, validPortion } from "../domain/plate.ts";
import { plateKey, restorePlate, restoreGoals, resumePeriod, defaultPeriod } from "../application/plate-storage.ts";

function food(id: string, calories: number | null, proteinG: number | null): MenuItem {
  return { id, food: { id, name: id, servings: [{
    id, sourceQuantity: 2, sourceUnit: "1/2 OZ", displayLabel: "2 1/2 OZ",
    nutrition: { calories, proteinG, carbsG: 1.3, fatG: 0 },
  }] }, venueId: "grill", availability: { serviceDate: "2026-12-13", mealPeriodId: "lunch" } };
}

const items = [food("Brown rice", 150, 6), food("Eggs", 200, 16), food("Unknown", null, null), food("Water", 0, 0)];
const menu: Menu = { items,
  query: { serviceDate: "2026-12-13", hallId: "east", mealPeriodId: "lunch", venueIds: [] },
  source: { mode: "live", label: "Live", snapshotId: "one" } };

test("posted servings scale once, independent of the parsed weight", () => {
  const totals = plateTotals(items, { "Brown rice": 1.5, Eggs: 0.5, Water: 1 });
  assert.deepEqual(totals.map(t => t.value), [325, 17, 3.9, 0]);
  assert.ok(totals.every(t => !t.missing));
  const partial = plateTotals(items, { Eggs: 1, Unknown: 1 });
  assert.deepEqual(partial.map(t => t.missing), [1, 1, 0, 0]);
  assert.deepEqual(plateTotals(items, {}).map(t => t.value), [0, 0, 0, 0]);
});

test("filter and rank known values stably, keeping zero distinct from unavailable", () => {
  assert.deepEqual(findFoods(items, " RI brown ", "menu"), [items[0]]);
  assert.deepEqual(findFoods(items, "", "protein"), [items[1], items[0], items[3], items[2]]);
  assert.deepEqual(findFoods(items, "", "calories"), [items[3], items[0], items[1], items[2]]);
  assert.deepEqual(findFoods(items, "", "density"), [items[1], items[0], items[2], items[3]]);
  assert.deepEqual(findFoods(items, "zz", "menu"), []);
});

test("draft counts require identical source, context and revision, even for the same item ID", () => {
  const draft = JSON.stringify({ key: plateKey(menu), portions: { Eggs: 1, Unknown: -1, missing: 2 } });
  assert.deepEqual(restorePlate(draft, { ...menu, source: { ...menu.source, mode: "cached" } }), { Eggs: 1 });
  for (const change of [{ hallId: "west" }, { serviceDate: "2026-12-14" }, { mealPeriodId: "dinner" }]) {
    assert.deepEqual(restorePlate(draft, { ...menu, query: { ...menu.query, ...change } }), {});
  }
  for (const change of [{ snapshotId: "two" }, { mode: "sample" }, { mode: "unavailable" }] as const) {
    assert.deepEqual(restorePlate(draft, { ...menu, source: { ...menu.source, ...change } }), {});
  }
  assert.deepEqual(restorePlate("invalid", menu), {});
  assert.deepEqual(restoreGoals('{"proteinG":25,"calories":-5,"fatG":"wrong","a":4}'), { proteinG: 25 });
  for (const value of [0, 0.1, -1, 51, Infinity, NaN, "1"]) assert.equal(validPortion(items[0], value), false);
  const periods = [{ id: "lunch", displayName: "Lunch" }];
  assert.equal(resumePeriod(draft, "2026-12-13", "east", periods), "lunch");
  assert.equal(resumePeriod(draft, "2026-12-14", "east", periods), undefined);
});

test("initial period uses campus local time including daylight saving", () => {
  const at = (iso: string) => defaultPeriod("America/New_York", new Date(iso));
  assert.equal(at("2026-12-13T15:59Z"), "breakfast");
  assert.equal(at("2026-12-13T16:00Z"), "lunch");
  assert.equal(at("2026-06-10T20:00Z"), "dinner");
});

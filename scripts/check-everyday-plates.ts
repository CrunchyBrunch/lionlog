// Measure a frozen, already published directory. No network access or source ingestion.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { everydayPlates, plannable } from "../domain/everyday-plate.ts";
import { dishList } from "../domain/dish-list.ts";
import { allergenRules, hasIngredients, type Avoid } from "../domain/food-rules.ts";
import { role, type MealRequest } from "../domain/recommendation.ts";
import { resolveStations, stationLabel } from "../domain/stations.ts";
import { assertSnapshotMatchesCatalog, validatePsuPublicationCatalog } from "../infrastructure/psu/publication-catalog.ts";
import { PsuMenuProvider } from "../infrastructure/psu/psu-menu-provider.ts";
import { validatePsuSnapshotForBrowser } from "../infrastructure/psu/snapshot-contract.ts";

const root = process.argv[2];
if (!root) throw new Error("Pass a frozen LionLog menu-data/v2 directory.");
const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const catalog = validatePsuPublicationCatalog(read("catalog.json"));
const known = new Set(dishList.flatMap(([, , , , names]) => names.map(name => name.toLowerCase())));
const unknown = new Set<string>();
const profiles: Record<string, readonly Avoid[]> = {
  everyday: [], vegetarian: ["vegetarian"], vegan: ["vegan"], halal: ["halal"], allNine: allergenRules,
};
const plates: Record<string, number> = Object.fromEntries(Object.keys(profiles).map(key => [key, 0]));
let nonempty = 0, rows = 0, undocumented = 0, mainsAndSides = 0, usable = 0;
for (const entry of catalog.snapshots) {
  assert.match(entry.snapshotUrl, /^\.\/snapshots\/[\d-]+\/\d+\/[a-z-]+\.json$/);
  const snapshot = await validatePsuSnapshotForBrowser(read(entry.snapshotUrl));
  assertSnapshotMatchesCatalog(snapshot, entry, catalog.parserVersion);
  const provider = new PsuMenuProvider({ listMenus: async () => [], readMenu: async () => snapshot },
    { now: () => new Date(snapshot.retrievedAt) });
  const { menu, venues } = await provider.getMenuSelection({ ...snapshot.query, venueIds: [] });
  assert.equal(menu.source.mode, "cached");
  if (!menu.items.length) continue;
  nonempty++;
  const stations = resolveStations(venues, "all").allowed;
  const request: MealRequest = { menu, goals: {}, stations, avoid: [], excluded: [], locks: {} };
  for (const item of menu.items) {
    rows++;
    if (!known.has(item.food.name.toLowerCase())) unknown.add(item.food.name);
    if (!hasIngredients(item.food)) undocumented++;
    if (role(item, stationLabel(stations.get(item.venueId)!)) === "other") continue;
    mainsAndSides++;
    if (plannable(item, request)) usable++;
  }
  for (const [key, avoid] of Object.entries(profiles)) {
    const [plate] = everydayPlates({ ...request, avoid }, "balanced");
    if (!plate) continue;
    for (const id of Object.keys(plate)) {
      const item = menu.items.find(candidate => candidate.id === id);
      assert.ok(item && hasIngredients(item.food) && plannable(item, { ...request, avoid }));
    }
    plates[key]++;
  }
}
console.log(JSON.stringify({ dates: catalog.serviceDates, menus: catalog.snapshots.length, nonempty, rows,
  undocumented, mainsAndSides, usable, plates, unlistedNames: [...unknown].sort() }, null, 2));

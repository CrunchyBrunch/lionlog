import { dishList } from "../domain/dish-list.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { everydayPlates, inOrder, moods, picksFor, plateParts, suggestAddition } from "../domain/everyday-plate.ts";
import { believable, guide, plainAmount, plainName, plainStation } from "../domain/food-guide.ts";
import { allergenRules, avoidReason, dietRules, type Avoid } from "../domain/food-rules.ts";
import { plateTotals } from "../domain/plate.ts";
import { eligible, rankPlates, type MealRequest } from "../domain/recommendation.ts";
import { resolveStations } from "../domain/stations.ts";
import { restoreFilters, restoreMode } from "../application/plate-storage.ts";
import type { Menu, MenuItem } from "../domain/dining.ts";
import type { FoodItem } from "../domain/nutrition.ts";

type Row = [string, string, string, number | null, number | null, number | null, number | null, string, string];
const { foods } = JSON.parse(readFileSync(new URL("./fixtures/food-guide.json", import.meta.url), "utf8")) as { foods: Row[] };
const query = { hallId: "psu:campus:11", mealPeriodId: "dinner", serviceDate: "2026-12-15", venueIds: [] };

function dish([name, station, label, calories, proteinG, carbsG, fatG]: Row, extra: Partial<FoodItem> = {}): MenuItem {
  return { id: name, venueId: station, availability: query, food: { id: name, name, ingredients: "Listed ingredients", allergens: [], dietaryTraits: [], ...extra,
    servings: [{ id: name, sourceQuantity: null, sourceUnit: null, displayLabel: label, nutrition: { calories, proteinG, carbsG, fatG } }] } };
}
const food = (name: string, extra: Partial<FoodItem> = {}) => dish([name, "Entrees", "1 EACH", 300, 20, 20, 15, "", ""], extra).food;
const find = (name: string) => foods.find(row => row[0] === name) ?? assert.fail("Missing fixture " + name);

function request(items: readonly MenuItem[], extra: Partial<MealRequest> = {}): MealRequest {
  const venues = [...new Set(items.map(item => item.venueId))].map(id => ({ id, hallId: query.hallId, displayName: id }));
  const menu: Menu = { query, items, source: { mode: "live", label: "Published", snapshotId: "one" } };
  return { menu, stations: resolveStations(venues, "all").allowed, goals: {}, excluded: [], avoid: [], locks: {}, ...extra };
}
const dinner = ["Grilled Lemon & Rosemary Chicken", "Mashed Redskin Potatoes", "Garlic Roasted Broccoli", "Cheeseburger", "French Fries",
  "Garden Salad", "Cavatappi Alfredo 16oz", "Honey-Orange BBQ Chicken", "Beef Gyro Rolled Wrap", "Chewy Chocolate Chip Cookie", "Vodka Sauce", "CYO Burger",
  "*Toppings and Dressings Vary Daily", "Bananas", "Seitan Shawarma", "Jasmine Rice"].map(name => dish(find(name)));

test("dish roles use unique exact names and keep ambiguous counter nicknames local", () => {
  const names = dishList.flatMap(([, , , , dishes]) => dishes.map(name => name.toLowerCase()));
  assert.equal(names.length, new Set(names).size);
  assert.equal(guide(dish(find("The King")), "BOWLS (0)").part, "meal");
  assert.equal(guide(dish(find("The King")), "GRILL").part, "extra");
  const newDish = (name: string) => dish(find("Cheeseburger"), { name });
  for (const name of ["CYO Pasta", "Made to Order Toast", "Weigh and Pay Bowl"]) {
    const item = newDish(name);
    assert.equal(guide(item).part, "custom");
    assert.equal(eligible(item, request([item])), false);
  }
  assert.equal(guide(newDish("Tuna Salad")).part, "protein");
  assert.equal(guide(newDish("Hot Dog Bar")).part, "custom");
  assert.equal(guide(newDish("Bread Stuffing")).part, "starch");
  assert.deepEqual(everydayPlates(request([newDish("Mystery Chicken Pizza")]), "balanced"), []);
});

test("an incomplete label never reaches a real plate, even with no restrictions or a diet tag", () => {
  for (const ingredients of [null, "", "Place-holder", "Ingredients: N/A", "None.", "No ingredients listed", "Not available"]) {
    const item = dish(find("Grilled Chicken"), { ingredients, dietaryTraits: ["vegan", "halal-friendly"] });
    assert.equal(eligible(item, request([item])), false);
    for (const rule of [...dietRules, ...allergenRules]) assert.equal(avoidReason(item.food, [rule]), "No ingredient list");
    assert.deepEqual(everydayPlates(request([item]), "balanced"), []);
  }
});

test("the food guide sorts every reviewed dish the way it was reviewed", () => {
  assert.ok(foods.length > 700);
  for (const row of foods) {
    const { part, look } = guide(dish(row), row[1]);
    assert.deepEqual([part, look], [row[7], row[8]], row[0]);
  }
});

test("a kept counter-specific main still anchors a target plate", () => {
  const king = dish(find("The King"));
  const bananas = dish(find("Bananas"));
  for (const items of [[king, bananas], [king, bananas, dish(find("Cheeseburger"))]]) {
    const req = request(items, { goals: { calories: 400 }, locks: { [king.id]: 1 } });
    const plates = rankPlates(req);
    assert.ok(plates.length > 0);
    assert.ok(plates[0][bananas.id] > 0);
    assert.ok(plates.every(p => p[king.id] === 1 && !p.Cheeseburger));
  }
});

test("a first-time student with no numbers gets a full plate in every mood", () => {
  for (const mood of moods) {
    const req = request(dinner);
    const plates = everydayPlates(req, mood);
    assert.deepEqual(plates, everydayPlates(req, mood), "the same menu gives the same plate");
    assert.ok(plates.length >= 4);
    assert.equal(new Set(plates.map(p => Object.keys(p).sort().join())).size, plates.length);
    for (const plate of plates) for (const id of Object.keys(plate)) {
      const item = dinner.find(candidate => candidate.id === id)!;
      assert.ok(believable(item) && eligible(item, req), id);
      assert.ok(["meal", "protein", "starch", "veg", "fruit", "dairy"].includes(guide(item).part), id);
    }
    const parts = plateParts(picksFor(dinner, plates[0], req.stations));
    assert.ok(parts.protein && parts.plants, mood);
    // Lighter and higher-protein plates may trade the starch for a second vegetable.
    if (mood === "balanced") assert.ok(parts.carbs);
  }
  const protein = (mood: typeof moods[number]) => plateTotals(dinner, everydayPlates(request(dinner), mood)[0])[1].value;
  assert.ok(protein("protein") >= protein("light"));
});

test("labels that cannot describe one person's plate are never suggested", () => {
  assert.equal(believable(dish(find("Honey-Orange BBQ Chicken"))), false, "a tray labeled as one serving");
  assert.equal(believable(dish(find("Beef Gyro Rolled Wrap"))), false, "calories disagree with the printed macros");
  const only = [dish(find("Honey-Orange BBQ Chicken")), dish(find("CYO Burger")), dish(find("Vodka Sauce"))];
  assert.deepEqual(everydayPlates(request(only), "balanced"), []);
});

test("kept foods stay, hidden stations stay out, and stale menus suggest nothing", () => {
  const kept = everydayPlates(request(dinner, { locks: { Bananas: 1 } }), "balanced");
  assert.ok(kept.length && kept.every(plate => plate.Bananas === 1));
  assert.deepEqual(everydayPlates(request(dinner, { locks: { absent: 1 } }), "balanced"), []);
  const base = request(dinner);
  assert.deepEqual(everydayPlates({ ...base, stations: new Map() }, "balanced"), []);
  assert.deepEqual(everydayPlates({ ...base, menu: { ...base.menu, source: { ...base.menu.source, mode: "stale" } } }, "balanced"), []);
});

test("a plate missing vegetables is offered one easy addition that obeys the food rules", () => {
  const req = request(dinner);
  const picks = picksFor(dinner, { Cheeseburger: 1 }, req.stations);
  assert.equal(suggestAddition(req, picks)?.gap, "plants");
  const strict = { ...req, excluded: dinner.filter(i => ["veg", "fruit"].includes(guide(i).part)).map(i => i.food.name.toLowerCase()) };
  assert.equal(suggestAddition(strict, picks), null);
});

test("the main dish is read first", () => {
  const picks = inOrder(picksFor(dinner, { Bananas: 1, "Jasmine Rice": 1, "Seitan Shawarma": 1 }, request(dinner).stations));
  assert.deepEqual(picks.map(p => p.item.id), ["Seitan Shawarma", "Jasmine Rice", "Bananas"]);
});

test("each allergen hides labeled, mentioned and undocumented foods", () => {
  const words: Record<typeof allergenRules[number], string> = { peanuts: "peanut butter", "tree-nuts": "walnuts", dairy: "cultured milk", eggs: "whole eggs",
    "wheat-gluten": "malted barley flour", soy: "soy lecithin", sesame: "tahini", fish: "anchovies", shellfish: "shrimp" };
  for (const key of allergenRules) {
    assert.match(avoidReason(food("Dish", { allergens: [key] }), [key])!, /^Contains /, key);
    assert.match(avoidReason(food("Dish", { ingredients: `Water, ${words[key]}, salt` }), [key])!, /^Ingredients mention /, key);
    assert.equal(avoidReason(food("Dish", { ingredients: null }), [key]), "No ingredient list", key);
    for (const ingredients of [" ", "PLACE HOLDER", "Place Holder - Edge (This is a place holder)", "N/A", "-"]) assert.equal(avoidReason(food("Dish", { ingredients }), [key]), "No ingredient list", key);
    assert.equal(avoidReason(food("Dish", { ingredients: "Water, salt" }), [key]), null, key);
  }
});

test("mistakes seen in Penn State's published labels are caught", () => {
  // Shortened from real listings: a "vegan" soup, a "vegan" brownie, crackers and an unmarked pork sauce.
  assert.ok(avoidReason(food("Broccoli Cheddar Soup", { dietaryTraits: ["vegan"], ingredients: "Broccoli, Chicken Stock (Kosher Chicken Soup Base (chicken meat)), Oat milk" }), ["vegan"]));
  assert.ok(avoidReason(food("Flax Brownie", { dietaryTraits: ["vegan"], allergens: ["soy"], ingredients: "Vegan Brownie Batter (Sugar, Vanilla Soy Milk (soybeans, cultured milk, salt))" }), ["dairy"]));
  assert.ok(avoidReason(food("Assorted Crackers", { allergens: ["soy", "wheat-gluten"], ingredients: "flour, malt extract, whey, soy lecithin" }), ["dairy"]));
  assert.ok(avoidReason(food("Lasagna Bolognese", { ingredients: "Beef, Pancetta (pork belly, salt)" }), ["pork"]));
});

test("lookalike words do not hide foods that really fit", () => {
  const ok = (name: string, ingredients: string, avoid: Avoid[], extra: Partial<FoodItem> = {}) =>
    assert.equal(avoidReason(food(name, { ingredients, ...extra }), avoid), null, name);
  ok("Macaroni & \"Not\" Cheese", "Penne, Oat milk (water, oats), Non Dairy Cheddar Cheese Shreds (coconut oil)", ["dairy", "vegan"], { dietaryTraits: ["vegan"] });
  ok("Chicken Steak", "Chicken Cheesesteak (Chicken breast, water)", ["dairy"]);
  ok("Vegan Eggs", "water, mung bean protein", ["eggs", "vegan"], { dietaryTraits: ["vegan"] });
  ok("Gluten Free Penne", "Penne Pasta Gluten Free (corn), maltodextrin, buckwheat", ["wheat-gluten"]);
  ok("Crispy Eggplant", "Eggplant, salt", ["eggs"]);
  ok("Chicken Mushroom Pepper Steak", "Chicken Mushroom Pepper Steak (Chicken breast), Mushrooms", ["beef"]);
  assert.ok(avoidReason(food("Pepper Steak", { ingredients: "Beef, peppers" }), ["beef"]));
  ok("Turkey Bacon", "Turkey Bacon (turkey)", ["pork"]);
  ok("Chicken Parmesan", "Chicken, White Rice Flour, Non Dairy Cream Cheese (coconut oil)", ["dairy"]);
  ok("Sauteed Fresh Greens", "Swiss Chard, Kale", ["dairy"]);
  ok("Nosh Dog", "All Beef Hot Dog (Beef Hot Dog (beef, water)), Hot Dog Bun (flour)", ["pork"]);
  ok("Cheese Fries", "worcestershire sauce (vinegar, molasses), tamarind", ["fish", "soy"]);
  ok("Steamed Bun", "Vegan Sriracha Aioli (Vegan Mayo (safflower oil))", ["eggs"]);
  // An imitation excuses only the food it names.
  for (const [rule, ingredients] of [["eggs", "Vegan Mayo, egg yolk"], ["eggs", "Vegan Mayo egg yolk"], ["dairy", "dairy free butter milk solids"],
    ["dairy", "Coconut milk, butter"], ["dairy", "Vegan Cheese, half & half"], ["dairy", "milkfat"], ["eggs", "garlic aioli"], ["wheat-gluten", "gluten free oats, panko"],
    ["wheat-gluten", "enriched flour"], ["fish", "worcestershire sauce, salt"], ["shellfish", "prawns"], ["soy", "tamari"], ["tree-nuts", "almondmilk"],
    ["fish", "Imitation crab meat, celery"], ["fish", "catfish"], ["shellfish", "crabmeat"], ["tree-nuts", "chopped nuts"], ["peanuts", "mixed nuts"],
    ["dairy", "Vegetarian Cheese Pizza, sauce"], ["dairy", "Philly Cheesesteak (ribeye, provolone)"], ["dairy", "creamed spinach"], ["eggs", "Meatless Egg Salad"], ["eggs", "dairy free eggs"],
    ["wheat-gluten", "Water, flour, salt"], ["pork", "bratwurst"], ["pork", "hot dog"], ["beef", "hamburger"], ["beef", "ground chuck"],
    ["pork", "turkey bacon, ham"], ["pork", "gelatin"], ["beef", "chicken steak, beef broth"]] as [Avoid, string][]) {
    assert.ok(avoidReason(food("Dish", { ingredients }), [rule]), rule + ": " + ingredients);
  }
  assert.ok(avoidReason(food("Vegan Peanut Butter Cookie", { ingredients: "Vegan Peanut Butter (peanuts)" }), ["peanuts"]));
});

test("diet labels do not override a contradicting ingredient", () => {
  const labeled = (dietaryTraits: FoodItem["dietaryTraits"], ingredients: string) => food("Dish", { dietaryTraits, ingredients });
  for (const text of ["Sausage, beans", "bone broth", "duck fat", "Meat, lemon"]) assert.ok(avoidReason(labeled(["meatless"], text), ["vegetarian"]), text);
  for (const text of ["Chicken, white wine", "rum", "gelatin"]) assert.ok(avoidReason(labeled(["halal-friendly"], text), ["halal"]), text);
  assert.equal(avoidReason(labeled(["halal-friendly"], "Chicken, red wine vinegar"), ["halal"]), null);
  assert.equal(avoidReason(labeled(["vegan"], "Vegan Gardein Meatballs (soy protein), Vegan Cheese"), ["vegan", "dairy"]), null);
});

test("diets need a matching label", () => {
  for (const rule of ["vegetarian", "vegan", "halal"] as const) assert.match(avoidReason(food("Rice"), [rule])!, /^Not labeled /);
  assert.equal(avoidReason(food("Rice", { dietaryTraits: ["vegan"] }), ["vegetarian", "vegan"]), null);
  assert.ok(avoidReason(food("Eggs", { dietaryTraits: ["meatless"] }), ["vegan"]));
  assert.ok(avoidReason(food("Sausage", { dietaryTraits: ["halal-friendly", "contains-pork"] }), ["halal"]));
  assert.ok(avoidReason(food("Ham", { dietaryTraits: ["contains-pork"] }), ["pork"]));
});

test("no suggestion, swap or addition ever breaks a food rule", () => {
  const labeled = dinner.map((item, i) => ({ ...item, food: { ...item.food, allergens: [allergenRules[i % allergenRules.length]],
    dietaryTraits: i % 2 ? ["vegan" as const, "halal-friendly" as const] : [], ingredients: i % 5 ? "Listed" : null } }));
  for (const rule of [...allergenRules, ...dietRules]) for (const mood of moods) {
    const req = request(labeled, { avoid: [rule] });
    const plates = everydayPlates(req, mood);
    for (const plate of plates) for (const id of Object.keys(plate)) {
      assert.equal(avoidReason(labeled.find(item => item.id === id)!.food, [rule]), null, rule + " " + id);
    }
    const add = plates[0] && suggestAddition(req, picksFor(labeled, plates[0], req.stations));
    if (add) assert.equal(avoidReason(add.item.food, [rule]), null);
  }
});

test("saved answers survive, older settings are asked once, and damaged rules stop suggestions", () => {
  assert.deepEqual(restoreFilters(null), { avoid: [], excluded: [], invalid: false, answered: false });
  assert.deepEqual(restoreFilters('{"avoid":["peanuts","vegan"],"excluded":["fries"]}'), { avoid: ["peanuts", "vegan"], excluded: ["fries"], invalid: false, answered: true });
  assert.deepEqual(restoreFilters('{"diet":"meatless","excluded":[]}'), { avoid: ["vegetarian"], excluded: [], invalid: false, answered: false });
  for (const raw of ["broken", '{"avoid":["peanut"],"excluded":[]}', '{"avoid":"peanuts","excluded":[]}', '{"avoid":["peanuts"]}', '{"diet":"keto","excluded":[]}']) {
    assert.deepEqual([restoreFilters(raw).invalid, restoreFilters(raw).answered], [true, false], raw);
  }
  assert.equal(restoreMode(null, {}), "balanced");
  assert.equal(restoreMode(null, { proteinG: 40 }), "numbers");
  assert.equal(restoreMode("light", { proteinG: 40 }), "light");
});

test("menu shorthand becomes words a person would say", () => {
  assert.equal(plainStation("VEGETABLES/STARCHES (0)"), "Vegetables/Starches");
  assert.equal(plainStation("SALAD AND FRUIT BAR (0)"), "Salad and Fruit Bar");
  assert.equal(plainStation("MPK ASIA (0)"), "MPK Asia");
  assert.equal(plainName("Cavatappi Alfredo 16oz"), "Cavatappi Alfredo");
  assert.equal(plainName("Crispy Teriyaki Chicken w/Jasmine Rice"), "Crispy Teriyaki Chicken with Jasmine Rice");
  const say = (name: string, amount: number) => { const item = dish(find(name)); return plainAmount(item, amount, guide(item).look); };
  assert.equal(say("Cheese Pizza", 2), "2 slices");
  assert.equal(say("Garlic Roasted Broccoli", 1), "1 scoop");
  assert.equal(say("Grilled Lemon & Rosemary Chicken", 1), "1 piece");
  assert.equal(say("Cavatappi Alfredo 16oz", 0.5), "half a serving");
  assert.equal(say("Oatmeal", 1), "1 bowl");
});

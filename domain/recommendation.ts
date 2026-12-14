import type { Menu, MenuItem } from "./dining.ts";
import { macros, validPortion, type Goals, type Portions } from "./plate.ts";

export interface MealRequest {
  menu: Menu;
  stations: ReadonlyMap<string, string>;
  goals: Goals;
  excluded: readonly string[];
  diet: "any" | "meatless" | "vegan";
  locks: Portions;
}

export function isNotice(name: string) {
  return /\b(var(?:y|ies) daily|we proudly serve|student farm features|please ask about allergens)\b/i.test(name);
}

export function allowedFood(item: MenuItem, request: MealRequest) {
  const { food, availability } = item;
  const { menu, stations, excluded, diet } = request;
  return stations.has(item.venueId) && availability.mealPeriodId === menu.query.mealPeriodId
    && availability.serviceDate === menu.query.serviceDate
    && !isNotice(food.name) && !excluded.includes(food.name.toLowerCase())
    && (diet === "any" || food.dietaryTraits?.includes(diet) === true ||
      (diet === "meatless" && food.dietaryTraits?.includes("vegan") === true));
}

export function eligible(item: MenuItem, request: MealRequest) {
  const serving = item.food.servings[0];
  return ["live", "cached", "sample"].includes(request.menu.source.mode)
    && allowedFood(item, request) && !!serving?.displayLabel.trim()
    && !/unavailable|unknown/i.test(serving.displayLabel)
    && !/^(CYO |Made to Order |Weigh and Pay |PSU Bakery Items|Nacho Bar Toppings)/i.test(item.food.name)
    && validPortion(item, 1)
    && macros.every(k => request.goals[k] === undefined || Number.isFinite(serving.nutrition[k]));
}

// A small positive list keeps beverages, dressings and miscellaneous listings
// out of automatically assembled meals. Unclassified foods remain browsable.
export function role({ food }: MenuItem) {
  const name = food.name;
  if (food.tags?.includes("protein") || /\b(chicken|turkey|beef|brisket|tofu|fish|salmon|eggs?|omelet\w*|lentils?|pork|ham|burger|sandwich|wrap|pizza|pasta|ravioli|penne|lasagna|tortellini|cavatappi|bowl|steak|shrimp|enchiladas?|quesadilla|hot dog|meatballs?|oats|oatmeal|pancakes?|french toast|waffles?)\b/i.test(name)
    && !/\b(topping|broth|gravy|dressing|bar|seasoning)\b/i.test(name)) return "main";
  if (food.tags?.some(tag => tag === "vegetable" || tag === "grain")
    || /\b(potato(es)?|rice|greens|carrots?|broccoli|quinoa|green beans|salad|fruit|peas|squash|spinach|muffin|corn|vegetables|cauliflower|beans|fries|naan|apple|banana|toast|hash browns)\b/i.test(name)
    && !/\b(toppings?|dressing|bar|pie|cake|cookie|syrup|juice|tea)\b/i.test(name)) return "side";
  return "other";
}

const floors = { calories: 100, proteinG: 10, carbsG: 10, fatG: 5 };

export function targetError(totals: Goals, goals: Goals) {
  let sum = 0, count = 0;
  for (const k of macros) {
    const goal = goals[k];
    if (goal === undefined) continue;
    sum += Math.abs((totals[k] ?? 0) - goal) / Math.max(goal, floors[k]);
    count++;
  }
  return count ? sum / count : 0;
}

export function sameFood(a: MenuItem, b: MenuItem) {
  if (a.food.name.toLowerCase() === b.food.name.toLowerCase()) return true;
  // Avoid two versions of fries or a rice side beside a dish that already includes rice.
  return [/\b(fries|potato|potatoes)\b/i, /\brice\b/i].some(pattern =>
    pattern.test(a.food.name) && pattern.test(b.food.name));
}

export function optionsFor(item: MenuItem) {
  // A fraction always multiplies the whole label. Never parse "2 1/2 OZ" as 2 oz.
  const amounts = role(item) === "side" && /\b(oz|ozl|scoop|cup|grams?)\b/i.test(item.food.servings[0].displayLabel)
    ? [1, 0.5, 1.5] : [1];
  return amounts.filter(amount => validPortion(item, amount));
}

type Choice = { item: MenuItem; amount: number; station: string };

export function rankPlates(request: MealRequest): Portions[] {
  const { goals, menu, locks, stations } = request;
  if (!macros.some(k => goals[k] !== undefined)) return [];
  const fixed: Choice[] = [], mains: Choice[] = [], sides: Choice[] = [];
  for (const item of menu.items) {
    if (!eligible(item, request)) continue;
    const station = stations.get(item.venueId)!;
    if (Object.hasOwn(locks, item.id)) {
      if (!validPortion(item, locks[item.id])) return [];
      fixed.push({ item, amount: locks[item.id], station });
    } else if (role(item) === "main") mains.push({ item, amount: 1, station });
    else if (role(item) === "side") {
      for (const amount of optionsFor(item)) sides.push({ item, amount, station });
    }
  }
  if (fixed.length !== Object.keys(locks).length || fixed.length > 3) return [];
  const best: { score: number; choices: Choice[] }[] = [];
  function consider(choices: Choice[]) {
    const totals = { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 };
    let penalty = 0;
    const stops = new Set<string>();
    for (const { item, amount, station } of choices) {
      const nutrition = item.food.servings[0].nutrition;
      for (const key of macros) if (goals[key] !== undefined) totals[key] += nutrition[key]! * amount;
      stops.add(station);
      if (amount !== 1) penalty += 0.005;
    }
    const score = targetError(totals, goals) + penalty + (stops.size - 1) * 0.015;
    if (best.length === 8 && score >= best[7].score) return;
    // Variations in portion or duplicate observations alone aren't another plate.
    const same = best.findIndex(other => other.choices.length === choices.length &&
      choices.every(a => other.choices.some(b => a.item.food.name === b.item.food.name)));
    if (same !== -1) {
      if (score >= best[same].score) return;
      best.splice(same, 1);
    }
    best.push({ choices, score });
    best.sort((a, b) => a.score - b.score);
    if (best.length > 8) best.pop();
  }

  // Bound work on oversized menus while searching all ordinary small menus.
  const seeds = fixed.some(c => role(c.item) === "main") ? [fixed]
    : mains.slice(0, 64).map(main => [...fixed, main]);
  for (const seed of seeds) {
    if (seed.length > 3 || seed.some((a, i) => seed.slice(i + 1).some(b => sameFood(a.item, b.item)))) continue;
    consider(seed);
    if (seed.length === 3) continue;
    const available = sides.filter(s => !seed.some(c => sameFood(c.item, s.item))).slice(0, 64);
    for (let i = 0; i < available.length; i++) {
      consider([...seed, available[i]]);
      if (seed.length === 2) continue;
      for (let j = i + 1; j < available.length; j++) {
        if (!sameFood(available[i].item, available[j].item)) consider([...seed, available[i], available[j]]);
      }
    }
  }
  return best.map(({ choices }) => Object.fromEntries(choices.map(c => [c.item.id, c.amount])));
}

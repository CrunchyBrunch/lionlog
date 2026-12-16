import type { Menu, MenuItem } from "./dining.ts";
import { macros, validPortion, type Goals, type Portions } from "./plate.ts";
import { guide, isNotice, plausible, usualAmounts } from "./food-guide.ts";
import { avoidReason, hasIngredients, type Avoid } from "./food-rules.ts";
import { stationLabel } from "./stations.ts";

export interface MealRequest {
  menu: Menu;
  stations: ReadonlyMap<string, string>;
  goals: Goals;
  excluded: readonly string[];
  avoid: readonly Avoid[];
  locks: Portions;
}

export { isNotice };

/** Why a dish is hidden by what the student told us, or null. */
export function hiddenReason(item: MenuItem, request: Pick<MealRequest, "excluded" | "avoid">) {
  return request.excluded.includes(item.food.name.toLowerCase()) ? "You skipped this" : avoidReason(item.food, request.avoid);
}

export function allowedFood(item: MenuItem, request: MealRequest) {
  const { food, availability } = item;
  const { menu, stations } = request;
  return stations.has(item.venueId) && availability.mealPeriodId === menu.query.mealPeriodId
    && availability.serviceDate === menu.query.serviceDate
    && (menu.source.mode === "sample" || hasIngredients(food))
    && !isNotice(food.name) && hiddenReason(item, request) === null;
}

export function eligible(item: MenuItem, request: MealRequest) {
  const serving = item.food.servings[0];
  return ["live", "cached", "sample"].includes(request.menu.source.mode)
    && allowedFood(item, request) && !!serving?.displayLabel.trim()
    && !/unavailable|unknown/i.test(serving.displayLabel)
    && guide(item, stationLabel(request.stations.get(item.venueId)!)).part !== "custom"
    && validPortion(item, 1)
    && macros.every(k => request.goals[k] === undefined || Number.isFinite(serving.nutrition[k]));
}

// Beverages, dressings, desserts and unrecognized listings stay out of assembled meals.
// Every listed food remains browsable.
export function role(item: MenuItem, station = "") {
  const { part } = guide(item, station);
  if (part === "meal" || part === "protein") return "main";
  return ["starch", "veg", "fruit", "dairy"].includes(part) ? "side" : "other";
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

export function optionsFor(item: MenuItem, station = "") {
  // A fraction always multiplies the whole label. Never parse "2 1/2 OZ" as 2 oz.
  const amounts = role(item, station) === "side" && /\b(oz|ozl|scoop|cup|grams?)\b/i.test(item.food.servings[0].displayLabel)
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
    } else if (item.food.servings[0].nutrition.calories !== null && !plausible(item)) {
      continue;
    } else if (role(item, stationLabel(station)) === "main") {
      const { part, look } = guide(item, stationLabel(station));
      for (const amount of usualAmounts(item, part, look)) if (validPortion(item, amount)) mains.push({ item, amount, station });
    }
    else if (role(item, stationLabel(station)) === "side") {
      for (const amount of optionsFor(item, stationLabel(station))) sides.push({ item, amount, station });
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
  const seeds = fixed.some(c => role(c.item, stationLabel(c.station)) === "main") ? [fixed]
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

import type { MenuItem } from "./dining.ts";
import type { Portions } from "./plate.ts";
import { believable, guide, usualAmounts, type Guide } from "./food-guide.ts";
import { eligible, sameFood, type MealRequest } from "./recommendation.ts";
import { validPortion } from "./plate.ts";
import { stationLabel } from "./stations.ts";
import { hasAllergy, type Avoid } from "./food-rules.ts";

/** How someone wants to eat right now, in words that need no nutrition knowledge. */
export const moods = ["balanced", "protein", "light"] as const;
export type Mood = typeof moods[number];

/**
 * A plate follows the USDA MyPlate idea: some protein, some carbs, and plenty of vegetables or fruit.
 * The ranges below keep a meal in an ordinary size. They are product judgments, not medical targets.
 */
const ranges: Readonly<Record<Mood, { calories: readonly [number, number]; protein: number }>> = {
  balanced: { calories: [450, 750], protein: 25 },
  protein: { calories: [500, 850], protein: 45 },
  light: { calories: [350, 550], protein: 20 },
};

export interface Pick { readonly item: MenuItem; readonly amount: number; readonly guide: Guide; readonly station: string }

const center = (part: Guide["part"]) => part === "meal" || part === "protein";
const produce = (part: Guide["part"]) => part === "veg" || part === "fruit";
const breakfastMeal = /\b(egg|breakfast|bagel|croissant|acai|pitaya|yogurt|oat|king|bowl|pancake)\b/i;

const order: readonly Guide["part"][] = ["meal", "protein", "starch", "veg", "fruit", "dairy"];

/** The main dish first, then its sides, the way a person would say it. */
export function inOrder(picks: readonly Pick[]) {
  const rank = (p: Pick) => { const at = order.indexOf(p.guide.part); return at === -1 ? order.length : at; };
  return [...picks].sort((a, b) => rank(a) - rank(b));
}

export function picksFor(items: readonly MenuItem[], portions: Portions, stations: ReadonlyMap<string, string>): Pick[] {
  return items.flatMap(item => validPortion(item, portions[item.id]) ? [pick(item, portions[item.id], stations.get(item.venueId) ?? "")] : []);
}

function pick(item: MenuItem, amount: number, station: string): Pick {
  return { item, amount, station, guide: guide(item, stationLabel(station)) };
}

const morning = new Set(["pancakes", "waffle", "toast", "oatmeal", "biscuit", "bagel"]);
const morningCenter = new Set(["eggs", "scramble", "quiche", "sausage", "bacon", "ham", "tofu"]);

/** Foods that are each fine, but that few people would put on the same plate. */
function clashes(picks: readonly Pick[]) {
  let count = 0;
  const sweetBowl = picks.some(p => p.guide.look === "fruitbowl" && p.guide.part === "meal");
  const centerPick = picks.find(p => center(p.guide.part));
  for (const { guide: g, item } of picks) {
    if (sweetBowl && (g.part === "veg" || g.part === "starch" || g.part === "protein")) count++;
    // Pancakes belong with eggs and fruit. Corn muffins and biscuits go with anything.
    if (g.part === "starch" && morning.has(g.look) && !/\bcorn|^biscuits?$/i.test(item.food.name)) {
      if (centerPick && !morningCenter.has(centerPick.guide.look)) count++;
      if (picks.some(p => p.guide.part === "veg")) count++;
    }
    if (g.part === "dairy" && centerPick && !morningCenter.has(centerPick.guide.look) && centerPick.guide.look !== "fruitbowl") count++;
  }
  return count;
}

// A stable nudge per dish and day, so static counters do not produce the same plate every day.
function dailyNudge(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return ((hash >>> 0) % 1000) / 1000;
}

const extra = (picks: readonly Pick[], key: "sodiumMg" | "saturatedFatG") =>
  picks.reduce((sum, { item, amount }) => sum + (item.food.servings[0].nutrition.additional?.[key] ?? 0) * amount, 0);

/** Lower is better. Every term is a reason a person would give for liking or disliking a plate. */
export function scorePlate(picks: readonly Pick[], mood: Mood, breakfast: boolean, avoid: readonly Avoid[] = []) {
  const allergy = hasAllergy(avoid);
  const plantBased = avoid.includes("vegan") || avoid.includes("vegetarian") || avoid.includes("eggs") || avoid.includes("dairy");
  let calories = 0, protein = 0, score = 0;
  const stops = new Set<string>();
  for (const { item, amount, guide: g, station } of picks) {
    const facts = item.food.servings[0].nutrition;
    calories += (facts.calories ?? 0) * amount;
    protein += (facts.proteinG ?? 0) * amount;
    stops.add(station);
    if (g.fried) score += mood === "light" ? 0.22 : 0.12;
    if (amount === 0.5) score += 0.1;
    if (breakfast && g.part === "meal" && !breakfastMeal.test(item.food.name)) score += 0.5;
    if (breakfast && g.part === "protein" && !morningCenter.has(g.look)) score += 0.35;
    if (g.look === "bacon") score += 0.12;
    if (!plantBased && /\bvegan\b/i.test(item.food.name)) score += 0.25;
    if (/\brequest\b/i.test(station)) score += 0.1;
    if (g.part === "starch" && /chocolate|cinnamon|s'mores|muffins/i.test(item.food.name)) score += 0.18;
    // Labels marked allergen-friendly by the counter are the better place to eat with an allergy.
    if (allergy && !/\bpure\b|allergy friendly/i.test(station)) score += 0.12;
  }
  score += clashes(picks) * 0.3;
  const [low, high] = ranges[mood].calories;
  if (calories < low) score += (low - calories) / low * 1.2;
  if (calories > high) score += (calories - high) / high * 1.4;
  const short = Math.max(0, ranges[mood].protein - protein) / ranges[mood].protein;
  score += short * (mood === "protein" ? 1.6 : 0.9);
  const plants = picks.filter(p => produce(p.guide.part)).length;
  score += plants === 0 ? 0.6 : plants === 1 ? 0.08 : 0;
  if (!picks.some(p => p.guide.part === "meal" || p.guide.part === "starch")) score += mood === "balanced" ? 0.22 : 0.06;
  if (!picks.some(p => center(p.guide.part))) score += 0.3;
  score += (stops.size - 1) * 0.09;
  // Gentle only: published sodium and saturated fat are sometimes missing or wrong.
  score += Math.min(0.2, Math.max(0, extra(picks, "sodiumMg") - 1100) / 5000);
  score += Math.min(0.2, Math.max(0, extra(picks, "saturatedFatG") - 9) / 60);
  return score;
}

/** Two sides can share a plate when each adds something new. */
function pairs(a: Pick, b: Pick) {
  if (sameFood(a.item, b.item) || a.guide.look === b.guide.look) return false;
  if (a.guide.part !== b.guide.part) return true;
  return a.guide.part === "veg";
}

function joins(side: Pick, plate: readonly Pick[]) {
  return plate.every(p => pairs(p, side)) && !(side.guide.part === "starch" && plate.some(p => p.guide.part === "meal"))
    && !(side.guide.part === "meal" && plate.some(p => p.guide.part === "starch" || center(p.guide.part)));
}

export function plannable(item: MenuItem, request: MealRequest) {
  return eligible(item, request) && believable(item);
}

export function everydayPlates(request: MealRequest, mood: Mood): Portions[] {
  const { menu, stations, locks } = request;
  const breakfast = menu.query.mealPeriodId === "breakfast";
  const fixed: Pick[] = [], centers: Pick[] = [], sides: Pick[] = [];
  const seen = new Set<string>();
  for (const item of menu.items) {
    const station = stations.get(item.venueId);
    if (station === undefined) continue;
    if (Object.hasOwn(locks, item.id)) {
      if (!eligible(item, request) || !validPortion(item, locks[item.id])) return [];
      fixed.push(pick(item, locks[item.id], station));
      continue;
    }
    if (!plannable(item, request)) continue;
    const entry = pick(item, 1, station);
    const { part, look } = entry.guide;
    // The same dish at the same counter can be listed twice.
    const key = item.food.name.toLowerCase() + "\n" + station;
    if (seen.has(key)) continue;
    seen.add(key);
    if (center(part)) {
      for (const amount of usualAmounts(item, part, look)) if (validPortion(item, amount)) centers.push({ ...entry, amount });
    } else if (part === "starch" || produce(part) || part === "dairy") {
      for (const amount of usualAmounts(item, part, look)) if (validPortion(item, amount)) sides.push({ ...entry, amount });
    }
  }
  if (fixed.length !== Object.keys(locks).length || fixed.length > 4) return [];

  type Candidate = { picks: Pick[]; score: number };
  const day = menu.query.serviceDate;
  const seeds: Pick[][] = fixed.some(p => center(p.guide.part)) ? [fixed]
    : centers.slice(0, 90).filter(c => joins(c, fixed)).map(c => [...fixed, c]);
  // With strict food rules there may be no protein left. Still offer the best of what remains.
  if (!seeds.length) seeds.push(fixed);
  const candidates: Candidate[] = [];
  for (const seed of seeds) {
    const options = sides.filter(s => joins(s, seed)).slice(0, 48);
    const best: Candidate[] = [];
    const consider = (picks: Pick[]) => {
      if (!picks.length) return;
      const score = scorePlate(picks, mood, breakfast, request.avoid) + dailyNudge(day + picks.map(p => p.item.food.name).join()) * 0.06;
      if (best.length === 4 && score >= best[3].score) return;
      best.push({ picks, score });
      best.sort((a, b) => a.score - b.score);
      if (best.length > 4) best.pop();
    };
    consider(seed);
    for (let i = 0; i < options.length; i++) {
      const one = [...seed, options[i]];
      if (one.length > 4) break;
      consider(one);
      if (one.length === 4) continue;
      for (let j = i + 1; j < options.length; j++) if (joins(options[j], one)) consider([...one, options[j]]);
    }
    candidates.push(...best);
  }

  // "Another plate" should feel different, so each next plate avoids repeating the last ones.
  const chosen: Candidate[] = [];
  const key = (c: Candidate) => c.picks.map(p => p.item.food.name.toLowerCase()).sort().join("\n");
  while (chosen.length < 8 && candidates.length) {
    let next = -1, nextScore = Infinity;
    candidates.forEach((c, index) => {
      let score = c.score;
      for (const earlier of chosen) {
        for (const p of c.picks) {
          if (Object.hasOwn(locks, p.item.id)) continue;
          if (earlier.picks.some(q => q.item.food.name === p.item.food.name)) score += center(p.guide.part) ? 0.6 : 0.05;
          else if (center(p.guide.part) && earlier.picks.some(q => q.guide.look === p.guide.look)) score += 0.08;
        }
      }
      if (score < nextScore) { next = index; nextScore = score; }
    });
    const [best] = candidates.splice(next, 1);
    if (!chosen.some(c => key(c) === key(best))) chosen.push(best);
  }
  return chosen.map(({ picks }) => Object.fromEntries(inOrder(picks).map(p => [p.item.id, p.amount])));
}

export interface PlateParts { readonly protein: boolean; readonly plants: boolean; readonly carbs: boolean }

/** The three things a student can check at a glance, with no numbers. */
export function plateParts(picks: readonly Pick[]): PlateParts {
  const grams = (key: "proteinG" | "carbsG") => picks.reduce((sum, { item, amount }) => sum + (item.food.servings[0].nutrition[key] ?? 0) * amount, 0);
  return {
    protein: grams("proteinG") >= 18,
    plants: picks.some(p => produce(p.guide.part) || ["saladbowl", "fruitbowl"].includes(p.guide.look)),
    carbs: picks.some(p => p.guide.part === "starch") || grams("carbsG") >= 20,
  };
}

/** One easy addition that fills the most useful gap, preferring a counter already on the route. */
export function suggestAddition(request: MealRequest, picks: readonly Pick[]): { item: MenuItem; gap: keyof PlateParts; amount: number } | null {
  if (!picks.length || picks.length > 4) return null;
  const parts = plateParts(picks);
  const gap = !parts.plants ? "plants" : !parts.protein ? "protein" : !parts.carbs ? "carbs" : null;
  if (!gap) return null;
  const route = new Set(picks.map(p => p.station));
  let best: { item: MenuItem; amount: number; score: number } | null = null;
  for (const item of request.menu.items) {
    if (!plannable(item, request) || picks.some(p => p.item.id === item.id || sameFood(p.item, item))) continue;
    const option = pick(item, 1, request.stations.get(item.venueId)!);
    const { part, look, fried } = option.guide;
    const fits = gap === "plants" ? produce(part) : gap === "protein" ? part === "protein" : part === "starch";
    if (!fits || (gap === "carbs" && fried)) continue;
    const amount = usualAmounts(item, part, look)[0];
    const score = (route.has(option.station) ? 0 : 1) + (fried ? 0.5 : 0) + dailyNudge(request.menu.query.serviceDate + item.food.name) * 0.3;
    if (!best || score < best.score) best = { item, amount, score };
  }
  return best && { item: best.item, amount: best.amount, gap };
}

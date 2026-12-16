import { dishList } from "./dish-list.ts";
import type { MenuItem } from "./dining.ts";

/**
 * The food guide sorts every listed dish by the part it plays on a plate.
 * Use exact menu names. Unlisted dishes stay out of automatic plates.
 */
export type Part =
  | "meal" // protein and starch in one dish: burgers, bowls, pizza
  | "protein" | "starch" | "veg" | "fruit" | "dairy"
  | "soup" | "snack" | "treat" | "drink" | "extra" // listed, never suggested as the center of a meal
  | "custom" // build-your-own lines: their label describes no particular food
  | "note"; // menu notices, not food

/** What the plate drawing shows. One look per family of foods. */
export type Look =
  | "burger" | "sandwich" | "hotdog" | "wrap" | "taco" | "quesadilla" | "pizza" | "bun" | "dumplings"
  | "ricebowl" | "saladbowl" | "fruitbowl" | "noodles" | "pasta" | "lasagna" | "mac" | "soup" | "stew"
  | "chicken" | "nuggets" | "steak" | "ribs" | "fish" | "shrimp" | "sausage" | "bacon" | "ham" | "meatballs"
  | "eggs" | "scramble" | "quiche" | "tofu" | "beans" | "falafel" | "stirfry"
  | "rice" | "grain" | "potatoes" | "mash" | "bakedpotato" | "fries" | "bread" | "bagel" | "biscuit" | "pancakes" | "waffle"
  | "toast" | "oatmeal"
  | "broccoli" | "cauliflower" | "carrots" | "greens" | "greenbeans" | "corn" | "peas" | "sprouts" | "squash"
  | "asparagus" | "mushrooms" | "peppers" | "salad" | "cucumber" | "mixedveg"
  | "apple" | "banana" | "orange" | "berries" | "melon" | "pineapple" | "grapes" | "mixedfruit"
  | "yogurt" | "cookie" | "cup" | "sauce" | "other";

export interface Guide { readonly part: Part; readonly look: Look; readonly fried: boolean }

export function isNotice(name: string) {
  return /\b(var(?:y|ies) daily|we proudly (?:serve|brew)|student farm features|please ask about allergens)\b/i.test(name);
}

const byName = new Map<string, Guide & { counter: string }>();
for (const [part, look, fried, counter, names] of dishList) {
  for (const name of names) byName.set(name.toLowerCase(), { part, look, fried, counter });
}

export function hasDishRole(item: MenuItem, station: string) {
  return guide(item, station) !== other;
}

const other: Guide = { part: "extra", look: "other", fried: false };
const samples: Record<string, [Part, Look]> = {
  "herb-chicken": ["protein", "chicken"], "brown-rice": ["starch", "rice"], "roasted-broccoli": ["veg", "broccoli"],
  "turkey-burger": ["meal", "burger"], "lemon-quinoa": ["starch", "grain"], "sesame-tofu": ["protein", "tofu"],
  "scrambled-eggs": ["protein", "scramble"], "steel-cut-oats": ["starch", "oatmeal"], "roasted-salmon": ["protein", "fish"],
  "tomato-pasta": ["starch", "pasta"], "braised-lentils": ["protein", "beans"], "garden-salad": ["veg", "salad"],
};

export function guide(item: MenuItem, station = ""): Guide {
  const { food } = item;
  if (food.tags?.length && Object.hasOwn(samples, food.id)) {
    const [part, look] = samples[food.id];
    return { part, look, fried: false };
  }
  // A new build-your-own listing cannot describe a specific portion, even for manual additions.
  if (/^[*.#\s]*(?:CYO|Made to Order|Weigh and Pay|MTO Hot Chocolate|PSU Bakery Items)\b/i.test(food.name)) {
    return { part: "custom", look: "other", fried: false };
  }
  const match = byName.get(food.name.toLowerCase());
  if (!match || (match.counter && match.counter !== station.replace(/\s+\(0\)$/, "").toUpperCase())) return other;
  return match;
}

/**
 * Some labels cannot describe one person's plate: a whole tray listed as one serving, or calories
 * that disagree with the protein, carbs and fat printed beside them. Never build a plate on those.
 */
export function plausible(item: MenuItem) {
  const { calories, proteinG, carbsG, fatG } = item.food.servings[0].nutrition;
  if (calories !== null && calories > 1500) return false;
  if (calories === null || proteinG === null || carbsG === null || fatG === null) return true; // Unknown is not wrong.
  const implied = proteinG * 4 + carbsG * 4 + fatG * 9;
  return Math.abs(implied - calories) <= Math.max(60, calories * 0.3);
}

/** A complete label with no sign of a mistake. */
export function believable(item: MenuItem) {
  const { calories, proteinG, carbsG, fatG } = item.food.servings[0].nutrition;
  return calories !== null && proteinG !== null && carbsG !== null && fatG !== null && plausible(item);
}

/** Amounts a person would really take. Huge portions are offered as a half. */
export function usualAmounts(item: MenuItem, part: Part, look: Look): readonly number[] {
  const serving = item.food.servings[0];
  const calories = serving.nutrition.calories ?? 0;
  if (part === "meal") {
    if (calories > 850) return [0.5];
    if (look === "pizza" && calories < 270) return [2];
    if (["taco", "quesadilla", "sandwich", "bun"].includes(look) && calories < 270) return [2, 1];
    return [1];
  }
  if (look === "eggs" || (look === "sausage" && calories < 110)) return [2];
  if (look === "pancakes") return calories < 200 ? [2, 3] : [1, 2];
  if (part === "protein" && calories < 190 && /\boz\b|\bozl\b/i.test(serving.displayLabel)) return [1, 2];
  if (look === "waffle" && calories < 200) return [2];
  return [1];
}

const capitals = /^(BBQ|PSU|BLT|MPK|MTO|CYO|II|III|NY)$/i;

/** PSU writes counters in capitals with a "(0)" suffix. Show them the way a person says them. */
export function plainStation(label: string) {
  const text = label.replace(/\s+\(0\)$/, "");
  if (/[a-z]/.test(text)) return text;
  return text.toLowerCase().replace(/(^|[\s/&:-])([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase())
    .split(" ").map((word, i) => capitals.test(word) ? word.toUpperCase() : i && /^(And|Or|Of|Du|The)$/.test(word) ? word.toLowerCase() : word)
    .join(" ").replace(/ W\//, " with ").replace(/\bwith +/, "with ");
}

export function plainName(name: string) {
  return name.replace(/^[*.\s]+/, "").replace(/^MTO /i, "").replace(/\s+\d+\s*oz\w*\.?$/i, "").replace(/ 16o$/i, "")
    .replace(/\bw\/\s*/gi, "with ").replace(/ 2 Each$/i, "").replace(/\s+/g, " ").trim();
}

const pieces = new Set<Look>(["chicken", "fish", "steak", "ham", "ribs", "nuggets"]);
const bowls = new Set<Look>(["soup", "oatmeal"]);

/** "1/16 PIE" means nothing in line. "2 slices" does. The printed label stays in the food's details. */
export function plainAmount(item: MenuItem, amount: number, look: Look) {
  const label = item.food.servings[0].displayLabel.trim();
  const say = (unit: string, total = amount) => total === 0.5 ? `half a ${unit}` : `${Number.isInteger(total) ? total : total.toFixed(1)} ${unit}${total === 1 ? "" : "s"}`;
  if ((look === "pizza" || look === "quiche") && /\bpie\b|^1 slice$/i.test(label)) return say("slice");
  const each = /^(\d+) (each|pieces?|slices?|sl|fillets?|patty|breast)$/i.exec(label);
  if (each) {
    const total = Number(each[1]) * amount;
    if (/^sl/i.test(each[2])) return say("slice", total);
    if (pieces.has(look)) return say("piece", total);
    return total === 0.5 ? "half" : Number.isInteger(total) ? String(total) : total.toFixed(1);
  }
  if (bowls.has(look)) return say("bowl");
  if (/\b(oz|ozl|scoop|cup)\b/i.test(label)) return say(look === "sauce" ? "spoonful" : pieces.has(look) || look === "sausage" ? "serving" : "scoop");
  return say("serving");
}

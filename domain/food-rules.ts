import type { Allergen, FoodItem } from "./nutrition.ts";

/** What a student told us they don't eat. Nothing here can establish that a food is safe. */
export const allergenRules = [
  "peanuts", "tree-nuts", "dairy", "eggs", "wheat-gluten", "soy", "sesame", "fish", "shellfish",
] as const satisfies readonly Allergen[];
export const dietRules = ["vegetarian", "vegan", "halal", "pork", "beef"] as const;

export type Avoid = typeof allergenRules[number] | typeof dietRules[number];

export const avoidLabels: Readonly<Record<Avoid, string>> = {
  peanuts: "Peanuts", "tree-nuts": "Tree nuts", dairy: "Dairy", eggs: "Eggs", "wheat-gluten": "Wheat & gluten",
  soy: "Soy", sesame: "Sesame", fish: "Fish", shellfish: "Shellfish",
  vegetarian: "Vegetarian", vegan: "Vegan", halal: "Halal", pork: "No pork", beef: "No beef",
};

const nouns: Readonly<Record<string, string>> = {
  peanuts: "peanuts", "tree-nuts": "tree nuts", dairy: "dairy", eggs: "eggs", "wheat-gluten": "wheat or gluten",
  soy: "soy", sesame: "sesame", fish: "fish", shellfish: "shellfish", pork: "pork", beef: "beef", meat: "meat",
  coconut: "coconut",
};

export function allergenName(key: Allergen) { return nouns[key] ?? key; }

export function isAvoid(value: unknown): value is Avoid {
  return typeof value === "string" && Object.hasOwn(avoidLabels, value);
}

export function hasAllergy(avoid: readonly Avoid[]) {
  return avoid.some(key => (allergenRules as readonly string[]).includes(key));
}

// PSU labels are occasionally wrong: a "vegan" soup lists chicken stock and crackers list whey
// without a dairy label. The ingredient text is a second, independent reason to hide a dish.
// A false match only hides one more dish, so these patterns deliberately err toward hiding.
const mentions: Readonly<Record<string, RegExp>> = {
  peanuts: /peanut/i,
  "tree-nuts": /\b(almonds?|walnuts?|pecans?|cashews?|pistachios?|hazelnuts?|macadamias?|pine ?nuts?|brazil nuts?|tree nuts?|praline|marzipan|nutella)\b/i,
  dairy: /\b(milk|cheeses?|butter|buttermilk|cream|whey|casein\w*|yogurt|lactose|parmesan|mozzarella|cheddar|ricotta|feta|paneer|ghee)\b/i,
  eggs: /\b(eggs?|egg whites?|albumen|albumin|mayonnaise)\b/i,
  "wheat-gluten": /\b(wheat|barley|rye|semolina|farina|malt|malted|durum|gluten|seitan|bulgur|couscous|spelt)\b/i,
  soy: /\b(soy|soya|soybeans?|tofu|edamame|tempeh|miso)/i,
  sesame: /\b(sesame|tahini)\b/i,
  fish: /\b(fish|salmon|cod|tuna|anchov\w*|tilapia|pollock|haddock)\b/i,
  shellfish: /\b(shrimps?|crabs?|lobsters?|clams?|oysters?|scallops?|shellfish|mussels?)\b/i,
  pork: /\b(pork|bacon|ham|prosciutto|pepperoni|pancetta|salami|capicola|chorizo|lard)\b/i,
  beef: /\b(beef|veal|brisket|steak|bison)\b/i,
  meat: /\b(chicken|beef|pork|turkey|bacon|ham|lamb|veal|pepperoni|prosciutto|pancetta|salami|chorizo|gelatin|lard)\b/i,
};

// Remove phrases that name an ingredient only to say it is absent or imitated.
const imitation = /\b(?:vegan|vegetarian|non[- ]?dairy|dairy[- ]free|plant[- ]based|imitation|meatless)(?: [a-z'-]+){1,2}/gi;
const lookalikes: Readonly<Record<string, RegExp>> = {
  dairy: /\b(?:peanut|cocoa|almond|cashew|sunflower|apple|shea|nut) butter\b|\b(?:butter)?cheese ?steaks?\b|\b(?:oat|coconut|almond|soy|rice|cashew) ?(?:milk|creamer|cream|yogurt)\b|\bcream of tartar\b|\bbutter flavor\b|"not" cheese|\bcookies (?:&|and) cream(?: (?:brownie|pieces))?\b/gi,
  eggs: /\bjust egg\b/gi,
  "wheat-gluten": /\bgluten[- ](?:free|friendly)\b/gi,
  pork: /\b(?:turkey|beef|chicken|cauliflower|soy) (?:bacon|pepperoni|ham|chorizo)\b/gi,
  beef: /\b(?:cauliflower|tuna|pork|chicken)(?: (?:mushroom|pepper|cheese)){0,2} steaks?\b/gi,
  meat: /\b(?:cauliflower|soy) chorizo\b/gi,
};
const imitated = new Set(["dairy", "eggs", "fish", "shellfish", "pork", "beef", "meat"]);

function mentioned(food: FoodItem, key: string) {
  let text = `${food.name}, ${food.ingredients ?? ""}`;
  if (imitated.has(key)) text = text.replace(imitation, " ");
  const same = lookalikes[key];
  if (same) text = text.replace(same, " ");
  return mentions[key].test(text);
}

/** The first plain-language reason to hide this dish, or null when no reason was found. */
export function avoidReason(food: FoodItem, avoid: readonly Avoid[]): string | null {
  if (!avoid.length) return null;
  const traits = food.dietaryTraits ?? [];
  const listed = !!food.ingredients?.trim();
  for (const rule of avoid) {
    if (rule === "vegetarian" || rule === "vegan") {
      const labeled = traits.includes("vegan") || (rule === "vegetarian" && traits.includes("meatless"));
      if (!labeled) return `Not labeled ${rule}`;
      for (const key of rule === "vegan" ? ["meat", "fish", "shellfish", "dairy", "eggs"] : ["meat", "fish", "shellfish"]) {
        if (food.allergens?.includes(key as Allergen) || mentioned(food, key)) return `Labeled ${rule}, but mentions ${nouns[key]}`;
      }
    } else if (rule === "halal") {
      if (!traits.includes("halal-friendly")) return "Not labeled halal friendly";
      if (traits.includes("contains-pork") || mentioned(food, "pork")) return "Labeled halal friendly, but mentions pork";
    } else if (rule === "pork" && traits.includes("contains-pork")) {
      return "Contains pork";
    } else if (food.allergens?.includes(rule as Allergen)) {
      return `Contains ${nouns[rule]}`;
    } else if (mentioned(food, rule)) {
      return `Ingredients mention ${nouns[rule]}`;
    } else if (!listed) {
      return "No ingredient list";
    }
  }
  return null;
}

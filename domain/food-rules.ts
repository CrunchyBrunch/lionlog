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
  peanuts: /peanut|\b(groundnuts?|arachis|(?:mixed|chopped|assorted|salted|roasted) nuts)\b/i,
  "tree-nuts": /\b(almond|walnut|pecan|cashew|pistachio|hazelnut|filbert|macadamia|pine ?nut|pignoli|brazil nut|tree nut|praline|marzipan|nutella|gianduja|nuts\b)/i,
  dairy: /\b(milk\w*|cheese\w*|butter(?:ed|fat|milk)?|cream(?:ed)?|creme|crema|custard|curds?|whey|casein\w*|yogurt|lactose|lactalbumin|half (?:&|and) half|parmesan|mozzarella|cheddar|ricotta|provolone|swiss(?! chard)|gouda|brie|asiago|romano|queso|alfredo|gelato|feta|paneer|ghee)\b/i,
  eggs: /\b(egg(?!plant)\w*|yolks?|albumen|albumin|mayonnaise|mayo|meringue|aioli|brioche)\b/i,
  "wheat-gluten": /\b(wheat|barley|rye|semolina|farina|malt|malted|durum|gluten|seitan|bulgur|couscous|spelt|farro|kamut|triticale|panko|bread ?crumbs?|udon|orzo|bagels?|(?:enriched|all[- ]purpose|bread|pastry|bleached|unbleached) flour)\b|(?:^|[,(]) *flour\b(?! blend)/i,
  soy: /\b(soy|soya|soybeans?|tofu|edamame|tempeh|miso|tamari\b|shoyu|tvp\b|textured vegetable protein)/i,
  sesame: /\b(sesame|tahini|halva|gomasio|benne)/i,
  fish: /\b(\w*fish|salmon|cod|tuna|anchov\w*|tilapia|pollock|haddock|mahi|trout|halibut|flounder|snapper|sardines?|bonito|surimi|imitation (?:crab|shrimp|lobster|seafood)\w*|worcestershire(?![^,()]*\())\b/i,
  shellfish: /\b(shrimps?|prawns?|crab\w*|lobsters?|crawfish|crayfish|clams?|oysters?|scallops?|shellfish|mussels?|squid|calamari|octopus)\b/i,
  pork: /\b(pork|bacon|ham|prosciutto|pepperoni|pancetta|salami|capicola|chorizo|lard|gelatin|sausages?|bratwurst|kielbasa|andouille|frankfurters?|hot ?dogs?)\b/i,
  beef: /\b(beef|veal|brisket|bison|hamburgers?|rib ?eye|sirloin|chuck|pastrami|short ribs?|meatloaf|(?:cheese ?)?steaks?)\b/i,
  meat: /\b(meat|meatballs?|chicken|beef|pork|turkey|duck|venison|bacon|ham|lamb|veal|pepperoni|prosciutto|pancetta|salami|chorizo|sausages?|bratwurst|kielbasa|hot ?dogs?|bone broth|gelatin|lard)\b/i,
  alcohol: /\b(wine(?! vinegar)|rum|bourbon|brandy|beer|whiske?y|sherry(?! vinegar))\b/i,
};

// An imitation excuses only the one food it names, and only where the word really rules that food out.
// "Vegetarian cheese" is still cheese, "vegan mayo, egg yolk" still mentions egg, and imitation crab is fish.
const style = "(?:(?:just|plain|vanilla|breakfast|cheddar|mozzarella|parmesan|fried|grilled|crispy|sriracha|garlic|spicy|gardein) )?";
const dairyFree = new RegExp(`\\b(?:vegan|non[- ]?dairy|dairy[- ]free|plant[- ]based) ${style}(?:cream cheese|cheddar cheese|mozzarella cheese|cheeses?|milk|butter|cream|yogurt|parmesan|mozzarella|cheddar|alfredo|queso)\\b`, "gi");
const eggFree = new RegExp(`\\b(?:vegan|egg[- ]free|plant[- ]based) ${style}(?:eggs?|mayo|mayonnaise|aioli|meringue)\\b`, "gi");
const meatFree = new RegExp(`\\b(?:vegan|vegetarian|meatless|plant[- ]based) ${style}(?:meat|meatballs?|chicken|beef|pork|turkey|bacon|ham|hamburgers?|pepperoni|chorizo|steaks?|sausages?|hot ?dogs?|fish|tuna|shrimp)\\b`, "gi");

const lookalikes: Readonly<Record<string, readonly RegExp[]>> = {
  dairy: [dairyFree, /\b(?:peanut|cocoa|almond|cashew|sunflower|apple|shea|nut) butter\b|\bcheese ?steaks?\b|\b(?:oat|coconut|almond|soy|rice|cashew) ?(?:milk|creamer|cream|yogurt)\b|\bcream of tartar\b|\bbutter flavor\b|"not" cheese|\bcookies (?:&|and) cream\b/gi],
  eggs: [eggFree, /\bjust egg\b/gi],
  "wheat-gluten": [/\bgluten[- ](?:free|friendly)(?: (?:all[- ]purpose|bread|pastry))?(?: flour)?\b/gi],
  "tree-nuts": [/\bwater chestnuts?\b|\bnut[- ]free\b/gi],
  fish: [meatFree], shellfish: [meatFree],
  pork: [meatFree, /\bhot ?dog (?:rolls?|buns?)\b|\b(?:turkey|beef|chicken|cauliflower|soy) (?:breakfast |italian )?(?:bacon|pepperoni|ham|chorizo|sausages?|kielbasa|hot ?dogs?|frankfurters?)\b|\bgelatin mix\b|\bgelatin \(beef\)/gi],
  beef: [meatFree, /\b(?:cauliflower|tuna|pork|chicken)(?: (?:mushroom|pepper)){0,2} (?:cheese ?)?steaks?\b|\bsteak rolls?\b|\bhamburger (?:rolls?|buns?)\b/gi],
  meat: [meatFree, /\b(?:cauliflower|soy) chorizo\b/gi],
};

/** PSU sometimes publishes "PLACE HOLDER" instead of ingredients. That documents nothing. */
export function hasIngredients(food: FoodItem) {
  const text = food.ingredients?.trim() ?? "";
  return text !== "" && !/^(?:place[ -]*holder\b|(?:(?:ingredients?\s*:?\s*)?(?:n\/?a|tbd|none|unknown|not (?:listed|provided|available)|unavailable)|no ingredients?(?: (?:listed|provided|available))?|[\W_]+)[.! ]*$)/i.test(text);
}

function mentioned(food: FoodItem, key: string) {
  // Dairy-free kitchens still call dishes "Parmesan" or "Yogurt Parfait". When ingredients are listed, they decide.
  const listed = hasIngredients(food) && (key === "dairy" || key === "eggs");
  let text = listed ? food.ingredients! : `${food.name}, ${food.ingredients ?? ""}`;
  for (const harmless of lookalikes[key] ?? []) text = text.replace(harmless, " ");
  return mentions[key].test(text);
}

/** The first plain-language reason to hide this dish, or null when no reason was found. */
export function avoidReason(food: FoodItem, avoid: readonly Avoid[]): string | null {
  if (!avoid.length) return null;
  const traits = food.dietaryTraits ?? [];
  if (!hasIngredients(food)) return "No ingredient list";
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
      if (mentioned(food, "alcohol")) return "Labeled halal friendly, but mentions alcohol";
    } else if (rule === "pork" && traits.includes("contains-pork")) {
      return "Contains pork";
    } else if (food.allergens?.includes(rule as Allergen)) {
      return `Contains ${nouns[rule]}`;
    } else if (mentioned(food, rule)) {
      return `Ingredients mention ${nouns[rule]}`;
    }
  }
  return null;
}

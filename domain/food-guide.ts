import type { MenuItem } from "./dining.ts";

/**
 * The food guide sorts every listed dish by the part it plays on a plate.
 * It was written against 743 dish names from 17 service days. Review the result for
 * every name in tests/fixtures/food-guide.json; change a rule there first.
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

type Rule = readonly [Part, Look, RegExp];

// Matched against the dish before "with" or "w/", so a sauce on a dish never decides what the dish is.
const bySide: readonly Rule[] = [
  ["treat", "cookie", /\b(?<!salmon |crab |fish )(cake|cheesecake|cookies?|brownies?|brookie|crisp|cobbler|biscotti|scotchie|snickerdoodle|rugelach|baklava|donuts?|crullers?|whoopie pie|pie bar|oat bar|cookie bake|pudding|cupcakes?|blondies?|ice cream|tiramisu|cannoli|fruit pizza|fudge|eclairs?|turnover bar|macaroons?|rice krisp\w*|lemon bars?|cream puffs?|monkey bread)\b/i],
  ["drink", "cup", /\b(tea|lemonade|smoothie|lassi|horchata|coffee|juice|hot chocolate|latte|mocha|soda|viva sol jamaica|mock (?:mimosa|mint julep))\b/i],
  ["extra", "sauce", /\b(toppings?(?: bar)?|topping bar|sauce|gravy|dressing|salsa(?: roja| verde)?|crema|compote|olive oil|(?:feta|parmesan) cheese|diced red onions|sliced green onions|chutney|syrup|butter|cream cheese|sour cream|spread|croutons|crackers|consomme|dip|mustard|tzatziki|vinaigrette|bacon bits|guacamole|pico de gallo|relish|jam|jelly|honey|ketchup|mayo|aioli|(?:hamburger|hot dog|dinner) rolls?(?: 100% whole wheat)?|soft flour tortilla|onions and cilantro|(?:grilled|sauteed|caramelized) onions(?: & (?:tri-color )?peppers)?|lettuce leaf|kimchi|sliced tomatoes|crumbled \w+(?: \w+)?|sharp white american cheese|shredded (?:cheddar cheese|mozzarella cheese|lettuce))$/i],
  ["snack", "other", /\b(mozzarella sticks|rangoon|pretzel(?: bites)?|egg rolls?|loaded (?:french |waffle |mini )?fries|loaded fried mini pierogies|(?:smothered|cheese) fries|smothered (?:chili )?cheese fries|flatbread chips|tortilla chips|nachos?|samosas?)\b/i],
  ["soup", "soup", /\b(soup|chowder|bisque|gumbo)\b/i],
];

const dishes: readonly Rule[] = [
  // Plain breads, rolls and patties come before the sandwiches and burgers built from them.
  ["protein", "sausage", /\b(veggie burger patty)$/i],
  ["protein", "stew", /\bfilling$/i],
  ["starch", "bread", /\b(?:hoagie|kaiser|sub) rolls?$|\bbaguette$|^(?:gluten free )?flatbread$|^focaccia$|\b(naan|pita|garlic cheese|garlic & cheese|italian) ?bread(?: sticks)?$|\bbread ?sticks?$|^.*\bnaan$|^pita$|\bdinner rolls?$/i],
  ["starch", "pasta", /^(?:\w+ ){0,2}pasta(?: gluten free)?$|\bbuttered egg noodles\b/i],

  ["meal", "sandwich", /\bsliders?$/i],
  ["meal", "fruitbowl", /\b(acai|pitaya|yogurt bowl|blue and white bowl|parfait bowl)\b/i],
  ["meal", "pizza", /\b(pizza|pinsa(?! sandwich)|stromboli|calzone)\b/i],
  ["meal", "quesadilla", /\bquesadillas?\b/i],
  ["meal", "saladbowl", /\btaco salad\b/i],
  ["meal", "taco", /\btacos?$/i],
  ["meal", "mac", /\b(mac(?:aroni)? (?:&|and) (?:"not" )?cheese|macaroni)\b/i],
  ["meal", "saladbowl", /\bsalad bowl\b/i],
  ["meal", "ricebowl", /\b(?:bowl|poke)\b|\bw\/ ?jasmine rice\b|\bwith jasmine rice\b|\bkrapow\b/i],
  ["meal", "bun", /\b(steamed buns?|bao)\b/i],
  ["meal", "wrap", /\b(wrap|burrito|rolled flat ?bread|shawarma pita|stuffed pita|hummus pita|gyro)\b/i],
  ["meal", "hotdog", /\b(\w+ dog|hot dog|(?:kielbasa|sausage) sandwich)\b/i],
  ["meal", "burger", /\b\w*burgers?\b(?! patty| roll)/i],
  ["veg", "stew", /\baloo mat(?:ar|er)\b/i],
  ["meal", "sandwich", /\b(sandwich(?:es)?|sub|hoagie|grinder|grilled cheese|panini|melt|rachel|reuben|blt|club|sliders?|on focaccia|cheese steak|cheesesteak|po' ?boy)\b|\b(?:egg|sausage|bacon|ham)\b.*\b(?:croissant|bagel|muffin|biscuit)$|\bmuffin sandwich\b/i],
  ["meal", "lasagna", /\b(lasagna|baked four cheese ziti|baked ziti|manicotti|stuffed shells)\b/i],
  ["meal", "noodles", /\b(lo mein|drunken noodles|udon|ramen|pad thai|noodles?)\b/i],
  ["meal", "pasta", /\b(ravioli|tortellini+|cavatappi|penne|rotini|ziti|spaghetti|fettuccine|linguine|gnocchi|rigatoni|pomodoro|pasta)\b/i],
  ["meal", "dumplings", /\b(potstickers?|dumplings?)\b/i],
  ["meal", "bun", /\bturnovers?\b/i],

  ["starch", "potatoes", /\bpotato salad\b/i],
  ["starch", "grain", /\b(quinoa|farro|sorghum|couscous|bulgur|barley|wild rice)\b/i],
  ["veg", "salad", /\b(?:coleslaw|slaw)\b/i],

  ["protein", "quiche", /\b(quiche|frittata|breakfast casserole|strata)\b/i],
  ["protein", "scramble", /\b(scrambled eggs?(?: whites)?|scrambled egg whites|vegan eggs|omelet\w*|tofu scramble)\b/i],
  ["protein", "eggs", /\b(hard (?:cooked|boiled) eggs?|fried eggs?|poached eggs?|eggs? benedict|eggs)\b/i],
  ["protein", "bacon", /\b(?<!canadian )bacon$/i],
  ["protein", "ham", /\b(canadian bacon|ham|prosciutto)\b(?!burger)/i],
  ["protein", "sausage", /\b(sausages?|kielbasa|bratwurst|chorizo)\b/i],
  ["protein", "meatballs", /\b(meatballs?|polpettone|kofte)\b/i],
  ["protein", "falafel", /\bfalafel\b/i],
  ["protein", "shrimp", /\bshrimp\b/i],
  ["protein", "fish", /\b(fish|cod|salmon|tuna|tilapia|haddock|pollock|crab cakes?)\b/i],
  ["protein", "nuggets", /\b(tenders|wings|nuggets|popcorn chicken|chicken bites)\b/i],
  ["protein", "stirfry", /\b(stir[- ]?fr(?:y|ied)|general tso|orange (?:beef|chicken)|shanghai chicken|& broccoli)\b/i],
  ["protein", "ribs", /\b(ribs?)\b/i],
  ["protein", "stew", /\b(masala|curry|stew|chili|chili con carne|tinga|tikka|paneer|dal|daal|bolognese|sloppy joe|picadillo|rustica|aloo gobi|ratatouille|butter chicken)$|\b(tikka masala|butter chicken|moong dal|chana masala|channa masala|aloo gobi|saag)\b/i],
  ["protein", "tofu", /\b(tofu|tempeh|seitan)\b/i],
  ["protein", "steak", /\b(steak|beef|brisket|barbacoa|bulgogi|carnitas|pernil|pork|lamb|tips)\b/i],
  ["protein", "chicken", /\b(chicken|turkey|pollo|chik'n|duck)\b/i],
  ["veg", "greenbeans", /\b(green beans?|bean blend|string beans)\b/i],
  ["starch", "rice", /\b(rice|pilaf|polow)\b/i],
  ["protein", "beans", /\b((?:black|pinto|white|red|kidney|baked|refried|cannellini) beans?|chick ?peas?|lentils?|pigeon peas|edamame|hummus)\b/i],

  ["veg", "squash", /\b(squash|zucchini|eggplant)\b/i],
  ["starch", "fries", /\b(fries|tater tots|hash browned patty|potato chips|latkes)\b(?<!home fries)/i],
  ["starch", "mash", /\bmashed\b/i],
  ["starch", "bakedpotato", /\bbaked potato\b/i],
  ["starch", "potatoes", /\b(potato(?:es)?|home fries|hash browns|pierogies|plantains?|yuca)\b/i],
  ["starch", "pancakes", /\bpancakes?\b/i],
  ["starch", "waffle", /\bwaffles?\b/i],
  ["starch", "toast", /\b(toast)\b/i],
  ["starch", "oatmeal", /\b(oatmeal|oats|grits|cream of wheat|granola|cereal)\b/i],
  ["starch", "bagel", /\bbagels?\b/i],
  ["starch", "biscuit", /\b(biscuits?|muffins?|scones?|croissants?|cornbread)\b/i],

  ["dairy", "yogurt", /\b(yogurt|cottage cheese|parfait)\b/i],
  ["veg", "salad", /\b(salad)\b/i],
  ["veg", "broccoli", /\b(broccoli|broccolini)\b/i],
  ["veg", "cauliflower", /\bcauliflower\b/i],
  ["veg", "peas", /\b(peas|snap peas)\b/i],
  ["veg", "carrots", /\bcarrots?\b/i],
  ["veg", "sprouts", /\bbrussels? sprouts?\b/i],
  ["veg", "asparagus", /\basparagus\b/i],
  ["veg", "corn", /\bcorn\b/i],
  ["veg", "greens", /\b(greens|kale|spinach|bok choy|gai lan|cabbage|collards?|chard)\b/i],
  ["veg", "mushrooms", /\bmushrooms?\b/i],
  ["veg", "peppers", /\b(peppers)\b/i],
  ["veg", "cucumber", /\b(cucumbers?|tomato(?:es)?|beets?|radish(?:es)?)\b/i],
  ["veg", "mixedveg", /\b(vegetables?|veggies|antigua blend|\w+ blend|primavera)\b/i],
  ["fruit", "apple", /\b(apples?|pears?|peach(?:es)?|plums?)\b/i],
  ["fruit", "banana", /\bbananas?\b/i],
  ["fruit", "orange", /\b(oranges?|clementines?|grapefruit)\b/i],
  ["fruit", "grapes", /\bgrapes\b/i],
  ["fruit", "pineapple", /\b(pineapple|mango)\b/i],
  ["fruit", "melon", /\b(watermelon|cantaloupe|honeydew|melon)\b/i],
  ["fruit", "berries", /\b(\w*berries)\b/i],
  ["fruit", "mixedfruit", /\bfruit\b/i],
];

const friedWords = /\b(fried|fries|tots|battered|breaded|tenders|nuggets|wings|crispy|parmesan slider|chips|latkes|hash browned|country fried|general tso)\b/i;

function sort(name: string, station: string, item: MenuItem): readonly [Part, Look] {
  const clean = name.replace(/^[*.#\s]+/, "").replace(/\s+\d+\s*oz\w*\.?$/i, "").replace(/\s+16o$/i, "").trim();
  if (isNotice(name)) return ["note", "other"];
  const facts = item.food.servings[0].nutrition;
  if (/^(CYO|Made to Order|Weigh and Pay|MTO Hot Chocolate|PSU Bakery Items)\b/i.test(clean)) return ["custom", "other"];
  const head = clean.replace(/^MTO /i, "").split(/ (?:w\/|with\b|in sauce)/i)[0].trim();
  const whole = clean.replace(/^MTO /i, "");
  const hit = bySide.find(([, , pattern]) => pattern.test(head));
  if (hit) {
    // A hearty bowl of soup can anchor a meal. A cup of broth cannot.
    if (hit[0] === "soup" && (facts.proteinG ?? 0) >= 20) return ["meal", "soup"];
    return [hit[0], hit[1]];
  }
  // These counters print only a nickname. The counter says what it is.
  if (/\bon a roll\b/i.test(station)) return ["meal", "sandwich"];
  if (/^bowls\b/i.test(station)) return (facts.calories ?? 0) >= 250 ? ["meal", "fruitbowl"] : ["fruit", "fruitbowl"];
  if (/\bsteak$/i.test(whole) && (facts.carbsG ?? 0) >= 30) return ["meal", "sandwich"];
  if (/\bsalad$/i.test(head) && !/\b(potato|quinoa|seaweed) salad\b|chickpea/i.test(head)) {
    return (facts.proteinG ?? 0) >= 11 ? ["meal", "saladbowl"] : ["veg", "salad"];
  }
  if (/\bon focaccia$/i.test(whole)) return ["meal", "sandwich"];
  if (/\bw\/ ?(?:cavatappi|penne|spaghetti)\b/i.test(whole)) return ["meal", "pasta"];
  // "Chicken with noodles" is a noodle dish, but "potatoes with dill" is still potatoes.
  if (/\b(?:w\/ ?|with )(?:jasmine rice|udon noodles)/i.test(whole)) return ["meal", /udon/i.test(whole) ? "noodles" : "ricebowl"];
  const rule = dishes.find(([, , pattern]) => pattern.test(head)) ?? dishes.find(([, , pattern]) => pattern.test(whole));
  if (!rule) return ["extra", "other"];
  const [part, look] = rule;
  if (part === "protein") {
    // Breaded or sauced dishes can already carry a full starch. Vegetable stir-fries carry little protein.
    if ((facts.carbsG ?? 0) >= 45) return ["meal", look];
    if ((look === "stirfry" || /picadillo|aloo gobi/i.test(head)) && facts.proteinG !== null && facts.proteinG < 5) return ["veg", look];
  }
  return [part, look];
}

const remembered = new WeakMap<MenuItem, Guide>();

export function guide(item: MenuItem, station = ""): Guide {
  const known = remembered.get(item);
  if (known) return known;
  const tags = item.food.tags ?? [];
  let [part, look] = sort(item.food.name, station, item);
  // Tagged foods come only from the sample demo, which names its own roles.
  if (part === "extra" && look === "other" && tags.length) {
    if (tags.includes("protein")) [part, look] = ["protein", "chicken"];
    else if (tags.includes("vegetable")) [part, look] = ["veg", "mixedveg"];
    else if (tags.includes("grain")) [part, look] = ["starch", "grain"];
  }
  const result = { part, look, fried: friedWords.test(item.food.name) };
  // Remember only complete answers. Some counters need their name to be understood.
  if (station) remembered.set(item, result);
  return result;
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

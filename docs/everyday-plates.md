# Everyday plates · v0.6.0

The first screen answers one question: what should I eat here, right now? It must work for someone who knows nothing about nutrition.

See the [December 16 field check](menu-recovery.md) for the updated dish list, missing ingredient policy, menu recovery and measurements. The evidence below describes the original release.

## What the student sees

1. Pick a hall. The meal follows campus time.
2. Answer "Anything you don’t eat?" once. One tap if the answer is nothing.
3. See the plate, the foods and the counters. **Another plate**, or **Get this plate**.

No plate is suggested before step 2. Numbers are hidden until the student asks. The drawing shows only what the listing names. It never adds butter, sesame or other foods nobody listed.

## How a plate is chosen

[`domain/food-guide.ts`](../domain/food-guide.ts) sorts each listing into meal, protein, starch, vegetable, fruit or dairy. Sauces, desserts, drinks, snacks, side soups, notices and build-your-own lines stay in the menu and out of plates. Unrecognized names stay out too.

[`domain/everyday-plate.ts`](../domain/everyday-plate.ts) starts from a main dish and adds up to two or three sides, following the USDA MyPlate idea of protein, carbs and plenty of vegetables or fruit. It prefers ordinary meal sizes (450 to 750 calories for Balanced), at least 25 g protein, fewer counters and foods that go together. A small daily nudge keeps fixed counters from winning every day. These are product judgments, not medical targets.

Labels that cannot describe one person’s plate are skipped: more than 1,500 calories for one serving, or calories that disagree with the printed macros by over 30%. Very large portions are offered as a half.

## Food rules

A dish is hidden when Penn State’s label names the allergen, **or** the ingredient text mentions it, **or** no ingredients are listed. Placeholder text counts as no ingredients. Diet choices need a matching Penn State label and no contradicting ingredient. The same rule covers suggestions, swaps, additions and the menu list. A plate that breaks a rule cannot become a pickup list.

The second check exists because published labels are sometimes wrong. In 877 distinct listings:

| Listing | Published as | Ingredient text |
| --- | --- | --- |
| Broccoli Cheddar Soup (Pure) | Vegan, halal friendly | Chicken soup base (chicken meat) |
| Flax Brownie w/Nuts | Vegan, no dairy | Cultured milk |
| Assorted Crackers | No dairy | Whey |
| CYO Burger, Made to Order Hot Dog | No allergens | "PLACE HOLDER", now treated as undocumented |
| Amici’s Lasagna Bolognese | No pork marker | Pork belly, pork sausage |

Report these to Residential Dining. Nothing here detects shared utensils, recipe changes or substitutions. The app says so wherever an allergy is chosen, and points severe allergies to [Pure](https://www.psu.edu/news/campus-life/story/pure-dining-station-earns-certification-verified-allergen-safe-location), which Penn State says is certified free of the top nine allergens and gluten. The text check is deliberately cautious. It can hide a food that would have been fine.

## Evidence

Offline evaluation on 224 published LionLog menus from 17 service days between August 31 and December 15, 2026. No contact with Penn State. Seven menus list nothing.

| Rules | Menus with a plate | Lunches and dinners with protein, plants and carbs |
| --- | ---: | ---: |
| None | 213 of 217 | 139 of 140 |
| Vegetarian | 212 of 217 | 138 of 140 |
| Halal | 204 of 217 | 140 of 140 |
| Vegan | 212 of 217 | 101 of 140 |
| All nine allergens | 204 of 217 | 138 of 140 |

Every suggested food in that run was checked again against its rules. Before v0.6.0 a student without targets got no plate at all.

The original food guide was written against 14 of the days. On 47 new dish names from the other three it made two harmful mistakes, both corrected, and left unfamiliar names out. All 743 names and their sorting are frozen in [`tests/fixtures/food-guide.json`](../tests/fixtures/food-guide.json). Claude reviewed that list. A person who knows the dining halls has not.

## Known limits

- Only 40 of 68 breakfasts list any fruit or vegetable. The plate says so instead of pretending.
- Vegan plates often fall short of 18 g protein because few labeled vegan proteins are listed.
- No student has tested this. The gate is 8 of 10 first-time students choosing a meal within 15 seconds, unaided.
- Physical iPhone, screen reader and dietitian reviews are still open.

# Exact targets · v0.5.0, updated in v0.6.0

> v0.6.0 moved this planner behind **My numbers**. Students without targets get [everyday plates](everyday-plates.md). Food sorting, food rules and usual portions are now shared with that planner, so the name rules, diet labels and portion limits described below are superseded. Same 16 frozen menus, recomputed on the December 15 release: the median normalized error for the seven profiles fell from 0.024 to 0.008, and for the 256-case grid from 0.058 to 0.018.

[Approved design and research](https://github.com/CrunchyBrunch/lionlog/blob/a2825ba29bf1251d6fc2d8a8f5f6d0df510fba2d/docs/v0.5.0-ux/README.md) · [Design review #52](https://github.com/CrunchyBrunch/lionlog/pull/52)

## Student workflow

Select a hall and set any combination of calories, protein, carbohydrates and fat for this meal. Blank leaves a target out. Zero grams requires confirmation. Calories must be positive. A saved target opens one proposed plate on a fresh validated menu. The menu remains available for manual choices. No account or network solver is involved.

- Today’s station choices persist per hall. Only the verified South Side Buffet headings for entrées, sides, bakery and desserts share a pickup stop. Removing the last choice leaves no stations. Use Whole dining hall to reset. Other dates inherit the hall limit. Past dates are for reference and can be filtered temporarily. Sample mode has separate settings.
- The usual period follows campus time, with lunch at 11 and dinner at 16. The clock cannot establish that a venue is open. A manual meal selection takes precedence during the same campus period. The student can select Late Night explicitly.
- Swaps compare the resulting meal. Locks preserve exact quantities. A target edit updates the comparison. Try another asks before replacing edits. Undo restores one previous plate. Use this plate creates a local pickup list and never logs consumption.
- An edited draft outside the current selection is flagged. It cannot become a pickup list until resolved. Only the same source, date, hall, meal and validated revision can restore a draft. One previous revision per context is available if the validated menu returns. Stored food and nutrition values are never trusted.
- Fresh cached data works offline. Stale menus pause suggestions and pickup. Expired data cannot restore a plate. Partial menus retain their source warning. The verified-empty message and unavailable state stay distinct. No automatic sample fallback.

## How ranking works

Exclude notices, ambiguous custom listings, missing portions, unknown values for active targets, out-of-scope stations, excluded names and mismatched dietary labels. An absent label cannot satisfy a required label. These are preferences, never an allergy check. Users can inspect ingredients and source data in the menu.

Search for a recognizable main and up to two sides. Countable foods use one posted serving. Selected divisible sides can use 0.5, 1 or 1.5 servings. Explicitly locked portions stay fixed. Restrict the search to the first 64 mains and 64 side options per main. Keep up to eight distinct sets of foods. This is a bounded heuristic. A name rule may miss suitable dishes or combine unusual foods. Review practicality with students.

Score each requested nutrient by dividing its absolute gap by the larger of the target and a scale of 100 calories, 10 g protein, 10 g carbs or 5 g fat. Average across active targets. Add 0.015 per extra stop and 0.005 per nonstandard amount. These weights and the 20% gap warning are product judgments. They have no medical significance. Ties follow source order.

## Offline comparison · December 14, 2026

Used the 16 frozen menus from the [signed LionLog release](https://github.com/CrunchyBrunch/lionlog/tree/f8ef8eb32a33c457bf5c1b480ca51900e3356034). The catalog SHA-256 was `1f6f72c33eaf716ecbb6e34f854279e87cc74790c0544f57a210abcd86d9b980`. No contact with PSU. The public URL rotates. The script requires a local copy and does not download data.

```sh
node --experimental-strip-types scripts/benchmark-plates.ts work/frozen
node --experimental-strip-types scripts/benchmark-plates.ts work/frozen --grid
```

The greedy baseline picks the main closest to the requested targets and then adds the most helpful remaining side until error stops falling or three foods are present. Both planners use identical eligibility and portion rules. Compare raw target error before stop and portion penalties. All stations were allowed, with no locks or exclusions. Separate regression tests exercise these constraints.

The first seven profiles include protein alone, calories alone, fat alone, zero carbs, two paired goals and four targets. The first run exposed duplicate potato sides and excessive preference for fewer stops. After tuning, median normalized error fell from 0.0816 for greedy to 0.0300 for ranked. The ranked plate was closer in 40 cases, tied in 58 and farther in 14. All 112 queries returned a plate.

| Absolute gap | Cases | Greedy median | Ranked median | Worst for both |
| --- | ---: | ---: | ---: | ---: |
| Calories | 64 | 22 | 4 | 360 |
| Protein (g) | 64 | 17.25 | 4.375 | 51.2 |
| Carbs (g) | 32 | 0.4 | 0.5 | 45.8 |
| Fat (g) | 32 | 0.6 | 0.2 | 27.4 |

The worst example was East late night with a zero-carb goal. The only recognized main was chicken tenders with 45.8 g. A student should see this miss and be able to change the meal. Never hide the gap or silently add stations.

A second grid crossed 350, 500, 650 and 800 calories with 20, 30, 40 and 50 g protein after tuning. On the same menus, 128 of 256 results improved, 118 tied and 10 worsened. Median normalized error fell from 0.1021 to 0.0440. Median absolute calorie error fell from 22 to 7.5 and protein from 4.5 to 2.15 g. Worst errors were unchanged at 410 calories and 36.2 g. The grid checks new targets on one service day. It cannot predict results for new menus.

## Interaction evidence and open questions

In local Chromium and WebKit, with South dinner, 560 calories and 48 g protein already saved and no draft, v0.4.0 required adding three foods and opening My plate to see the comparison. The proposed flow showed the same 559 calories and 48.3 g protein on load. One tap opened pickup. This counts actions on one known path and excludes scrolling, setup and deliberation.

Browser checks do not establish physical iPhone usability, student preference or competitive superiority. Test the [installed PWA](iphone-pwa-verification.md) and time unaided review, adjustment and pickup. Test an unavailable station and a missing item in line. Check that students understand zero, incomplete totals and that pickup records no consumption. No deployment or change to publication authority is included.

# LionLog · December 16 field check

**Student task** — Open the app, choose a meal you would actually get and find its counters. Give the plate and the food names the most space. Keep hall and meal changes one tap away. Keep the existing plate entrance and sheet transition, with reduced motion. Show a recovery action where the plate would normally be.

## What changed

- The first question still works without nutrition targets. Short phones give the space for the illustration to the answer controls. An allergy selection puts the warning and Penn State resources before the submit button.
- The [dish list](../domain/dish-list.ts) assigns a role and drawing by exact name, ignoring case. Ambiguous nicknames also require the counter. Unknown names remain browsable and stay out of automatic suggestions. New entries need review. The list does **not** determine allergens. Those checks still use the current label and conservative ingredient text matching. Real dishes with missing ingredients can appear in the unfiltered menu for reference but cannot go on a plate. Sample mode remains separate.
- Today’s other listed meals appear under the current meal. Selecting a link loads and validates that snapshot. No extra menu downloads for the links. When a meal has no listing or a download fails, the student can check other halls for that meal. An empty listing never means the hall is closed. A catalog link does not guarantee the device has saved the food data.
- A single tap retries the selected LionLog menu. No ingestion or deployment runs. A three-second limit per JSON download includes the response body. A timeout goes straight to saved data. A failed snapshot check can trigger one catalog recheck for a publication change. This is not an end-to-end time guarantee. IndexedDB access and validation take additional time.
- A valid catalog selection wins over a newer saved snapshot. The fallback requires the same hall, date and meal and retained, revalidated data. An expired catalog entry cannot resurrect a withdrawn menu. Saved and partial status appears before the plate, including at pickup.

## Evidence and its limits

Run `node --experimental-strip-types scripts/check-everyday-plates.ts <frozen-menu-data/v2>` once per saved publication. The script validates each catalog and snapshot and replays the whole hall at retrieval time. Each row is a posted occurrence. Repeated dishes count each time. A plate means the first nonempty Balanced suggestion, even if it lacks a food group. These dates informed the list. This is regression evidence, not an independent accuracy test.

| December 2026 | Posted rows | Missing ingredients | Usable mains and sides / classified mains and sides | No filters | Vegetarian | Vegan | Halal | All nine filters together |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 14 | 899 | 70 | 609 / 623 | 16 | 16 | 16 | 15 | 15 |
| 15 | 887 | 70 | 579 / 594 | 16 | 16 | 16 | 15 | 15 |
| 16 | 895 | 75 | 591 / 609 | 16 | 16 | 16 | 15 | 15 |
| Total, 48 nonempty menus | 2,681 | 215 | 1,779 / 1,826 | 48 | 48 | 48 | 45 | 45 |

On the same three days the previous build produced the same plate counts and had 1,777 eligible mains and sides. The new total is 66.4% of all rows or 97.4% of names classified as mains and sides, counted by occurrence. The latter excludes unclassified dishes. Neither validates the 95% target. Have a dining reviewer identify all usable mains and sides independently on unseen days, including names the app missed. Measure correctly eligible rows over that set and report incorrect inclusions separately.

The list needs a human pass. Review the role, counter, illustration, fried flag and whether the serving makes sense. Pay attention to nicknames, customizable bars, salads with meat or fish, and implausible portions. A dish classification cannot clear a recipe for allergies.

## Next field gates

1. Give ten first-time students a clean start at their actual hall with a current menu. Say “Choose a meal you’d get here and show me where you’d pick it up.” Start at open. Stop at **Get this plate**. Record elapsed seconds, device, whether they needed help and whether a menu was available. Count stalls and abandoned attempts. Pass with at least eight unaided choices within 15 seconds. Do not collect names or allergy histories.
2. Count consecutive service dates with a verified same-date publication and matching checkpoint. Also record first fresh time and omissions. December 12–16 are five consecutive checkpointed days, six dates in the last 30 including December 4. This does not prove availability throughout every service. [Checkpoint history](https://github.com/CrunchyBrunch/lionlog/commits/lionlog-publication-state/) · [December 16 promotion](https://github.com/CrunchyBrunch/lionlog/actions/runs/49777416839)
3. Keep the web link. For a 30–50 person spring beta, define retention before launch. One option is at least one real meal choice in days 22–28, divided by all starters, including dropouts. A 25% threshold needs 8 of 30 or 13 of 50. Use opt-in follow-up. No telemetry was added.

## Research behind the choices

[Halls](https://swiftbyte.app/) advertises hours, a widget, food details and Pro allergen hiding. [Penn State](https://liveon.psu.edu/university-park/allergies-special-diets) already offers menu labels, manager help, special orders and Pure. The useful question to test is whether a free plate and counter list makes a decision faster. No comparison test has established that. [Pure’s certification](https://www.psu.edu/news/campus-life/story/pure-dining-station-earns-certification-verified-allergen-safe-location) covers the station. LionLog cannot certify an individual dish. The [FDA list](https://www.fda.gov/food/buy-store-serve-safe-food/food-allergies-what-you-need-know) includes wheat and crustacean shellfish. The app uses broader wheat/gluten and shellfish filters.

[Penn State’s hours](https://liveon.psu.edu/university-park/dining/location-hours) vary by counter, finals and break. Each hours link goes directly to the dining area. No new source collection or multi-day publishing is assumed. The interface follows [offline UX guidance](https://web.dev/articles/offline-ux-design-guidelines) and [W3C status message guidance](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html). Physical iPhone, Android and screen reader checks remain open.

[Expo](https://docs.expo.dev/faq/) supports cloud iOS builds from Windows and has a [free tier](https://expo.dev/pricing). Domain logic is portable. The DOM, IndexedDB, widget and notification layers need platform work. [Apple](https://developer.apple.com/programs/whats-included/) lists USD 99 annually. [Google Play](https://support.google.com/googleplay/android-developer/answer/6112435) lists USD 25 once. Personal accounts created after November 13, 2023 need [12 continuously opted-in testers for at least 14 days](https://support.google.com/googleplay/android-developer/answer/14151465) before applying for production access.

[Dining plans change in 2027–28](https://www.psu.edu/news/campus-life/story/penn-state-update-dining-plans-2027-28). [University Park enrolled 9,907 first-time full-time students in fall 2026](https://www.psu.edu/news/story/strong-demand-penn-state-fall-2026-enrollment). Fall 2027 enrollment remains unknown. The 1,500 weekly user goal is roughly 15% of that reference cohort if all users were first-years. It is a goal, not a forecast.

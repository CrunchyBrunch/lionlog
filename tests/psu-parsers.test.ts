import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PsuStructuralError } from "../infrastructure/psu/errors.ts";
import { parsePsuMenuHtml, PsuMenuStructureError } from "../infrastructure/psu/menu-parser.ts";
import { parsePsuNutritionHtml } from "../infrastructure/psu/nutrition-parser.ts";

const fixtureDirectory = path.resolve("tests/fixtures/psu");

test("pure menu parser preserves station, meal context, names, handles, and dietary metadata", async () => {
  const parsed = parsePsuMenuHtml(await fixture("menu-east-lunch.sanitized.html"), {
    sourceCampusId: "11",
    sourceDate: "8/31/26",
    sourceMeal: "Lunch",
  });

  assert.equal(parsed.empty, false);
  assert.deepEqual(parsed.stations.map((station) => station.displayName), [
    "PURE",
    "VEGETABLES/STARCHES",
  ]);
  assert.deepEqual(parsed.stations[0].items[0], {
    name: "Fixture Lemon Chicken",
    nameIssue: null,
    sourceHandle: "900000001",
    dietaryTraits: ["gluten-friendly", "halal-friendly"],
  });
  assert.deepEqual(parsed.stations[1].items[0].dietaryTraits, ["vegan"]);
});

test("pure menu parser distinguishes a validated empty menu from structural failure", async () => {
  const empty = parsePsuMenuHtml(await fixture("menu-empty.sanitized.html"), {
    sourceCampusId: "17",
    sourceDate: "8/31/26",
    sourceMeal: "Late Night",
  });
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.stations, []);

  assert.throws(
    () => parsePsuMenuHtml(
      "<html><body><p>temporary upstream page</p></body></html>",
      { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" },
    ),
    PsuStructuralError,
  );
});

test("menu parser rejects source items that contradict a recognized empty state", async () => {
  const emptyHtml = await fixture("menu-empty.sanitized.html");
  const populatedHtml = await fixture("menu-east-lunch.sanitized.html");
  const emptyContext = { sourceCampusId: "17", sourceDate: "8/31/26", sourceMeal: "Late Night" };
  const populatedContext = { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" };
  const sourceItem = '<div class="menu-items daily-menu-item"><a class="daily-menu-item__link" href="nutrition-label.cfm?mid=900000001">Fixture Lemon Chicken</a></div>';

  for (const html of [
    emptyHtml.replace("</body>", `${sourceItem}</body>`),
    emptyHtml.replace("</body>", '<a class="daily-menu-item__link" href="nutrition-label.cfm?mid=900000001">Fixture Lemon Chicken</a></body>'),
  ]) {
    assert.throws(() => parsePsuMenuHtml(html, emptyContext), /empty state while containing source items/i);
  }
  assert.throws(
    () => parsePsuMenuHtml(populatedHtml.replace("</body>", '<div class="daily-menu-empty">No menu items are available.</div></body>'), populatedContext),
    /empty state while containing source items/i,
  );
});

test("menu parser validates the returned selected meal value instead of the requested label", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  assert.throws(
    () => parsePsuMenuHtml(html, {
      sourceCampusId: "11",
      sourceDate: "8/31/26",
      sourceMeal: "Dinner",
    }),
    /did not echo the requested selMeal/i,
  );
});

test("the server-rendered PSU zero-results response resolves only its selected meal", async () => {
  const html = await fixture("menu-server-empty.sanitized.html");
  const expected = { sourceCampusId: "17", sourceDate: "12/5/26", sourceMeal: "Breakfast" };
  assert.deepEqual(parsePsuMenuHtml(html, expected), { context: expected, empty: true, stations: [] });
  for (const changed of [{ sourceCampusId: "11" }, { sourceDate: "12/6/26" }, { sourceMeal: "Lunch" }]) {
    assert.throws(() => parsePsuMenuHtml(html, { ...expected, ...changed }), /did not echo the requested/);
  }
});

test("zero-results wording cannot substitute for an unfiltered, complete response", async () => {
  const html = await fixture("menu-server-empty.sanitized.html");
  const expected = { sourceCampusId: "17", sourceDate: "12/5/26", sourceMeal: "Breakfast" };
  const alert = /<div class="daily-menu-empty-state[\s\S]*?<\/div>/;
  for (const unsafe of [
    html.replace(alert, ""),
    html.replace(alert, (match) => `<template>${match}</template>`),
    html.replace(alert, (match) => match.replace('role="alert"', 'role="alert" style="display: none"')),
    html.replace("<main>", '<main aria-hidden="true">'),
    html.replace('class="daily-menu-results-container"', 'class="daily-menu-results-container is-hidden"'),
    html.replace('id="menuSearchInput"', 'id="menuSearchInput" value="apple"'),
    html.replace('value="">Choose a category', 'value="dessert" selected>Choose a category'),
    html.replace('id="clearMenuFilters" disabled', 'id="clearMenuFilters"'),
    html.replace("Showing 0 of 0", "Showing 0 of 3"),
    html.replace('id="menuItemsStatus"', 'id="unrelatedStatus"'),
    html.replace('role="alert"', 'id="dailyMenuEmptyMessage" role="alert"'),
    html.replace(alert, (match) => `${match}<p>Menu temporarily unavailable.</p>`),
    html.slice(0, html.indexOf("</main>")),
    html.replace('role="alert"', 'role="status"'),
  ]) assert.throws(() => parsePsuMenuHtml(unsafe, expected), /neither validated items nor a recognized empty state/);
  for (const item of ['<div class="daily-menu-item">Broken item</div>',
    '<a href="nutrition-label.cfm?mid=900000001">Unexpected item</a>']) {
    assert.throws(() => parsePsuMenuHtml(html.replace("</main>", `${item}</main>`), expected),
      /empty state while containing source items/);
  }
});

test("server empty evidence requires rendered alert and counter text", async () => {
  const html = await fixture("menu-server-empty.sanitized.html");
  const expected = { sourceCampusId: "17", sourceDate: "12/5/26", sourceMeal: "Breakfast" };
  for (const tag of ["dialog", "details"]) {
    const wrapped = html.replace("<main>", `<${tag}><main>`).replace("</main>", `</main></${tag}>`);
    assert.throws(() => parsePsuMenuHtml(wrapped, expected), PsuMenuStructureError, tag);
    assert.equal(parsePsuMenuHtml(wrapped.replace(`<${tag}>`, `<${tag} open>`), expected).empty, true);
  }
  const counter = html.replace("0 of 0", '<span hidden>0 of 0</span>');
  const placeholder = "daily-menu-empty-message";
  for (const source of [
    html.replace('class="daily-menu-empty-state ', `class="${placeholder} daily-menu-empty-state `),
    html.replace("<main>", `<main class="${placeholder}">`),
    html.replace('id="menuItemsStatus"', `class="${placeholder}" id="menuItemsStatus"`),
    html.replace("<main>", '<main id="dailyMenuEmptyMessage">'),
  ]) {
    assert.throws(() => parsePsuMenuHtml(source, expected), PsuMenuStructureError);
  }
  assert.throws(() => parsePsuMenuHtml(counter, expected), PsuMenuStructureError);
  assert.throws(() => parsePsuMenuHtml(html.replace("Showing 0", "Showing<!-- -->0"), expected), PsuMenuStructureError);
});

test("server empty evidence requires one effective form value for each context field", async () => {
  const html = await fixture("menu-server-empty.sanitized.html");
  const expected = { sourceCampusId: "17", sourceDate: "12/5/26", sourceMeal: "Breakfast" };
  const foreignForm = html.replace("</main>", '<form id="otherForm"></form></main>');
  const namedControl = '<input type="hidden" name="selMeal" value="Lunch">';
  const invalid = [
    foreignForm.replace('name="selMeal"', 'form="otherForm" name="selMeal"'),
    html.replace("</form>", `${namedControl}</form>`),
    html.replace("</form>", '</form><input form="frmMenuFilters" name="selMeal" value="Lunch">'),
    html.replace('name="selMenuDate"', 'disabled name="selMenuDate"'),
    html.replace('<select name="selMeal"', '<fieldset disabled><select name="selMeal"')
      .replace('<select name="selCampus"', '</fieldset><select name="selCampus"'),
    html.replace('value="17" selected', 'value="17" selected disabled'),
    html.replace('<option value="Breakfast" selected>Breakfast</option>', '<optgroup disabled><option value="Breakfast" selected>Breakfast</option></optgroup>'),
    foreignForm.replace('id="menuSearchInput"', 'form="otherForm" id="menuSearchInput"'),
  ];
  for (const source of invalid) assert.throws(() => parsePsuMenuHtml(source, expected), PsuMenuStructureError);
  assert.equal(parsePsuMenuHtml(foreignForm.replace('id="otherForm">', `id="otherForm">${namedControl}`), expected).empty, true);
  assert.equal(parsePsuMenuHtml(html.replace('name="selMeal"', 'form="frmMenuFilters" name="selMeal"'), expected).empty, true);
});

test("links to the PSU nutrition route contradict server empty evidence across URL spellings", async () => {
  const html = await fixture("menu-server-empty.sanitized.html");
  const expected = { sourceCampusId: "17", sourceDate: "12/5/26", sourceMeal: "Breakfast" };
  const route = "/menus/user-pages/nutrition-label.cfm";
  const withLink = (href: string) => html.replace("</main>", `<a href="${href}">Item details</a></main>`);
  for (const href of [`${route}?mid=123`, `https://www.absecom.psu.edu${route}?mid=123#detail`,
    `//www.absecom.psu.edu${route}?view=short&amp;mid=123`, "../user-pages/nutrition-label.cfm?mid=123",
    "nutrition-label.cfm?mid=123&amp;view=short", "nutrition%2Dlabel.cfm?mid=123"]) {
    assert.throws(() => parsePsuMenuHtml(withLink(href), expected), /empty state while containing source items/, href);
  }
  assert.equal(parsePsuMenuHtml(withLink(`https://example.org${route}?mid=123`), expected).empty, true);
  const basedLink = withLink("user-pages/nutrition-label.cfm?mid=123").replace("<head>", '<head><base href="/menus/">');
  assert.throws(() => parsePsuMenuHtml(basedLink, expected), /empty state while containing source items/);

  const populated = await fixture("menu-east-lunch.sanitized.html");
  assert.throws(() => parsePsuMenuHtml(populated.replace('href="nutrition-label.cfm', `href="${route}`), {
    sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch",
  }), /unexpected nutrition URL/);
});

test("menu fixture changes fail closed at category, item, link, and dietary boundaries", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  const expected = {
    sourceCampusId: "11",
    sourceDate: "8/31/26",
    sourceMeal: "Lunch",
  };

  assert.throws(
    () => parsePsuMenuHtml(html.replaceAll("menu-category-section", "menu-category-changed"), expected),
    /neither validated items nor a recognized empty state/i,
  );
  assert.throws(
    () => parsePsuMenuHtml(html.replaceAll("menu-items daily-menu-item", "menu-items daily-menu-changed"), expected),
    /neither validated items nor a recognized empty state/i,
  );
  assert.throws(
    () => parsePsuMenuHtml(html.replaceAll("daily-menu-item__link", "daily-menu-item__link-changed"), expected),
    /missing its nutrition link/i,
  );
  assert.throws(
    () => parsePsuMenuHtml(html.replace("alt=\"Halal Friendly\"", "alt=\"Dietary Marker Changed\""), expected),
    /unknown PSU dietary marker/i,
  );
});

test("zero-item structural failures carry bounded counts for distinct sanitized markup changes", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  const expected = { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" };
  for (const [changed, stations, items] of [
    [html.replaceAll("menu-category-section", "menu-category-changed"), 0, 2],
    [html.replaceAll("menu-items daily-menu-item", "menu-items daily-menu-changed"), 2, 0],
  ] as const) {
    assert.throws(() => parsePsuMenuHtml(changed, expected), (error: unknown) => {
      assert.ok(error instanceof PsuMenuStructureError);
      assert.deepEqual(error.counts, { stationSections: stations, itemElements: items,
        validatedItems: 0, recognizedEmptyMarkers: 0, nutritionLinkCandidates: 2, emptyMarkerCandidates: 0 });
      return true;
    });
  }
});

test("zero-count menu failures distinguish layout clues and unmatched empty markers from a shell", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  const expected = { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" };
  const controls = html.slice(0, html.indexOf("<details"));
  const revisedLayout = html.replaceAll("menu-category-section", "new-station")
    .replaceAll("daily-menu-item", "new-item");
  for (const [body, nutritionLinkCandidates, emptyMarkerCandidates] of [
    [controls + "<main></main>", 0, 0],
    [revisedLayout, 2, 0],
    [controls + '<p class="daily-menu-empty">PRIVATE_SENTINEL_NEVER_LOG</p>', 0, 1],
    [controls + '<div data-menu-empty>PRIVATE_SENTINEL_NEVER_LOG</div>'.repeat(1001), 0, 1000],
  ] as const) {
    assert.throws(() => parsePsuMenuHtml(body, expected), (error: unknown) => {
      assert.ok(error instanceof PsuMenuStructureError);
      assert.doesNotMatch(error.message, /PRIVATE_SENTINEL_NEVER_LOG/);
      assert.deepEqual(error.counts, { stationSections: 0, itemElements: 0, validatedItems: 0,
        recognizedEmptyMarkers: 0, nutritionLinkCandidates, emptyMarkerCandidates });
      return true;
    });
  }
});

test("an early recognized empty marker accepts nested later markers but rejects contradictory items", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  const expected = { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" };
  const controls = html.slice(0, html.indexOf("<details class=\"menu-category-section\""));
  const nested = "<div data-menu-empty>".repeat(64) + "x".repeat(64 * 1024) + "</div>".repeat(64);
  const emptyHtml = `${controls}<p data-menu-empty>No menu items are available</p>${nested}`;
  assert.equal(parsePsuMenuHtml(emptyHtml, expected).empty, true);
  assert.throws(() => parsePsuMenuHtml(`${emptyHtml}<div class="daily-menu-item">Item</div>`, expected),
    /claimed an empty state while containing source items/);
});

test("name validation distinguishes missing and over-limit values without retaining unsafe text", async () => {
  const html = await fixture("menu-east-lunch.sanitized.html");
  const expected = { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" };
  const missing = parsePsuMenuHtml(html.replace("Fixture Lemon Chicken</a>", "</a>"), expected);
  assert.equal(missing.stations[0].items[0].name, null);
  assert.equal(missing.stations[0].items[0].nameIssue, "empty");

  const unsafe = "X".repeat(161);
  const overLimit = parsePsuMenuHtml(html.replace("Fixture Lemon Chicken", unsafe), expected);
  assert.equal(overLimit.stations[0].items[0].name, null);
  assert.equal(overLimit.stations[0].items[0].nameIssue, "over-limit");
  assert.doesNotMatch(JSON.stringify(overLimit), new RegExp(unsafe));

  const nutrition = await fixture("nutrition-900000001.sanitized.html");
  const missingTitle = parsePsuNutritionHtml(nutrition.replace("Fixture Lemon Chicken</h1>", "</h1>"));
  assert.equal(missingTitle.name, null);
  assert.equal(missingTitle.nameIssue, "empty");
  const overLimitTitle = parsePsuNutritionHtml(nutrition.replace("Fixture Lemon Chicken", unsafe));
  assert.equal(overLimitTitle.name, null);
  assert.equal(overLimitTitle.nameIssue, "over-limit");
  assert.doesNotMatch(JSON.stringify(overLimitTitle), new RegExp(unsafe));
});

test("pure nutrition parser preserves source precision, units, ingredients, and allergens", async () => {
  const detail = parsePsuNutritionHtml(await fixture("nutrition-900000001.sanitized.html"));

  assert.equal(detail.name, "Fixture Lemon Chicken");
  assert.equal(detail.nameIssue, null);
  assert.equal(detail.servingLabel, "1 EACH");
  assert.equal(detail.sourceQuantity, 1);
  assert.equal(detail.sourceUnit, "EACH");
  assert.equal(detail.calories, 305);
  assert.equal(detail.proteinG, 42.1);
  assert.equal(detail.additional.cholesterolMg, 226.2);
  assert.equal(detail.additional.vitaminDMcg, 0.3);
  assert.equal(detail.ingredients, "Chicken, rosemary, lemon seasoning.");
  assert.deepEqual(detail.allergens, []);
});

test("source-unavailable nutrient values remain null rather than zero", async () => {
  const detail = parsePsuNutritionHtml(await fixture("nutrition-900000003.sanitized.html"));

  assert.equal(detail.servingLabel, "1/2 BOWL");
  assert.equal(detail.sourceQuantity, null);
  assert.equal(detail.sourceUnit, "BOWL");
  assert.equal(detail.calories, null);
  assert.equal(detail.proteinG, null);
  assert.equal(detail.carbsG, null);
  assert.equal(detail.fatG, null);
  assert.equal(detail.additional.sodiumMg, 610.5);
  assert.deepEqual(detail.allergens, ["dairy", "soy", "wheat-gluten"]);
});

test("an explicit PSU unavailable-nutrition page preserves null source fields", async () => {
  const parsed = parsePsuNutritionHtml(await fixture("nutrition-unavailable.sanitized.html"));
  assert.equal(parsed.name, null);
  assert.equal(parsed.nameIssue, "empty");
  assert.equal(parsed.servingLabel, null);
  assert.equal(parsed.sourceQuantity, null);
  assert.equal(parsed.sourceUnit, null);
  assert.equal(parsed.calories, null);
  assert.equal(parsed.proteinG, null);
  assert.equal(parsed.ingredients, null);
  assert.deepEqual(parsed.allergens, []);
});

test("nutrition parser fails closed when a required fact label disappears", async () => {
  const changed = (await fixture("nutrition-900000001.sanitized.html"))
    .replace("<div class=\"fact-name\">Protein</div>", "<div class=\"fact-name\">Protein Changed</div>");
  assert.throws(() => parsePsuNutritionHtml(changed), /missing the Protein field/i);
});

test("every committed PSU HTML fixture is explicitly sanitized and deterministic", async () => {
  const names = (await readdir(fixtureDirectory)).filter((name) => name.endsWith(".html"));
  assert.ok(names.length >= 7);
  for (const name of names) {
    const html = await fixture(name);
    assert.match(html, /SANITIZED DETERMINISTIC/);
    assert.doesNotMatch(html, /<(?:script|style)\b/i);
    assert.doesNotMatch(html, /mailto:|@psu\.edu/i);
  }
});

function fixture(name: string): Promise<string> {
  return readFile(path.join(fixtureDirectory, name), "utf8");
}

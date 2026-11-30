import assert from "node:assert/strict";
import test from "node:test";
import { buildPsuMenuFailureFixture, isPsuFailureFixtureAuthorized } from "../infrastructure/psu/menu-failure-fixture.ts";
import { parsePsuMenuHtml, PsuMenuStructureError } from "../infrastructure/psu/menu-parser.ts";

const context = { sourceCampusId: "17", sourceDate: "11/29/26", sourceMeal: "Breakfast" };
const controls = '<select name="selCampus"><option selected value="17"></option></select>'
  + '<select name="selMenuDate"><option selected value="11/29/26"></option></select>'
  + '<select name="selMeal"><option selected value="Breakfast"></option></select>';

function failureCounts(html: string): PsuMenuStructureError["counts"] {
  try {
    parsePsuMenuHtml(html, context);
  } catch (error) {
    if (error instanceof PsuMenuStructureError) return error.counts;
    throw error;
  }
  assert.fail("Expected a typed structure failure");
}

test("fixture capture is off by default and scoped to the authorized date, pin and ordinary primary first attempt", () => {
  const sha = "a".repeat(40);
  const env = { GITHUB_RUN_ID: "12345", GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: "1",
    LIONLOG_REFRESH_MODE: "automatic", LIONLOG_REFRESH_OPPORTUNITY: "primary",
    LIONLOG_PSU_FAILURE_FIXTURE_SLOT: "2026-11-29:" + sha };
  assert.equal(isPsuFailureFixtureAuthorized("2026-11-29", env), true);
  assert.equal(isPsuFailureFixtureAuthorized("2026-11-30", env), false);
  for (const [key, value] of [
    ["LIONLOG_PSU_FAILURE_FIXTURE_SLOT", ""], ["LIONLOG_PSU_FAILURE_FIXTURE_SLOT", "*"],
    ["GITHUB_SHA", "b".repeat(40)], ["GITHUB_RUN_ID", "0"], ["GITHUB_RUN_ATTEMPT", "2"],
    ["LIONLOG_REFRESH_MODE", "manual"], ["LIONLOG_REFRESH_OPPORTUNITY", "recovery"],
  ]) {
    assert.equal(isPsuFailureFixtureAuthorized("2026-11-29", { ...env, [key]: value }), false);
  }
});

test("synthetic fixture preserves useful structure and reproduces all six counts without retained literals", () => {
  const raw = controls + '<main id="PRIVATE_ID" class="PRIVATE_CLASS"><section class="PRIVATE_CLASS other-source-class">'
    + '<h2>PRIVATE_NARRATIVE</h2><p class="daily-menu-empty" data-menu-empty="PRIVATE_ATTRIBUTE">PRIVATE_EMAIL@example.invalid</p>'
    + '<a href="nutrition-label.cfm?mid=12345678" onclick="PRIVATE_HANDLER">PRIVATE_ITEM</a>'
    + '<a href="https://private.example.invalid/path?token=SECRET">PRIVATE_ANCHOR</a>'
    + '<style>PRIVATE_STYLE</style><script>PRIVATE_SCRIPT</script><iframe src="PRIVATE_FRAME"></iframe>'
    + '<!--PRIVATE_COMMENT--></section></main>';
  const counts = failureCounts(raw);
  assert.deepEqual(counts, { stationSections: 0, itemElements: 0, validatedItems: 0, recognizedEmptyMarkers: 0,
    nutritionLinkCandidates: 1, emptyMarkerCandidates: 1 });
  const projected = buildPsuMenuFailureFixture(raw, context, counts);
  assert.ok(projected);
  assert.equal(buildPsuMenuFailureFixture(raw, context, counts), projected);
  assert.match(projected, /<main class="fixture-class-1"><section class="fixture-class-1 fixture-class-2">/);
  assert.match(projected, /<h2>fixture text<\/h2>/);
  assert.doesNotMatch(projected, /PRIVATE|SECRET|12345678|https:|onclick|<script|<iframe|<style/);
  assert.deepEqual(failureCounts(projected), counts);
});

test("capture omits unrepeatable or over-limit shapes and rejects unsafe query context", () => {
  const emptyShell = controls + "<main></main>";
  const counts = failureCounts(emptyShell);
  assert.ok(buildPsuMenuFailureFixture(emptyShell, context, counts));
  assert.equal(buildPsuMenuFailureFixture(emptyShell, context, { ...counts, nutritionLinkCandidates: 1 }), null);
  assert.equal(buildPsuMenuFailureFixture(emptyShell, { ...context, sourceDate: 'x"><script>' }, counts), null);
  assert.equal(buildPsuMenuFailureFixture(emptyShell + " ".repeat(1_048_577), context, counts), null);
  assert.equal(buildPsuMenuFailureFixture(controls + "<div></div>".repeat(4_100), context, counts), null);
  assert.equal(buildPsuMenuFailureFixture(controls + '<div class="ordinary"></div>'.repeat(1_000), context, counts), null);
  assert.equal(buildPsuMenuFailureFixture(controls + "<div>".repeat(80) + "</div>".repeat(80), context, counts), null);
  const removed = controls + '<svg data-menu-empty>PRIVATE</svg>';
  assert.equal(buildPsuMenuFailureFixture(removed, context, failureCounts(removed)), null);
});

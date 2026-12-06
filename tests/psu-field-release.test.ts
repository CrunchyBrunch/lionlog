import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parsePsuMealOptionsHtml } from "../infrastructure/psu/menu-parser.ts";
import {
  buildReleaseQueries,
  derivePsuReleaseRequestBudget,
  PSU_RELEASE_HALL_IDS,
  PSU_RELEASE_MAXIMUM_REQUESTS,
  PSU_RELEASE_MAXIMUM_UNIQUE_NUTRITION_OBSERVATIONS,
  validatePsuReleaseReport,
} from "../infrastructure/psu/release-plan.ts";
import { assertTrustedReleaseIngestionEnvironment } from "../infrastructure/psu/trusted-release-guard.ts";

const fixturePath = path.resolve("tests/fixtures/psu/menu-east-lunch.sanitized.html");
const authorizedEnvironment = {
  LIONLOG_ALLOW_PSU_NETWORK: "I_UNDERSTAND_THIS_CONTACTS_PSU",
  LIONLOG_RELEASE_CONFIRMATION: "PREPARE_LIVE_PAGES_FIELD_RELEASE",
  CI: "true",
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REPOSITORY: "CrunchyBrunch/lionlog",
  GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: "CrunchyBrunch/lionlog/.github/workflows/build-live-menu-artifact.yml@refs/heads/main",
  GITHUB_SHA: "a".repeat(40),
  EXPECTED_SOURCE_SHA: "a".repeat(40),
  GITHUB_RUN_ATTEMPT: "1",
  EXPECTED_RUN_ATTEMPT: "1",
} as const;

test("producer entry point logs bounded query diagnostics and still rejects sanitized structural failures", () => {
  for (const [shape, stationSections, itemElements, emptyMarkerCandidates] of [
    ["category", 0, 1, 0], ["item", 1, 0, 0], ["empty-marker", 0, 0, 1],
  ] as const) {
    const result = spawnSync(process.execPath, ["--experimental-strip-types",
      "--import=./tests/fixtures/psu/producer-fetch-fixture.mjs", "scripts/prepare-live-field-release.ts",
      "--date=2026-11-08", "--cache-dir=work/offline-diagnostic-cache", "--report=work/offline-diagnostic-report.json"],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, ...authorizedEnvironment,
      LIONLOG_TEST_SHAPE: shape } });
    assert.equal(result.status, 1);
    const rendered = result.stdout + result.stderr;
    assert.doesNotMatch(rendered, /PRIVATE_SENTINEL_NEVER_LOG/);
    assert.match(rendered, /neither validated items nor a recognized empty state/);
    const line = result.stderr.split(/\r?\n/).find((entry) => entry.startsWith('{"event":"lionlog.psu-menu-structure.v1"'));
    assert.ok(line);
    assert.deepEqual(JSON.parse(line), { event: "lionlog.psu-menu-structure.v1",
      serviceDate: "2026-11-08", campus: "11", meal: "Lunch", queryOrdinal: 1,
      stationSections, itemElements, validatedItems: 0, recognizedEmptyMarkers: 0,
      nutritionLinkCandidates: 0, emptyMarkerCandidates });
  }
});

test("producer retains the structure diagnostic when a matching saved snapshot is corrupt", async () => {
  const testDirectory = path.resolve("work/offline-structure-tests");
  await mkdir(testDirectory, { recursive: true });
  for (const corrupt of [false, true]) {
    const root = await mkdtemp(path.join(testDirectory, "lionlog-offline-structure-"));
    try {
      const cacheDirectory = path.join(root, "cache");
      if (corrupt) {
        const key = createHash("sha256").update(["2026-11-08", "psu:campus:13", "dinner"].join("\x1f"))
          .digest("hex");
        const directory = path.join(cacheDirectory, "lionlog.psu-menu.v2");
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, `${key}.json`), "ECHO_KEY", "utf8");
      }
      const reportPath = path.join(root, "report.json");
      const accountingPath = path.join(root, "accounting.json");
      const productionRef = "refs/heads/production/daily-menus";
      const result = spawnSync(process.execPath, ["--experimental-strip-types",
        "--import=" + new URL("./fixtures/psu/producer-fetch-fixture.mjs", import.meta.url).href,
        path.resolve("scripts/prepare-live-field-release.ts"),
        "--date=2026-11-08", `--cache-dir=${cacheDirectory}`, `--report=${reportPath}`],
      { cwd: root, encoding: "utf8", env: { ...process.env, ...authorizedEnvironment,
        LIONLOG_TEST_SHAPE: "fallback", GITHUB_REF: productionRef,
        GITHUB_WORKFLOW_REF: `CrunchyBrunch/lionlog/.github/workflows/build-live-menu-artifact.yml@${productionRef}`,
        GITHUB_RUN_ID: "123", LIONLOG_REFRESH_MODE: "automatic", LIONLOG_REFRESH_OPPORTUNITY: corrupt ? "primary" : "recovery",
        LIONLOG_PSU_FAILURE_FIXTURE_SLOT: "2026-11-08:" + "a".repeat(40),
        LIONLOG_REFRESH_ACTIVATION: "ENABLE_AUTOMATIC_LIONLOG_REFRESH",
        LIONLOG_REFRESH_SOURCE_AUTHORIZATION: "I_APPROVE_AUTOMATIC_PSU_REQUESTS",
        LIONLOG_PRODUCTION_REF: productionRef, LIONLOG_PRODUCTION_SHA: "a".repeat(40),
        LIONLOG_REMAINING_REQUESTS: "22", LIONLOG_REFRESH_ACCOUNTING_PATH: accountingPath } });
      assert.equal(result.status, 1);
      const rendered = result.stdout + result.stderr;
      assert.doesNotMatch(rendered, /ECHO_KEY|PRIVATE_SENTINEL_NEVER_LOG/);
      assert.match(result.stderr, /neither validated items nor a recognized empty state/);
      assert.equal(result.stderr.includes("Saved snapshot validation also failed."), corrupt);
      const events = result.stderr.split(/\r?\n/).filter((line) =>
        line.startsWith('{"event":"lionlog.psu-menu-structure.v1"')).map((line) => JSON.parse(line));
      assert.deepEqual(events, [{ event: "lionlog.psu-menu-structure.v1", serviceDate: "2026-11-08",
        campus: "13", meal: "Dinner", queryOrdinal: 2, stationSections: 1, itemElements: 1,
        validatedItems: 0, recognizedEmptyMarkers: 0, nutritionLinkCandidates: 0,
        emptyMarkerCandidates: 0 }]);
      const progress = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line)).at(-1);
      assert.equal(progress.phase, "failed");
      assert.equal(progress.completedQueries, 1);
      assert.deepEqual(progress.upstream, { requestCount: 7, mealOptionRequests: 5, menuRequests: 2,
        nutritionRequests: 0, retryRequests: 0 });
      const accounting = JSON.parse(await readFile(accountingPath, "utf8"));
      assert.equal(accounting.upstreamAttempts, 7);
      assert.equal(accounting.outcome, "structural-failure");
      assert.equal(existsSync(reportPath), false);
      const failureFixturePath = path.join(root, "work/psu-failure-fixture/menu.sanitized.html");
      assert.equal(existsSync(failureFixturePath), corrupt);
      if (corrupt) {
        const fixture = await readFile(failureFixturePath, "utf8");
        assert.match(fixture, /SANITIZED SYNTHETIC FAILURE FIXTURE/);
        assert.doesNotMatch(fixture, /PRIVATE_SENTINEL_NEVER_LOG|ECHO_KEY/);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("trusted release guard requires the exact workflow, repository, ref, event, and confirmation", () => {
  assert.doesNotThrow(() => assertTrustedReleaseIngestionEnvironment(authorizedEnvironment));
  for (const [key, value] of [
    ["GITHUB_EVENT_NAME", "pull_request"],
    ["GITHUB_REPOSITORY", "fork/lionlog"],
    ["GITHUB_REF", "refs/heads/untrusted"],
    ["LIONLOG_RELEASE_CONFIRMATION", "yes"],
    ["GITHUB_ACTIONS", "false"],
    ["EXPECTED_SOURCE_SHA", "b".repeat(40)],
    ["GITHUB_RUN_ATTEMPT", "2"],
  ] as const) {
    assert.throws(() => assertTrustedReleaseIngestionEnvironment({ ...authorizedEnvironment, [key]: value }));
  }
});

test("a server-empty breakfast and the populated meals export together with zero omissions", async () => {
  const testDirectory = path.resolve("work/offline-structure-tests");
  await mkdir(testDirectory, { recursive: true });
  const root = await mkdtemp(path.join(testDirectory, "lionlog-offline-empty-"));
  try {
    const cache = path.join(root, "cache");
    const reportPath = path.join(root, "report.json");
    const output = path.join(root, "site");
    const producer = spawnSync(process.execPath, ["--experimental-strip-types",
      "--import=" + new URL("./fixtures/psu/producer-verified-empty-fixture.mjs", import.meta.url).href,
      path.resolve("scripts/prepare-live-field-release.ts"), "--date=2026-12-05", `--cache-dir=${cache}`, `--report=${reportPath}`],
    { cwd: root, encoding: "utf8", env: { ...process.env, ...authorizedEnvironment, LIONLOG_REFRESH_MODE: "manual" } });
    assert.equal(producer.status, 0, producer.stderr);
    const report = validatePsuReleaseReport(JSON.parse(await readFile(reportPath, "utf8")));
    assert.equal(report.queries.length, 7);
    assert.equal(report.itemCount, 12);
    assert.deepEqual(report.omissions, { "invalid-name": 0 });
    const empty = report.queries.filter(query => query.recognizedEmpty);
    assert.equal(empty.length, 1);
    assert.deepEqual([empty[0].hallId, empty[0].mealPeriodId, empty[0].itemCount, empty[0].omissions["invalid-name"]],
      ["psu:campus:17", "breakfast", 0, 0]);
    const exported = spawnSync(process.execPath, ["--experimental-strip-types", path.resolve("scripts/export-psu-static.ts"),
      `--cache-dir=${cache}`, `--output-dir=${output}`, `--release-report=${reportPath}`], { cwd: root, encoding: "utf8" });
    assert.equal(exported.status, 0, exported.stderr);
    const catalog = JSON.parse(await readFile(path.join(output, "menu-data/v2/catalog.json"), "utf8"));
    assert.equal(catalog.parserVersion, "psu-html.v3");
    assert.equal(catalog.publication.recognizedEmptySnapshotCount, 1);
    assert.equal(catalog.snapshots.length, 7);
    assert.deepEqual(catalog.publication.omissions, { "invalid-name": 0 });

    const exportCache = (...args: string[]) => spawnSync(process.execPath,
      ["--experimental-strip-types", path.resolve("scripts/export-psu-static.ts"),
        `--cache-dir=${cache}`, `--output-dir=${output}`, ...args], { cwd: root, encoding: "utf8" });
    const menuDir = path.join(cache, "lionlog.psu-menu.v2");
    const menuFiles = await readdir(menuDir);
    for (const [index, file] of menuFiles.entries()) {
      const snapshotPath = path.join(menuDir, file);
      const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
      assert.equal(snapshot.parserVersion, "psu-html.v3");
      await writeFile(snapshotPath, JSON.stringify({ ...snapshot, parserVersion: "psu-html.v2" }));
      if (index === 0) {
        const mixed = exportCache();
        assert.equal(mixed.status, 1);
        assert.match(mixed.stderr, /one menu parser version/);
      }
    }
    const oldRelease = exportCache(`--release-report=${reportPath}`);
    assert.equal(oldRelease.status, 1);
    assert.match(oldRelease.stderr, /current menu parser version/);
    const historical = exportCache();
    assert.equal(historical.status, 0, historical.stderr);
    const oldCatalog = JSON.parse(await readFile(path.join(output, "menu-data/v2/catalog.json"), "utf8"));
    assert.equal(oldCatalog.parserVersion, "psu-html.v2");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("automatic producer guard is inactive unless the exact approved production source is configured", () => {
  const automatic = {
    ...authorizedEnvironment,
    LIONLOG_REFRESH_MODE: "automatic",
    GITHUB_REF: "refs/heads/lionlog-production",
    GITHUB_WORKFLOW_REF: "CrunchyBrunch/lionlog/.github/workflows/build-live-menu-artifact.yml@refs/heads/lionlog-production",
    LIONLOG_REFRESH_ACTIVATION: "ENABLE_AUTOMATIC_LIONLOG_REFRESH",
    LIONLOG_REFRESH_SOURCE_AUTHORIZATION: "I_APPROVE_AUTOMATIC_PSU_REQUESTS",
    LIONLOG_PRODUCTION_REF: "refs/heads/lionlog-production",
    LIONLOG_PRODUCTION_SHA: "a".repeat(40),
    LIONLOG_REMAINING_REQUESTS: "1",
  };
  assert.doesNotThrow(() => assertTrustedReleaseIngestionEnvironment(automatic));
  for (const changed of [
    { LIONLOG_REFRESH_ACTIVATION: "" },
    { LIONLOG_REFRESH_SOURCE_AUTHORIZATION: "" },
    { LIONLOG_PRODUCTION_SHA: "b".repeat(40) },
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_WORKFLOW_REF: authorizedEnvironment.GITHUB_WORKFLOW_REF },
    { GITHUB_REF: "refs/heads/main" },
    { LIONLOG_REMAINING_REQUESTS: "0" },
    { GITHUB_RUN_ATTEMPT: "2" },
  ]) assert.throws(() => assertTrustedReleaseIngestionEnvironment({ ...automatic, ...changed }));
  assert.doesNotThrow(() => assertTrustedReleaseIngestionEnvironment(authorizedEnvironment));
});

test("source-driven meal option parser validates context and rejects unknown expansion", async () => {
  const html = await readFile(fixturePath, "utf8");
  assert.deepEqual(parsePsuMealOptionsHtml(html, {
    sourceCampusId: "11",
    sourceDate: "8/31/26",
  }), [{ mealPeriodId: "lunch", sourceValue: "Lunch" }]);
  assert.throws(
    () => parsePsuMealOptionsHtml(html.replace('value="Lunch"', 'value="Brunch"'), {
      sourceCampusId: "11",
      sourceDate: "8/31/26",
    }),
    /Unknown PSU meal option/,
  );
});

test("release planning covers the exact five halls and only source-verified meals", () => {
  const meals = new Map(PSU_RELEASE_HALL_IDS.map((hallId) => [hallId, [
    { mealPeriodId: "breakfast", sourceValue: "Breakfast" },
    { mealPeriodId: "dinner", sourceValue: "Dinner" },
  ]] as const));
  const queries = buildReleaseQueries("2026-09-01", meals);
  assert.equal(queries.length, 10);
  assert.deepEqual([...new Set(queries.map((query) => query.hallId))], [...PSU_RELEASE_HALL_IDS]);
  assert.throws(() => buildReleaseQueries("2026-09-01", new Map()), /No source meal options/);
  assert.throws(() => buildReleaseQueries("2026-02-30", meals), /Invalid ISO service date/);
});

test("release request budget is derived from the workflow window and paced request envelope", () => {
  const budget = derivePsuReleaseRequestBudget({
    workflowTimeoutMs: 45 * 60_000,
    nonIngestionReserveMs: 10 * 60_000,
    minimumIntervalMs: 1_000,
    maximumJitterMs: 250,
    hallDiscoveryRequests: 5,
    maximumMenuQueries: 20,
    maximumAttemptsPerOperation: 3,
  });
  assert.deepEqual(budget, {
    ingestionWindowMs: 35 * 60_000,
    maximumPacedRequestIntervalMs: 1_250,
    maximumUpstreamAttempts: 1_680,
    maximumUniqueNutritionObservations: 1_655,
    maximumAttemptsPerOperation: 3,
  });
  assert.equal(PSU_RELEASE_MAXIMUM_REQUESTS, 1_680);
  assert.equal(PSU_RELEASE_MAXIMUM_UNIQUE_NUTRITION_OBSERVATIONS, 1_655);
  assert.throws(() => derivePsuReleaseRequestBudget({
    workflowTimeoutMs: 60_000,
    nonIngestionReserveMs: 60_000,
    minimumIntervalMs: 1_000,
    maximumJitterMs: 0,
    hallDiscoveryRequests: 5,
    maximumMenuQueries: 20,
    maximumAttemptsPerOperation: 3,
  }), /no bounded ingestion window/i);
});

test("release report rejects incomplete coverage, inconsistent counts, and excess scope", () => {
  const queries = PSU_RELEASE_HALL_IDS.map((hallId, index) => ({
    serviceDate: "2026-09-01",
    hallId,
    mealPeriodId: "lunch",
    sourceMeal: "Lunch",
    recognizedEmpty: index === 0,
    itemCount: index === 0 ? 0 : 1,
    coverage: "complete",
    sourceObservationCount: index === 0 ? 0 : 1,
    publishedObservationCount: index === 0 ? 0 : 1,
    omissions: { "invalid-name": 0 },
    snapshotId: `psu:snapshot:v2:${String(index).padStart(64, "0")}`,
    retrievedAt: "2026-09-01T16:00:00.000Z",
  }));
  const report = {
    reportVersion: "lionlog.psu-field-release-report.v2",
    serviceDate: "2026-09-01",
    commitSha: "a".repeat(40),
    startedAt: "2026-09-01T15:00:00.000Z",
    completedAt: "2026-09-01T16:00:00.000Z",
    hallIds: [...PSU_RELEASE_HALL_IDS],
    queryCount: 5,
    itemCount: 4,
    coverage: "complete",
    sourceObservationCount: 4,
    publishedObservationCount: 4,
    omissions: { "invalid-name": 0 },
    requestCount: 10,
    nutritionRequests: 4,
    nutritionCacheHits: 1,
    queries,
  };
  assert.equal(validatePsuReleaseReport(report).queryCount, 5);
  assert.throws(() => validatePsuReleaseReport({ ...report, queryCount: 4 }), /query count is inconsistent/i);
  assert.throws(() => validatePsuReleaseReport({ ...report, hallIds: report.hallIds.slice(1) }), /Invalid PSU release report/i);
});

test("release report enforces per-query, one-percent, absolute, all-lost, and metadata consistency", () => {
  const base = releaseReportFixture();
  const partialQueries = base.queries.map((query, index) => index < 2 ? {
    ...query,
    recognizedEmpty: false,
    coverage: "partial" as const,
    sourceObservationCount: index === 0 ? 50 : 50,
    publishedObservationCount: 49,
    itemCount: 49,
    omissions: { "invalid-name": 1 },
  } : query);
  const underOnePercent = {
    ...base,
    coverage: "partial" as const,
    sourceObservationCount: 103,
    publishedObservationCount: 101,
    itemCount: 101,
    omissions: { "invalid-name": 2 },
    queries: partialQueries,
  };
  assert.throws(() => validatePsuReleaseReport(underOnePercent), /omission threshold/i);

  const permittedQueries = partialQueries.map((query, index) => index === 0
    ? { ...query, sourceObservationCount: 100, publishedObservationCount: 99, itemCount: 99 }
    : index === 1
      ? { ...query, sourceObservationCount: 97, publishedObservationCount: 96, itemCount: 96 }
      : query);
  const permitted = {
    ...underOnePercent,
    sourceObservationCount: 200,
    publishedObservationCount: 198,
    itemCount: 198,
    queries: permittedQueries,
  };
  assert.equal(validatePsuReleaseReport(permitted).omissions["invalid-name"], 2);
  assert.throws(() => validatePsuReleaseReport({ ...permitted, omissions: { "invalid-name": 6 } }), /Invalid PSU release report/);
  assert.throws(() => validatePsuReleaseReport({
    ...permitted,
    queries: permitted.queries.map((query, index) => index === 0
      ? { ...query, sourceObservationCount: 101, publishedObservationCount: 99, omissions: { "invalid-name": 2 } }
      : query),
  }), /Invalid PSU release report/);
  assert.throws(() => validatePsuReleaseReport({
    ...permitted,
    queries: permitted.queries.map((query, index) => index === 0
      ? { ...query, publishedObservationCount: 0, itemCount: 0, sourceObservationCount: 1, omissions: { "invalid-name": 1 } }
      : query),
  }), /Invalid PSU release report/);
  assert.throws(() => validatePsuReleaseReport({ ...permitted, coverage: "complete" }), /coverage status/i);
});

test("V2 field-release reports permit only exact one-percent omissions across usable queries", () => {
  const base = releaseReportFixture();
  const candidate = (source: number, omitted: number) => ({
    ...base,
    standingPolicy: "BOUNDED_INVALID_NAME_V2",
    queryCount: 10, itemCount: source - omitted, coverage: "partial",
    sourceObservationCount: source, publishedObservationCount: source - omitted,
    omissions: { "invalid-name": omitted },
    queries: base.queries.flatMap(query => [query, { ...query, mealPeriodId: "breakfast", sourceMeal: "Breakfast" }])
      .map((query, index) => {
        const observed = Math.floor(source / 10) + (index < source % 10 ? 1 : 0);
        const lost = index < omitted ? 1 : 0;
        return { ...query, recognizedEmpty: false, coverage: lost ? "partial" : "complete", itemCount: observed - lost,
          sourceObservationCount: observed, publishedObservationCount: observed - lost,
          omissions: { "invalid-name": lost }, snapshotId: "psu:snapshot:v2:" + String(index).padStart(64, "0") };
      }),
  });
  assert.equal(validatePsuReleaseReport(candidate(878, 8)).omissions["invalid-name"], 8);
  assert.equal(validatePsuReleaseReport(candidate(800, 8)).omissions["invalid-name"], 8);
  assert.throws(() => validatePsuReleaseReport(candidate(878, 9)), /omission threshold/);
  assert.throws(() => validatePsuReleaseReport({ ...candidate(878, 8), standingPolicy: undefined }), /omission threshold/);
  const report = candidate(878, 8);
  assert.throws(() => validatePsuReleaseReport({ ...report, queries: report.queries.slice(1) }), /query count/);
  assert.throws(() => validatePsuReleaseReport({ ...report,
    queries: report.queries.map((query, index) => index === 0 ? { ...query, recognizedEmpty: true } : query),
  }), /empty status/);
});

test("live release workflow is manual-only and has no deployment privilege or step", async () => {
  const workflow = await readFile(path.resolve(".github/workflows/build-live-menu-artifact.yml"), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*schedule:/m);
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(workflow, /feature\/live-pages-field-release-alpha-4/);
  assert.match(workflow, /expected_source_sha/);
  assert.match(workflow, /expected_run_attempt/);
  assert.doesNotMatch(workflow, /pages:\s*write|id-token:\s*write|deploy-pages/);
  assert.match(workflow, /prepare:psu-field-release/);
  assert.doesNotMatch(workflow, /pull_request:|push:/);
  assert.match(workflow, /actions\/cache\/restore@caa296126883cff596d87d8935842f9db880ef25/);
  assert.match(workflow, /actions\/cache\/save@caa296126883cff596d87d8935842f9db880ef25/);
  assert.match(workflow, /restore-keys:[\s\S]*lionlog-psu-nutrition-v2-psu-html-v2-/);
  assert.match(workflow, /continue-on-error: true/);
  assert.match(workflow, /create-publication-bundle\.ts/);
  assert.match(workflow, /create-candidate-receipt\.ts/);
  assert.match(workflow, /retention-days: 90/);
  assert.match(workflow, /hashFiles\('work\/psu-field-release-cache\/lionlog\.psu-nutrition\.v2\/\*\.json'\) != ''/);
  const ingestion = workflow.indexOf("id: ingestion");
  const cacheValidation = workflow.indexOf("id: nutrition-cache-validation");
  const cacheSave = workflow.indexOf("actions/cache/save@");
  const failureGate = workflow.indexOf("Fail closed before publication when ingestion failed");
  const exportStep = workflow.indexOf("Export the exact validated release set");
  assert.ok(ingestion < cacheValidation && cacheValidation < cacheSave && cacheSave < failureGate && failureGate < exportStep);
});

function releaseReportFixture() {
  const queries = PSU_RELEASE_HALL_IDS.map((hallId, index) => ({
    serviceDate: "2026-09-01",
    hallId,
    mealPeriodId: "lunch",
    sourceMeal: "Lunch",
    recognizedEmpty: false,
    itemCount: 1,
    coverage: "complete" as const,
    sourceObservationCount: 1,
    publishedObservationCount: 1,
    omissions: { "invalid-name": 0 },
    snapshotId: `psu:snapshot:v2:${String(index).padStart(64, "0")}`,
    retrievedAt: "2026-09-01T16:00:00.000Z",
  }));
  return {
    reportVersion: "lionlog.psu-field-release-report.v2" as const,
    serviceDate: "2026-09-01",
    commitSha: "a".repeat(40),
    startedAt: "2026-09-01T15:00:00.000Z",
    completedAt: "2026-09-01T16:00:00.000Z",
    hallIds: [...PSU_RELEASE_HALL_IDS],
    queryCount: 5,
    itemCount: 5,
    coverage: "complete" as const,
    sourceObservationCount: 5,
    publishedObservationCount: 5,
    omissions: { "invalid-name": 0 },
    requestCount: 10,
    nutritionRequests: 5,
    nutritionCacheHits: 0,
    queries,
  };
}

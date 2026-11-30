import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { MenuQuery } from "../domain/dining.ts";
import { PsuIngestionPipeline } from "../infrastructure/psu/ingestion-pipeline.ts";
import { PsuMenuProvider } from "../infrastructure/psu/psu-menu-provider.ts";
import { PsuHttpRetriever } from "../infrastructure/psu/retriever.ts";
import {
  buildPsuSnapshot,
  validatePsuSnapshot,
} from "../infrastructure/psu/snapshot-schema.ts";
import {
  MemoryPsuSnapshotStore,
  type PsuSnapshotStore,
} from "../infrastructure/psu/snapshot-store.ts";
import { parsePsuNutritionHtml } from "../infrastructure/psu/nutrition-parser.ts";
import { PsuMenuStructureError } from "../infrastructure/psu/menu-parser.ts";

const fixtureDirectory = path.resolve("tests/fixtures/psu");
const now = new Date("2026-08-31T16:00:00.000Z");
const eastLunchQuery: MenuQuery = {
  serviceDate: "2026-08-31",
  hallId: "psu:campus:11",
  mealPeriodId: "lunch",
  venueIds: [],
};

test("two representative hall/meal fixtures produce validated live snapshots", async () => {
  const east = await runFixtureIngestion(eastLunchQuery, fixtureFetch());
  assert.equal(east.state, "live");
  if (east.state !== "live") return;
  assert.equal(east.report.stationCount, 2);
  assert.equal(east.report.itemCount, 2);
  assert.equal(east.snapshot.query.sourceMeal, "Lunch");

  const pollock = await runFixtureIngestion({
    serviceDate: "2026-08-31",
    hallId: "psu:campus:14",
    mealPeriodId: "dinner",
    venueIds: [],
  }, fixtureFetch());
  assert.equal(pollock.state, "live");
  if (pollock.state !== "live") return;
  const item = pollock.snapshot.stations[0].items[0];
  assert.equal(item.serving.label, "1/2 BOWL");
  assert.equal(item.serving.quantity, null);
  assert.equal(item.serving.unit, "BOWL");
  assert.equal(item.nutrition.calories, null);
  assert.equal(item.nutrition.additional.sodiumMg, 610.5);
  assert.equal(item.ingredients, "Vegetables, broth, herbs.");
  assert.deepEqual(item.allergens, ["dairy", "soy", "wheat-gluten"]);
});

test("failure fixture runs at most once before fallback and cannot replace the original failure", async () => {
  const order: string[] = [];
  const html = await fixture("menu-east-lunch.sanitized.html");
  const controls = html.slice(0, html.indexOf("<details"));
  const retriever = new PsuHttpRetriever({
    fetchImpl: async (input) => {
      order.push("menu");
      return htmlResponse(controls + "<main>PRIVATE_SOURCE_TEXT</main>", String(input));
    },
    minimumIntervalMs: 0,
    jitterMs: 0,
  });
  const store = new MemoryPsuSnapshotStore();
  store.readMenu = async () => { order.push("fallback"); return null; };
  const pipeline = new PsuIngestionPipeline(retriever, store, {
    retainMenuFailureFixture: async (fixture) => {
      order.push("fixture");
      assert.doesNotMatch(fixture, /PRIVATE_SOURCE_TEXT/);
      throw new Error("PRIVATE_WRITER_ERROR");
    },
  });
  for (let i = 0; i < 2; i++) {
    const result = await pipeline.run(eastLunchQuery);
    assert.equal(result.state, "unavailable");
    assert.ok(result.error instanceof PsuMenuStructureError);
    assert.doesNotMatch(result.error.message, /PRIVATE/);
  }
  assert.deepEqual(order, ["menu", "fixture", "fallback", "menu", "fallback"]);
  assert.equal(retriever.requestCount, 2);
  assert.equal(pipeline.telemetry.completedQueries, 0);
});

test("a repeated ingestion reuses cached nutrition while refreshing the menu", async () => {
  const calls = { menu: 0, nutrition: 0 };
  const store = new MemoryPsuSnapshotStore();
  const retriever = new PsuHttpRetriever({
    fetchImpl: fixtureFetch(calls),
    minimumIntervalMs: 0,
    jitterMs: 0,
    maximumAttempts: 2,
    sleep: () => Promise.resolve(),
    now: () => now.getTime(),
  });
  const pipeline = new PsuIngestionPipeline(retriever, store, { now: () => now });

  const first = await pipeline.run(eastLunchQuery);
  const second = await pipeline.run(eastLunchQuery);
  assert.equal(first.state, "live");
  assert.equal(second.state, "live");
  if (first.state !== "live" || second.state !== "live") return;
  assert.equal(first.report.nutritionRequests, 2);
  assert.equal(first.report.nutritionCacheHits, 0);
  assert.equal(second.report.nutritionRequests, 0);
  assert.equal(second.report.nutritionCacheHits, 2);
  assert.deepEqual(calls, { menu: 2, nutrition: 2 });
  assert.equal(retriever.requestCount, 4);
  assert.equal(pipeline.telemetry.uniqueNutritionObservations, 2);
  assert.equal(pipeline.telemetry.nutritionCacheHits, 2);
});

test("duplicate source handles within one menu use one nutrition request", async () => {
  const calls = { menu: 0, nutrition: 0 };
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/daily-menu.cfm")) {
      calls.menu += 1;
      const html = (await fixture("menu-east-lunch.sanitized.html"))
        .replaceAll("900000002", "900000001")
        .replaceAll("Fixture Brown Rice", "Fixture Lemon Chicken");
      return htmlResponse(html, url.href);
    }
    calls.nutrition += 1;
    return htmlResponse(await fixture("nutrition-900000001.sanitized.html"), url.href);
  };
  const result = await runFixtureIngestion(eastLunchQuery, fetchImpl);
  assert.equal(result.state, "live");
  if (result.state !== "live") return;
  assert.equal(result.report.sourceObservationCount, 2);
  assert.equal(result.report.nutritionRequests, 1);
  assert.deepEqual(calls, { menu: 1, nutrition: 1 });
});

test("PsuMenuProvider maps live, cached, stale, and unavailable states without sample fallback", async () => {
  const store = new MemoryPsuSnapshotStore();
  const result = await pipelineFor(fixtureFetch(), store).run(eastLunchQuery);
  assert.equal(result.state, "live");
  if (result.state !== "live") return;

  const liveProvider = new PsuMenuProvider(store, {
    activeSnapshot: { state: "live", snapshot: result.snapshot },
    now: () => now,
  });
  const live = await liveProvider.getMenu(eastLunchQuery);
  assert.equal(live.source.mode, "live");
  assert.equal(live.items[0].food.servings[0].sourceUnit, "EACH");
  assert.equal(live.items[0].food.sourceHandle, "900000001");
  assert.match(live.items[0].food.sourceUrl ?? "", /nutrition-label\.cfm\?mid=900000001$/);

  const expiredActiveProvider = new PsuMenuProvider(store, {
    activeSnapshot: { state: "live", snapshot: result.snapshot },
    now: () => new Date(now.getTime() + 49 * 60 * 60 * 1_000),
  });
  const expiredActive = await expiredActiveProvider.getMenu(eastLunchQuery);
  assert.equal(expiredActive.source.mode, "unavailable");
  assert.deepEqual(expiredActive.items, []);
  assert.deepEqual(await expiredActiveProvider.getVenues(eastLunchQuery.hallId), []);

  const cached = await new PsuMenuProvider(store, { now: () => now }).getMenu(eastLunchQuery);
  assert.equal(cached.source.mode, "cached");
  const stale = await new PsuMenuProvider(store, {
    now: () => new Date(now.getTime() + 6 * 60 * 1_000),
  }).getMenu(eastLunchQuery);
  assert.equal(stale.source.mode, "stale");
  const unavailable = await new PsuMenuProvider(store, {
    now: () => new Date(now.getTime() + 49 * 60 * 60 * 1_000),
  }).getMenu(eastLunchQuery);
  assert.equal(unavailable.source.mode, "unavailable");
  assert.deepEqual(unavailable.items, []);
  assert.match(unavailable.source.warning ?? "", /Sample data was not substituted/);
});

test("validated empty menus are live and do not request nutrition", async () => {
  const calls = { menu: 0, nutrition: 0 };
  const query: MenuQuery = {
    serviceDate: "2026-08-31",
    hallId: "psu:campus:17",
    mealPeriodId: "late-night",
    venueIds: [],
  };
  const result = await runFixtureIngestion(query, fixtureFetch(calls));
  assert.equal(result.state, "live");
  if (result.state !== "live") return;
  assert.equal(result.report.itemCount, 0);
  assert.equal(result.report.nutritionRequests, 0);
  assert.deepEqual(calls, { menu: 1, nutrition: 0 });
});

test("nutrition title supplies a missing menu label without reducing coverage", async () => {
  const result = await runFixtureIngestion(eastLunchQuery, nameScenarioFetch({ menuNamesMissing: ["900000001"] }));
  assert.equal(result.state, "live");
  if (result.state !== "live") return;
  const item = result.snapshot.stations.flatMap((station) => station.items)
    .find((candidate) => candidate.sourceHandle === "900000001");
  assert.equal(item?.name, "Fixture Lemon Chicken");
  assert.equal(item?.nameSource, "nutrition-detail");
  assert.equal(item?.sourceMenuLabel, null);
  assert.deepEqual(result.snapshot.coverage, {
    status: "complete",
    sourceObservationCount: 2,
    publishedObservationCount: 2,
    omissions: { "invalid-name": 0 },
  });
});

test("one both-invalid name is quarantined with aggregate partial coverage and no leakage", async () => {
  const result = await runFixtureIngestion(eastLunchQuery, nameScenarioFetch({
    menuNamesMissing: ["900000001"],
    nutritionNamesMissing: ["900000001"],
  }));
  assert.equal(result.state, "live");
  if (result.state !== "live") return;
  assert.deepEqual(result.snapshot.coverage, {
    status: "partial",
    sourceObservationCount: 2,
    publishedObservationCount: 1,
    omissions: { "invalid-name": 1 },
  });
  assert.equal(result.report.coverage, "partial");
  assert.equal(result.report.omissions["invalid-name"], 1);
  const serialized = JSON.stringify(result.snapshot);
  assert.doesNotMatch(serialized, /900000001|Fixture Lemon Chicken/);
  const menu = await new PsuMenuProvider(new MemoryPsuSnapshotStore(), {
    activeSnapshot: { state: "live", snapshot: result.snapshot },
    now: () => now,
  }).getMenu(eastLunchQuery);
  assert.equal(menu.source.mode, "live");
  assert.equal(menu.source.completeness, "partial");
  assert.equal(menu.source.omittedObservationCount, 1);
});

test("invalid-name quarantine fails closed at per-query cap and when every source item would be lost", async () => {
  const twoInvalid = await runFixtureIngestion(eastLunchQuery, nameScenarioFetch({
    menuNamesMissing: ["900000001", "900000002"],
    nutritionNamesMissing: ["900000001", "900000002"],
  }));
  assert.equal(twoInvalid.state, "unavailable");
  if (twoInvalid.state === "unavailable") assert.match(twoInvalid.error.message, /invalid-name omission limit/i);

  const parsedNutrition = parsePsuNutritionHtml(await fixture("nutrition-900000001.sanitized.html"));
  assert.throws(() => buildPsuSnapshot(eastLunchQuery, {
    context: { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" },
    empty: false,
    stations: [{
      displayName: "PURE",
      items: [{ name: null, nameIssue: "empty", sourceHandle: "900000001", dietaryTraits: [] }],
    }],
  }, new Map([["900000001", { ...parsedNutrition, name: null, nameIssue: "empty" }]]), {
    retrievedAt: now, cachedAt: now, freshForMs: 300_000, retainForMs: 172_800_000,
  }), /lost every source observation/i);
});

test("ingestion fails before nutrition retrieval when a per-query release bound is exceeded", async () => {
  const calls = { menu: 0, nutrition: 0 };
  const retriever = new PsuHttpRetriever({
    fetchImpl: fixtureFetch(calls),
    minimumIntervalMs: 0,
    jitterMs: 0,
    maximumAttempts: 1,
    now: () => now.getTime(),
  });
  const result = await new PsuIngestionPipeline(retriever, new MemoryPsuSnapshotStore(), {
    now: () => now,
    maximumItemsPerQuery: 1,
  }).run(eastLunchQuery);
  assert.equal(result.state, "unavailable");
  assert.match(result.error.message, /item bound/i);
  assert.deepEqual(calls, { menu: 1, nutrition: 0 });
});

test("total unique nutrition-observation exhaustion fails closed before partial publication", async () => {
  const calls = { menu: 0, nutrition: 0 };
  const store = new MemoryPsuSnapshotStore();
  const retriever = new PsuHttpRetriever({
    fetchImpl: fixtureFetch(calls),
    minimumIntervalMs: 0,
    jitterMs: 0,
    maximumAttempts: 1,
    now: () => now.getTime(),
  });
  const pipeline = new PsuIngestionPipeline(retriever, store, {
    now: () => now,
    maximumNutritionHandlesTotal: 1,
  });
  const result = await pipeline.run(eastLunchQuery);
  assert.equal(result.state, "unavailable");
  if (result.state === "unavailable") assert.match(result.error.message, /total unique nutrition-observation bound/i);
  assert.deepEqual(calls, { menu: 1, nutrition: 0 });
  assert.equal((await store.listMenus()).length, 0);
});

test("structural failures are not retried and preserve last-known-good as stale", async () => {
  const store = new MemoryPsuSnapshotStore();
  const good = await pipelineFor(fixtureFetch(), store).run(eastLunchQuery);
  assert.equal(good.state, "live");

  let calls = 0;
  const brokenFetch: typeof fetch = async (input) => {
    calls += 1;
    return htmlResponse(
      await fixture("menu-structural-failure.sanitized.html"),
      String(input),
    );
  };
  const result = await pipelineFor(brokenFetch, store).run(eastLunchQuery);
  assert.equal(result.state, "stale");
  assert.equal(calls, 1);
});

test("contradictory empty refresh preserves the same-query snapshot and cannot become live", async () => {
  const store = new MemoryPsuSnapshotStore();
  const first = await pipelineFor(fixtureFetch(), store).run(eastLunchQuery);
  assert.equal(first.state, "live");
  if (first.state !== "live") return;

  let calls = 0;
  const contradictoryFetch: typeof fetch = async (input) => {
    calls += 1;
    const emptyHtml = (await fixture("menu-empty.sanitized.html"))
      .replace('value="Late Night" selected', 'value="Lunch" selected')
      .replace('value="17" selected', 'value="11" selected')
      .replace("</body>", '<div class="menu-items daily-menu-item"><a class="daily-menu-item__link" href="nutrition-label.cfm?mid=900000001">Fixture Lemon Chicken</a></div></body>');
    return htmlResponse(emptyHtml, String(input));
  };
  const failed = await pipelineFor(contradictoryFetch, store).run(eastLunchQuery);
  assert.equal(failed.state, "stale");
  if (failed.state !== "stale") return;
  assert.match(failed.error.message, /empty state while containing source items/i);
  assert.equal(failed.snapshot.snapshotId, first.snapshot.snapshotId);
  assert.deepEqual(await store.readMenu(eastLunchQuery), first.snapshot);
  assert.equal(calls, 1);

  const withoutPrior = await pipelineFor(contradictoryFetch, new MemoryPsuSnapshotStore()).run(eastLunchQuery);
  assert.equal(withoutPrior.state, "unavailable");
  assert.equal(withoutPrior.snapshot, null);
});

test("failure without retained data returns unavailable rather than sample", async () => {
  const brokenFetch: typeof fetch = async (input) => htmlResponse(
    await fixture("menu-structural-failure.sanitized.html"),
    String(input),
  );
  const result = await pipelineFor(brokenFetch, new MemoryPsuSnapshotStore()).run(eastLunchQuery);
  assert.equal(result.state, "unavailable");
  assert.equal(result.snapshot, null);
});

test("observation IDs remain stable when unrelated station items are reordered", async () => {
  const chicken = parsePsuNutritionHtml(await fixture("nutrition-900000001.sanitized.html"));
  const rice = parsePsuNutritionHtml(await fixture("nutrition-900000002.sanitized.html"));
  if (!chicken.name || !rice.name) throw new Error("Named nutrition fixtures are incomplete.");
  const nutrition = new Map([
    ["900000001", chicken],
    ["900000002", rice],
  ]);
  const baseMenu = {
    context: { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Lunch" },
    empty: false,
    stations: [{
      displayName: "PURE",
      items: [{ name: chicken.name, nameIssue: null, sourceHandle: "900000001", dietaryTraits: [] }],
    }],
  } as const;
  const reorderedMenu = {
    ...baseMenu,
    stations: [{
      displayName: "PURE",
      items: [
        { name: rice.name, nameIssue: null, sourceHandle: "900000002", dietaryTraits: [] },
        ...baseMenu.stations[0].items,
      ],
    }],
  } as const;
  const timing = { retrievedAt: now, cachedAt: now, freshForMs: 300_000, retainForMs: 172_800_000 };
  const first = buildPsuSnapshot(eastLunchQuery, baseMenu, nutrition, timing);
  const reordered = buildPsuSnapshot(eastLunchQuery, reorderedMenu, nutrition, timing);
  const firstId = first.stations[0].items.find((item) => item.sourceHandle === "900000001")?.observationId;
  const reorderedId = reordered.stations[0].items.find((item) => item.sourceHandle === "900000001")?.observationId;
  assert.equal(firstId, reorderedId);
});

test("snapshot validation rejects semantically mismatched cache provenance", async () => {
  const result = await runFixtureIngestion(eastLunchQuery, fixtureFetch());
  assert.equal(result.state, "live");
  if (result.state !== "live") return;
  const tampered = structuredClone(result.snapshot);
  tampered.stations[0].items[0].sourceUrl =
    "https://www.absecom.psu.edu/menus/user-pages/nutrition-label.cfm?mid=900000002";
  assert.throws(() => validatePsuSnapshot(tampered), /mismatched source URL/i);
});

test("provider maps invalid saved cache to unavailable without sample fallback", async () => {
  const invalidStore = invalidCacheStore();
  const provider = new PsuMenuProvider(invalidStore, { now: () => now });
  const menu = await provider.getMenu(eastLunchQuery);
  assert.equal(menu.source.mode, "unavailable");
  assert.deepEqual(menu.items, []);
  assert.match(menu.source.warning ?? "", /failed validation.*not substituted/i);
  assert.deepEqual(await provider.getVenues(eastLunchQuery.hallId), []);
});

test("failed refresh does not expose an invalid last-known-good snapshot", async () => {
  const brokenFetch: typeof fetch = async (input) => htmlResponse(
    await fixture("menu-structural-failure.sanitized.html"),
    String(input),
  );
  const result = await new PsuIngestionPipeline(
    new PsuHttpRetriever({
      fetchImpl: brokenFetch,
      minimumIntervalMs: 0,
      maximumAttempts: 1,
    }),
    invalidCacheStore(),
    { now: () => now },
  ).run(eastLunchQuery);
  assert.equal(result.state, "unavailable");
  assert.equal(result.snapshot, null);
  assert.match(result.error.message, /saved snapshot validation also failed/i);
});

async function runFixtureIngestion(query: MenuQuery, fetchImpl: typeof fetch) {
  return pipelineFor(fetchImpl, new MemoryPsuSnapshotStore()).run(query);
}

function pipelineFor(fetchImpl: typeof fetch, store: MemoryPsuSnapshotStore): PsuIngestionPipeline {
  const retriever = new PsuHttpRetriever({
    fetchImpl,
    minimumIntervalMs: 0,
    maximumAttempts: 2,
    sleep: () => Promise.resolve(),
    now: () => now.getTime(),
  });
  return new PsuIngestionPipeline(retriever, store, { now: () => now });
}

function fixtureFetch(calls = { menu: 0, nutrition: 0 }): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/daily-menu.cfm")) {
      calls.menu += 1;
      const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body));
      const campus = body.get("selCampus");
      const meal = body.get("selMeal");
      const file = campus === "11" && meal === "Lunch"
        ? "menu-east-lunch.sanitized.html"
        : campus === "14" && meal === "Dinner"
          ? "menu-pollock-dinner.sanitized.html"
          : "menu-empty.sanitized.html";
      return htmlResponse(await fixture(file), url.href);
    }
    calls.nutrition += 1;
    const handle = url.searchParams.get("mid");
    return htmlResponse(await fixture(`nutrition-${handle}.sanitized.html`), url.href);
  };
}

function nameScenarioFetch(options: {
  menuNamesMissing?: readonly string[];
  nutritionNamesMissing?: readonly string[];
}): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/daily-menu.cfm")) {
      let html = await fixture("menu-east-lunch.sanitized.html");
      for (const handle of options.menuNamesMissing ?? []) {
        const name = handle === "900000001" ? "Fixture Lemon Chicken" : "Fixture Brown Rice";
        html = html.replace(`${name}</a>`, "</a>");
      }
      return htmlResponse(html, url.href);
    }
    const handle = url.searchParams.get("mid") ?? "";
    let html = await fixture(`nutrition-${handle}.sanitized.html`);
    if (options.nutritionNamesMissing?.includes(handle)) {
      const name = handle === "900000001" ? "Fixture Lemon Chicken" : "Fixture Brown Rice";
      html = html.replace(`${name}</h1>`, "</h1>");
    }
    return htmlResponse(html, url.href);
  };
}

function htmlResponse(body: string, url: string): Response {
  const response = new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=UTF-8" },
  });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function fixture(name: string): Promise<string> {
  return readFile(path.join(fixtureDirectory, name), "utf8");
}

function invalidCacheStore(): PsuSnapshotStore {
  return {
    readMenu: async () => { throw new Error("invalid cache"); },
    writeMenu: async () => undefined,
    readNutrition: async () => null,
    writeNutrition: async () => undefined,
    listMenus: async () => { throw new Error("invalid cache"); },
  };
}

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { MenuQuery } from "../domain/dining.ts";
import { MemoryBrowserMenuApplicationStore } from "../infrastructure/psu/browser-application-store.ts";
import { BrowserStaticPsuSnapshotStore } from "../infrastructure/psu/browser-static-snapshot-store.ts";
import { PsuIngestionPipeline } from "../infrastructure/psu/ingestion-pipeline.ts";
import {
  catalogEntryForSnapshot,
  PSU_CATALOG_VERSION,
  resolveSameOriginMenuUrl,
  validatePsuPublicationCatalog,
} from "../infrastructure/psu/publication-catalog.ts";
import { PsuMenuProvider } from "../infrastructure/psu/psu-menu-provider.ts";
import { PsuHttpRetriever } from "../infrastructure/psu/retriever.ts";
import { parsePsuMenuHtml } from "../infrastructure/psu/menu-parser.ts";
import { parsePsuNutritionHtml } from "../infrastructure/psu/nutrition-parser.ts";
import { buildPsuSnapshot } from "../infrastructure/psu/snapshot-schema.ts";
import { validatePsuSnapshotForBrowser } from "../infrastructure/psu/snapshot-contract.ts";
import { MemoryPsuSnapshotStore } from "../infrastructure/psu/snapshot-store.ts";
import { PSU_PARSER_VERSION, PSU_SNAPSHOT_VERSION } from "../infrastructure/psu/constants.ts";

const fixtureDirectory = path.resolve(import.meta.dirname, "fixtures", "psu");
const query: MenuQuery = {
  serviceDate: "2026-08-31",
  hallId: "psu:campus:11",
  mealPeriodId: "lunch",
  venueIds: [],
};
const fetchedAt = new Date("2026-08-31T16:00:00.000Z");

test("catalog and snapshot URLs work at root and /lionlog/ without leaving the origin", () => {
  assert.equal(
    resolveSameOriginMenuUrl("./menu-data/v2/catalog.json", "https://example.test/").href,
    "https://example.test/menu-data/v2/catalog.json",
  );
  assert.equal(
    resolveSameOriginMenuUrl("./menu-data/v2/catalog.json", "https://example.test/lionlog/").href,
    "https://example.test/lionlog/menu-data/v2/catalog.json",
  );
  assert.equal(
    resolveSameOriginMenuUrl("./snapshots/2026-08-31/11/lunch.json", "https://example.test/lionlog/menu-data/v2/catalog.json").href,
    "https://example.test/lionlog/menu-data/v2/snapshots/2026-08-31/11/lunch.json",
  );
  assert.throws(() => resolveSameOriginMenuUrl("https://psu.example/menu.json", "https://example.test/"), /same|origin/i);
});

test("remote validated data is live and an offline reload uses the saved validated snapshot", async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  const applicationStore = new MemoryBrowserMenuApplicationStore();
  const online = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/lionlog/",
    fetchImpl: publishedFetch(catalog, snapshot),
    applicationStore,
    now: () => new Date("2026-08-31T16:02:00.000Z"),
  });
  const liveMenu = await new PsuMenuProvider(online, { now: () => new Date("2026-08-31T16:02:00.000Z") }).getMenu(query);
  assert.equal(liveMenu.source.mode, "live");
  assert.equal(liveMenu.source.freshUntil, snapshot.freshUntil);
  assert.equal(liveMenu.source.retainUntil, snapshot.retainUntil);
  assert.ok(liveMenu.items.length > 0);

  const offline = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/lionlog/",
    fetchImpl: rejectingFetch,
    applicationStore,
    now: () => new Date("2026-08-31T16:03:00.000Z"),
  });
  const cachedMenu = await new PsuMenuProvider(offline, { now: () => new Date("2026-08-31T16:03:00.000Z") }).getMenu(query);
  assert.equal(cachedMenu.source.mode, "cached");
  assert.deepEqual(cachedMenu.items, liveMenu.items);
});

test("previously published menus remain readable online and offline after the parser upgrade", async () => {
  const current = await fixtureSnapshot();
  assert.equal(current.parserVersion, "psu-html.v3");
  const previous = { ...current, parserVersion: "psu-html.v2" as const };
  const catalog = { ...fixtureCatalog(current), parserVersion: previous.parserVersion };
  const options = {
    baseUrl: () => "https://example.test/lionlog/",
    applicationStore: new MemoryBrowserMenuApplicationStore(),
    now: () => new Date("2026-08-31T16:02:00.000Z"),
  };
  const live = new BrowserStaticPsuSnapshotStore({ ...options, fetchImpl: publishedFetch(catalog, previous) });
  assert.equal((await live.readMenuSelection(query))?.state, "live");
  const offline = new BrowserStaticPsuSnapshotStore({ ...options, fetchImpl: rejectingFetch });
  const cached = await offline.readMenuSelection(query);
  assert.equal(cached?.state, "cached");
  assert.equal(cached.snapshot.parserVersion, previous.parserVersion);

  for (const version of [current.parserVersion, "unknown-parser"]) {
    const store = new BrowserStaticPsuSnapshotStore({ ...options,
      applicationStore: new MemoryBrowserMenuApplicationStore(),
      fetchImpl: publishedFetch({ ...catalog, parserVersion: version }, previous) });
    assert.equal(await store.readMenuSelection(query), null);
  }
});

test("validated remote data remains usable when browser persistence is unavailable", async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  const applicationStore = new class extends MemoryBrowserMenuApplicationStore {
    override async writeCatalog(): Promise<void> { throw new Error("storage unavailable"); }
    override async writeSnapshot(): Promise<void> { throw new Error("storage unavailable"); }
  }();
  const store = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/lionlog/",
    fetchImpl: publishedFetch(catalog, snapshot),
    applicationStore,
    now: () => new Date("2026-08-31T16:02:00.000Z"),
  });

  const result = await store.readMenuSelection(query);
  assert.equal(result?.state, "live");
  assert.equal(result?.snapshot.snapshotId, snapshot.snapshotId);
});

test("selected food rows and stations share the exact meal/date snapshot despite failed persistence", async () => {
  const lunch = await fixtureSnapshot();
  const html = (await readFile(path.join(fixtureDirectory, "menu-east-lunch.sanitized.html"), "utf8"))
    .replaceAll("8/31/26", "9/1/26").replaceAll("Lunch", "Dinner")
    .replace("PURE", "GRILLERS").replace("Fixture Lemon Chicken", "Fixture Dinner Chicken");
  const parsed = parsePsuMenuHtml(html, { sourceCampusId: "11", sourceDate: "9/1/26", sourceMeal: "Dinner" });
  const nutrition = new Map();
  for (const handle of ["900000001", "900000002"]) {
    const detail = parsePsuNutritionHtml(await readFile(path.join(fixtureDirectory,
      `nutrition-${handle}.sanitized.html`), "utf8"));
    nutrition.set(handle, handle === "900000001" ? { ...detail, name: "Fixture Dinner Chicken" } : detail);
  }
  const dinner = buildPsuSnapshot({ ...query, serviceDate: "2026-09-01", mealPeriodId: "dinner" },
    parsed, nutrition, { retrievedAt: new Date("2026-09-01T16:00:00.000Z"),
      cachedAt: new Date("2026-09-01T16:00:00.000Z"), freshForMs: 18 * 60 * 60_000,
      retainForMs: 48 * 60 * 60_000 });
  const snapshots = [lunch, dinner];
  const base = fixtureCatalog(lunch);
  const catalog = validatePsuPublicationCatalog({ ...base,
    generatedAt: "2026-09-01T16:01:00.000Z",
    publication: { ...base.publication, expectedSnapshotCount: 2, publishedSnapshotCount: 2,
      itemCount: snapshots.reduce((n, snapshot) => n + snapshot.coverage.publishedObservationCount, 0),
      sourceObservationCount: snapshots.reduce((n, snapshot) => n + snapshot.coverage.sourceObservationCount, 0),
      publishedObservationCount: snapshots.reduce((n, snapshot) => n + snapshot.coverage.publishedObservationCount, 0) },
    serviceDates: ["2026-08-31", "2026-09-01"],
    mealPeriods: [{ id: "lunch", displayName: "Lunch" }, { id: "dinner", displayName: "Dinner" }],
    snapshots: [catalogEntryForSnapshot(lunch, "./snapshots/2026-08-31/11/lunch.json"),
      catalogEntryForSnapshot(dinner, "./snapshots/2026-09-01/11/dinner.json")],
  });
  const applicationStore = new class extends MemoryBrowserMenuApplicationStore {
    override async writeCatalog(): Promise<void> { throw new Error("IndexedDB write failed"); }
    override async writeSnapshot(): Promise<void> { throw new Error("IndexedDB write failed"); }
  }();
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/catalog.json")) return jsonResponse(catalog, url.href);
    const snapshot = url.pathname.endsWith("/lunch.json") ? lunch
      : url.pathname.endsWith("/dinner.json") ? dinner : null;
    return snapshot ? jsonResponse(snapshot, url.href) : new Response("missing", { status: 404 });
  };
  const provider = new PsuMenuProvider(new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/lionlog/", fetchImpl, applicationStore,
    now: () => new Date("2026-09-01T16:02:00.000Z"),
  }), { now: () => new Date("2026-09-01T16:02:00.000Z") });
  for (const snapshot of snapshots) {
    const selected = await provider.getMenuSelection({ ...query,
      serviceDate: snapshot.query.serviceDate, mealPeriodId: snapshot.query.mealPeriodId });
    assert.equal(selected.menu.source.mode, snapshot.query.mealPeriodId === "lunch" ? "stale" : "live");
    assert.deepEqual(selected.venues.map((venue) => venue.displayName),
      snapshot.stations.map((station) => station.displayName));
    assert.deepEqual(selected.menu.items.map((item) => item.food.name),
      snapshot.stations.flatMap((station) => station.items.map((item) => item.name)));
  }
});

test("tampered remote data is rejected without replacing last-known-good", async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  const applicationStore = new MemoryBrowserMenuApplicationStore();
  const first = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: publishedFetch(catalog, snapshot),
    applicationStore,
    now: () => new Date("2026-08-31T16:01:00.000Z"),
  });
  assert.equal((await first.readMenuSelection(query))?.state, "live");

  const tampered = structuredClone(snapshot);
  tampered.stations[0].items[0].nutrition.calories = 9999;
  const second = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: publishedFetch(catalog, tampered),
    applicationStore,
    now: () => new Date("2026-08-31T16:02:00.000Z"),
  });
  const result = await second.readMenuSelection(query);
  assert.equal(result?.state, "cached");
  assert.equal(result?.snapshot.snapshotId, snapshot.snapshotId);
  assert.notEqual(result?.snapshot.stations[0].items[0].nutrition.calories, 9999);
});

test("catalog and snapshot publication transition gets one bounded catalog reload", async () => {
  const snapshotA = await fixtureSnapshot();
  const snapshotB = await fixtureSnapshot(new Date("2026-08-31T16:00:20.000Z"));
  assert.notEqual(snapshotA.snapshotId, snapshotB.snapshotId);
  const catalogA = fixtureCatalog(snapshotA);
  const catalogB = fixtureCatalog(snapshotB);
  let catalogReads = 0;
  let snapshotReads = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/catalog.json")) return jsonResponse(++catalogReads === 1 ? catalogA : catalogB, url.href);
    if (url.pathname.endsWith("/snapshots/2026-08-31/11/lunch.json")) {
      snapshotReads += 1;
      return jsonResponse(snapshotB, url.href);
    }
    throw new Error(`Unexpected fixture URL: ${url.href}`);
  };
  const store = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/lionlog/",
    fetchImpl,
    applicationStore: new MemoryBrowserMenuApplicationStore(),
    now: () => new Date("2026-08-31T16:01:00.000Z"),
  });
  const selected = await store.readMenuSelection(query);
  assert.equal(selected?.state, "live");
  assert.equal(selected?.snapshot.snapshotId, snapshotB.snapshotId);
  assert.equal(catalogReads, 2);
  assert.equal(snapshotReads, 2);
});

test("catalog coverage tampering and snapshot coverage tampering fail closed", async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  assert.throws(() => validatePsuPublicationCatalog({
    ...catalog,
    publication: { ...catalog.publication, coverage: "partial", omissions: { "invalid-name": 1 } },
  }), /Invalid PSU catalog/i);
  assert.throws(() => validatePsuPublicationCatalog({
    ...catalog,
    snapshots: [{ ...catalog.snapshots[0], sourceObservationCount: 999 }],
  }), /Invalid PSU catalog/i);
  await assert.rejects(() => validatePsuSnapshotForBrowser({
    ...snapshot,
    coverage: { ...snapshot.coverage, status: "partial", omissions: { "invalid-name": 1 } },
  }), /Invalid PSU snapshot|deterministic ID/i);
});

test("unsupported catalog and snapshot versions fail closed", async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  assert.throws(
    () => validatePsuPublicationCatalog({ ...catalog, catalogVersion: "lionlog.psu-catalog.v4" }),
    /invalid PSU catalog/i,
  );
  await assert.rejects(
    () => validatePsuSnapshotForBrowser({ ...snapshot, schemaVersion: "lionlog.psu-menu.v3" }),
    /invalid PSU snapshot/i,
  );
  assert.throws(
    () => validatePsuPublicationCatalog({
      ...catalog,
      snapshots: [{ ...catalog.snapshots[0], snapshotUrl: "./snapshots/../../secrets.json" }],
    }),
    /invalid PSU catalog/i,
  );
});

test("missing publication is unavailable and never falls back to sample data", async () => {
  const store = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: rejectingFetch,
    applicationStore: new MemoryBrowserMenuApplicationStore(),
    now: () => fetchedAt,
  });
  const menu = await new PsuMenuProvider(store, { now: () => fetchedAt }).getMenu(query);
  assert.equal(menu.source.mode, "unavailable");
  assert.deepEqual(menu.items, []);
  assert.match(menu.source.warning ?? "", /sample data was not substituted/i);
});

test("failed refresh serves stale LKG inside its bounded retention period", async () => {
  const snapshot = await fixtureSnapshot();
  const applicationStore = new MemoryBrowserMenuApplicationStore();
  await applicationStore.writeCatalog(fixtureCatalog(snapshot));
  await applicationStore.writeSnapshot(snapshot);
  const staleTime = new Date(Date.parse(snapshot.freshUntil) + 1);
  const staleStore = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: rejectingFetch,
    applicationStore,
    now: () => staleTime,
  });
  assert.equal((await staleStore.readMenuSelection(query))?.state, "stale");

});

test("expired saved content fails closed after bounded retention", async () => {
  const snapshot = await fixtureSnapshot();
  const applicationStore = new MemoryBrowserMenuApplicationStore();
  await applicationStore.writeCatalog(fixtureCatalog(snapshot));
  await applicationStore.writeSnapshot(snapshot);
  const expiredStore = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: rejectingFetch,
    applicationStore,
    now: () => new Date(Date.parse(snapshot.retainUntil) + 1),
  });
  assert.equal(await expiredStore.readMenuSelection(query), null);
});

test("tampered browser storage is ignored during offline reload", async () => {
  const snapshot = await fixtureSnapshot();
  const applicationStore = new MemoryBrowserMenuApplicationStore();
  await applicationStore.writeCatalog(fixtureCatalog(snapshot));
  const tampered = structuredClone(snapshot);
  tampered.stations[0].displayName = "Tampered";
  applicationStore.snapshots.set(snapshot.snapshotId, tampered);
  const store = new BrowserStaticPsuSnapshotStore({
    baseUrl: () => "https://example.test/",
    fetchImpl: rejectingFetch,
    applicationStore,
    now: () => new Date("2026-08-31T16:02:00.000Z"),
  });
  assert.equal(await store.readMenuSelection(query), null);
});

test("a rollback sticks online and offline without scanning newer saved releases", async () => {
  const a = await fixtureSnapshot();
  const b = await fixtureSnapshot(new Date("2026-08-31T16:00:20Z"));
  let scans = 0;
  const applicationStore = new class extends MemoryBrowserMenuApplicationStore {
    override async listSnapshots() { scans++; return super.listSnapshots(); }
  }();
  const options = { applicationStore, baseUrl: () => "https://example.test/", now: () => new Date("2026-08-31T16:02:00Z") };
  for (const snapshot of [a, b, a]) {
    const store = new BrowserStaticPsuSnapshotStore({ ...options, fetchImpl: publishedFetch(fixtureCatalog(snapshot), snapshot) });
    assert.equal((await store.readMenuSelection(query))?.snapshot.snapshotId, snapshot.snapshotId);
  }
  const offline = new BrowserStaticPsuSnapshotStore({ ...options, fetchImpl: rejectingFetch });
  assert.equal((await offline.readMenuSelection(query))?.snapshot.snapshotId, a.snapshotId);
  assert.equal(scans, 0);
  applicationStore.snapshots.delete(a.snapshotId);
  assert.equal((await offline.readMenuSelection(query))?.snapshot.snapshotId, b.snapshotId);
  assert.equal(scans, 1);
  const expired = new BrowserStaticPsuSnapshotStore({
    ...options, fetchImpl: rejectingFetch, now: () => new Date(Date.parse(a.retainUntil) + 1),
  });
  assert.equal(await expired.readMenuSelection(query), null, "a withdrawn release must not outlive a catalog rollback");
});

test("stalled headers and bodies release concurrent readers to saved data, then recover", { timeout: 5000 }, async () => {
  const snapshot = await fixtureSnapshot();
  const catalog = fixtureCatalog(snapshot);
  const online = publishedFetch(catalog, snapshot);
  for (const stage of ["catalog", "snapshot"]) for (const phase of ["headers", "body"]) {
    const applicationStore = new MemoryBrowserMenuApplicationStore();
    await applicationStore.writeCatalog(catalog);
    await applicationStore.writeSnapshot(snapshot);
    let stall = true, catalogs = 0, aborted = 0;
    const store = new BrowserStaticPsuSnapshotStore({
      applicationStore, baseUrl: () => "https://example.test/", now: () => fetchedAt, timeoutMs: 40,
      fetchImpl: async (input, init) => {
        const index = String(input).endsWith("/catalog.json");
        if (index) catalogs++;
        if (!stall || index !== (stage === "catalog")) return online(input);
        init?.signal?.addEventListener("abort", () => { aborted++; });
        if (phase === "headers") return new Promise<Response>(() => {});
        const response = await online(input);
        response.text = () => new Promise<string>(() => {});
        return response;
      },
    });
    const results = await Promise.all([store.readMenuSelection(query), store.readMenuSelection(query)]);
    assert.deepEqual(results.map(r => r?.state), ["cached", "cached"]);
    assert.equal(catalogs, 1);
    assert.equal(aborted, stage === "catalog" ? 1 : 2);
    stall = false;
    assert.equal((await store.readMenuSelection(query))?.state, "live");
  }
});

test("expired catalog entries cost no snapshot requests", async () => {
  const snapshot = await fixtureSnapshot();
  let requests = 0;
  const store = new BrowserStaticPsuSnapshotStore({
    applicationStore: new MemoryBrowserMenuApplicationStore(), baseUrl: () => "https://example.test/",
    now: () => new Date(Date.parse(snapshot.retainUntil) + 1),
    fetchImpl: async (input) => {
      requests++;
      return publishedFetch(fixtureCatalog(snapshot), snapshot)(input);
    },
  });
  assert.equal(await store.readMenuSelection(query), null);
  assert.equal(requests, 1);
});

async function fixtureSnapshot(observedAt = fetchedAt) {
  const store = new MemoryPsuSnapshotStore();
  const nowMs = observedAt.getTime();
  const retriever = new PsuHttpRetriever({
    fetchImpl: fixtureFetch,
    minimumIntervalMs: 0,
    maximumAttempts: 1,
    now: () => nowMs,
  });
  const result = await new PsuIngestionPipeline(retriever, store, { now: () => observedAt }).run(query);
  assert.equal(result.state, "live");
  return result.snapshot;
}

function fixtureCatalog(snapshot: Awaited<ReturnType<typeof fixtureSnapshot>>) {
  return validatePsuPublicationCatalog({
    catalogVersion: PSU_CATALOG_VERSION,
    snapshotSchemaVersion: PSU_SNAPSHOT_VERSION,
    parserVersion: PSU_PARSER_VERSION,
    generatedAt: "2026-08-31T16:00:30.000Z",
    publication: {
      mode: "manual-export",
      sourceKind: "psu-public-menu-html",
      commitSha: null,
      serviceDate: null,
      hallIds: [snapshot.query.hallId],
      retrievalStartedAt: null,
      retrievalCompletedAt: null,
      expectedSnapshotCount: 1,
      publishedSnapshotCount: 1,
      recognizedEmptySnapshotCount: 0,
      itemCount: snapshot.stations.reduce((total, station) => total + station.items.length, 0),
      coverage: snapshot.coverage.status,
      sourceObservationCount: snapshot.coverage.sourceObservationCount,
      publishedObservationCount: snapshot.coverage.publishedObservationCount,
      omissions: snapshot.coverage.omissions,
      requestCount: null,
      nutritionRequests: null,
      nutritionCacheHits: null,
    },
    serviceDates: [snapshot.query.serviceDate],
    halls: [{ id: snapshot.query.hallId, displayName: "East / Findlay" }],
    mealPeriods: [{ id: snapshot.query.mealPeriodId, displayName: "Lunch" }],
    snapshots: [catalogEntryForSnapshot(snapshot, "./snapshots/2026-08-31/11/lunch.json")],
  });
}

function publishedFetch(catalog: unknown, snapshot: unknown): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/catalog.json")) return jsonResponse(catalog, url.href);
    if (url.pathname.endsWith("/snapshots/2026-08-31/11/lunch.json")) return jsonResponse(snapshot, url.href);
    return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
  };
}

const rejectingFetch: typeof fetch = async () => { throw new TypeError("offline"); };

async function fixtureFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input));
  if (url.pathname.endsWith("daily-menu.cfm")) {
    return htmlResponse(await readFile(path.join(fixtureDirectory, "menu-east-lunch.sanitized.html"), "utf8"), url.href);
  }
  const handle = url.searchParams.get("mid");
  return htmlResponse(await readFile(path.join(fixtureDirectory, `nutrition-${handle}.sanitized.html`), "utf8"), url.href);
}

function jsonResponse(value: unknown, url: string): Response {
  const response = new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function htmlResponse(body: string, url: string): Response {
  const response = new Response(body, { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

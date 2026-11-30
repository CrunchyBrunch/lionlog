import type { MenuQuery } from "../../domain/dining.ts";
import { getPsuHall, getPsuMealPeriod, sourceDateFromIso } from "./constants.ts";
import { buildPsuMenuFailureFixture } from "./menu-failure-fixture.ts";
import { parsePsuMenuHtml, PsuMenuStructureError } from "./menu-parser.ts";
import { parsePsuNutritionHtml, type ParsedPsuNutrition } from "./nutrition-parser.ts";
import type { PsuHttpRetriever } from "./retriever.ts";
import {
  buildPsuSnapshot,
  nutritionFromCacheEntry,
  toNutritionCacheEntry,
  validatePsuNutritionCacheEntry,
  validatePsuSnapshot,
  type PsuMenuSnapshot,
} from "./snapshot-schema.ts";
import type { PsuSnapshotStore } from "./snapshot-store.ts";

export interface PsuIngestionPolicy {
  readonly menuFreshForMs: number;
  readonly lastKnownGoodForMs: number;
  readonly nutritionFreshForMs: number;
}

export const defaultPsuIngestionPolicy: PsuIngestionPolicy = {
  menuFreshForMs: 5 * 60 * 1_000,
  lastKnownGoodForMs: 48 * 60 * 60 * 1_000,
  nutritionFreshForMs: 24 * 60 * 60 * 1_000,
};

export type PsuIngestionResult =
  | {
    readonly state: "live";
    readonly snapshot: PsuMenuSnapshot;
    readonly report: PsuIngestionReport;
  }
  | {
    readonly state: "stale";
    readonly snapshot: PsuMenuSnapshot;
    readonly error: Error;
  }
  | {
    readonly state: "unavailable";
    readonly snapshot: null;
    readonly error: Error;
  };

export interface PsuIngestionReport {
  readonly menuRequests: number;
  readonly nutritionRequests: number;
  readonly nutritionCacheHits: number;
  readonly stationCount: number;
  readonly itemCount: number;
  readonly sourceObservationCount: number;
  readonly publishedObservationCount: number;
  readonly coverage: "complete" | "partial";
  readonly omissions: { readonly "invalid-name": number };
}

export interface PsuIngestionPipelineOptions {
  readonly retainMenuFailureFixture?: (fixture: string) => Promise<void>;
  readonly policy?: PsuIngestionPolicy;
  readonly now?: () => Date;
  readonly maximumStationsPerQuery?: number;
  readonly maximumItemsPerQuery?: number;
  readonly maximumNutritionHandlesPerQuery?: number;
  readonly maximumNutritionHandlesTotal?: number;
}

export interface PsuIngestionTelemetry {
  readonly completedQueries: number;
  readonly uniqueNutritionObservations: number;
  readonly nutritionCacheHits: number;
}

export class PsuIngestionPipeline {
  private readonly retainMenuFailureFixture?: PsuIngestionPipelineOptions["retainMenuFailureFixture"];
  private attemptedFailureFixture = false;
  private readonly retriever: PsuHttpRetriever;
  private readonly store: PsuSnapshotStore;
  private readonly policy: PsuIngestionPolicy;
  private readonly now: () => Date;
  private readonly maximumStationsPerQuery: number;
  private readonly maximumItemsPerQuery: number;
  private readonly maximumNutritionHandlesPerQuery: number;
  private readonly maximumNutritionHandlesTotal: number;
  private readonly observedNutritionHandles = new Set<string>();
  private completedQueryCount = 0;
  private nutritionCacheHitCount = 0;

  constructor(
    retriever: PsuHttpRetriever,
    store: PsuSnapshotStore,
    options: PsuIngestionPipelineOptions = {},
  ) {
    this.retriever = retriever;
    this.retainMenuFailureFixture = options.retainMenuFailureFixture;
    this.store = store;
    this.policy = options.policy ?? defaultPsuIngestionPolicy;
    this.now = options.now ?? (() => new Date());
    this.maximumStationsPerQuery = boundedLimit(options.maximumStationsPerQuery ?? 100, "stations", 100);
    this.maximumItemsPerQuery = boundedLimit(options.maximumItemsPerQuery ?? 1_000, "items", 1_000);
    this.maximumNutritionHandlesPerQuery = boundedLimit(options.maximumNutritionHandlesPerQuery ?? 1_000, "nutrition handles", 1_000);
    this.maximumNutritionHandlesTotal = boundedLimit(
      options.maximumNutritionHandlesTotal ?? 5_000,
      "total nutrition handles",
      5_000,
    );
  }

  get telemetry(): PsuIngestionTelemetry {
    return {
      completedQueries: this.completedQueryCount,
      uniqueNutritionObservations: this.observedNutritionHandles.size,
      nutritionCacheHits: this.nutritionCacheHitCount,
    };
  }

  async run(query: MenuQuery): Promise<PsuIngestionResult> {
    try {
      const snapshotResult = await this.ingest(query);
      this.completedQueryCount += 1;
      return { state: "live", ...snapshotResult };
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      let lastKnownGood: PsuMenuSnapshot | null;
      try {
        const storedSnapshot = await this.store.readMenu(query);
        lastKnownGood = storedSnapshot ? validatePsuSnapshot(storedSnapshot) : null;
      } catch {
        return {
          state: "unavailable",
          snapshot: null,
          error: normalizedError instanceof PsuMenuStructureError
            ? new PsuMenuStructureError(normalizedError.counts, true)
            : new Error("PSU ingestion failed. Saved snapshot validation also failed."),
        };
      }
      if (lastKnownGood && this.now().getTime() <= Date.parse(lastKnownGood.retainUntil)) {
        return { state: "stale", snapshot: lastKnownGood, error: normalizedError };
      }
      return { state: "unavailable", snapshot: null, error: normalizedError };
    }
  }

  private async ingest(query: MenuQuery): Promise<{
    readonly snapshot: PsuMenuSnapshot;
    readonly report: PsuIngestionReport;
  }> {
    const hall = getPsuHall(query.hallId);
    const period = getPsuMealPeriod(query.mealPeriodId);
    const sourceDate = sourceDateFromIso(query.serviceDate);
    const menuResponse = await this.retriever.retrieveMenu({
      sourceDate,
      sourceMeal: period.sourceValue,
      sourceCampusId: hall.sourceCampusId,
    });
    const context = {
      sourceCampusId: hall.sourceCampusId,
      sourceDate,
      sourceMeal: period.sourceValue,
    };
    let parsedMenu: ReturnType<typeof parsePsuMenuHtml>;
    try {
      parsedMenu = parsePsuMenuHtml(menuResponse.html, context);
    } catch (error) {
      if (error instanceof PsuMenuStructureError && this.retainMenuFailureFixture && !this.attemptedFailureFixture) {
        this.attemptedFailureFixture = true;
        try {
          const fixture = buildPsuMenuFailureFixture(menuResponse.html, context, error.counts);
          if (fixture !== null) await this.retainMenuFailureFixture(fixture);
        } catch {
          // Fixture retention is best effort. The same failure still reaches the saved snapshot fallback.
        }
      }
      throw error;
    }
    const itemCount = parsedMenu.stations.reduce((total, station) => total + station.items.length, 0);
    if (parsedMenu.stations.length > this.maximumStationsPerQuery) {
      throw new Error("PSU menu exceeded the release station bound.");
    }
    if (itemCount > this.maximumItemsPerQuery) {
      throw new Error("PSU menu exceeded the release item bound.");
    }

    const nutritionByHandle = new Map<string, ParsedPsuNutrition>();
    let nutritionRequests = 0;
    let nutritionCacheHits = 0;
    const uniqueHandles = [...new Set(parsedMenu.stations.flatMap((station) =>
      station.items.map((item) => item.sourceHandle)
    ))];
    if (uniqueHandles.length > this.maximumNutritionHandlesPerQuery) {
      throw new Error("PSU menu exceeded the release nutrition-handle bound.");
    }
    const nextObservedHandles = new Set([...this.observedNutritionHandles, ...uniqueHandles]);
    if (nextObservedHandles.size > this.maximumNutritionHandlesTotal) {
      throw new Error("PSU release exceeded the total unique nutrition-observation bound.");
    }
    for (const sourceHandle of uniqueHandles) this.observedNutritionHandles.add(sourceHandle);
    for (const sourceHandle of uniqueHandles) {
      const storedNutrition = await this.store.readNutrition(sourceHandle);
      const cached = storedNutrition ? validatePsuNutritionCacheEntry(storedNutrition) : null;
      if (cached && this.now().getTime() <= Date.parse(cached.freshUntil)) {
        nutritionByHandle.set(sourceHandle, nutritionFromCacheEntry(cached));
        nutritionCacheHits += 1;
        this.nutritionCacheHitCount += 1;
        continue;
      }
      const response = await this.retriever.retrieveNutrition(sourceHandle);
      const detail = parsePsuNutritionHtml(response.html);
      await this.store.writeNutrition(toNutritionCacheEntry(
        sourceHandle,
        detail,
        response.retrievedAt,
        this.policy.nutritionFreshForMs,
      ));
      nutritionByHandle.set(sourceHandle, detail);
      nutritionRequests += 1;
    }

    const pipelineNow = this.now();
    const cachedAt = pipelineNow.getTime() < menuResponse.retrievedAt.getTime()
      ? menuResponse.retrievedAt
      : pipelineNow;
    const snapshot = buildPsuSnapshot(query, parsedMenu, nutritionByHandle, {
      retrievedAt: menuResponse.retrievedAt,
      cachedAt,
      freshForMs: this.policy.menuFreshForMs,
      retainForMs: this.policy.lastKnownGoodForMs,
    });
    await this.store.writeMenu(snapshot);
    return {
      snapshot,
      report: {
        menuRequests: 1,
        nutritionRequests,
        nutritionCacheHits,
        stationCount: snapshot.stations.length,
        itemCount: snapshot.stations.reduce((total, station) => total + station.items.length, 0),
        sourceObservationCount: snapshot.coverage.sourceObservationCount,
        publishedObservationCount: snapshot.coverage.publishedObservationCount,
        coverage: snapshot.coverage.status,
        omissions: snapshot.coverage.omissions,
      },
    };
  }
}

function boundedLimit(value: number, field: string, maximum: number): number {
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(`PSU ingestion ${field} limit must be an integer from 1 through ${maximum}.`);
  }
  return value;
}

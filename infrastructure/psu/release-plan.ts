import { z } from "zod";
import { PERCENT_NAME_OMISSION_POLICY } from "../publication/standing-policy.ts";
import type { MenuQuery } from "../../domain/dining.ts";
import { getPsuHall, getPsuMealPeriod, PSU_LEGACY_INVALID_NAME_OMISSION_LIMIT,
  PSU_RELEASE_MAXIMUM_QUERIES, sourceDateFromIso } from "./constants.ts";
export { PSU_RELEASE_MAXIMUM_QUERIES } from "./constants.ts";
import { PsuStructuralError } from "./errors.ts";
import type { ParsedPsuMealOption } from "./menu-parser.ts";

export const PSU_RELEASE_HALL_IDS = [
  "psu:campus:11",
  "psu:campus:13",
  "psu:campus:14",
  "psu:campus:16",
  "psu:campus:17",
] as const;
export const PSU_RELEASE_MAXIMUM_ITEMS = 5_000;
export const PSU_RELEASE_WORKFLOW_TIMEOUT_MS = 45 * 60 * 1_000;
export const PSU_RELEASE_NON_INGESTION_RESERVE_MS = 10 * 60 * 1_000;
export const PSU_RELEASE_MINIMUM_INTERVAL_MS = 1_000;
export const PSU_RELEASE_MAXIMUM_JITTER_MS = 250;
export const PSU_RELEASE_MAXIMUM_ATTEMPTS_PER_OPERATION = 3;
export const PSU_RELEASE_REQUEST_BUDGET = derivePsuReleaseRequestBudget({
  workflowTimeoutMs: PSU_RELEASE_WORKFLOW_TIMEOUT_MS,
  nonIngestionReserveMs: PSU_RELEASE_NON_INGESTION_RESERVE_MS,
  minimumIntervalMs: PSU_RELEASE_MINIMUM_INTERVAL_MS,
  maximumJitterMs: PSU_RELEASE_MAXIMUM_JITTER_MS,
  hallDiscoveryRequests: PSU_RELEASE_HALL_IDS.length,
  maximumMenuQueries: PSU_RELEASE_MAXIMUM_QUERIES,
  maximumAttemptsPerOperation: PSU_RELEASE_MAXIMUM_ATTEMPTS_PER_OPERATION,
});
export const PSU_RELEASE_MAXIMUM_REQUESTS = PSU_RELEASE_REQUEST_BUDGET.maximumUpstreamAttempts;
export const PSU_RELEASE_MAXIMUM_UNIQUE_NUTRITION_OBSERVATIONS =
  PSU_RELEASE_REQUEST_BUDGET.maximumUniqueNutritionObservations;

export interface PsuReleaseRequestBudgetInput {
  readonly workflowTimeoutMs: number;
  readonly nonIngestionReserveMs: number;
  readonly minimumIntervalMs: number;
  readonly maximumJitterMs: number;
  readonly hallDiscoveryRequests: number;
  readonly maximumMenuQueries: number;
  readonly maximumAttemptsPerOperation: number;
}

export interface PsuReleaseRequestBudget {
  readonly ingestionWindowMs: number;
  readonly maximumPacedRequestIntervalMs: number;
  readonly maximumUpstreamAttempts: number;
  readonly maximumUniqueNutritionObservations: number;
  readonly maximumAttemptsPerOperation: number;
}

export function derivePsuReleaseRequestBudget(input: PsuReleaseRequestBudgetInput): PsuReleaseRequestBudget {
  for (const [field, value] of Object.entries(input)) {
    if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid PSU release request-budget ${field}.`);
  }
  if (input.maximumAttemptsPerOperation < 1 || input.maximumAttemptsPerOperation > 5) {
    throw new Error("PSU release retries must be bounded from one through five attempts per operation.");
  }
  const ingestionWindowMs = input.workflowTimeoutMs - input.nonIngestionReserveMs;
  const maximumPacedRequestIntervalMs = input.minimumIntervalMs + input.maximumJitterMs;
  if (ingestionWindowMs <= 0 || maximumPacedRequestIntervalMs <= 0) {
    throw new Error("PSU release request budget has no bounded ingestion window.");
  }
  const maximumUpstreamAttempts = Math.floor(ingestionWindowMs / maximumPacedRequestIntervalMs);
  const maximumUniqueNutritionObservations = maximumUpstreamAttempts
    - input.hallDiscoveryRequests
    - input.maximumMenuQueries;
  if (maximumUniqueNutritionObservations < 1) {
    throw new Error("PSU release request budget leaves no capacity for nutrition observations.");
  }
  return {
    ingestionWindowMs,
    maximumPacedRequestIntervalMs,
    maximumUpstreamAttempts,
    maximumUniqueNutritionObservations,
    maximumAttemptsPerOperation: input.maximumAttemptsPerOperation,
  };
}

const omissionSchema = z.object({ "invalid-name": z.number().int().min(0).max(PSU_RELEASE_MAXIMUM_QUERIES) }).strict();

const querySchema = z.object({
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hallId: z.string(),
  mealPeriodId: z.string(),
  sourceMeal: z.string(),
  recognizedEmpty: z.boolean(),
  itemCount: z.number().int().min(0).max(1_000),
  coverage: z.enum(["complete", "partial"]),
  sourceObservationCount: z.number().int().min(0).max(1_000),
  publishedObservationCount: z.number().int().min(0).max(1_000),
  omissions: omissionSchema,
  snapshotId: z.string().regex(/^psu:snapshot:v2:[a-f0-9]{64}$/),
  retrievedAt: z.string().datetime({ offset: true }),
}).strict();

export const psuReleaseReportSchema = z.object({
  reportVersion: z.literal("lionlog.psu-field-release-report.v2"),
  standingPolicy: z.literal(PERCENT_NAME_OMISSION_POLICY).optional(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/),
  startedAt: z.string().datetime({ offset: true }),
  completedAt: z.string().datetime({ offset: true }),
  hallIds: z.array(z.string()).length(5),
  queryCount: z.number().int().min(1).max(PSU_RELEASE_MAXIMUM_QUERIES),
  itemCount: z.number().int().min(0).max(PSU_RELEASE_MAXIMUM_ITEMS),
  coverage: z.enum(["complete", "partial"]),
  sourceObservationCount: z.number().int().min(0).max(PSU_RELEASE_MAXIMUM_ITEMS),
  publishedObservationCount: z.number().int().min(0).max(PSU_RELEASE_MAXIMUM_ITEMS),
  omissions: omissionSchema,
  requestCount: z.number().int().min(1).max(PSU_RELEASE_MAXIMUM_REQUESTS),
  nutritionRequests: z.number().int().min(0),
  nutritionCacheHits: z.number().int().min(0),
  queries: z.array(querySchema).min(1).max(PSU_RELEASE_MAXIMUM_QUERIES),
}).strict().superRefine((report, context) => {
  try { sourceDateFromIso(report.serviceDate); } catch (error) {
    context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid service date." });
  }
  if (report.hallIds.join("\u001f") !== PSU_RELEASE_HALL_IDS.join("\u001f")) {
    context.addIssue({ code: "custom", message: "Release report does not cover the exact PSU hall set." });
  }
  if (report.queryCount !== report.queries.length) {
    context.addIssue({ code: "custom", message: "Release report query count is inconsistent." });
  }
  if (report.itemCount !== report.queries.reduce((total, query) => total + query.itemCount, 0)) {
    context.addIssue({ code: "custom", message: "Release report item count is inconsistent." });
  }
  const sourceObservationCount = report.queries.reduce((total, query) => total + query.sourceObservationCount, 0);
  const publishedObservationCount = report.queries.reduce((total, query) => total + query.publishedObservationCount, 0);
  const invalidNameOmissions = report.queries.reduce((total, query) => total + query.omissions["invalid-name"], 0);
  if (
    report.sourceObservationCount !== sourceObservationCount
    || report.publishedObservationCount !== publishedObservationCount
    || report.omissions["invalid-name"] !== invalidNameOmissions
    || report.itemCount !== publishedObservationCount
  ) context.addIssue({ code: "custom", message: "Release coverage totals are inconsistent." });
  const onePercent = Math.floor(sourceObservationCount / 100);
  const allowedOmissions = report.standingPolicy === PERCENT_NAME_OMISSION_POLICY ? onePercent
    : Math.min(PSU_LEGACY_INVALID_NAME_OMISSION_LIMIT, Math.max(1, onePercent));
  if (invalidNameOmissions > allowedOmissions) {
    context.addIssue({ code: "custom", message: "Release exceeded its invalid-name omission threshold." });
  }
  if (report.coverage !== (invalidNameOmissions === 0 ? "complete" : "partial")) {
    context.addIssue({ code: "custom", message: "Release coverage status is inconsistent." });
  }
  if (Date.parse(report.startedAt) > Date.parse(report.completedAt)) {
    context.addIssue({ code: "custom", message: "Release report timestamps are out of order." });
  }
  const keys = new Set<string>();
  for (const query of report.queries) {
    const key = releaseQueryKey(query);
    if (keys.has(key)) context.addIssue({ code: "custom", message: `Duplicate release query: ${key}` });
    keys.add(key);
    if (query.serviceDate !== report.serviceDate || !PSU_RELEASE_HALL_IDS.includes(query.hallId as never)) {
      context.addIssue({ code: "custom", message: `Release query is outside the declared coverage: ${key}` });
    }
    try {
      if (getPsuMealPeriod(query.mealPeriodId).sourceValue !== query.sourceMeal) throw new Error("Meal mismatch.");
    } catch { context.addIssue({ code: "custom", message: `Release query uses an unsupported meal: ${key}` }); }
    if (query.recognizedEmpty !== (query.sourceObservationCount === 0)) {
      context.addIssue({ code: "custom", message: `Release empty status is inconsistent: ${key}` });
    }
    if (
      query.itemCount !== query.publishedObservationCount
      || query.sourceObservationCount !== query.publishedObservationCount + query.omissions["invalid-name"]
      || query.coverage !== (query.omissions["invalid-name"] === 0 ? "complete" : "partial")
      || query.omissions["invalid-name"] > 1
      || (query.sourceObservationCount > 0 && query.publishedObservationCount === 0)
    ) context.addIssue({ code: "custom", message: `Release query coverage is inconsistent: ${key}` });
    if (Date.parse(query.retrievedAt) < Date.parse(report.startedAt) || Date.parse(query.retrievedAt) > Date.parse(report.completedAt)) {
      context.addIssue({ code: "custom", message: `Release query timestamp is outside the retrieval window: ${key}` });
    }
  }
  for (const hallId of PSU_RELEASE_HALL_IDS) {
    if (!report.queries.some((query) => query.hallId === hallId)) {
      context.addIssue({ code: "custom", message: `Release has no verified meal coverage for ${hallId}.` });
    }
  }
});

export type PsuReleaseReport = z.infer<typeof psuReleaseReportSchema>;

export function buildReleaseQueries(
  serviceDate: string,
  mealsByHall: ReadonlyMap<string, readonly ParsedPsuMealOption[]>,
): readonly MenuQuery[] {
  sourceDateFromIso(serviceDate);
  const queries: MenuQuery[] = [];
  for (const hallId of PSU_RELEASE_HALL_IDS) {
    getPsuHall(hallId);
    const meals = mealsByHall.get(hallId);
    if (!meals || meals.length === 0) throw new PsuStructuralError(`No source meal options were verified for ${hallId}.`);
    for (const meal of meals) {
      if (getPsuMealPeriod(meal.mealPeriodId).sourceValue !== meal.sourceValue) {
        throw new PsuStructuralError(`Source meal option does not match ${meal.mealPeriodId}.`);
      }
      queries.push({ serviceDate, hallId, mealPeriodId: meal.mealPeriodId, venueIds: [] });
    }
  }
  if (queries.length > PSU_RELEASE_MAXIMUM_QUERIES) {
    throw new PsuStructuralError("Release query plan exceeded its bound.");
  }
  return queries;
}

export function validatePsuReleaseReport(value: unknown): PsuReleaseReport {
  const result = psuReleaseReportSchema.safeParse(value);
  if (!result.success) throw new PsuStructuralError(`Invalid PSU release report: ${z.prettifyError(result.error)}`);
  return result.data;
}

export function releaseQueryKey(query: Pick<MenuQuery, "serviceDate" | "hallId" | "mealPeriodId">): string {
  return [query.serviceDate, query.hallId, query.mealPeriodId].join("\u001f");
}

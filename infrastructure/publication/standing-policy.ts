export const STANDING_PUBLICATION_POLICY = "COMPLETE_COVERAGE_V1";
export const BOUNDED_NAME_OMISSION_POLICY = "BOUNDED_INVALID_NAME_V1";

export type StandingPublicationPolicy =
  typeof STANDING_PUBLICATION_POLICY | typeof BOUNDED_NAME_OMISSION_POLICY;

interface MenuCounts {
  coverage?: unknown;
  omissions?: { "invalid-name"?: unknown };
  sourceObservationCount?: unknown;
  publishedObservationCount?: unknown;
}

export function isStandingPublicationPolicy(value: unknown): value is StandingPublicationPolicy {
  return value === STANDING_PUBLICATION_POLICY || value === BOUNDED_NAME_OMISSION_POLICY;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// The caller must verify query and snapshot coverage independently of these aggregate limits.
export function assertStandingPublicationPolicy(options: {
  policy: unknown; operation: unknown; menu: MenuCounts;
}): void {
  const { policy, operation, menu } = options;
  const { omissions } = menu;
  const omitted = omissions?.["invalid-name"];
  const source = menu.sourceObservationCount;
  const published = menu.publishedObservationCount;
  const validOmissions = omissions && isCount(omitted) && Object.keys(omissions).length === 1
    && menu.coverage === (omitted === 0 ? "complete" : "partial");
  if (operation === "promote" && validOmissions) {
    if (policy === STANDING_PUBLICATION_POLICY && omitted === 0) return;
    if (policy === BOUNDED_NAME_OMISSION_POLICY && isCount(source) && isCount(published)
      && source - published === omitted && (source === 0 || published > 0)
      && omitted <= 2 && omitted * 100 <= source) return;
  }
  throw new Error("Automatic publication is outside the reviewed standing policy.");
}

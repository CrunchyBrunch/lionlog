import assert from "node:assert/strict";
import test from "node:test";
import { assertStandingPublicationPolicy, BOUNDED_NAME_OMISSION_POLICY, STANDING_PUBLICATION_POLICY }
  from "../infrastructure/publication/standing-policy.ts";

const partial = (source: number, omitted: number) => ({
  coverage: omitted ? "partial" : "complete",
  sourceObservationCount: source,
  publishedObservationCount: source - omitted,
  omissions: { "invalid-name": omitted },
});
const check = (menu: ReturnType<typeof partial>, policy = BOUNDED_NAME_OMISSION_POLICY as string, operation = "promote") =>
  assertStandingPublicationPolicy({ menu, policy, operation });

test("opt-in standing policy allows two invalid names and exactly one percent", () => {
  for (const [source, omitted] of [[881, 2], [200, 2], [100, 1], [0, 0], [17, 0]]) {
    assert.doesNotThrow(() => check(partial(source, omitted)));
  }
  assert.doesNotThrow(() => check(partial(881, 0), STANDING_PUBLICATION_POLICY));
});

test("standing policy rejects independent cap, ratio, coverage, count and authority violations", () => {
  for (const bad of [partial(1_000, 3), partial(199, 2), partial(99, 1), partial(1, 1),
    partial(200.5, 2), partial(-1, 0), { ...partial(200, 2), publishedObservationCount: 197 },
    { ...partial(200, 2), coverage: "complete" }, { ...partial(200, 0), coverage: "partial" },
    { ...partial(200, 2), omissions: { "invalid-name": 2, structure: 0 } },
  ]) assert.throws(() => check(bad), /standing policy/);
  assert.throws(() => check(partial(881, 2), STANDING_PUBLICATION_POLICY), /standing policy/);
  assert.throws(() => check(partial(881, 0), "UNKNOWN"), /standing policy/);
  assert.throws(() => check(partial(881, 0), BOUNDED_NAME_OMISSION_POLICY, "rollback"), /standing policy/);
});

test("V2 accepts only reconciled invalid names up to exactly one percent", () => {
  const policy = "BOUNDED_INVALID_NAME_V2";
  for (const [source, omitted] of [[881, 2], [889, 2], [878, 3], [878, 8], [800, 8], [99, 0], [0, 0]]) {
    assert.doesNotThrow(() => check(partial(source, omitted), policy));
  }
  for (const bad of [partial(878, 9), partial(799, 8), partial(99, 1),
    { ...partial(878, 8), publishedObservationCount: 869 },
    { ...partial(878, 8), coverage: "complete" },
    { ...partial(878, 8), omissions: { "invalid-name": 8, structural: 1 } },
  ]) assert.throws(() => check(bad, policy), /standing policy/);
  assert.throws(() => check(partial(878, 3)), /standing policy/);
  assert.throws(() => check(partial(878, 0), policy, "rollback"), /standing policy/);
});

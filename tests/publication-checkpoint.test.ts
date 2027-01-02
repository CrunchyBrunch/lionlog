import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import incidentHistory from "../infrastructure/publication/pages-incident-history.json" with { type: "json" };
import {
  validatePublicationCheckpoint,
  assertCheckpointRunBoundary,
  loadPublicationCheckpoint,
  appendPublicationCheckpoint,
  preparePublicationCheckpoint,
  observeCheckpointPublicProof,
  assertCheckpointPublicProof,
  isResolvedPublishedPredecessor,
  assertReviewedEmptyPagesStatusBoundary,
} from "../scripts/publication-checkpoint.ts";
import { createFlatReceipt, isReviewedIncidentPredecessor, verifyFinalState, type Incident, type PriorAttemptEvidence } from "../scripts/supported-pages-control.ts";
import { expectedPublicPublication, validateReceiptlessIncident, type ReceiptlessIncident } from "../scripts/receiptless-publication.ts";
import { assertStagingFailure } from "../scripts/staging-failure.ts";
import { collectPagesAttemptHistory } from "../scripts/collect-pages-attempt-history.ts";
import { advanceRefreshCheckpoint, assertTrustedWriterEnvironment } from "../scripts/advance-refresh-checkpoint.ts";
import { assertTrustedBootstrapEnvironment } from "../scripts/bootstrap-publication-checkpoint.ts";
import { BOUNDED_NAME_OMISSION_POLICY, PERCENT_NAME_OMISSION_POLICY, STANDING_PUBLICATION_POLICY }
  from "../infrastructure/publication/standing-policy.ts";
import { validateKnownGoodReceipt } from "../scripts/supported-pages-release.ts";
import { validatePublicationReleaseManifest } from "../infrastructure/publication/release-contract.ts";
import * as bootstrapScript from "../scripts/bootstrap-publication-checkpoint.ts";
import * as checkpointExports from "../scripts/publication-checkpoint.ts";

const sha = "a".repeat(40);
const source = "b".repeat(40);
const digest = `sha256:${"c".repeat(64)}`;
const releaseId = "d".repeat(64);
const manifestSha = "e".repeat(64);
const receipt = {
  receiptVersion: "lionlog.pages-flat-receipt.v1",
  workflow: { runId: 10, runAttempt: 1, sha },
  candidate: { sourceSha: source, artifactId: 20, artifactDigest: digest, manifestSha256: manifestSha },
  release: { id: releaseId },
  official: { submissionStarted: true, result: "success", pageUrl: "https://crunchybrunch.github.io/lionlog/" },
  public: { markerVerified: true, inventoryVerified: true, browserVerified: true },
  knownGood: true,
  unresolved: false,
};
const receiptBytes = Buffer.from(`${JSON.stringify(receipt)}\n`);
const state = { commitSha: "f".repeat(40), parentSha: "1".repeat(40), writerId: 123, verified: true };
const checkpoint = {
  checkpointVersion: "lionlog.pages-publication-checkpoint.v1",
  repository: { id: 1_346_360_244, name: "CrunchyBrunch/lionlog" },
  branch: "refs/heads/lionlog-publication-state",
  writerId: 123,
  stateParentSha: state.parentSha,
  boundary: { runId: 10, runAttempt: 1, workflowSha: sha },
  publication: {
    releaseId, sourceSha: source, candidateArtifactId: 20, candidateArtifactDigest: digest,
    manifestSha256: manifestSha, receiptArtifactId: 30, receiptArtifactDigest: digest,
    receiptSha256: createHash("sha256").update(receiptBytes).digest("hex"),
  },
  history: { sha256: "2".repeat(64), coveredReruns: [] },
};

test("reviewed empty Pages status needs the exact later known-good boundary", () => {
  const prior = { runId: 36900859358, runAttempt: 1,
    workflowSha: "5be205a42930f69424d0854443b4fa4f35c237bd",
    publishedResolution: { pagesStatusCompatibility: "reviewed-oct01-empty" as const } };
  const later = { runId: 41072714284, runAttempt: 1,
    workflowSha: "30a070a2346e3f6015be5c79e93495a9d52ba67b", publishedResolution: null };
  const exact = { boundary: { runId: later.runId, runAttempt: 1, workflowSha: later.workflowSha },
    publication: { sourceSha: later.workflowSha,
      releaseId: "86c0bb964368c5f0ebec53e4b68e5f955460a0a285d3a4845106d5b81992d8f7" } };
  assert.doesNotThrow(() => assertReviewedEmptyPagesStatusBoundary([prior, later], exact));
  assert.throws(() => assertReviewedEmptyPagesStatusBoundary([prior], exact), /later known-good/);
  assert.throws(() => assertReviewedEmptyPagesStatusBoundary([prior, later], {
    ...exact, boundary: { ...exact.boundary, runId: 41072714285 },
  }), /later known-good/);
  assert.throws(() => assertReviewedEmptyPagesStatusBoundary([prior, later], {
    ...exact, publication: { ...exact.publication, releaseId: "f".repeat(64) },
  }), /later known-good/);
  assert.throws(() => assertReviewedEmptyPagesStatusBoundary([{ ...prior, runAttempt: 2 }, later], exact),
    /historical/);
  assert.throws(() => assertReviewedEmptyPagesStatusBoundary([prior, prior, later], exact), /historical/);
});

test("reviewed legacy and unknown incidents require their exact historical evidence", () => {
  for (const record of incidentHistory.incidents.slice(0, 3)) {
    const attempt = {
      runId: record.runId, runAttempt: record.runAttempt, workflowSha: record.workflowSha,
      status: record.collectorEvidence.status, conclusion: record.collectorEvidence.conclusion,
      jobsComplete: true, finalGateConclusion: null, submissionBoundaryConclusion: null,
      deploymentConclusion: null, incidentEvidence: structuredClone(record.collectorEvidence),
      legacyEvidence: "legacyEvidence" in record ? record.legacyEvidence : { validationFailure: null, deploymentBoundary: null },
      receipt: null, publishedResolution: null,
    } as PriorAttemptEvidence;
    const contract = record as unknown as Incident;
    assert.equal(isReviewedIncidentPredecessor(attempt, contract, new Date("2026-11-01")), true);
    assert.equal(isReviewedIncidentPredecessor({ ...attempt, incidentEvidence: {
      ...attempt.incidentEvidence!, jobs: attempt.incidentEvidence!.jobs.slice(1),
    } }, contract, new Date("2026-11-01")), false);
    assert.equal(isReviewedIncidentPredecessor({ ...attempt, receipt: { artifactId: 1 } as PriorAttemptEvidence["receipt"] },
      contract, new Date("2026-11-01")), false);
    assert.equal(isReviewedIncidentPredecessor(attempt, { ...contract, outcome: "unreviewed" } as unknown as Incident,
      new Date("2026-11-01")), false);
  }
});

test("strict checkpoint collector accepts only the exact reviewed legacy job graph", async () => {
  const record = incidentHistory.incidents[0];
  const jobs = record.collectorEvidence.jobs.map((job) => ({
    id: job.jobId, run_id: job.runId, run_attempt: job.runAttempt, head_sha: job.headSha,
    name: job.jobName, status: job.jobStatus, conclusion: job.jobConclusion,
    steps: job.steps.map((step) => ({ number: step.stepNumber, name: step.stepName,
      status: step.stepStatus, conclusion: step.stepConclusion })),
  }));
  const fetchFor = (tamper: boolean): typeof fetch => async (input) => {
    const url = String(input);
    if (url.includes("/actions/workflows/347992874/runs?")) return json({ total_count: 1,
      workflow_runs: [{ id: record.runId, run_attempt: 1 }] });
    if (url.includes(`/actions/runs/${record.runId}/artifacts?`)) return json({ total_count: 0, artifacts: [] });
    if (url.includes(`/actions/runs/${record.runId}/attempts/1/jobs?`)) {
      const copy = structuredClone(jobs);
      if (tamper) copy[0].steps[0].name = "unreviewed step";
      return json({ total_count: copy.length, jobs: copy });
    }
    if (url.includes(`/actions/runs/${record.runId}/attempts/1`)) return json({
      id: record.runId, workflow_id: 347_992_874, run_attempt: 1,
      path: ".github/workflows/deploy-github-pages.yml", event: "workflow_dispatch",
      head_branch: "main", head_sha: record.workflowSha,
      status: "completed", conclusion: "failure",
    });
    return new Response("missing", { status: 404 });
  };
  const options = { repository: "CrunchyBrunch/lionlog", currentRunId: Number.MAX_SAFE_INTEGER,
    token: "fixture", incidentHistory: { historyVersion: incidentHistory.historyVersion, incidents: [record] },
    strictCheckpointEvidence: true, now: new Date("2026-11-01") };
  assert.equal((await collectPagesAttemptHistory({ ...options, fetchImpl: fetchFor(false) }))[0].runId, record.runId);
  await assert.rejects(collectPagesAttemptHistory({ ...options, fetchImpl: fetchFor(true) }), /incident|step|evidence/i);
  await assert.rejects(collectPagesAttemptHistory({ ...options,
    incidentHistory: { historyVersion: incidentHistory.historyVersion, incidents: [] }, fetchImpl: fetchFor(false) }),
  /graph|job|step/i);
});

test("October 30 retained publication inputs bind a historical source to a distinct pinned bootstrap revision", () => {
  const promotionSha = "30a070a2346e3f6015be5c79e93495a9d52ba67b";
  const runId = 41_072_714_284;
  const implementationSha = "f".repeat(40);
  const receiptValue = JSON.parse(readFileSync(new URL("./fixtures/oct30-checkpoint/pages-receipt.json", import.meta.url), "utf8"));
  const manifestBytes = Buffer.from(readFileSync(
    new URL("./fixtures/oct30-checkpoint/release-manifest.json", import.meta.url), "utf8").replaceAll("\r\n", "\n"));
  const manifest = validatePublicationReleaseManifest(JSON.parse(manifestBytes.toString("utf8")));
  const retainedReceipt = validateKnownGoodReceipt(receiptValue);
  const authority = {
    repository: "CrunchyBrunch/lionlog", eventName: "workflow_dispatch",
    workflowRef: "CrunchyBrunch/lionlog/.github/workflows/bootstrap-publication-checkpoint.yml@refs/heads/lionlog-production",
    ref: "refs/heads/lionlog-production", sha: implementationSha, runAttempt: 1, activation: "",
    productionRef: "refs/heads/lionlog-production", productionSha: implementationSha,
    writerId: 123, expectedRunId: runId, expectedRootSha: "02b8c312e8ce22f03dd91b96481a416571f519d1",
    expectedSourceSha: promotionSha,
  };
  assert.doesNotThrow(() => assertTrustedBootstrapEnvironment(authority));
  const run = { id: runId, run_attempt: 1, status: "completed", conclusion: "success",
    head_sha: promotionSha, head_branch: "main", event: "workflow_dispatch",
    path: ".github/workflows/deploy-github-pages.yml" };
  bootstrapScript.assertManualBootstrapPromotionRun(run, runId, promotionSha);
  assert.equal(receiptValue.workflow.runId, runId);
  assert.equal(retainedReceipt.workflow.sha, promotionSha);
  assert.equal(receiptValue.candidate.sourceSha, manifest.source.commitSha);
  assert.equal(retainedReceipt.candidate.manifestSha256,
    createHash("sha256").update(manifestBytes).digest("hex"));
  assert.throws(() => assertTrustedBootstrapEnvironment({ ...authority, sha: promotionSha }), /pin/i);
  assert.throws(() => bootstrapScript.assertManualBootstrapPromotionRun({ ...run, head_sha: implementationSha },
    runId, promotionSha), /exact completed manual promotion/i);
});

test("bootstrap may carry a reviewed published incident only before a later known-good boundary", () => {
  const historical = {
    runId: 36900859358, runAttempt: 1, workflowSha: sha, status: "completed", conclusion: "failure",
    jobsComplete: true, finalGateConclusion: "success", submissionBoundaryConclusion: "success",
    deploymentConclusion: "success", incidentEvidence: { reviewed: true },
    receipt: { artifactId: 30, artifactDigest: digest, content: {
      workflow: { runId: 36900859358, runAttempt: 1 }, knownGood: false, unresolved: true,
      public: { browserVerified: false },
    } },
    publishedResolution: { runId: 36900859358, runAttempt: 1, workflowSha: sha,
      receiptArtifactId: 30, receiptArtifactDigest: digest },
  } as unknown as PriorAttemptEvidence;
  assert.equal(isResolvedPublishedPredecessor(historical), true);
  assert.equal(isResolvedPublishedPredecessor({ ...historical, publishedResolution: null }), false);
  assert.equal(isResolvedPublishedPredecessor({ ...historical, receipt: {
    ...historical.receipt!, content: { ...historical.receipt!.content, knownGood: true },
  } }), false);
});

function validated(overrides: Record<string, unknown> = {}, alternateReceipt = receiptBytes) {
  return validatePublicationCheckpoint({
    checkpoint: { ...structuredClone(checkpoint), ...overrides },
    receiptBytes: alternateReceipt,
    state,
    authorizedWriterId: 123,
  });
}

test("checkpoint binds exact writer, repository, source, receipt and Git parent", () => {
  assert.equal(validated().boundary.runId, 10);
  assert.throws(() => validated({ writerId: 124 }), /writer/i);
  assert.throws(() => validated({ repository: { id: 1, name: "other/repo" } }), /repository/i);
  assert.throws(() => validated({ stateParentSha: "3".repeat(40) }), /parent/i);
  assert.throws(() => validated({ publication: { ...checkpoint.publication, sourceSha: "4".repeat(40) } }), /source|receipt/i);
  assert.throws(() => validated({}, Buffer.from(JSON.stringify({ ...receipt, public: { ...receipt.public, browserVerified: false } }))), /receipt/i);
});

test("checkpoint boundary detects later reruns of covered runs and missing boundary", () => {
  const accepted = validated();
  assertCheckpointRunBoundary(accepted, [
    { id: 9, run_attempt: 1 }, { id: 10, run_attempt: 1 }, { id: 11, run_attempt: 1 },
  ]);
  assert.throws(() => assertCheckpointRunBoundary(accepted, [{ id: 9, run_attempt: 1 }, { id: 11, run_attempt: 1 }]), /boundary/i);
  assert.throws(() => assertCheckpointRunBoundary(accepted, [{ id: 10, run_attempt: 2 }]), /rerun|boundary/i);
  assert.throws(() => assertCheckpointRunBoundary(accepted, [{ id: 9, run_attempt: 2 }, { id: 10, run_attempt: 1 }]), /rerun/i);
});

test("collector skips expired covered artifacts but blocks a later cancelled attempt", async () => {
  const requested: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.includes("/actions/workflows/347992874/runs?")) {
      return json({ total_count: 2, workflow_runs: [{ id: 10, run_attempt: 1 }, { id: 11, run_attempt: 1 }] });
    }
    if (url.includes("/actions/runs/10/attempts/1") && !url.includes("/jobs")) {
      return json({ id: 10, workflow_id: 347_992_874, run_attempt: 1,
        path: ".github/workflows/deploy-github-pages.yml", event: "workflow_dispatch", head_branch: "main",
        head_sha: sha, status: "completed", conclusion: "success" });
    }
    if (url.includes("/actions/runs/10/")) throw new Error("Covered receipt or jobs were fetched");
    if (url.includes("/actions/runs/11/artifacts?")) return json({ total_count: 0, artifacts: [] });
    if (url.includes("/actions/runs/11/attempts/1/jobs?")) return json({ total_count: 1, jobs: [{
      id: 110, name: "deploy", run_id: 11, run_attempt: 1, head_sha: sha,
      status: "completed", conclusion: "cancelled", steps: [],
    }] });
    if (url.includes("/actions/runs/11/attempts/1")) {
      return json({ id: 11, workflow_id: 347_992_874, run_attempt: 1,
        path: ".github/workflows/deploy-github-pages.yml", event: "workflow_dispatch", head_branch: "main",
        head_sha: sha, status: "completed", conclusion: "cancelled" });
    }
    return new Response("missing", { status: 404 });
  };
  await assert.rejects(collectPagesAttemptHistory({
    repository: "CrunchyBrunch/lionlog", currentRunId: 12, token: "fixture",
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    checkpoint: validated(), fetchImpl,
  }), /job graph|unsupported terminal/);
  assert.ok(!requested.some((url) => url.includes("/actions/runs/10/artifacts")));
});

test("checkpoint collector fails on later ambiguous receipts and incomplete run pagination", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const base: typeof fetch = async (input, init) => String(input).includes("/actions/runs/11/artifacts?")
    ? json({ total_count: 2, artifacts: [
      { id: 31, name: "lionlog-pages-receipt-11-1" }, { id: 32, name: "lionlog-pages-receipt-11-1" },
    ] }) : fixture.fetchImpl(input, init);
  const options = { repository: "CrunchyBrunch/lionlog", currentRunId: 12, token: "fixture",
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] }, checkpoint: validated() };
  await assert.rejects(collectPagesAttemptHistory({ ...options, fetchImpl: base }), /ambiguous flat receipt/);
  await assert.rejects(collectPagesAttemptHistory({ ...options, fetchImpl: async (input, init) => {
    if (String(input).includes("/actions/workflows/347992874/runs?")) {
      return json({ total_count: 3, workflow_runs: [{ id: 10, run_attempt: 1 }, { id: 11, run_attempt: 1 }] });
    }
    return base(input, init);
  } }), /ended before|history/);
});

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

test("state reader verifies committed data-only tree, signed writer, and exact receipt bytes", async () => {
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: stateFetch() });
  assert.equal(loaded.commitSha, state.commitSha);
  assert.equal(loaded.checkpoint.publication.releaseId, releaseId);
  await assert.rejects(loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ writerId: 456 }) }), /writer/i);
  await assert.rejects(loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ repositoryId: 1 }) }), /repository/i);
  await assert.rejects(loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ receiptBytes: Buffer.from("{}") }) }), /receipt|blob/i);
});

test("state reader accepts the approved App bot author with GitHub's distinct verified committer", async () => {
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ committerId: 999 }) });
  assert.equal(loaded.checkpoint.writerId, 123);
  await assert.rejects(loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ writerId: 456, committerId: 999 }) }), /writer/i);
});

test("App writer rejects an installation for another repository before any state mutation", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  let mutations = 0;
  const stateApi = stateFetch({ installationRepositoryId: 7,
    onGraphql() { mutations += 1; return json({ errors: [{ message: "must not write" }] }); } });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/")
    || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
  await assert.rejects(appendPublicationCheckpoint({
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, expectedParentSha: state.commitSha,
    token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication", fetchImpl,
  }), /installation|repository/i);
  assert.equal(mutations, 0);
});

test("checkpoint manifest remains usable after the candidate artifact expires", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const proposal = await preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    previous: validated(), incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  });
  const options = { commitSha: "7".repeat(40), parentSha: state.commitSha,
    checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes };
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ ...options, manifestBytes: fixture.manifestBytes }) });
  assert.deepEqual(loaded.manifestBytes, fixture.manifestBytes);
  await assert.rejects(loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ ...options, manifestBytes: Buffer.from("altered") }) }), /manifest.*digest/i);
});

test("state append requires the expected parent and rejects an atomic update race", async () => {
  let updateBody: Record<string, unknown> | null = null;
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const stateApi = stateFetch({ onGraphql(body) { updateBody = body; return json({ errors: [{ message: "expectedHeadOid no longer matches" }] }); } });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") || String(input).includes("/actions/")
    ? fixture.fetchImpl(input, init) : stateApi(input, init);
  await assert.rejects(appendPublicationCheckpoint({
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, expectedParentSha: state.commitSha,
    token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication", fetchImpl,
  }), /expected-parent/i);
  assert.equal(((updateBody! as { variables: { input: { expectedHeadOid: string } } }).variables.input).expectedHeadOid, state.commitSha);
  await assert.rejects(appendPublicationCheckpoint({
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, expectedParentSha: "9".repeat(40),
    token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication", fetchImpl,
  }), /parent/i);
});

test("state append checks public bytes, retains the exact manifest, and rereads the new signed commit", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  let tip = state.commitSha;
  let parent = state.parentSha;
  let storedCheckpoint: unknown = checkpoint;
  let storedReceipt = receiptBytes;
  let storedManifest: Buffer | undefined;
  let additions: Array<{ path: string; contents: string }> = [];
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: () => parent,
    checkpointValue: () => storedCheckpoint, receiptBytes: () => storedReceipt,
    manifestBytes: () => storedManifest,
    onGraphql(body) {
      const input = (body.variables as { input: { branch: unknown; expectedHeadOid: string;
        fileChanges: { additions: Array<{ path: string; contents: string }> } } }).input;
      assert.deepEqual(input.branch, { repositoryNameWithOwner: "CrunchyBrunch/lionlog",
        branchName: "lionlog-publication-state" });
      assert.equal(input.expectedHeadOid, state.commitSha);
      additions = input.fileChanges.additions;
      storedCheckpoint = JSON.parse(Buffer.from(additions[0].contents, "base64").toString("utf8"));
      storedReceipt = Buffer.from(additions[1].contents, "base64");
      storedManifest = Buffer.from(additions[2].contents, "base64");
      parent = tip;
      tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } });
    },
  });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") || String(input).includes("/actions/")
    ? fixture.fetchImpl(input, init) : stateApi(input, init);
  const committed = await appendPublicationCheckpoint({ incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes,
    expectedParentSha: state.commitSha, token: "fixture", authorizedWriterId: 123,
    authorizedAppSlug: "lionlog-publication", fetchImpl });
  assert.equal(committed, "7".repeat(40));
  assert.deepEqual(additions.map((entry) => entry.path), ["checkpoint.json", "receipt.json", "manifest.json"]);
  assert.equal((storedCheckpoint as { boundary: { runId: number } }).boundary.runId, 11);
  assert.deepEqual(Buffer.from(additions[1].contents, "base64"), storedReceipt);
  assert.deepEqual(storedManifest, fixture.manifestBytes);
  await assert.rejects(appendPublicationCheckpoint({ incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, expectedParentSha: tip, token: "fixture", authorizedWriterId: 123,
    authorizedAppSlug: "lionlog-publication", fetchImpl }),
  /no completed publication attempt|newer distinct|boundary/i);
});

test("post-success writer advances only the exact terminal pinned run", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64), sourceShaValue: sha });
  let tip = state.commitSha;
  let parent = state.parentSha;
  let storedCheckpoint: unknown = checkpoint;
  let storedReceipt = receiptBytes;
  let storedManifest: Buffer | undefined;
  let mutations = 0;
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: () => parent,
    checkpointValue: () => storedCheckpoint, receiptBytes: () => storedReceipt,
    manifestBytes: () => storedManifest,
    onGraphql(body) {
      mutations += 1;
      const additions = (body.variables as { input: { fileChanges: { additions: Array<{ path: string; contents: string }> } } }).input.fileChanges.additions;
      storedCheckpoint = JSON.parse(Buffer.from(additions[0].contents, "base64").toString("utf8"));
      storedReceipt = Buffer.from(additions[1].contents, "base64");
      storedManifest = Buffer.from(additions[2].contents, "base64");
      parent = tip;
      tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } });
    } });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") || String(input).includes("/actions/")
    ? fixture.fetchImpl(input, init) : stateApi(input, init);
  const options = { token: "fixture", writerId: 123, appSlug: "lionlog-publication", productionRef: "refs/heads/lionlog-production",
    productionSha: sha, expectedRunId: 11, manifestBytes: fixture.manifestBytes,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] }, fetchImpl };
  await assert.rejects(advanceRefreshCheckpoint({ ...options, expectedRunId: 12 }), /terminal promotion differs/);
  assert.equal(mutations, 0);
  assert.equal(await advanceRefreshCheckpoint(options), "7".repeat(40));
  assert.equal((storedCheckpoint as { boundary: { runId: number } }).boundary.runId, 11);
  assert.deepEqual(storedManifest, fixture.manifestBytes);
});

test("post-success writer rejects a newer recollected boundary before any state write", async () => {
  const f11 = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64), sourceShaValue: sha });
  const f12 = publicationFixture({ runId: 12, releaseIdValue: "f".repeat(64), sourceShaValue: sha });
  const scenario = (mutateCaller: boolean) => {
    let historyReads = 0;
    let writes = 0;
    const stateApi = stateFetch({ onGraphql() { writes += 1; return json({ errors: [{ message: "write was forbidden" }] }); } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (mutateCaller && url.endsWith("/repos/CrunchyBrunch/lionlog")) {
        options.expectedRunId = 12;
      }
      if (url.includes("/actions/workflows/347992874/runs?")) {
        historyReads += 1;
        if (mutateCaller || historyReads >= 2) return json({ total_count: 3,
          workflow_runs: [10, 11, 12].map((id) => ({ id, run_attempt: 1 })) });
      }
      if (url.startsWith("https://crunchybrunch.github.io/") || url.includes("/actions/")) {
        const fixture = url.includes("/runs/12/") || url.includes("/artifacts/32/") ? f12 : f11;
        return fixture.fetchImpl(input, init);
      }
      return stateApi(input, init);
    };
    const options: Parameters<typeof advanceRefreshCheckpoint>[0] = { token: "fixture", writerId: 123,
      appSlug: "lionlog-publication", productionRef: "refs/heads/lionlog-production",
      productionSha: sha, expectedRunId: 11, manifestBytes: Buffer.from(f11.manifestBytes),
      incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] }, fetchImpl };
    return { options, fetchImpl, writes: () => writes, historyReads: () => historyReads };
  };
  for (const mutateCaller of [false, true]) {
    const testCase = scenario(mutateCaller);
    await assert.rejects(advanceRefreshCheckpoint(testCase.options), /terminal promotion|expected|bound|manifest|write was forbidden/i);
    assert.equal(testCase.writes(), 0, "recollected drift must not reach GraphQL");
    assert.ok(testCase.historyReads() >= (mutateCaller ? 1 : 2));
  }
});

/** A post-success writer run against scripted public reads, with a clock that moves only when the writer waits. */
function settlingWriter(publicFault: (call: { path: string; pass: number; elapsedMs: number }) => Response | undefined) {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64), sourceShaValue: sha });
  let tip = state.commitSha;
  let parent = state.parentSha;
  let storedCheckpoint: unknown = checkpoint;
  let storedReceipt = receiptBytes;
  let storedManifest: Buffer | undefined;
  let mutations = 0;
  let elapsedMs = 0;
  const waits: number[] = [];
  const reads: string[] = [];
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: () => parent,
    checkpointValue: () => storedCheckpoint, receiptBytes: () => storedReceipt, manifestBytes: () => storedManifest,
    onGraphql(body) {
      mutations += 1;
      const additions = (body.variables as { input: { fileChanges: { additions: Array<{ contents: string }> } } }).input.fileChanges.additions;
      storedCheckpoint = JSON.parse(Buffer.from(additions[0].contents, "base64").toString("utf8"));
      storedReceipt = Buffer.from(additions[1].contents, "base64");
      storedManifest = Buffer.from(additions[2].contents, "base64");
      parent = tip;
      tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } });
    } });
  const site = "https://crunchybrunch.github.io/lionlog/";
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(site)) {
      const path = url.slice(site.length);
      reads.push(path);
      const fault = publicFault({ path, pass: waits.length + 1, elapsedMs });
      if (!fault) return fixture.fetchImpl(input, init);
      Object.defineProperty(fault, "url", { value: url });
      return fault;
    }
    return url.includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
  };
  const run = () => advanceRefreshCheckpoint({ token: "fixture", writerId: 123, appSlug: "lionlog-publication",
    productionRef: "refs/heads/lionlog-production", productionSha: sha, expectedRunId: 11,
    manifestBytes: fixture.manifestBytes,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] }, fetchImpl,
    clock: { now: () => elapsedMs, sleep: async (ms) => { waits.push(ms); elapsedMs += ms; } } });
  return { run, waits, reads, mutations: () => mutations, elapsedMs: () => elapsedMs,
    boundary: () => (storedCheckpoint as { boundary: { runId: number } }).boundary.runId };
}

test("post-success writer waits out a stale edge copy and then proves one complete public pass", async () => {
  // December 27: the marker matched, then the inventory read of the same URL returned other bytes.
  const seen = new Map<number, number>();
  const writer = settlingWriter(({ path, pass }) => {
    if (path !== "release.json" || pass > 2) return undefined;
    seen.set(pass, (seen.get(pass) ?? 0) + 1);
    return seen.get(pass) === 2 ? new Response("{}", { headers: { "content-type": "application/json" } }) : undefined;
  });
  assert.equal(await writer.run(), "7".repeat(40));
  assert.equal(writer.boundary(), 11);
  assert.equal(writer.mutations(), 1);
  assert.equal(writer.waits.length, 2);
  // Nothing carries over: the proposal and the append each end with marker, all five files, marker.
  const complete = ["release.json", ".nojekyll", "index.html", "release.json", "robots.txt", "sw.js", "release.json"];
  assert.deepEqual(writer.reads.slice(-14), [...complete, ...complete]);
});

test("post-success writer recovers from one unavailable public file", async () => {
  const writer = settlingWriter(({ path, pass }) => path === "sw.js" && pass === 1
    ? new Response("unavailable", { status: 503 }) : undefined);
  assert.equal(await writer.run(), "7".repeat(40));
  assert.equal(writer.waits.length, 1);
  assert.equal(writer.mutations(), 1);
});

test("post-success writer never records a release the public site does not serve", async () => {
  const writer = settlingWriter(({ path }) => path === "sw.js" ? new Response("other") : undefined);
  await assert.rejects(writer.run(), /identity mismatch: sw\.js/);
  assert.equal(writer.mutations(), 0);
  assert.equal(writer.boundary(), 10);
  // Pages serves files with max-age=600, and the writer job stops at 20 minutes.
  assert.ok(writer.elapsedMs() >= 10 * 60_000, "the wait must outlast one Pages cache lifetime");
  assert.ok(writer.elapsedMs() <= 12 * 60_000, "the wait must end well inside the job timeout");
});

test("post-success writer rejects a pass whose closing marker names another release", async () => {
  // Every pass reads the marker three times: before, in the inventory and after.
  let markerReads = 0;
  const writer = settlingWriter(({ path }) => {
    if (path !== "release.json") return undefined;
    markerReads += 1;
    return markerReads % 3 !== 0 ? undefined : new Response(JSON.stringify({
      markerVersion: "lionlog.pages-release-marker.v1", releaseId, releaseKind: "first-release-recovery",
      sourceCommitSha: sha, serviceDate: null, catalogSha256: null, shellRevision: sha,
      generatedAt: "2026-10-13T12:00:00.000Z",
    }), { headers: { "content-type": "application/json" } });
  });
  await assert.rejects(writer.run(), /drifted during inventory verification/);
  assert.equal(writer.mutations(), 0);
});

test("post-success writer spends one shared wait across its proposal and its append", async () => {
  // The proposal settles late; the append then sees the site regress for good.
  let proposals = 0;
  const writer = settlingWriter(({ path, elapsedMs }) => {
    if (elapsedMs < 8 * 60_000) return path === "index.html" ? new Response("stale") : undefined;
    if (path === "sw.js") proposals += 1;
    return path === "sw.js" && proposals > 1 ? new Response("other") : undefined;
  });
  await assert.rejects(writer.run(), /identity mismatch: sw\.js/);
  assert.equal(writer.mutations(), 0);
  assert.ok(writer.elapsedMs() <= 12 * 60_000, "the append must not start a second full wait");
});

test("writer authority accepts only first-attempt dispatch on the approved production workflow revision", () => {
  const valid = { repository: "CrunchyBrunch/lionlog", eventName: "workflow_dispatch",
    workflowRef: "CrunchyBrunch/lionlog/.github/workflows/advance-refresh-checkpoint.yml@refs/heads/lionlog-production",
    ref: "refs/heads/lionlog-production", sha, runAttempt: 1,
    activation: "ENABLE_AUTOMATIC_LIONLOG_REFRESH", productionRef: "refs/heads/lionlog-production",
    productionSha: sha, writerId: 123, expectedRunId: 11 };
  assert.doesNotThrow(() => assertTrustedWriterEnvironment(valid));
  for (const changed of [{ eventName: "workflow_run", ref: "refs/heads/main" },
    { workflowRef: valid.workflowRef.replace("lionlog-production", "main") },
    { sha: "b".repeat(40) }, { productionSha: "b".repeat(40) },
    { runAttempt: 2 }, { activation: "" }, { expectedRunId: 0 }]) {
    assert.throws(() => assertTrustedWriterEnvironment({ ...valid, ...changed }), /writer|workflow|production|pin|attempt|inactive/i);
  }
});

test("append rejects a parent changed during the final ref read without posting a mutation", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  let tip = state.commitSha;
  let refReads = 0;
  let posts = 0;
  const options = { incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, expectedParentSha: state.commitSha,
    token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication",
    fetchImpl: undefined as unknown as typeof fetch };
  const stateApi = stateFetch({ commitSha: () => tip, checkpointValue: checkpoint, receiptBytes,
    onGraphql() { posts += 1; tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } }); } });
  options.fetchImpl = (input, init) => {
    const url = String(input);
    if (url.includes("/git/ref/heads/lionlog-publication-state") && ++refReads === 3) {
      tip = "9".repeat(40);
      options.expectedParentSha = tip;
    }
    return url.startsWith("https://crunchybrunch.github.io/") || url.includes("/actions/")
      ? fixture.fetchImpl(input, init) : stateApi(input, init);
  };
  await assert.rejects(appendPublicationCheckpoint(options), /parent|state branch|drift|moved/i);
  assert.equal(posts, 0);
});

test("append refuses a caller-edited history digest before any state mutation", async () => {
  const fixture = publicationFixture();
  const proposal = await preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  });
  proposal.checkpoint.history.sha256 = "0".repeat(64);
  let tip = state.commitSha;
  let mutations = 0;
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: state.commitSha,
    checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes,
    onGraphql() { mutations += 1; tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } }); },
  });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/")
    ? fixture.fetchImpl(input, init) : stateApi(input, init);
  await assert.rejects(appendPublicationCheckpoint({ ...proposal, manifestBytes: fixture.manifestBytes,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    expectedParentSha: state.commitSha, token: "fixture", authorizedWriterId: 123,
    authorizedAppSlug: "lionlog-publication", fetchImpl }), /history|checkpoint|proposal/i);
  assert.equal(mutations, 0);
});

function stateFetch(options: {
  writerId?: number; botId?: number; committerId?: number; repositoryId?: number; installationRepositoryId?: number;
  rootParents?: ReadonlyArray<{ readonly sha: string }>; rootCommitSha?: string; rootTreeSha?: string;
  rootTreeNotFound?: boolean;
  receiptBytes?: Buffer | (() => Buffer);
  manifestBytes?: Buffer | (() => Buffer | undefined);
  commitSha?: string | (() => string); parentSha?: string | (() => string); checkpointValue?: unknown | (() => unknown);
  onGraphql?: (body: Record<string, unknown>) => Response;
} = {}): typeof fetch {
  const gitBlobSha = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  return async (input, init) => {
    const url = String(input);
    const commitSha = typeof options.commitSha === "function" ? options.commitSha() : options.commitSha ?? state.commitSha;
    const parentSha = typeof options.parentSha === "function" ? options.parentSha() : options.parentSha ?? state.parentSha;
    const storedCheckpoint = typeof options.checkpointValue === "function" ? (options.checkpointValue as () => unknown)() : options.checkpointValue ?? checkpoint;
    const storedReceipt = typeof options.receiptBytes === "function" ? options.receiptBytes() : options.receiptBytes ?? receiptBytes;
    const files = new Map([["checkpoint.json", Buffer.from(`${JSON.stringify(storedCheckpoint)}\n`)], ["receipt.json", storedReceipt]]);
    const storedManifest = typeof options.manifestBytes === "function" ? options.manifestBytes() : options.manifestBytes;
    if (storedManifest) files.set("manifest.json", storedManifest);
    if (url.endsWith("/graphql")) return options.onGraphql?.(JSON.parse(String(init?.body))) ?? json({ errors: [{ message: "race" }] });
    if (url.endsWith("/installation/repositories?per_page=100")) return json({ total_count: 1,
      repositories: [{ id: options.installationRepositoryId ?? 1_346_360_244, full_name: "CrunchyBrunch/lionlog" }] });
    if (url.endsWith("/users/lionlog-publication%5Bbot%5D")) return json({ id: options.botId ?? options.writerId ?? 123,
      login: "lionlog-publication[bot]", type: "Bot" });
    if (url.endsWith("/repos/CrunchyBrunch/lionlog")) return json({ id: options.repositoryId ?? 1_346_360_244, full_name: "CrunchyBrunch/lionlog" });
    if (url.endsWith("/git/ref/heads/lionlog-publication-state")) {
      return json({ ref: "refs/heads/lionlog-publication-state", object: { type: "commit", sha: commitSha } });
    }
    if (url.endsWith(`/commits/${state.parentSha}`)) {
      return json({ sha: options.rootCommitSha ?? state.parentSha, parents: options.rootParents ?? [],
        commit: { tree: { sha: options.rootTreeSha ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904" } } });
    }
    if (url.endsWith(`/git/trees/${options.rootTreeSha ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904"}`)) {
      return options.rootTreeNotFound === false
        ? json({ sha: options.rootTreeSha ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904", truncated: false, tree: [] })
        : new Response("Not Found", { status: 404 });
    }
    if (url.endsWith(`/commits/${commitSha}`)) {
      return json({ sha: commitSha, author: { id: options.writerId ?? 123 }, committer: { id: options.committerId ?? options.writerId ?? 123 },
        parents: [{ sha: parentSha }], commit: { verification: { verified: true }, tree: { sha: "6".repeat(40) } } });
    }
    if (url.endsWith(`/git/trees/${"6".repeat(40)}`)) {
      return json({ sha: "6".repeat(40), truncated: false, tree: [...files].map(([name, bytes]) =>
        ({ path: name, type: "blob", mode: "100644", sha: gitBlobSha(bytes) })) });
    }
    for (const [name, bytes] of files) {
      if (url.includes(`/contents/${name}?ref=${commitSha}`)) {
        return json({ path: name, type: "file", encoding: "base64", sha: gitBlobSha(bytes),
          size: bytes.length, content: bytes.toString("base64").match(/.{1,60}/g)?.join("\n") });
      }
    }
    return new Response("missing", { status: 404 });
  };
}

test("synthetic bootstrap advances only after terminal receipt and full public inventory", async () => {
  const fixture = publicationFixture();
  const proposal = await preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  });
  assert.equal(proposal.checkpoint.boundary.runId, 10);
  assert.equal(proposal.checkpoint.publication.receiptArtifactDigest, fixture.artifactDigest);
  assert.equal(proposal.checkpoint.publication.releaseId, releaseId);
  await assert.rejects(preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: publicationFixture({ driftPublic: true }).fetchImpl,
  }), /drifted|identity mismatch/);
});

test("App bootstrap commits one genuine known-good checkpoint on the empty root and reads it back", async () => {
  const fixture = publicationFixture({ sourceShaValue: sha });
  let tip = state.parentSha;
  let parent = state.parentSha;
  let storedCheckpoint: unknown = checkpoint;
  let storedReceipt = receiptBytes;
  let storedManifest: Buffer | undefined;
  let additions: Array<{ path: string; contents: string }> = [];
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: () => parent,
    checkpointValue: () => storedCheckpoint, receiptBytes: () => storedReceipt,
    manifestBytes: () => storedManifest,
    onGraphql(body) {
      const input = (body.variables as { input: { branch: unknown; expectedHeadOid: string;
        fileChanges: { additions: Array<{ path: string; contents: string }> } } }).input;
      assert.deepEqual(input.branch, { repositoryNameWithOwner: "CrunchyBrunch/lionlog",
        branchName: "lionlog-publication-state" });
      assert.equal(input.expectedHeadOid, state.parentSha);
      additions = input.fileChanges.additions;
      storedCheckpoint = JSON.parse(Buffer.from(additions[0].contents, "base64").toString("utf8"));
      storedReceipt = Buffer.from(additions[1].contents, "base64");
      storedManifest = Buffer.from(additions[2].contents, "base64");
      parent = tip;
      tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } });
    } });
  const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/")
    || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
  const bootstrap = (checkpointExports as Record<string, unknown>).bootstrapPublicationCheckpoint as
    (options: Record<string, unknown>) => Promise<string>;
  const committed = await bootstrap({ token: "fixture", authorizedWriterId: 123,
    authorizedAppSlug: "lionlog-publication", expectedRootSha: state.parentSha,
    expectedRunId: 10, expectedSourceSha: sha, manifestBytes: fixture.manifestBytes,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    productionRef: "refs/heads/lionlog-production", fetchImpl });
  assert.equal(committed, "7".repeat(40));
  assert.deepEqual(additions.map((entry) => entry.path), ["checkpoint.json", "receipt.json", "manifest.json"]);
  assert.equal((storedCheckpoint as { stateParentSha: string }).stateParentSha, state.parentSha);
  assert.deepEqual(storedManifest, fixture.manifestBytes);
});

test("both checkpoint writes report bounded GraphQL diagnostics without echoing secrets", async () => {
  const secret = "SENSITIVE_TOKEN_AND_FILE_CONTENTS_123";
  for (const mode of ["bootstrap", "append"] as const) {
    const fixture = mode === "bootstrap"
      ? publicationFixture({ sourceShaValue: sha })
      : publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
    const invoke = (reply: unknown) => {
      let mutations = 0;
      const stateApi = stateFetch({ commitSha: mode === "bootstrap" ? state.parentSha : state.commitSha,
        onGraphql() { mutations += 1; return reply instanceof Response ? reply : json(reply); } });
      const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/")
        || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
      const pending = mode === "bootstrap"
        ? checkpointExports.bootstrapPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
          authorizedAppSlug: "lionlog-publication", expectedRootSha: state.parentSha,
          expectedRunId: 10, expectedSourceSha: sha, manifestBytes: fixture.manifestBytes,
          incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
          productionRef: "refs/heads/lionlog-production", fetchImpl })
        : appendPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
          authorizedAppSlug: "lionlog-publication", expectedParentSha: state.commitSha,
          manifestBytes: fixture.manifestBytes,
          incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] }, fetchImpl });
      return { pending, mutations: () => mutations };
    };
    const rejected = invoke({ errors: [
      { type: "UNPROCESSABLE", message: `Field 'refName' is not defined by type CommittableBranch. ${secret}`,
        path: ["createCommitOnBranch"], extensions: { code: "BAD_USER_INPUT", variables: secret } },
      { type: secret, message: secret, path: [secret], extensions: { code: secret } },
      ...Array.from({ length: 20 }, () => ({ type: secret, message: secret, path: [secret] })),
    ], variables: secret, data: { createCommitOnBranch: { commit: { oid: "7".repeat(40) } } } });
    const graphqlError = await rejected.pending.then(() => null, (error: Error) => error);
    assert.ok(graphqlError, mode);
    assert.match(graphqlError.message, /GraphQL errors/i);
    assert.match(graphqlError.message, /branch selector field rejected/i);
    assert.match(graphqlError.message, /UNPROCESSABLE|BAD_USER_INPUT/);
    assert.doesNotMatch(graphqlError.message, /SENSITIVE_TOKEN_AND_FILE_CONTENTS_123/);
    assert.ok(graphqlError.message.length < 500);
    assert.equal(rejected.mutations(), 1);

    const missing = invoke({ data: { createCommitOnBranch: { commit: {} } } });
    const oidError = await missing.pending.then(() => null, (error: Error) => error);
    assert.ok(oidError, mode);
    assert.match(oidError.message, /no valid commit oid/i);
    assert.doesNotMatch(oidError.message, /GraphQL errors/i);
    assert.equal(missing.mutations(), 1);

    const malformed = invoke(new Response("ECHO_KEY", { status: 200,
      headers: { "content-type": "application/json" } }));
    const decodeError = await malformed.pending.then(() => null, (error: Error) => error);
    assert.ok(decodeError, mode);
    assert.equal(decodeError.message, "Checkpoint GraphQL response JSON is invalid; state update outcome unknown.");
    assert.doesNotMatch(`${decodeError.name}: ${decodeError.message}\n${decodeError.stack ?? ""}`,
      /ECHO_KEY|Unexpected token|not valid JSON/);
    assert.equal(Object.hasOwn(decodeError, "cause"), false);
    assert.equal(malformed.mutations(), 1);
  }
});

test("App bootstrap refuses wrong identity, root, publication, or public bytes before mutation", async () => {
  const bootstrap = (checkpointExports as Record<string, unknown>).bootstrapPublicationCheckpoint as
    (options: Record<string, unknown>) => Promise<string>;
  for (const change of [
    { label: "wrong bot", state: { botId: 777 }, expected: /approved writer/i },
    { label: "wrong installation", state: { installationRepositoryId: 777 }, expected: /approved repository/i },
    { label: "moved root", state: { commitSha: state.commitSha }, expected: /approved root/i },
    { label: "root has parent", state: { rootParents: [{ sha: state.commitSha }] }, expected: /zero-parent/i },
    { label: "root commit differs", state: { rootCommitSha: state.commitSha }, expected: /zero-parent/i },
    { label: "root tree SHA is malformed", state: { rootTreeSha: "not-a-sha" }, expected: /zero-parent/i },
    { label: "nonempty root tree is rejected even when API says empty", state: { rootTreeSha: "8".repeat(40), rootTreeNotFound: false }, expected: /not empty/i },
    { label: "noncanonical tree 404 is not accepted as empty", state: { rootTreeSha: "8".repeat(40) }, expected: /not empty/i },
    { label: "wrong run", args: { expectedRunId: 11 }, expected: /exact approved publication/i },
    { label: "wrong source", args: { expectedSourceSha: state.commitSha }, expected: /exact approved publication/i },
    { label: "public drift", fixture: { driftPublic: true }, expected: /drifted|identity mismatch/i },
  ] as const) {
    const fixture = publicationFixture({ sourceShaValue: sha, ...change.fixture });
    let mutations = 0;
    const stateApi = stateFetch({ commitSha: state.parentSha, ...change.state,
      onGraphql() { mutations++; return json({ errors: [{ message: "forbidden" }] }); } });
    const fetchImpl: typeof fetch = (input, init) => String(input).startsWith("https://crunchybrunch.github.io/")
      || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
    await assert.rejects(bootstrap({ token: "fixture", authorizedWriterId: 123,
      authorizedAppSlug: "lionlog-publication", expectedRootSha: state.parentSha,
      expectedRunId: 10, expectedSourceSha: sha, manifestBytes: fixture.manifestBytes,
      incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
      productionRef: "refs/heads/lionlog-production", fetchImpl, ...change.args }), change.expected, change.label);
    assert.equal(mutations, 0, change.label);
  }
});

test("bootstrap CLI authority permits only an inactive first-attempt pinned production dispatch", () => {
  const valid = { repository: "CrunchyBrunch/lionlog", eventName: "workflow_dispatch",
    workflowRef: "CrunchyBrunch/lionlog/.github/workflows/bootstrap-publication-checkpoint.yml@refs/heads/lionlog-production",
    ref: "refs/heads/lionlog-production", sha, runAttempt: 1, activation: "",
    productionRef: "refs/heads/lionlog-production", productionSha: sha,
    writerId: 123, expectedRunId: 10, expectedRootSha: state.parentSha, expectedSourceSha: sha };
  assert.doesNotThrow(() => assertTrustedBootstrapEnvironment(valid));
  assert.doesNotThrow(() => assertTrustedBootstrapEnvironment({ ...valid, expectedSourceSha: source }));
  for (const change of [
    { activation: "ENABLE_AUTOMATIC_LIONLOG_REFRESH" }, { runAttempt: 2 },
    { ref: "refs/heads/main" }, { sha: state.commitSha },
    { workflowRef: valid.workflowRef.replace("bootstrap-publication", "advance-refresh") },
    { expectedRootSha: "wrong" }, { expectedSourceSha: "wrong" },
  ]) assert.throws(() => assertTrustedBootstrapEnvironment({ ...valid, ...change }), /bootstrap|production|pin|authority/i);
});

test("bootstrap accepts only the exact completed manual main promotion run", () => {
  const validate = (bootstrapScript as Record<string, unknown>).assertManualBootstrapPromotionRun as
    ((run: unknown, expectedRunId: number, expectedSourceSha: string) => void) | undefined;
  assert.equal(typeof validate, "function");
  const run = { id: 42, run_attempt: 1, status: "completed", conclusion: "success",
    head_sha: sha, head_branch: "main", event: "workflow_dispatch",
    path: ".github/workflows/deploy-github-pages.yml" };
  assert.doesNotThrow(() => validate!(run, 42, sha));
  for (const change of [
    { head_branch: "lionlog-production" }, { head_sha: source }, { id: 43 },
    { run_attempt: 2 }, { status: "in_progress" }, { conclusion: "failure" },
    { event: "schedule" }, { path: ".github/workflows/other.yml" },
  ]) assert.throws(() => validate!({ ...run, ...change }, 42, sha), /manual promotion run/i);
});

test("bootstrap rejects originally invalid authority even when caller repairs it during preflight", async () => {
  const fixture = publicationFixture({ sourceShaValue: sha });
  for (const change of [
    { label: "root", initial: { expectedRootSha: state.commitSha }, repair: { expectedRootSha: state.parentSha } },
    { label: "run", initial: { expectedRunId: 11 }, repair: { expectedRunId: 10 } },
    { label: "source", initial: { expectedSourceSha: state.commitSha }, repair: { expectedSourceSha: sha } },
  ]) {
    let writes = 0;
    const options = { token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication",
      expectedRootSha: state.parentSha, expectedRunId: 10, expectedSourceSha: sha,
      manifestBytes: fixture.manifestBytes,
      incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
      productionRef: "refs/heads/lionlog-production", fetchImpl: undefined as unknown as typeof fetch,
      ...change.initial };
    const stateApi = stateFetch({ commitSha: state.parentSha,
      onGraphql() { writes++; return json({ errors: [{ message: "write forbidden" }] }); } });
    let repaired = false;
    options.fetchImpl = (input, init) => {
      if (!repaired && String(input).includes("/installation/repositories")) {
        repaired = true;
        Object.assign(options, change.repair);
      }
      return String(input).startsWith("https://crunchybrunch.github.io/")
        || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
    };
    await assert.rejects(checkpointExports.bootstrapPublicationCheckpoint(options),
      /approved root|exact approved publication/i, change.label);
    assert.equal(writes, 0, change.label);
  }
});

test("bootstrap retains original writer, root, history, and manifest when caller mutates during preflight", async () => {
  const fixture = publicationFixture({ sourceShaValue: sha });
  const originalManifest = Buffer.from(fixture.manifestBytes);
  let tip = state.parentSha;
  let parent = state.parentSha;
  let storedCheckpoint: unknown = checkpoint;
  let storedReceipt = receiptBytes;
  let storedManifest: Buffer | undefined;
  let writes = 0;
  const stateApi = stateFetch({ commitSha: () => tip, parentSha: () => parent,
    checkpointValue: () => storedCheckpoint, receiptBytes: () => storedReceipt,
    manifestBytes: () => storedManifest,
    onGraphql(body) {
      writes++;
      const input = (body.variables as { input: { expectedHeadOid: string;
        fileChanges: { additions: Array<{ path: string; contents: string }> } } }).input;
      assert.equal(input.expectedHeadOid, state.parentSha);
      storedCheckpoint = JSON.parse(Buffer.from(input.fileChanges.additions[0].contents, "base64").toString("utf8"));
      storedReceipt = Buffer.from(input.fileChanges.additions[1].contents, "base64");
      storedManifest = Buffer.from(input.fileChanges.additions[2].contents, "base64");
      parent = tip;
      tip = "7".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: tip } } } });
    } });
  const options = { token: "fixture", authorizedWriterId: 123, authorizedAppSlug: "lionlog-publication",
    expectedRootSha: state.parentSha, expectedRunId: 10, expectedSourceSha: sha,
    manifestBytes: Buffer.from(originalManifest),
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] as unknown[] },
    productionRef: "refs/heads/lionlog-production", fetchImpl: undefined as unknown as typeof fetch };
  let changed = false;
  options.fetchImpl = (input, init) => {
    if (!changed && String(input).includes("/installation/repositories")) {
      changed = true;
      options.token = "changed";
      options.authorizedWriterId = 777;
      options.authorizedAppSlug = "changed-app";
      options.expectedRootSha = state.commitSha;
      options.expectedRunId = 11;
      options.expectedSourceSha = state.commitSha;
      options.productionRef = "refs/heads/main";
      options.manifestBytes.fill(0);
      options.incidentHistory.incidents.push({ invalid: true });
    }
    return String(input).startsWith("https://crunchybrunch.github.io/")
      || String(input).includes("/actions/") ? fixture.fetchImpl(input, init) : stateApi(input, init);
  };
  const committed = await checkpointExports.bootstrapPublicationCheckpoint(options);
  assert.equal(committed, "7".repeat(40));
  assert.equal(writes, 1);
  assert.equal((storedCheckpoint as { writerId: number; stateParentSha: string; boundary: { runId: number } }).writerId, 123);
  assert.equal((storedCheckpoint as { stateParentSha: string }).stateParentSha, state.parentSha);
  assert.equal((storedCheckpoint as { boundary: { runId: number } }).boundary.runId, 10);
  assert.deepEqual(storedManifest, originalManifest);
});

for (const standingPolicy of [BOUNDED_NAME_OMISSION_POLICY, PERCENT_NAME_OMISSION_POLICY] as const) {
  test(`final standing gate and signed checkpoint retain matching partial counts under ${standingPolicy}`,
    () => verifyBoundedCheckpoint(standingPolicy));
}


function receiptlessRecord(workflowSha: string, manifestSha256: string): ReceiptlessIncident {
  const real = incidentHistory.incidents.find(record => record.outcome === "resolved-published-without-receipt") as unknown as ReceiptlessIncident;
  return { ...structuredClone(real), runId: 12, workflowSha, checkedAt: "2026-12-02T12:00:00.000Z",
    collectorEvidence: { ...real.collectorEvidence, headBranch: "lionlog-production",
      jobs: real.collectorEvidence.jobs.map(job => ({ ...job, runId: 12, headSha: workflowSha,
        steps: job.steps.map(step => ({ ...step, stepName: step.stepName.replace(String(real.runId), "12") })) })) },
    publication: { ...real.publication, releaseId: "6".repeat(64), sourceSha: workflowSha, manifestSha256,
      candidateRunId: 11, checkpointRunId: 10, checkpointReleaseId: releaseId } };
}

function receiptlessApi(record: ReceiptlessIncident): typeof fetch {
  const evidence = record.collectorEvidence;
  const run = { id: record.runId, workflow_id: evidence.workflowId, run_attempt: 1, event: evidence.event, path: evidence.workflowPath,
    head_sha: record.workflowSha, head_branch: evidence.headBranch, status: evidence.status, conclusion: evidence.conclusion };
  const jobs = evidence.jobs.map(job => ({ id: job.jobId, name: job.jobName, run_id: job.runId, run_attempt: job.runAttempt,
    head_sha: job.headSha, status: job.jobStatus, conclusion: job.jobConclusion,
    steps: job.steps.map(step => ({ number: step.stepNumber, name: step.stepName, status: step.stepStatus, conclusion: step.stepConclusion })) }));
  return async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/runs")) return json({ total_count: 1, workflow_runs: [run] });
    if (path.endsWith("/12/attempts/1")) return json(run);
    if (path.endsWith("/12/attempts/1/jobs")) return json({ total_count: jobs.length, jobs });
    if (path.endsWith("/12/artifacts")) return json({ total_count: 0, artifacts: [] });
    throw new Error(path);
  };
}

test("the reviewed December 22 record is exact and applies to one checkpoint only", () => {
  const now = new Date("2026-12-23T10:17:00.000Z");
  const real = incidentHistory.incidents.find(record => record.outcome === "resolved-published-without-receipt") as unknown as ReceiptlessIncident;
  assert.equal(validateReceiptlessIncident(real, now).runId, 51_033_380_150);
  const checkpoint = { boundary: { runId: real.publication.checkpointRunId, runAttempt: 1, workflowSha: sha },
    publication: { releaseId: real.publication.checkpointReleaseId, sourceSha: sha, manifestSha256: "1".repeat(64),
      candidateArtifactId: 1, candidateArtifactDigest: digest, receiptArtifactId: 2, receiptArtifactDigest: digest, receiptSha256: "2".repeat(64) } };
  assert.equal(expectedPublicPublication(checkpoint, incidentHistory, now).releaseId, real.publication.releaseId);
  const later = { ...checkpoint, boundary: { ...checkpoint.boundary, runId: checkpoint.boundary.runId + 1 } };
  assert.equal(expectedPublicPublication(later, incidentHistory, now).releaseId, real.publication.checkpointReleaseId);
  assert.throws(() => expectedPublicPublication(checkpoint, { incidents: [real, { ...real, runId: real.runId + 1 }] }, now), /one checkpoint/);
  const step = (job: number, name: string, stepConclusion: string) => {
    const changed = structuredClone(real);
    changed.collectorEvidence.jobs[job].steps.find(item => item.stepName === name)!.stepConclusion = stepConclusion;
    return changed;
  };
  for (const wrong of [
    { ...real, runAttempt: 2 }, { ...real, extra: true }, { ...real, checkedAt: "2027-01-01T00:00:00.000Z" }, { ...real, note: "short" },
    { ...real, publication: { ...real.publication, releaseId: real.publication.checkpointReleaseId } },
    { ...real, publication: { ...real.publication, sourceSha: "b".repeat(40) } },
    { ...real, publication: { ...real.publication, candidateRunId: real.runId + 1 } },
    { ...real, collectorEvidence: { ...real.collectorEvidence, headBranch: "main" } },
    { ...real, collectorEvidence: { ...real.collectorEvidence, conclusion: "success" } },
    { ...real, collectorEvidence: { ...real.collectorEvidence, jobs: real.collectorEvidence.jobs.slice(0, 2) } },
    step(1, "Deploy with official Pages action", "failure"), step(1, "Record official submission boundary", "skipped"),
    step(2, "Verify public inventory and mobile PWA behavior", "failure"), step(2, "Retain flat receipt", "success"),
  ]) assert.throws(() => validateReceiptlessIncident(wrong, now), /record is invalid/);
});

function failedReadback() {
  const branch = "lionlog-production";
  const run = { id: 12, workflow_id: 347_992_874, run_attempt: 1, event: "workflow_dispatch",
    path: ".github/workflows/deploy-github-pages.yml", head_sha: source, head_branch: branch,
    status: "completed", conclusion: "failure" };
  const artifact = { id: 50, name: "lionlog-pages-12-1", digest, workflow_run: { id: run.id, head_sha: source,
    head_branch: branch, head_repository_id: 1_346_360_244, repository_id: 1_346_360_244 } };
  const checkout = "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
  const node = "Run actions/setup-node@820762786026740c76f36085b0efc47a31fe5020";
  const steps = [
    "Set up job", checkout, node, "Run npm ci --ignore-scripts --omit=dev", "Validate immutable input shapes",
    'Run echo "staged=lionlog-pages-12-1" >> "$GITHUB_OUTPUT"', "Read exact GitHub provenance",
    "Bind the exact public predecessor before approval", "Download exact retained inputs",
    "Validate candidate and extract exact site bytes", "Stage exact bytes with official Pages artifact action",
    "Re-download and verify staged bytes", "Retain compact preapproval evidence",
    "Normalize retained preapproval wrapper digest", "Publish release authorization summary",
    "Post " + node, "Post " + checkout, "Complete job",
  ].map((name, i) => ({ name, number: i < 15 ? i + 1 : i + 14, status: "completed",
    conclusion: i === 11 ? "failure" : i > 11 && i <= 15 ? "skipped" : "success" }));
  const jobs = ["validate-and-stage", "deploy", "verify-public"].map((name, i) => ({
    id: 200 + i, name, run_id: 12, run_attempt: 1, head_sha: source, head_branch: branch,
    status: "completed", conclusion: i ? "skipped" : "failure", steps: i ? [] : steps,
    runner_id: i ? null : 77, runner_name: i ? null : "hosted",
  }));
  const artifacts = [artifact];
  const fetchImpl: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/runs")) return json({ total_count: 1, workflow_runs: [run] });
    if (path.endsWith("/12/attempts/1")) return json(run);
    if (path.endsWith("/12/attempts/1/jobs")) return json({ total_count: jobs.length, jobs });
    if (path.endsWith("/12/artifacts")) return json({ total_count: artifacts.length, artifacts });
    throw new Error(path);
  };
  return { jobs, run, artifacts, fetchImpl };
}

const readbackOptions = { repository: "CrunchyBrunch/lionlog", token: "fixture", currentRunId: 25,
  incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
  strictCheckpointEvidence: true, productionRef: "refs/heads/lionlog-production" };

test("staged read failure needs positive, complete first-attempt evidence before recovery", async () => {
  const collect = (fixture: ReturnType<typeof failedReadback>) =>
    collectPagesAttemptHistory({ ...readbackOptions, fetchImpl: fixture.fetchImpl });
  const [prior] = await collect(failedReadback());
  assert.ok(prior.stagingFailure);
  assert.throws(() => assertStagingFailure(prior, prior.headBranch, 11), /later producer/);
  const changes: Array<(f: ReturnType<typeof failedReadback>) => void> = [
    f => f.jobs.pop(), f => f.jobs.push(f.jobs[1]), f => { f.jobs[1].conclusion = "cancelled"; },
    f => { f.jobs[2].runner_id = 77; }, f => { f.jobs[1].steps = f.jobs[0].steps.slice(0, 1); },
    f => { f.jobs[0].steps[11].conclusion = "cancelled"; }, f => { f.jobs[0].steps[12].conclusion = "success"; },
    f => f.jobs[0].steps.splice(5, 1), f => { f.jobs[0].steps[11].name = "Deploy with official Pages action"; },
    f => { f.artifacts[0].workflow_run.head_sha = sha; }, f => { f.artifacts[0].name = "another-upload"; },
    f => f.artifacts.push({ ...f.artifacts[0], id: 51 }), f => f.artifacts.pop(),
    f => { f.run.run_attempt = 2; }, f => { f.jobs[1].head_sha = sha; }, f => { f.run.conclusion = "cancelled"; },
  ];
  for (const change of changes) {
    const fixture = failedReadback();
    change(fixture);
    await assert.rejects(collect(fixture), change.toString());
  }
});

async function verifyBoundedCheckpoint(standingPolicy: typeof BOUNDED_NAME_OMISSION_POLICY | typeof PERCENT_NAME_OMISSION_POLICY) {
  const predecessor = publicationFixture();
  const current = publicationFixture({ runId: 11, releaseIdValue: "7".repeat(64), sourceShaValue: sha, standingPolicy });
  const manifest = validatePublicationReleaseManifest(JSON.parse(current.manifestBytes.toString("utf8")));
  const menu = manifest.menu!;
  const incidents = { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] };
  const prepare = (fixture: typeof current, previous?: ReturnType<typeof validated>) =>
    preparePublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
      previous, incidentHistory: incidents, manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl });
  const old = await prepare(predecessor);
  const stateApi = stateFetch({ commitSha: "6".repeat(40), parentSha: state.commitSha,
    checkpointValue: old.checkpoint, receiptBytes: old.receiptBytes });
  const { checkpoint } = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: stateApi });
  const checkpointPublicProof = await observeCheckpointPublicProof({ checkpoint, manifestBytes: predecessor.manifestBytes,
    token: "fixture", authorizedWriterId: 123,
    fetchImpl: (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") ?
      predecessor.fetchImpl(input, init) : stateApi(input, init) });
  const expires = "2026-12-04T00:00:00.000Z";
  const approvalExpiresAt = "2026-12-02T13:00:00.000Z";
  const workflow = { runId: 11, runAttempt: 1, sha };
  const candidate = { artifactId: 20, artifactDigest: digest, artifactName: "lionlog-live-fixture", artifactExpiresAt: expires,
    runId: manifest.source.workflowRunId, sourceSha: sha, manifestSha256: createHash("sha256").update(current.manifestBytes).digest("hex") };
  const release = { ...menu, id: manifest.releaseId, kind: "live" };
  const summary = { summaryVersion: "lionlog.pages-preapproval.v1", operation: "promote", workflow, candidate, release,
    site: manifest.site, ci: { runId: 30 }, rollbackReceipt: null,
    staged: { artifactId: 40, artifactName: "lionlog-pages-11-1", artifactDigest: digest,
      artifactExpiresAt: expires, tarSha256: manifest.site.tarSha256 },
    authorization: { standingPolicy, approvalExpiresAt, predecessorReleaseId: releaseId } };
  const branch = "lionlog-production";
  const finalState = {
    repository: { id: 1_346_360_244, full_name: "CrunchyBrunch/lionlog" }, main: { sha },
    workflowRun: { id: 11, workflow_id: 347_992_874, path: ".github/workflows/deploy-github-pages.yml",
      event: "workflow_dispatch", head_sha: sha, head_branch: branch, run_attempt: 1, status: "in_progress", conclusion: null },
    candidateRun: { id: candidate.runId, head_sha: sha, head_branch: branch, run_attempt: 1, status: "completed", conclusion: "success" },
    candidateArtifact: { id: candidate.artifactId, digest, expired: false, expires_at: expires },
    stagedArtifacts: [{ id: 40, name: summary.staged.artifactName, digest, expired: false, expires_at: expires }],
    ciRun: { id: 30, head_sha: sha, run_attempt: 1, status: "completed", conclusion: "success" }, priorAttempts: [],
    publicPredecessor: { state: "present" as const, releaseId }, rollbackReceiptArtifact: null, rollbackReceiptRun: null,
  };
  const gate = { summary, state: finalState, incidents, now: new Date("2026-12-02T12:30:00.000Z"),
    checkpoint, checkpointPublicProof, productionRef: "refs/heads/" + branch, productionSha: sha,
    standingPolicy, candidateManifestBytes: current.manifestBytes };
  assert.equal(verifyFinalState(gate).release.coverage, "partial");
  assert.throws(() => verifyFinalState({ ...gate, standingPolicy: STANDING_PUBLICATION_POLICY }), /policy changed/);
  assert.throws(() => verifyFinalState({ ...gate, candidateManifestBytes: predecessor.manifestBytes }), /staged digest/);
  assert.throws(() => verifyFinalState({ ...gate, summary: { ...summary,
    release: { ...release, sourceObservationCount: menu.sourceObservationCount + 1, publishedObservationCount: menu.publishedObservationCount + 1 } } }), /staged release evidence/);

  // A failed readback after the checkpoint can precede a new candidate, never serve as the boundary.
  const failed = failedReadback();
  const [prior] = await collectPagesAttemptHistory({ ...readbackOptions, fetchImpl: failed.fetchImpl });
  const next = publicationFixture({ runId: 25, releaseIdValue: manifest.releaseId, sourceShaValue: sha, standingPolicy });
  const laterGate = { ...gate, summary: { ...summary, workflow: { ...workflow, runId: 25 },
    staged: { ...summary.staged, artifactName: "lionlog-pages-25-1" } }, state: { ...finalState,
    workflowRun: { ...finalState.workflowRun, id: 25 }, priorAttempts: [prior],
    stagedArtifacts: [{ ...finalState.stagedArtifacts[0], name: "lionlog-pages-25-1" }] } };
  assert.equal(verifyFinalState(laterGate).release.id, manifest.releaseId);
  const bad = structuredClone(laterGate.state);
  bad.priorAttempts[0].stagingFailure!.jobs[1].conclusion = "failure";
  assert.throws(() => verifyFinalState({ ...laterGate, state: bad }), /skipped/);
  const migration = (includeSuccess: boolean) => preparePublicationCheckpoint({
    ...readbackOptions, previous: validated(), authorizedWriterId: 123, expectedParentSha: state.commitSha,
    manifestBytes: next.manifestBytes, fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes("/actions/workflows/347992874/runs?")) {
        const runs = (includeSuccess ? [25, 12, 10] : [12, 10]).map(id => ({ id, run_attempt: 1 }));
        return json({ total_count: runs.length, workflow_runs: runs });
      }
      return url.includes("/runs/12/") ? failed.fetchImpl(input, init) : next.fetchImpl(input, init);
    },
  });
  await assert.rejects(migration(false), /known-good publication/);
  assert.equal((await migration(true)).checkpoint.boundary.runId, 25);

  // December 22: the deployment succeeded, but verification stopped before it retained a receipt.
  // One reviewed record moves the expected public release for that exact checkpoint only.
  const lost = publicationFixture({ runId: 12, releaseIdValue: "6".repeat(64), sourceShaValue: sha, standingPolicy });
  const lostRecord = receiptlessRecord(sha, createHash("sha256").update(lost.manifestBytes).digest("hex"));
  const lostHistory = { ...incidents, incidents: [lostRecord] as Incident[] };
  const publication = expectedPublicPublication(checkpoint, lostHistory, gate.now);
  assert.deepEqual(publication.incident, { runId: 12, runAttempt: 1 });
  const lostApi = receiptlessApi(lostRecord);
  const collectLost = (history: unknown, fetchImpl = lostApi) =>
    collectPagesAttemptHistory({ ...readbackOptions, incidentHistory: history, now: gate.now, fetchImpl });
  const [lostPrior] = await collectLost(lostHistory);
  assert.equal(lostPrior.receipt, null);
  await assert.rejects(collectLost(incidents), /contradictory job outcomes/);
  await assert.rejects(collectLost(lostHistory, receiptlessApi({ ...lostRecord, collectorEvidence: {
    ...lostRecord.collectorEvidence, conclusion: "cancelled" } })), /exact contract/);
  const observeLost = (selected?: typeof publication, publicFetch = lost.fetchImpl) => observeCheckpointPublicProof({ checkpoint,
    publication: selected, manifestBytes: lost.manifestBytes, token: "fixture", authorizedWriterId: 123,
    fetchImpl: (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") ? publicFetch(input, init) : stateApi(input, init) });
  const lostProof = await observeLost(publication);
  await assert.rejects(observeLost(), /bound digest/);
  await assert.rejects(observeLost(publication, predecessor.fetchImpl), /public marker drifted/);
  const lostGate = { ...laterGate, incidents: lostHistory, checkpointPublicProof: lostProof,
    summary: { ...laterGate.summary, authorization: { ...summary.authorization, predecessorReleaseId: "6".repeat(64) } },
    state: { ...laterGate.state, priorAttempts: [lostPrior], publicPredecessor: { state: "present" as const, releaseId: "6".repeat(64) } } };
  assert.equal(verifyFinalState(lostGate).release.id, manifest.releaseId);
  assert.throws(() => verifyFinalState({ ...lostGate, incidents }), /predecessor drifted/);
  assert.throws(() => verifyFinalState({ ...lostGate, checkpointPublicProof }), /fresh, bound public inventory proof/);
  assert.throws(() => verifyFinalState({ ...lostGate, state: { ...lostGate.state, priorAttempts: [] } }), /absent from complete prior history/);
  assert.throws(() => verifyFinalState({ ...lostGate, state: { ...lostGate.state, priorAttempts: [
    { ...lostPrior, receipt: { artifactId: 1, artifactDigest: digest, artifactExpiresAt: expires, content: {} } }] } }), /unknown or unresolved/);
  assert.throws(() => verifyFinalState({ ...lostGate,
    summary: laterGate.summary, state: { ...lostGate.state, publicPredecessor: finalState.publicPredecessor } }), /predecessor drifted/,
  "the older checkpoint release is no longer acceptable while the record applies");
  // The next known-good run advances the checkpoint over the incident. The incident can never be the boundary.
  const advance = (ids: number[]) => preparePublicationCheckpoint({
    ...readbackOptions, incidentHistory: lostHistory, now: gate.now, previous: validated(), authorizedWriterId: 123,
    expectedParentSha: state.commitSha, manifestBytes: next.manifestBytes, fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes("/actions/workflows/347992874/runs?")) {
        return json({ total_count: ids.length, workflow_runs: ids.map(id => ({ id, run_attempt: 1 })) });
      }
      return url.includes("/runs/12/") ? lostApi(input, init) : next.fetchImpl(input, init);
    } });
  await assert.rejects(advance([12, 10]), /known-good publication/);
  const advanced = await advance([25, 12, 10]);
  assert.equal(advanced.checkpoint.boundary.runId, 25);
  assert.equal(expectedPublicPublication(advanced.checkpoint, lostHistory, gate.now).incident, null);

  // The December 2 workflow's checkpoint-bounded history omitted the reviewed October
  // incident and the October 30 known-good boundary. Replay that ordering with a signed-state fixture.
  const reviewed = incidentHistory.incidents.find(record => record.outcome === "resolved-published-browser-unverified")!;
  const publishedHistory = { ...incidents, incidents: [reviewed] as unknown as Incident[] };
  assert.throws(() => verifyFinalState({ ...gate, incidents: publishedHistory }), /absent from complete prior history/);
  const boundaryId = 41_072_714_284;
  const currentId = 46_863_512_700;
  const boundaryReceipt = JSON.parse(old.receiptBytes.toString("utf8"));
  boundaryReceipt.workflow.runId = boundaryId;
  const boundaryBytes = Buffer.from(JSON.stringify(boundaryReceipt));
  const coveredState = stateFetch({
    commitSha: "5".repeat(40), parentSha: state.commitSha, receiptBytes: boundaryBytes,
    checkpointValue: { ...old.checkpoint, boundary: { ...old.checkpoint.boundary, runId: boundaryId },
      publication: { ...old.checkpoint.publication, receiptSha256: createHash("sha256").update(boundaryBytes).digest("hex") } },
  });
  const covered = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: coveredState });
  const coveredProof = await observeCheckpointPublicProof({ checkpoint: covered.checkpoint, manifestBytes: predecessor.manifestBytes,
    token: "fixture", authorizedWriterId: 123,
    fetchImpl: (input, init) => String(input).startsWith("https://crunchybrunch.github.io/") ?
      predecessor.fetchImpl(input, init) : coveredState(input, init) });
  const currentArtifactName = `lionlog-pages-${currentId}-1`;
  const coveredGate = { ...gate, incidents: publishedHistory, checkpoint: covered.checkpoint, checkpointPublicProof: coveredProof,
    summary: { ...summary, workflow: { ...workflow, runId: currentId },
      staged: { ...summary.staged, artifactName: currentArtifactName } },
    state: { ...finalState, workflowRun: { ...finalState.workflowRun, id: currentId },
      stagedArtifacts: [{ ...finalState.stagedArtifacts[0], name: currentArtifactName }] },
  };
  assert.equal(verifyFinalState(coveredGate).release.id, manifest.releaseId);
  assert.throws(() => verifyFinalState({ ...coveredGate, checkpointPublicProof }), /fresh, bound public inventory proof/);
  assert.throws(() => verifyFinalState({ ...coveredGate,
    state: { ...coveredGate.state, publicPredecessor: { state: "present", releaseId: "f".repeat(64) } } }), /predecessor/i);

  const flat = createFlatReceipt({ summary, recordedAt: expires,
    official: { ...receipt.official, deploymentId: "fixture" }, publicChecks: receipt.public });
  assert.equal(validateKnownGoodReceipt(flat).standingPolicy, standingPolicy);
  const newCheckpoint = await prepare(current, validated());
  const newState = { commitSha: "8".repeat(40), parentSha: state.commitSha,
    checkpointValue: newCheckpoint.checkpoint, receiptBytes: newCheckpoint.receiptBytes };
  const load = (manifestBytes?: Buffer) => loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    fetchImpl: stateFetch({ ...newState, manifestBytes }) });
  assert.equal((await load(current.manifestBytes)).checkpoint.publication.releaseId, manifest.releaseId);
  await assert.rejects(load(), /missing its bound manifest/);
  await assert.rejects(prepare(publicationFixture({ runId: 11, releaseIdValue: manifest.releaseId, sourceShaValue: sha,
    standingPolicy, receiptCountsMismatch: true }), validated()), /coverage differs/);
}

test("public proof is fresh, complete, and bound to the authenticated state commit", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const proposal = await preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    previous: validated(), incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  });
  const commitSha = "7".repeat(40);
  const stateApi = stateFetch({ commitSha, parentSha: state.commitSha,
    checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes });
  const combined = (publicFetch: typeof fetch): typeof fetch => (input, init) =>
    String(input).startsWith("https://crunchybrunch.github.io/") ? publicFetch(input, init) : stateApi(input, init);
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: stateApi });
  assert.throws(() => assertCheckpointPublicProof(loaded.checkpoint, undefined), /fresh.*public inventory/i);
  const proof = await observeCheckpointPublicProof({ checkpoint: loaded.checkpoint, manifestBytes: fixture.manifestBytes,
    token: "fixture", authorizedWriterId: 123, fetchImpl: combined(fixture.fetchImpl) });
  assert.doesNotThrow(() => assertCheckpointPublicProof(loaded.checkpoint, proof));
  assert.throws(() => assertCheckpointPublicProof(loaded.checkpoint, Object.freeze({ ...proof })), /fresh.*public inventory/i);
  await assert.rejects(observeCheckpointPublicProof({ checkpoint: loaded.checkpoint, manifestBytes: fixture.manifestBytes,
    token: "fixture", authorizedWriterId: 123, fetchImpl: combined(publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64), driftPublic: true }).fetchImpl) }),
  /drifted|identity mismatch/);
  const driftedIndex: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/lionlog/index.html")) {
      const response = new Response("changed", { status: 200 });
      Object.defineProperty(response, "url", { value: String(input) });
      return response;
    }
    return fixture.fetchImpl(input, init);
  };
  await assert.rejects(observeCheckpointPublicProof({ checkpoint: loaded.checkpoint, manifestBytes: fixture.manifestBytes,
    token: "fixture", authorizedWriterId: 123, fetchImpl: combined(driftedIndex) }), /drifted|mismatch|sha256|inventory/i);
  await assert.rejects(observeCheckpointPublicProof({ checkpoint: loaded.checkpoint, manifestBytes: fixture.manifestBytes,
    token: "fixture", authorizedWriterId: 123, fetchImpl: stateFetch({ commitSha: "8".repeat(40), parentSha: state.commitSha,
      checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes }) }), /commit drifted/);
});

test("public proof age starts with observation and includes slow overlapping inventory reads", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const proposal = await preparePublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    expectedParentSha: state.commitSha, previous: validated(),
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl });
  const stateApi = stateFetch({ commitSha: "7".repeat(40), parentSha: state.commitSha,
    checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes });
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: stateApi });
  const actualNow = Date.now;
  let clock = actualNow();
  let indexObserved = 0;
  let requests = 0;
  Date.now = () => clock;
  try {
    const slowFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const started = clock;
      requests += 1;
      const response = await (url.startsWith("https://crunchybrunch.github.io/")
        ? fixture.fetchImpl(input, init) : stateApi(input, init));
      await Promise.resolve();
      clock = Math.max(clock, started + 14_000);
      if (url.endsWith("/index.html")) indexObserved = clock;
      return response;
    };
    await assert.rejects(observeCheckpointPublicProof({ checkpoint: loaded.checkpoint,
      manifestBytes: fixture.manifestBytes, token: "fixture", authorizedWriterId: 123, fetchImpl: slowFetch }),
    /fresh|stale|expired/i);
    assert(requests > 10);
    assert(clock - indexObserved > 120_000);
  } finally { Date.now = actualNow; }
});

test("public proof accepts the exact freshness limit and rejects one millisecond beyond it", async () => {
  const fixture = publicationFixture({ runId: 11, releaseIdValue: "f".repeat(64) });
  const proposal = await preparePublicationCheckpoint({ token: "fixture", authorizedWriterId: 123,
    expectedParentSha: state.commitSha, previous: validated(),
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl });
  const stateApi = stateFetch({ commitSha: "7".repeat(40), parentSha: state.commitSha,
    checkpointValue: proposal.checkpoint, receiptBytes: proposal.receiptBytes });
  const loaded = await loadPublicationCheckpoint({ token: "fixture", authorizedWriterId: 123, fetchImpl: stateApi });
  const actualNow = Date.now;
  const started = actualNow();
  let clock = started;
  Date.now = () => clock;
  try {
    const observeAt = (elapsedMs: number) => {
      clock = started;
      let refReads = 0;
      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        const response = await (url.startsWith("https://crunchybrunch.github.io/")
          ? fixture.fetchImpl(input, init) : stateApi(input, init));
        if (url.includes("/git/ref/heads/lionlog-publication-state") && ++refReads === 4) {
          clock = started + elapsedMs;
        }
        return response;
      };
      return observeCheckpointPublicProof({ checkpoint: loaded.checkpoint, manifestBytes: fixture.manifestBytes,
        token: "fixture", authorizedWriterId: 123, fetchImpl });
    };
    const proof = await observeAt(120_000);
    assert.equal(proof.observedAtMs, started);
    assert.doesNotThrow(() => assertCheckpointPublicProof(loaded.checkpoint, proof));
    clock += 1;
    assert.throws(() => assertCheckpointPublicProof(loaded.checkpoint, proof), /fresh.*public inventory/i);
    await assert.rejects(observeAt(120_001), /expired during observation/i);
  } finally { Date.now = actualNow; }
});

test("checkpoint preparation rejects hidden or contradictory submission graph evidence", async () => {
  const changes: Array<[string, (record: { total_count: number; jobs: Array<Record<string, unknown>> }) => void]> = [
    ["alternate deployment step", (record) => {
      (record.jobs[1].steps as Array<Record<string, unknown>>).push({ number: 5, name: "Deploy exact staged artifact", status: "completed", conclusion: "success" });
    }],
    ["alternate deployment job", (record) => {
      record.jobs.push({ id: 102, name: "alternate-deploy", run_id: 10, run_attempt: 1, head_sha: sha,
        status: "completed", conclusion: "success", steps: [{ number: 1, name: "Deploy exact staged artifact", status: "completed", conclusion: "success" }] });
      record.total_count += 1;
    }],
    ["renamed submission", (record) => {
      (record.jobs[1].steps as Array<Record<string, unknown>>).push({ number: 5, name: "Record official submission boundary (retry)", status: "completed", conclusion: "success" });
    }],
    ["relocated steps", (record) => { record.jobs[1].name = "alternate-deploy"; }],
    ["job outcome contradicts attempt", (record) => { record.jobs[1].conclusion = "failure"; }],
    ["successful staging job skipped a required step", (record) => {
      ((record.jobs[0].steps as Array<Record<string, unknown>>)[5]).conclusion = "skipped";
    }],
  ];
  for (const [label, change] of changes) {
    const fixture = publicationFixture();
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await fixture.fetchImpl(input, init);
      if (!String(input).includes("/attempts/1/jobs?")) return response;
      const record = await response.json() as { total_count: number; jobs: Array<Record<string, unknown>> };
      change(record);
      return json(record);
    };
    await assert.rejects(preparePublicationCheckpoint({
      token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
      incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
      manifestBytes: fixture.manifestBytes, fetchImpl,
    }), { name: "Error" }, label);
  }
});

test("checkpoint accepts GitHub's complete staging name for its own run and rejects another run's name", async () => {
  const fixture = publicationFixture();
  const prepareWithName = (stagedRunId: number, stagedAttempt = 1) => preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes,
    fetchImpl: async (input, init) => {
      const response = await fixture.fetchImpl(input, init);
      if (!String(input).includes("/attempts/1/jobs?")) return response;
      const record = await response.json() as { jobs: Array<Record<string, unknown>> };
      addGitHubDisplaySteps(record.jobs, stagedRunId, stagedAttempt);
      return json(record);
    },
  });
  assert.equal((await prepareWithName(10)).checkpoint.boundary.runId, 10);
  await assert.rejects(prepareWithName(11), /unknown|stage|step/i);
  await assert.rejects(prepareWithName(10, 2), /unknown|stage|step/i);
});

function addGitHubDisplaySteps(jobs: Array<Record<string, unknown>>, stagedRunId: number, stagedAttempt = 1): void {
  const checkout = "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
  const setup = "Run actions/setup-node@820762786026740c76f36085b0efc47a31fe5020";
  for (const job of jobs) {
    const original = job.steps as Array<{ name: string; conclusion: string }>;
    const names = original.map((step) => step.name);
    if (job.name === "validate-and-stage") {
      names.splice(1, 0, `Run echo "staged=lionlog-pages-${stagedRunId}-${stagedAttempt}" >> "$GITHUB_OUTPUT"`);
    }
    job.steps = ["Set up job", checkout, setup, "Run npm ci --ignore-scripts --omit=dev", ...names,
      `Post ${setup}`, `Post ${checkout}`, "Complete job"]
      .map((name, index) => ({ number: index + 1, name, status: "completed",
        conclusion: original.find((step) => step.name === name)?.conclusion ?? "success" }));
  }
}

test("checkpoint accepts an affirmative pre-submission failure before the next publication but rejects its hidden job", async () => {
  const failed = publicationFixture({ runId: 11, releaseIdValue: "e".repeat(64) });
  const published = publicationFixture({ runId: 12, releaseIdValue: "f".repeat(64) });
  const failedReceipt = { ...receipt,
    workflow: { ...receipt.workflow, runId: 11 }, release: { id: "e".repeat(64) },
    official: { submissionStarted: false, result: "failure", pageUrl: "https://crunchybrunch.github.io/lionlog/" },
    public: { markerVerified: false, inventoryVerified: false, browserVerified: false },
    knownGood: false, unresolved: false };
  const failedZip = storedZip("pages-receipt.json", Buffer.from(JSON.stringify(failedReceipt)));
  const failedDigest = `sha256:${createHash("sha256").update(failedZip).digest("hex")}`;
  const fetchFor = (hiddenJob: boolean): typeof fetch => async (input, init) => {
    const url = String(input);
    if (url.includes("/actions/workflows/347992874/runs?")) return json({ total_count: 3,
      workflow_runs: [10, 11, 12].map((id) => ({ id, run_attempt: 1 })) });
    if (url.includes("/actions/artifacts/31/zip")) return new Response(Uint8Array.from(failedZip), { status: 200 });
    if (url.includes("/actions/runs/11/") && !url.includes("/actions/artifacts/")) {
      const response = await failed.fetchImpl(input, init);
      const data = await response.json() as Record<string, unknown>;
      if (url.includes("/artifacts?")) {
        ((data.artifacts as Array<Record<string, unknown>>)[0]).digest = failedDigest;
      } else if (url.endsWith("/attempts/1")) {
        data.conclusion = "failure";
      } else if (url.includes("/jobs?")) {
        const jobs = data.jobs as Array<Record<string, unknown>>;
        const deploy = jobs[1];
        const verify = jobs[2];
        deploy.conclusion = "failure";
        (deploy.steps as Array<Record<string, unknown>>).forEach((step, index) => {
          step.conclusion = index === 1 ? "failure" : index > 1 ? "skipped" : "success";
        });
        verify.conclusion = "failure";
        (verify.steps as Array<Record<string, unknown>>).forEach((step, index) => {
          step.conclusion = index === 4 ? "failure" : index === 1 ? "skipped" : "success";
        });
        if (hiddenJob) {
          jobs.push({ id: 111, name: "alternate-deploy", run_id: 11, run_attempt: 1, head_sha: sha,
            status: "completed", conclusion: "success", steps: [{ number: 1, name: "Deploy exact staged artifact",
              status: "completed", conclusion: "success" }] });
          data.total_count = 4;
        }
        addGitHubDisplaySteps(jobs, 11);
      }
      return json(data);
    }
    const response = await published.fetchImpl(input, init);
    if (!url.includes("/actions/runs/12/attempts/1/jobs?")) return response;
    const data = await response.json() as { jobs: Array<Record<string, unknown>> };
    addGitHubDisplaySteps(data.jobs, 12);
    return json(data);
  };
  const options = { token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    previous: validated(), incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: published.manifestBytes };
  const accepted = await preparePublicationCheckpoint({ ...options, fetchImpl: fetchFor(false) });
  assert.equal(accepted.checkpoint.boundary.runId, 12);
  await assert.rejects(preparePublicationCheckpoint({ ...options, fetchImpl: fetchFor(true) }), /graph|unknown|extra job/i);
});

test("synthetic migration carries the covered boundary and rejects a stale parent", async () => {
  const nextReleaseId = "f".repeat(64);
  const fixture = publicationFixture({ runId: 11, releaseIdValue: nextReleaseId });
  const proposal = await preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: state.commitSha,
    previous: validated(), incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  });
  assert.equal(proposal.checkpoint.boundary.runId, 11);
  assert.equal(proposal.checkpoint.publication.releaseId, nextReleaseId);
  await assert.rejects(preparePublicationCheckpoint({
    token: "fixture", authorizedWriterId: 123, expectedParentSha: "9".repeat(40),
    previous: validated(), incidentHistory: { historyVersion: "lionlog.pages-incident-history.v1", incidents: [] },
    manifestBytes: fixture.manifestBytes, fetchImpl: fixture.fetchImpl,
  }), /migration parent/);
});

function publicationFixture(options: { driftPublic?: boolean; runId?: number; releaseIdValue?: string; sourceShaValue?: string;
  standingPolicy?: typeof BOUNDED_NAME_OMISSION_POLICY | typeof PERCENT_NAME_OMISSION_POLICY;
  receiptCountsMismatch?: boolean } = {}) {
  const runId = options.runId ?? 10;
  const publishedReleaseId = options.releaseIdValue ?? releaseId;
  const fixtureSource = options.sourceShaValue ?? source;
  const receiptArtifactId = runId + 20;
  const catalogSha256 = "9".repeat(64);
  const releaseKind = options.standingPolicy ? "live" : "first-release-recovery";
  const serviceDate = options.standingPolicy ? "2026-12-02" : null;
  const generatedAt = options.standingPolicy ? "2026-12-02T12:00:00.000Z" : "2026-10-13T12:00:00.000Z";
  const marker = {
    markerVersion: "lionlog.pages-release-marker.v1", releaseId: publishedReleaseId,
    releaseKind, sourceCommitSha: fixtureSource,
    serviceDate, catalogSha256: options.standingPolicy ? catalogSha256 : null, shellRevision: fixtureSource,
    generatedAt,
  };
  const publicFiles = new Map<string, Buffer>([
    [".nojekyll", Buffer.alloc(0)], ["index.html", Buffer.from("ok")],
    ["release.json", Buffer.from(JSON.stringify(marker))], ["robots.txt", Buffer.from("ok")], ["sw.js", Buffer.from("ok")],
  ]);
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const large = options.standingPolicy === PERCENT_NAME_OMISSION_POLICY;
  const menu = options.standingPolicy ? { serviceDate, catalogPath: "menu-data/v2/catalog.json", catalogSha256,
    catalogVersion: "lionlog.psu-catalog.v3", snapshotSchemaVersion: "lionlog.psu-menu.v2", parserVersion: "psu-html.v2",
    generatedAt, retrievalStartedAt: "2026-12-02T11:30:00.000Z",
    retrievalCompletedAt: "2026-12-02T11:59:00.000Z", earliestFreshUntil: "2026-12-03T06:00:00.000Z",
    earliestRetainUntil: "2026-12-04T12:00:00.000Z", coverage: "partial", snapshotCount: large ? 16 : 5,
    sourceObservationCount: large ? 878 : 200, publishedObservationCount: large ? 870 : 198,
    omissions: { "invalid-name": large ? 8 : 2 },
  } : null;
  if (menu) {
    const catalog = Buffer.from("{}");
    publicFiles.set(menu.catalogPath, catalog);
    menu.catalogSha256 = hash(catalog);
    marker.catalogSha256 = menu.catalogSha256;
    publicFiles.set("release.json", Buffer.from(JSON.stringify(marker)));
  }
  const manifest = {
    manifestVersion: "lionlog.pages-release.v2", releaseId: publishedReleaseId, releaseKind,
    createdAt: generatedAt,
    repository: { id: 1_346_360_244, name: "CrunchyBrunch/lionlog" },
    source: { commitSha: fixtureSource, workflowPath: ".github/workflows/build-live-menu-artifact.yml",
      workflowId: 347_085_467, workflowRunId: 20, workflowRunAttempt: 1 },
    target: { origin: "https://crunchybrunch.github.io", basePath: "/lionlog/" },
    shellRevision: fixtureSource, menu,
    recovery: menu ? { releaseId, manifestSha256: manifestSha, artifactId: 21, artifactDigest: digest } : null,
    marker: { path: "release.json", sha256: hash(publicFiles.get("release.json")!) },
    site: { tarFile: "site.tar", tarSha256: "3".repeat(64), bytes: 1,
      inventory: [...publicFiles.keys()].sort().map(path => {
        const bytes = publicFiles.get(path)!;
        return { path, bytes: bytes.length, sha256: hash(bytes) };
      }) },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const flatReceipt = {
    ...receipt, workflow: { ...receipt.workflow, runId },
    ...(menu ? { operation: "promote", standingPolicy: options.standingPolicy } : {}),
    release: { id: publishedReleaseId, ...(menu && { ...menu,
      sourceObservationCount: menu.sourceObservationCount + (options.receiptCountsMismatch ? 1 : 0),
      publishedObservationCount: menu.publishedObservationCount + (options.receiptCountsMismatch ? 1 : 0),
    }) },
    candidate: { ...receipt.candidate, sourceSha: fixtureSource, manifestSha256: hash(manifestBytes) },
  };
  const zippedReceipt = storedZip("pages-receipt.json", Buffer.from(JSON.stringify(flatReceipt)));
  const artifactDigest = `sha256:${hash(zippedReceipt)}`;
  let markerCalls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/actions/workflows/347992874/runs?")) return json({ total_count: runId === 10 ? 1 : 2,
      workflow_runs: runId === 10 ? [{ id: 10, run_attempt: 1 }] : [{ id: 10, run_attempt: 1 }, { id: runId, run_attempt: 1 }] });
    if (runId !== 10 && url.includes("/actions/runs/10/attempts/1") && !url.includes("/jobs")) {
      return json({ id: 10, workflow_id: 347_992_874, run_attempt: 1,
        path: ".github/workflows/deploy-github-pages.yml", event: "workflow_dispatch", head_branch: "main",
        head_sha: sha, status: "completed", conclusion: "success" });
    }
    if (url.includes(`/actions/runs/${runId}/artifacts?`)) return json({ total_count: 1, artifacts: [{
      id: receiptArtifactId, name: `lionlog-pages-receipt-${runId}-1`, digest: artifactDigest,
      expires_at: "2099-01-01T00:00:00.000Z", expired: false,
      workflow_run: { id: runId, head_sha: sha, head_repository_id: 1_346_360_244 },
    }] });
    if (url.includes(`/actions/runs/${runId}/attempts/1/jobs?`)) return json({ total_count: 3, jobs: [
      { id: 99, name: "validate-and-stage", run_id: runId, run_attempt: 1, head_sha: sha,
        status: "completed", conclusion: "success", steps: [
          "Validate immutable input shapes", "Read exact GitHub provenance", "Bind the exact public predecessor before approval",
          "Download exact retained inputs", "Validate candidate and extract exact site bytes",
          "Stage exact bytes with official Pages artifact action", "Re-download and verify staged bytes",
          "Retain compact preapproval evidence", "Normalize retained preapproval wrapper digest", "Publish release authorization summary",
        ].map((name, index) => ({ number: index + 1, name, status: "completed", conclusion: "success" })) },
      { id: 100, name: "deploy", run_id: runId, run_attempt: 1, head_sha: sha,
        status: "completed", conclusion: "success", steps: [
          "Download exact preapproval summary", "Recheck all authority immediately before submission",
          "Record official submission boundary", "Deploy with official Pages action",
        ].map((name, index) => ({ number: index + 1, name, status: "completed", conclusion: "success" })) },
      { id: 101, name: "verify-public", run_id: runId, run_attempt: 1, head_sha: sha,
        status: "completed", conclusion: "success", steps: [
          "Recover exact summary and manifest", "Verify public inventory and mobile PWA behavior",
          "Create one flat retained receipt", "Retain flat receipt", "Require fully verified known-good result",
        ].map((name, index) => ({ number: index + 1, name, status: "completed", conclusion: "success" })) },
    ] });
    if (url.includes(`/actions/runs/${runId}/attempts/1`)) return json({
      id: runId, workflow_id: 347_992_874, run_attempt: 1,
      path: ".github/workflows/deploy-github-pages.yml", event: "workflow_dispatch", head_branch: "main",
      head_sha: sha, status: "completed", conclusion: "success",
    });
    if (url.includes(`/actions/artifacts/${receiptArtifactId}/zip`)) return new Response(Uint8Array.from(zippedReceipt), { status: 200 });
    if (url.startsWith("https://crunchybrunch.github.io/lionlog/")) {
      const path = url.slice("https://crunchybrunch.github.io/lionlog/".length);
      if (path === "release.json") markerCalls += 1;
      const bytes = options.driftPublic && path === "release.json" && markerCalls >= 2
        ? Buffer.from(JSON.stringify({ ...marker, releaseId: publishedReleaseId === "f".repeat(64) ? releaseId : "f".repeat(64) })) : publicFiles.get(path);
      if (!bytes) return new Response("missing", { status: 404 });
      const response = new Response(Uint8Array.from(bytes), { status: 200, headers: { "content-type": path === "release.json" ? "application/json" : "text/plain" } });
      Object.defineProperty(response, "url", { value: url });
      return response;
    }
    return new Response("missing", { status: 404 });
  };
  return { manifestBytes, fetchImpl, artifactDigest };
}

function storedZip(name: string, data: Buffer): Buffer {
  const filename = Buffer.from(name);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38); central.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12); end.writeUInt32LE(local.length + filename.length + data.length, 16);
  return Buffer.concat([local, filename, data, central, filename, end]);
}

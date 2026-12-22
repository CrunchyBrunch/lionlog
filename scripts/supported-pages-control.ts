import { assertStagingFailure, type StagingFailure } from "./staging-failure.ts";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import reviewedPublishedReceipt from "../infrastructure/publication/published-incident-receipt.json" with { type: "json" };
import {
  LIONLOG_REPOSITORY,
  LIONLOG_REPOSITORY_ID,
  PROMOTION_WORKFLOW_ID,
  TARGET_BASE_PATH,
  TARGET_ORIGIN,
  validatePublicationReleaseManifest,
} from "../infrastructure/publication/release-contract.ts";
import type { ValidatedRelease } from "./supported-pages-release.ts";
import { ACTION_HEADROOM_MS } from "./supported-pages-release.ts";
import { assertStandingPublicationPolicy, isBoundedNameOmissionPolicy } from "../infrastructure/publication/standing-policy.ts";
import { assertExpectedPredecessor, validateExpectedPredecessor, type PublicReleaseObservation } from "./public-release-state.ts";
import type {
  IncidentCollectionEvidence,
  IncidentJobEvidence,
  IncidentStepEvidence,
  LegacyAttemptEvidence,
  LegacyStepEvidence,
} from "./collect-pages-attempt-history.ts";
import { validatePublishedIncidentRecord, type PublishedIncident } from "./published-incident.ts";
import { matchesPublishedJobLogEvidence } from "./published-incident-job-logs.ts";
import type { PublishedResolution } from "./published-incident-collection.ts";
import type { PublishedPredecessorCheck } from "./published-final-predecessor.ts";
import { assertVerifiedPublicationCheckpoint, assertCheckpointPublicProof, loadPublicationCheckpoint, observeCheckpointPublicProof, type CheckpointPublicProof, type VerifiedPublicationCheckpoint } from "./publication-checkpoint.ts";
import { branchFromProductionRef } from "./supported-pages-release.ts";
import { parseArtifactZip } from "./artifact-zip.ts";
import { expectedPublicPublication, matchesReceiptlessPublication, RECEIPTLESS_PUBLICATION, validateReceiptlessIncident, type ExpectedPublication, type ReceiptlessIncident } from "./receiptless-publication.ts";

const SHA256 = /^[a-f0-9]{64}$/;
const GIT_SHA = /^[a-f0-9]{40}$/;
const ARTIFACT_DIGEST = /^sha256:[a-f0-9]{64}$/;
const WORKFLOW_PATH = ".github/workflows/deploy-github-pages.yml";

export type PreapprovalSummary = Omit<ValidatedRelease, "summaryVersion"> & {
  summaryVersion: "lionlog.pages-preapproval.v1";
  staged: {
    artifactId: number;
    artifactName: string;
    artifactDigest: string;
    artifactExpiresAt: string;
    tarSha256: string;
  };
};

interface IncidentBase {
  runId: number;
  runAttempt: number;
  workflowSha: string;
  collectorEvidence: IncidentCollectionEvidence;
  checkedAt: string;
  note: string;
}

export interface UnknownPublicationIncident extends IncidentBase {
  candidateArtifactId: number;
  stagedArtifactId: number;
  repositoryDeploymentId: number;
  outcome: "resolved-unknown-no-publication";
  publicReleaseId: "NONE_404";
}

export interface LegacyPreSubmissionIncident extends IncidentBase {
  outcome: "resolved-legacy-pre-submission-failure";
  legacyEvidence: {
    validationFailure: LegacyStepEvidence;
    deploymentBoundary: LegacyStepEvidence;
  };
}

export type Incident = UnknownPublicationIncident | LegacyPreSubmissionIncident | PublishedIncident | ReceiptlessIncident;

export interface FinalState {
  repository: { id: number; full_name: string };
  main: { sha: string };
  workflowRun: {
    id: number; workflow_id: number; path: string; event: string; head_sha: string;
    head_branch: string; run_attempt: number; status: string; conclusion: null;
  };
  candidateRun: { id: number; head_sha: string; head_branch?: string; status: string; conclusion: string; run_attempt: number };
  candidateArtifact: { id: number; digest: string; expired: boolean; expires_at: string };
  stagedArtifacts: Array<{ id: number; name: string; digest: string; expired: boolean; expires_at: string }>;
  ciRun: { id: number; head_sha: string; status: string; conclusion: string; run_attempt: number };
  priorAttempts: PriorAttemptEvidence[];
  publicPredecessor: PublicReleaseObservation;
  publishedPredecessorCheck?: PublishedPredecessorCheck | null;
  rollbackReceiptArtifact: null | { id: number; digest: string; expired: boolean; expires_at: string; workflow_run: { id: number; head_sha: string } };
  rollbackReceiptRun: null | { id: number; head_sha: string; status: string; conclusion: string; run_attempt: number };
}

export interface PriorAttemptEvidence {
  stagingFailure?: StagingFailure;
  runId: number;
  workflowId: number;
  workflowPath: string;
  workflowSha: string;
  event: string;
  headBranch: string;
  runAttempt: number;
  status: string;
  conclusion: string | null;
  jobsComplete: boolean;
  finalGateConclusion: string | null;
  submissionBoundaryConclusion: string | null;
  deploymentConclusion: string | null;
  incidentEvidence: IncidentCollectionEvidence | null;
  publishedResolution?: PublishedResolution | null;
  legacyEvidence: LegacyAttemptEvidence;
  receipt: null | {
    artifactId: number;
    artifactDigest: string;
    artifactExpiresAt: string;
    content: Record<string, unknown>;
  };
}

export function validatePreapprovalSummary(value: unknown): PreapprovalSummary {
  const summary = value as PreapprovalSummary;
  if (
    summary?.summaryVersion !== "lionlog.pages-preapproval.v1"
    || (summary.operation !== "promote" && summary.operation !== "rollback")
    || !GIT_SHA.test(summary.workflow?.sha ?? "")
    || !positive(summary.workflow?.runId)
    || summary.workflow?.runAttempt !== 1
    || !positive(summary.candidate?.runId)
    || !GIT_SHA.test(summary.candidate?.sourceSha ?? "")
    || !positive(summary.candidate?.artifactId)
    || !summary.candidate?.artifactName?.startsWith("lionlog-live-")
    || !ARTIFACT_DIGEST.test(summary.candidate?.artifactDigest ?? "")
    || !SHA256.test(summary.candidate?.manifestSha256 ?? "")
    || !Number.isFinite(Date.parse(summary.candidate?.artifactExpiresAt ?? ""))
    || !positive(summary.ci?.runId)
    || !SHA256.test(summary.release?.id ?? "")
    || summary.release?.kind !== "live"
    || !/^\d{4}-\d{2}-\d{2}$/.test(summary.release?.serviceDate ?? "")
    || (summary.release?.coverage !== "complete" && summary.release?.coverage !== "partial")
    || !Number.isSafeInteger(summary.release?.omissions?.["invalid-name"])
    || (summary.release?.omissions?.["invalid-name"] ?? -1) < 0
    || !Number.isFinite(Date.parse(summary.release?.earliestFreshUntil ?? ""))
    || !Number.isFinite(Date.parse(summary.release?.earliestRetainUntil ?? ""))
    || !Array.isArray(summary.site?.inventory) || summary.site.inventory.length === 0
    || !positive(summary.staged?.artifactId)
    || summary.staged?.artifactName !== `lionlog-pages-${summary.workflow?.runId}-1`
    || !ARTIFACT_DIGEST.test(summary.staged?.artifactDigest ?? "")
    || !SHA256.test(summary.staged?.tarSha256 ?? "")
    || !Number.isFinite(Date.parse(summary.staged?.artifactExpiresAt ?? ""))
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(summary.authorization?.approvalExpiresAt ?? "")
    || !Number.isFinite(Date.parse(summary.authorization?.approvalExpiresAt ?? ""))
    || (typeof summary.authorization?.predecessorReleaseId !== "string")
    || (summary.operation === "promote" && summary.rollbackReceipt !== null)
    || (summary.operation === "rollback" && summary.rollbackReceipt === null)
  ) throw new Error("Preapproval summary is invalid.");
  if (new Date(summary.authorization.approvalExpiresAt).toISOString() !== summary.authorization.approvalExpiresAt) {
    throw new Error("Preapproval summary approval expiry is not canonical.");
  }
  validateExpectedPredecessor(summary.authorization.predecessorReleaseId);
  if (summary.authorization.standingPolicy !== undefined) {
    assertStandingPublicationPolicy({ policy: summary.authorization.standingPolicy, operation: summary.operation, menu: summary.release });
  }
  return summary;
}

export function verifyFinalState(options: {
  summary: unknown;
  state: FinalState;
  incidents: { historyVersion: string; incidents: Incident[] };
  now: Date;
  checkpoint?: VerifiedPublicationCheckpoint;
  checkpointPublicProof?: CheckpointPublicProof;
  productionRef?: string;
  productionSha?: string;
  standingPolicy?: string;
  candidateManifestBytes?: Buffer;
}): PreapprovalSummary {
  const branch = options.productionRef ? branchFromProductionRef(options.productionRef) : "main";
  if (options.productionRef && (!options.productionSha || !GIT_SHA.test(options.productionSha)
    || !options.checkpoint || !options.checkpointPublicProof)) {
    throw new Error("Automatic promotion requires an exact production pin and verified checkpoint public proof.");
  }
  if (options.checkpoint) assertVerifiedPublicationCheckpoint(options.checkpoint);
  const summary = validatePreapprovalSummary(options.summary);
  if (options.productionRef) {
    const summaryPolicy = summary.authorization.standingPolicy;
    assertStandingPublicationPolicy({ policy: summaryPolicy, operation: summary.operation, menu: summary.release });
    if (summaryPolicy !== options.standingPolicy) throw new Error("Automatic standing policy changed after staging.");
    const bytes = options.candidateManifestBytes;
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== summary.candidate.manifestSha256) {
      throw new Error("Final candidate manifest differs from the staged digest.");
    }
    const manifest = validatePublicationReleaseManifest(JSON.parse(bytes.toString("utf8")));
    const menu = manifest.menu;
    if (!menu || manifest.releaseId !== summary.release.id || manifest.source.workflowRunId !== summary.candidate.runId
      || manifest.source.commitSha !== summary.candidate.sourceSha || menu.serviceDate !== summary.release.serviceDate
      || menu.coverage !== summary.release.coverage || menu.omissions["invalid-name"] !== summary.release.omissions["invalid-name"]
      || (isBoundedNameOmissionPolicy(summaryPolicy) && (
        menu.sourceObservationCount !== summary.release.sourceObservationCount
        || menu.publishedObservationCount !== summary.release.publishedObservationCount))) {
      throw new Error("Final candidate manifest differs from staged release evidence.");
    }
    assertStandingPublicationPolicy({ policy: summaryPolicy, operation: summary.operation, menu });
  }
  if (!options.productionRef && summary.authorization.standingPolicy !== undefined) {
    throw new Error("Manual submission cannot claim standing authority.");
  }
  const { state } = options;
  if (!Number.isFinite(options.now.getTime())) throw new Error("Final verification time is invalid.");
  if (state.repository.id !== LIONLOG_REPOSITORY_ID || state.repository.full_name !== LIONLOG_REPOSITORY) throw new Error("Repository identity drifted.");
  if (options.productionRef && (summary.workflow.sha !== options.productionSha || summary.candidate.sourceSha !== options.productionSha)) {
    throw new Error("Automatic workflow or candidate source differs from the approved pin.");
  }
  if (state.main.sha !== summary.workflow.sha) throw new Error(options.productionRef
    ? "Authoritative production ref drifted after staging." : "Authoritative main drifted after staging.");
  const run = state.workflowRun;
  if (
    run.id !== summary.workflow.runId || run.workflow_id !== PROMOTION_WORKFLOW_ID || run.path !== WORKFLOW_PATH
    || run.event !== "workflow_dispatch" || run.head_sha !== summary.workflow.sha || run.head_branch !== branch
    || run.run_attempt !== 1 || run.status !== "in_progress" || run.conclusion !== null
  ) throw new Error("Promotion workflow identity drifted.");
  if (
    state.candidateRun.id !== summary.candidate.runId || state.candidateRun.head_sha !== summary.candidate.sourceSha
    || state.candidateRun.run_attempt !== 1 || state.candidateRun.status !== "completed" || state.candidateRun.conclusion !== "success"
    || (options.productionRef && state.candidateRun.head_branch !== branch)
  ) throw new Error("Candidate producer state drifted.");
  if (
    state.candidateArtifact.id !== summary.candidate.artifactId || state.candidateArtifact.digest !== summary.candidate.artifactDigest
    || state.candidateArtifact.expired || state.candidateArtifact.expires_at !== summary.candidate.artifactExpiresAt
    || Date.parse(state.candidateArtifact.expires_at) < options.now.getTime() + ACTION_HEADROOM_MS
  ) throw new Error("Candidate artifact state drifted.");
  const staged = state.stagedArtifacts.filter((artifact) => artifact.name === summary.staged.artifactName);
  if (
    staged.length !== 1 || staged[0].id !== summary.staged.artifactId || staged[0].digest !== summary.staged.artifactDigest
    || staged[0].expired || staged[0].expires_at !== summary.staged.artifactExpiresAt
    || Date.parse(staged[0].expires_at) < options.now.getTime() + ACTION_HEADROOM_MS
  ) throw new Error("Staged Pages artifact identity drifted or is not unique.");
  if (
    state.ciRun.id !== summary.ci.runId || state.ciRun.head_sha !== summary.candidate.sourceSha
    || state.ciRun.run_attempt !== 1 || state.ciRun.status !== "completed" || state.ciRun.conclusion !== "success"
  ) throw new Error("Exact-source CI state drifted.");
  if (Date.parse(summary.authorization.approvalExpiresAt) < options.now.getTime() + ACTION_HEADROOM_MS) {
    throw new Error("Project Manager approval expired or lacks supported-action headroom.");
  }
  if (Date.parse(summary.release.earliestRetainUntil) < options.now.getTime() + ACTION_HEADROOM_MS) throw new Error("Candidate retention lacks supported-action headroom.");
  if (summary.operation === "promote" && Date.parse(summary.release.earliestFreshUntil) < options.now.getTime() + ACTION_HEADROOM_MS) {
    throw new Error("Candidate freshness fell below the promotion floor while awaiting approval.");
  }
  assertExpectedPredecessor(summary.authorization.predecessorReleaseId, state.publicPredecessor);
  if (state.publicPredecessor.state === "present" && state.publicPredecessor.releaseId === summary.release.id) {
    throw new Error("The candidate release is already public; duplicate submission is forbidden.");
  }
  const expectedPublic = options.checkpoint
    ? expectedPublicPublication(options.checkpoint, options.incidents, options.now) : undefined;
  if (options.checkpoint && (
    state.publicPredecessor.state !== "present"
    || state.publicPredecessor.releaseId !== expectedPublic!.releaseId
    || summary.workflow.runId <= options.checkpoint.boundary.runId
    || state.priorAttempts.some((attempt) => attempt.runId <= options.checkpoint!.boundary.runId)
  )) throw new Error("Checkpoint boundary or public predecessor drifted before submission.");
  if (summary.operation === "rollback") {
    const approved = summary.rollbackReceipt;
    if (
      approved === null
      || state.rollbackReceiptArtifact?.id !== approved.artifactId
      || state.rollbackReceiptArtifact.digest !== approved.artifactDigest
      || state.rollbackReceiptArtifact.expires_at !== approved.artifactExpiresAt
      || state.rollbackReceiptArtifact.expired
      || Date.parse(state.rollbackReceiptArtifact.expires_at) < options.now.getTime() + ACTION_HEADROOM_MS
      || state.rollbackReceiptArtifact.workflow_run.id !== approved.runId
      || state.rollbackReceiptArtifact.workflow_run.head_sha !== approved.sourceWorkflowSha
      || state.rollbackReceiptRun?.id !== approved.runId
      || state.rollbackReceiptRun.head_sha !== approved.sourceWorkflowSha
      || state.rollbackReceiptRun.run_attempt !== 1
      || state.rollbackReceiptRun.status !== "completed"
      || state.rollbackReceiptRun.conclusion !== "success"
    ) throw new Error("Rollback receipt authority drifted.");
  } else if (summary.rollbackReceipt !== null || state.rollbackReceiptArtifact !== null || state.rollbackReceiptRun !== null) {
    throw new Error("Promotion unexpectedly carries rollback authority.");
  }

  if (
    !hasExactKeys(options.incidents, ["historyVersion", "incidents"])
    || options.incidents.historyVersion !== "lionlog.pages-incident-history.v1"
    || !Array.isArray(options.incidents.incidents)
  ) {
    throw new Error("Pages incident history is invalid.");
  }
  const incidentMap = new Map<string, Incident>();
  for (const incident of options.incidents.incidents) {
    validateIncident(incident, options.now);
    if (incidentMap.has(`${incident.runId}/${incident.runAttempt}`)) {
      throw new Error("Pages incident history contains an invalid or duplicate record.");
    }
    incidentMap.set(`${incident.runId}/${incident.runAttempt}`, incident);
  }
  const priorKeys = new Set<string>();
  for (const prior of state.priorAttempts) {
    const priorKey = `${prior.runId}/${prior.runAttempt}`;
    if (priorKeys.has(priorKey)) throw new Error("Earlier Pages attempt history contains duplicate run/attempt evidence.");
    priorKeys.add(priorKey);
    const priorCandidate = (prior.receipt?.content as { candidate?: { artifactId?: unknown } } | undefined)?.candidate;
    if (priorCandidate?.artifactId === summary.candidate.artifactId) {
      throw new Error("The exact candidate artifact was already submitted or attempted.");
    }
    if (
      prior.runId === summary.workflow.runId || !positive(prior.runId) || prior.workflowId !== PROMOTION_WORKFLOW_ID
      || prior.workflowPath !== WORKFLOW_PATH || !GIT_SHA.test(prior.workflowSha) || prior.event !== "workflow_dispatch"
      || (prior.headBranch !== "main" && prior.headBranch !== branch) || !positive(prior.runAttempt) || prior.status !== "completed"
      || !terminalConclusion(prior.conclusion) || prior.jobsComplete !== true
      || !isLegacyEvidenceContainer(prior.legacyEvidence)
      || (prior.incidentEvidence !== null && !isIncidentCollectionEvidence(prior.incidentEvidence, prior.headBranch))
    ) {
      throw new Error("Earlier Pages attempt history is incomplete or invalid.");
    }
    const incident = incidentMap.get(priorKey);
    if (prior.stagingFailure !== undefined) {
      if (incident || !options.checkpoint || !options.productionRef || summary.operation !== "promote"
        || prior.runId >= summary.workflow.runId) throw new Error("Unexpected staging failure evidence.");
      assertStagingFailure(prior, branch, summary.candidate.runId);
      continue;
    }
    if (isKnownGoodAttempt(prior) || isProvenPreSubmissionFailure(prior)) {
      if (prior.incidentEvidence !== null || prior.publishedResolution != null
        || incident?.outcome === "resolved-published-browser-unverified" || incident?.outcome === RECEIPTLESS_PUBLICATION) {
        throw new Error("Earlier Pages attempt carries unexpected incident evidence.");
      }
      continue;
    }
    if (
      !incident || incident.runAttempt !== prior.runAttempt || incident.workflowSha !== prior.workflowSha
      || prior.status !== incident.collectorEvidence.status || prior.conclusion !== incident.collectorEvidence.conclusion
      || !exactIncidentEvidence(prior.incidentEvidence, incident.collectorEvidence)
      || (incident.outcome === "resolved-legacy-pre-submission-failure" && !matchesLegacyPreSubmissionFailure(prior, incident))
      || (incident.outcome === "resolved-published-browser-unverified" && !matchesPublishedIncident(prior, incident))
      || (incident.outcome === RECEIPTLESS_PUBLICATION && !matchesReceiptlessPublication(prior, incident))
      || (incident.outcome !== "resolved-published-browser-unverified" && prior.publishedResolution != null)
    ) {
      throw new Error(`Earlier Pages submission attempt ${prior.runId}/${prior.runAttempt} is unknown or unresolved.`);
    }
  }
  const published = options.incidents.incidents.filter((incident): incident is PublishedIncident =>
    incident.outcome === "resolved-published-browser-unverified");
  if (published.length > 1) throw new Error("Multiple published incident records are unsupported.");
  if (published.length === 1) {
    const coveredByCheckpoint = options.checkpoint && published[0].runId <= options.checkpoint.boundary.runId;
    if (!coveredByCheckpoint && !priorKeys.has(`${published[0].runId}/${published[0].runAttempt}`)) {
      throw new Error("Published incident attempt is absent from complete prior history.");
    }
    if (summary.candidate.runId === published[0].evidence.release.candidateProducerRunId
      || summary.candidate.artifactId === published[0].evidence.artifacts.candidate.id
      || summary.ci.runId === published[0].evidence.release.exactSourceCiRunId) {
      throw new Error("Expired historical candidate or CI cannot be reused by reconciliation.");
    }
    if (!coveredByCheckpoint) verifyPublishedPredecessorCheck(published[0], state, options.now);
    else if (state.publishedPredecessorCheck != null) throw new Error("Covered published incident carries an unnecessary predecessor proof.");
  } else if (state.publishedPredecessorCheck != null) {
    throw new Error("Unexpected published predecessor proof.");
  }
  if (expectedPublic?.incident && !priorKeys.has(`${expectedPublic.incident.runId}/${expectedPublic.incident.runAttempt}`)) {
    throw new Error("Receiptless publication attempt is absent from complete prior history.");
  }
  if (options.checkpoint) assertCheckpointPublicProof(options.checkpoint, options.checkpointPublicProof, expectedPublic);
  return summary;
}

function verifyPublishedPredecessorCheck(incident: PublishedIncident, state: FinalState, now: Date): void {
  const check = state.publishedPredecessorCheck;
  const observation = state.publicPredecessor;
  if (!check || observation.state !== "present" || check.releaseId !== observation.releaseId
    || check.evidenceDigest !== incident.decision.evidenceDigest
    || !Number.isFinite(Date.parse(check.markerObservedAt))
    || Date.parse(check.markerObservedAt) > now.getTime()
    || now.getTime() - Date.parse(check.markerObservedAt) > 120_000) {
    throw new Error("Published incident final predecessor proof is missing or stale.");
  }
  if (observation.releaseId === incident.evidence.release.id) {
    if (check.phase !== "incident-release" || check.fileCount !== 51
      || !check.inventoryStartedAt || !check.inventoryCompletedAt
      || !Number.isFinite(Date.parse(check.inventoryStartedAt))
      || !Number.isFinite(Date.parse(check.inventoryCompletedAt))
      || Date.parse(check.inventoryStartedAt) > Date.parse(check.inventoryCompletedAt)
      || Date.parse(check.inventoryCompletedAt) > Date.parse(check.markerObservedAt)) {
      throw new Error("Published incident first corrective inventory/marker order is invalid.");
    }
    return;
  }
  if (check.phase !== "later-known-good" || check.fileCount !== 0
    || check.inventoryStartedAt !== null || check.inventoryCompletedAt !== null) {
    throw new Error("Published incident later predecessor phase is invalid.");
  }
  const qualifying = state.priorAttempts.filter((attempt) => {
    const release = attempt.receipt?.content.release as { id?: unknown } | undefined;
    return attempt.runId > incident.runId && release?.id === observation.releaseId && isKnownGoodAttempt(attempt);
  });
  if (qualifying.length !== 1) throw new Error("Later public predecessor lacks one independently known-good attempt.");
}

function validateIncident(incident: Incident, now: Date): void {
  if (incident?.outcome === "resolved-published-browser-unverified") {
    validatePublishedIncidentRecord(incident, now);
    return;
  }
  if (incident?.outcome === RECEIPTLESS_PUBLICATION) {
    validateReceiptlessIncident(incident, now);
    if (!isIncidentCollectionEvidence(incident.collectorEvidence, incident.collectorEvidence.headBranch)
      || incident.collectorEvidence.jobs.some((job) => job.runId !== incident.runId
        || job.runAttempt !== incident.runAttempt || job.headSha !== incident.workflowSha)) {
      throw new Error("Pages incident history contains an invalid or duplicate record.");
    }
    return;
  }
  const commonValid = positive(incident?.runId) && positive(incident?.runAttempt) && GIT_SHA.test(incident?.workflowSha ?? "")
    && Number.isFinite(Date.parse(incident?.checkedAt ?? "")) && Date.parse(incident.checkedAt) <= now.getTime()
    && typeof incident?.note === "string" && incident.note.length >= 20
    && isIncidentCollectionEvidence(incident?.collectorEvidence)
    && incident.collectorEvidence.jobs.every((job) => (
      job.runId === incident.runId && job.runAttempt === incident.runAttempt && job.headSha === incident.workflowSha
    ));
  if (!commonValid) throw new Error("Pages incident history contains an invalid or duplicate record.");
  if (incident.outcome === "resolved-unknown-no-publication") {
    if (
      !hasExactKeys(incident, ["candidateArtifactId", "checkedAt", "collectorEvidence", "note", "outcome", "publicReleaseId", "repositoryDeploymentId", "runAttempt", "runId", "stagedArtifactId", "workflowSha"])
      || !positive(incident.candidateArtifactId) || !positive(incident.stagedArtifactId) || !positive(incident.repositoryDeploymentId)
      || incident.publicReleaseId !== "NONE_404" || !isIncidentCollectionEvidence(incident.collectorEvidence)
    ) throw new Error("Pages incident history contains an invalid or duplicate record.");
    return;
  }
  if (
    incident.outcome !== "resolved-legacy-pre-submission-failure"
    || !hasExactKeys(incident, ["checkedAt", "collectorEvidence", "legacyEvidence", "note", "outcome", "runAttempt", "runId", "workflowSha"])
    || !isIncidentCollectionEvidence(incident.collectorEvidence) || !isLegacyFailureShape(incident.legacyEvidence)
    || !legacyEvidenceMatchesCollection(incident.legacyEvidence, incident.collectorEvidence)
  ) throw new Error("Pages incident history contains an invalid or duplicate record.");
}

function matchesPublishedIncident(prior: PriorAttemptEvidence, incident: PublishedIncident): boolean {
  const proof = prior.publishedResolution;
  const receipt = prior.receipt;
  const content = receipt?.content as Record<string, unknown> | undefined;
  const official = content?.official as Record<string, unknown> | undefined;
  const publicChecks = content?.public as Record<string, unknown> | undefined;
  const expectedDecision = incident.decision;
  return proof != null && receipt != null && content != null
    && prior.runId === incident.runId && prior.runAttempt === incident.runAttempt
    && prior.workflowSha === incident.workflowSha && prior.status === "completed" && prior.conclusion === "failure"
    && prior.finalGateConclusion === "success" && prior.submissionBoundaryConclusion === "success"
    && prior.deploymentConclusion === "success"
    && receipt.artifactId === incident.evidence.artifacts.receipt.id
    && receipt.artifactDigest === incident.evidence.artifacts.receipt.wrapperDigest
    && receipt.artifactExpiresAt === incident.evidence.artifacts.receipt.expiresAt
    && proof.evidenceDigest === expectedDecision.evidenceDigest
    && proof.runId === incident.runId && proof.runAttempt === incident.runAttempt
    && proof.workflowSha === incident.workflowSha && proof.releaseId === incident.evidence.release.id
    && proof.receiptArtifactId === receipt.artifactId && proof.receiptArtifactDigest === receipt.artifactDigest
    && matchesPublishedJobLogEvidence(incident, proof.logEvidence)
    && proof.decision.commentId === expectedDecision.commentId
    && proof.decision.evidenceDigest === expectedDecision.evidenceDigest
    && proof.decision.actorId === expectedDecision.actorId
    && proof.decision.decidedAt === expectedDecision.decidedAt
    && proof.decision.pullRequestNumber === expectedDecision.pullRequestNumber
    && GIT_SHA.test(proof.decision.mergedCommitSha)
    && isDeepStrictEqual(content, reviewedPublishedReceipt)
    && content.receiptVersion === "lionlog.pages-flat-receipt.v1"
    && content.knownGood === false && content.unresolved === true
    && official?.submissionStarted === true && official.result === "success"
    && official.pageUrl === incident.evidence.officialPages.targetUrl && official.deploymentId === null
    && publicChecks?.markerVerified === true && publicChecks.inventoryVerified === true
    && publicChecks.browserVerified === false
    && isDeepStrictEqual(content.workflow, {
      runId: incident.runId, runAttempt: incident.runAttempt, sha: incident.workflowSha,
    })
    && (content.release as { id?: unknown } | undefined)?.id === incident.evidence.release.id
    && (content.candidate as { artifactId?: unknown } | undefined)?.artifactId === incident.evidence.artifacts.candidate.id
    && (content.staged as { artifactId?: unknown } | undefined)?.artifactId === incident.evidence.artifacts.staged.id;
}

function legacyEvidenceMatchesCollection(legacy: LegacyAttemptEvidence, collection: IncidentCollectionEvidence): boolean {
  return [legacy.validationFailure, legacy.deploymentBoundary].every((step) => {
    if (step === null) return true;
    const job = collection.jobs.find((candidate) => candidate.jobId === step.jobId && candidate.jobName === step.jobName);
    if (!job || job.jobStatus !== step.jobStatus || job.jobConclusion !== step.jobConclusion) return false;
    if (step.stepNumber === null || step.stepName === null) {
      return step.stepNumber === null && step.stepName === null && job.steps.length === 0
        && step.stepStatus === job.jobStatus && step.stepConclusion === job.jobConclusion;
    }
    return job.steps.some((candidate) => candidate.stepNumber === step.stepNumber && candidate.stepName === step.stepName
      && candidate.stepStatus === step.stepStatus && candidate.stepConclusion === step.stepConclusion);
  });
}

function matchesLegacyPreSubmissionFailure(attempt: PriorAttemptEvidence, incident: LegacyPreSubmissionIncident): boolean {
  return attempt.status === "completed" && attempt.conclusion === "failure" && attempt.jobsComplete === true
    && attempt.finalGateConclusion === null && attempt.submissionBoundaryConclusion === null && attempt.deploymentConclusion === null
    && attempt.receipt === null && isLegacyFailureShape(attempt.legacyEvidence)
    && exactLegacyEvidence(attempt.legacyEvidence, incident.legacyEvidence);
}

/** Accept a historical exception only when it matches the complete reviewed contract. */
export function isReviewedIncidentPredecessor(attempt: PriorAttemptEvidence, incident: Incident, now: Date): boolean {
  try { validateIncident(incident, now); }
  catch { return false; }
  if (attempt.runId !== incident.runId || attempt.runAttempt !== incident.runAttempt
    || attempt.workflowSha !== incident.workflowSha || attempt.status !== incident.collectorEvidence.status
    || attempt.conclusion !== incident.collectorEvidence.conclusion || attempt.jobsComplete !== true
    || !exactIncidentEvidence(attempt.incidentEvidence, incident.collectorEvidence)) return false;
  if (incident.outcome === "resolved-legacy-pre-submission-failure") {
    return attempt.publishedResolution == null && matchesLegacyPreSubmissionFailure(attempt, incident);
  }
  if (incident.outcome === "resolved-unknown-no-publication") {
    return attempt.receipt === null && attempt.publishedResolution == null;
  }
  if (incident.outcome === RECEIPTLESS_PUBLICATION) return matchesReceiptlessPublication(attempt, incident);
  return matchesPublishedIncident(attempt, incident);
}

function isLegacyFailureShape(value: LegacyAttemptEvidence): value is {
  validationFailure: LegacyStepEvidence;
  deploymentBoundary: LegacyStepEvidence;
} {
  const validation = value?.validationFailure;
  const deployment = value?.deploymentBoundary;
  if (
    !hasExactKeys(value, ["deploymentBoundary", "validationFailure"])
    || !isLegacyStep(validation) || !isLegacyStep(deployment)
    || validation.jobStatus !== "completed" || validation.jobConclusion !== "failure"
    || validation.stepStatus !== "completed" || validation.stepConclusion !== "failure"
    || ![
      "Perform final provenance, state, deadline, and freshness checks",
      "Verify current attempt separately from the known-good rollback target",
    ].includes(validation.stepName ?? "")
  ) return false;
  return deployment.jobStatus === "completed" && deployment.stepStatus === "completed" && deployment.stepConclusion === "skipped" && (
    (deployment.stepName === "Deploy exact staged artifact" && deployment.jobConclusion === "failure")
    || (deployment.stepName === null && deployment.jobName === "deploy" && deployment.jobConclusion === "skipped")
  );
}

function isLegacyStep(value: unknown): value is LegacyStepEvidence {
  const step = value as LegacyStepEvidence;
  return hasExactKeys(value, ["jobConclusion", "jobId", "jobName", "jobStatus", "stepConclusion", "stepName", "stepNumber", "stepStatus"])
    && positive(step?.jobId) && typeof step?.jobName === "string" && step.jobName.length > 0
    && step?.jobStatus === "completed"
    && typeof step?.jobConclusion === "string" && step.jobConclusion.length > 0
    && (step?.stepNumber === null || positive(step?.stepNumber))
    && (step?.stepName === null || (typeof step?.stepName === "string" && step.stepName.length > 0))
    && step?.stepStatus === "completed"
    && typeof step?.stepConclusion === "string" && step.stepConclusion.length > 0;
}

function exactLegacyEvidence(left: LegacyAttemptEvidence, right: LegacyAttemptEvidence): boolean {
  return exactLegacyStep(left.validationFailure, right.validationFailure)
    && exactLegacyStep(left.deploymentBoundary, right.deploymentBoundary);
}

function exactLegacyStep(left: LegacyStepEvidence | null, right: LegacyStepEvidence | null): boolean {
  return left === null || right === null
    ? left === right
    : left.jobId === right.jobId && left.jobName === right.jobName && left.jobStatus === right.jobStatus
      && left.jobConclusion === right.jobConclusion && left.stepNumber === right.stepNumber
      && left.stepName === right.stepName && left.stepStatus === right.stepStatus && left.stepConclusion === right.stepConclusion;
}

function exactIncidentEvidence(left: IncidentCollectionEvidence | null, right: IncidentCollectionEvidence): boolean {
  return left !== null && JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => [key, canonicalize(entry)]));
}

function isIncidentCollectionEvidence(value: unknown, branch = "main"): value is IncidentCollectionEvidence {
  const evidence = value as IncidentCollectionEvidence;
  return hasExactKeys(value, ["conclusion", "event", "headBranch", "jobs", "status", "workflowId", "workflowPath"])
    && evidence.workflowId === PROMOTION_WORKFLOW_ID && evidence.workflowPath === WORKFLOW_PATH
    && evidence.event === "workflow_dispatch" && evidence.headBranch === branch && evidence.status === "completed"
    && terminalConclusion(evidence.conclusion) && Array.isArray(evidence.jobs) && evidence.jobs.length > 0
    && unique(evidence.jobs.map((job) => job.jobId)) && unique(evidence.jobs.map((job) => job.jobName))
    && evidence.jobs.every(isIncidentJobEvidence);
}

function isIncidentJobEvidence(value: unknown): value is IncidentJobEvidence {
  const job = value as IncidentJobEvidence;
  return hasExactKeys(value, ["headSha", "jobConclusion", "jobId", "jobName", "jobStatus", "runAttempt", "runId", "steps"])
    && positive(job.jobId) && positive(job.runId) && positive(job.runAttempt) && GIT_SHA.test(job.headSha ?? "")
    && typeof job.jobName === "string" && job.jobName.length > 0 && job.jobStatus === "completed"
    && terminalConclusion(job.jobConclusion) && Array.isArray(job.steps)
    && unique(job.steps.map((step) => step.stepNumber)) && unique(job.steps.map((step) => step.stepName))
    && job.steps.every(isIncidentStepEvidence);
}

function isIncidentStepEvidence(value: unknown): value is IncidentStepEvidence {
  const step = value as IncidentStepEvidence;
  return hasExactKeys(value, ["stepConclusion", "stepName", "stepNumber", "stepStatus"])
    && positive(step.stepNumber) && typeof step.stepName === "string" && step.stepName.length > 0
    && step.stepStatus === "completed" && terminalConclusion(step.stepConclusion);
}

function terminalConclusion(value: unknown): value is string {
  return typeof value === "string" && ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale"].includes(value);
}

function unique(values: unknown[]): boolean {
  return new Set(values).size === values.length;
}

function isLegacyEvidenceContainer(value: unknown): value is LegacyAttemptEvidence {
  const evidence = value as LegacyAttemptEvidence;
  return hasExactKeys(value, ["deploymentBoundary", "validationFailure"])
    && (evidence.validationFailure === null || isLegacyStep(evidence.validationFailure))
    && (evidence.deploymentBoundary === null || isLegacyStep(evidence.deploymentBoundary));
}

function hasExactKeys(value: unknown, expected: string[]): boolean {
  return typeof value === "object" && value !== null
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort());
}

export function isKnownGoodAttempt(attempt: PriorAttemptEvidence): boolean {
  const receipt = attempt.receipt?.content as AttemptReceipt | undefined;
  return attempt.status === "completed" && attempt.conclusion === "success"
    && attempt.finalGateConclusion === "success"
    && attempt.deploymentConclusion === "success" && attempt.submissionBoundaryConclusion === "success"
    && receipt?.receiptVersion === "lionlog.pages-flat-receipt.v1"
    && receipt.workflow?.runId === attempt.runId && receipt.workflow?.runAttempt === attempt.runAttempt
    && receipt.official?.submissionStarted === true && receipt.official?.result === "success"
    && receipt.public?.markerVerified === true && receipt.public?.inventoryVerified === true && receipt.public?.browserVerified === true
    && receipt.knownGood === true && receipt.unresolved === false;
}

export function isProvenPreSubmissionFailure(attempt: PriorAttemptEvidence): boolean {
  const receipt = attempt.receipt?.content as AttemptReceipt | undefined;
  return attempt.status === "completed" && attempt.conclusion === "failure"
    && attempt.finalGateConclusion === "failure"
    && attempt.submissionBoundaryConclusion === "skipped" && attempt.deploymentConclusion === "skipped"
    && receipt?.receiptVersion === "lionlog.pages-flat-receipt.v1"
    && receipt.workflow?.runId === attempt.runId && receipt.workflow?.runAttempt === attempt.runAttempt
    && receipt.official?.submissionStarted === false && receipt.official?.result === "failure"
    && receipt.public?.markerVerified === false && receipt.public?.inventoryVerified === false && receipt.public?.browserVerified === false
    && receipt.knownGood === false && receipt.unresolved === false;
}

interface AttemptReceipt {
  receiptVersion?: unknown;
  workflow?: { runId?: unknown; runAttempt?: unknown };
  official?: { submissionStarted?: unknown; result?: unknown };
  public?: { markerVerified?: unknown; inventoryVerified?: unknown; browserVerified?: unknown };
  knownGood?: unknown;
  unresolved?: unknown;
}

export function createFlatReceipt(options: {
  summary: unknown;
  recordedAt: string;
  official: { submissionStarted: boolean; result: string; pageUrl: string | null; deploymentId: string | null };
  publicChecks: { markerVerified: boolean; inventoryVerified: boolean; browserVerified: boolean };
}): Record<string, unknown> {
  const summary = validatePreapprovalSummary(options.summary);
  const recordedAt = new Date(options.recordedAt);
  if (!Number.isFinite(recordedAt.getTime())) throw new Error("Receipt timestamp is invalid.");
  const exactPageUrl = `${TARGET_ORIGIN}${TARGET_BASE_PATH}`;
  const knownGood = options.official.submissionStarted
    && options.official.result === "success"
    && options.official.pageUrl === exactPageUrl
    && options.publicChecks.markerVerified
    && options.publicChecks.inventoryVerified
    && options.publicChecks.browserVerified;
  return {
    receiptVersion: "lionlog.pages-flat-receipt.v1",
    recordedAt: recordedAt.toISOString(),
    operation: summary.operation,
    ...(isBoundedNameOmissionPolicy(summary.authorization.standingPolicy)
      ? { standingPolicy: summary.authorization.standingPolicy } : {}),
    workflow: summary.workflow,
    candidate: summary.candidate,
    ci: summary.ci,
    release: summary.release,
    staged: summary.staged,
    rollbackSource: summary.rollbackReceipt,
    official: options.official,
    public: options.publicChecks,
    knownGood,
    unresolved: options.official.submissionStarted && !knownGood,
  };
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function args(): Map<string, string> {
  return new Map(process.argv.slice(3).map((argument) => {
    const [name, ...value] = argument.split("=");
    return [name, value.join("=")];
  }));
}

async function publicationManifestBytes(publication: ExpectedPublication, token: string): Promise<Buffer> {
  const artifactId = publication.candidateArtifactId;
  const endpoint = `https://api.github.com/repos/${LIONLOG_REPOSITORY}/actions/artifacts/${artifactId}`;
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" };
  const metadataResponse = await fetch(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!metadataResponse.ok) throw new Error("Checkpoint predecessor artifact metadata is unavailable.");
  const metadata = await metadataResponse.json() as { id?: number; digest?: string; expired?: boolean;
    workflow_run?: { id?: number; head_sha?: string } };
  if (metadata.id !== artifactId || metadata.digest !== publication.candidateArtifactDigest
    || metadata.expired !== false || !positive(metadata.workflow_run?.id)
    || metadata.workflow_run?.head_sha !== publication.sourceSha) {
    throw new Error("Checkpoint predecessor artifact identity drifted.");
  }
  const response = await fetch(`${endpoint}/zip`, { headers, redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.url.startsWith("https://")
    || Number(response.headers.get("content-length") ?? 0) > 115_343_360) {
    throw new Error("Checkpoint predecessor artifact wrapper is unavailable or oversized.");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Checkpoint predecessor artifact has no response body.");
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    total += chunk.byteLength;
    if (total > 115_343_360) throw new Error("Checkpoint predecessor artifact wrapper exceeded its size bound.");
    chunks.push(chunk);
  }
  const wrapper = Buffer.concat(chunks);
  if (`sha256:${createHash("sha256").update(wrapper).digest("hex")}` !== publication.candidateArtifactDigest) {
    throw new Error("Checkpoint predecessor artifact wrapper digest differs from the receipt.");
  }
  const entries = parseArtifactZip(wrapper, ["release-manifest.json", "site.tar"]);
  const manifest = entries.find((entry) => entry.path === "release-manifest.json")?.data;
  if (!manifest || createHash("sha256").update(manifest).digest("hex") !== publication.manifestSha256) {
    throw new Error("Checkpoint predecessor manifest digest differs from the receipt.");
  }
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  const values = args();
  const required = (name: string): string => {
    const value = values.get(name);
    if (!value) throw new Error(`Missing ${name}.`);
    return value;
  };
  if (mode === "verify") {
    const productionRef = values.get("--production-ref");
    const writerId = Number(values.get("--checkpoint-writer-id"));
    const loaded = productionRef ? await loadPublicationCheckpoint({
      token: process.env.GH_TOKEN ?? "", authorizedWriterId: writerId,
    }) : undefined;
    const incidents = JSON.parse(await readFile(required("--incidents"), "utf8"));
    const now = new Date(values.get("--now") ?? Date.now());
    const publication = loaded ? expectedPublicPublication(loaded.checkpoint, incidents, now) : undefined;
    const checkpointPublicProof = loaded && publication ? await observeCheckpointPublicProof({
      checkpoint: loaded.checkpoint, publication,
      manifestBytes: (publication.incident ? undefined : loaded.manifestBytes)
        ?? await publicationManifestBytes(publication, process.env.GH_TOKEN ?? ""),
      token: process.env.GH_TOKEN ?? "", authorizedWriterId: writerId,
    }) : undefined;
    const verified = verifyFinalState({
      summary: JSON.parse(await readFile(required("--summary"), "utf8")),
      state: JSON.parse(await readFile(required("--state"), "utf8")),
      incidents,
      now,
      productionRef,
      productionSha: values.get("--production-sha"),
      standingPolicy: productionRef ? required("--standing-policy") : undefined,
      candidateManifestBytes: productionRef ? await readFile(required("--candidate-manifest")) : undefined,
      checkpoint: loaded?.checkpoint,
      checkpointPublicProof,
    });
    process.stdout.write(`${JSON.stringify(verified, null, 2)}\n`);
  } else if (mode === "receipt") {
    const result = JSON.parse(await readFile(required("--result"), "utf8"));
    const receipt = createFlatReceipt({
      summary: JSON.parse(await readFile(required("--summary"), "utf8")),
      recordedAt: values.get("--recorded-at") ?? new Date().toISOString(),
      official: result.official,
      publicChecks: result.public,
    });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } else throw new Error("Supported Pages control mode is invalid.");
}

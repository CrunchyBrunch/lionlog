/**
 * A reviewed deployment that succeeded, but whose verification job stopped before it could retain a receipt.
 * The record moves the expected public release for one exact checkpoint only. It becomes inert when that checkpoint advances.
 */
import { LIONLOG_REPOSITORY } from "../infrastructure/publication/release-contract.ts";
import type { IncidentCollectionEvidence } from "./collect-pages-attempt-history.ts";
import type { PublicationCheckpoint } from "./publication-checkpoint.ts";
import type { PriorAttemptEvidence } from "./supported-pages-control.ts";

export const RECEIPTLESS_PUBLICATION = "resolved-published-without-receipt";

export interface ReceiptlessIncident {
  runId: number;
  runAttempt: number;
  workflowSha: string;
  outcome: typeof RECEIPTLESS_PUBLICATION;
  collectorEvidence: IncidentCollectionEvidence;
  publication: {
    releaseId: string; sourceSha: string; manifestSha256: string;
    candidateRunId: number; candidateArtifactId: number; candidateArtifactDigest: string;
    checkpointRunId: number; checkpointReleaseId: string;
  };
  checkedAt: string;
  note: string;
}

export type ExpectedPublication = Pick<PublicationCheckpoint["publication"],
  "releaseId" | "sourceSha" | "manifestSha256" | "candidateArtifactId" | "candidateArtifactDigest">
  & { incident: { runId: number; runAttempt: number } | null };

const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;

export function validateReceiptlessIncident(value: unknown, now: Date): ReceiptlessIncident {
  const record = value as ReceiptlessIncident;
  const publication = record?.publication;
  const evidence = record?.collectorEvidence;
  const jobs = Array.isArray(evidence?.jobs) ? evidence.jobs : [];
  const [stage, deploy, verify] = jobs;
  const outcome = (job: typeof stage, name: string) => job.steps.find((step) => step.stepName === name)?.stepConclusion;
  if (!exact(record, ["checkedAt", "collectorEvidence", "note", "outcome", "publication", "runAttempt", "runId", "workflowSha"])
    || record.outcome !== RECEIPTLESS_PUBLICATION || !positive(record.runId) || record.runAttempt !== 1
    || !SHA.test(record.workflowSha ?? "") || typeof record.note !== "string" || record.note.length < 20
    || !Number.isFinite(Date.parse(record.checkedAt)) || Date.parse(record.checkedAt) > now.getTime()
    || !exact(publication, ["candidateArtifactDigest", "candidateArtifactId", "candidateRunId", "checkpointReleaseId",
      "checkpointRunId", "manifestSha256", "releaseId", "sourceSha"])
    || !HASH.test(publication.releaseId) || !HASH.test(publication.manifestSha256) || !HASH.test(publication.checkpointReleaseId)
    || publication.releaseId === publication.checkpointReleaseId || publication.sourceSha !== record.workflowSha
    || !positive(publication.candidateArtifactId) || !/^sha256:[a-f0-9]{64}$/.test(publication.candidateArtifactDigest)
    || !positive(publication.checkpointRunId) || !positive(publication.candidateRunId)
    || publication.checkpointRunId >= publication.candidateRunId || publication.candidateRunId >= record.runId
    || evidence?.conclusion !== "failure" || evidence.headBranch === "main"
    || jobs.length !== 3 || jobs.some((job) => !Array.isArray(job?.steps))
    || stage.jobName !== "validate-and-stage" || stage.jobConclusion !== "success"
    || deploy.jobName !== "deploy" || deploy.jobConclusion !== "success"
    || verify.jobName !== "verify-public" || verify.jobConclusion !== "failure"
    || outcome(deploy, "Recheck all authority immediately before submission") !== "success"
    || outcome(deploy, "Record official submission boundary") !== "success"
    || outcome(deploy, "Deploy with official Pages action") !== "success"
    || outcome(verify, "Recover exact summary and manifest") !== "failure"
    || outcome(verify, "Verify public inventory and mobile PWA behavior") !== "skipped"
    || outcome(verify, "Create one flat retained receipt") !== "failure"
    || outcome(verify, "Retain flat receipt") !== "failure") {
    throw new Error(`Receiptless ${LIONLOG_REPOSITORY} publication record is invalid.`);
  }
  return record;
}

export function matchesReceiptlessPublication(prior: PriorAttemptEvidence, record: ReceiptlessIncident): boolean {
  return prior.status === "completed" && prior.conclusion === "failure" && prior.jobsComplete === true
    && prior.headBranch === record.collectorEvidence.headBranch
    && prior.finalGateConclusion === "success" && prior.submissionBoundaryConclusion === "success"
    && prior.deploymentConclusion === "success" && prior.receipt === null && prior.publishedResolution == null
    && prior.stagingFailure === undefined;
}

/** The release the public site must serve now: the checkpoint's, unless one reviewed record is bound to that exact checkpoint. */
export function expectedPublicPublication(
  checkpoint: Pick<PublicationCheckpoint, "boundary" | "publication">, history: unknown, now: Date,
): ExpectedPublication {
  const incidents = (history as { incidents?: unknown })?.incidents;
  if (!Array.isArray(incidents)) throw new Error("Pages incident history is invalid.");
  const bound = incidents.filter((value) => (value as { outcome?: unknown })?.outcome === RECEIPTLESS_PUBLICATION)
    .map((value) => validateReceiptlessIncident(value, now))
    .filter((record) => record.publication.checkpointRunId === checkpoint.boundary.runId
      && record.publication.checkpointReleaseId === checkpoint.publication.releaseId);
  if (bound.length > 1) throw new Error("Multiple receiptless publications are bound to one checkpoint.");
  const publication = bound[0]?.publication ?? checkpoint.publication;
  return {
    releaseId: publication.releaseId, sourceSha: publication.sourceSha, manifestSha256: publication.manifestSha256,
    candidateArtifactId: publication.candidateArtifactId, candidateArtifactDigest: publication.candidateArtifactDigest,
    incident: bound[0] ? { runId: bound[0].runId, runAttempt: bound[0].runAttempt } : null,
  };
}

function exact(value: unknown, keys: string[]): boolean {
  return typeof value === "object" && value !== null
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys);
}

function positive(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0; }

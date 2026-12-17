import { LIONLOG_REPOSITORY_ID, PROMOTION_WORKFLOW_ID } from "../infrastructure/publication/release-contract.ts";
import type { PriorAttemptEvidence } from "./supported-pages-control.ts";

// Only a complete, first-attempt production graph can prove a staged read
// failed before the privileged job ran. Preserve it for both gates to check.
export interface StagingFailure {
  jobs: Record<string, unknown>[];
  artifact: Record<string, unknown>;
}

export const CHECKOUT_STEP = "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
export const NODE_STEP = "Run actions/setup-node@820762786026740c76f36085b0efc47a31fe5020";
export const STAGE_STEPS = [
  "Validate immutable input shapes", "Read exact GitHub provenance",
  "Bind the exact public predecessor before approval", "Download exact retained inputs",
  "Validate candidate and extract exact site bytes", "Stage exact bytes with official Pages artifact action",
  "Re-download and verify staged bytes", "Retain compact preapproval evidence",
  "Normalize retained preapproval wrapper digest", "Publish release authorization summary",
] as const;

export function assertStagingFailure(prior: PriorAttemptEvidence, branch: string, nextProducerId: number) {
  const proof = prior.stagingFailure;
  const artifact = proof?.artifact;
  const source = artifact?.workflow_run as Record<string, unknown> | undefined;
  if (!proof || !Array.isArray(proof.jobs) || proof.jobs.length !== 3 || !artifact || !source
    || prior.workflowId !== PROMOTION_WORKFLOW_ID || prior.workflowPath !== ".github/workflows/deploy-github-pages.yml"
    || prior.event !== "workflow_dispatch" || prior.headBranch !== branch || branch === "main"
    || prior.status !== "completed" || prior.conclusion !== "failure" || prior.runAttempt !== 1
    || !positive(prior.runId) || !positive(nextProducerId) || nextProducerId <= prior.runId
    || !/^[a-f0-9]{40}$/.test(prior.workflowSha) || prior.jobsComplete !== true
    || prior.receipt !== null || prior.finalGateConclusion !== null || prior.submissionBoundaryConclusion !== null
    || prior.deploymentConclusion !== null || prior.incidentEvidence !== null || prior.publishedResolution !== null
    || prior.legacyEvidence.validationFailure !== null || prior.legacyEvidence.deploymentBoundary !== null
    || !positive(artifact.id) || artifact.name !== `lionlog-pages-${prior.runId}-1`
    || typeof artifact.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest)
    || source.id !== prior.runId || source.head_sha !== prior.workflowSha || source.head_branch !== branch
    || source.head_repository_id !== LIONLOG_REPOSITORY_ID || source.repository_id !== LIONLOG_REPOSITORY_ID) {
    throw new Error("Staging failure lacks exact production evidence or a later producer.");
  }
  const ids = new Set<number>();
  for (const name of ["validate-and-stage", "deploy", "verify-public"]) {
    const job = proof.jobs.find(value => value.name === name);
    if (!job || !positive(job.id) || ids.has(job.id) || job.run_id !== prior.runId || job.run_attempt !== 1
      || job.head_sha !== prior.workflowSha || job.head_branch !== branch
      || job.status !== "completed" || !Array.isArray(job.steps)) {
      throw new Error("Staging failure job identity is missing or contradictory.");
    }
    ids.add(job.id);
    if (name !== "validate-and-stage") {
      if (job.conclusion !== "skipped" || job.steps.length !== 0 || job.runner_id !== null || job.runner_name !== null) {
        throw new Error("Staging failure requires both downstream jobs affirmatively skipped.");
      }
      continue;
    }
    const expected = ["Set up job", CHECKOUT_STEP, NODE_STEP, "Run npm ci --ignore-scripts --omit=dev",
      STAGE_STEPS[0], `Run echo "staged=lionlog-pages-${prior.runId}-1" >> "$GITHUB_OUTPUT"`,
      ...STAGE_STEPS.slice(1), "Post " + NODE_STEP, "Post " + CHECKOUT_STEP, "Complete job"];
    const failed = expected.indexOf("Re-download and verify staged bytes");
    const cleanup = expected.indexOf("Post " + NODE_STEP);
    if (job.conclusion !== "failure" || job.steps.length !== expected.length
      || job.steps.some((step, index, steps) => {
        const name = expected[index];
        const outcome = index === failed ? "failure" : index > failed && index < cleanup ? "skipped" : "success";
        const postSetup = name === "Post " + NODE_STEP && step.conclusion === "skipped";
        return !positive(step.number) || (index < cleanup ? step.number !== index + 1 : step.number <= steps[index - 1].number)
          || step.name !== name || step.status !== "completed" || (!postSetup && step.conclusion !== outcome);
      })) {
      throw new Error("Staging failure does not match the exact staged readback step sequence.");
    }
  }
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

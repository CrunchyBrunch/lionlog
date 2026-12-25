import { appendFile, readFile } from "node:fs/promises";
import { collectPagesAttemptHistory } from "./collect-pages-attempt-history.ts";
import { assertCheckpointRunBoundary, loadPublicationCheckpoint } from "./publication-checkpoint.ts";
import { inspect, github, plan, promotionHistory, historyDigest } from "./stage-revisions.mjs";

const env = process.env;
const target = plan(env);
const token = env.GH_TOKEN!;
const { checkpoint, commitSha, manifestBytes } = await loadPublicationCheckpoint({
  token, authorizedWriterId: Number(env.WRITER_ID),
});
if (!manifestBytes) throw new Error("Staging requires the signed checkpoint's manifest.");
const later = await collectPagesAttemptHistory({
  repository: env.GITHUB_REPOSITORY!, currentRunId: Number(env.GITHUB_RUN_ID), token,
  incidentHistory: JSON.parse(await readFile("infrastructure/publication/pages-incident-history.json", "utf8")),
  productionRef: env.PRODUCTION_REF, checkpoint, strictCheckpointEvidence: true,
});
if (later.length) throw new Error("Reconcile all promotions after the signed checkpoint before staging.");

const read = github(token);
const runs = await promotionHistory(read);
assertCheckpointRunBoundary(checkpoint, runs);
const predecessor = {
  history: historyDigest(runs), previewAt: Date.now(),
  state: commitSha, promotion: checkpoint.boundary.runId,
  marker: JSON.parse(manifestBytes.toString()).marker.sha256,
};
const proof = await inspect(target, read, predecessor);
await appendFile(env.GITHUB_OUTPUT!, [
  "receiver=" + target.receiver, "production=" + target.production,
  "proof=" + JSON.stringify(proof), "",
].join("\n"));
await appendFile(env.GITHUB_STEP_SUMMARY!, [
  "## Review the exact LionLog revision change",
  "Setting | Current | Proposed", "--- | --- | ---",
  "GitHub and expected monitor receiver | " + target.receiver + " | " + target.sha,
  "Production branch and both production pins | " + target.production + " | " + target.next,
  "", "Main tree `" + proof.tree + "` passed [CI](https://github.com/CrunchyBrunch/lionlog/actions/runs/" + proof.ci + ").",
  "Signed checkpoint `" + proof.state + "` matches the public marker.",
  "Check the monitor's current pins and both production rulesets before approval.",
  "Approve only this change. The monitor must confirm it separately on its next poll.",
  "Staging does not dispatch publication.", "",
].join("\n"));

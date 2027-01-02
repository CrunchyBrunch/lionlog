// Keep the protected job dependency-free. The read-only preview authenticates the
// checkpoint and history. This job compares their immutable identities again.
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repo = "CrunchyBrunch/lionlog";
const branch = "production/daily-menus";
const sha = /^[a-f0-9]{40}$/;
const receiverKey = "LIONLOG_DISPATCH_RECEIVER_SHA";
const productionKey = "LIONLOG_PRODUCTION_SHA";

function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function plan(e) {
  const receiver = e.PREVIOUS_RECEIVER, production = e.PREVIOUS_PRODUCTION;
  check(e.GITHUB_REPOSITORY === repo && e.GITHUB_REPOSITORY_ID === "1346360244"
    && e.GITHUB_EVENT_NAME === "workflow_dispatch" && e.GITHUB_REF === "refs/heads/main"
    && e.GITHUB_WORKFLOW_REF === repo + "/.github/workflows/stage-revisions.yml@refs/heads/main"
    && e.GITHUB_RUN_ATTEMPT === "1" && e.GITHUB_SHA === e.TARGET
    && e.PRODUCTION_REF === "refs/heads/" + branch && e.WRITER_ID === "349336648"
    && [receiver, production, e.TARGET].every(s => sha.test(s))
    && [e.UPDATE_RULE, e.STAGE_ENV, e.GITHUB_RUN_ID].every(s => /^[1-9]\d*$/.test(s))
    && e.UPDATE_RULE !== "26138115" && ["receiver", "release"].includes(e.SCOPE),
  "Invalid staging authority, scope or pins.");
  const next = e.SCOPE === "release" ? e.TARGET : production;
  check(receiver !== e.TARGET || next !== production, "Already staged. Verify monitor readback.");
  return { run: e.GITHUB_RUN_ID, environment: e.STAGE_ENV, rule: e.UPDATE_RULE,
    receiver, production, sha: e.TARGET, next };
}

export function github(token, request = fetch) {
  check(token, "Missing GitHub credential.");
  return async (route, body = undefined) => {
    const response = await request("https://api.github.com/repos/" + repo + "/" + route, {
      method: body ? "PATCH" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
        "Content-Type": "application/json", "X-GitHub-Api-Version": "2026-03-10" },
      body: JSON.stringify(body),
    });
    const empty = body && route.startsWith("actions/variables/");
    check(response.status === (empty ? 204 : 200), "Unexpected response at " + route + " (" + response.status + ").");
    return empty ? null : response.json();
  };
}

function safeTime(now) {
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit",
  }).format(now));
  check(hour >= 13 && hour < 22, "Stage only from 13:00 to before 22:00 New York time.");
}

async function ref(read, name, expected) {
  const result = await read("git/ref/heads/" + name);
  check(result.ref === "refs/heads/" + name && result.object?.type === "commit"
    && result.object.sha === expected, "Unexpected ref " + name);
}

async function protections(read, p) {
  // The installation cannot administer rulesets. The owner must check bypass
  // identities independently. This API exposes active rules and source IDs.
  const rules = await read("rules/branches/production%2Fdaily-menus");
  for (const type of ["update", "non_fast_forward", "deletion"]) {
    check(rules.some(r => r.type === type && r.ruleset_source_type === "Repository"
      && r.ruleset_source === repo && r.ruleset_id === (type === "update" ? Number(p.rule) : 26138115)),
    "Missing active production protection " + type);
  }
}

async function idle(read) {
  for (const status of ["queued", "in_progress", "waiting", "requested", "pending"]) {
    const page = await read("actions/runs?per_page=100&status=" + status);
    check(Array.isArray(page.workflow_runs) && page.workflow_runs.length === page.total_count
      && page.workflow_runs.every(r => typeof r.path === "string"
        && !/^\.github\/workflows\/(daily-publication|build-live-menu-artifact|deploy-github-pages|advance-refresh-checkpoint|bootstrap-publication-checkpoint)\.yml$/.test(r.path)),
    "Publication is active or run history is incomplete.");
  }
}

async function approval(read, p) {
  const reviews = await read("actions/runs/" + p.run + "/approvals");
  check(Array.isArray(reviews) && reviews.length === 1 && reviews[0].state === "approved"
    && reviews[0].user?.id === 296610507 && reviews[0].environments?.length === 1
    && reviews[0].environments[0].name === "lionlog-staging"
    && reviews[0].environments[0].id === Number(p.environment), "Missing exact owner approval.");
}

async function exactCI(read, target) {
  const page = await read("actions/workflows/346680782/runs?event=push&branch=main&head_sha=" + target);
  const run = page.workflow_runs[0];
  check(page.total_count === 1 && page.workflow_runs.length === 1 && run.repository?.id === 1346360244
    && run.workflow_id === 346680782 && run.path === ".github/workflows/ci.yml"
    && run.head_sha === target && run.head_branch === "main" && run.event === "push"
    && run.run_attempt === 1 && run.status === "completed" && run.conclusion === "success"
    && Number.isSafeInteger(run.id) && run.id > 0 && sha.test(run.head_commit?.tree_id),
  "Missing unique first-attempt main push CI.");
  const jobs = await read("actions/runs/" + run.id + "/attempts/1/jobs?per_page=100");
  check(jobs.total_count === jobs.jobs.length && jobs.jobs.some(j => j.name === "verify"
    && j.run_id === run.id && j.run_attempt === 1 && j.head_sha === target
    && j.status === "completed" && j.conclusion === "success"), "CI verify job missing.");
  const commit = await read("git/commits/" + target);
  check(commit.sha === target && commit.tree?.sha === run.head_commit.tree_id, "CI tree mismatch.");
  return { ci: run.id, tree: commit.tree.sha };
}

// Every promotion covered by the signed boundary must still be on the same
// attempt after approval, including old runs that do not sort onto page one.
export async function promotionHistory(read) {
  const runs = [], seen = new Set();
  let total;
  for (let page = 1; page <= 10; page++) {
    const result = await read("actions/workflows/347992874/runs?per_page=100&page=" + page);
    total ??= result.total_count;
    check(Number.isSafeInteger(total) && total > 0 && total <= 1000 && result.total_count === total
      && Array.isArray(result.workflow_runs) && result.workflow_runs.length === Math.min(100, total - runs.length),
    "Promotion history incomplete.");
    for (const run of result.workflow_runs) {
      check(Number.isSafeInteger(run.id) && run.id > 0 && !seen.has(run.id)
        && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 && run.status === "completed",
      "Invalid or active promotion.");
      seen.add(run.id);
      runs.push({ id: run.id, run_attempt: run.run_attempt, conclusion: run.conclusion });
    }
    if (runs.length === total) return runs.sort((a, b) => b.id - a.id);
  }
  throw new Error("Promotion history truncated.");
}

export function historyDigest(runs) {
  return createHash("sha256").update(JSON.stringify(runs)).digest("hex");
}

async function predecessor(read, proof, request) {
  await ref(read, "lionlog-publication-state", proof.state);
  const runs = await promotionHistory(read);
  check(historyDigest(runs) === proof.history && runs[0].id === proof.promotion
    && runs[0].run_attempt === 1 && runs[0].conclusion === "success", "Promotion history changed.");
  const marker = await request("https://crunchybrunch.github.io/lionlog/release.json",
    { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000) });
  check(marker.status === 200 && createHash("sha256").update(new Uint8Array(await marker.arrayBuffer()))
    .digest("hex") === proof.marker, "Public marker differs from the signed manifest.");
}

export async function inspect(p, read, proof, request = fetch) {
  await ref(read, "main", p.sha);
  await ref(read, branch, p.production);
  await protections(read, p);
  if (p.next !== p.production) {
    const compare = await read("compare/" + p.production + "..." + p.next + "?per_page=1");
    check(compare.status === "ahead" && compare.merge_base_commit?.sha === p.production, "Not a fast-forward.");
  }
  const ci = await exactCI(read, p.sha);
  await predecessor(read, proof, request);
  await idle(read);
  return { ...p, ...ci, state: proof.state, promotion: proof.promotion, marker: proof.marker,
    history: proof.history, previewAt: proof.previewAt };
}

export async function stage(p, proof, read, app, request = fetch, clock = Date.now) {
  const checkTime = () => {
    const now = clock();
    safeTime(now);
    check(Number.isSafeInteger(proof.previewAt) && proof.previewAt <= now
      && now - proof.previewAt < 3600000, "Preview expired.");
  };
  checkTime();
  await approval(read, p);
  check(isDeepStrictEqual(await inspect(p, read, proof, request), proof), "Preview drifted.");
  if (!app) return;
  const verify = async (tip, production, receiver) => {
    await protections(read, p);
    await ref(read, "main", p.sha);
    await ref(read, branch, tip);
    for (const [name, value] of [[productionKey, production], [receiverKey, receiver],
      ["LIONLOG_PRODUCTION_REF", "refs/heads/" + branch], ["LIONLOG_DISPATCH_MODE", "external"]]) {
      const pin = await app("actions/variables/" + name);
      check(pin.name === name && pin.value === value, "Unexpected setting " + name);
    }
    checkTime();
  };
  await verify(p.production, p.production, p.receiver);
  if (p.production !== p.next) {
    // A receiver already pointing at main must not be live during a production change.
    if (p.receiver === p.sha) {
      await app("actions/variables/" + receiverKey, { value: "STAGING" });
      await verify(p.production, p.production, "STAGING");
    }
    await app("git/refs/heads/" + branch, { sha: p.next, force: false });
    const held = p.receiver === p.sha ? "STAGING" : p.receiver;
    await verify(p.next, p.production, held);
    await app("actions/variables/" + productionKey, { value: p.next });
    await verify(p.next, p.next, held);
  }
  await idle(read);
  await predecessor(read, proof, request);
  await verify(p.next, p.next, p.receiver === p.sha ? "STAGING" : p.receiver);
  await app("actions/variables/" + receiverKey, { value: p.sha });
  await verify(p.next, p.next, p.sha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const preview = process.argv[2] === "--check";
  const app = preview ? null : github(env.STAGING_TOKEN);
  await stage(plan(env), JSON.parse(env.EXPECTED_PROOF), github(env.GH_TOKEN), app);
  if (app) await appendFile(env.GITHUB_STEP_SUMMARY,
    "GitHub readback passed. Monitor confirmation pending. Verify both hosted pins and this run ID before the next wake.\n");
}

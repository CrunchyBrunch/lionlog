import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { github, inspect, plan, stage, historyDigest } from "../scripts/stage-revisions.mjs";

const file = name => readFileSync(new URL("../" + name, import.meta.url), "utf8").replaceAll("\r", "");
const repo = "CrunchyBrunch/lionlog";
const branch = "production/daily-menus";
const main = "a".repeat(40), receiver = "b".repeat(40), production = "c".repeat(40);
const now = Date.parse("2026-12-14T19:00:00Z");
const owner = { state: "approved", user: { id: 296610507 }, environments: [{ id: 80, name: "lionlog-staging" }] };
const env = {
  GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: "1346360244", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_RUN_ID: "100",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/stage-revisions.yml@refs/heads/main",
  GITHUB_SHA: main, TARGET: main, PREVIOUS_RECEIVER: receiver, PREVIOUS_PRODUCTION: production,
  PRODUCTION_REF: "refs/heads/" + branch, WRITER_ID: "349336648",
  UPDATE_RULE: "77", STAGE_ENV: "80", SCOPE: "release",
};
const ok = { status: "completed", conclusion: "success", run_attempt: 1 };
const ref = (name, sha) => ({ ref: "refs/heads/" + name, object: { type: "commit", sha } });
const r = "LIONLOG_DISPATCH_RECEIVER_SHA", p = "LIONLOG_PRODUCTION_SHA";
const tree = "d".repeat(40);

async function fixture(options = {}) {
  const target = plan({ ...env, ...options });
  const state = "e".repeat(40);
  const runs = [{ ...ok, id: 90 }, { ...ok, id: 73 }];
  const history = historyDigest(runs.map(({ id, run_attempt, conclusion }) => ({ id, run_attempt, conclusion })));
  const inputs = { promotion: 90, state, history, previewAt: now, marker: createHash("sha256").update("marker").digest("hex") };
  const ci = { id: 40, ...ok, workflow_id: 346680782, path: ".github/workflows/ci.yml", head_sha: main,
    head_branch: "main", event: "push", head_commit: { tree_id: tree }, repository: { id: 1346360244 } };
  const vars = { [r]: target.receiver, [p]: production, LIONLOG_PRODUCTION_REF: env.PRODUCTION_REF,
    LIONLOG_DISPATCH_MODE: "external" };
  const rules = ["update", "deletion", "non_fast_forward"].map(type => ({
    type, ruleset_source_type: "Repository", ruleset_source: repo, ruleset_id: type === "update" ? 77 : 26138115,
  }));
  const data = {
    "git/ref/heads/main": ref("main", main),
    ["git/ref/heads/" + branch]: ref(branch, production),
    "git/ref/heads/lionlog-publication-state": ref("lionlog-publication-state", state),
    "rules/branches/production%2Fdaily-menus": rules,
    ["compare/" + production + "..." + main + "?per_page=1"]: { status: "ahead", merge_base_commit: { sha: production } },
    ["actions/workflows/346680782/runs?event=push&branch=main&head_sha=" + main]: { total_count: 1, workflow_runs: [ci] },
    "actions/runs/40/attempts/1/jobs?per_page=100": { total_count: 1, jobs: [{ ...ok, name: "verify", head_sha: main, run_id: 40 }] },
    ["git/commits/" + main]: { sha: main, tree: { sha: tree } },
    "actions/workflows/347992874/runs?per_page=100&page=1": { total_count: 2, workflow_runs: runs },
    "actions/runs/100/approvals": [structuredClone(owner)],
  };
  const writes = [];
  const read = async route => {
    if (route in data) return data[route];
    assert.match(route, /^actions\/runs\?per_page=100&status=/);
    return { total_count: 0, workflow_runs: [] };
  };
  const app = async (route, body) => {
    const name = route.split("/").at(-1);
    if (!body) return { name, value: vars[name] };
    writes.push({ route, body });
    if (route === "git/refs/heads/" + branch) data["git/ref/heads/" + branch] = ref(branch, body.sha);
    else vars[name] = body.value;
  };
  const marker = async () => new Response("marker");
  const proof = await inspect(target, read, inputs, marker);
  return { data, vars, proof, rules, ci, writes, app,
    run: (writer = app, time = now, get = marker) => stage(target, proof, read, writer, get, () => time) };
}

test("only a protected manual first attempt may use the dedicated installation", () => {
  const yaml = file(".github/workflows/stage-revisions.yml");
  assert.ok(yaml.includes("on:\n  workflow_dispatch:"));
  assert.match(yaml, /github.ref_protected/);
  assert.match(yaml, /needs: preview/);
  assert.match(yaml, /environment: lionlog-staging/);
  assert.match(yaml, /cancel-in-progress: false/);
  assert.equal(yaml.match(/persist-credentials: false/g).length, 2);
  assert.ok(yaml.indexOf("stage-revisions.mjs --check") < yaml.indexOf("secrets.LIONLOG_STAGE_PRIVATE_KEY"));
  assert.doesNotMatch(yaml.split("\n  stage:")[1], /npm |permission-|LIONLOG_PUBLICATION_APP/);
  assert.doesNotMatch(yaml, /: write|pull_request:|schedule:|push:|workflow_call:|PSU_NETWORK|deploy-pages/);
  for (const change of [{ GITHUB_RUN_ATTEMPT: "2" }, { TARGET: receiver }, { STAGE_ENV: "" },
    { PREVIOUS_RECEIVER: "xyz" }, { GITHUB_REF: "refs/heads/topic" }, { GITHUB_REPOSITORY_ID: "1" },
    { GITHUB_WORKFLOW_REF: "" }, { SCOPE: "other" }, { UPDATE_RULE: "26138115" }]) {
    assert.throws(() => plan({ ...env, ...change }));
  }
});

test("preview and approval recheck cannot write, release fast-forwards then enables the receiver last", async () => {
  const f = await fixture();
  await f.run(null);
  assert.deepEqual(f.writes, []);
  await f.run();
  assert.deepEqual(f.writes, [
    { route: "git/refs/heads/" + branch, body: { sha: main, force: false } },
    { route: "actions/variables/" + p, body: { value: main } },
    { route: "actions/variables/" + r, body: { value: main } },
  ]);
  const only = await fixture({ SCOPE: "receiver" });
  await only.run();
  assert.deepEqual(only.writes, [f.writes[2]]);
  assert.equal(only.vars[p], production);
  const aligned = await fixture({ PREVIOUS_RECEIVER: main });
  await aligned.run();
  assert.deepEqual(aligned.writes[0], { route: "actions/variables/" + r, body: { value: "STAGING" } });
  assert.equal(aligned.vars[r], main);
});

test("bad authority, stale preview, drift, unprotected ref, activity and failed checks stop before mutation", async () => {
  for (const change of [
    f => f.data["actions/runs/100/approvals"][0].user.id++,
    f => f.data["actions/runs/100/approvals"][0].environments[0].id++,
    f => f.rules.pop(), f => f.rules[0].ruleset_id++,
    f => f.data["git/ref/heads/main"].object.sha = receiver,
    f => f.data["git/ref/heads/" + branch].object.sha = main,
    f => f.data["git/ref/heads/lionlog-publication-state"].object.sha = main,
    f => f.data["actions/workflows/347992874/runs?per_page=100&page=1"].workflow_runs[0].id++,
    f => f.data["actions/workflows/347992874/runs?per_page=100&page=1"].workflow_runs[1].run_attempt++,
    f => f.data["actions/workflows/347992874/runs?per_page=100&page=1"].total_count++,
    f => f.proof.previewAt -= 3600000,
    f => f.data["compare/" + production + "..." + main + "?per_page=1"].status = "diverged",
    f => f.ci.run_attempt++, f => f.ci.conclusion = "failure", f => f.ci.head_commit.tree_id = receiver,
    f => f.data["actions/runs/40/attempts/1/jobs?per_page=100"].jobs[0].name = "skip",
    f => f.vars[p] = main, f => f.vars[r] = main, f => f.proof.ci++,
    f => f.data["actions/runs?per_page=100&status=waiting"] = { total_count: 1,
      workflow_runs: [{ path: ".github/workflows/deploy-github-pages.yml" }] },
  ]) {
    const f = await fixture();
    change(f);
    await assert.rejects(f.run(), String(change));
    assert.deepEqual(f.writes, []);
  }
  const f = await fixture();
  await assert.rejects(f.run(f.app, Date.parse("2026-12-14T10:18:00Z")), /Stage only/);
  await assert.rejects(f.run(f.app, now, async () => new Response("other")), /marker/);
  assert.deepEqual(f.writes, []);
});

test("an ambiguous update stops without retry, rollback or a subsequent write", async () => {
  for (const after of [1, 2, 3]) {
    const f = await fixture();
    await assert.rejects(f.run(async (route, body) => {
      const result = await f.app(route, body);
      if (body && f.writes.length === after) throw Error("lost response");
      return result;
    }), /lost response/);
    assert.equal(f.writes.length, after);
    if (after < 3) assert.equal(f.vars[r], receiver);
  }
  const f = await fixture();
  await assert.rejects(f.run(async (route, body) => body ? null : f.app(route)), /Unexpected ref/);
  const api = github("test", async (url, init) => {
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "PATCH");
    return new Response("unexpected", { status: 200 });
  });
  await assert.rejects(api("actions/variables/" + p, { value: main }), /Unexpected response/);
});

function monitor(scope = "release") {
  const day = "2026-12-14", updated_at = "2026-12-14T18:55:00Z";
  const next = scope === "release" ? main : production;
  const name = "Stage " + scope + " from " + receiver + " " + production;
  const job = { ...ok, head_sha: main, run_id: 100 };
  const run = { ...ok, id: 100, repository: { id: 1346360244, full_name: repo }, head_sha: main,
    head_branch: "main", event: "workflow_dispatch", path: ".github/workflows/stage-revisions.yml", updated_at };
  const jobs = [{ ...job, name: "preview" }, { ...job, name,
    steps: [{ ...ok, name: "Advance pins and verify readback" }] }];
  const data = {
    "actions/workflows/stage-revisions.yml/runs?event=workflow_dispatch&branch=main&per_page=1":
      { total_count: 1, workflow_runs: [{ ...ok, id: 100, updated_at }] },
    "actions/runs/100": run, "actions/runs/100/approvals": [structuredClone(owner)],
    "actions/runs/100/attempts/1/jobs?per_page=100": { total_count: 2, jobs },
    "git/ref/heads/main": ref("main", main), ["git/ref/heads/" + branch]: ref(branch, next),
  };
  const properties = { LIONLOG_MONITOR_RECEIVER_SHA: receiver, LIONLOG_MONITOR_PRODUCTION_SHA: production,
    LIONLOG_MONITOR_PRODUCTION_BRANCH: branch, unrelated: "keep" };
  const writes = [];
  const props = { getProperty: k => properties[k], setProperties: (changes, clear) => {
    assert.equal(clear, false);
    writes.push(changes);
    Object.assign(properties, changes);
  } };
  const context = { dayOf: () => day, readGithub: key => data[key], requireEvidence: (value, msg) => {
    if (!value) throw Error(msg);
  } };
  vm.runInNewContext(file("monitor/DispatchAdapter.gs") + "\n" + file("monitor/StageRevisions.gs"), context);
  return { run, jobs, data, properties, writes, props, sync: (time = now) =>
    context.syncLionLogRevisions(time, day, "read-only", props, "80") };
}

test("the monitor independently confirms owner approval, scope, refs and successful readback", () => {
  for (const scope of ["receiver", "release"]) {
    const f = monitor(scope);
    assert.equal(f.sync(), 100);
    assert.equal(f.sync(), 100);
    assert.equal(f.writes.length, 1);
    assert.equal(f.properties.unrelated, "keep");
    assert.equal(f.properties.LIONLOG_MONITOR_RECEIVER_SHA, main);
    assert.equal(f.properties.LIONLOG_MONITOR_PRODUCTION_SHA, scope === "release" ? main : production);
    assert.deepEqual(JSON.parse(f.properties.LIONLOG_MONITOR_LAST_STAGE), { day: "2026-12-14",
      run: 100, nextReceiver: main, nextProduction: scope === "release" ? main : production, receiver, production });
  }
});

test("untrusted staging runs, missing approvals, drift or uncertain monitor writes cannot confirm staging", () => {
  for (const change of [
    f => f.run.path = ".github/workflows/other.yml", f => f.run.run_attempt++, f => f.run.conclusion = "failure",
    f => f.jobs[1].steps[0].conclusion = "skipped", f => f.jobs[1].name = "Stage release",
    f => f.data["actions/runs/100/approvals"][0].state = "rejected",
    f => f.data["actions/runs/100/approvals"][0].user.id++,
    f => f.data["git/ref/heads/" + branch].object.sha = production,
    f => f.properties.LIONLOG_MONITOR_RECEIVER_SHA = main,
    f => f.properties.LIONLOG_MONITOR_LAST_STAGE = '{"run":101}',
  ]) {
    const f = monitor();
    change(f);
    assert.throws(() => f.sync(), /Staging evidence invalid/);
    assert.equal(f.writes.length, 0);
  }
  const f = monitor();
  assert.throws(() => f.sync(now + 3600000), /Staging evidence invalid/);
  f.props.setProperties = () => {};
  assert.throws(() => f.sync(), /Staging evidence invalid/);
});

test("a prior confirmed stage cannot mask a newer failed, pending or repeated attempt", () => {
  const f = monitor();
  assert.equal(f.sync(), 100);
  const latest = Object.values(f.data).find(row => row.workflow_runs).workflow_runs[0];
  latest.id++;
  latest.status = "waiting";
  latest.conclusion = null;
  assert.equal(f.sync(), null);
  latest.status = "completed";
  latest.conclusion = "failure";
  assert.throws(() => f.sync(), /Staging evidence invalid/);
  latest.id--;
  latest.conclusion = "success";
  latest.run_attempt++;
  assert.throws(() => f.sync(), /Staging evidence invalid/);
  assert.equal(f.writes.length, 1);
});

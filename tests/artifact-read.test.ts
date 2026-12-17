import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readGitHubArtifact } from "../scripts/read-github-artifact.ts";
import { assertArtifactDigest } from "../scripts/artifact-digest.ts";
import { createHash } from "node:crypto";

const api = "https://api.github.com/repos/CrunchyBrunch/lionlog/actions/artifacts/123";
const sleep = async () => {};

test("a visible upload can return 404 for the ZIP, including at the storage redirect", async () => {
  const delays: number[] = [];
  let requests = 0;
  const fetchImpl: typeof fetch = async (url, options) => {
    assert.equal(options?.method ?? "GET", "GET");
    const token = new Headers(options?.headers).get("authorization");
    requests++;
    if (String(url).startsWith("https://storage.example/")) {
      assert.equal(token, null);
      assert.equal(options?.redirect, "error");
      return requests === 4 ? new Response(null, { status: 404 }) : new Response("wrapper");
    }
    assert.equal(token, "Bearer fixture");
    if (requests === 1) {
      assert.equal(url, api);
      return Response.json({ id: 123 });
    }
    assert.equal(url, api + "/zip");
    if (requests === 2) return new Response(null, { status: 404 });
    return Response.redirect("https://storage.example/" + requests);
  };
  const options = { fetchImpl, sleep: async (ms: number) => { delays.push(ms); } };
  await readGitHubArtifact("123", "metadata", "fixture", options);
  const bytes = await readGitHubArtifact("123", "zip", "fixture", options);
  assert.equal(bytes.toString(), "wrapper");
  assert.throws(() => assertArtifactDigest("0".repeat(64), createHash("sha256").update(bytes).digest("hex")), /mismatch/);
  assert.deepEqual(delays, [2000, 4000]);
  assert.equal(requests, 6);
});

test("bounded exact reads stop on persistent outage, invalid identity, denial or malformed data", async () => {
  for (const status of [404, 503, 401, 403, 410, 429, 206]) {
    let calls = 0;
    await assert.rejects(readGitHubArtifact("123", "zip", "fixture", { sleep, fetchImpl: async url => {
      assert.equal(url, api + "/zip");
      calls++;
      return new Response(null, { status });
    } }), new RegExp("HTTP " + status));
    assert.equal(calls, [404, 503].includes(status) ? 4 : 1);
  }
  for (const id of ["", "0", "01", "123/zip", "9007199254740992"]) {
    await assert.rejects(readGitHubArtifact(id, "zip", "fixture", { fetchImpl: async () => assert.fail() }), /Invalid/);
  }
  await assert.rejects(readGitHubArtifact("123", "metadata", "fixture",
    { fetchImpl: async () => Response.json({ id: 124 }) }), /ID mismatch/);
  await assert.rejects(readGitHubArtifact("123", "zip", "fixture",
    { fetchImpl: async () => Response.redirect("http://storage.example/") }), /redirect/);
  await assert.rejects(readGitHubArtifact("123", "metadata", "fixture",
    { fetchImpl: async () => new Response(new Uint8Array(1024 * 1024 + 1)) }), /size limit/);
  await assert.rejects(readGitHubArtifact("123", "zip", "fixture",
    { fetchImpl: async () => new Response(null, { status: 404 }), budgetMs: 10 }), /abort/i);
});

test("daily workflow ZIP reads use the bounded reader and retain the independent staging digest check", () => {
  for (const workflow of ["build-live-menu-artifact", "deploy-github-pages", "advance-refresh-checkpoint"]) {
    const yaml = readFileSync(".github/workflows/" + workflow + ".yml", "utf8");
    assert.match(yaml, /read-github-artifact\.ts zip/);
    assert.doesNotMatch(yaml, /actions\/artifacts\/[^\n]+\/zip/);
    if (workflow === "deploy-github-pages") {
      assert.match(yaml, /read-github-artifact\.ts zip "\$STAGED_ID" work\/supported-pages\/staged\.zip/);
      assert.ok(yaml.includes('test "$STAGED_DIGEST" = "$(jq -er .digest work/supported-pages/staged-metadata.json)"'));
    }
  }
});

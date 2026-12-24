import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// The server build imports this Worker-only module for optional tracing. Plain Node has no such module.
const workersStub = "data:text/javascript,export const tracing = undefined;";
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  return specifier === "cloudflare:workers"
    ? { shortCircuit: true, url: ${JSON.stringify(workersStub)} }
    : next(specifier, context);
}`)}`);

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the unavailable live shell without a sample fallback", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Build a meal \| LionLog<\/title>/i);
  assert.match(html, /<h1 id="menu-heading">Dinner(?:<!-- -->)? at (?:<!-- -->)?East<\/h1>/i);
  assert.match(html, /<summary>Menu source<\/summary>/i);
  assert.match(html, /<input type="date"/i);
  assert.match(html, /Whole dining hall/i);
  assert.match(html, /PSU snapshots/i);
  assert.match(html, /Finding today’s menu\./i);
  assert.doesNotMatch(html, /Herb roasted chicken/i);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/i);
  assert.match(html, /rel="apple-touch-icon"[^>]+href="\.\/icons\/apple-touch-icon\.png"/i);
  assert.match(html, /name="theme-color" content="#001E44"/i);
  assert.match(html, /<html[^>]+data-lionlog-shell="development"/i);
  const viewportTag = html.match(/<meta[^>]+name="viewport"[^>]*>/i)?.[0] ?? "";
  assert.match(viewportTag, /width=device-width/i);
  assert.match(viewportTag, /initial-scale=1/i);
  assert.match(viewportTag, /viewport-fit=cover/i);
  const policy = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1] ?? "").replaceAll("&#x27;", "'");
  for (const directive of ["default-src 'self'", "connect-src 'self'", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'"]) {
    assert.ok(policy.split("; ").includes(directive), directive);
  }
  assert.match(html, /v0\.6\.0/i);
  assert.match(html, /apple-mobile-web-app-status-bar-style" content="black-translucent"/i);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton|Your site is taking shape/i);
});

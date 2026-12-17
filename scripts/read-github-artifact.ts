import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const ROOT = "https://api.github.com/repos/CrunchyBrunch/lionlog/actions/artifacts/";
const TRANSIENT = new Set([404, 408, 500, 502, 503, 504]);

// Upload completion and visibility of metadata and ZIPs can differ. Only repeat
// the exact numeric GET, never an upload, dispatch, validation or submission.
export async function readGitHubArtifact(id: string, kind: "metadata" | "zip", token: string,
  { fetchImpl = fetch, sleep = (ms: number, signal: AbortSignal): Promise<void> => wait(ms, undefined, { signal }), budgetMs = 120_000 } = {}) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || !token
    || !["metadata", "zip"].includes(kind) || !Number.isFinite(budgetMs) || budgetMs < 1) {
    throw new Error("Invalid GitHub artifact read.");
  }
  const url = ROOT + id + (kind === "zip" ? "/zip" : "");
  const limit = kind === "zip" ? 115 * 1024 * 1024 : 1024 * 1024;
  const signal = AbortSignal.timeout(Math.min(Math.floor(budgetMs), 120_000));
  const delays = [2_000, 4_000, 8_000];
  for (;;) {
    signal.throwIfAborted();
    let response = await fetchImpl(url, { signal, redirect: "manual",
      headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json" } });
    if (kind === "zip" && response.status === 302) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location?.startsWith("https://")) throw new Error("Invalid GitHub artifact redirect.");
      // Do not forward credentials to the signed storage URL.
      response = await fetchImpl(location, { signal, redirect: "error" });
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      const delay = delays.shift();
      const message = `GitHub artifact ${id} ${kind} returned HTTP ${response.status}.`;
      if (!TRANSIENT.has(response.status) || delay === undefined) throw new Error(message);
      console.warn(message, "Retrying GET in", delay, "ms.");
      await sleep(delay, signal);
      continue;
    }
    if (!response.body) throw new Error("Missing artifact response body.");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("GitHub artifact exceeds size limit.");
      }
      chunks.push(value);
    }
    if (!size) throw new Error("Empty GitHub artifact.");
    const bytes = Buffer.concat(chunks);
    if (kind === "metadata" && JSON.parse(bytes.toString("utf8"))?.id !== Number(id)) {
      throw new Error("GitHub artifact metadata ID mismatch.");
    }
    return bytes;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [kind, id, output] = process.argv.slice(2);
  if (kind !== "metadata" && kind !== "zip") throw new Error("Expected metadata or zip.");
  const bytes = await readGitHubArtifact(id, kind, process.env.GH_TOKEN ?? "");
  await writeFile(output, bytes, { flag: "wx" });
}

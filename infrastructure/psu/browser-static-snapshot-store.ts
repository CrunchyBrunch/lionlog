import type { MenuQuery } from "../../domain/dining.ts";
import type { DeliveredPsuSnapshot, PsuMenuDeliveryStore } from "./menu-delivery-store.ts";
import {
  assertSnapshotMatchesCatalog,
  PSU_MENU_DATA_PATH,
  resolveSameOriginMenuUrl,
  validatePsuPublicationCatalog,
  type PsuPublicationCatalog,
  type PsuPublicationEntry,
} from "./publication-catalog.ts";
import {
  validatePsuSnapshotForBrowser,
  type BrowserPsuMenuSnapshot,
} from "./snapshot-contract.ts";
import {
  IndexedDbBrowserMenuApplicationStore,
  type BrowserMenuApplicationStore,
} from "./browser-application-store.ts";

const MAX_CATALOG_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

type CatalogResult = { catalog: PsuPublicationCatalog | null; remote: boolean };
class DownloadTimeout extends Error {}

export interface BrowserStaticPsuSnapshotStoreOptions {
  readonly baseUrl?: () => string;
  readonly fetchImpl?: typeof fetch;
  readonly applicationStore?: BrowserMenuApplicationStore;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

export class BrowserStaticPsuSnapshotStore implements PsuMenuDeliveryStore {
  private readonly baseUrl: () => string;
  private readonly fetchImpl: typeof fetch;
  private readonly applicationStore: BrowserMenuApplicationStore;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  private latestCatalog: PsuPublicationCatalog | null = null;
  private catalogPromise: Promise<CatalogResult> | null = null;

  constructor(options: BrowserStaticPsuSnapshotStoreOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.baseUrl = options.baseUrl ?? (() => globalThis.document?.baseURI ?? globalThis.location?.href);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.applicationStore = options.applicationStore ?? new IndexedDbBrowserMenuApplicationStore();
    this.now = options.now ?? (() => new Date());
  }

  // Menu links only. A listing never authorizes displaying food or claiming a hall is open.
  publishedMeals() {
    return (this.latestCatalog?.snapshots ?? []).filter(entry => entry.publishedObservationCount > 0)
      .map(({ hallId, mealPeriodId, serviceDate, freshUntil }) => ({ hallId, mealPeriodId, serviceDate, freshUntil }));
  }

  async readMenu(query: MenuQuery): Promise<BrowserPsuMenuSnapshot | null> {
    return (await this.readMenuSelection(query))?.snapshot ?? null;
  }

  async readMenuSelection(query: MenuQuery): Promise<DeliveredPsuSnapshot | null> {
    let { catalog, remote } = await this.loadCatalog();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entry = catalog?.snapshots.find((candidate) => sameQuery(candidate, query));
      if (!remote || !catalog || !entry || this.now().getTime() > Date.parse(entry.retainUntil)) break;
      try {
        const catalogUrl = resolveSameOriginMenuUrl(PSU_MENU_DATA_PATH, this.baseUrl());
        const snapshotUrl = resolveSameOriginMenuUrl(entry.snapshotUrl, catalogUrl);
        const snapshot = await this.fetchSnapshot(snapshotUrl, entry, catalog.parserVersion);
        if (this.isRetained(snapshot)) {
          try {
            await this.applicationStore.writeSnapshot(snapshot);
          } catch {
            // Valid remote data remains usable when persistent browser storage is unavailable.
          }
          return { state: this.isFresh(snapshot) ? "live" : "stale", snapshot };
        }
      } catch (error) {
        // Never repeat a stalled download. One refetch handles a publication changing mid-read.
        if (error instanceof DownloadTimeout) break;
      }
      if (attempt === 0) ({ catalog, remote } = await this.loadCatalog());
    }
    const finalEntry = catalog?.snapshots.find((candidate) => sameQuery(candidate, query));
    return this.readLastKnownGood(query, finalEntry, catalog?.parserVersion);
  }

  async listMenus(): Promise<readonly BrowserPsuMenuSnapshot[]> {
    await this.loadCatalog();
    const snapshots: BrowserPsuMenuSnapshot[] = [];
    for (const value of await this.applicationStore.listSnapshots()) {
      try {
        const snapshot = await validatePsuSnapshotForBrowser(value);
        if (this.isRetained(snapshot)) snapshots.push(snapshot);
      } catch {
        // Invalid browser storage is ignored and never reaches the provider.
      }
    }
    return snapshots;
  }

  private async loadCatalog(): Promise<CatalogResult> {
    if (this.catalogPromise) return this.catalogPromise;
    const pending = (async () => {
      try {
        const url = resolveSameOriginMenuUrl(PSU_MENU_DATA_PATH, this.baseUrl());
        const remote = validatePsuPublicationCatalog(await fetchJson(this.fetchImpl, url, MAX_CATALOG_BYTES, this.timeoutMs));
        try {
          await this.applicationStore.writeCatalog(remote);
        } catch {
          // A persistence failure must not invalidate an otherwise valid remote catalog.
        }
        return { catalog: remote, remote: true };
      } catch {
        try {
          const saved = await this.applicationStore.readCatalog();
          return { catalog: saved === null ? null : validatePsuPublicationCatalog(saved), remote: false };
        } catch { return { catalog: null, remote: false }; }
      }
    })();
    this.catalogPromise = pending;
    try {
      const result = await pending;
      this.latestCatalog = result.catalog;
      return result;
    } finally {
      if (this.catalogPromise === pending) this.catalogPromise = null;
    }
  }

  private async fetchSnapshot(url: URL, entry: PsuPublicationEntry, parserVersion: PsuPublicationCatalog["parserVersion"]): Promise<BrowserPsuMenuSnapshot> {
    const snapshot = await validatePsuSnapshotForBrowser(await fetchJson(this.fetchImpl, url, MAX_SNAPSHOT_BYTES, this.timeoutMs));
    assertSnapshotMatchesCatalog(snapshot, entry, parserVersion);
    return snapshot;
  }

  private async readLastKnownGood(query: MenuQuery, entry?: PsuPublicationEntry,
    parser?: PsuPublicationCatalog["parserVersion"]): Promise<DeliveredPsuSnapshot | null> {
    // Once the selected revision expires, a later timestamp must not resurrect a withdrawn release.
    if (entry && this.now().getTime() > Date.parse(entry.retainUntil)) return null;
    // A deliberate rollback can have an earlier retrieval time than the release it replaced.
    if (entry && parser) {
      try {
        const value = await this.applicationStore.readSnapshot(entry.snapshotId);
        if (value !== null) {
          const preferred = await validatePsuSnapshotForBrowser(value);
          assertSnapshotMatchesCatalog(preferred, entry, parser);
          if (this.isRetained(preferred)) return this.saved(preferred);
        }
      } catch { /* Try a different retained snapshot for this query. */ }
    }
    let best: BrowserPsuMenuSnapshot | undefined;
    for (const value of await this.applicationStore.listSnapshots()) {
      try {
        const candidate = await validatePsuSnapshotForBrowser(value);
        if (candidate.snapshotId !== entry?.snapshotId && sameQuery(candidate.query, query) && this.isRetained(candidate)
          && (!best || candidate.retrievedAt > best.retrievedAt)) best = candidate;
      } catch { /* Ignore corrupted storage. */ }
    }
    if (entry && this.now().getTime() > Date.parse(entry.retainUntil)) return null;
    return best && this.isRetained(best) ? this.saved(best) : null;
  }

  private saved(snapshot: BrowserPsuMenuSnapshot): DeliveredPsuSnapshot {
    return { state: this.isFresh(snapshot) ? "cached" : "stale", snapshot };
  }

  private isFresh(snapshot: BrowserPsuMenuSnapshot): boolean {
    return this.now().getTime() <= Date.parse(snapshot.freshUntil);
  }
  private isRetained(snapshot: BrowserPsuMenuSnapshot): boolean {
    return this.now().getTime() <= Date.parse(snapshot.retainUntil);
  }
}

async function fetchJson(fetchImpl: typeof fetch, url: URL, maximumBytes: number, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Also settle readers if the transport ignores abort after returning headers.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DownloadTimeout("Menu download timed out."));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([downloadJson(fetchImpl, url, maximumBytes, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadJson(fetchImpl: typeof fetch, url: URL, maximumBytes: number, signal: AbortSignal): Promise<unknown> {
  const response = await fetchImpl(url, {
    signal, cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok || response.redirected || response.type === "opaqueredirect") throw new Error("Menu data request failed.");
  if (response.url && response.url !== url.href) throw new Error("Menu data response URL changed.");
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) throw new Error("Menu data response was not JSON.");
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) throw new Error("Menu data response is too large.");
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maximumBytes) throw new Error("Menu data response is too large.");
  return JSON.parse(text);
}

function sameQuery(
  left: Pick<MenuQuery, "serviceDate" | "hallId" | "mealPeriodId">,
  right: Pick<MenuQuery, "serviceDate" | "hallId" | "mealPeriodId">,
): boolean {
  return left.serviceDate === right.serviceDate
    && left.hallId === right.hallId
    && left.mealPeriodId === right.mealPeriodId;
}

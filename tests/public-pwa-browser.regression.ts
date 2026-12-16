import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { getPsuHall, getPsuMealPeriod, PSU_PARSER_VERSION, PSU_SNAPSHOT_VERSION } from "../infrastructure/psu/constants.ts";
import { parsePsuMenuHtml } from "../infrastructure/psu/menu-parser.ts";
import { parsePsuNutritionHtml } from "../infrastructure/psu/nutrition-parser.ts";
import { catalogEntryForSnapshot, PSU_CATALOG_VERSION, validatePsuPublicationCatalog } from "../infrastructure/psu/publication-catalog.ts";
import { buildPsuSnapshot } from "../infrastructure/psu/snapshot-schema.ts";
import { plainStation } from "../domain/food-guide.ts";
import { verifyBrowserSession } from "../scripts/verify-public-pwa.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const fixtureRoot = path.join(projectRoot, "tests", "fixtures", "psu");
const shellRevision = "a".repeat(40);
const releaseId = "b".repeat(64);
const fixedBrowserNow = "2026-09-16T12:00:00.000Z";
const browserBasePath = process.env.LIONLOG_BROWSER_TEST_BASE_PATH ?? "";
if (!/^(?:|\/[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(browserBasePath)) throw new Error("Browser regression base path is invalid.");

test("React-controlled historical date and target-wide offline reload use only validated saved data", { timeout: 90_000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lionlog-browser-regression-"));
  const site = path.join(root, "site");
  let offlinePhase = false;
  let offlineRequests = 0;
  const requestPaths: string[] = [];
  let holdNextSnapshot = false;
  const snapshotGate = { release: () => {} };
  let announceSnapshotHeld = () => {};
  const snapshotHeld = new Promise<void>((resolve) => { announceSnapshotHeld = resolve; });
  type HoldKind = "catalog" | "snapshot";
  let pendingHold: { kind: HoldKind; started: () => void; released: Promise<void> } | null = null;
  const releases: Array<() => void> = [];
  const holdNext = (kind: HoldKind) => {
    let started = () => {};
    let release = () => {};
    const reached = new Promise<void>((resolve) => { started = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    pendingHold = { kind, started, released };
    releases.push(release);
    return { reached, release };
  };
  try {
    await cp(path.join(projectRoot, "dist", "client"), site, { recursive: true });
    await replaceShellRevision(site);
    const snapshot = await historicalSnapshot();
    const dinnerSnapshot = await historicalDinnerSnapshot();
    const emptySnapshot = await historicalEmptyBreakfastSnapshot();
    const snapshotUrl = "./snapshots/2026-08-31/11/lunch.json";
    const dinnerSnapshotUrl = "./snapshots/2026-09-01/11/dinner.json";
    const emptySnapshotUrl = "./snapshots/2026-08-31/11/breakfast.json";
    const catalog = validatePsuPublicationCatalog({
      catalogVersion: PSU_CATALOG_VERSION,
      snapshotSchemaVersion: PSU_SNAPSHOT_VERSION,
      parserVersion: PSU_PARSER_VERSION,
      generatedAt: "2026-09-17T12:00:00.000Z",
      publication: {
        mode: "manual-export",
        sourceKind: "psu-public-menu-html",
        commitSha: null,
        serviceDate: null,
        hallIds: ["psu:campus:11"],
        retrievalStartedAt: null,
        retrievalCompletedAt: null,
        expectedSnapshotCount: 3,
        publishedSnapshotCount: 3,
        recognizedEmptySnapshotCount: 1,
        itemCount: snapshot.coverage.publishedObservationCount + dinnerSnapshot.coverage.publishedObservationCount,
        coverage: snapshot.coverage.status,
        sourceObservationCount: snapshot.coverage.sourceObservationCount + dinnerSnapshot.coverage.sourceObservationCount,
        publishedObservationCount: snapshot.coverage.publishedObservationCount + dinnerSnapshot.coverage.publishedObservationCount,
        omissions: snapshot.coverage.omissions,
        requestCount: null,
        nutritionRequests: null,
        nutritionCacheHits: null,
      },
      serviceDates: ["2026-08-31", "2026-09-01"],
      halls: [{ id: "psu:campus:11", displayName: getPsuHall("psu:campus:11").displayName }],
      mealPeriods: [{ id: "lunch", displayName: getPsuMealPeriod("lunch").displayName },
        { id: "dinner", displayName: getPsuMealPeriod("dinner").displayName },
        { id: "breakfast", displayName: getPsuMealPeriod("breakfast").displayName }],
      snapshots: [catalogEntryForSnapshot(snapshot, snapshotUrl),
        catalogEntryForSnapshot(dinnerSnapshot, dinnerSnapshotUrl),
        catalogEntryForSnapshot(emptySnapshot, emptySnapshotUrl)],
    });
    const dataRoot = path.join(site, "menu-data", "v2");
    const snapshotPath = path.join(dataRoot, "snapshots", "2026-08-31", "11", "lunch.json");
    const dinnerPath = path.join(dataRoot, "snapshots", "2026-09-01", "11", "dinner.json");
    await mkdir(path.dirname(snapshotPath), { recursive: true });
    await mkdir(path.dirname(dinnerPath), { recursive: true });
    await writeFile(path.join(dataRoot, "catalog.json"), `${JSON.stringify(catalog)}\n`);
    await writeFile(snapshotPath, `${JSON.stringify(snapshot)}\n`);
    await writeFile(dinnerPath, `${JSON.stringify(dinnerSnapshot)}\n`);
    await writeFile(path.join(path.dirname(snapshotPath), "breakfast.json"), `${JSON.stringify(emptySnapshot)}\n`);
    await writeFile(path.join(site, "release.json"), `${JSON.stringify({ releaseId })}\n`);

    const server = createServer(async (request, response) => {
      if (offlinePhase) offlineRequests += 1;
      try {
        const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
        requestPaths.push(pathname);
        const scopedPath = browserBasePath === ""
          ? pathname
          : pathname === `${browserBasePath}/` ? "/" : pathname.startsWith(`${browserBasePath}/`) ? pathname.slice(browserBasePath.length) : "__outside_scope__";
        const relative = scopedPath === "/" ? "index.html" : scopedPath.replace(/^\/+/, "");
        if (holdNextSnapshot && relative === "menu-data/v2/snapshots/2026-08-31/11/lunch.json") {
          holdNextSnapshot = false;
          announceSnapshotHeld();
          await new Promise<void>((resolve) => { snapshotGate.release = resolve; });
        }
        const hold = pendingHold;
        if (hold && (
          (hold.kind === "catalog" && relative.endsWith("/catalog.json"))
          || (hold.kind === "snapshot" && relative.endsWith("/snapshots/2026-08-31/11/lunch.json"))
        )) {
          pendingHold = null;
          hold.started();
          await hold.released;
        }
        const resolved = path.resolve(site, relative);
        if (resolved !== site && !resolved.startsWith(`${site}${path.sep}`)) throw new Error("path traversal");
        const bytes = await readFile(resolved);
        response.statusCode = 200;
        response.setHeader("content-type", contentType(resolved));
        response.end(bytes);
      } catch {
        response.statusCode = 404;
        response.end("not found");
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    let serverClosed = false;
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const itemNames = snapshot.stations.flatMap((station) => station.items.map((item) => item.name));
      const result = await verifyBrowserSession({
        targetUrl: `http://127.0.0.1:${address.port}${browserBasePath}/`,
        chromeBin: browserExecutable(),
        browserNow: fixedBrowserNow,
        onBeforeContextSelection: async ({ evaluatePage, waitForState }: {
          evaluatePage: (expression: string) => Promise<unknown>;
          waitForState: (ready: (state: { selectedDate: string }) => boolean) => Promise<{ selectedDate: string }>;
        }) => {
          assert.equal((await waitForState((state) => state.selectedDate === "2026-09-16")).selectedDate, "2026-09-16");
          const advance = async (instant: string, running = false) => {
            const fixed = Date.parse(instant);
            await evaluatePage(`(() => {
              const PreviousDate = Date;
              const anchor = performance.now();
              class AdvancedDate extends PreviousDate {
                constructor(...args) { super(...(args.length === 0 ? [${fixed} + (${running} ? performance.now() - anchor : 0)] : args)); }
                static now() { return ${fixed} + (${running} ? performance.now() - anchor : 0); }
              }
              Object.setPrototypeOf(AdvancedDate, PreviousDate);
              globalThis.Date = AdvancedDate;
              document.dispatchEvent(new Event("visibilitychange"));
              window.dispatchEvent(new Event("online"));
            })()`);
          };
          await advance("2026-09-17T04:01:00.000Z");
          await evaluatePage(`(() => { const select = document.querySelectorAll("select")[1];
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, "lunch"); select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
          await evaluatePage("new Promise((resolve) => setTimeout(resolve, 650))");
          assert.equal((await waitForState(() => true)).selectedDate, "2026-09-17",
            "one resume followed by a meal change selects today's lunch");
          assert.equal(await evaluatePage(`document.querySelectorAll("select")[1].value`), "lunch");
          await advance("2026-09-16T12:00:00.000Z");
          await waitForState((state) => state.selectedDate === "2026-09-16");
          await evaluatePage(`document.querySelector(".data-mode summary").click()`);
          await evaluatePage(`([...document.querySelectorAll("button")]
            .find((button) => button.textContent === "Sample demo")).click()`);
          await waitForState((state) => (state as { samplePressed?: boolean; itemNames?: unknown[] }).samplePressed === true
            && (state as { itemNames?: unknown[] }).itemNames!.length > 0);
          const click = (selector: string) => evaluatePage(`document.querySelector(${JSON.stringify(selector)}).click()`);
          assert.equal(await evaluatePage('document.querySelector(".tray") === null'), true);
          const text = (selector: string) => evaluatePage(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`).then(String);
          const count = (selector: string) => evaluatePage(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
          // A first visit asks one question. No food is suggested before it is answered.
          assert.match(await text("#question"), /Anything you don’t eat\?/);
          assert.equal(await count(".ticket-line, .add, .accept, .another"), 0);
          await click(".food-copy button");
          assert.ok((await text("dialog[open]")).includes("Carbs"));
          assert.equal(await count("dialog .primary"), 0, "foods cannot be added before the question is answered");
          await click(".close");
          assert.equal(await text(".question .primary"), "I eat everything");
          await click(".question .primary");
          assert.equal(await text("#plan-title"), "Put this on your plate");
          assert.ok(Number(await count(".ticket-line")) >= 2, "one answer produces a whole plate");
          assert.doesNotMatch(await text(".ticket"), /\d+ ?(?:g|cal)\b|calories/i, "numbers stay hidden until asked for");
          assert.match(String(await evaluatePage('document.querySelector(".plate-art").getAttribute("aria-label")')), /^Drawing of a plate with /);
          await click(".ticket-note .link");
          assert.match(await text(".ticket .numbers"), /Calories[\s\S]*Protein/);
          await click(".ticket-note .link");
          assert.equal(await count(".ticket .numbers"), 0);
          // Exact targets stay available to students who track them.
          await click(".moods label:last-child input");
          await evaluatePage('document.querySelector("input[name=calories]").value = "600"');
          await click(".goals .primary");
          assert.match(await text(".ticket .numbers"), /600/);
          const originalFood = await text(".ticket-line strong");
          await click(".ticket-line");
          const originalAmount = await text(".stepper strong");
          await click(".stepper button:last-child");
          assert.notEqual(await text(".stepper strong"), originalAmount);
          await click(".close");
          assert.equal(await text("#plan-title"), "Your plate");
          await click(".undo button");
          await click(".ticket-line");
          assert.equal(await text(".stepper strong"), originalAmount, "undo restores the amount");
          await click(".keep input");
          await click(".close");
          await click(".another");
          assert.match(await text("dialog[open]"), /Replace your plate\?/, "an edited plate is never replaced without asking");
          await click("dialog .primary");
          assert.ok((await text(".ticket")).includes(originalFood), "a kept food survives a new plate");
          assert.match(await text(".ticket"), /Keeping this/);
          await click(".accept");
          assert.match(await text(".ticket"), /Nothing is logged as eaten/);
          assert.equal(await count(".another, .tools, .food-row"), 0);
          await click(".check input");
          assert.equal(await count(".check input:checked"), 1);
          await click(".accept");
          assert.ok(await evaluatePage('document.querySelector(".food-row").getBoundingClientRect().width > 0'));
          // Sample foods publish no ingredients, so any allergy must hide all of them.
          await click(".rules-button");
          await click("dialog .choices input");
          assert.match(await text("dialog .allergy-note"), /can’t tell you a food is safe/);
          await click("dialog .primary");
          assert.equal(await count(".food-row"), 0, "undocumented foods stay hidden with an allergy");
          assert.match(await text(".show-hidden"), /hidden by your food rules/);
          assert.match(await text(".ticket"), /fit your food rules/);
          assert.equal(await count(".accept"), 0, "a plate that breaks a food rule cannot be picked up");
          assert.equal(await count(".undo"), 0, "undo cannot bring back a plate from before the rule");
          assert.ok(Number(await count(".ticket-line .breaks")) > 0);
          await click(".ticket-line");
          assert.equal(await evaluatePage('document.querySelector(".keep input").checked'), true);
          assert.equal(await count("dialog .remove"), 1, "a kept food that breaks a rule can still be taken off");
          await click(".close");
          await click(".rules-button");
          await click("dialog .choices input");
          await click("dialog .primary");
          assert.ok(Number(await count(".food-row")) > 0);
          await evaluatePage(`document.querySelector(".context-summary").click()`);
          await evaluatePage(`document.querySelector(".venue-picker summary").click()`);
          assert.equal(await evaluatePage(`(() => {
            const shell = document.querySelector(".site-shell");
            const date = shell.querySelector('input[type="date"]');
            const name = shell.querySelector(".food-copy h3");
            const original = name.textContent;
            try {
              shell.style.width = "320px";
              document.documentElement.style.fontSize = "200%";
              name.textContent = "Roasted chicken with vegetables and a long unbrokenwordfortesting";
              const field = date.getBoundingClientRect();
              const grid = shell.querySelector(".field-grid").getBoundingClientRect();
              return field.left >= grid.left && field.right <= grid.right
                && name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight
                && name.clientHeight > parseFloat(getComputedStyle(name).lineHeight)
                && [...shell.querySelectorAll(".venue-picker summary, .venue-option")].every(node =>
                  node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight);
            } finally {
              name.textContent = original;
              shell.style.removeProperty("width");
              document.documentElement.style.removeProperty("font-size");
            }
          })()`), true, "date, full food names and open station controls fit at 320px with enlarged text");
          await evaluatePage(`document.querySelector(".venue-option input").click()`);
          assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 1);
          await advance("2026-09-17T05:01:00.000Z");
          await waitForState((state) => state.selectedDate === "2026-09-17");
          assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 0,
            "automatic service-date rollover clears the old station filter");
          await evaluatePage(`([...document.querySelectorAll("button")]
            .find((button) => button.textContent === "PSU snapshots")).click()`);
          await waitForState((state) => (state as { livePressed?: boolean }).livePressed === true);
          await advance("2026-09-17T05:01:00.000Z");
          assert.equal((await waitForState((state) => state.selectedDate === "2026-09-17")).selectedDate, "2026-09-17");
          const chooseDate = async (date: string) => evaluatePage(`(() => {
            const input = document.querySelector('input[type="date"]');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
            setter.call(input, ${JSON.stringify(date)});
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
          await evaluatePage(`(() => {
            const select = document.querySelectorAll("select")[1];
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, "lunch");
            select.dispatchEvent(new Event("input", { bubbles: true }));
            select.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
          holdNextSnapshot = true;
          await chooseDate("2026-08-31");
          await Promise.race([
            snapshotHeld,
            new Promise<void>((_, reject) => setTimeout(() => reject(new Error("The delayed snapshot request did not start.")), 5_000)),
          ]);
          await chooseDate("2026-09-17");
          snapshotGate.release();
          await evaluatePage("new Promise((resolve) => setTimeout(resolve, 350))");
          const newerChoice = await waitForState(() => true);
          assert.equal(newerChoice.selectedDate, "2026-09-17");
          assert.equal((newerChoice as { itemNames?: unknown[] }).itemNames?.length, 0);
          await waitForState(state => (state as { text?: string }).text?.includes("Try again") === true);
          const beforeRetry = requestPaths.filter(url => url.endsWith("/catalog.json")).length;
          await click(".recovery .solid");
          await evaluatePage("new Promise(resolve => setTimeout(resolve, 350))");
          assert.equal(requestPaths.filter(url => url.endsWith("/catalog.json")).length, beforeRetry + 1);
          assert.equal(await evaluatePage('document.querySelector("input[type=date]").value'), "2026-09-17");
          await chooseDate("2026-08-31");
          assert.equal((await waitForState((state) => state.selectedDate === "2026-08-31")).selectedDate, "2026-08-31");
          await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
          assert.deepEqual(await evaluatePage(`([...document.querySelectorAll(".venue-option span")].map((node) => node.textContent))`),
            snapshot.stations.map((station) => plainStation(station.displayName)));
          // Historical dates must inherit a saved limit even if that venue is absent.
          await evaluatePage(`localStorage.setItem("lionlog.v4.live.stations.psu:campus:11", JSON.stringify(["Missing station"]));
            window.dispatchEvent(new Event("storage"))`);
          await waitForState(state => (state as { itemNames?: string[] }).itemNames?.length === 0);
          assert.match(String(await evaluatePage("document.body.innerText")), /Missing station/);
          assert.equal(await evaluatePage('document.querySelectorAll(".ticket-line, .accept").length'), 0);
          await evaluatePage(`localStorage.removeItem("lionlog.v4.live.stations.psu:campus:11");
            window.dispatchEvent(new Event("storage"))`);
          await waitForState(state => (state as { itemNames?: string[] }).itemNames?.length === itemNames.length);
          await evaluatePage(`document.querySelector(".venue-option input").click()`);
          await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === snapshot.stations[0].items.length);
          assert.equal(await evaluatePage(`document.querySelector(".venue-picker summary span").textContent`), "1 of 2 selected");
          assert.equal(await evaluatePage(`document.querySelector(".choice-card").classList.contains("selected")`), false);
          assert.deepEqual(await evaluatePage(`[...document.querySelectorAll(".venue-option small")].map(node => node.textContent)`),
            ["1 food", "1 food"], "counts include stations outside the filter");
          await evaluatePage(`(() => { const select = document.querySelectorAll("select")[1];
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, "dinner"); select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
          await chooseDate("2026-09-01");
          await waitForState((state) => state.selectedDate === "2026-09-01"
            && (state as { itemNames?: string[] }).itemNames?.includes("Fixture Dinner Chicken") === true);
          assert.deepEqual(await evaluatePage(`([...document.querySelectorAll(".venue-option span")].map((node) => node.textContent))`),
            ["Grillers", "Vegetables/Starches"]);
          assert.equal(dinnerSnapshot.stations[0].displayName, "GRILLERS (0)");
          assert.equal(await evaluatePage(`document.querySelector(".venue-option small").textContent`), "1 food");
          assert.equal(await evaluatePage(`document.querySelector(".menu-list").textContent.includes("(0)")`), false);
          assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 0,
            "meal/date change clears the old station filter");
          assert.equal(await evaluatePage(`document.querySelector(".menu-list .station-title").textContent`), "Grillers");
          await evaluatePage(`document.querySelector(".venue-option input").click()`);
          await chooseDate("2026-08-31");
          await evaluatePage(`(() => { const select = document.querySelectorAll("select")[1];
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, "lunch"); select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
          await waitForState((state) => state.selectedDate === "2026-08-31"
            && (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
          assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 0);
          const chooseMeal = (meal: "breakfast" | "lunch") => evaluatePage(`(() => {
            const select = document.querySelectorAll("select")[1];
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, ${JSON.stringify(meal)});
            select.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
          await chooseMeal("breakfast");
          await waitForState((state) => state.selectedDate === "2026-08-31"
            && (state as { sourceState?: string }).sourceState === "Source state: live"
            && (state as { itemNames?: unknown[] }).itemNames?.length === 0);
          assert.equal(await evaluatePage(`document.querySelector(".empty-state")?.textContent`), "PSU lists no breakfast items.");
          assert.equal(await text(".meal-nav nav button:last-child"), "Lunch");
          await click(".meal-nav nav button:last-child");
          await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
          // Replace A with a newer B, then restore A. Observe the rendered ID and calories.
          await evaluatePage('localStorage.setItem("lionlog.v4.numbers","on"); window.dispatchEvent(new Event("storage"))');
          const newer = await historicalSnapshot(true);
          for (const [version, calories] of [[newer, 405], [snapshot, 305]] as const) {
            await chooseMeal("breakfast");
            await waitForState(state => (state as { text?: string }).text?.includes("PSU lists no breakfast items.") === true);
            const next = validatePsuPublicationCatalog({ ...catalog, snapshots: [
              catalogEntryForSnapshot(version, snapshotUrl), ...catalog.snapshots.slice(1),
            ] });
            await writeFile(snapshotPath, JSON.stringify(version));
            await writeFile(path.join(dataRoot, "catalog.json"), JSON.stringify(next));
            await chooseMeal("lunch");
            await waitForState(state => (state as { text?: string }).text?.includes(calories + " cal") === true);
            assert.equal(await evaluatePage('document.querySelector(".menu-section").dataset.snapshotId'), version.snapshotId);
          }
          await advance("2026-09-18T05:01:00.000Z");
          await evaluatePage("new Promise((resolve) => setTimeout(resolve, 350))");
          assert.equal((await waitForState(() => true)).selectedDate, "2026-08-31");
          const retained = await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
          assert.equal((retained as { sourceState?: string }).sourceState, "Source state: stale");

          for (const kind of ["catalog", "snapshot"] as const) {
            await evaluatePage(`document.querySelector(".venue-option input").click()`);
            assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 1,
              `${kind} starts with PURE selected`);
            assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:enabled").length`),
              snapshot.stations.length, `${kind} retains usable stale station choices`);
            const hold = holdNext(kind);
            // Start a real in-flight snapshot just before retention ends. Expired entries are never downloaded.
            if (kind === "snapshot") await advance("2026-09-18T11:59:59.000Z", true);
            else await advance("2026-09-18T12:01:00.000Z");
            await Promise.race([hold.reached, new Promise<void>((_, reject) => setTimeout(() => reject(new Error(`${kind} request did not start`)), 5_000))]);
            await evaluatePage("new Promise((resolve) => setTimeout(resolve, 1200))");
            const expired = await waitForState(() => true) as { sourceState?: string; itemNames?: unknown[] };
            assert.equal(expired.sourceState, "Source state: unavailable", `${kind} held past retention`);
            assert.equal(expired.itemNames?.length, 0, `${kind} held past retention`);
            assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option").length`), 0,
              `${kind} held past retention must hide expired stations`);
            assert.equal(await evaluatePage(`document.querySelector(".choice-card input").checked`), true,
              `${kind} held past retention must clear the actual filter`);
            hold.release();
            await evaluatePage("new Promise((resolve) => setTimeout(resolve, 450))");
            const afterRelease = await waitForState(() => true) as { sourceState?: string; itemNames?: unknown[] };
            assert.equal(afterRelease.sourceState, "Source state: unavailable", `${kind} released after retention`);
            assert.equal(afterRelease.itemNames?.length, 0, `${kind} released after retention`);
            assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option").length`), 0,
              `${kind} late response must not restore expired stations`);
            assert.equal(await evaluatePage(`document.querySelector(".choice-card input").checked`), true,
              `${kind} late response must not restore the expired filter`);
            await advance("2026-09-18T05:01:00.000Z");
            await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
            assert.equal(await evaluatePage(`document.querySelectorAll(".venue-option input:checked").length`), 0,
              `${kind} subsequent valid data must not inherit the expired filter`);
            assert.equal(await evaluatePage(`document.querySelector(".choice-card input").checked`), true);
          }

          await advance("2026-09-17T05:59:55.000Z", true);
          await waitForState((state) => (state as { sourceState?: string }).sourceState === "Source state: live");
          const snapshotHold = holdNext("snapshot");
          await Promise.race([snapshotHold.reached, new Promise<void>((_, reject) => setTimeout(() => reject(new Error("snapshot timer request did not start")), 8_000))]);
          await evaluatePage("new Promise((resolve) => setTimeout(resolve, 250))");
          const stale = await waitForState(() => true) as { sourceState?: string; itemNames?: unknown[] };
          assert.equal(stale.sourceState, "Source state: stale", "snapshot held past freshness");
          assert.equal(stale.itemNames?.length, itemNames.length);
          snapshotHold.release();
          await evaluatePage("new Promise((resolve) => setTimeout(resolve, 450))");
          assert.equal((await waitForState(() => true) as { sourceState?: string }).sourceState, "Source state: stale", "snapshot released after freshness");
          await advance("2026-09-18T05:01:00.000Z");
          await waitForState((state) => (state as { itemNames?: unknown[] }).itemNames?.length === itemNames.length);
        },
        expected: {
          contextVersion: "lionlog.pages-browser-context.v1",
          releaseId,
          shellRevision,
          serviceDate: "2026-08-31",
          hallId: "psu:campus:11",
          mealPeriodId: "lunch",
          expectedItemCount: itemNames.length,
          expectedFirstFoodName: itemNames[0],
        },
        onOfflineStart: async () => {
          offlinePhase = true;
        },
        onBeforeOfflineReload: async () => {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeAllConnections();
          });
          serverClosed = true;
        },
        getOfflineServerRequestCount: () => offlineRequests,
      }).catch((error) => {
        throw new Error(`${error instanceof Error ? error.message : String(error)}; origin requests: ${JSON.stringify(requestPaths)}`);
      });
      t.diagnostic(`Browser startup: ${JSON.stringify(result.startup)}`);
      assert.equal(result.uncachedResourceFailed, true);
      assert.equal(result.dedicatedWorkerUncachedResourceFailed, true);
      assert.equal(result.offlineServerRequestCount, 0);
      assert.ok(result.isolatedTargetTypes.includes("service_worker"));
      assert.ok(result.isolatedTargetTypes.includes("worker"));
      assert.equal(result.online.selectedDate, "2026-08-31");
      assert.equal(result.offline.selectedDate, "2026-08-31");
      assert.deepEqual(result.offline.itemNames, itemNames);
      for (const rendered of [result.online, result.offline]) {
        assert.match(rendered.text, /305 cal/);
        assert.doesNotMatch(rendered.text, /405 cal/);
      }
      assert.equal(result.offline.samplePressed, false);
      assert.equal(result.offline.livePressed, true);
      assert.equal(result.online.shellRevision, shellRevision);
      assert.equal(result.offline.shellRevision, shellRevision);
      assert.equal(result.approvedReleaseId, releaseId);
    } finally {
      snapshotGate.release();
      for (const release of releases) release();
      if (!serverClosed) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function historicalSnapshot(replacement = false) {
  const menu = parsePsuMenuHtml(await readFile(path.join(fixtureRoot, "menu-east-lunch.sanitized.html"), "utf8"), {
    sourceCampusId: "11",
    sourceDate: "8/31/26",
    sourceMeal: "Lunch",
  });
  const nutrition = new Map();
  for (const handle of ["900000001", "900000002", "900000003"]) {
    const html = await readFile(path.join(fixtureRoot, `nutrition-${handle}.sanitized.html`), "utf8");
    nutrition.set(handle, parsePsuNutritionHtml(replacement ? html.replace("> 305<", "> 405<") : html));
  }
  const retrievedAt = new Date(replacement ? "2026-09-16T12:10:00.000Z" : "2026-09-16T12:00:00.000Z");
  return buildPsuSnapshot({ serviceDate: "2026-08-31", hallId: "psu:campus:11", mealPeriodId: "lunch", venueIds: [] }, menu, nutrition, {
    retrievedAt,
    cachedAt: retrievedAt,
    freshForMs: 18 * 60 * 60_000,
    retainForMs: 48 * 60 * 60_000,
  });
}

async function historicalDinnerSnapshot() {
  const html = (await readFile(path.join(fixtureRoot, "menu-east-lunch.sanitized.html"), "utf8"))
    .replaceAll("8/31/26", "9/1/26").replaceAll("Lunch", "Dinner")
    .replace("PURE", "GRILLERS (0)").replace("Fixture Lemon Chicken", "Fixture Dinner Chicken");
  const menu = parsePsuMenuHtml(html, { sourceCampusId: "11", sourceDate: "9/1/26", sourceMeal: "Dinner" });
  const nutrition = new Map();
  for (const handle of ["900000001", "900000002"]) {
    const detail = parsePsuNutritionHtml(await readFile(path.join(fixtureRoot, `nutrition-${handle}.sanitized.html`), "utf8"));
    nutrition.set(handle, handle === "900000001" ? { ...detail, name: "Fixture Dinner Chicken" } : detail);
  }
  const retrievedAt = new Date("2026-09-16T12:00:00.000Z");
  return buildPsuSnapshot({ serviceDate: "2026-09-01", hallId: "psu:campus:11", mealPeriodId: "dinner", venueIds: [] },
    menu, nutrition, { retrievedAt, cachedAt: retrievedAt, freshForMs: 18 * 60 * 60_000,
      retainForMs: 48 * 60 * 60_000 });
}

async function historicalEmptyBreakfastSnapshot() {
  const html = (await readFile(path.join(fixtureRoot, "menu-server-empty.sanitized.html"), "utf8"))
    .replaceAll("12/5/26", "8/31/26").replace('value="17" selected', 'value="11" selected');
  const menu = parsePsuMenuHtml(html, { sourceCampusId: "11", sourceDate: "8/31/26", sourceMeal: "Breakfast" });
  const retrievedAt = new Date(fixedBrowserNow);
  return buildPsuSnapshot({ serviceDate: "2026-08-31", hallId: "psu:campus:11", mealPeriodId: "breakfast", venueIds: [] },
    menu, new Map(), { retrievedAt, cachedAt: retrievedAt, freshForMs: 18 * 60 * 60_000, retainForMs: 48 * 60 * 60_000 });
}

async function replaceShellRevision(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await replaceShellRevision(target);
    else if (/\.(?:html|js|json|rsc|webmanifest)$/.test(entry.name)) {
      const text = await readFile(target, "utf8");
      await writeFile(target, text.replaceAll("development", shellRevision));
    }
  }
}

function browserExecutable(): string {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  return process.platform === "win32" && existsSync(edge) ? edge : "google-chrome";
}

function contentType(file: string): string {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".json") || file.endsWith(".webmanifest")) return "application/json; charset=utf-8";
  if (file.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

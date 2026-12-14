"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { liveMenuBrowser, sampleMenuBrowser } from "../application/browser-container.ts";
import { activeServiceDate, createCoalescedRevalidation, menuForDisplay, millisecondsUntilMenuRevalidation, millisecondsUntilNextServiceDate } from "../application/service-date.ts";
import { findFoods, type Sort } from "../domain/plate.ts";
import { defaultPeriod, resumePeriod, plateKey, readPreference, savePreference } from "../application/plate-storage.ts";
import { FoodRow, PlateTray } from "./plate.tsx";
import { usePlate, usePreference } from "../application/use-plate.ts";
import { readScope, resolveStations, stationGroup, stationLabel, type Scope } from "../domain/stations.ts";
import type { DiningHall, DiningVenue, MealPeriod, Menu, MenuSelection } from "../domain/dining.ts";

export interface MealBuilderInitialData {
  readonly halls: readonly DiningHall[];
  readonly periods: readonly MealPeriod[];
  readonly venues: readonly DiningVenue[];
  readonly menu: Menu;
}

const NO_VENUES: readonly DiningVenue[] = [];


export function MealBuilder({ initial }: { readonly initial: MealBuilderInitialData }) {
  const [dataMode, setDataMode] = useState<"live" | "sample">("live");
  const [halls, setHalls] = useState(initial.halls);
  const [periods, setPeriods] = useState(initial.periods);
  const [hallId, setHallId] = useState(initial.menu.query.hallId);
  const [periodId, setPeriodId] = useState(initial.menu.query.mealPeriodId);
  const [serviceDate, setServiceDate] = useState(initial.menu.query.serviceDate);
  const [dateExplicit, setDateExplicit] = useState(false);
  const dateExplicitRef = useRef(false);
  const [activated, setActivated] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [reloadRevision, setReloadRevision] = useState(0);
  const [, setDisplayRevision] = useState(0);
  const menuRequestId = useRef(0);
  const contextRequestId = useRef(0);
  const revalidationQueue = useRef<ReturnType<typeof createCoalescedRevalidation> | null>(null);
  const [temporaryScope, setTemporaryScope] = useState<Scope | null>(null);
  const [overridePeriod, setOverridePeriod] = useState<string>();
  const [resume, setResume] = useState<string>();
  const [selection, setSelection] = useState<MenuSelection>({ menu: initial.menu, venues: initial.venues });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuBrowser = dataMode === "live" ? liveMenuBrowser : sampleMenuBrowser;
  const contextReady = selection.menu.query.hallId === hallId
    && selection.menu.query.mealPeriodId === periodId
    && selection.menu.query.serviceDate === serviceDate
    && (dataMode === "sample") === (selection.menu.source.mode === "sample");
  const displayMenu: Menu = contextReady ? menuForDisplay(selection.menu) : {
    query: { hallId, mealPeriodId: periodId, serviceDate, venueIds: [] },
    items: [], source: { mode: "unavailable", label: "Menu loading", retrievedAt: null },
  };
  const venues = contextReady && displayMenu.source.mode !== "unavailable"
    ? selection.venues : NO_VENUES;
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("menu");
  const displayMenuDelay = millisecondsUntilMenuRevalidation(displayMenu.source);

  const hallById = useMemo(
    () => new Map(halls.map((hall) => [hall.id, hall])),
    [halls],
  );
  const stationCounts = new Map<string, number>();
  for (const item of displayMenu.items) {
    stationCounts.set(item.venueId, (stationCounts.get(item.venueId) ?? 0) + 1);
  }
  // Published PSU headings can end in " (0)" even when foods are listed.
  // Count the full selected snapshot before applying the user's station filter.
  const stationNames = new Map(venues.map((venue) => [
    venue.id,
    dataMode === "live" && stationCounts.has(venue.id)
      ? venue.displayName.replace(/\s+\(0\)$/, "")
      : venue.displayName,
  ]));
  const periodName = periods.find((period) => period.id === periodId)?.displayName ?? "Meal";
  const hallTimeZone = hallById.get(hallId)?.timeZone ?? "America/New_York";
  const isSample = dataMode === "sample";

  const revision = plateKey(displayMenu);
  const selectedHall = hallById.get(hallId);
  const today = activeServiceDate(serviceDate, false, hallTimeZone);

  const [savedScope, saveScope, scopeError, retryScope] = usePreference(
    dataMode + ".stations." + hallId + (isSample ? "." + serviceDate : ""));
  // Historical browsing has its own temporary filter. Never overwrite today's hall preferences.
  const historical = serviceDate < today;
  const scope = useMemo(() => historical && temporaryScope !== null ? temporaryScope : readScope(savedScope), [historical, temporaryScope, savedScope]);
  const { allowed, groups, missing, selected } = useMemo(() => resolveStations(venues, scope), [venues, scope]);
  const pickupNames = new Map(venues.map(venue => [venue.id, stationGroup(venue)]));
  const displayedItems = findFoods(displayMenu.items.filter(item => allowed.has(item.venueId)), search, sort);
  const plate = usePlate(displayMenu, isSample, allowed, historical);
  const pickup = plate.lines.length > 0 && plate.pickup && !historical && displayMenu.source.mode !== "stale" && !plate.mismatch.length && !plate.request.invalid;
  const stationSummary = scope === "all" ? "All stations" : selected.length ? selected.map(stationLabel).join(" · ") : "Choose stations";

  function changeScope(next: Scope) {
    if (historical) setTemporaryScope(next);
    else saveScope(next === "all" ? next : JSON.stringify(next));
  }

  // Read device preferences after hydration, before requesting the first snapshot.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const preferredId = readPreference("hall");
      const hall = initial.halls.find(candidate => candidate.id === preferredId) ?? initial.halls[0];
      const day = activeServiceDate("", false, hall.timeZone);
      const pending = readPreference("live.plate");
      setHallId(hall.id);
      const active = defaultPeriod(hall.timeZone);
      const override = readPreference("context." + hall.id)?.split("|");
      const manual = override?.[0] === day && (override[3] === active || override[2] !== day) ? override[1] : undefined;
      const date = override?.[0] === day && /^\d{4}-\d{2}-\d{2}$/.test(override[2]) ? override[2] : day;
      dateExplicitRef.current = date !== day;
      setDateExplicit(dateExplicitRef.current);
      const preferred = initial.periods.find(p => p.id === manual)?.id;
      const earlier = initial.periods.find(p => p.id !== active &&
        resumePeriod(readPreference("live.draft." + hall.id + "." + p.id), day, hall.id, [p]))?.id
        ?? resumePeriod(pending, day, hall.id, initial.periods);
      if (!preferred && earlier && earlier !== active) setResume(earlier);
      setOverridePeriod(preferred ? active : undefined);
      setPeriodId(preferred ?? active);
      setServiceDate(date);
      setActivated(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [initial]);

  function chooseDate(value: string, explicit: boolean) {
    if (!value) return;
    if (!isSample) savePreference("context." + hallId, explicit ? [today, periodId, value, defaultPeriod(hallTimeZone)].join("|") : null);
    dateExplicitRef.current = explicit;
    setDateExplicit(explicit);
    if (value === serviceDate) return;
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setServiceDate(value);
    setSearch("");
    setTemporaryScope(null);
  }

  useEffect(() => {
    const next = activeServiceDate(serviceDate, dateExplicitRef.current, hallTimeZone);
    if (next !== serviceDate) {
      setSearch("");
      setTemporaryScope(null);
      setServiceDate(next);
    }
  }, [hallTimeZone, serviceDate]);

  useEffect(() => {
    if (!activated) return;
    const queue = createCoalescedRevalidation(
      (callback) => window.setTimeout(callback, 120),
      (id) => window.clearTimeout(id),
      () => {
        menuRequestId.current += 1;
        setIsLoading(true);
        setError(null);
        const next = activeServiceDate(serviceDate, dateExplicitRef.current, hallTimeZone);
        if (next !== serviceDate) {
          setTemporaryScope(null);
          setServiceDate(next);
        }
        setReloadRevision((current) => current + 1);
      },
    );
    revalidationQueue.current = queue;
    const request = () => {
      if (!dateExplicitRef.current && dataMode === "live") {
        const nextPeriod = defaultPeriod(hallTimeZone);
        const newDay = activeServiceDate(serviceDate, false, hallTimeZone) !== serviceDate;
        if (newDay) setOverridePeriod(undefined);
        if (newDay || (overridePeriod !== nextPeriod && nextPeriod !== periodId)) {
          if (!newDay && plate.edited && plate.lines.length) setResume(nextPeriod);
          else { setPeriodId(nextPeriod); setResume(undefined); }
        }
      }
      setDisplayRevision((current) => current + 1);
      if (contextReady && selection.menu.source.mode !== "unavailable"
        && menuForDisplay(selection.menu).source.mode === "unavailable") setTemporaryScope(null);
      const nextDate = activeServiceDate(serviceDate, dateExplicitRef.current, hallTimeZone);
      if (nextDate !== serviceDate) {
        menuRequestId.current += 1;
        setIsLoading(true);
        setError(null);
        setTemporaryScope(null);
        setServiceDate(nextDate);
        return;
      }
      queue.request();
    };
    const onVisible = () => { if (document.visibilityState === "visible") request(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) request(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", request);
    const midnight = window.setTimeout(request, millisecondsUntilNextServiceDate(hallTimeZone) + 1);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", request);
      window.clearTimeout(midnight);
      if (revalidationQueue.current === queue) revalidationQueue.current = null;
      queue.dispose();
    };
  }, [activated, contextReady, dataMode, dateExplicit, hallTimeZone, selection.menu, serviceDate, overridePeriod, periodId, plate.edited, plate.lines.length]);

  useEffect(() => {
    if (!activated || dataMode !== "live") return;
    if (displayMenuDelay === null) return;
    const deadline = window.setTimeout(() => {
      setDisplayRevision((current) => current + 1);
      if (contextReady && selection.menu.source.mode !== "unavailable"
        && menuForDisplay(selection.menu).source.mode === "unavailable") setTemporaryScope(null);
      revalidationQueue.current?.request();
    }, displayMenuDelay);
    return () => window.clearTimeout(deadline);
  }, [activated, contextReady, dataMode, displayMenuDelay, selection.menu]);

  useEffect(() => {
    if (!activated || contextLoading) return;
    let current = true;
    const requestId = ++menuRequestId.current;
    menuBrowser.loadSelection({ hallId, mealPeriodId: periodId, serviceDate, venueIds: [] })
      .then((nextSelection) => {
        if (current && requestId === menuRequestId.current) {
          setSelection(nextSelection);

        }
      })
      .catch(() => {
        if (current && requestId === menuRequestId.current) setError("The menu could not be loaded. Please try another selection.");
      })
      .finally(() => {
        if (current && requestId === menuRequestId.current) setIsLoading(false);
      });
    return () => { current = false; };
  }, [activated, contextLoading, hallId, menuBrowser, periodId, reloadRevision, serviceDate]);

  async function chooseDataMode(nextMode: "live" | "sample") {
    if (nextMode === dataMode) return;
    setSearch("");
    const requestId = ++contextRequestId.current;
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setContextLoading(true);
    setDataMode(nextMode);
    dateExplicitRef.current = false;
    setDateExplicit(false);
    setResume(undefined);
    setOverridePeriod(undefined);
    setTemporaryScope(null);
    const browser = nextMode === "live" ? liveMenuBrowser : sampleMenuBrowser;
    try {
      const context = await browser.loadContext();
      if (requestId !== contextRequestId.current) return;
      const nextHall = (nextMode === "live" && context.halls.find(hall => hall.id === readPreference("hall"))) || context.halls[0];
      const nextPeriod = context.periods.find((period) => period.id === (nextMode === "sample" ? "dinner" : defaultPeriod(hallTimeZone))) ?? context.periods[0];
      setHalls(context.halls);
      setPeriods(context.periods);
      if (nextHall && nextPeriod) {
        setHallId(nextHall.id);
        setPeriodId(nextPeriod.id);
        setServiceDate((current) => activeServiceDate(current, dateExplicitRef.current, nextHall.timeZone));
      }
    } catch {
      if (requestId === contextRequestId.current) setError("The dining context could not be loaded.");
    } finally {
      if (requestId === contextRequestId.current) setContextLoading(false);
    }
  }

  function chooseHall(nextHallId: string) {
    if (nextHallId === hallId) return;
    if (!isSample) {
      savePreference("hall", nextHallId);
      savePreference("context." + nextHallId, overridePeriod || dateExplicit ? [today, periodId, serviceDate, defaultPeriod(hallTimeZone)].join("|") : null);
    }
    setSearch("");
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setHallId(nextHallId);
    setResume(undefined);
    setTemporaryScope(null);
    const hall = hallById.get(nextHallId);
    if (hall) setServiceDate((current) => activeServiceDate(current, dateExplicitRef.current, hall.timeZone));
  }

  function toggleVenue(name: string) {
    const choices = scope === "all" ? [] : scope;
    changeScope(choices.includes(name) ? choices.filter(id => id !== name) : [...choices, name]);
  }

  function choosePeriod(next: string) {
    if (next === periodId) return;
    if (!isSample) savePreference("context." + hallId, [today, next, serviceDate, defaultPeriod(hallTimeZone)].join("|"));
    setOverridePeriod(defaultPeriod(hallTimeZone));
    setResume(undefined);
    setSearch("");
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setPeriodId(next);
    setTemporaryScope(null);
  }

  return (
    <main className="site-shell">
      <header className="topbar" id="top">
        <a className="brand" href="#top" aria-label="LionLog home">
          <svg width="34" height="34" viewBox="0 0 64 64" aria-hidden="true">
            <path fill="#1E407C" d="M12 14h6.4a14 14 0 0 1 27.2 0H52a11 11 0 0 1 11 11v25a11 11 0 0 1-11 11H12A11 11 0 0 1 1 50V25a11 11 0 0 1 11-11Z"/>
            <circle cx="32" cy="12" r="3.5" fill="#96BEE6"/>
            <path fill="#FFF" d="M9 24h12v4l-3 1v18h6l2-5h4l-1 10H9v-4l3-1V29l-3-1Z M34 24h12v4l-3 1v18h6l2-5h4l-1 10H34v-4l3-1V29l-3-1Z"/>
          </svg>
          LionLog
        </a>
        <details className="data-mode">
          <summary>Menu source</summary>
          <p>Browse published Penn State menus or try sample foods. LionLog never switches to the demo automatically.</p>
          <div className="mode-options">
            <button type="button" aria-pressed={dataMode === "live"} onClick={() => void chooseDataMode("live")}>PSU snapshots</button>
            <button type="button" aria-pressed={dataMode === "sample"} onClick={() => void chooseDataMode("sample")}>Sample demo</button>
          </div>
        </details>
      </header>

      <details className="builder-card" open={isSample}>
        <summary className="context-summary"><span><strong>{selectedHall?.displayName} · {periodName}</strong>
          <small>{activated && serviceDate === today ? "Today" : serviceDate} · {stationSummary}</small></span>
          <span aria-hidden="true">⌄</span></summary>
        <div className="field-grid">
          <label>
            <span>Dining hall</span>
            <select value={hallId} disabled={contextLoading} onChange={(event) => chooseHall(event.target.value)}>
              {halls.map((hall) => (
                <option value={hall.id} key={hall.id}>{hall.displayName}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Meal period</span>
            <select value={periodId} disabled={contextLoading} onChange={event => choosePeriod(event.target.value)}>
              {periods.map((period) => (
                <option value={period.id} key={period.id}>{period.displayName}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Service date</span>
            <input type="date" value={serviceDate} disabled={contextLoading} onChange={event => chooseDate(event.target.value, true)} />
          </label>
        </div>

        {dateExplicit && <button className="today" onClick={() => chooseDate(today, false)}>Back to today</button>}
        <details className="venue-picker" hidden={venues.length === 0}>
          <summary>Stations <span>{(scope === "all" || !venues.length)
            ? "All stations"
            : `${selected.length} of ${groups.size} selected`}</span></summary>
          <fieldset>
            <legend className="sr-only">Filter by station</legend>
            <label className={`choice-card ${(scope === "all" || !venues.length) ? "selected" : ""}`}>
              <input
                type="checkbox"
                disabled={contextLoading}
                checked={(scope === "all" || !venues.length)}
                onChange={() => changeScope("all")}
              />
              Whole dining hall
            </label>
            <div className="venue-options">
              {[...groups].map(([name, ids]) => {
                const selected = scope !== "all" && scope.includes(name);
                const count = ids.reduce((n, id) => n + (stationCounts.get(id) ?? 0), 0);
                return (
                  <label className={`venue-option ${selected ? "selected" : ""}`} key={name}>
                    <input
                      type="checkbox"
                      disabled={contextLoading}
                      checked={selected}
                      onChange={() => toggleVenue(name)}
                    />
                    <span>{stationLabel(name)}</span>
                    <small>{count} {count === 1 ? "food" : "foods"}</small>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </details>
      </details>
      {scopeError && <p role="alert">Station changes only in memory. <button onClick={retryScope}>Retry saving</button></p>}
      {!!missing.length && !!venues.length && <p className="caution">Missing here: {missing.map(stationLabel).join(", ")}. {selected.length ? "Using only remaining choices." : "Choose an available station above."}</p>}
      {resume && <p className="caution">You have another meal to review. <button onClick={() => choosePeriod(resume)}>Open {resume}</button>
        <button onClick={() => { setOverridePeriod(defaultPeriod(hallTimeZone)); setResume(undefined); }}>Stay here</button></p>}

      {historical && <p className="caution">Past menu · Browse for reference. Suggestions and pickup are paused.</p>}
      <section className="menu-section" aria-labelledby="menu-heading" aria-busy={isLoading}>
        <div className="section-heading menu-heading-row">
          <div>
            <p aria-hidden="true" className="section-kicker sr-only">{!contextReady ? "Loading" : isSample ? "Sample demo" : `Source state: ${displayMenu.source.mode}`}</p>
            <p className="source-label">{!contextReady ? "Loading" : isSample ? "Sample demo" :
              ({ live: "Live menu", cached: "Cached menu", stale: "Stale menu", unavailable: "Menu unavailable", sample: "Sample demo" })[displayMenu.source.mode]}</p>
            <h1 id="menu-heading" className="sr-only">{periodName} menu</h1>
            {displayMenu.source.retrievedAt && <p className="updated">
              Updated {new Date(displayMenu.source.retrievedAt).toLocaleTimeString("en-US",
                { hour: "numeric", minute: "2-digit", timeZone: hallTimeZone })} ET
            </p>}
          </div>
          {isLoading || !contextReady ? (
            <span className="item-count">Loading</span>
          ) : !pickup && displayMenu.source.mode !== "unavailable" && (
            <span className="item-count">{displayedItems.length} {displayedItems.length === 1 ? "food" : "foods"}</span>
          )}
        </div>

        {displayMenu.source.completeness === "partial" && (
          <p className="partial-note">
            Partial menu · {displayMenu.source.omittedObservationCount} {displayMenu.source.omittedObservationCount === 1 ? "item" : "items"} omitted across all stations.
          </p>
        )}

        {displayMenu.items.length > 0 && !error && <PlateTray key={revision} plate={plate} pickup={pickup} sample={isSample}
          period={periodName.toLowerCase()} stations={pickupNames} categories={stationNames} stale={displayMenu.source.mode === "stale"}
          context={[selectedHall?.displayName, periodName, serviceDate].join(" · ")} />}
        {!pickup && plate.lines.length > 0 && displayMenu.items.length > 0 && <h2 id="foods">{periodName} menu</h2>}
        {!pickup && displayMenu.items.length > 0 && (
          <div className="tools">
            <label className="search">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
              </svg>
              <input type="search" placeholder="Search foods" aria-label="Search foods" value={search}
                onChange={event => setSearch(event.target.value)} />
            </label>
            <select aria-label="Sort foods" value={sort} onChange={event => setSort(event.target.value as Sort)}>
              <option value="menu">Menu order</option>
              <option value="protein">Most protein</option>
              <option value="calories">Lowest calories</option>
              <option value="density">Protein per cal</option>
            </select>
          </div>
        )}
        {error ? (
          <div className="empty-state" role="alert">{error}</div>
        ) : pickup ? null : displayedItems.length === 0 && (!isLoading || displayMenu.source.mode === "unavailable") ? (
          <div className="empty-state">
            {!contextReady ? "Loading the selected menu." : displayMenu.source.mode === "unavailable"
              ? "No validated live or saved menu is available for this context."
              : displayMenu.items.length > 0
                ? <>No foods match your filters. {search ? <button onClick={() => setSearch("")}>Clear search</button> :
                  <button onClick={() => changeScope("all")}>Choose whole dining hall</button>}</>
              : isSample
                ? "No sample foods match this context."
                : displayMenu.items.length === 0
                  ? displayMenu.source.mode === "live"
                    ? `PSU lists no ${periodName.toLowerCase()} items.`
                    : `The saved PSU menu lists no ${periodName.toLowerCase()} items.`
                  : "No foods are listed for this context."}
          </div>
        ) : (
          <div className={`menu-list ${isLoading ? "is-loading" : ""}`}>
            {displayedItems.map(item => (
              <FoodRow key={revision + item.id} item={item} station={scope !== "all" && selected.length === 1 && selected[0] === "South Side Buffet"
                ? stationNames.get(item.venueId)?.replace(/^SOUTH SIDE BUFFET /i, "") : stationNames.get(item.venueId)} plate={plate} />
            ))}
          </div>
        )}

        <div className="sample-note">
          {!contextReady ? (
            <p>Loading the selected menu.</p>
          ) : isSample ? (
            <p><strong>{displayMenu.source.label}.</strong> Names and nutrition are illustrative and do not represent today’s Penn State menu.</p>
          ) : (
            <p>
              <strong>{displayMenu.source.label}.</strong>{" "}
              {displayMenu.source.retrievedAt && `Retrieved ${formatRetrievedAt(displayMenu.source.retrievedAt)} (${formatAge(displayMenu.source.retrievedAt)}). `}
              {displayMenu.source.warning && `${displayMenu.source.warning} `}
              {displayMenu.source.completeness === "partial" && (
                <strong>
                  This snapshot is partial: {displayMenu.source.omittedObservationCount} {displayMenu.source.omittedObservationCount === 1 ? "source item was" : "source items were"} omitted because PSU did not provide a trustworthy display name.{" "}
                </strong>
              )}
              {displayMenu.source.sourceUrl && (
                <a href={displayMenu.source.sourceUrl} target="_blank" rel="noreferrer">View the public source.</a>
              )}{" "}
              LionLog is independent and is not affiliated with or endorsed by Penn State.
            </p>
          )}
        </div>
      </section>

      <footer className="milestone-note">
        <span>v0.5.0</span>
        <p>Cached public-menu delivery · no official PSU API.</p>
      </footer>
    </main>
  );
}

function formatRetrievedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "at an unknown time" : date.toLocaleString();
}

function formatAge(value: string): string {
  const elapsed = Date.now() - Date.parse(value);
  if (!Number.isFinite(elapsed) || elapsed < 0) return "age unavailable";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} min old`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hr old`;
  return `${Math.floor(hours / 24)} days old`;
}

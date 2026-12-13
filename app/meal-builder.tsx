"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { liveMenuBrowser, sampleMenuBrowser } from "../application/browser-container.ts";
import { activeServiceDate, createCoalescedRevalidation, menuForDisplay, millisecondsUntilMenuRevalidation, millisecondsUntilNextServiceDate } from "../application/service-date.ts";
import { findFoods, type Sort } from "../domain/plate.ts";
import { defaultPeriod, resumePeriod, plateKey, readPreference, savePreference } from "../application/plate-storage.ts";
import { FoodRow, PlateTray, usePlate } from "./plate.tsx";
import type { DiningHall, DiningVenue, MealPeriod, Menu, MenuSelection } from "../domain/dining.ts";

export interface MealBuilderInitialData {
  readonly halls: readonly DiningHall[];
  readonly periods: readonly MealPeriod[];
  readonly venues: readonly DiningVenue[];
  readonly menu: Menu;
}

const NO_VENUES: readonly DiningVenue[] = [];
const NO_SELECTED_VENUES: readonly string[] = [];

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
  const [selectedVenueIds, setSelectedVenueIds] = useState<readonly string[]>([]);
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
  const effectiveVenueIds = venues.length > 0 ? selectedVenueIds : NO_SELECTED_VENUES;
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("menu");
  const displayedItems = findFoods(displayMenu.items.filter(item =>
    effectiveVenueIds.length === 0 || effectiveVenueIds.includes(item.venueId)), search, sort);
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
  const plate = usePlate(displayMenu, isSample);
  const revision = plateKey(displayMenu);
  const selectedHall = hallById.get(hallId);
  const today = activeServiceDate(serviceDate, false, hallTimeZone);

  // Read device preferences after hydration, before requesting the first snapshot.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const preferredId = readPreference("hall");
      const hall = initial.halls.find(candidate => candidate.id === preferredId) ?? initial.halls[0];
      const day = activeServiceDate("", false, hall.timeZone);
      const pending = readPreference("live.plate");
      setHallId(hall.id);
      setPeriodId(resumePeriod(pending, day, hall.id, initial.periods) ?? defaultPeriod(hall.timeZone));
      setServiceDate(day);
      setActivated(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [initial]);

  function chooseDate(value: string, explicit: boolean) {
    if (!value || (value !== serviceDate && !plate.confirmSwitch())) return;
    dateExplicitRef.current = explicit;
    setDateExplicit(explicit);
    if (value === serviceDate) return;
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setServiceDate(value);
    setSearch("");
    setSelectedVenueIds([]);
  }

  useEffect(() => {
    const next = activeServiceDate(serviceDate, dateExplicitRef.current, hallTimeZone);
    if (next !== serviceDate) {
      setSearch("");
      setSelectedVenueIds([]);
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
          setSelectedVenueIds([]);
          setServiceDate(next);
        }
        setReloadRevision((current) => current + 1);
      },
    );
    revalidationQueue.current = queue;
    const request = () => {
      setDisplayRevision((current) => current + 1);
      if (contextReady && selection.menu.source.mode !== "unavailable"
        && menuForDisplay(selection.menu).source.mode === "unavailable") setSelectedVenueIds([]);
      const nextDate = activeServiceDate(serviceDate, dateExplicitRef.current, hallTimeZone);
      if (nextDate !== serviceDate) {
        menuRequestId.current += 1;
        setIsLoading(true);
        setError(null);
        setSelectedVenueIds([]);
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
  }, [activated, contextReady, dataMode, dateExplicit, hallTimeZone, selection.menu, serviceDate]);

  useEffect(() => {
    if (!activated || dataMode !== "live") return;
    if (displayMenuDelay === null) return;
    const deadline = window.setTimeout(() => {
      setDisplayRevision((current) => current + 1);
      if (contextReady && selection.menu.source.mode !== "unavailable"
        && menuForDisplay(selection.menu).source.mode === "unavailable") setSelectedVenueIds([]);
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
          setSelectedVenueIds((chosen) => chosen.filter((id) =>
            nextSelection.venues.some((venue) => venue.id === id)));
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
    if (nextMode === dataMode || !plate.confirmSwitch()) return;
    setSearch("");
    const requestId = ++contextRequestId.current;
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setContextLoading(true);
    setDataMode(nextMode);
    setSelectedVenueIds([]);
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
    if (nextHallId === hallId || !plate.confirmSwitch()) return;
    if (!isSample) savePreference("hall", nextHallId);
    setSearch("");
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setHallId(nextHallId);
    setSelectedVenueIds([]);
    const hall = hallById.get(nextHallId);
    if (hall) setServiceDate((current) => activeServiceDate(current, dateExplicitRef.current, hall.timeZone));
  }

  function toggleVenue(venueId: string) {
    setSelectedVenueIds((current) =>
      current.includes(venueId)
        ? current.filter((id) => id !== venueId)
        : [...current, venueId],
    );
  }

  return (
    <main className="site-shell">
      <header className="topbar" id="top">
        <a className="brand" href="#top" aria-label="LionLog home">
          <span className="brand-mark" aria-hidden="true">LL</span>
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

      <section className="builder-card" aria-label="Dining options">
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
            <select value={periodId} disabled={contextLoading} onChange={(event) => {
              if (event.target.value === periodId || !plate.confirmSwitch()) return;
              setSearch("");
              menuRequestId.current += 1;
              setIsLoading(true);
              setError(null);
              setPeriodId(event.target.value);
              setSelectedVenueIds([]);
            }}>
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
          <summary>Stations <span>{effectiveVenueIds.length === 0
            ? "All stations"
            : `${effectiveVenueIds.length} of ${venues.length} selected`}</span></summary>
          <fieldset>
            <legend className="sr-only">Filter by station</legend>
            <label className={`choice-card ${effectiveVenueIds.length === 0 ? "selected" : ""}`}>
              <input
                type="checkbox"
                disabled={contextLoading}
                checked={effectiveVenueIds.length === 0}
                onChange={() => setSelectedVenueIds([])}
              />
              Whole dining hall
            </label>
            <div className="venue-options">
              {venues.map((venue) => {
                const selected = effectiveVenueIds.includes(venue.id);
                const count = stationCounts.get(venue.id) ?? 0;
                return (
                  <label className={`venue-option ${selected ? "selected" : ""}`} key={venue.id}>
                    <input
                      type="checkbox"
                      disabled={contextLoading}
                      checked={selected}
                      onChange={() => toggleVenue(venue.id)}
                    />
                    <span>{stationNames.get(venue.id)}</span>
                    <small>{count} {count === 1 ? "food" : "foods"}</small>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </details>
      </section>

      <section className="menu-section" aria-labelledby="menu-heading" aria-busy={isLoading}>
        <div className="section-heading menu-heading-row">
          <div>
            <p className="section-kicker">{!contextReady ? "Loading" : isSample ? "Sample demo" : `Source state: ${displayMenu.source.mode}`}</p>
            <h1 id="menu-heading">{periodName} menu</h1>
            {displayMenu.source.retrievedAt && <p className="updated">
              {serviceDate === today ? "Today" : serviceDate} · Updated {new Date(displayMenu.source.retrievedAt).toLocaleTimeString("en-US",
                { hour: "numeric", minute: "2-digit", timeZone: hallTimeZone })} ET
            </p>}
          </div>
          {isLoading || !contextReady ? (
            <span className="item-count">Loading</span>
          ) : displayMenu.source.mode !== "unavailable" && (
            <span className="item-count">{displayedItems.length} {displayedItems.length === 1 ? "food" : "foods"}</span>
          )}
        </div>

        {displayMenu.source.completeness === "partial" && (
          <p className="partial-note">
            Partial menu · {displayMenu.source.omittedObservationCount} {displayMenu.source.omittedObservationCount === 1 ? "item" : "items"} omitted across all stations.
          </p>
        )}

        {displayMenu.items.length > 0 && (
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
        ) : displayedItems.length === 0 && (!isLoading || displayMenu.source.mode === "unavailable") ? (
          <div className="empty-state">
            {!contextReady ? "Loading the selected menu." : displayMenu.source.mode === "unavailable"
              ? "No validated live or saved menu is available for this context."
              : displayMenu.items.length > 0
                ? <>No foods match your filters. <button onClick={() => { setSearch(""); setSelectedVenueIds([]); }}>Clear filters</button></>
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
              <FoodRow key={revision + item.id} item={item} station={stationNames.get(item.venueId)} plate={plate} />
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

      {displayMenu.items.length > 0 && <PlateTray key={revision} plate={plate} sample={isSample}
        stale={displayMenu.source.mode === "stale"}
        context={[selectedHall?.displayName, periodName, serviceDate].join(" · ")} />}
      <footer className="milestone-note">
        <span>v0.4.0</span>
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

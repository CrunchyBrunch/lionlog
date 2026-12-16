"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { liveMenuBrowser, publishedMeals, sampleMenuBrowser } from "../application/browser-container.ts";
import { activeServiceDate, createCoalescedRevalidation, menuForDisplay, millisecondsUntilMenuRevalidation, millisecondsUntilNextServiceDate } from "../application/service-date.ts";
import { findFoods, type Sort } from "../domain/plate.ts";
import { defaultPeriod, resumePeriod, plateKey, readPreference, savePreference } from "../application/plate-storage.ts";
import { FoodRow, PlateSheets, PlateTicket, type Panel } from "./plate.tsx";
import { PlateArt } from "./plate-art.tsx";
import { RulesForm, rulesSummary } from "./food-rules.tsx";
import { isNotice, plainStation } from "../domain/food-guide.ts";
import { hiddenReason } from "../domain/recommendation.ts";
import { usePlate, usePreference } from "../application/use-plate.ts";
import { readScope, resolveStations, stationGroup, stationLabel, type Scope } from "../domain/stations.ts";
import type { DiningHall, DiningVenue, MealPeriod, Menu, MenuSelection } from "../domain/dining.ts";

export interface MealBuilderInitialData {
  readonly halls: readonly DiningHall[];
  readonly periods: readonly MealPeriod[];
  readonly venues: readonly DiningVenue[];
  readonly menu: Menu;
}

// Public dining-area filters from LiveOn. Schedules change during finals and breaks.
const hoursAreas: Record<string, string> = {
  "psu:campus:11": "2746", "psu:campus:17": "2751", "psu:campus:14": "2721",
  "psu:campus:13": "2881", "psu:campus:16": "3011",
};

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
  const [listings, setListings] = useState<ReturnType<typeof publishedMeals>>([]);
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
  const [panel, setPanel] = useState<Panel>(null);
  const [itemId, setItemId] = useState("");
  const [revealed, setRevealed] = useState("");
  const [showNumbers] = usePreference("numbers");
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
  const plate = usePlate(displayMenu, isSample, allowed, historical);
  // Sorting by numbers only applies while numbers are visible.
  const effectiveSort = showNumbers === "on" || plate.mode === "numbers" ? sort : "menu";
  const displayedItems = findFoods(displayMenu.items.filter(item => allowed.has(item.venueId)), search, effectiveSort);
  const pickup = plate.lines.length > 0 && plate.pickup && !historical && displayMenu.source.mode !== "stale" && !plate.mismatch.length && plate.rules.answered;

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
      setIsLoading(true);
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
          setListings(dataMode === "live" ? publishedMeals() : []);
        }
      })
      .catch(() => {
        if (current && requestId === menuRequestId.current) setError("The menu could not be loaded. Please try another selection.");
      })
      .finally(() => {
        if (current && requestId === menuRequestId.current) setIsLoading(false);
      });
    return () => { current = false; };
  }, [activated, contextLoading, dataMode, hallId, menuBrowser, periodId, reloadRevision, serviceDate]);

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

  function retryMenu() {
    if (isLoading || contextLoading) return;
    menuRequestId.current += 1;
    setIsLoading(true);
    setError(null);
    setReloadRevision(current => current + 1);
  }

  const day = activated && serviceDate === today ? "today" : new Date(serviceDate + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const period = periodName.toLowerCase();
  const ready = activated && contextReady && !error;
  const unavailable = !isSample && (!!error || (ready && displayMenu.source.mode === "unavailable" && (!isLoading || selection.menu !== initial.menu)));
  const saved = ["cached", "stale"].includes(displayMenu.source.mode);
  const empty = !isSample && ready && displayMenu.source.mode !== "unavailable" && !displayMenu.items.length;
  const recovery = unavailable || empty;
  const now = new Date().getTime();
  const posted = isSample ? [] : listings.filter(entry => entry.serviceDate === serviceDate && Date.parse(entry.freshUntil) >= now);
  const meals = periods.filter(p => p.id === periodId || posted.some(entry => entry.hallId === hallId && entry.mealPeriodId === p.id));
  const elsewhere = halls.filter(h => h.id !== hallId && posted.some(entry => entry.hallId === h.id && entry.mealPeriodId === periodId));
  const hours = "https://liveon.psu.edu/university-park/dining/location-hours?field_dining_area_2_target_id_verf=" + hoursAreas[hallId];
  const hasMenu = displayMenu.items.length > 0 && !error;
  const asking = activated && hasMenu && !plate.rules.answered && !historical;
  const fitting = displayedItems.filter(item => isNotice(item.food.name) || hiddenReason(item, plate.request) === null);
  const hiddenCount = displayedItems.length - fitting.length;
  const view = JSON.stringify([revision, plate.rules.avoid, plate.rules.excluded]);
  const showHidden = revealed === view;
  const rows = showHidden ? displayedItems : fitting;
  const open = (next: Panel, id = "") => { setPanel(next); setItemId(id); };
  const numbersOn = showNumbers === "on" || plate.mode === "numbers";
  const shortHall = selectedHall?.displayName.split(" / ")[0] ?? "";

  return (
    <main className="site-shell">
      <div className={asking ? "tabletop onboarding" : "tabletop"}>
        <header className="topbar" id="top">
          <a className="brand" href="#top" aria-label="LionLog home">
            <svg width="32" height="32" viewBox="0 0 64 64" aria-hidden="true">
              <path fill="#FFF" d="M12 14h6.4a14 14 0 0 1 27.2 0H52a11 11 0 0 1 11 11v25a11 11 0 0 1-11 11H12A11 11 0 0 1 1 50V25a11 11 0 0 1 11-11Z"/>
              <circle cx="32" cy="12" r="3.5" fill="#1E407C"/>
              <path fill="#1E407C" d="M9 24h12v4l-3 1v18h6l2-5h4l-1 10H9v-4l3-1V29l-3-1Z M34 24h12v4l-3 1v18h6l2-5h4l-1 10H34v-4l3-1V29l-3-1Z"/>
            </svg>
            LionLog
          </a>
          {plate.rules.answered && <button className="rules-button" aria-haspopup="dialog" aria-label={"Food rules" + (plate.rules.avoid.length ? ": " + rulesSummary(plate.rules.avoid) : "")} onClick={() => open("rules")}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 4h14M4 8h8M6.5 12h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            {rulesSummary(plate.rules.avoid)}</button>}
        </header>

        <fieldset className="halls" disabled={contextLoading}>
          <legend className="sr-only">Dining hall</legend>
          {halls.map(hall => {
            const [name, building] = hall.displayName.split(" / ");
            return <label key={hall.id} title={building}>
              <input type="radio" name="hall" value={hall.id} checked={activated && hall.id === hallId} onChange={() => chooseHall(hall.id)} />
              <span>{name}</span>
            </label>;
          })}
        </fieldset>

        <details className="builder-card">
          <summary className="context-summary">
            <h1 id="menu-heading">{periodName} at {shortHall}</h1>
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true"><path d="m1 1 7 7 7-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <small>{activated && serviceDate === today ? "Today" : day}{scope !== "all" && selected.length > 0 && ", " + (selected.length === 1 ? plainStation(stationLabel(selected[0])) : selected.length + " stations")}</small>
          </summary>
          <div className="context-panel">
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
                <span>Meal</span>
                <select value={periodId} disabled={contextLoading} onChange={event => choosePeriod(event.target.value)}>
                  {periods.map((period) => (
                    <option value={period.id} key={period.id}>{period.displayName}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Day</span>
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
                        <span>{plainStation(stationLabel(name))}</span>
                        <small>{count} {count === 1 ? "food" : "foods"}</small>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </details>
          </div>
        </details>

        {!isSample && activated && <div className="meal-nav">
          {meals.length > 1 && <nav aria-label={"Meals at " + shortHall + " " + day}>
            {meals.map(p => <button type="button" key={p.id} aria-current={p.id === periodId ? "true" : undefined}
              disabled={contextLoading} onClick={() => choosePeriod(p.id)}>{p.displayName}</button>)}
          </nav>}
          <a href={hours} target="_blank" rel="noreferrer" aria-label={shortHall + " hours at Penn State (new tab)"}>
            Hours <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9" stroke="currentColor" strokeWidth="2"/></svg>
          </a>
        </div>}
        <div className={asking || !hasMenu ? "stage is-asking" : "stage"}>
          <PlateArt picks={asking || !ready ? [] : plate.picks} plateKey={revision + JSON.stringify(plate.portions)} onPick={pickup ? undefined : id => open("item", id)} />
        </div>
      </div>

      <div className="board">
        <div role="status" className="sr-only">
          {activated && (isLoading ? "Checking the menu" : periodName + " at " + shortHall + (unavailable ? " unavailable" : empty ? ", no items listed" : ", " + displayMenu.source.label))}
        </div>
        {!isSample && ready && !unavailable && (saved || displayMenu.source.completeness === "partial") &&
          <div className="menu-status">
            <div>{saved && <strong>{displayMenu.source.mode === "cached" ? "Saved menu" : "Out of date"} · {formatAge(displayMenu.source.retrievedAt!)} </strong>}
              {displayMenu.source.completeness === "partial" && <span>Partial menu · {displayMenu.source.omittedObservationCount} omitted</span>}
            </div>
            <button onClick={retryMenu} disabled={isLoading}>{isLoading ? "Checking…" : "Refresh menu"}</button>
          </div>}
        {scopeError && <p role="alert" className="caution">This phone isn’t saving your stations. <button onClick={retryScope}>Try again</button></p>}
        {!!missing.length && !!venues.length && <p className="caution">Not here today: {missing.map(name => plainStation(stationLabel(name))).join(", ")}. {selected.length ? "Using your other stations." : "Pick another station above."}</p>}
        {resume && <p className="caution">You started {periods.find(p => p.id === resume)?.displayName.toLowerCase()} earlier. <button onClick={() => choosePeriod(resume)}>Open {resume}</button>
          <button onClick={() => { setOverridePeriod(defaultPeriod(hallTimeZone)); setResume(undefined); }}>Stay here</button></p>}

        {asking ? (
          <section className="ticket question" aria-labelledby="question">
            <h2 id="question">Anything you don’t eat?</h2>
            <RulesForm avoid={plate.rules.avoid} excluded={plate.rules.excluded} first damaged={plate.rules.invalid} save={plate.saveRules} />
          </section>
        ) : hasMenu && contextReady ? (
          <PlateTicket key={revision} plate={plate} pickup={pickup} sample={isSample} period={period}
            stations={pickupNames} stale={displayMenu.source.mode === "stale"} open={open} />
        ) : null}

        <section className="menu-section" data-snapshot-id={displayMenu.source.snapshotId} aria-labelledby={unavailable || (!pickup && hasMenu) ? "foods" : "menu-heading"} aria-busy={isLoading}>
          <p className="section-kicker sr-only">{!contextReady ? "Loading" : isSample ? "Sample demo" : `Source state: ${displayMenu.source.mode}`}</p>
          {!pickup && hasMenu && <h2 id="foods">Everything for {period}</h2>}
          {displayMenu.source.mode !== "unavailable" && displayMenu.source.retrievedAt && !pickup && <p className="updated">
            {isSample ? "Sample foods, not a real menu" : displayMenu.source.mode === "stale" ? "Earlier menu" : "Menu"}{!isSample && <> from {new Date(displayMenu.source.retrievedAt).toLocaleTimeString("en-US",
              { hour: "numeric", minute: "2-digit", timeZone: hallTimeZone })}{displayMenu.source.mode === "cached" && ", saved on this device"}</>}
            {displayMenu.source.completeness === "partial" && `. Partial menu: ${displayMenu.source.omittedObservationCount} unreadable ${displayMenu.source.omittedObservationCount === 1 ? "item" : "items"} left out`}.
          </p>}

          {hasMenu && historical && !plate.rules.answered && <p className="caution">This list isn’t filtered for allergies or diets yet. <button onClick={() => open("rules")}>Set food rules</button></p>}
          {!pickup && hasMenu && (
            <div className="tools">
              <label className="search">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
                </svg>
                <input type="search" placeholder="Search foods" aria-label="Search foods" value={search}
                  onChange={event => setSearch(event.target.value)} />
              </label>
              {numbersOn && <select aria-label="Sort foods" value={sort} onChange={event => setSort(event.target.value as Sort)}>
                <option value="menu">By station</option>
                <option value="protein">Most protein</option>
                <option value="calories">Lowest calories</option>
                <option value="density">Most protein per calorie</option>
              </select>}
            </div>
          )}
          {unavailable ? (
            <div className="recovery">
              <h2 id="foods">{serviceDate > today ? "No menu yet" : "Menu unavailable"}</h2>
              <p>We couldn’t load {period} at {shortHall} {day}. {serviceDate > today ? "Check back on the day of your meal." : "The hall may still be open."}</p>
              <div className="recovery-actions">
                <button className="solid" disabled={isLoading} onClick={retryMenu}>{isLoading ? "Checking…" : "Try again"}</button>
                {serviceDate !== today && <button className="today" onClick={() => chooseDate(today, false)}>Back to today</button>}
              </div>
            </div>
          ) : error ? (
            <div className="empty-state" role="alert">{error}</div>
          ) : pickup ? null : displayedItems.length === 0 && (!isLoading || displayMenu.source.mode === "unavailable") ? (
            <div className="empty-state">
              {!activated || !contextReady || isLoading && !unavailable ? "Finding today’s menu." : displayMenu.items.length > 0
                  ? <>No foods match. {search ? <button onClick={() => setSearch("")}>Clear search</button> :
                    <button onClick={() => changeScope("all")}>Show the whole dining hall</button>}</>
                : isSample
                  ? "No sample foods match this context."
                  : displayMenu.source.mode === "live"
                    ? `PSU lists no ${period} items.`
                    : `The saved PSU menu lists no ${period} items.`}
            </div>
          ) : (
            <div className={`menu-list ${isLoading ? "is-loading" : ""}`}>
              {rows.map((item, index) => {
                const name = plainStation(stationNames.get(item.venueId) ?? "Station");
                const heading = effectiveSort === "menu" && rows[index - 1]?.venueId !== item.venueId;
                return <Fragment key={revision + item.id}>
                  {heading && <h3 className="station-title">{name}</h3>}
                  <FoodRow item={item} station={stationNames.get(item.venueId) ?? ""} plate={plate} numbers={numbersOn} />
                </Fragment>;
              })}
              {hiddenCount > 0 && <button className="show-hidden" aria-expanded={showHidden} onClick={() => setRevealed(showHidden ? "" : view)}>
                {showHidden ? `Hide the ${hiddenCount} that don’t fit your food rules` : `${hiddenCount} hidden by your food rules. Show them`}</button>}
            </div>
          )}
          {recovery && <div className="alternatives">
            {elsewhere.length > 0 && <>
              <h3>Also listed for {period} {day}</h3>
              {elsewhere.map(h => <button key={h.id} onClick={() => chooseHall(h.id)}>
                {h.displayName.replace(" / ", " · ")}<span aria-hidden="true">→</span>
              </button>)}
            </>}
            {displayMenu.source.sourceUrl && <a href={displayMenu.source.sourceUrl} target="_blank" rel="noreferrer">Check Penn State’s daily menu ↗</a>}
          </div>}
        </section>

        <footer className="about">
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
            <p>Plates are general suggestions, not medical advice. Everything you choose stays on this device.</p>
          </div>
          <details className="data-mode">
            <summary>Menu source</summary>
            <p>Browse published Penn State menus or try sample foods. LionLog never switches to the demo automatically.</p>
            <div className="mode-options">
              <button type="button" aria-pressed={dataMode === "live"} onClick={() => void chooseDataMode("live")}>PSU snapshots</button>
              <button type="button" aria-pressed={dataMode === "sample"} onClick={() => void chooseDataMode("sample")}>Sample demo</button>
            </div>
          </details>
          <p className="version">v0.6.0</p>
        </footer>
      </div>
      {panel && <PlateSheets plate={plate} panel={panel} itemId={itemId} stations={pickupNames} stale={displayMenu.source.mode === "stale"} open={open} dismiss={() => setPanel(null)} />}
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

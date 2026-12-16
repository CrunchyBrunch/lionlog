import { useMemo, useState, useSyncExternalStore } from "react";
import type { Menu, MenuItem } from "../domain/dining.ts";
import { plateTotals, validPortion, type Goals, type Portions } from "../domain/plate.ts";
import { allowedFood, eligible, isNotice, rankPlates, sameFood, targetError, type MealRequest } from "../domain/recommendation.ts";
import { everydayPlates, inOrder, picksFor, scorePlate, suggestAddition, type Mood } from "../domain/everyday-plate.ts";
import { guide, hasDishRole, plainName, plausible, usualAmounts } from "../domain/food-guide.ts";
import type { Avoid } from "../domain/food-rules.ts";
import { stationLabel } from "../domain/stations.ts";
import { plateKey, readPreference, restoreDraft, restoreFilters, restoreGoals, restoreMode, savePreference, serializeDraft, type Draft } from "./plate-storage.ts";

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

export function usePreference(key: string) {
  const stored = useSyncExternalStore(subscribe, () => readPreference(key), () => null);
  const [fallback, setFallback] = useState<Record<string, string | null>>({});
  function save(value: string | null) {
    if (savePreference(key, value)) {
      window.dispatchEvent(new Event("storage"));
      setFallback(previous => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
    } else {
      setFallback(previous => ({ ...previous, [key]: value }));
    }
  }
  return [key in fallback ? fallback[key] : stored, save, key in fallback, () => save(fallback[key])] as const;
}


type Mode = Mood | "numbers";

function plan(request: MealRequest, mode: Mode) {
  return mode === "numbers" ? rankPlates(request) : everydayPlates({ ...request, goals: {} }, mode);
}

export function usePlate(menu: Menu, sample: boolean, stations: ReadonlyMap<string, string>, historical: boolean) {
  const [undo, setUndo] = useState<{ key: string; draft: Draft } | null>(null);
  const [status, setStatus] = useState({ key: "", message: "" });
  const source = sample ? "sample" : "live";
  const key = plateKey(menu);
  const { hallId, mealPeriodId } = menu.query;
  const contextKey = source + ".draft." + hallId + "." + mealPeriodId;
  const [saved, setSaved, draftError, retryDraft] = usePreference(contextKey);
  const [legacy] = usePreference(source + ".plate");
  const [targets, setTargets, goalError, retryGoals] = usePreference(source + ".goals." + mealPeriodId);
  const [filters, setFilters, filterError, retryFilters] = usePreference(source + ".filters");
  const [storedMode, setMode, modeError, retryMode] = usePreference(source + ".mode");
  const { targetsSet, mode, goals, request, draft, changed, suggestions, rules } = useMemo(() => {
    const targetsSet = restoreGoals(targets);
    const mode = restoreMode(storedMode, targetsSet);
    const goals = mode === "numbers" ? targetsSet : {};
    const rules = restoreFilters(filters);
    const stored = restoreDraft(saved ?? legacy, menu);
    const request: MealRequest = { menu, stations, goals, avoid: rules.avoid, excluded: rules.excluded, locks: stored?.locks ?? {} };
    const paused = historical || !rules.answered;
    // A prior unedited alternative may no longer be eligible after switching stations or food rules.
    const draft = stored && (stored.edited || stored.pickup || Object.keys(stored.locks).length ||
      (!paused && Object.keys(stored.portions).length > 0 && menu.items.every(item => !stored.portions[item.id] || eligible(item, request)))) ? stored : null;
    return { targetsSet, mode, goals, request, draft, rules, changed: !!saved && !stored, suggestions: paused ? [] : plan(request, mode) };
  }, [targets, storedMode, filters, saved, legacy, menu, stations, historical]);

  const current: Draft = draft ?? { portions: suggestions[0] ?? {}, locks: {}, pickup: false, edited: false };
  const { portions, locks, pickup } = current;
  const picks = inOrder(picksFor(menu.items, portions, stations));
  const lines = picks.map(p => p.item);
  const totals = plateTotals(lines, portions);
  const mismatch = lines.filter(item => !allowedFood(item, request));
  const index = suggestions.findIndex(option => Object.keys(option).length === lines.length &&
    lines.every(item => option[item.id] === portions[item.id]));
  const alternate = suggestions.length && (index === -1 || suggestions.length > 1)
    ? suggestions[(index + 1) % suggestions.length] : null;
  const addition = useMemo(() => historical || !rules.answered ? null
    : suggestAddition(request, inOrder(picksFor(menu.items, portions, stations))), [historical, rules, request, menu, portions, stations]);

  function write(next: Draft, message: string, remember = true) {
    setUndo(remember ? { key, draft: current } : null);
    setSaved(serializeDraft(saved ?? legacy, key, next));
    setStatus({ key, message });
  }
  function change(item: MenuItem, amount: number) {
    if (amount !== 0 && (locks[item.id] || isNotice(item.food.name) || !allowedFood(item, request))) return;
    const next = { ...portions }, kept = { ...locks };
    if (amount === 0) {
      delete next[item.id];
      delete kept[item.id];
    }
    else {
      if (!validPortion(item, amount)) return;
      next[item.id] = amount;
    }
    const name = plainName(item.food.name);
    write({ portions: next, locks: kept, pickup: false, edited: true },
      amount === 0 ? "Removed " + name : portions[item.id] ? "Changed " + name : "Added " + name);
  }
  function lock(item: MenuItem) {
    const next = { ...locks };
    if (next[item.id]) delete next[item.id];
    else next[item.id] = portions[item.id];
    write({ ...current, locks: next, edited: true }, (next[item.id] ? "Keeping " : "No longer keeping ") + plainName(item.food.name));
  }
  function rebuild(nextMode: Mode, nextGoals: Goals, message: string) {
    const [next] = plan({ ...request, goals: nextMode === "numbers" ? nextGoals : {} }, nextMode);
    if (next) write({ portions: next, locks, pickup: false, edited: Object.keys(locks).length > 0 }, message);
  }
  function chooseMode(next: Mode) {
    setMode(next === "numbers" ? null : next);
    // The caller asks before replacing a plate someone built.
    if (!(current.edited && lines.length)) rebuild(next, targetsSet, "New plate");
  }
  function saveGoals(values: Goals) {
    setUndo(null);
    setTargets(Object.keys(values).length ? JSON.stringify(values) : null);
    setMode(Object.keys(values).length ? null : "balanced");
    // Hand-made plates stay. A suggestion follows the new numbers.
    if (!current.edited) rebuild(Object.keys(values).length ? "numbers" : "balanced", values, "New plate");
    else setStatus({ key, message: "Numbers saved. Your foods stayed." });
  }
  function saveRules(avoid: readonly Avoid[], excluded: readonly string[]) {
    // Undo must never bring back a food that the new rules hide.
    setUndo(null);
    setFilters(JSON.stringify({ avoid, excluded }));
    setStatus({ key, message: "Food rules saved" });
  }
  const family = (item: MenuItem) => {
    const { part } = guide(item, stationLabel(stations.get(item.venueId) ?? ""));
    return part === "protein" || part === "meal" ? "center" : part === "fruit" || part === "veg" ? "plants" : part;
  };
  function swaps(item: MenuItem) {
    if (historical || !rules.answered || locks[item.id] || lines.some(other => other !== item && !eligible(other, request))) return [];
    const wanted = family(item);
    const ranked = menu.items.filter(other => eligible(other, request) && plausible(other) && !portions[other.id]
      && hasDishRole(other, stationLabel(stations.get(other.venueId)!))
      && family(other) === wanted && other.food.name !== item.food.name && !lines.some(line => line !== item && sameFood(line, other)))
      .map(other => {
        const look = guide(other, stationLabel(stations.get(other.venueId)!));
        const amount = usualAmounts(other, look.part, look.look)[0];
        const next = Object.fromEntries(Object.entries(portions).map(([id, n]) =>
          id === item.id ? [other.id, amount] : [id, n]));
        const totals = plateTotals(menu.items, next);
        const score = mode === "numbers" ? targetError(Object.fromEntries(totals.map(t => [t.key, t.value])), goals)
          : scorePlate(picksFor(menu.items, next, stations), mode, mealPeriodId === "breakfast", request.avoid);
        return { other, amount, totals, next, score, look: look.look };
      }).sort((a, b) => a.score - b.score);
    // One counter can list eight versions of a sandwich. Show different kinds of food first.
    const seen = new Map<string, number>();
    return ranked.map(swap => {
      const earlier = seen.get(swap.look) ?? 0;
      seen.set(swap.look, earlier + 1);
      return { ...swap, place: swap.score + earlier * 0.15 };
    }).sort((a, b) => a.place - b.place);
  }
  return {
    menu, request, key, historical, lines, picks, portions, totals, goals, targetsSet, mode, rules, locks, pickup, alternate, changed, addition,
    notice: status.key === key ? status.message : "",
    edited: current.edited, mismatch, lock, change, saveGoals, saveRules, chooseMode, swaps,
    storageError: draftError || goalError || filterError || modeError,
    retry: () => { if (draftError) retryDraft(); if (goalError) retryGoals(); if (filterError) retryFilters(); if (modeError) retryMode(); },
    replace: (next: Portions, message: string, edited: boolean) => write({ portions: next, locks, pickup: false, edited: edited || !!Object.keys(locks).length }, message),
    confirm: () => write({ ...current, pickup: !pickup }, pickup ? "Editing plate" : "Your list is ready", false),
    undo: undo && undo.key === key ? () => write(undo.draft, "Plate restored", false) : null,
    clear: () => write({ portions: {}, locks: {}, pickup: false, edited: true }, "Plate cleared"),
  };
}

export type Plate = ReturnType<typeof usePlate>;

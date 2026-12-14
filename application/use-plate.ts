import { useMemo, useState, useSyncExternalStore } from "react";
import type { Menu, MenuItem } from "../domain/dining.ts";
import { plateTotals, validPortion, type Goals, type Portions } from "../domain/plate.ts";
import { allowedFood, eligible, isNotice, rankPlates, role, sameFood, targetError } from "../domain/recommendation.ts";
import { plateKey, readPreference, restoreDraft, restoreFilters, restoreGoals, savePreference, serializeDraft, type Draft } from "./plate-storage.ts";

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
  const { goals, request, draft, changed, suggestions } = useMemo(() => {
    const goals = restoreGoals(targets);
    const rules = restoreFilters(filters);
    const stored = restoreDraft(saved ?? legacy, menu);
    const request = { menu, stations, goals, ...rules, locks: stored?.locks ?? {} };
    // A prior unedited alternative may no longer be eligible after switching stations.
    const draft = stored && (stored.edited || stored.pickup || Object.keys(stored.locks).length ||
      (!historical && !rules.invalid && Object.keys(stored.portions).length > 0 && menu.items.every(item => !stored.portions[item.id] || eligible(item, request)))) ? stored : null;
    const suggestions = historical || rules.invalid ? [] : rankPlates(request);
    return { goals, request, draft, changed: !!saved && !stored, suggestions };
  }, [targets, filters, saved, legacy, menu, stations, historical]);

  const current: Draft = draft ?? { portions: suggestions[0] ?? {}, locks: {}, pickup: false, edited: false };
  const { portions, locks, pickup } = current;
  const byId = new Map(menu.items.map(item => [item.id, item]));
  const lines = Object.keys(portions).map(id => byId.get(id)!);
  const totals = plateTotals(lines, portions);
  const mismatch = lines.filter(item => !allowedFood(item, request));
  const lockedConflict = lines.some(item => locks[item.id] && !eligible(item, request));
  const index = suggestions.findIndex(option => Object.keys(option).length === lines.length &&
    lines.every(item => option[item.id] === portions[item.id]));
  const alternate = suggestions.length && (index === -1 || suggestions.length > 1)
    ? suggestions[(index + 1) % suggestions.length] : null;
  function write(next: Draft, message: string, remember = true) {
    setUndo(remember ? { key, draft: current } : null);
    setSaved(serializeDraft(saved ?? legacy, key, next));
    setStatus({ key, message });
  }
  function change(item: MenuItem, amount: number) {
    if (locks[item.id] || (amount !== 0 && isNotice(item.food.name))) return;
    const next = { ...portions };
    if (amount === 0) delete next[item.id];
    else {
      if (!validPortion(item, amount)) return;
      next[item.id] = amount;
    }
    write({ portions: next, locks, pickup: false, edited: true },
      amount === 0 ? "Removed " + item.food.name : item.food.name + " × " + amount);
  }
  function lock(item: MenuItem) {
    const next = { ...locks };
    if (next[item.id]) delete next[item.id];
    else next[item.id] = portions[item.id];
    write({ ...current, locks: next, edited: true }, (next[item.id] ? "Locked " : "Unlocked ") + item.food.name);
  }
  function saveGoals(values: Goals, diet: string, excluded: string[]) {
    // Freeze even an untouched suggestion before changing the comparison.
    if (lines.length && !current.edited) write({ ...current, edited: true }, "Targets updated. Foods kept.", false);
    if (!lines.length && draft && Object.keys(values).length) write({ ...current, edited: false }, "Targets updated", false);
    setTargets(JSON.stringify(values));
    setFilters(JSON.stringify({ diet, excluded }));
  }
  function swaps(item: MenuItem) {
    if (historical || request.invalid || locks[item.id] || lines.some(other => other !== item && !eligible(other, request))) return [];
    return menu.items.filter(other => eligible(other, request) && !portions[other.id]
      && role(other) !== "other" && role(other) === role(item) && other.food.name !== item.food.name && !lines.some(line => line !== item && sameFood(line, other)))
      .map(other => {
        const next = Object.fromEntries(Object.entries(portions).map(([id, n]) =>
          id === item.id ? [other.id, 1] : [id, n]));
        const totals = plateTotals(menu.items, next);
        const score = targetError(Object.fromEntries(totals.map(t => [t.key, t.value])), goals);
        return { other, totals, next, score };
      }).sort((a, b) => a.score - b.score);
  }
  return {
    menu, request, key, historical, lines, portions, totals, goals, locks, pickup, alternate, changed,
    notice: status.key === key ? status.message : "",
    edited: current.edited, mismatch, lockedConflict, lock, change, saveGoals, swaps,
    storageError: draftError || goalError || filterError,
    retry: () => { if (draftError) retryDraft(); if (goalError) retryGoals(); if (filterError) retryFilters(); },
    replace: (next: Portions, message: string, edited: boolean) => write({ portions: next, locks, pickup: false, edited: edited || !!Object.keys(locks).length }, message),
    confirm: () => write({ ...current, pickup: !pickup, edited: true }, pickup ? "Editing plate" : "Pickup list ready", false),
    undo: undo && undo.key === key ? () => write(undo.draft, "Plate restored", false) : null,
    clear: () => write({ portions: {}, locks: {}, pickup: false, edited: true }, "Plate cleared"),
  };
}

export type Plate = ReturnType<typeof usePlate>;

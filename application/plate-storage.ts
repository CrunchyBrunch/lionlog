import type { MealPeriod, Menu } from "../domain/dining.ts";
import { macros, validPortion, type Goals, type Portions } from "../domain/plate.ts";

export function defaultPeriod(zone: string, now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "2-digit" }).format(now));
  return hour < 11 ? "breakfast" : hour < 16 ? "lunch" : "dinner";
}

export function resumePeriod(raw: string | null, day: string, hall: string, periods: readonly MealPeriod[]) {
  try {
    const [mode, date, hallId, meal] = JSON.parse(JSON.parse(raw ?? "{}").key);
    return mode === "live" && date === day && hallId === hall ? periods.find(p => p.id === meal)?.id : undefined;
  } catch { return undefined; }
}

export function readPreference(key: string): string | null {
  try { return localStorage.getItem("lionlog.v4." + key); }
  catch { return null; }
}

export function savePreference(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem("lionlog.v4." + key);
    else localStorage.setItem("lionlog.v4." + key, value);
    return true;
  } catch { return false; }
}

export function restoreGoals(raw: string | null): Goals {
  const goals: Goals = {};
  try {
    const saved = JSON.parse(raw ?? "{}");
    for (const key of macros) {
      const value = saved?.[key];
      if (Number.isFinite(value) && (value > 0 || (value === 0 && key !== "calories")) && value <= 99999) goals[key] = value;
    }
  } catch { return {}; }
  return goals;
}

export function plateKey(menu: Menu) {
  const { hallId, mealPeriodId, serviceDate } = menu.query;
  return JSON.stringify([menu.source.mode === "sample" ? "sample" : "live",
    serviceDate, hallId, mealPeriodId, menu.source.snapshotId ?? menu.source.retrievedAt]);
}

// Rehydrate only from the validated menu. Never accept stored food or nutrition data.
export function restorePlate(raw: string | null, menu: Menu): Portions {
  if (!raw || menu.source.mode === "unavailable") return {};
  try {
    const saved = JSON.parse(raw);
    if (saved.key !== plateKey(menu) || !saved.portions) return {};
    return Object.fromEntries(menu.items.flatMap(item => {
      const amount = saved.portions[item.id];
      return validPortion(item, amount) ? [[item.id, amount]] : [];
    }));
  } catch { return {}; }
}

export type Draft = { portions: Portions; locks: Portions; pickup: boolean; edited: boolean };

export function restoreDraft(raw: string | null, menu: Menu): Draft | null {
  try {
    const stored = JSON.parse(raw ?? "null");
    const value = stored?.key === plateKey(menu) ? stored : stored?.previous;
    if (!value || value.key !== plateKey(menu) || menu.source.mode === "unavailable"
      || !value.portions || typeof value.portions !== "object" || Array.isArray(value.portions)) return null;
    const validated = restorePlate(JSON.stringify(value), menu);
    const portions = Object.fromEntries(Object.keys(value.portions).filter(id => Object.hasOwn(validated, id)).map(id => [id, validated[id]]));
    if (Object.keys(portions).length !== Object.keys(value.portions).length) return null;
    const locks = Object.fromEntries(Object.entries(portions).filter(([id, n]) => value.locks?.[id] === n));
    return { portions, locks, pickup: value.pickup === true && Object.keys(portions).length > 0, edited: value.edited !== false };
  } catch { return null; }
}

export function restoreFilters(raw: string | null) {
  if (!raw) return { diet: "any" as const, excluded: [] as string[], invalid: false };
  try {
    const { diet, excluded } = JSON.parse(raw);
    if ((diet === "any" || diet === "meatless" || diet === "vegan") &&
      Array.isArray(excluded) && excluded.every(n => typeof n === "string")) {
      return { diet: diet as "any" | "meatless" | "vegan", excluded: excluded as string[], invalid: false };
    }
  } catch { /* Require a review before generating with damaged exclusions. */ }
  return { diet: "any" as const, excluded: [] as string[], invalid: true };
}

// Retain a previous revision for a validated rollback. Only identifiers and
// quantities are copied. Never reconstruct a food from a stored draft.
export function serializeDraft(saved: string | null, key: string, draft: Draft) {
  let previous;
  try {
    const current = JSON.parse(saved ?? "null");
    const other = current?.key === key ? current.previous : current;
    if (typeof other?.key === "string" && other.key !== key) {
      previous = { key: other.key, portions: other.portions, locks: other.locks,
        pickup: other.pickup, edited: other.edited };
    }
  } catch { /* Invalid storage is replaced by the next deliberate edit. */ }
  return JSON.stringify({ key, ...draft, previous });
}

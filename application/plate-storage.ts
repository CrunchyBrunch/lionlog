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
      if (Number.isFinite(value) && value > 0 && value <= 99999) goals[key] = value;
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

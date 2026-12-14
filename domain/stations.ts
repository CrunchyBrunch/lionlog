import type { DiningVenue } from "./dining.ts";

export type Scope = "all" | readonly string[];

export function stationGroup(venue: DiningVenue) {
  const label = venue.displayName.replace(/\s+\(0\)$/, "");
  // Only these verified headings refer to a single physical pickup point.
  if (venue.hallId === "psu:campus:13" && /^SOUTH SIDE BUFFET (ENTREES|SIDES|BAKERY|DESSERTS)$/i.test(label)) {
    return "South Side Buffet";
  }
  // The suffix is presentation only. Identical labels are not proof of co-location.
  return venue.id + "\n" + label;
}

export function stationLabel(key: string) {
  return key.slice(key.indexOf("\n") + 1);
}

export function resolveStations(venues: readonly DiningVenue[], scope: Scope) {
  const groups = new Map<string, string[]>();
  for (const venue of venues) {
    const name = stationGroup(venue);
    groups.set(name, [...groups.get(name) ?? [], venue.id]);
  }
  const selected = scope === "all" ? [...groups.keys()] : scope.filter(name => groups.has(name));
  const missing = scope === "all" ? [] : scope.filter(name => !groups.has(name));
  const allowed = new Map(selected.flatMap(name => groups.get(name)!.map(id => [id, name] as const)));
  return { groups, selected, missing, allowed };
}

export function readScope(raw: string | null): Scope {
  if (raw === null || raw === "all") return "all";
  try {
    const value = JSON.parse(raw);
    if (Array.isArray(value) && value.every(name => typeof name === "string")) return [...new Set<string>(value)];
  } catch { /* A damaged selection cannot authorize the whole hall. */ }
  return [];
}

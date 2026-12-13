import type { MenuItem } from "./dining.ts";

export const macros = ["calories", "proteinG", "carbsG", "fatG"] as const;
export type Macro = typeof macros[number];
export type Goals = Partial<Record<Macro, number>>;
export type Portions = Record<string, number>;

export function validPortion(item: MenuItem, value: unknown): value is number {
  const serving = item.food.servings[0];
  return typeof value === "number" && Number.isFinite(value)
    && value >= (serving.minimum ?? 0.5) && value <= (serving.maximum ?? 50)
    && Number.isInteger(value / (serving.increment ?? 0.5));
}

export function plateTotals(items: readonly MenuItem[], portions: Portions) {
  const lines = items.filter(item => validPortion(item, portions[item.id]));
  return macros.map(key => {
    let subtotal = 0;
    let missing = 0;
    for (const item of lines) {
      const amount = item.food.servings[0].nutrition[key];
      if (amount === null) missing++;
      else subtotal += amount * portions[item.id];
    }
    return { key, value: Math.round(subtotal * 100) / 100, missing };
  });
}

export type Sort = "menu" | "protein" | "calories" | "density";

export function findFoods(items: readonly MenuItem[], query: string, sort: Sort) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  const results = items.filter(item => terms.every(term => item.food.name.toLowerCase().includes(term)));
  if (sort === "menu") return results;
  function score(item: MenuItem) {
    const { proteinG, calories } = item.food.servings[0].nutrition;
    if (sort === "calories") return calories === null ? null : -calories;
    if (sort === "protein") return proteinG;
    return proteinG !== null && calories !== null && calories > 0 ? proteinG / calories : null;
  }
  return results.sort((a, b) => {
    const left = score(a), right = score(b);
    if (left === null) return right === null ? 0 : 1;
    return right === null ? -1 : right - left;
  });
}

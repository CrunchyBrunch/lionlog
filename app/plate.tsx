import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Menu, MenuItem } from "../domain/dining.ts";
import { macros, plateTotals, validPortion, type Goals, type Portions, type Macro } from "../domain/plate.ts";
import { plateKey, readPreference, restoreGoals, restorePlate, savePreference } from "../application/plate-storage.ts";

const names = { calories: "Calories", proteinG: "Protein", carbsG: "Carbs", fatG: "Fat" };
const units = (key: Macro) => key === "calories" ? "" : "g";
const additional = {
  saturatedFatG: "Saturated fat", transFatG: "Trans fat", cholesterolMg: "Cholesterol",
  sodiumMg: "Sodium", fiberG: "Fiber", sugarsG: "Sugars", addedSugarsG: "Added sugars",
  vitaminDMcg: "Vitamin D", calciumMg: "Calcium", ironMg: "Iron", potassiumMg: "Potassium",
};

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

function usePreference(key: string) {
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
  return [key in fallback ? fallback[key] : stored, save, key in fallback] as const;
}

export function usePlate(menu: Menu, sample: boolean) {
  const [undo, setUndo] = useState<{ key: string; portions: Portions } | null>(null);
  const [notice, setNotice] = useState("");
  const source = sample ? "sample" : "live";
  const goalKey = source + ".goals." + menu.query.mealPeriodId;
  const draftKey = source + ".plate";
  const key = plateKey(menu);
  const [saved, setSaved, plateError] = usePreference(draftKey);
  const [targets, setTargets, goalError] = usePreference(goalKey);
  const storageError = plateError || goalError;
  const goals = restoreGoals(targets);
  const portions = restorePlate(saved, menu);
  const lines = menu.items.filter(item => portions[item.id]);
  const totals = plateTotals(lines, portions);
  function write(next: Portions, message: string) {
    const raw = Object.keys(next).length ? JSON.stringify({ key, portions: next }) : null;
    setSaved(raw);
    setNotice(message);
  }
  function change(item: MenuItem, amount: number) {
    const next = { ...portions };
    if (amount === 0) {
      setUndo({ key, portions });
      delete next[item.id];
    } else {
      if (!validPortion(item, amount)) return;
      setUndo(null);
      next[item.id] = amount;
    }
    write(next, amount === 0 ? "Removed " + item.food.name : item.food.name + " × " + amount);
  }
  function confirmSwitch() {
    return !lines.length || window.confirm("Switch menus? Your plate stays here until you start another plate in this mode.");
  }
  function saveGoals(values: Goals) {
    setTargets(JSON.stringify(values));
  }
  return { lines, portions, totals, goals, notice, storageError, change, confirmSwitch, saveGoals,
    undo: undo && undo.key === key ? () => { write(undo.portions, "Plate restored"); setUndo(null); } : null,
    clear: () => { setUndo({ key, portions }); write({}, "Plate cleared"); } };
}

type Plate = ReturnType<typeof usePlate>;

function Sheet({ title, children, dismiss }: { title: string; children: ReactNode; dismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="sheet-title" onCancel={dismiss}>
      <div className="sheet-head">
        <h2 id="sheet-title">{title}</h2>
        <button className="close" aria-label="Close" onClick={dismiss}>×</button>
      </div>
      {children}
    </dialog>
  );
}

function MacroStrip({ plate }: { plate: Plate }) {
  return (
    <>
      <dl className="macro-grid" aria-live="polite">
        {plate.totals.map(({ key, value, missing }) => {
          const target = plate.goals[key];
          const gap = target === undefined ? null : Math.round((target - value) * 100) / 100;
          return (
            <div key={key}>
              <dt>{names[key]}</dt>
              <dd>
                <strong>{missing ? "—" : value + units(key)}</strong>
                {target !== undefined && <span> / {target}{units(key)}</span>}
                {missing > 0 ? <small>Incomplete</small> : gap !== null && (
                  <>
                    <progress aria-label={names[key]} value={Math.min(value, target!)} max={target} />
                    <small>{gap === 0 ? "On target" : Math.abs(gap) + units(key) + (gap > 0 ? " left" : " over")}</small>
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {plate.totals.some(t => t.missing > 0) && <p className="caution">Some foods lack nutrition data. A dash means the total is unknown.</p>}
    </>
  );
}

function GoalEditor({ plate, done }: { plate: Plate; done: () => void }) {
  return (
    <form className="goals" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const values: Goals = {};
      for (const key of macros) {
        if (data.get(key)) values[key] = Number(data.get(key));
      }
      plate.saveGoals(values);
      done();
    }}>
      <p>Set your own targets for this meal period. Leave a field blank to skip it.</p>
      {macros.map(key => (
        <label key={key}>{names[key]} {units(key) ? "(g)" : "(kcal)"}
          <input type="number" inputMode="decimal" min="0.1" step="0.1" max="99999" placeholder="Optional"
            name={key} defaultValue={plate.goals[key]} />
        </label>
      ))}
      <div className="sheet-actions">
        <button type="button" onClick={done}>Cancel</button>
        <button className="primary" type="submit">Save targets</button>
      </div>
    </form>
  );
}

export function PlateTray({ plate, context, sample, stale }: {
  plate: Plate; context: string; sample: boolean; stale: boolean;
}) {
  const [panel, setPanel] = useState<"plate" | "goals" | null>(null);
  const count = plate.lines.length;
  const [cal, protein] = plate.totals;
  const dismiss = () => setPanel(null);
  return (
    <>
      <div className="tray">
        <button className="tray-button" aria-haspopup="dialog" onClick={() => setPanel("plate")}>
          <span className="tray-name">{sample ? "Sample plate" : "My plate"} <b>{count}</b></span>
          <span>{count ? (cal.missing ? "—" : cal.value) + " cal · " + (protein.missing ? "—" : protein.value) + "g protein"
            : Object.keys(plate.goals).length ? "View targets" : "Set targets"}</span>
          <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true"><path d="M1 9 8 2l7 7" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        </button>
        <span className="sr-only" role="status">{plate.notice}</span>
      </div>
      {panel && <Sheet title={panel === "goals" ? "Meal targets" : sample ? "Sample plate" : "My plate"} dismiss={dismiss}>
        <p className="sheet-context">{context}</p>
        {stale && <p className="caution">Saved menu · availability may have changed.</p>}
        {plate.storageError && <p role="alert">Device storage unavailable. Changes may be lost when you leave.</p>}
        {panel === "goals" ? <GoalEditor plate={plate} done={() => setPanel("plate")} /> : (
          <>
            <MacroStrip plate={plate} />
            <div className="plate-actions">
              <button onClick={() => setPanel("goals")}>{Object.keys(plate.goals).length ? "Edit targets" : "Set targets"}</button>
              {count > 0 && <button onClick={plate.clear}>Clear plate</button>}
            </div>
            {plate.undo && <div className="undo" role="status">{plate.notice}<button onClick={plate.undo}>Undo</button></div>}
            {!count && <p className="empty-state">Tap + beside a food to add one serving.</p>}
            {plate.lines.map(item => {
              const serving = item.food.servings[0];
              const n = plate.portions[item.id];
              const step = serving.increment ?? 0.5;
              return (
                <div className="plate-line" key={item.id}>
                  <div><h3>{item.food.name}</h3><p>{n} × {serving.displayLabel}</p></div>
                  <div className="stepper">
                    <button aria-label={"Decrease " + item.food.name} disabled={!validPortion(item, n - step)}
                      onClick={() => plate.change(item, n - step)}>−</button>
                    <strong>{n}</strong>
                    <button aria-label={"Increase " + item.food.name} disabled={!validPortion(item, n + step)}
                      onClick={() => plate.change(item, n + step)}>+</button>
                  </div>
                  <button className="remove" aria-label={"Remove " + item.food.name} onClick={() => plate.change(item, 0)}>Remove</button>
                </div>
              );
            })}
            <p className="fine">Portions are estimates based on the listed serving. Your plate and targets stay on this device.</p>
            <button className="primary" onClick={dismiss}>Back to menu</button>
          </>
        )}
      </Sheet>}
    </>
  );
}

export function FoodRow({ item, station, plate }: { item: MenuItem; station?: string; plate: Plate }) {
  const [open, setOpen] = useState(false);
  const { food } = item;
  const serving = food.servings[0];
  const { nutrition } = serving;
  const amount = plate.portions[item.id] ?? 0;
  const canAdd = validPortion(item, amount + 1);
  const add = () => { plate.change(item, amount + 1); setOpen(false); };
  const action = amount ? "Add another serving of " : "Add ";
  return (
    <article className="food-row">
      <div className="food-copy">
        <h3><button aria-haspopup="dialog" onClick={() => setOpen(true)}>{food.name}</button></h3>
        <p>{serving.displayLabel} · {station ?? "Station/category"}</p>
      </div>
      <div className="nutrition"><strong>{nutrition.proteinG === null ? "—" : nutrition.proteinG + "g"}</strong><span>protein</span></div>
      <div className="nutrition calories"><strong>{nutrition.calories ?? "—"}</strong><span>cal</span></div>
      <button className={amount ? "add chosen" : "add"} disabled={!canAdd} aria-label={action + food.name + (amount ? ", " + amount + " on plate" : "")}
        onClick={add}><span>{amount ? amount + "×" : "+"}</span></button>
      {open && <Sheet title={food.name} dismiss={() => setOpen(false)}>
        <p className="sheet-context">Per serving · {serving.displayLabel}</p>
        <dl className="macro-grid">{macros.map(key => (
          <div key={key}><dt>{names[key]}</dt><dd><strong>{nutrition[key] === null ? "—" : nutrition[key] + units(key)}</strong></dd></div>
        ))}</dl>
        <div className="detail-copy">
          {!!food.dietaryTraits?.length && <p>{food.dietaryTraits.join(" · ")}</p>}
          <p><strong>Allergens</strong> {food.allergens?.join(", ") || "No information listed"}</p>
          <p><strong>Ingredients</strong> {food.ingredients ?? "Unavailable"}</p>
          {nutrition.additional && <details>
            <summary>More nutrition</summary>
            {Object.entries(nutrition.additional).map(([key, value]) => (
              <p key={key}>{additional[key as keyof typeof additional]} {value === null ? "—" : value + (key.endsWith("Mcg") ? " mcg" : key.endsWith("Mg") ? " mg" : " g")}</p>
            ))}
          </details>}
          {food.sourceUrl && <a href={food.sourceUrl} target="_blank" rel="noreferrer">View PSU nutrition label ↗</a>}
        </div>
        <button className="primary" disabled={!canAdd} onClick={add}>{canAdd ? "Add one serving" : "Serving limit reached"}</button>
      </Sheet>}
    </article>
  );
}

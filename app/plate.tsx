import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MenuItem } from "../domain/dining.ts";
import { macros, plateTotals, validPortion, type Goals, type Macro } from "../domain/plate.ts";
import type { Plate } from "../application/use-plate.ts";
import { stationLabel } from "../domain/stations.ts";
import { isNotice } from "../domain/recommendation.ts";

const names = { calories: "Calories", proteinG: "Protein", carbsG: "Carbs", fatG: "Fat" };
const units = (key: Macro) => key === "calories" ? "" : "g";
const additional = {
  saturatedFatG: "Saturated fat", transFatG: "Trans fat", cholesterolMg: "Cholesterol",
  sodiumMg: "Sodium", fiberG: "Fiber", sugarsG: "Sugars", addedSugarsG: "Added sugars",
  vitaminDMcg: "Vitamin D", calciumMg: "Calcium", ironMg: "Iron", potassiumMg: "Potassium",
};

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
                    {target! > 0 && <progress aria-label={names[key]} value={Math.min(value, target!)} max={target} />}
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
  const [error, setError] = useState("");
  const [excluded, setExcluded] = useState(plate.request.excluded);
  return (
    <form className="goals" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const values: Goals = {};
      for (const key of macros) {
        if (data.get(key)) values[key] = Number(data.get(key));
      }
      if (values.calories === 0) {
        setError("Calories must be above zero. Leave blank to skip calories.");
        return;
      }
      if (Object.values(values).includes(0) && !window.confirm("Aim for zero grams in the fields marked 0? Leave blank to skip a target.")) return;
      plate.saveGoals(values, String(data.get("diet")), excluded);
      done();
    }}>
      <p>Set your own targets for this meal period. Leave a field blank to skip it.</p>
      {macros.map(key => (
        <label key={key}>{names[key]} {units(key) ? "(g)" : "(kcal)"}
          <input type="number" inputMode="decimal" min="0" step="0.1" max="99999" placeholder="Optional"
            name={key} defaultValue={plate.goals[key]} />
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
      <label>Required menu label
        <select name="diet" defaultValue={plate.request.diet}>
          <option value="any">No requirement</option><option value="meatless">Meatless or vegan</option>
          <option value="vegan">Vegan</option>
        </select>
      </label>
      <label>Skip a food
        <select value="" onChange={event => setExcluded([...excluded, event.target.value])}>
          <option value="" disabled>Choose from this menu</option>
          {[...new Set(plate.menu.items.map(item => item.food.name))].filter(name => !isNotice(name) && !excluded.includes(name.toLowerCase()))
            .map(name => <option key={name} value={name.toLowerCase()}>{name}</option>)}
        </select>
      </label>
      {excluded.map(name => <button className="exclude" type="button" key={name}
        onClick={() => setExcluded(excluded.filter(other => other !== name))}>Allow {name} again ×</button>)}
      <p className="fine">Suggestions use these labels and skip exact food names across meals. Check ingredients at the counter. This cannot verify allergy safety.</p>
      <div className="sheet-actions">
        <button type="button" onClick={done}>Cancel</button>
        <button className="primary" type="submit">Save targets</button>
      </div>
    </form>
  );
}

export function PlateTray({ plate, context, sample, stale, stations, categories, period }: {
  plate: Plate; context: string; sample: boolean; stale: boolean; stations: Map<string, string>; categories: Map<string, string>; period: string;
}) {
  const [panel, setPanel] = useState<"plate" | "goals" | "swap" | "item" | "preview" | null>(null);
  const [itemId, setItemId] = useState("");
  const item = plate.lines.find(line => line.id === itemId);
  const count = plate.lines.length;
  const targeted = Object.keys(plate.goals).length > 0;
  const pickup = plate.pickup && !plate.historical && !stale && !plate.mismatch.length && !plate.request.invalid;
  const swaps = panel === "swap" && item ? plate.swaps(item) : [];
  const canConfirm = !plate.historical && !stale && !plate.request.invalid && !plate.mismatch.length;
  const opening = (line: MenuItem) => { setItemId(line.id); setPanel("item"); };
  const groups = new Map<string, MenuItem[]>();
  for (const line of plate.lines) {
    const name = stations.get(line.venueId) ?? "Station";
    groups.set(name, [...groups.get(name) ?? [], line]);
  }
  const showMenu = () => {
    const menu = document.getElementById("foods");
    menu?.focus({ preventScroll: true });
    menu?.scrollIntoView({ block: "start" });
  };
  const confirm = () => {
    plate.confirm();
    document.getElementById("plan")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };
  const [fromTray, setFromTray] = useState(false);
  const editGoals = () => { setFromTray(false); setPanel("goals"); };
  const another = () => {
    if (!plate.alternate) return;
    if (plate.edited && count) setPanel("preview");
    else plate.replace(plate.alternate, "New suggestion", false);
  };
  const [cal, protein] = plate.totals;
  const largeMiss = plate.totals.some(t => {
    const goal = plate.goals[t.key];
    return goal !== undefined && !t.missing && Math.abs(t.value - goal) > goal * 0.2;
  });
  const dismiss = () => setPanel(null);
  return (
    <>
      <section id="plan" tabIndex={-1} aria-label="Meal plan" className="ticket">
        {plate.storageError && <p role="alert" className="caution">Changes only in memory. <button onClick={plate.retry}>Retry saving</button></p>}
        {plate.changed && <p className="caution">Menu changed. Your previous draft is separate. Review this menu before pickup.</p>}
        {plate.request.invalid && <p className="caution">Check and save your food exclusions before planning.</p>}
        {stale && <p className="caution">Saved menu · New suggestions and pickup are paused until fresh data arrives.</p>}
        {plate.mismatch.length > 0 && <p className="caution">Kept from your edits, outside current choices · {plate.mismatch.map(line => line.food.name).join(", ")}. Change your choices or remove these foods before pickup.</p>}
        <div className="ticket-head">
          <h2>{pickup ? "Your pickup list" : !count ? "Plan your " + period : plate.edited ? "Your " + period : "Suggested " + period}</h2>
          {!pickup && count > 0 && <button onClick={editGoals}>{targeted ? "Edit" : "Set"} targets</button>}
        </div>
        {!count ? <>
          <p>{!targeted ? "Start with any target or choose foods from the menu." :
            plate.alternate ? "Your targets are saved. Start a new plate anytime." :
            "No suggestion for these choices. Check stations, food exclusions and posted nutrition."}</p>
          <div className="ticket-actions">
            {plate.alternate && <button className="solid" onClick={another}>Suggest a plate</button>}
            <button className={!targeted ? "solid" : ""} onClick={editGoals}>{targeted ? "Edit" : "Set"} targets</button>
            <button onClick={showMenu}>Browse menu ↓</button>
          </div>
        </> : <>
          {[...groups].map(([name, foods]) => <div key={name}>
            {(pickup || groups.size > 1) && <h3 className="station-title">{stationLabel(name)}</h3>}
            {foods.map(line => {
              const serving = line.food.servings[0], n = plate.portions[line.id];
              return <button className="ticket-line" key={line.id} onClick={() => opening(line)}>
                <Quantity label={serving.displayLabel} amount={n} />
                <span><strong>{line.food.name}</strong><small>
                  {plate.locks[line.id] && "Locked · "}{groups.size === 1 && !pickup && (name === "South Side Buffet" ? categories.get(line.venueId)?.replace(/^SOUTH SIDE BUFFET /i, "").toLowerCase() : stationLabel(name)) + " · "}
                  {serving.nutrition.calories === null ? "—" : Math.round(n * serving.nutrition.calories * 100) / 100} cal
                  {" · "}{serving.nutrition.proteinG === null ? "—" : Math.round(n * serving.nutrition.proteinG * 100) / 100}g protein
                </small></span><span aria-hidden="true">›</span>
              </button>;
            })}
          </div>)}
          <Comparison totals={plate.totals} goals={plate.goals} />
          {largeMiss && !pickup && <p className="caution">This plate misses at least one target by more than 20% or exceeds a zero target. Your targets haven’t changed.</p>}
          {pickup ? <p className="fine">Check availability at the counter. Nothing is logged as eaten.</p> :
            <div className="ticket-actions">
              {targeted && !plate.historical && !stale && (plate.alternate ? <button onClick={another}>Try another</button>
                : <p className="fine">{plate.lockedConflict ? "Review locked foods before trying another." : "No different plate found within your choices."}</p>)}
              <button onClick={showMenu}>+ Add food</button>
              {targeted && <details><summary>Why this plate?</summary>
                <p className="fine">{plate.edited ? "Your edits stay in place. " : ""}We compare {Object.keys(plate.goals).map(key => names[key as Macro].toLowerCase()).join(", ")} above and below your targets, favoring fewer stops and whole servings. This plate has {groups.size} {groups.size === 1 ? "stop" : "stops"}. Locks keep the exact amount. Portions are estimates.</p>
              </details>}
            </div>}
        </>}
        {count > 0 && plate.totals.some(t => t.missing) && <p className="fine">Some posted nutrients are missing. Incomplete totals cannot be compared.</p>}
        {plate.undo && !panel && <div className="undo">{plate.notice}<button onClick={plate.undo}>Undo</button></div>}
      </section>
      <div className="tray"><div className="tray-inner">
        <button className="tray-button" aria-haspopup="dialog" onClick={() => setPanel("plate")}>
          <span className="tray-name">{sample ? "Sample plate" : "My plate"} <b>{count}</b></span>
          <span>{count ? (cal.missing ? "—" : cal.value) + " cal · " + (protein.missing ? "—" : protein.value) + "g protein"
            : Object.keys(plate.goals).length ? "View targets" : "Set targets"}</span>
          <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true"><path d="M1 9 8 2l7 7" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        </button>
        {!!count && (canConfirm || pickup) && <button className="accept" onClick={confirm}>{pickup ? "Edit plate" : "Use this plate"}</button>}
        </div>
        <span className="sr-only" role="status">{plate.notice}</span>
      </div>
      {panel && <Sheet title={panel === "goals" ? "Meal targets" : panel === "swap" ? "Swap food" : panel === "preview" ? "Replace unlocked foods?" : panel === "item" ? "Edit food" : sample ? "Sample plate" : "My plate"} dismiss={dismiss}>
        <p className="sheet-context">{context}</p>
        {stale && <p className="caution">Saved menu · availability may have changed.</p>}
        {plate.storageError && <p role="alert">Device storage unavailable. Changes may be lost when you leave.</p>}
        {panel === "goals" ? <GoalEditor plate={plate} done={() => fromTray ? setPanel("plate") : dismiss()} />
        : panel === "preview" && plate.alternate ? <>
          {plate.menu.items.filter(line => plate.alternate![line.id]).map(line =>
            <p className="fine" key={line.id}>{plate.alternate![line.id]} × {line.food.servings[0].displayLabel} · {line.food.name} · {stationLabel(stations.get(line.venueId) ?? "")}{plate.locks[line.id] && " · Locked"}</p>)}
          <Comparison totals={plateTotals(plate.menu.items, plate.alternate)} goals={plate.goals} />
          <button className="primary" onClick={() => { plate.replace(plate.alternate!, "New suggestion", false); dismiss(); }}>Replace unlocked foods</button>
          <button onClick={dismiss}>Keep my plate</button>
        </> : panel === "swap" && item ? <>
          <p>Replace {item.food.name}. Compare the new plate totals.</p>
          {!swaps.length && <p className="fine">No eligible swap here. Try another station or edit your plate.</p>}
          {swaps.map(({other, totals, next}) => <button key={other.id} className="swap-option"
            onClick={() => { plate.replace(next, "Swapped for " + other.food.name, true); dismiss(); }}>
            {other.food.name} · {other.food.servings[0].displayLabel} · {stationLabel(stations.get(other.venueId) ?? "")}
            <Comparison totals={totals} goals={plate.goals} />
          </button>)}
        </> : (
          <>
            <MacroStrip plate={plate} />
            <div className="plate-actions">
              <button onClick={() => { setFromTray(true); setPanel("goals"); }}>{Object.keys(plate.goals).length ? "Edit targets" : "Set targets"}</button>
              {count > 0 && !Object.keys(plate.locks).length && <button onClick={plate.clear}>Clear plate</button>}
            </div>
            {plate.undo && <div className="undo" role="status">{plate.notice}<button onClick={plate.undo}>Undo</button></div>}
            {!count && <p className="empty-state">Tap + beside a food to add one serving.</p>}
            {(panel === "item" && item ? [item] : plate.lines).map(item => {
              const serving = item.food.servings[0];
              const n = plate.portions[item.id];
              const step = serving.increment ?? 0.5;
              return (
                <div className="plate-line" key={item.id}>
                  <div><h3>{item.food.name}</h3><p>{n} × {serving.displayLabel}</p></div>
                  <button aria-label={(plate.locks[item.id] ? "Unlock " : "Lock ") + item.food.name} aria-pressed={!!plate.locks[item.id]} onClick={() => plate.lock(item)}>{plate.locks[item.id] ? "Unlock" : "Lock"}</button>
                  {!plate.locks[item.id] && <>
                  {!stale && !plate.historical && <button aria-label={"Swap " + item.food.name} onClick={() => { setItemId(item.id); setPanel("swap"); }}>Swap</button>}
                  <div className="stepper">
                    <button aria-label={"Decrease " + item.food.name} disabled={!validPortion(item, n - step)}
                      onClick={() => plate.change(item, n - step)}>−</button>
                    <strong>{n}</strong>
                    <button aria-label={"Increase " + item.food.name} disabled={!validPortion(item, n + step)}
                      onClick={() => plate.change(item, n + step)}>+</button>
                  </div>
                  <button className="remove" aria-label={"Remove " + item.food.name} onClick={() => plate.change(item, 0)}>Remove</button></>}
                </div>
              );
            })}
            <p className="fine">Portions are estimates based on the listed serving. Your plate and targets stay on this device.</p>
            <button className="primary" onClick={dismiss}>Done</button>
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
  const canAdd = !plate.locks[item.id] && validPortion(item, amount + 1);
  const add = () => { plate.change(item, amount + 1); setOpen(false); };
  const action = amount ? "Add another serving of " : "Add ";
  return (
    <article className="food-row">
      <div className="food-copy">
        <h3><button aria-haspopup="dialog" onClick={() => setOpen(true)}>{food.name}</button></h3>
        <p>{serving.displayLabel} · {station ?? "Station/category"}</p>
      </div>
      {isNotice(food.name) ? <span className="information">Menu note</span> : <>
      <div className="nutrition"><strong>{nutrition.proteinG === null ? "—" : nutrition.proteinG + "g"}</strong><span>protein</span></div>
      <div className="nutrition calories"><strong>{nutrition.calories ?? "—"}</strong><span>cal</span></div>
      <button className={amount ? "add chosen" : "add"} disabled={!canAdd} aria-label={action + food.name + (amount ? ", " + amount + " on plate" : "")}
        onClick={add}><span>{amount ? amount + "×" : "+"}</span></button></>}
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
        {!isNotice(food.name) && <button className="primary" disabled={!canAdd} onClick={add}>{canAdd ? "Add one serving" : plate.locks[item.id] ? "Locked on plate" : "Serving limit reached"}</button>}
      </Sheet>}
    </article>
  );
}

function Quantity({ label, amount }: { label: string; amount: number }) {
  // Split for presentation only. Composite and fractional labels stay intact.
  const parts = amount === 1 && /^(\d+) ([a-z]+)$/i.exec(label);
  return <span className="quantity">{parts ? <><b>{parts[1]}</b>{" "}{parts[2]}</>
    : <>{amount !== 1 && <b>{amount} × </b>}{label}</>}</span>;
}

function Comparison({ totals, goals }: { totals: Plate["totals"]; goals: Goals }) {
  const ordered = [...totals].sort((a, b) => Number(goals[b.key] !== undefined) - Number(goals[a.key] !== undefined));
  return <span className="comparison">{ordered.map(({ key, value, missing }) => {
    const target = goals[key];
    const diff = target === undefined ? 0 : Math.round((value - target) * 100) / 100;
    return <span key={key} className={target === undefined ? "extra" : "aim"}>
      {names[key]}{target !== undefined && " / " + target + units(key)}{" "}
      <strong>{missing ? "Incomplete" : value + units(key)}</strong>
      {!missing && target !== undefined && <small>{diff === 0 ? "On target" : Math.abs(diff) + (units(key) || " cal") + (diff > 0 ? " over" : " under")}</small>}
    </span>;
  })}</span>;
}

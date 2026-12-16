import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MenuItem } from "../domain/dining.ts";
import { macros, plateTotals, validPortion, type Goals, type Macro } from "../domain/plate.ts";
import { plateParts, type Mood } from "../domain/everyday-plate.ts";
import { guide, isNotice, plainAmount, plainName, plainStation } from "../domain/food-guide.ts";
import { allergenName, hasAllergy, hasIngredients } from "../domain/food-rules.ts";
import { hiddenReason } from "../domain/recommendation.ts";
import { stationLabel } from "../domain/stations.ts";
import { usePreference, type Plate } from "../application/use-plate.ts";
import { AllergyNote, RulesForm } from "./food-rules.tsx";
import { FoodArt } from "./plate-art.tsx";

const names = { calories: "Calories", proteinG: "Protein", carbsG: "Carbs", fatG: "Fat" };
const units = (key: Macro) => key === "calories" ? "" : "g";
const additional = {
  saturatedFatG: "Saturated fat", transFatG: "Trans fat", cholesterolMg: "Cholesterol",
  sodiumMg: "Sodium", fiberG: "Fiber", sugarsG: "Sugars", addedSugarsG: "Added sugars",
  vitaminDMcg: "Vitamin D", calciumMg: "Calcium", ironMg: "Iron", potassiumMg: "Potassium",
};
const traitNames = {
  vegan: "Vegan", meatless: "Vegetarian", "gluten-friendly": "Gluten friendly", "halal-friendly": "Halal friendly", "contains-pork": "Contains pork",
};

export type Panel = "goals" | "rules" | "swap" | "item" | "preview" | null;

export function Sheet({ title, children, dismiss }: { title: string; children: ReactNode; dismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    // A tap on the dimmed page closes the sheet. Escape and the Close button do the same.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog ref={ref} className="sheet" aria-labelledby="sheet-title" onCancel={dismiss}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="sheet-body">
        <div className="sheet-head">
          <h2 id="sheet-title">{title}</h2>
          <button className="close" aria-label="Close" onClick={dismiss}>×</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function Numbers({ totals, goals }: { totals: Plate["totals"]; goals: Goals }) {
  return (
    <dl className="numbers">{totals.map(({ key, value, missing }) => {
      const target = goals[key];
      const gap = target === undefined ? 0 : Math.round(value - target);
      return (
        <div key={key}>
          <dt>{names[key]}</dt>
          <dd><strong>{missing ? "—" : Math.round(value) + units(key)}</strong>
            {target !== undefined && <small>{missing ? "Some labels missing" : gap === 0 ? "Right on " + target + units(key)
              : Math.abs(gap) + units(key) + (gap > 0 ? " over " : " under ") + target + units(key)}</small>}</dd>
        </div>
      );
    })}</dl>
  );
}

function GoalEditor({ plate, done }: { plate: Plate; done: () => void }) {
  const [error, setError] = useState("");
  return (
    <form className="goals" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const values: Goals = {};
      for (const key of macros) if (data.get(key)) values[key] = Number(data.get(key));
      if (values.calories === 0) {
        setError("Calories must be above zero. Leave it blank to skip calories.");
        return;
      }
      if (Object.values(values).includes(0) && !window.confirm("Aim for zero grams in the boxes marked 0? Leave a box blank to skip it.")) return;
      plate.saveGoals(values);
      done();
    }}>
      <p>For this meal. Fill in only the ones you track.</p>
      {macros.map(key => (
        <label key={key}><span>{names[key]} <small>{units(key) ? "grams" : ""}</small></span>
          <input type="number" inputMode="decimal" min="0" step="0.1" max="99999" name={key} defaultValue={plate.targetsSet[key]} />
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
      <button className="primary" type="submit">Save my numbers</button>
    </form>
  );
}

const modes: readonly (readonly [Mood | "numbers", string])[] = [
  ["balanced", "Balanced"], ["protein", "More protein"], ["light", "Lighter"], ["numbers", "My numbers"],
];

function partsSentence(plate: Plate) {
  const { protein, plants, carbs } = plateParts(plate.picks);
  const fruitOnly = plants && !plate.picks.some(p => p.guide.part === "veg" || p.guide.look === "saladbowl");
  const have = [protein && "protein", plants && (fruitOnly ? "fruit" : "veg"), carbs && "carbs"].filter((word): word is string => !!word);
  const lack = [!plants && "no veg or fruit", !protein && "not much protein", !carbs && "not many carbs"].filter((word): word is string => !!word);
  const list = have.length > 1 ? have.slice(0, -1).join(", ") + " and " + have[have.length - 1] : have[0];
  const said = list ? list[0].toUpperCase() + list.slice(1) : "";
  if (!lack.length) return said + ", all on one plate.";
  const gaps = lack.join(", ");
  return (said ? said + ". " : "") + gaps[0].toUpperCase() + gaps.slice(1) + " here.";
}

export function PlateTicket({ plate, pickup, sample, stale, stations, period, open }: {
  plate: Plate; pickup: boolean; sample: boolean; stale: boolean; stations: ReadonlyMap<string, string>; period: string;
  open: (panel: Panel, itemId?: string) => void;
}) {
  const [showNumbers, setShowNumbers] = usePreference("numbers");
  const [gotRaw, setGot] = usePreference((sample ? "sample" : "live") + ".got");
  const count = plate.lines.length;
  const canConfirm = !plate.historical && !stale && plate.rules.answered && !plate.mismatch.length;
  const numbers = showNumbers === "on" || plate.mode === "numbers";
  const stationOf = (item: MenuItem) => stations.get(item.venueId) ?? "Station";
  const groups = new Map<string, Plate["picks"]>();
  for (const pick of plate.picks) groups.set(stationOf(pick.item), [...groups.get(stationOf(pick.item)) ?? [], pick]);
  const gotKey = plate.key + JSON.stringify(plate.portions);
  const [savedKey, ...gotIds] = (gotRaw ?? "").split("\n");
  const got = savedKey === gotKey ? gotIds : [];
  const done = count > 0 && plate.lines.every(item => got.includes(item.id));
  const tick = (id: string) => setGot([gotKey, ...(got.includes(id) ? got.filter(other => other !== id) : [...got, id])].join("\n"));
  const another = () => {
    if (!plate.alternate) return;
    if (plate.edited && count) open("preview");
    else plate.replace(plate.alternate, "New plate", false);
  };
  const confirm = () => {
    plate.confirm();
    document.getElementById("plan")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };
  const largeMiss = plate.totals.some(t => {
    const goal = plate.goals[t.key];
    return goal !== undefined && !t.missing && Math.abs(t.value - goal) > goal * 0.2;
  });
  const add = plate.addition;

  return (
    <>
      <section id="plan" tabIndex={-1} aria-labelledby="plan-title" className="ticket">
        {plate.storageError && <p role="alert" className="caution">This phone isn’t saving changes right now. <button onClick={plate.retry}>Try again</button></p>}
        {plate.changed && <p className="caution">The menu changed, so this is a new plate.</p>}
        {stale && <p className="caution">This menu is from earlier and may be out of date. New plates are paused until a fresh menu loads.</p>}
        {plate.mismatch.length > 0 && <p className="caution" role="status">{plate.mismatch.map(line => plainName(line.food.name)).join(" and ")} {plate.mismatch.length > 1 ? "don’t" : "doesn’t"} fit your food rules or stations. Swap or remove {plate.mismatch.length > 1 ? "them" : "it"} first.</p>}

        {!count ? <>
          <h2 id="plan-title">{plate.edited ? "Your plate is empty" : "No plate to suggest"}</h2>
          <p className="ticket-note">{plate.edited ? "Add foods from the menu below, or start from a suggestion." : plate.historical ? "This menu is for looking back. Plates are for today."
            : "We couldn’t build a plate from the dishes that fit. Try another hall, change your rules, or add foods from the menu below."}</p>
          {plate.alternate && <button className="solid" onClick={another}>Suggest a plate</button>}
        </> : <>
          <h2 id="plan-title">{pickup ? done ? `Enjoy your ${period}` : "Grab these" : plate.edited ? "Your plate" : "Put this on your plate"}</h2>
          {[...groups].map(([name, picks]) => <div className="stop" key={name}>
            <h3 className="station-title">{plainStation(stationLabel(name))}</h3>
            {picks.map(({ item, amount, guide: g }) => {
              const words = plainAmount(item, amount, g.look);
              return pickup ? (
                <label className="ticket-line check" key={item.id}>
                  <input type="checkbox" checked={got.includes(item.id)} onChange={() => tick(item.id)} />
                  <span className="dish"><strong>{plainName(item.food.name)}</strong></span><span className="amount">{words}</span>
                </label>
              ) : (
                <button className="ticket-line" key={item.id} onClick={() => open("item", item.id)} aria-haspopup="dialog">
                  <span className="dish"><strong>{plainName(item.food.name)}</strong>{plate.mismatch.includes(item) ? <small className="breaks">Doesn’t fit your food rules or stations</small> : plate.locks[item.id] && <small>Keeping this</small>}</span>
                  <span className="amount">{words}</span>
                  <svg width="9" height="16" viewBox="0 0 9 16" aria-hidden="true"><path d="m1 1 7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              );
            })}
          </div>)}
          {hasAllergy(plate.rules.avoid) && <p className="allergy-line">Filtered by label, not checked for traces. Ask the staff before you eat.</p>}
          {pickup ? <p className="ticket-note">If something ran out, tap Change plate to swap it. Nothing is logged as eaten.</p> : <>
            <p className="ticket-note">{partsSentence(plate)}{" "}
              {plate.mode !== "numbers" && <button className="link" aria-expanded={numbers} onClick={() => setShowNumbers(numbers ? null : "on")}>{numbers ? "Hide numbers" : "Show numbers"}</button>}</p>
            {add && !stale && <button className="round-out" onClick={() => plate.change(add.item, add.amount)}>
              <span aria-hidden="true">+</span> Add {plainName(add.item.food.name).toLowerCase()}{groups.has(stationOf(add.item)) ? ", same counter" : " from " + plainStation(stationLabel(stationOf(add.item)))}
            </button>}
          </>}
          {numbers && <Numbers totals={plate.totals} goals={plate.goals} />}
          {numbers && plate.totals.some(t => t.missing > 0) && <p className="fine">A dash means Penn State didn’t publish that number for every food here.</p>}
          {largeMiss && !pickup && <p className="fine">{plate.edited ? "Your plate" : "This is the closest fit we found. It"} misses one of your numbers by more than 20%.</p>}
        </>}

        {!pickup && !plate.historical && !stale && <>
          <fieldset className="moods">
            <legend className="sr-only">What kind of meal?</legend>
            {modes.map(([mode, label]) => <label key={mode}>
              <input type="radio" name="mode" checked={plate.mode === mode} onChange={() => mode === "numbers" && !Object.keys(plate.targetsSet).length ? open("goals") : (plate.chooseMode(mode), plate.edited && count > 0 && open("preview"))} />
              <span>{label}</span>
            </label>)}
          </fieldset>
          {plate.mode === "numbers" && <button className="link" onClick={() => open("goals")}>Change my numbers</button>}
        </>}
        {plate.undo && <div className="undo">{plate.notice}<button onClick={plate.undo}>Undo</button></div>}
      </section>
      {count > 0 && (canConfirm || plate.alternate) && <div className="tray"><div className="tray-inner">
        {!pickup && !stale && !plate.historical && <button className="another" onClick={another} disabled={!plate.alternate}>
          <svg width="19" height="19" viewBox="0 0 20 20" aria-hidden="true"><path d="M16.5 8A7 7 0 1 0 17 12M17 3v5h-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Another plate</button>}
        {canConfirm && <button className="accept" onClick={confirm}>{pickup ? "Change plate" : "Get this plate"}</button>}
      </div></div>}
      <span className="sr-only" role="status">{plate.notice}</span>
    </>
  );
}

export function PlateSheets({ plate, panel, itemId, stations, stale, open, dismiss }: {
  plate: Plate; panel: Panel; itemId: string; stations: ReadonlyMap<string, string>; stale: boolean;
  open: (panel: Panel, itemId?: string) => void; dismiss: () => void;
}) {
  const pick = plate.picks.find(p => p.item.id === itemId);
  const stationText = (item: MenuItem) => plainStation(stationLabel(stations.get(item.venueId) ?? ""));
  if (panel === "goals") return <Sheet title="My numbers" dismiss={dismiss}><GoalEditor plate={plate} done={dismiss} /></Sheet>;
  if (panel === "rules") return <Sheet title="Anything you don’t eat?" dismiss={dismiss}>
    <RulesForm avoid={plate.rules.avoid} excluded={plate.rules.excluded} first={false} damaged={plate.rules.invalid}
      save={(avoid, excluded) => { plate.saveRules(avoid, excluded); dismiss(); }} />
  </Sheet>;
  if (panel === "preview" && plate.alternate) return <Sheet title="Replace your plate?" dismiss={dismiss}>
    <ul className="preview">{plate.menu.items.filter(line => plate.alternate![line.id]).map(line =>
      <li key={line.id}>{plainName(line.food.name)}{plate.locks[line.id] && " (keeping this)"}</li>)}</ul>
    <button className="primary" onClick={() => { plate.replace(plate.alternate!, "New plate", false); dismiss(); }}>Use the new plate</button>
    <button className="secondary" onClick={dismiss}>Keep mine</button>
  </Sheet>;
  if (!pick) return null;
  const { item, amount, guide: g } = pick;
  const serving = item.food.servings[0];
  const step = serving.increment ?? 0.5;
  const locked = !!plate.locks[item.id];
  if (panel === "swap") {
    const swaps = plate.swaps(item).slice(0, 14);
    return <Sheet title={"Instead of " + plainName(item.food.name)} dismiss={dismiss}>
      {!swaps.length && <p className="ticket-note">Nothing else here fits that spot. Try another hall or add a food from the menu.</p>}
      <div className="swaps">{swaps.map(({ other, amount: size, totals, next, look }) => {
        return <button key={other.id} className="swap-option" onClick={() => { plate.replace(next, "Swapped in " + plainName(other.food.name), true); dismiss(); }}>
          <FoodArt item={other} look={look} />
          <span className="dish"><strong>{plainName(other.food.name)}</strong><small>{plainAmount(other, size, look)} at {stationText(other)}</small></span>
          {plate.mode === "numbers" && <Numbers totals={totals} goals={plate.goals} />}
        </button>;
      })}</div>
    </Sheet>;
  }
  return <Sheet title={plainName(item.food.name)} dismiss={dismiss}>
    <div className="item-top"><FoodArt item={item} look={g.look} />
      <div><p>{stationText(item)}</p>
        <div className="stepper" role="group" aria-label={"Amount of " + plainName(item.food.name)}>
          <button aria-label="Less" disabled={locked || plate.mismatch.includes(item) || !validPortion(item, amount - step)} onClick={() => plate.change(item, amount - step)}>−</button>
          <strong aria-live="polite">{plainAmount(item, amount, g.look)}</strong>
          <button aria-label="More" disabled={locked || plate.mismatch.includes(item) || !validPortion(item, amount + step)} onClick={() => plate.change(item, amount + step)}>+</button>
        </div></div>
    </div>
    {(!locked || plate.mismatch.includes(item)) && <div className="item-actions">
      {!locked && !stale && !plate.historical && <button className="primary" onClick={() => open("swap", item.id)}>Swap it</button>}
      <button className="secondary remove" onClick={() => { plate.change(item, 0); dismiss(); }}>Take it off</button>
    </div>}
    <label className="keep"><input type="checkbox" checked={locked} onChange={() => plate.lock(item)} /> Keep this when I ask for another plate</label>
    <FoodFacts item={item} plate={plate} />
    {!locked && !plate.request.excluded.includes(item.food.name.toLowerCase()) && <button className="link"
      onClick={() => { plate.saveRules(plate.rules.avoid, [...plate.rules.excluded, item.food.name.toLowerCase()]); dismiss(); }}>Never suggest this again</button>}
  </Sheet>;
}

function FoodFacts({ item, plate }: { item: MenuItem; plate: Plate }) {
  const { food } = item;
  const serving = food.servings[0];
  const traits = food.dietaryTraits ?? [];
  return <>
    <div className="facts">
      {traits.length > 0 && <p>{traits.filter(t => !(t === "meatless" && traits.includes("vegan"))).map(t => traitNames[t]).join(", ")}</p>}
      <p>{food.allergens?.length ? <>Contains <strong>{food.allergens.map(allergenName).join(", ")}</strong>, according to Penn State’s label.</>
        : hasIngredients(food) ? "Penn State’s label names no major allergens. That is not a promise." : "Penn State published no allergen or ingredient details for this."}</p>
      {hasIngredients(food) && <details><summary>Ingredients</summary><p>{food.ingredients}</p></details>}
    </div>
    <dl className="numbers">{macros.map(key => (
      <div key={key}><dt>{names[key]}</dt><dd><strong>{serving.nutrition[key] === null ? "—" : Math.round(serving.nutrition[key]!) + units(key)}</strong></dd></div>
    ))}</dl>
    <p className="fine">Per listed serving: {serving.displayLabel}. {plateTotals([item], { [item.id]: 1 }).some(t => t.missing) && "A dash means the number wasn’t published. "}
      {food.sourceUrl && <a href={food.sourceUrl} target="_blank" rel="noreferrer">See Penn State’s label</a>}</p>
    {serving.nutrition.additional && <details className="more-facts">
      <summary>More nutrition</summary>
      <dl>{Object.entries(serving.nutrition.additional).map(([key, value]) => (
        <div key={key}><dt>{additional[key as keyof typeof additional]}</dt><dd>{value === null ? "—" : value + (key.endsWith("Mcg") ? " mcg" : key.endsWith("Mg") ? " mg" : " g")}</dd></div>
      ))}</dl>
    </details>}
    {hasAllergy(plate.rules.avoid) && <AllergyNote />}
  </>;
}

export function FoodRow({ item, station, plate, numbers }: { item: MenuItem; station: string; plate: Plate; numbers: boolean }) {
  const [open, setOpen] = useState(false);
  const { food } = item;
  const { nutrition } = food.servings[0];
  const amount = plate.portions[item.id] ?? 0;
  const { look, part } = guide(item, station);
  const note = isNotice(food.name);
  const reason = note ? null : hiddenReason(item, plate.request)
    ?? (plate.menu.source.mode !== "sample" && !hasIngredients(food) ? "No ingredient list" : null);
  const canAdd = plate.rules.answered && !reason && part !== "custom" && !plate.locks[item.id] && validPortion(item, amount + 1);
  const add = () => { plate.change(item, amount + 1); setOpen(false); };
  const traits = food.dietaryTraits ?? [];
  const size = plainAmount(item, 1, look);
  const words = [reason, !reason && part !== "custom" && size !== "1" && size, part === "custom" && "build your own at the counter",
    !reason && (traits.includes("vegan") ? "vegan" : traits.includes("meatless") && "vegetarian")].filter(Boolean).join(", ");
  const detail = words && words[0].toUpperCase() + words.slice(1);
  // Some listings start with a stray "*" or ".". Keep the listed name in the page, without showing the mark.
  const mark = /^[*.\s]+/.exec(food.name)?.[0] ?? "";
  return (
    <article className={reason ? "food-row is-hidden" : "food-row"}>
      <div className="food-copy">
        <h3><button aria-haspopup="dialog" onClick={() => setOpen(true)}>{mark && <span hidden>{mark}</span>}{food.name.slice(mark.length)}</button></h3>
        {!note && detail && <p>{detail}</p>}
      </div>
      {!note && <>
        {numbers && <p className="nutrition">{nutrition.calories === null ? "—" : Math.round(nutrition.calories)} cal<br />{nutrition.proteinG === null ? "—" : Math.round(nutrition.proteinG)}g protein</p>}
        {canAdd && <button className={amount ? "add chosen" : "add"} aria-label={(amount ? "Add more " : "Add ") + food.name + (amount ? ", " + amount + " on your plate" : "")}
          onClick={add}><span>{amount ? amount : "+"}</span></button>}</>}
      {open && <Sheet title={plainName(food.name)} dismiss={() => setOpen(false)}>
        <div className="item-top">{!note && part !== "custom" && <FoodArt item={item} look={look} />}<div><p>{plainStation(station)}</p>{reason && <p className="caution">{reason}.</p>}</div></div>
        {canAdd && <button className="primary" onClick={add}>Add to my plate</button>}
        {note || part === "custom" ? <p className="ticket-note">Ask at the counter for today’s choices and their ingredients.</p> : <FoodFacts item={item} plate={plate} />}
      </Sheet>}
    </article>
  );
}

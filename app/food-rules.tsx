import { useState } from "react";
import { allergenRules, avoidLabels, dietRules, hasAllergy, type Avoid } from "../domain/food-rules.ts";

export const PURE_URL = "https://www.psu.edu/news/campus-life/story/pure-dining-station-earns-certification-verified-allergen-safe-location";

/** What the filter can and cannot promise. Shown wherever an allergy is chosen. */
export function AllergyNote() {
  return (
    <p className="allergy-note">
      <strong>This can’t tell you a food is safe.</strong> We hide dishes when we find your allergen in Penn State’s label or ingredients, or when no ingredients are listed.
      Labels can be wrong and utensils get shared. For severe allergies,{" "}
      <a href="https://liveon.psu.edu/university-park/allergies-special-diets" target="_blank" rel="noreferrer">talk to a dining manager</a> and ask about{" "}
      <a href={PURE_URL} target="_blank" rel="noreferrer">Pure, on Findlay’s second floor at East</a>. Penn State says this certified station serves dishes made without the top nine allergens or gluten.
    </p>
  );
}

function Choices({ title, options, chosen, toggle }: {
  title: string; options: readonly Avoid[]; chosen: readonly Avoid[]; toggle: (key: Avoid) => void;
}) {
  return (
    <fieldset className="choices">
      <legend>{title}</legend>
      <div>{options.map(key => (
        <label key={key}>
          <input type="checkbox" checked={chosen.includes(key)} onChange={() => toggle(key)} />
          <span>{avoidLabels[key]}</span>
        </label>
      ))}</div>
    </fieldset>
  );
}

export function RulesForm({ avoid, excluded, first, damaged, save }: {
  avoid: readonly Avoid[]; excluded: readonly string[]; first: boolean; damaged: boolean;
  save: (avoid: readonly Avoid[], excluded: readonly string[]) => void;
}) {
  const [chosen, setChosen] = useState<readonly Avoid[]>(avoid);
  const [skipped, setSkipped] = useState(excluded);
  const toggle = (key: Avoid) => setChosen(chosen.includes(key) ? chosen.filter(other => other !== key) : [...chosen, key]);
  return (
    <form className="rules" onSubmit={event => { event.preventDefault(); save(chosen, skipped); }}>
      {damaged && <p className="caution">Your saved food rules couldn’t be read. Choose them again before you get a plate.</p>}
      <Choices title="Allergies" options={allergenRules} chosen={chosen} toggle={toggle} />
      <Choices title="How you eat" options={dietRules} chosen={chosen} toggle={toggle} />
      {skipped.length > 0 && <fieldset className="choices">
        <legend>Foods you skip</legend>
        <div>{skipped.map(name => <button type="button" className="skipped" key={name}
          aria-label={"Allow " + name + " again"} onClick={() => setSkipped(skipped.filter(other => other !== name))}>{name} <span aria-hidden="true">×</span></button>)}</div>
      </fieldset>}
      {hasAllergy(chosen) && <AllergyNote />}
      <button className="primary" type="submit">{!first ? "Save food rules" : chosen.length || skipped.length ? "Show my plate" : "I eat everything"}</button>
    </form>
  );
}

export function rulesSummary(avoid: readonly Avoid[]) {
  if (!avoid.length) return "Food rules";
  const name = (key: Avoid) => (dietRules as readonly string[]).includes(key) ? avoidLabels[key] : "No " + avoidLabels[key].toLowerCase();
  return name(avoid[0]) + (avoid.length > 1 ? " +" + (avoid.length - 1) : "");
}

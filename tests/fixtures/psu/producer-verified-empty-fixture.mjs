import { readFileSync } from "node:fs";

const fixture = (name) => readFileSync(new URL(`${name}.sanitized.html`, import.meta.url), "utf8");
const northEmpty = fixture("menu-server-empty");
const populated = fixture("menu-east-lunch");
const nutrition = new Map(["900000001", "900000002"].map((handle) => [handle, fixture(`nutrition-${handle}`)]));

// Every fetch is served by a local fixture or rejected.
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  const respond = (body) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  if (url.pathname.toLowerCase().endsWith("/nutrition-label.cfm") && nutrition.has(url.searchParams.get("mid"))) {
    return respond(nutrition.get(url.searchParams.get("mid")));
  }
  const form = new URLSearchParams(String(init?.body ?? ""));
  const campus = form.get("selCampus");
  const meal = form.get("selMeal");
  if (!url.pathname.toLowerCase().endsWith("/daily-menu.cfm") || form.get("selMenuDate") !== "12/5/26"
    || !["11", "13", "14", "16", "17"].includes(campus)
    || !(campus === "17" ? ["", "Breakfast", "Lunch", "Dinner"] : ["", "Lunch"]).includes(meal)) {
    throw new Error("Unexpected offline fixture request");
  }
  if (campus === "17" && (meal === "" || meal === "Breakfast")) return respond(northEmpty);
  return respond(populated.replaceAll("8/31/26", "12/5/26")
    .replace('value="11" selected', `value="${campus}" selected`).replaceAll("Lunch", meal || "Lunch"));
};

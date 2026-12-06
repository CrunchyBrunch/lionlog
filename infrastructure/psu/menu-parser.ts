import type { DietaryTrait } from "../../domain/nutrition.ts";
import { PSU_MENU_URL, PSU_NUTRITION_PATH, PSU_SOURCE_ORIGIN } from "./constants.ts";
import { PsuStructuralError } from "./errors.ts";
import { validateSourceName, type InvalidSourceNameReason } from "./source-name.ts";
import {
  descendants,
  firstDescendant,
  getAttribute,
  hasClass,
  isElement,
  normalizeText,
  normalizedText,
  parseHtml,
  type HtmlElement,
} from "./html-tree.ts";

export interface PsuMenuParseContext {
  readonly sourceCampusId: string;
  readonly sourceDate: string;
  readonly sourceMeal: string;
}

export interface ParsedPsuMenuItem {
  readonly name: string | null;
  readonly nameIssue: InvalidSourceNameReason | null;
  readonly sourceHandle: string;
  readonly dietaryTraits: readonly DietaryTrait[];
}

export interface ParsedPsuStation {
  readonly displayName: string;
  readonly items: readonly ParsedPsuMenuItem[];
}

export interface ParsedPsuMenu {
  readonly context: PsuMenuParseContext;
  readonly stations: readonly ParsedPsuStation[];
  readonly empty: boolean;
}

export interface ParsedPsuMealOption {
  readonly mealPeriodId: string;
  readonly sourceValue: string;
}

const dietaryMarkerMap = new Map<string, DietaryTrait>([
  ["Vegan", "vegan"],
  ["Meatless", "meatless"],
  ["Gluten Friendly - made w/o gluten-containing items", "gluten-friendly"],
  ["Halal Friendly", "halal-friendly"],
  ["Contains Pork", "contains-pork"],
]);

export class PsuMenuStructureError extends PsuStructuralError {
  readonly counts: Readonly<{ stationSections: number; itemElements: number;
    validatedItems: number; recognizedEmptyMarkers: number;
    nutritionLinkCandidates: number; emptyMarkerCandidates: number }>;

  constructor(counts: PsuMenuStructureError["counts"], savedSnapshotFailed = false) {
    super(`PSU menu response contained neither validated items nor a recognized empty state.${savedSnapshotFailed
      ? " Saved snapshot validation also failed." : ""}`);
    this.name = "PsuMenuStructureError";
    this.counts = counts;
  }
}

const nutritionLinkPattern = /^(?:\.\/)?nutrition-label\.cfm\?mid=(\d+)$/;

export function parsePsuMenuHtml(html: string, expected: PsuMenuParseContext): ParsedPsuMenu {
  const document = parseHtml(html, true);
  assertSelectedValue(document, "selCampus", expected.sourceCampusId);
  assertSelectedValue(document, "selMenuDate", expected.sourceDate);
  assertSelectedValue(document, "selMeal", expected.sourceMeal);

  const categoryElements = descendants(document, (element) => hasClass(element, "menu-category-section"));
  const stations = categoryElements.map(parseStation);
  const itemCount = stations.reduce((total, station) => total + station.items.length, 0);
  const emptyMarkerElements = descendants(document, (element) =>
    hasClass(element, "daily-menu-empty") || getAttribute(element, "data-menu-empty") !== undefined
  );
  const legacyEmpty = emptyMarkerElements.some((element) =>
    /no (?:menu items|items|menu) (?:are )?available/i.test(normalizedText(element)));

  const serverEmptyAlert = firstDescendant(document, (element) =>
    element.tagName === "div" && hasClass(element, "daily-menu-empty-state")
    && getAttribute(element, "role") === "alert" && getAttribute(element, "aria-label") === "No items found"
    && normalizedText(element) === "No items found."
    && element.parentNode !== null && isElement(element.parentNode)
    && hasClass(element.parentNode, "daily-menu-results-container") && isCompleteVisibleElement(element));

  const baseElement = serverEmptyAlert && firstDescendant(document, (element) =>
    element.tagName === "base" && getAttribute(element, "href") !== undefined);
  const baseHref = baseElement && getAttribute(baseElement, "href");
  const linkBase = baseHref ? URL.parse(baseHref, PSU_MENU_URL)?.href : undefined;
  if ((legacyEmpty || serverEmptyAlert) && descendants(document, (element) =>
    hasClass(element, "daily-menu-item") || hasClass(element, "daily-menu-item__link")
      || (serverEmptyAlert !== undefined && linksToNutritionRoute(element, linkBase ?? PSU_MENU_URL))
  ).length > 0) {
    throw new PsuStructuralError("PSU menu response claimed an empty state while containing source items.");
  }

  const recognizedEmpty = legacyEmpty || (serverEmptyAlert !== undefined && isUnfilteredServerEmpty(document, serverEmptyAlert));
  if (itemCount === 0 && !recognizedEmpty) {
    const bound = (count: number) => Math.min(count, 1000);
    const nutritionLinkCandidates = descendants(document, isNutritionLink);
    throw new PsuMenuStructureError({ stationSections: bound(categoryElements.length),
      itemElements: bound(descendants(document, (element) => hasClass(element, "daily-menu-item")).length),
      validatedItems: bound(itemCount), recognizedEmptyMarkers: 0,
      nutritionLinkCandidates: bound(nutritionLinkCandidates.length),
      emptyMarkerCandidates: bound(emptyMarkerElements.length) });
  }

  return { context: expected, stations, empty: itemCount === 0 };
}

function isNutritionLink(element: HtmlElement): boolean {
  return element.tagName === "a" && nutritionLinkPattern.test(getAttribute(element, "href") ?? "");
}

// Contradictory evidence need not satisfy the stricter handle grammar used to ingest an item.
function linksToNutritionRoute(element: HtmlElement, base: string): boolean {
  if (element.tagName !== "a") return false;
  const href = getAttribute(element, "href");
  if (href === undefined) return false;
  if (nutritionLinkPattern.test(href)) return true;
  const url = URL.parse(href, base);
  if (url?.origin !== PSU_SOURCE_ORIGIN) return false;
  try {
    return decodeURIComponent(url.pathname).toLowerCase() === PSU_NUTRITION_PATH;
  } catch {
    return false;
  }
}

// This is the server's zero-result alert. The separate counter can also describe filtering.
function isUnfilteredServerEmpty(document: ReturnType<typeof parseHtml>, alert: HtmlElement): boolean {
  const containers = descendants(document, (element) => hasClass(element, "daily-menu-results-container"));
  const container = containers[0];
  if (containers.length !== 1 || container.tagName !== "div" || alert.parentNode !== container
    || alert.childNodes.length !== 1 || alert.childNodes[0].nodeName !== "#text"
    || container.childNodes.some((node) => node !== alert && node.nodeName !== "#comment"
      && (node.nodeName !== "#text" || normalizedText(node) !== ""))) return false;

  const uniqueId = (id: string) => {
    const matches = descendants(document, (element) => getAttribute(element, "id") === id);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const form = uniqueId("frmMenuFilters");
  if (form?.tagName !== "form" || form.parentNode !== container.parentNode || !isCompleteVisibleElement(form)) return false;
  const formElements = new Set(descendants(form, () => true));
  const belongsToForm = (element: HtmlElement) => {
    const owner = getAttribute(element, "form");
    return owner === undefined ? formElements.has(element) : owner === "frmMenuFilters";
  };
  const search = uniqueId("menuSearchInput");
  const category = uniqueId("categoryJumpSelect");
  const clear = uniqueId("clearMenuFilters");
  const status = uniqueId("menuItemsStatus");
  if (search?.tagName !== "input" || category?.tagName !== "select" || clear?.tagName !== "button" || status?.tagName !== "span"
    || ![search, category, clear, status].every((element) => formElements.has(element) && isCompleteVisibleElement(element))) return false;
  if (![search, category, clear].every(belongsToForm) || status.childNodes.length !== 1 || status.childNodes[0].nodeName !== "#text") return false;
  const options = descendants(category, (element) => element.tagName === "option");
  if (getAttribute(search, "type") !== "search" || normalizeText(getAttribute(search, "value") ?? "") !== ""
    || options.length !== 1 || getAttribute(options[0], "value") !== ""
    || getAttribute(clear, "disabled") === undefined || normalizedText(status) !== "Showing 0 of 0 menu items") return false;

  return ["selCampus", "selMenuDate", "selMeal"].every((name) => {
    // Keep the unique source select and reject any other control that could send this field.
    const matches = descendants(document, (element) => getAttribute(element, "name")?.toLowerCase() === name.toLowerCase()
      && (element.tagName === "select" || belongsToForm(element)));
    const select = matches[0];
    if (matches.length !== 1 || select.tagName !== "select" || !belongsToForm(select) || !isCompleteVisibleElement(select)) return false;
    const selected = descendants(select, (option) => option.tagName === "option" && getAttribute(option, "selected") !== undefined);
    return selected.length === 1 && !hasDisabledContext(selected[0]);
  });
}

function hasDisabledContext(option: HtmlElement): boolean {
  for (let current: HtmlElement | undefined = option; current;) {
    if (["option", "optgroup", "select", "fieldset"].includes(current.tagName) && getAttribute(current, "disabled") !== undefined) return true;
    const parent: HtmlElement["parentNode"] = current.parentNode;
    current = parent && isElement(parent) ? parent : undefined;
  }
  return false;
}

function isCompleteVisibleElement(element: HtmlElement): boolean {
  for (let current: HtmlElement | undefined = element; current;) {
    const classes = (getAttribute(current, "class") ?? "").split(/\s+/);
    if ((current.tagName !== "input" && !current.sourceCodeLocation?.endTag)
      || ["template", "noscript", "script", "datalist", "head"].includes(current.tagName)
      || (["dialog", "details"].includes(current.tagName) && getAttribute(current, "open") === undefined)
      || getAttribute(current, "popover") !== undefined
      || getAttribute(current, "hidden") !== undefined || getAttribute(current, "inert") !== undefined
      || getAttribute(current, "aria-hidden")?.toLowerCase() === "true"
      || getAttribute(current, "style") !== undefined
      // PSU toggles this separate client-side placeholder when a user filters the menu.
      || getAttribute(current, "id") === "dailyMenuEmptyMessage" || classes.includes("daily-menu-empty-message")
      || ["is-hidden", "hidden", "d-none", "invisible", "visually-hidden", "sr-only"]
        .some((className) => classes.includes(className))) return false;
    const parent: HtmlElement["parentNode"] = current.parentNode;
    current = parent && isElement(parent) ? parent : undefined;
  }
  return true;
}

export function parsePsuMealOptionsHtml(
  html: string,
  expected: Pick<PsuMenuParseContext, "sourceCampusId" | "sourceDate">,
): readonly ParsedPsuMealOption[] {
  const document = parseHtml(html);
  assertSelectedValue(document, "selCampus", expected.sourceCampusId);
  assertSelectedValue(document, "selMenuDate", expected.sourceDate);
  const select = firstDescendant(document, (element) =>
    element.tagName === "select" && getAttribute(element, "name") === "selMeal"
  );
  if (!select) throw new PsuStructuralError("PSU menu response is missing selMeal.");
  const known = new Map([
    ["Breakfast", "breakfast"],
    ["Lunch", "lunch"],
    ["Dinner", "dinner"],
    ["Late Night", "late-night"],
  ]);
  const values = descendants(select, (element) => element.tagName === "option")
    .map((option) => normalizeText(getAttribute(option, "value") ?? ""))
    .filter(Boolean);
  if (values.length === 0 || values.length > 4 || new Set(values).size !== values.length) {
    throw new PsuStructuralError("PSU meal options failed bounded uniqueness validation.");
  }
  return values.map((sourceValue) => {
    const mealPeriodId = known.get(sourceValue);
    if (!mealPeriodId) throw new PsuStructuralError(`Unknown PSU meal option: ${sourceValue}`);
    return { mealPeriodId, sourceValue };
  });
}

function assertSelectedValue(root: ReturnType<typeof parseHtml>, name: string, expected: string): void {
  const select = firstDescendant(root, (element) =>
    element.tagName === "select" && getAttribute(element, "name") === name
  );
  if (!select) throw new PsuStructuralError(`PSU menu response is missing ${name}.`);
  const selected = firstDescendant(select, (element) =>
    element.tagName === "option" && getAttribute(element, "selected") !== undefined
  );
  if (!selected || getAttribute(selected, "value") !== expected) {
    throw new PsuStructuralError(`PSU menu response did not echo the requested ${name}.`);
  }
}

function parseStation(element: HtmlElement): ParsedPsuStation {
  const heading = firstDescendant(element, (candidate) => candidate.tagName === "h2");
  if (!heading) throw new PsuStructuralError("PSU menu category is missing its heading.");
  const displayName = boundedText(normalizedText(heading), "station", 100);
  const itemElements = descendants(element, (candidate) => hasClass(candidate, "daily-menu-item"));
  return { displayName, items: itemElements.map(parseMenuItem) };
}

function parseMenuItem(element: HtmlElement): ParsedPsuMenuItem {
  const link = firstDescendant(element, (candidate) =>
    candidate.tagName === "a" && hasClass(candidate, "daily-menu-item__link")
  );
  if (!link) throw new PsuStructuralError("PSU menu item is missing its nutrition link.");
  const href = getAttribute(link, "href") ?? "";
  const handleMatch = nutritionLinkPattern.exec(href);
  if (!handleMatch) throw new PsuStructuralError("PSU menu item has an unexpected nutrition URL.");
  const validatedName = validateSourceName(normalizedText(link));

  const dietaryTraits = descendants(element, (candidate) => candidate.tagName === "img")
    .map((image) => normalizeText(getAttribute(image, "alt") ?? ""))
    .filter(Boolean)
    .map((marker) => {
      const trait = dietaryMarkerMap.get(marker);
      if (!trait) throw new PsuStructuralError(`Unknown PSU dietary marker: ${marker}`);
      return trait;
    });

  return {
    name: validatedName.value,
    nameIssue: validatedName.issue,
    sourceHandle: handleMatch[1],
    dietaryTraits: [...new Set(dietaryTraits)],
  };
}

function boundedText(value: string, field: string, maximum: number): string {
  if (!value || value.length > maximum) {
    throw new PsuStructuralError(`PSU ${field} failed length validation.`);
  }
  return value;
}

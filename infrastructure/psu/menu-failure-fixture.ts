import { psuHalls, psuMealPeriods } from "./constants.ts";
import { getAttribute, isElement, parseHtml, type HtmlNode } from "./html-tree.ts";
import { parsePsuMenuHtml, PsuMenuStructureError, type PsuMenuParseContext } from "./menu-parser.ts";

type Counts = PsuMenuStructureError["counts"];
const countKeys = ["stationSections", "itemElements", "validatedItems", "recognizedEmptyMarkers",
  "nutritionLinkCandidates", "emptyMarkerCandidates"] as const satisfies readonly (keyof Counts)[];
const allowedTags = new Set("form main section article aside header footer nav div span details summary h1 h2 h3 h4 h5 h6 p a ul ol li dl dt dd table caption thead tbody tfoot tr th td strong em b i small label br hr img input".split(" "));
const voidTags = new Set(["br", "hr", "img", "input"]);
const droppedTags = new Set(["head", "script", "style", "template", "noscript", "iframe", "object", "embed",
  "select", "option", "textarea"]);
const knownClasses = new Set(["menu-category-section", "daily-menu-item", "daily-menu-item__link", "daily-menu-empty"]);

export function isPsuFailureFixtureAuthorized(
  serviceDate: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  // The serialized producer preflight admits at most one primary first attempt per service date.
  return env.LIONLOG_REFRESH_MODE === "automatic" && env.LIONLOG_REFRESH_OPPORTUNITY === "primary"
    && env.GITHUB_RUN_ATTEMPT === "1" && /^[1-9][0-9]{0,15}$/.test(env.GITHUB_RUN_ID ?? "")
    && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(serviceDate)
    && env.LIONLOG_PSU_FAILURE_FIXTURE_SLOT === serviceDate + ":" + env.GITHUB_SHA;
}

/** Build a synthetic replay fixture. No source strings are inserted into the output. */
export function buildPsuMenuFailureFixture(
  html: string,
  context: PsuMenuParseContext,
  originalCounts: Counts,
): string | null {
  if (html.length > 1_048_576 || Buffer.byteLength(html) > 1_048_576
    || !psuHalls.some(hall => hall.sourceCampusId === context.sourceCampusId)
    || !psuMealPeriods.some(meal => meal.sourceValue === context.sourceMeal)
    || !/^(?:[1-9]|1[0-2])\/(?:[1-9]|[12]\d|3[01])\/\d\d$/.test(context.sourceDate)) return null;

  try {
    const output: string[] = [];
    let length = 0;
    let visited = 0;
    const classNames = new Map<string, string>();

    function append(part: string): void {
      length += part.length; // All output is ASCII, so this also bounds bytes.
      if (length > 24 * 1024) throw new Error("Fixture size limit");
      output.push(part);
    }

    function project(node: HtmlNode, depth: number): void {
      if (++visited > 2048 || depth > 48) throw new Error("Fixture structure limit");
      if (node.nodeName === "#text") {
        if ("value" in node && /\S/.test(node.value)) append("fixture text");
        return;
      }
      if (isElement(node)) {
        const name = node.tagName;
        if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || droppedTags.has(name)) return;
        // The synthetic outer document supplies these elements.
        if (name !== "html" && name !== "body") {
          const tag = allowedTags.has(name) ? name : "fixture-element";
          const rawClasses = getAttribute(node, "class") ?? "";
          if (rawClasses.length > 256) throw new Error("Fixture class limit");
          const classes = rawClasses.split(/\s+/).filter(Boolean).map(token => {
            if (knownClasses.has(token)) return token;
            if (!classNames.has(token)) classNames.set(token, "fixture-class-" + (classNames.size + 1));
            return classNames.get(token);
          });
          const classAttribute = classes.length ? ' class="' + classes.join(" ") + '"' : "";
          const emptyMarker = getAttribute(node, "data-menu-empty") === undefined ? "" : " data-menu-empty";
          // Replay the parser's link shape with a fixed fictional handle. Never copy an href.
          const nutritionLink = tag === "a"
            && /^(?:\.\/)?nutrition-label\.cfm\?mid=\d+$/.test(getAttribute(node, "href") ?? "")
            ? ' href="nutrition-label.cfm?mid=0"' : "";
          append("<" + tag + classAttribute + emptyMarker + nutritionLink + ">");
          if (voidTags.has(tag)) return;
          for (const child of node.childNodes) project(child, depth + 1);
          append("</" + tag + ">");
          return;
        }
      }
      if ("childNodes" in node) {
        for (const child of node.childNodes) project(child, depth + 1);
      }
    }

    append("<!doctype html>\n<!-- SANITIZED SYNTHETIC FAILURE FIXTURE -->\n<html><body>");
    for (const [name, value] of [
      ["selCampus", context.sourceCampusId], ["selMenuDate", context.sourceDate], ["selMeal", context.sourceMeal],
    ]) append('<select name="' + name + '"><option selected value="' + value + '"></option></select>');
    project(parseHtml(html), 0);
    append("</body></html>\n");
    const fixture = output.join("");
    try {
      parsePsuMenuHtml(fixture, context);
    } catch (error) {
      if (error instanceof PsuMenuStructureError && countKeys.every(key => error.counts[key] === originalCounts[key])) {
        return fixture;
      }
    }
    return null;
  } catch {
    return null;
  }
}

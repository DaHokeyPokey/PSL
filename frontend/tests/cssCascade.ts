/// <reference types="node" />

import { readFileSync } from "node:fs";

// jsdom applies no stylesheet, so tests that ask what app.css gives an element work it out here.
export const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

// `media` holds the @media queries the rule sits in, outermost first; it counts only where they all match.
export type CssRule = { body: string; media: string[]; selector: string };

// The screen a cascade is worked out for: the desktop frame the mockups draw at 1440px, or a 390px phone.
export type Viewport = { height: number; width: number };
export const DESKTOP_VIEWPORT: Viewport = { height: 900, width: 1440 };
export const PHONE_VIEWPORT: Viewport = { height: 844, width: 390 };

// Every innermost rule with the @media blocks around it; a statement like @import before a rule is not its selector.
// The minified Bulma file leaves out each rule's last semicolon, so every body ends with one here.
function parseRules(source: string): CssRule[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const blocks: Array<{ hasChildren: boolean; prelude: string }> = [];
  let start = 0;
  for (let index = 0; index < css.length; index += 1) {
    if (css[index] === "{") {
      const parent = blocks.at(-1);
      if (parent) {
        parent.hasChildren = true;
      }
      blocks.push({ hasChildren: false, prelude: (css.slice(start, index).split(";").pop() ?? "").trim() });
      start = index + 1;
    } else if (css[index] === "}") {
      const block = blocks.pop();
      if (block && !block.hasChildren) {
        const body = css.slice(start, index);
        rules.push({
          body: /;\s*$|^\s*$/.test(body) ? body : `${body};`,
          media: blocks.map((outer) => outer.prelude).filter((prelude) => prelude.startsWith("@media")),
          selector: block.prelude
        });
      }
      start = index + 1;
    }
  }
  return rules;
}

const REM_PIXELS = 16;

function pixels(length: string): number {
  const match = /^(\d+(?:\.\d+)?)(px|rem|em)$/.exec(length);
  if (!match) {
    throw new Error(`cssCascade does not know the media query length "${length}".`);
  }
  return Number(match[1]) * (match[2] === "px" ? 1 : REM_PIXELS);
}

// One media type or feature, such as "screen" or "(max-width: 768px)". A light-scheme device with motion on.
function featureMatches(feature: string, viewport: Viewport): boolean {
  if (feature === "all" || feature === "screen") {
    return true;
  }
  if (feature === "print") {
    return false;
  }
  const match = /^\(\s*([\w-]+)\s*:\s*([^)]+?)\s*\)$/.exec(feature);
  const [name, value] = match ? [match[1], match[2]] : ["", ""];
  switch (name) {
    case "min-width":
      return viewport.width >= pixels(value);
    case "max-width":
      return viewport.width <= pixels(value);
    case "min-height":
      return viewport.height >= pixels(value);
    case "max-height":
      return viewport.height <= pixels(value);
    // The desktop has a mouse; the phone is a touch screen.
    case "hover":
      return value === (viewport.width > PHONE_VIEWPORT.width ? "hover" : "none");
    case "prefers-reduced-motion":
      return value === "no-preference";
    case "prefers-color-scheme":
      return value === "light";
  }
  // A new kind of query must be taught here, not silently taken as true or false.
  throw new Error(`cssCascade does not know the media query "${feature}".`);
}

// "@media print, screen and (min-width: 769px)": any comma-separated query whose parts all match.
export function mediaMatches(prelude: string, viewport: Viewport): boolean {
  return prelude
    .replace(/^@media\s*/, "")
    .split(",")
    .some((query) =>
      query
        .trim()
        .split(/\s+and\s+/)
        .every((feature) => featureMatches(feature.trim(), viewport))
    );
}

// Parsed once: the stylesheets don't change while the tests run.
const appRules = parseRules(appStyles);
// The browser's order: main.tsx loads Bulma first, then app.css.
const browserRules = [...parseRules(readFileSync("src/styles/bulma-subset.css", "utf-8")), ...appRules];

export function cssRules(): readonly CssRule[] {
  return appRules;
}

// A list names a shorthand and its longhands together, such as ["background", "background-color"], which set the
// same value in the browser: the last of them in a rule is the one that counts.
function propertyPattern(property: string | string[]): RegExp {
  const names = typeof property === "string" ? property : property.join("|");
  return new RegExp(`(?<![-\\w])(?:${names}):\\s*([^;]+);`, "g");
}

export function declarations(body: string, property: string | string[]): string[] {
  return [...body.matchAll(propertyPattern(property))].map((match) => match[1].trim());
}

// A selector list's selectors; a comma inside :is(), :not() or :has() stays with its selector.
function selectorList(list: string): string[] {
  const selectors = [""];
  let depth = 0;
  for (const character of list) {
    if (character === "," && depth === 0) {
      selectors.push("");
      continue;
    }
    depth += character === "(" ? 1 : character === ")" ? -1 : 0;
    selectors[selectors.length - 1] += character;
  }
  return selectors.map((selector) => selector.trim());
}

// Specificity as one number: an id counts 10000; a class, attribute or pseudo-class 100; a type or pseudo-element 1.
// :is(), :not() and :has() count their most specific argument, and :where() counts nothing.
function specificity(selector: string): number {
  let score = 0;
  let rest = selector.replace(
    /:(is|not|has|where)\(((?:[^()]|\([^()]*\))*)\)/g,
    (_match, name: string, argument: string) => {
      score += name === "where" ? 0 : Math.max(...selectorList(argument).map(specificity));
      return " ";
    }
  );
  for (const [pattern, weight] of [
    [/\[[^\]]*\]/g, 100],
    [/::[\w-]+/g, 1],
    [/:(before|after|first-line|first-letter)(?![\w-])/g, 1],
    [/:[\w-]+(\([^)]*\))?/g, 100],
    [/#[\w-]+/g, 10000],
    [/\.[\w-]+/g, 100],
    [/[a-z][\w-]*/gi, 1]
  ] as const) {
    rest = rest.replace(pattern, () => {
      score += weight;
      return " ";
    });
  }
  return score;
}

// The selector with each state pseudo-class taken as true; one that starts a compound leaves "*" in its place.
function withStates(selector: string, states: string[]): string {
  return states.reduce(
    (current, state) =>
      current
        .replace(new RegExp(`(^|[\\s>+~(])${state}(?![\\w-])`, "g"), "$1*")
        .replace(new RegExp(`${state}(?![\\w-])`, "g"), ""),
    selector
  );
}

function matches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    // Not a selector: an at-rule's prelude or a keyframe step.
    return false;
  }
}

/**
 * The value app.css gives `element` for `property`, or undefined when no rule sets it there (it inherits or keeps its
 * initial value). The !important declaration wins first, then the more specific selector, then the later rule.
 * A rule in @media blocks counts only when every query matches `viewport`, the 1440px desktop unless a test asks for
 * the phone; @container rules count as if their query matched.
 * `states` are pseudo-classes taken as true for the element and its ancestors, such as ":hover" or ":focus-visible".
 * A list of properties, a shorthand and its longhands, gives the value that wins among all of them, as the browser does.
 */
export function cascadedValue(
  element: Element,
  property: string | string[],
  states: string[] = [],
  viewport: Viewport = DESKTOP_VIEWPORT
): string | undefined {
  return cascade(appRules, element, property, states, viewport);
}

// The same with Bulma's rules before app.css's, as the browser has them, so a Bulma rule that wins shows.
export function browserCascadedValue(
  element: Element,
  property: string | string[],
  states: string[] = [],
  viewport: Viewport = DESKTOP_VIEWPORT
): string | undefined {
  return cascade(browserRules, element, property, states, viewport);
}

// browserCascadedValue for many properties or screens of one element. Matching the selectors is the slow part and is the
// same for all of them, so each rule is matched once; ask for a new lookup when the page has changed.
export function browserCascade(
  element: Element,
  states: string[] = []
): (property: string | string[], viewport?: Viewport) => string | undefined {
  const matched: RuleMatches = new Map();
  return (property, viewport = DESKTOP_VIEWPORT) => cascade(browserRules, element, property, states, viewport, matched);
}

// The value app.css (after Bulma) gives the element, or else its nearest ancestor that has one: an inherited property.
export function inheritedValue(element: Element, property: string, viewport: Viewport = DESKTOP_VIEWPORT): string | undefined {
  for (let current: Element | null = element; current; current = current.parentElement) {
    const value = browserCascadedValue(current, property, [], viewport);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

// The text a screen this wide draws in an element: none from a part app.css hides there or leaves to screen readers.
export function shownText(element: Element, viewport: Viewport): string {
  const text = (node: Node): string => {
    if (!(node instanceof Element)) {
      return node.textContent ?? "";
    }
    const isHidden =
      node.matches(".is-sr-only") ||
      browserCascadedValue(node, "display", [], viewport) === "none" ||
      browserCascadedValue(node, "clip-path", [], viewport) === "inset(50%)";
    return isHidden ? "" : Array.from(node.childNodes, text).join("");
  };
  return Array.from(element.childNodes, text).join("").replace(/\s+/g, " ").trim();
}

type Setter = { rule: CssRule; value: string };
const settersByProperty = new Map<readonly CssRule[], Map<string, Setter[]>>();

// The rules that set the property, each with the value that counts in it. Read once: the stylesheets don't change.
function settersOf(rules: readonly CssRule[], property: string | string[]): Setter[] {
  const known = settersByProperty.get(rules) ?? new Map<string, Setter[]>();
  settersByProperty.set(rules, known);
  const key = String(property);
  let setters = known.get(key);
  if (!setters) {
    const pattern = propertyPattern(property);
    setters = rules.flatMap((rule) => {
      const value = [...rule.body.matchAll(pattern)].pop()?.[1].trim();
      return value === undefined ? [] : [{ rule, value }];
    });
    known.set(key, setters);
  }
  return setters;
}

// The specificity each rule has for one element, or undefined for a rule that doesn't match it.
type RuleMatches = Map<CssRule, number | undefined>;

function cascade(
  rules: readonly CssRule[],
  element: Element,
  property: string | string[],
  states: string[],
  viewport: Viewport,
  matched: RuleMatches = new Map()
): string | undefined {
  let winner: { important: boolean; specificity: number; value: string } | undefined;
  for (const { rule, value } of settersOf(rules, property)) {
    if (!rule.media.every((prelude) => mediaMatches(prelude, viewport))) {
      continue;
    }
    if (!matched.has(rule)) {
      const matching = selectorList(rule.selector).filter((selector) => matches(element, withStates(selector, states)));
      matched.set(rule, matching.length > 0 ? Math.max(...matching.map(specificity)) : undefined);
    }
    const ruleSpecificity = matched.get(rule);
    if (ruleSpecificity === undefined) {
      continue;
    }
    const candidate = { important: value.endsWith("!important"), specificity: ruleSpecificity, value };
    if (
      !winner ||
      (candidate.important && !winner.important) ||
      (candidate.important === winner.important && candidate.specificity >= winner.specificity)
    ) {
      winner = candidate;
    }
  }
  return winner?.value;
}

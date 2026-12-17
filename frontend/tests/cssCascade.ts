/// <reference types="node" />

import { readFileSync } from "node:fs";

// jsdom applies no stylesheet, so tests that ask what app.css gives an element work it out here.
export const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

export type CssRule = { body: string; selector: string };

// Every innermost rule, so rules inside @media blocks count too; a statement like @import before a rule is not its selector.
// The minified Bulma file leaves out each rule's last semicolon, so every body ends with one here.
function parseRules(source: string): CssRule[] {
  return [...source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    body: /;\s*$|^\s*$/.test(match[2]) ? match[2] : `${match[2]};`,
    selector: (match[1].split(";").pop() ?? "").trim()
  }));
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
 * Rules in @media blocks count as if their query matched, so a rule that wins at any width wins here.
 * `states` are pseudo-classes taken as true for the element and its ancestors, such as ":hover" or ":focus-visible".
 * A list of properties, a shorthand and its longhands, gives the value that wins among all of them, as the browser does.
 */
export function cascadedValue(
  element: Element,
  property: string | string[],
  states: string[] = []
): string | undefined {
  return cascade(appRules, element, property, states);
}

// The same with Bulma's rules before app.css's, as the browser has them, so a Bulma rule that wins shows.
export function browserCascadedValue(
  element: Element,
  property: string | string[],
  states: string[] = []
): string | undefined {
  return cascade(browserRules, element, property, states);
}

function cascade(
  rules: readonly CssRule[],
  element: Element,
  property: string | string[],
  states: string[]
): string | undefined {
  const pattern = propertyPattern(property);
  let winner: { important: boolean; specificity: number; value: string } | undefined;
  for (const rule of rules) {
    const value = [...rule.body.matchAll(pattern)].pop()?.[1].trim();
    // Only a rule that sets the property needs its selectors matched, the slow part.
    if (value === undefined) {
      continue;
    }
    const matching = selectorList(rule.selector).filter((selector) => matches(element, withStates(selector, states)));
    if (matching.length === 0) {
      continue;
    }
    const candidate = {
      important: value.endsWith("!important"),
      specificity: Math.max(...matching.map(specificity)),
      value
    };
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

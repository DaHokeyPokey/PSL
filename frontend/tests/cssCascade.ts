/// <reference types="node" />

import { readFileSync } from "node:fs";

// jsdom applies no stylesheet, so tests that ask what app.css gives an element work it out here.
export const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

export type CssRule = { body: string; selector: string };

// Every innermost rule, so rules inside @media blocks count too; a statement like @import before a rule is not its selector.
export function cssRules(): CssRule[] {
  const source = appStyles.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    body: match[2],
    selector: (match[1].split(";").pop() ?? "").trim()
  }));
}

export function declarations(body: string, property: string): string[] {
  return [...body.matchAll(new RegExp(`(?<![-\\w])${property}:\\s*([^;]+);`, "g"))].map((match) =>
    match[1].trim()
  );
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
 */
export function cascadedValue(element: Element, property: string, states: string[] = []): string | undefined {
  let winner: { important: boolean; specificity: number; value: string } | undefined;
  for (const rule of cssRules()) {
    const value = declarations(rule.body, property).pop();
    const matching = selectorList(rule.selector).filter((selector) => matches(element, withStates(selector, states)));
    if (value === undefined || matching.length === 0) {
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

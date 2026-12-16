/// <reference types="node" />

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");
const DARK_THEME = ':root,\n:root[data-psl-theme="dark"]';
const LIGHT_THEME = ':root[data-psl-theme="light"]';

type CssRule = { body: string; selector: string };

// Every innermost rule, so rules inside @media blocks count too; a statement like @import before a rule is not its selector.
function cssRules(): CssRule[] {
  const source = appStyles.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    body: match[2],
    selector: (match[1].split(";").pop() ?? "").trim()
  }));
}

function cssRule(selector: string): string {
  return cssRules().filter((rule) => rule.selector === selector).pop()?.body ?? "";
}

function declarations(body: string, property: string): string[] {
  return [...body.matchAll(new RegExp(`(?<![-\\w])${property}:\\s*([^;]+);`, "g"))].map((match) =>
    match[1].trim()
  );
}

function themeVariables(selector: string): Map<string, string> {
  return new Map(
    [...cssRule(selector).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()])
  );
}

function resolveColor(value: string, variables: Map<string, string>): string {
  let resolved = value.replace(/\s*!important$/, "");
  for (let depth = 0; depth < 10; depth += 1) {
    const reference = /^var\((--[\w-]+)\)$/.exec(resolved);
    if (!reference) {
      return resolved;
    }
    resolved = variables.get(reference[1]) ?? "";
  }
  return resolved;
}

function luminance(hex: string): number {
  const channels = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!channels) {
    throw new Error(`Expected a solid #rrggbb color, got "${hex}"`);
  }
  const [red, green, blue] = channels.slice(1).map((channel) => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("design tokens (#699)", () => {
  it("names the three font stacks from the mockups once and uses them for every font", () => {
    const root = cssRule(DARK_THEME);
    expect(root).toContain('--psl-font-display: "Cinzel", "Trajan Pro", Georgia, serif;');
    expect(root).toContain('--psl-font-body: "Cormorant Garamond", Georgia, serif;');
    expect(root).toContain('--psl-font-ui: Inter, "Segoe UI", system-ui, sans-serif;');
    expect(declarations(root, "font-family")).toEqual(["var(--psl-font-ui)"]);

    const hardCodedFamilies = cssRules()
      .filter((rule) => rule.selector !== "@font-face")
      .flatMap((rule) => declarations(rule.body, "font-family"))
      .filter((family) => !/^(var\(--psl-font-(display|body|ui)\)|inherit)$/.test(family));
    expect(hardCodedFamilies).toEqual([]);
    expect(appStyles).not.toContain("monospace");
  });

  it("gives the small stat, filter and date labels one size and letter spacing", () => {
    const root = cssRule(DARK_THEME);
    expect(root).toContain("--psl-label-size: 0.75rem;");
    expect(root).toContain("--psl-section-cap-size: 0.78125rem;");
    expect(root).toContain("--psl-label-tracking: 0.06em;");

    const labels = [
      ".psl-commissioner-season-week-card span",
      ".psl-commissioner-ops-item span,\n.psl-commissioner-dashboard-status dt,\n.psl-commissioner-season-metrics dt",
      ".psl-current-season-message-head span",
      ".psl-current-season-stage span",
      ".psl-current-season-timeline span",
      ".psl-create-season-stage::before",
      ".psl-upcoming-queue-stage span,\n.psl-upcoming-queue-metrics span",
      ".psl-upcoming-collapse-cell span",
      ".psl-season-week-table-cell > span,\n.psl-season-week-player span,\n.psl-season-week-empty-seat,\n.psl-season-week-versus,\n.psl-season-week-match-meta > div > span",
      ".psl-season-info-item dt",
      ".psl-playoff-matchup-label",
      ".psl-admin-role-summary dt",
      ".psl-admin-health-card > span",
      ".psl-home-card-eyebrow,\n.psl-home-card-action",
      ".psl-profile-season-stat dt",
      ".psl-profile-league-stat dt",
      ".psl-profile-history-table th",
      ".psl-vault-search-panel .label",
      ".psl-vault-inline-select-label",
      ".psl-deck-library-table th"
    ];
    // A rule this change touches takes its colors from the theme, so it reads in both themes.
    const colorLiteral = /#[0-9a-f]{3,8}\b|rgba?\(/i;
    for (const selector of labels) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-label-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }

    for (const selector of [".psl-section-kicker", ".psl-profile-season-kicker"]) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-section-cap-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }
  });

  it("colors dialog titles from the theme, so the light theme's cream dialog has dark titles (#665)", () => {
    expect(declarations(cssRule(".psl-vault-modal-header h2"), "color")).toEqual(["var(--text-primary)"]);
  });

  it("draws lining figures everywhere, and digits inside Cinzel text come from Cormorant (#675)", () => {
    expect(declarations(cssRule("body"), "font-variant-numeric")).toEqual(["lining-nums tabular-nums"]);
    const numericVariants = cssRules().flatMap((rule) => declarations(rule.body, "font-variant-numeric"));
    expect(numericVariants.length).toBeGreaterThan(1);
    expect(numericVariants.filter((variant) => variant !== "inherit" && !variant.includes("lining-nums"))).toEqual(
      []
    );
    // Form controls reset the font shorthand, so they take the page's figures explicitly.
    expect(declarations(cssRule("button,\ninput,\nselect,\ntextarea"), "font-variant-numeric")).toEqual(["inherit"]);

    // Cinzel's "1" reads as "I" and it has no other figures; a digits-only Cinzel face draws them from Cormorant.
    const faces = cssRules().filter((rule) => rule.selector === "@font-face");
    const cinzel = faces.find(
      (face) => face.body.includes('font-family: "Cinzel";') && !face.body.includes("unicode-range")
    );
    const cinzelDigits = faces.find(
      (face) => face.body.includes('font-family: "Cinzel";') && face.body.includes("unicode-range: U+0030-0039;")
    );
    expect(cinzelDigits?.body).toContain('url("../assets/fonts/CormorantGaramond-latin.woff2")');
    // Same weight and style as the main face, and defined after it, so the browser joins them into one font.
    expect(declarations(cinzelDigits?.body ?? "", "font-weight")).toEqual(declarations(cinzel?.body ?? "", "font-weight"));
    expect(declarations(cinzelDigits?.body ?? "", "font-style")).toEqual(declarations(cinzel?.body ?? "", "font-style"));
    expect(faces.indexOf(cinzelDigits!)).toBeGreaterThan(faces.indexOf(cinzel!));
  });

  it("gives every disabled button one readable look in both themes, whatever its fill (#685)", () => {
    const disabledButtonRules = cssRules().filter((rule) =>
      /\.button[^,]*(:disabled|\[disabled\]|\[aria-disabled="true"\])/.test(rule.selector.replace(/:not\([^)]*\)/g, ""))
    );
    expect(disabledButtonRules.map((rule) => rule.selector)).toEqual([
      '.button[disabled],\n.button:disabled,\na.button[aria-disabled="true"]'
    ]);

    const body = disabledButtonRules[0].body;
    // Variant fills (Bulma's .button.is-primary[disabled] keeps its gold) must not show through.
    for (const property of ["border-color", "background", "color"]) {
      expect(declarations(body, property)[0], property).toMatch(/^var\(--[\w-]+\) !important$/);
    }
    expect(declarations(body, "opacity")).toEqual(["1 !important"]);

    const dark = themeVariables(DARK_THEME);
    const light = new Map([...dark, ...themeVariables(LIGHT_THEME)]);
    for (const [theme, variables] of [
      ["dark", dark],
      ["light", light]
    ] as const) {
      const text = resolveColor(declarations(body, "color")[0], variables);
      const fill = resolveColor(declarations(body, "background")[0], variables);
      expect(contrast(text, fill), `${theme} theme`).toBeGreaterThanOrEqual(4.5);
      expect(text, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
      expect(fill, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
    }
  });
});

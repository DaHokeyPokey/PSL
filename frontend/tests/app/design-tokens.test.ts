import { fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { RowPager } from "../../src/features/vault/ImportPreviewReview";
import { SourceResultControls } from "../../src/features/vault/VaultCardPresentation";
import { VAULT_DEFAULT_CARD_ORDER, VAULT_DEFAULT_PAGE_SIZE } from "../../src/features/vault/vaultDeckBuilderTypes";
import {
  appStyles,
  browserCascadedValue,
  cascadedValue,
  cssRules,
  declarations,
  DESKTOP_VIEWPORT,
  inheritedValue,
  mediaMatches,
  PHONE_VIEWPORT,
  type Viewport
} from "../cssCascade";

const DARK_THEME = ':root,\n:root[data-psl-theme="dark"]';
const LIGHT_THEME = ':root[data-psl-theme="light"]';
// A rule this change touches takes its colors from the theme, so it reads in both themes.
const colorLiteral = /#[0-9a-f]{3,8}\b|rgba?\(/i;

function cssRule(selector: string): string {
  return cssRules().filter((rule) => rule.selector === selector).pop()?.body ?? "";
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

// Each theme's variables; the light theme sets only what differs from the dark one.
function themes(): [string, Map<string, string>][] {
  const dark = themeVariables(DARK_THEME);
  return [
    ["dark", dark],
    ["light", new Map([...dark, ...themeVariables(LIGHT_THEME)])]
  ];
}

describe("design tokens (#699)", () => {
  it("names the font stacks from the mockups once and uses them for every font", () => {
    const root = cssRule(DARK_THEME);
    expect(root).toContain('--psl-font-display: "Cinzel", "Trajan Pro", Georgia, serif;');
    expect(root).toContain('--psl-font-body: "Cormorant Garamond", Georgia, serif;');
    expect(root).toContain('--psl-font-ui: Inter, "Segoe UI", system-ui, sans-serif;');
    // Rules as they are typed (the Commissioner portal mockup's .ta, #722).
    expect(root).toContain("--psl-font-mono: ui-monospace, Consolas, monospace;");
    expect(declarations(root, "font-family")).toEqual(["var(--psl-font-ui)"]);

    const hardCodedFamilies = cssRules()
      .filter((rule) => rule.selector !== "@font-face")
      .flatMap((rule) => declarations(rule.body, "font-family"))
      .filter((family) => !/^(var\(--psl-font-(display|body|ui|mono)\)|inherit)$/.test(family));
    expect(hardCodedFamilies).toEqual([]);
  });

  it("gives the small stat, filter and date labels one size and letter spacing", () => {
    const root = cssRule(DARK_THEME);
    expect(root).toContain("--psl-label-size: 0.75rem;");
    expect(root).toContain("--psl-section-cap-size: 0.78125rem;");
    expect(root).toContain("--psl-label-tracking: 0.06em;");

    const labels = [
      ".psl-season-info-item dt",
      ".psl-home-week-key h3",
      ".psl-vault-search-panel .label",
      ".psl-vault-inline-select-label"
      // The Vault and deck library tables' headers are the mockup's plain th, untracked (#788).
    ];
    for (const selector of labels) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-label-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }

    // The season page's card labels are the small labels' size (#785); the profile's Insights cap is its mockup's .blk h4
    // (#707).
    for (const [selector, size] of [
      [".psl-season-kicker", "var(--psl-label-size)"],
      [".psl-commissioner-subhead", "var(--psl-section-cap-size)"],
      [".psl-profile-block-title", "var(--psl-section-cap-size)"]
    ]) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual([size]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }
    // Home's section names are the home mockup's .hm-sect, a little larger and wider, and its band's eyebrow the mockup's
    // .hm-eyebrow, smaller and wider (#791): their sizes are in the weight test below.
    expect(declarations(cssRule(".psl-home-section-label"), "letter-spacing")).toEqual(["0.08em"]);
    expect(cssRule(".psl-home-section-label")).not.toMatch(colorLiteral);
    expect(declarations(cssRule(".psl-home-band-eyebrow"), "letter-spacing")).toEqual(["0.1em"]);
    expect(cssRule(".psl-home-band-eyebrow")).not.toMatch(colorLiteral);
  });

  it("keeps the label size on the vault's Display, page and Order by labels, apart from their controls' size", () => {
    render(
      createElement(SourceResultControls, {
        currentPage: 1,
        onOrderChange: vi.fn(),
        onPageChange: vi.fn(),
        onPageSizeChange: vi.fn(),
        order: VAULT_DEFAULT_CARD_ORDER,
        pageSize: VAULT_DEFAULT_PAGE_SIZE,
        rangeText: "1–25 of 60",
        totalPages: 3
      })
    );
    const labels = [...document.querySelectorAll(".psl-vault-inline-select-label")];
    expect(labels.map((label) => label.querySelector("span")?.textContent)).toEqual(["Display", "of 3", "Order by"]);
    for (const label of labels) {
      expect(cascadedValue(label, "font-size")).toBe("var(--psl-label-size)");
      expect(cascadedValue(label, "letter-spacing")).toBe("var(--psl-label-tracking)");
      // The words take the label's size rather than one of their own.
      for (const words of label.querySelectorAll("span")) {
        expect(cascadedValue(words, "font-size")).toBeUndefined();
      }
      // The select keeps its own size and the 36px hit target, and so does the label around it.
      const select = label.querySelector("select")!;
      expect(cascadedValue(select, "font-size")).toBe("0.875rem");
      expect(cascadedValue(select, "min-block-size")).toBe("var(--control-size)");
      expect(cascadedValue(label, "min-block-size")).toBe("var(--control-size)");
    }
  });

  it("draws the profile's win rate, Record and Decks Created values from the theme, so they read in both themes", () => {
    // The rings' numbers and the stat strips' values, since #707.
    for (const selector of [".psl-profile-ring", ".psl-profile-ring small", ".psl-profile-strip dd"]) {
      const rule = cssRule(selector);
      expect(rule, selector).not.toMatch(colorLiteral);
      // The page and panel fills; the light theme's card fill is a see-through cream between the two.
      for (const [theme, variables] of themes()) {
        const text = resolveColor(declarations(rule, "color")[0] ?? "", variables);
        for (const surface of ["var(--bg-primary)", "var(--bg-secondary)"]) {
          expect(contrast(text, resolveColor(surface, variables)), `${selector}, ${theme} ${surface}`).toBeGreaterThanOrEqual(
            4.5
          );
        }
      }
    }
  });

  it("keeps the shared focus ring on the edit toggles, also while the pointer is over them", () => {
    const toggleRules = cssRules().filter((rule) =>
      /\.psl-(profile|profile-sidebar)-edit-button(?![\w-])/.test(rule.selector)
    );
    expect(toggleRules.length).toBeGreaterThan(0);
    for (const rule of toggleRules) {
      for (const property of ["outline", "outline-style", "outline-width"]) {
        const hidden = declarations(rule.body, property).filter((value) => /^(none|0[a-z]*)(\s|$)/.test(value));
        expect(hidden, `${rule.selector} ${property}`).toEqual([]);
      }
    }
    // The ring stands out from the page and panel fills in both themes.
    for (const [theme, variables] of themes()) {
      for (const surface of ["var(--bg-primary)", "var(--bg-secondary)"]) {
        const ring = resolveColor("var(--focus-ring)", variables);
        expect(contrast(ring, resolveColor(surface, variables)), `${theme} ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("colors dialog titles from the theme, so the light theme's cream dialog has dark titles (#665)", () => {
    expect(declarations(cssRule(".psl-vault-modal-header h2"), "color")).toEqual(["var(--text-primary)"]);
  });

  it("draws lining figures everywhere, and digits inside Cinzel text come from Cormorant (#675)", () => {
    expect(declarations(cssRule("body"), "font-variant-numeric")).toEqual(["lining-nums tabular-nums"]);
    const numericVariants = cssRules().flatMap((rule) => declarations(rule.body, "font-variant-numeric"));
    expect(numericVariants.length).toBeGreaterThan(1);
    // Lining figures at one width, so digits line up in columns too.
    expect(
      numericVariants.filter((variant) => variant !== "inherit" && variant !== "lining-nums tabular-nums")
    ).toEqual([]);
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
      '.button[disabled],\n.button:disabled,\n.button[aria-disabled="true"]'
    ]);

    const body = disabledButtonRules[0].body;
    // Variant fills (Bulma's .button.is-primary[disabled] keeps its gold) must not show through.
    for (const property of ["border-color", "background", "color"]) {
      expect(declarations(body, property)[0], property).toMatch(/^var\(--[\w-]+\) !important$/);
    }
    expect(declarations(body, "opacity")).toEqual(["1 !important"]);

    // The mockups' .btn.dis (#890, D-272). No mockup draws a light theme: its text sits between the light muted and
    // disabled text where the mockup's sits between the dark ones, and the fill is the light overlay.
    const mockup: Record<string, { text: string; fill: string; border: string }> = {
      dark: { text: "#a8957a", fill: "#2a201a", border: "rgba(201, 163, 95, 0.24)" },
      light: { text: "#7e6246", fill: "#fffaf0", border: "rgba(90, 55, 28, 0.25)" }
    };
    for (const [theme, variables] of themes()) {
      const text = resolveColor(declarations(body, "color")[0], variables);
      const fill = resolveColor(declarations(body, "background")[0], variables);
      const border = resolveColor(declarations(body, "border-color")[0], variables);
      expect({ text, fill, border }, `${theme} theme`).toEqual(mockup[theme]);
      expect(contrast(text, fill), `${theme} theme`).toBeGreaterThanOrEqual(4.5);
      expect(text, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
      expect(fill, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
    }
  });

  it("gives the import pager's button at either end that disabled look, and keeps it focusable (#685)", () => {
    const onPageChange = vi.fn();
    const disabledFill = "var(--surface-overlay) !important";
    const { rerender } = render(createElement(RowPager, { onPageChange, page: 0, pageSize: 25, total: 60 }));
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });

    for (const [stuck, moving, page] of [
      [previous, next, 0],
      [next, previous, 2]
    ] as const) {
      rerender(createElement(RowPager, { onPageChange, page, pageSize: 25, total: 60 }));
      expect(stuck.getAttribute("aria-disabled")).toBe("true");
      // Hovered or not, it shows the disabled look and cursor.
      for (const states of [[], [":hover", ":focus-visible"]]) {
        expect(cascadedValue(stuck, "background", states)).toBe(disabledFill);
        expect(cascadedValue(stuck, "color", states)).toBe("var(--psl-button-disabled-text) !important");
      }
      expect(cascadedValue(stuck, "cursor")).toBe("default");
      expect(cascadedValue(moving, "background")).not.toBe(disabledFill);
      // aria-disabled, not disabled, so focus stays on it, and the other button still moves.
      stuck.focus();
      expect(document.activeElement).toBe(stuck);
      // Cleared first, so each direction must make its own call.
      onPageChange.mockClear();
      fireEvent.click(moving);
      expect(onPageChange).toHaveBeenCalledTimes(1);
      expect(onPageChange).toHaveBeenCalledWith(1);
    }
  });
});

// The mockups' fonts and buttons (#784, D-213): all 9 mockups share one type and button style.
describe("mockup fonts and buttons (#784)", () => {
  // A selector list's selectors; a comma inside :is(), :not() or :has() stays with its selector.
  function selectors(list: string): string[] {
    const parts = [""];
    let depth = 0;
    for (const character of list) {
      if (character === "," && depth === 0) {
        parts.push("");
        continue;
      }
      depth += character === "(" ? 1 : character === ")" ? -1 : 0;
      parts[parts.length - 1] += character;
    }
    return parts.map((part) => part.trim());
  }

  function sourceFiles(directory = "src"): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      // Only real files: a link or special file isn't source to read.
      return entry.isDirectory() ? sourceFiles(path) : entry.isFile() && /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  // The page classes that sit beside "button" in the markup, so a rule on one of them styles a button.
  function pageButtonClasses(): Set<string> {
    const classes = new Set<string>();
    for (const file of sourceFiles()) {
      for (const [, value] of readFileSync(file, "utf-8").matchAll(/["'`]([^"'`\n]*)["'`]/g)) {
        const tokens = value.split(/\s+/);
        if (tokens.includes("button")) {
          tokens.filter((token) => /^(psl|login)-[\w-]+$/.test(token)).forEach((token) => classes.add(token));
        }
      }
    }
    return classes;
  }

  // Drawn as something other than a mockup button, so they keep their own look.
  const otherComponents = [
    ".psl-avatar-button", // the navbar avatar (the mockups' .avatar)
    ".psl-navbar-burger", // the phone menu toggle
    ".psl-profile-sidebar-item", // the profile's side navigation (Profile redesign, #707)
    ".psl-filter-dropdown-trigger", // a select field (the mockups' .field.select)
    ".psl-filter-clear-option", // a dropdown menu's Clear row
    ".psl-set-filter-expand" // a set group's disclosure arrow
  ];

  function renderButtons(markup: string): (id: string) => Element {
    document.body.innerHTML = markup;
    return (id) => document.getElementById(id)!;
  }

  it("keeps no style for a season page or portal piece that no page draws (#722)", () => {
    const drawn = new Set(sourceFiles().flatMap((file) => readFileSync(file, "utf-8").match(/psl-[\w-]+/g) ?? []));
    const styled = new Set(
      [...appStyles.matchAll(/\.(psl-(?:commissioner|upcoming|create-season|current-season|card-pool|inline-search)[\w-]*)/g)].map(
        ([, name]) => name
      )
    );
    expect([...styled].filter((name) => !drawn.has(name))).toEqual([]);
    // Nor a portal class name without a style.
    expect([...drawn].filter((name) => name.startsWith("psl-commissioner-") && !styled.has(name))).toEqual([]);
  });

  // The sidebar, the old season panels and tiles went with the redesign (#707), and so did the rows the shared
  // NotificationItem and the moved deck matches panel replaced.
  it("keeps no Profile style that no page draws, and styles every Profile class a page draws (#707)", () => {
    const drawn = new Set(sourceFiles().flatMap((file) => readFileSync(file, "utf-8").match(/psl-[\w-]+/g) ?? []));
    const styled = new Set(
      [...appStyles.matchAll(/\.(psl-(?:profile-|deck-matches|home-notification-|notification-)[\w-]*)/g)].map(
        ([, name]) => name
      )
    );
    expect([...styled].filter((name) => !drawn.has(name))).toEqual([]);
    expect([...drawn].filter((name) => /^psl-(profile-|deck-matches|notification-)/.test(name) && !styled.has(name))).toEqual(
      []
    );
  });

  it("loads Cinzel from 400 to 900, both faces, and Cormorant from 300 to 700, as the mockups do", () => {
    const faces = cssRules().filter((rule) => rule.selector === "@font-face");
    const weights = (family: string) =>
      faces.filter((face) => face.body.includes(`font-family: "${family}";`)).map((face) => declarations(face.body, "font-weight"));
    // The digits face (#675) keeps the main face's range, so the browser still joins them.
    expect(weights("Cinzel")).toEqual([["400 900"], ["400 900"]]);
    expect(weights("Cormorant Garamond")).toEqual([["300 700"]]);
  });

  it("draws nothing at 800 or 900, and Cormorant never above 700", () => {
    const heavy = cssRules()
      .filter((rule) => rule.selector !== "@font-face")
      .filter((rule) => declarations(rule.body, "font-weight").some((weight) => /^(800|900|bolder)\b/.test(weight)))
      .map((rule) => rule.selector);
    expect(heavy).toEqual([]);
    const heavyCormorant = cssRules()
      .filter((rule) => declarations(rule.body, "font-family").includes("var(--psl-font-body)"))
      .filter((rule) => declarations(rule.body, "font-weight").some((weight) => Number.parseInt(weight, 10) > 700))
      .map((rule) => rule.selector);
    expect(heavyCormorant).toEqual([]);
  });

  it("gives the Cinzel and Cormorant rules their mockup elements' weights and sizes", () => {
    // [selector, weight, size]: no weight leaves the element's own; no size leaves the rule's size unchecked.
    const fontRules: [string, string | undefined, string | undefined][] = [
      // Labels and kickers, like the mockups' .mcard .k and .hm-k: Cinzel regular.
      [".psl-season-kicker", "400", "var(--psl-label-size)"],
      [".psl-commissioner-subhead", "400", "var(--psl-section-cap-size)"],
      // The Admin and Profile mockups' .blk h4 and the Edit roles popover's h5 (#712, #707).
      [".psl-admin-cap", "600", "var(--psl-section-cap-size)"],
      [".psl-profile-block-title", "600", "var(--psl-section-cap-size)"],
      [".psl-admin-popover h5", "700", "0.8125rem"],
      [".psl-home-band-eyebrow", "400", "0.71875rem"],
      [".psl-home-section-label", "400", "0.8125rem"],
      [".psl-home-week-key h3", "400", "var(--psl-label-size)"],
      [".psl-vault-inline-select-label", "400", "var(--psl-label-size)"],
      [".psl-vault-mana-choice", "400", undefined],
      [".psl-folder-tab", "400", undefined],
      // Copy, like the sign-in card's .ac-sub: Cormorant regular. The profile's labels are Inter (#707).
      [".psl-auth-card .psl-auth-sub", "400", "1.0625rem"],
      // Panel titles, like the mockups' .ph3: Cinzel regular at 15px.
      [".psl-season-panel-title", "400", "0.9375rem"],
      [".psl-vault-pane-heading", "400", "0.9375rem"],
      [".psl-vault-page .psl-library-heading-title", "400", "0.9375rem"],
      // Table headers, like the mockups' th: 600.
      [".psl-deck-library-table th", "600", "var(--psl-label-size)"],
      // Values and button-like text, like the profile's .strip b, .kv2 b and .bigav .cam: 600, and 500 under the win rate.
      [".psl-profile-avatar-overlay", "600", "0.71875rem"],
      [".psl-profile-strip dd", "600", "1.25rem"],
      [".psl-profile-kv dd", "600", "0.9375rem"],
      [".psl-profile-ring small", "500", "0.65625rem"],
      // Page, band and card titles, names, scores and counts: 700.
      [".psl-season-emblem,\n.psl-home-band-emblem", "700", "0.9375rem"],
      [".psl-season-band-name", "700", "1.5rem"],
      [".psl-season-champion-name", "700", "1.125rem"],
      [".psl-match-player-name b", "700", "1.375rem"],
      [".psl-match-score", "700", "2.25rem"],
      [".psl-navbar-page-title", "700", "clamp(0.9375rem, 2vw, 1.375rem)"],
      [".psl-home-hero-name", "700", "1.625rem"],
      [".psl-home-tile-title", "700", "1rem"],
      [".psl-profile-name h2", "700", "1.625rem"],
      [".psl-profile-ring > span", "700", "1rem"],
      [".psl-profile-streak-chip", "700", undefined],
      [".psl-vault-search-card-image-empty", "700", "0.71875rem"],
      [".psl-card-inspector .psl-card-inspector-name", "700", "1.35rem"],
      [".psl-card-inspector .psl-card-inspector-part-name", "700", "1.1rem"],
      [".psl-source-home-card,\n.psl-deck-home-card", "700", undefined],
      [".psl-deck-builder-header h2", "700", "1.25rem"],
      [".psl-deck-box-card-name", "700", "0.875rem"],
      [".psl-card-image-fallback-name", "700", "0.71875rem"]
    ];
    for (const [selector, weight, size] of fontRules) {
      // The rule that sets its font, not a phone layout's later size for it; a heading takes Cinzel from the shared
      // heading rule, so its own rule is the one with its selector.
      const rule =
        cssRules().find(
          (candidate) =>
            candidate.selector === selector && /var\(--psl-font-(display|body)\)/.test(candidate.body)
        )?.body ?? cssRule(selector);
      expect(rule, selector).not.toBe("");
      expect(declarations(rule, "font-weight"), selector).toEqual(weight ? [weight] : []);
      if (size) {
        expect(declarations(rule, "font-size"), selector).toEqual([size]);
      }
    }
  });

  it("draws every .button as the mockups' .btn, with their small, in-line, icon and ghost sizes", () => {
    const byId = renderButtons(`
      <button class="button" id="default">Season rules</button>
      <button class="button is-small" id="small">Weekly Add</button>
      <button class="button psl-button-inline" id="inline">Search</button>
      <button class="button psl-button-icon" id="icon">⋯</button>
      <button class="button is-small psl-button-icon" id="pager">‹</button>
      <button class="button is-ghost" id="ghost">Cancel</button>
      <button class="button is-primary" id="primary">Save</button>
      <button class="button is-primary is-medium" id="medium">Continue season</button>`);
    expect(cssRule(DARK_THEME)).toContain("--control-size: 2.25rem;");

    const button = byId("default");
    expect(cascadedValue(button, "min-block-size")).toBe("var(--control-size)");
    expect(cascadedValue(button, "padding")).toBe("0 0.875rem");
    expect(cascadedValue(button, "gap")).toBe("0.4375rem");
    expect(cascadedValue(button, "border-radius")).toBe("var(--radius-control)");
    expect(cascadedValue(button, "font-family")).toBe("var(--psl-font-display)");
    expect(cascadedValue(button, "font-size")).toBe("0.8125rem");
    expect(cascadedValue(button, "font-weight")).toBe("600");
    expect(cascadedValue(button, "letter-spacing")).toBe("0.03em");

    // Small and in-line buttons keep their sizes: #684's 44px floor gave every button full size.
    expect(cascadedValue(byId("small"), "min-block-size")).toBe("1.875rem");
    expect(cascadedValue(byId("small"), "font-size")).toBe("0.75rem");
    expect(cascadedValue(byId("small"), "padding")).toBe("0 0.625rem");
    expect(cascadedValue(byId("inline"), "min-block-size")).toBe("1.75rem");
    expect(cascadedValue(byId("inline"), "height")).toBe("1.75rem");
    expect(cascadedValue(byId("inline"), "font-size")).toBe("0.75rem");
    // Icon buttons are square: 36px, and 30px for a pager's small ones.
    expect(cascadedValue(byId("icon"), "width")).toBe("var(--control-size)");
    expect(cascadedValue(byId("icon"), "padding")).toBe("0");
    expect(cascadedValue(byId("icon"), "justify-content")).toBe("center");
    // A crowded row doesn't squeeze it out of square.
    expect(cascadedValue(byId("icon"), "flex-shrink")).toBe("0");
    expect(cascadedValue(byId("pager"), "width")).toBe("1.875rem");
    expect(cascadedValue(byId("pager"), "min-block-size")).toBe("1.875rem");

    const ghost = byId("ghost");
    expect(cascadedValue(ghost, "padding")).toBe("0 0.375rem");
    expect(cascadedValue(ghost, "font-family")).toBe("var(--psl-font-ui)");
    expect(cascadedValue(ghost, "font-size")).toBe("0.84375rem");
    expect(cascadedValue(ghost, "font-weight")).toBe("500");
    expect(cascadedValue(ghost, "letter-spacing")).toBe("0");

    // The primary button keeps .btn's 1px border, which Bulma's primary drops, and its large size is the home band's 40px
    // .btn.primary (#791).
    expect(browserCascadedValue(byId("primary"), ["border-width", "border"])).toBe("1px");
    expect(cascadedValue(byId("medium"), "min-block-size")).toBe("2.5rem");
    expect(cascadedValue(byId("medium"), "padding")).toBe("0 1.125rem");
    expect(cascadedValue(byId("medium"), "font-size")).toBe("0.875rem");

    // No minimum that would cancel those sizes again.
    expect(cssRules().flatMap((rule) => declarations(rule.body, "font-size")).filter((size) => size.includes("max("))).toEqual(
      []
    );
  });

  it("keeps icon buttons 36px and 30px square, also as a menu's summary", () => {
    const byId = renderButtons(`
      <details class="psl-active-deck-menu"><summary class="button psl-button-icon" id="more">⋯</summary></details>
      <details class="psl-deck-library-columns"><summary class="button psl-vault-toolbar-button" id="columns">Columns</summary></details>
      <button class="button psl-button-icon" id="icon">⋯</button>
      <button class="button is-small psl-button-icon" id="pager">‹</button>`);
    // A details element's summary sits in the browser's own slot, so it doesn't inherit Bulma's border-box from <html>,
    // and the 1px border made the ⋯ 38px. With border-box the rendered size is the width and minimum height below.
    for (const id of ["more", "columns", "icon", "pager"]) {
      expect(browserCascadedValue(byId(id), "box-sizing"), id).toBe("border-box");
    }
    for (const [id, size] of [
      ["more", "var(--control-size)"],
      ["icon", "var(--control-size)"],
      ["pager", "1.875rem"]
    ]) {
      expect(cascadedValue(byId(id), ["width", "inline-size"]), id).toBe(size);
      expect(cascadedValue(byId(id), ["min-block-size", "min-height"]), id).toBe(size);
      expect(cascadedValue(byId(id), ["height", "block-size"]), id).toBeUndefined();
      expect(cascadedValue(byId(id), ["padding", "padding-block", "padding-top", "padding-bottom"]), id).toBe("0");
    }
    expect(cssRule(DARK_THEME)).toContain("--control-size: 2.25rem;");
  });

  it("sizes fields, tabs and menu items as the mockups draw them, and nothing below a 24px target", () => {
    const byId = renderButtons(`
      <input class="input" id="input" />
      <div class="select"><select id="select"></select></div>
      <input class="input is-small" id="small-input" />
      <div class="select is-small"><select id="small-select"></select></div>
      <button role="tab" id="tab">Disputes</button>
      <button role="menuitem" id="item">Log out</button>
      <button id="plain">Open</button>`);
    for (const id of ["input", "select"]) {
      expect(cascadedValue(byId(id), "min-block-size"), id).toBe("var(--control-size)");
      expect(cascadedValue(byId(id), "font-size"), id).toBe("0.875rem");
    }
    // Small fields, like the mockups' results bar and pager fields: 30px with 13px text, and the field's corners.
    // Bulma's own small-field rules count here: its 2.5em height and small radius beat a plain .input rule.
    for (const id of ["small-input", "small-select"]) {
      expect(browserCascadedValue(byId(id), ["min-block-size", "min-height"]), id).toBe("1.875rem");
      expect(browserCascadedValue(byId(id), ["height", "block-size"]), id).toBe("1.875rem");
      expect(browserCascadedValue(byId(id), "font-size"), id).toBe("0.8125rem");
      expect(browserCascadedValue(byId(id), "border-radius"), id).toBe("var(--radius-control)");
    }
    expect(cascadedValue(byId("tab"), "min-block-size")).toBe("1.75rem");
    expect(cascadedValue(byId("tab"), "font-size")).toBe("0.8125rem");
    expect(cascadedValue(byId("item"), "min-block-size")).toBe("1.875rem");
    expect(cascadedValue(byId("item"), "font-size")).toBe("0.84375rem");
    // A plain button keeps its text's size and is as tall as a mockup button.
    expect(cascadedValue(byId("plain"), "min-block-size")).toBe("var(--control-size)");
    expect(cascadedValue(byId("plain"), "font-size")).toBe("inherit");

    // WCAG 2.2 AA: no rule lowers a button, field, tab or menu item's minimum height under 24px. Every one of them has a
    // minimum from the rules above (a checkbox 24px), and a height can't go below it.
    expect(cssRule('input[type="checkbox"]')).toContain("min-block-size: 1.5rem;");
    const control = /(^|[\s>+~(,])(button|input|select|textarea)(?![\w-])|\.(button|input|textarea)(?![\w-])|\[role="(button|tab|menuitem)"\]/;
    const tooSmall = cssRules()
      .filter((rule) => control.test(rule.selector))
      .flatMap((rule) =>
        ["min-height", "min-block-size"].flatMap((property) =>
          declarations(rule.body, property).map((value) => `${rule.selector} ${property}: ${value}`)
        )
      )
      .filter((declaration) => {
        const size = /: ([\d.]+)(rem|px)?$/.exec(declaration);
        return size !== null && Number(size[1]) * (size[2] === "rem" ? 16 : 1) < 24;
      });
    expect(tooSmall).toEqual([]);
  });

  it("draws every field and field-like trigger as the mockups' .field, in both themes", () => {
    renderButtons(`
      <input class="input" id="input" />
      <input id="date" type="date" />
      <div class="select"><select id="select"></select></div>
      <textarea class="textarea" id="textarea"></textarea>
      <div class="psl-vault-search-panel"><div class="psl-filter-dropdown">
        <button class="button psl-filter-dropdown-trigger" id="filter" type="button"><span>Set</span></button>
      </div></div>
      <select class="psl-vault-inline-select psl-vault-order-select" id="sort"></select>
      <select class="psl-vault-inline-select psl-vault-page-size-select" id="show"></select>
      <select class="select psl-vault-inline-select psl-active-deck-switch" id="deck"></select>
      <div class="psl-commissioner-field"><div class="psl-filter-dropdown">
        <button class="psl-set-picker-trigger" id="sets" type="button"><span>Foundations (FDN)</span></button>
        <div class="psl-filter-dropdown-menu"><div class="control psl-set-filter-search"><input class="input" id="set-search" /></div></div>
      </div></div>
      <div class="psl-commissioner-field"><div class="select"><select id="season-select"></select></div></div>
      <label class="psl-admin-toolbar-field"><input class="input" id="invite-email" /></label>
      <span class="select psl-admin-module-field"><select id="module"></select></span>
      <div class="psl-sandbox-toolbar"><div class="select"><select id="sandbox"></select></div></div>
      <input class="input psl-profile-sidebar-input" id="username" />
      <div class="select psl-profile-sidebar-select"><select id="title"></select></div>`);
    // [properties, value]: a shorthand and its longhands count together, so whichever wins in the browser is checked.
    const look: [string[], string][] = [
      [["font-family", "font"], "var(--psl-font-ui)"],
      [["font-size"], "0.875rem"],
      [["font-weight"], "400"],
      [["letter-spacing"], "0"],
      [["border", "border-color", "border-width", "border-style"], "1px solid var(--border-color)"],
      [["border-radius"], "var(--radius-control)"],
      [["background", "background-color"], "var(--field-bg)"],
      [["color"], "var(--text-primary)"],
      [["min-block-size", "min-height"], "var(--control-size)"]
    ];
    const fields = [...document.body.querySelectorAll("[id]")];
    const differences: string[] = [];
    try {
      for (const theme of ["dark", "light"]) {
        // Light-theme rules match only under the light theme's root.
        document.documentElement.setAttribute("data-psl-theme", theme);
        for (const field of fields) {
          // At rest, and under the pointer or keyboard focus (one pass with both, so a rule for either counts).
          for (const states of [[], [":hover", ":focus-visible"]]) {
            for (const [properties, value] of look) {
              // The pointer and the keyboard may light the border; the rest stays the field's. A textarea keeps
              // Bulma's taller minimum, room for a few lines.
              const skipped =
                (states.length > 0 && properties[0] === "border") ||
                (field.localName === "textarea" && properties[0] === "min-block-size");
              const actual = browserCascadedValue(field, properties, states);
              if (actual !== value && !skipped) {
                differences.push(`${field.id}${states.join("")} (${theme}) ${properties[0]}: ${actual}`);
              }
            }
          }
        }
      }
    } finally {
      document.documentElement.removeAttribute("data-psl-theme");
    }
    expect(differences).toEqual([]);

    // The mockups' field colors in the dark theme, and readable text in both.
    const [[, dark], [, light]] = themes();
    expect(resolveColor("var(--field-bg)", dark)).toBe("#120e0b");
    expect(resolveColor("var(--border-color)", dark)).toBe("rgba(201, 163, 95, 0.24)");
    expect(resolveColor("var(--text-primary)", dark)).toBe("#f4e6c8");
    for (const [theme, variables] of [
      ["dark", dark],
      ["light", light]
    ] as const) {
      expect(
        contrast(resolveColor("var(--text-primary)", variables), resolveColor("var(--field-bg)", variables)),
        theme
      ).toBeGreaterThanOrEqual(4.5);
    }
    // Matching every field against every rule takes a couple of seconds, more when the whole suite runs at once.
  }, 15000);

  it("fills the shared button variants from the theme, readable in both themes", () => {
    const byId = renderButtons(`
      <button class="button" id="default">Season rules</button>
      <button class="button is-light" id="light">Back</button>
      <button class="button is-primary" id="primary">Weekly Add</button>
      <button class="button" aria-pressed="true" id="on">⋯</button>
      <button class="button is-ghost" id="ghost">Cancel</button>
      <button class="button is-danger is-outlined" id="danger">Cancel season</button>`);
    // [background, border, text]; a see-through fill reads against the panel behind it.
    const fills: Record<string, [string, string, string]> = {
      default: ["var(--bg-secondary)", "var(--border-color-strong)", "var(--text-primary)"],
      light: ["var(--bg-secondary)", "var(--border-color-strong)", "var(--text-primary)"],
      primary: ["var(--accent-gold)", "var(--accent-gold)", "var(--interactive-text)"],
      on: ["var(--psl-gold-soft)", "var(--accent-gold)", "var(--accent-gold-hover)"],
      ghost: ["transparent", "transparent", "var(--text-secondary)"],
      danger: ["var(--bg-secondary)", "var(--danger-border)", "var(--danger-text)"]
    };
    for (const [id, [background, border, text]] of Object.entries(fills)) {
      expect(cascadedValue(byId(id), "background"), id).toBe(background);
      expect(cascadedValue(byId(id), "border-color"), id).toBe(border);
      expect(cascadedValue(byId(id), "color"), id).toBe(text);
      // Its colors come from the theme, so the light theme has its own.
      expect(`${background} ${border} ${text}`, id).not.toMatch(colorLiteral);
    }
    for (const [theme, variables] of themes()) {
      for (const [id, [background, , text]] of Object.entries(fills)) {
        const behind = /^var\(--(bg-secondary|accent-gold)\)$/.test(background) ? background : "var(--bg-secondary)";
        expect(
          contrast(resolveColor(text, variables), resolveColor(behind, variables)),
          `${id}, ${theme} theme`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The pointer and the keyboard both show which button they are on, over Bulma's blue focus border and glow, and the
    // focus outline stays.
    for (const state of [":hover", ":focus-visible"]) {
      expect(browserCascadedValue(byId("default"), ["border-color", "border"], [state]), state).toBe("var(--accent-gold)");
    }
    for (const id of Object.keys(fills)) {
      expect(browserCascadedValue(byId(id), "box-shadow", [":focus-visible"]), id).toBe("none");
      expect(browserCascadedValue(byId(id), ["outline", "outline-style"], [":focus-visible"]), id).toBe(
        "2px solid var(--focus-ring)"
      );
    }
    // ...without taking over a variant's or another component's own hover, or turning a link button's text link-blue.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button class="button psl-set-filter-expand" id="expand">▸</button>
       <button class="button psl-avatar-button" id="avatar">AB</button>
       <a class="button" href="/seasons" id="link">Back to season page</a>`
    );
    for (const state of [":hover", ":focus-visible"]) {
      expect(browserCascadedValue(byId("expand"), "border-color", [state]), state).toBe("transparent");
      expect(browserCascadedValue(byId("avatar"), "border-color", [state]), state).toBe("var(--psl-green)");
      expect(browserCascadedValue(byId("ghost"), "border-color", [state]), state).toBe("transparent");
      expect(browserCascadedValue(byId("link"), "color", [state]), state).toBe("var(--text-primary)");
    }
  });

  it("keeps each other component's own look over the shared button style, and a photo fills the avatar", () => {
    // The shared .button rule sits later in app.css than some of these, so a plain class rule of theirs loses to it.
    const look = [
      ["padding"],
      ["border-color", "border"],
      ["border-radius"],
      ["background", "background-color"],
      ["color"],
      ["font-size", "font"],
      ["font-weight", "font"]
    ];
    const differences: string[] = [];
    try {
      for (const theme of ["dark", "light"]) {
        document.documentElement.setAttribute("data-psl-theme", theme);
        for (const name of otherComponents.filter((component) => component !== ".psl-filter-dropdown-trigger")) {
          const element = renderButtons(`<button class="button ${name.slice(1)}" id="component">AB</button>`)("component");
          // Its own rules name it alone or with .button; the last value they give is the one it should show.
          const own = cssRules().filter((rule) =>
            selectors(rule.selector).some((selector) => selector === name || selector === `.button${name}`)
          );
          for (const properties of look) {
            const expected = own.flatMap((rule) => declarations(rule.body, properties)).pop();
            const actual = browserCascadedValue(element, properties);
            if (expected !== undefined && actual !== expected) {
              differences.push(`${name} (${theme}) ${properties[0]}: ${actual}, its own ${expected}`);
            }
          }
        }
      }
    } finally {
      document.documentElement.removeAttribute("data-psl-theme");
    }
    expect(differences).toEqual([]);

    // The set group's disclosure arrow is a bare 36px target: no padding from the shared style, said outright (D-222).
    const arrow = renderButtons(`<button class="button psl-set-filter-expand" id="expand">▸</button>`)("expand");
    expect(browserCascadedValue(arrow, ["padding", "padding-left", "padding-inline"])).toBe("0");

    // The navbar avatar with a photo, as AppShell draws it in its navbar item: no padding and no navbar image cap, so the
    // square photo fills the 40px button inside its border (38×38) instead of a 10×28 strip or a 38×28 oval. Its
    // corners follow the button's 8px ones (#790). In both themes, as a light-theme rule could undo it (D-222).
    const byId = renderButtons(`
      <div class="navbar-item"><div class="psl-profile-menu"><button class="button psl-avatar-button" id="avatar">
        <img alt="" class="psl-avatar-image" id="photo" src="/api/profile/avatar.png" />
      </button></div></div>`);
    try {
      for (const theme of ["dark", "light"]) {
        document.documentElement.setAttribute("data-psl-theme", theme);
        expect(browserCascadedValue(byId("avatar"), ["padding", "padding-left", "padding-inline"]), theme).toBe("0");
        expect(browserCascadedValue(byId("avatar"), "box-sizing"), theme).toBe("border-box");
        expect(browserCascadedValue(byId("avatar"), ["width", "inline-size"]), theme).toBe("2.5rem");
        expect(browserCascadedValue(byId("avatar"), ["height", "block-size"]), theme).toBe("2.5rem");
        expect(browserCascadedValue(byId("avatar"), "border-radius"), theme).toBe("8px");
        expect(browserCascadedValue(byId("photo"), ["width", "inline-size"]), theme).toBe("100%");
        expect(browserCascadedValue(byId("photo"), ["height", "block-size"]), theme).toBe("100%");
        expect(browserCascadedValue(byId("photo"), "object-fit"), theme).toBe("cover");
        expect(browserCascadedValue(byId("photo"), "border-radius"), theme).toBe("7px");
        // Bulma caps a navbar item's images at 1.75rem.
        expect(browserCascadedValue(byId("photo"), ["max-height", "max-block-size"]), theme).toBe("none");
      }
    } finally {
      document.documentElement.removeAttribute("data-psl-theme");
    }
  });

  it("keeps the Home band's buttons readable in the light theme, where the band stays dark", () => {
    const light = themes()[1][1];
    const band = new Map([...light, ...themeVariables(':root[data-psl-theme="light"] .psl-home-band')]);
    // Try again is a default button, Continue season a primary one.
    for (const [text, fill] of [
      ["var(--text-primary)", "var(--bg-secondary)"],
      ["var(--interactive-text)", "var(--accent-gold)"]
    ]) {
      expect(contrast(resolveColor(text, band), resolveColor(fill, band)), `${text} on ${fill}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps one button style: page rules only place their buttons, and the Vault's copies are gone (D-211)", () => {
    const vaultCopies = [
      "psl-vault-row-button",
      "psl-vault-primary-button",
      "psl-vault-icon-button",
      "psl-vault-page-button",
      "psl-vault-danger-button"
    ];
    expect(vaultCopies.filter((name) => appStyles.includes(`.${name}`))).toEqual([]);
    expect(
      sourceFiles().filter((file) => vaultCopies.some((name) => readFileSync(file, "utf-8").includes(name)))
    ).toEqual([]);

    // A button's size, weight and fill belong to the shared style.
    const look = [
      "background",
      "background-color",
      "border",
      "border-color",
      "color",
      "font-family",
      "font-size",
      "font-weight",
      "letter-spacing",
      "line-height",
      "height",
      "min-height",
      "min-block-size",
      "padding",
      "padding-inline",
      "padding-left",
      "padding-right"
    ];
    const shared =
      /^a?\.button(\.is-[\w-]+|\.psl-button-[\w-]+|\[(disabled|aria-disabled="true"|aria-pressed="true")\]|:(hover|focus-visible|active|disabled)|:(not|where)\([^)]*\))*$/;
    // The selector's last compound: a combinator inside :where() or :not() doesn't start one.
    const subjectOf = (selector: string) => {
      let depth = 0;
      let start = 0;
      [...selector].forEach((character, index) => {
        depth += character === "(" ? 1 : character === ")" ? -1 : 0;
        if (depth === 0 && /[\s>+~]/.test(character)) {
          start = index + 1;
        }
      });
      return selector.slice(start);
    };
    const classes = pageButtonClasses();
    const offenders = cssRules().flatMap((rule) => {
      const pageButtons = selectors(rule.selector).filter((selector) => {
        const subject = subjectOf(selector);
        const isButton =
          /\.button(?![\w-])/.test(subject) ||
          [...subject.matchAll(/\.([\w-]+)/g)].some(([, name]) => classes.has(name));
        return isButton && !shared.test(selector) && !otherComponents.some((name) => subject.includes(name));
      });
      const set = look.filter((property) => declarations(rule.body, property).length > 0);
      return pageButtons.length > 0 && set.length > 0 ? [`${pageButtons.join(", ")}: ${set.join(", ")}`] : [];
    });
    expect(offenders).toEqual([]);
  });
});

describe("app header, phone menu and shared pieces (#790)", () => {
  // AppShell's top bar for a signed-in player on Home, with its menu open, and the page frame under it.
  const shell = `
    <nav class="navbar league-navbar psl-navbar psl-navbar-page" id="nav">
      <div class="navbar-brand" id="brand">
        <a class="navbar-item psl-navbar-brand-link" href="/home" id="logo-link">
          <img alt="PSL league symbol" class="psl-navbar-brand-image" id="logo" src="/psl-symbol.png" />
        </a>
        <button class="button psl-navbar-burger" id="burger" type="button"><span>☰</span></button>
      </div>
      <h1 class="psl-navbar-page-title league-title" id="title">
        <span class="psl-navbar-title-long" id="title-long">Progressive Sealed League</span>
        <span class="psl-navbar-title-short" id="title-short">PSL</span>
      </h1>
      <div class="navbar-menu is-active" id="menu">
        <div class="navbar-start is-open" id="links">
          <a aria-current="page" class="navbar-item" href="/home" id="current">Home</a>
          <a class="navbar-item" href="/profile" id="link">Profile</a>
          <a class="navbar-item" href="/seasons/season-1" id="season">Season</a>
        </div>
        <div class="navbar-end" id="end"><div class="navbar-item" id="avatar-item"><div class="psl-profile-menu">
          <button class="button psl-avatar-button" id="avatar"><span class="psl-avatar-initials">D</span></button>
        </div></div></div>
      </div>
    </nav>
    <main class="psl-main" id="main"><div class="container" id="frame">
      <section class="section psl-page-section" id="section"></section>
    </div></main>`;

  function look(markup: string, viewport: Viewport) {
    document.body.innerHTML = markup;
    return (id: string, property: string | string[], states: string[] = []) =>
      browserCascadedValue(document.getElementById(id)!, property, states, viewport);
  }

  // Each [element, property, value] the element doesn't show. A border color may come from a 1px solid border.
  function differences(
    markup: string,
    viewport: Viewport,
    expected: Array<[string, string | string[], string | undefined]>
  ): string[] {
    const value = look(markup, viewport);
    return expected.flatMap(([id, property, want]) => {
      const cascaded = value(id, property);
      const actual = property[0] === "border-color" ? cascaded?.replace(/^1px solid /, "") : cascaded;
      return actual === want ? [] : [`${id} ${String(property)}: ${actual}, wants ${want}`];
    });
  }

  it("counts a @media rule only at the widths it names, so a phone rule never wins on the desktop (D-222)", () => {
    expect(mediaMatches("@media screen and (max-width: 768px)", PHONE_VIEWPORT)).toBe(true);
    expect(mediaMatches("@media screen and (max-width: 768px)", DESKTOP_VIEWPORT)).toBe(false);
    expect(mediaMatches("@media print,screen and (min-width:769px)", PHONE_VIEWPORT)).toBe(false);
    expect(mediaMatches("@media print,screen and (min-width:769px)", DESKTOP_VIEWPORT)).toBe(true);
    // Either query of a list will do: a 390px phone is under 480px wide, a 1440×900 desktop under neither.
    expect(mediaMatches("@media screen and (max-width: 480px), screen and (max-height: 480px)", PHONE_VIEWPORT)).toBe(
      true
    );
    expect(mediaMatches("@media screen and (max-width: 480px), screen and (max-height: 480px)", DESKTOP_VIEWPORT)).toBe(
      false
    );
    expect(mediaMatches("@media screen and (min-width:1024px) and (max-width:1215px)", DESKTOP_VIEWPORT)).toBe(false);
    expect(mediaMatches("@media (prefers-reduced-motion: reduce)", DESKTOP_VIEWPORT)).toBe(false);
    expect(() => mediaMatches("@media (orientation: portrait)", DESKTOP_VIEWPORT)).toThrow(/orientation/);
    // The phone's menu button rule sits later in app.css than the rule that hides it on wider screens.
    const value = look(`<nav class="psl-navbar"><button class="button psl-navbar-burger" id="burger"></button></nav>`, DESKTOP_VIEWPORT);
    expect(value("burger", "display")).toBe("none");
    expect(browserCascadedValue(document.getElementById("burger")!, "display", [], PHONE_VIEWPORT)).toBe("inline-flex");
  });

  it("draws the desktop top bar as the mockups' 60px header: 38px logo, 15px links, square-cornered avatar", () => {
    expect(
      differences(shell, DESKTOP_VIEWPORT, [
        ["nav", ["min-height"], "var(--psl-header-height)"],
        ["nav", ["padding"], "0 1rem"],
        ["nav", ["background", "background-color"], "var(--psl-header-bg)"],
        ["nav", ["backdrop-filter"], undefined],
        ["nav", ["column-gap", "gap"], "1.375rem"],
        ["logo-link", ["padding"], "0"],
        ["logo-link", ["min-width"], undefined],
        ["logo", ["width"], "2.375rem"],
        ["logo", ["height"], "2.375rem"],
        ["burger", "display", "none"],
        ["title", "letter-spacing", "0.03em"],
        ["title", "text-shadow", "none"],
        ["title-short", "display", "none"],
        ["links", ["column-gap", "gap"], "1.375rem"],
        ["link", ["padding"], "1.1875rem 0 1.0625rem"],
        ["link", ["font-size", "font"], "0.9375rem"],
        ["current", "border-bottom-color", "var(--accent-gold)"],
        ["avatar-item", ["padding"], "0"],
        ["avatar", ["width"], "2.5rem"],
        ["avatar", "border-radius", "8px"],
        ["avatar", ["border-color", "border"], "var(--border-color-strong)"],
        ["avatar", ["background", "background-color"], "transparent"],
        ["avatar", "color", "var(--text-primary)"],
        ["avatar", ["font-family", "font"], "var(--psl-font-display)"],
        ["avatar", ["font-size", "font"], "1rem"],
        ["avatar", ["font-weight", "font"], "700"]
      ])
    ).toEqual([]);
    // No unread badge on the Profile link (#697's count stays on Home and the Profile page).
    expect(appStyles).not.toContain(".psl-navbar .navbar-item .psl-home-badge");
  });

  it("keeps the compact phone header through 1023px, Bulma's navbar breakpoint, and the desktop row from 1024px (AID-703)", () => {
    const closed = shell.replace("navbar-start is-open", "navbar-start");
    for (const viewport of [
      { height: 900, width: 768 },
      { height: 900, width: 769 },
      { height: 390, width: 844 },
      { height: 768, width: 1023 }
    ]) {
      // One 60px row: the burger, the title and the avatar; the links only in the menu the burger opens.
      expect(
        differences(closed, viewport, [
          ["nav", ["min-height"], "var(--psl-header-height)"],
          ["nav", "display", "grid"],
          ["nav", "grid-template-columns", "auto minmax(0, 1fr) auto"],
          ["brand", "align-items", "center"],
          ["brand", "min-height", "0"],
          ["logo-link", "display", "none"],
          ["burger", "display", "inline-flex"],
          ["title", "position", undefined],
          ["title", "grid-column", "2"],
          ["menu", "grid-column", "3"],
          ["menu", "box-shadow", "none"],
          ["links", "display", "none"],
          ["end", "display", "flex"]
        ]),
        `${viewport.width}px`
      ).toEqual([]);
      expect(
        differences(shell, viewport, [
          ["links", "position", "absolute"],
          ["links", "top", "calc(var(--psl-header-height) + 0.75rem)"],
          ["season", "display", "block"],
          ["season", ["padding"], "0.625rem"],
          ["season", ["font-family", "font"], "var(--psl-font-display)"]
        ]),
        `${viewport.width}px, open`
      ).toEqual([]);
    }
    const desktop = look(closed, { height: 768, width: 1024 });
    expect(desktop("nav", "grid-template-columns")).toBe("1fr minmax(0, auto) 1fr");
    expect(desktop("burger", "display")).toBe("none");
    expect(desktop("links", "display")).toBe("flex");
    expect(desktop("logo-link", "display")).not.toBe("none");
    expect(desktop("season", ["padding"])).toBe("1.1875rem 0 1.0625rem");
    // The page frame keeps its own breakpoint: 24px sides from 769px.
    expect(look(closed, { height: 390, width: 844 })("main", ["padding", "padding-left"])).toBe("0 1.5rem 3rem");
  });

  it("centers the desktop title between equal side columns that keep their content's width, so it never covers the links or the avatar (AID-704)", () => {
    for (const width of [1024, 1100, 1180, 1440]) {
      expect(
        differences(shell, { height: 768, width }, [
          // Equal side columns center the title; plain 1fr never drops below the links' or the avatar's width, so a
          // narrow bar moves the title right, then shortens it with its ellipsis.
          ["nav", "display", "grid"],
          ["nav", "grid-template-columns", "1fr minmax(0, auto) 1fr"],
          ["nav", ["column-gap", "gap"], "1.375rem"],
          ["menu", "display", "contents"],
          ["brand", "grid-area", "1 / 1"],
          ["brand", "justify-self", "start"],
          // The links share the first column after the 38px logo and the bar's gap: x 76, as before.
          ["links", "grid-area", "1 / 1"],
          ["links", "margin-left", "calc(2.375rem + 1.375rem)"],
          ["current", "white-space", "nowrap"],
          ["season", "white-space", "nowrap"],
          ["title", "grid-area", "1 / 2"],
          ["title", "align-self", "center"],
          ["title", "position", undefined],
          ["title", "transform", undefined],
          ["title", "max-width", "46rem"],
          ["title", "white-space", "nowrap"],
          ["title", "text-overflow", "ellipsis"],
          ["end", "grid-area", "1 / 3"],
          ["end", "justify-self", "end"]
        ]),
        `${width}px`
      ).toEqual([]);
    }
  });

  it("rings the menu's links in the gold focus ring under the keyboard, the current page's too, in both themes", () => {
    const rings: string[] = [];
    try {
      for (const viewport of [PHONE_VIEWPORT, { height: 768, width: 1023 }]) {
        const value = look(shell, viewport);
        for (const theme of ["dark", "light"]) {
          document.documentElement.setAttribute("data-psl-theme", theme);
          for (const id of ["current", "link", "season"]) {
            rings.push(`${id} ${viewport.width}px ${theme}: ${value(id, "outline", [":focus", ":focus-visible"])}`);
          }
        }
      }
    } finally {
      document.documentElement.removeAttribute("data-psl-theme");
    }
    expect(rings.filter((ring) => !ring.endsWith(": 2px solid var(--focus-ring)"))).toEqual([]);
  });

  it("frames every page 24px from the sides and 18px under the header, under the width caps from before #790 (12px on phones)", () => {
    const desktop = look(shell, DESKTOP_VIEWPORT);
    // The mockups assume the caps #790 had lifted (D-225): Bulma's 1344px at 1440px wide. Phones keep #790's 12px
    // margins, as the mockups' frame 4, with no 1rem cap inside them (D-227).
    expect(desktop("frame", "max-width")).toBe("1344px");
    expect(look(shell, { height: 900, width: 1100 })("frame", "max-width")).toBe("min(1600px, calc(100vw - 2rem))");
    expect(look(shell, PHONE_VIEWPORT)("frame", "max-width")).toBe("none");
    expect(desktop("frame", ["width", "inline-size"])).toBe("100%");
    expect(desktop("frame", ["padding", "padding-left", "padding-inline"])).toBeUndefined();
    expect(desktop("main", ["padding"])).toBe("0 1.5rem 3rem");
    expect(desktop("section", ["padding", "padding-top"])).toBe("1.125rem");
    const phone = look(shell, PHONE_VIEWPORT);
    expect(phone("main", ["padding", "padding-left"])).toBe("0.75rem");
    expect(phone("main", ["padding", "padding-right"])).toBe("0.75rem");
    expect(phone("section", ["padding", "padding-top"])).toBe("0.75rem");
    // Home keeps its own page under the same frame, capped at 72rem again (D-225).
    const home = `<section class="section psl-home-page" id="home"></section>`;
    expect(look(home, DESKTOP_VIEWPORT)("home", "max-width")).toBe("72rem");
    expect(look(home, DESKTOP_VIEWPORT)("home", ["padding", "padding-top"])).toBe("1.125rem 0 2rem");
    expect(look(home, PHONE_VIEWPORT)("home", ["padding", "padding-top"])).toBe("0.75rem");
  });

  it("puts the burger, the short title and the avatar in one 60px phone row, and opens the menu over the page", () => {
    expect(
      differences(shell, PHONE_VIEWPORT, [
        ["nav", "display", "grid"],
        ["nav", "grid-template-columns", "auto minmax(0, 1fr) auto"],
        ["nav", ["padding"], "0 1rem"],
        ["nav", ["column-gap", "gap"], "0.625rem"],
        ["logo-link", "display", "none"],
        // The burger sits in the middle of the 60px row, not at the top of Bulma's 52px brand box (round 2).
        ["brand", "min-height", "0"],
        ["brand", "align-items", "center"],
        ["burger", "display", "inline-flex"],
        ["burger", ["width"], "2.375rem"],
        ["burger", ["height"], "2.375rem"],
        ["burger", ["padding"], "0"],
        ["burger", "border-radius", "8px"],
        ["burger", ["border-color", "border"], "var(--border-color-strong)"],
        ["burger", ["background", "background-color"], "transparent"],
        ["burger", "color", "var(--text-secondary)"],
        ["title", "position", undefined],
        ["title", "transform", undefined],
        ["title", ["font-size", "font"], "0.9375rem"],
        ["title-long", "position", "absolute"],
        ["title-short", "display", "inline"],
        ["menu", "grid-column", "3"],
        ["menu", ["padding"], "0"],
        ["menu", "box-shadow", "none"],
        ["links", "position", "absolute"],
        // 12px under the header's 60px, its border included.
        ["links", "top", "calc(var(--psl-header-height) + 0.75rem)"],
        ["links", "left", "0.75rem"],
        ["links", "right", "0.75rem"],
        ["links", ["padding"], "0.375rem"],
        ["links", ["border"], "1px solid var(--border-color-strong)"],
        ["links", "border-radius", "var(--radius-panel)"],
        // The see-through panel over the page's own background, so the page under it never shows through.
        ["links", ["background", "background-color"], "linear-gradient(var(--psl-panel-bg), var(--psl-panel-bg)), var(--bg-primary)"],
        ["link", "display", "block"],
        ["link", ["padding"], "0.625rem"],
        ["link", "border-radius", "var(--radius-panel)"],
        ["link", ["font-family", "font"], "var(--psl-font-display)"],
        ["link", ["font-size", "font"], "1rem"],
        ["link", ["font-weight", "font"], "700"],
        ["link", "letter-spacing", "0.03em"],
        ["current", ["border-bottom", "border-bottom-color"], "0"],
        ["current", "color", "var(--text-primary)"],
        ["end", "display", "flex"],
        ["avatar-item", ["padding"], "0"],
        ["avatar", ["width"], "2.5rem"]
      ])
    ).toEqual([]);
  });

  it("draws the chips, bands, cards, links, info box and panel heads as the mockups do", () => {
    const markup = `
      <span class="psl-season-status is-done" id="done">Final</span>
      <span class="psl-season-status is-wait" id="wait">Time not set</span>
      <span class="psl-season-status is-bad" id="bad">Disputed</span>
      <span class="psl-season-status" id="muted">TBD</span>
      <span class="psl-home-week-chip" id="week-chip">Week 3</span>
      <ol class="psl-match-steps"><li class="is-done"><i id="step">✓</i></li></ol>
      <section class="box psl-season-band" id="band"></section>
      <section class="box psl-match-band" id="match-band"></section>
      <article class="psl-season-card" id="card"></article>
      <div class="psl-home-week-card" id="week-card"></div>
      <span class="psl-season-stage is-regular" id="stage">Regular season · Week 3 of 9</span>
      <span class="psl-season-stage is-upcoming" id="stage-up">Upcoming</span>
      <span class="psl-season-stage is-playoffs" id="stage-po">Playoffs · Quarterfinals</span>
      <span class="psl-season-stage is-finished" id="stage-done">Completed</span>
      <span class="psl-home-band-chip" id="active">Active</span>
      <a class="psl-match-back" href="/seasons/season-1" id="back">Season</a>
      <a class="psl-card-go-link" href="/seasons/season-1/matches/match-1" id="details">Match details</a>
      <button class="psl-match-link" id="match-link" type="button">How results work</button>
      <span class="psl-season-leader" id="leader">Leader</span>
      <table class="psl-season-table"><tr><td class="psl-season-rank-cell is-leader" id="rank">1</td>
        <td class="psl-season-number-cell is-key" id="points">6</td></tr></table>
      <div class="psl-match-player is-winner"><span class="psl-match-player-name"><b id="winner">Data</b></span></div>
      <section class="section psl-page-section">
        <p class="psl-match-inline is-info" id="info">Your opponent entered the result.</p>
        <p class="psl-match-inline is-error" id="error">We couldn't load this match.</p>
      </section>
      <section class="box psl-season-panel"><div class="psl-season-panel-head" id="season-head"></div></section>
      <section class="box psl-match-panel"><div class="psl-match-panel-head" id="match-head"></div></section>
      <section class="box psl-match-panel is-next"><div class="psl-match-panel-head" id="next-head"></div></section>`;
    const green = (id: string): Array<[string, string | string[], string]> => [
      [id, ["background", "background-color"], "var(--psl-chip-green-bg)"],
      [id, ["border-color", "border"], "var(--psl-chip-green-border)"],
      [id, "color", "var(--psl-chip-green-text)"]
    ];
    const panel = (id: string, radius: string): Array<[string, string | string[], string]> => [
      [id, ["border-color", "border"], "var(--border-color-strong)"],
      [id, "border-radius", radius],
      [id, ["background", "background-color"], "var(--psl-panel-bg)"]
    ];
    const status = (id: string): Array<[string, string | string[], string]> => [
      [id, ["min-height", "height"], "1.625rem"],
      [id, ["padding"], "0 0.625rem"],
      [id, "border-radius", "13px"],
      [id, ["font-size", "font"], "0.78125rem"],
      [id, ["font-weight", "font"], "400"]
    ];
    const head = (id: string): Array<[string, string | string[], string | undefined]> => [
      [id, ["border-bottom"], "1px solid var(--border-color)"],
      [id, ["padding"], "0.75rem 1rem"]
    ];
    expect(
      differences(markup, DESKTOP_VIEWPORT, [
        // 15, 16: the green, gold, red and muted chips, 12px corners and the strong border.
        ...green("done"),
        ["done", "border-radius", "12px"],
        ["wait", ["border-color", "border"], "var(--border-color-strong)"],
        ["wait", ["background", "background-color"], "var(--psl-chip-gold-bg)"],
        ["wait", "color", "var(--accent-gold-hover)"],
        ["wait", "border-radius", "12px"],
        ["bad", ["border-color", "border"], "var(--danger-border)"],
        ["bad", "color", "var(--psl-error-text)"],
        ["muted", ["border-color", "border"], "var(--border-color-strong)"],
        ["muted", "border-radius", "12px"],
        ["week-chip", ["border-color", "border"], "var(--border-color-strong)"],
        ["week-chip", ["background", "background-color"], "var(--psl-chip-gold-bg)"],
        ["week-chip", "border-radius", "12px"],
        ["step", ["background", "background-color"], "var(--psl-step-done-bg)"],
        ["step", ["border-color", "border"], "var(--psl-step-done-border)"],
        ["step", "color", "var(--psl-chip-green-text)"],
        // 17: bands and panels at 14px, cards at 12px, all on the see-through panel fill.
        ...panel("band", "var(--radius-panel)"),
        ...panel("match-band", "var(--radius-panel)"),
        ...panel("card", "12px"),
        ["week-card", ["background", "background-color"], "var(--psl-panel-bg)"],
        // The mockups' .status: the Season band's stage and Home's Active chip, green, with .up, .po and .done.
        ...status("stage"),
        ...status("active"),
        ...green("stage"),
        ...green("active"),
        ["stage-up", ["background", "background-color"], "var(--psl-blue-soft)"],
        ["stage-up", ["border-color", "border"], "var(--psl-chip-blue-border)"],
        ["stage-up", "color", "var(--psl-info-text)"],
        ["stage-po", ["background", "background-color"], "var(--psl-chip-purple-bg)"],
        ["stage-po", ["border-color", "border"], "var(--psl-chip-purple-border)"],
        ["stage-po", "color", "var(--psl-chip-purple-text)"],
        ["stage-done", ["background", "background-color"], "var(--psl-chip-done-bg)"],
        ["stage-done", ["border-color", "border"], "var(--accent-gold)"],
        ["stage-done", "color", "var(--accent-gold-hover)"],
        // 18: links and highlights in the lighter gold.
        ["back", "color", "var(--accent-gold-hover)"],
        ["details", "color", "var(--accent-gold-hover)"],
        ["match-link", "color", "var(--accent-gold-hover)"],
        ["leader", "color", "var(--accent-gold-hover)"],
        ["rank", "color", "var(--accent-gold-hover)"],
        ["points", "color", "var(--accent-gold-hover)"],
        ["winner", "color", "var(--accent-gold-hover)"],
        // 19 and the error box beside it: their own text color over the section's muted paragraphs.
        ["info", ["background", "background-color"], "var(--psl-info-bg)"],
        ["info", ["border-color", "border"], "var(--psl-info-border)"],
        ["info", "color", "var(--psl-info-text)"],
        ["error", ["background", "background-color"], "var(--psl-red-soft)"],
        ["error", ["border-color", "border"], "var(--danger-border)"],
        ["error", "color", "var(--psl-error-text)"],
        ["error", ["padding"], "0.625rem 0.75rem"],
        ["error", ["font-size", "font"], "0.84375rem"],
        // 21: a divider under each panel's title; the next step's panel keeps its open head.
        ...head("season-head"),
        ...head("match-head"),
        ["next-head", ["border-bottom"], undefined]
      ])
    ).toEqual([]);
  });

  it("takes the mockups' colors for the new tokens in the dark theme, and sets each one for the light theme", () => {
    const [[, dark], [, light]] = themes();
    const mockup: Record<string, string> = {
      "--psl-header-height": "3.75rem",
      "--psl-header-bg": "rgba(13, 11, 10, 0.85)",
      "--psl-panel-bg": "rgba(24, 18, 15, 0.92)",
      "--psl-chip-green-bg": "rgba(80, 125, 88, 0.22)",
      "--psl-chip-green-border": "rgba(108, 156, 114, 0.55)",
      "--psl-chip-green-text": "#cfe6d2",
      "--psl-chip-gold-bg": "rgba(201, 163, 95, 0.12)",
      "--psl-step-done-bg": "rgba(80, 125, 88, 0.35)",
      "--psl-step-done-border": "rgba(108, 156, 114, 0.7)",
      "--psl-error-text": "#f3cdbf",
      "--psl-info-bg": "rgba(77, 143, 201, 0.14)",
      "--psl-info-border": "rgba(91, 155, 213, 0.5)",
      "--psl-info-text": "#d3e6f7",
      "--psl-chip-blue-border": "rgba(91, 155, 213, 0.55)",
      "--psl-chip-purple-bg": "rgba(141, 104, 204, 0.2)",
      "--psl-chip-purple-border": "rgba(141, 104, 204, 0.6)",
      "--psl-chip-purple-text": "#e2d6f6",
      "--psl-chip-done-bg": "rgba(201, 163, 95, 0.16)",
      "--psl-import-exact-text": "#8fc79a",
      "--psl-import-inferred-text": "#9fb6c8",
      "--psl-deck-link": "#9cc3ea",
      "--psl-dot-good": "#7fb08a",
      "--psl-dot-bad": "#d26a4b",
      "--psl-warning-text": "#f0cf8a",
      // The Admin mockup's amber dot, Edit roles popover and the ink on its gold boxes (#712).
      "--psl-dot-warn": "#d9a441",
      "--psl-popover-bg": "#1c1511",
      "--psl-on-gold-text": "#1a120b"
    };
    for (const [token, value] of Object.entries(mockup)) {
      expect(dark.get(token), token).toBe(value);
    }
    const lightOwn = themeVariables(LIGHT_THEME);
    for (const token of Object.keys(mockup).filter((name) => /-(bg|border|text|link|good|warn|bad)$/.test(name))) {
      expect(lightOwn.has(token), token).toBe(true);
    }
    // The light theme's text tokens read on its cream panels.
    for (const token of [
      "--psl-chip-green-text",
      "--psl-chip-purple-text",
      "--psl-error-text",
      "--psl-info-text",
      "--psl-import-exact-text",
      "--psl-import-inferred-text",
      "--psl-deck-link",
      "--psl-warning-text"
    ]) {
      expect(contrast(resolveColor(`var(${token})`, light), "#fff8e6"), token).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// The invite card, the sign-in mockup's frames 4 and 6 (.iv-card, #749).
describe("season invite page (#751)", () => {
  const invite = `
      <section class="psl-auth-page" id="page">
        <section class="psl-invite-card" id="card">
          <div class="psl-invite-top" id="top">
            <div class="psl-season-emblem" id="emblem"></div>
            <div><span class="psl-invite-kicker" id="kicker"></span><h2 id="season"></h2><span id="inviter"></span></div>
          </div>
          <dl class="psl-invite-facts" id="facts">
            <div><dt></dt><dd></dd></div>
            <div id="playoffs"><dt></dt><dd></dd></div>
            <div id="players"><dt id="label"></dt><dd id="value"></dd></div>
            <div id="packs"><dt></dt><dd></dd></div>
          </dl>
          <div class="psl-invite-body" id="body">
            <p id="sentence"><b id="sentence-season"></b></p>
            <div class="psl-invite-actions" id="actions">
              <button class="button is-primary is-medium psl-button-invite" id="accept"></button>
            </div>
          </div>
        </section>
      </section>
      <section class="psl-auth-page" id="failed-page">
        <div class="psl-invite-load-error" id="load-error"></div>
      </section>`;

  function differences(viewport: Viewport, expected: Array<[string, string | string[], string | undefined]>): string[] {
    document.body.innerHTML = invite;
    return expected.flatMap(([id, property, want]) => {
      const actual = browserCascadedValue(document.getElementById(id)!, property, [], viewport);
      return actual === want ? [] : [`${id} ${String(property)}: ${actual}, wants ${want}`];
    });
  }

  it("draws the card as the mockup's .iv-card", () => {
    expect(
      differences(DESKTOP_VIEWPORT, [
        ["page", ["padding"], "2.125rem 0 2.5rem"],
        ["page", "justify-content", "flex-start"],
        ["card", "max-width", "38.75rem"],
        ["card", "border", "1px solid var(--border-color-strong)"],
        ["card", "border-radius", "16px"],
        ["top", "padding", "1.125rem 1.25rem"],
        ["top", "gap", "1rem"],
        ["emblem", "width", "52px"],
        ["kicker", "font-size", "0.75rem"],
        ["kicker", "letter-spacing", "0.1em"],
        ["kicker", "color", "var(--accent-gold)"],
        ["season", "font-size", "1.375rem"],
        ["season", "font-weight", "700"],
        ["season", "letter-spacing", "0.03em"],
        ["season", "margin", "0.125rem 0 0.1875rem"],
        ["inviter", "font-size", "0.875rem"],
        ["facts", "grid-template-columns", "repeat(4, 1fr)"],
        ["players", "padding", "0.75rem 1rem"],
        ["players", ["border-right"], "1px solid var(--border-color)"],
        ["packs", ["border-right"], "0"],
        ["label", "font-size", "0.75rem"],
        ["value", "font-size", "0.90625rem"],
        ["value", "font-weight", "600"],
        ["body", "padding", "1rem 1.25rem 1.125rem"],
        ["sentence", "font-size", "0.875rem"],
        ["sentence-season", "font-weight", "600"],
        ["actions", "gap", "0.625rem"],
        ["accept", "min-block-size", "2.5rem"],
        ["accept", "padding", "0 1.125rem"],
        ["accept", "font-size", "0.84375rem"],
        // A failed load keeps the card's place and width (AID-875).
        ["failed-page", ["padding"], "2.125rem 0 2.5rem"],
        ["failed-page", "justify-content", "flex-start"],
        ["load-error", "max-width", "38.75rem"]
      ])
    ).toEqual([]);
  });

  it("stacks the card on a phone: two facts a row, and the answers under each other, full width", () => {
    expect(
      differences(PHONE_VIEWPORT, [
        ["page", ["padding"], "0.75rem 0"],
        ["failed-page", ["padding"], "0.75rem 0"],
        // Not the season band's smaller phone emblem.
        ["emblem", "width", "52px"],
        ["emblem", "height", "52px"],
        ["emblem", "font-size", "0.9375rem"],
        ["season", "font-size", "1.1875rem"],
        ["facts", "grid-template-columns", "repeat(2, 1fr)"],
        ["playoffs", ["border-right"], "0"],
        ["playoffs", ["border-bottom"], "1px solid var(--border-color)"],
        ["players", ["border-right"], "1px solid var(--border-color)"],
        ["players", ["border-bottom"], undefined],
        ["actions", "flex-direction", "column"],
        ["actions", "align-items", "stretch"]
      ])
    ).toEqual([]);
  });

  it("wraps a long name with no spaces, which the card would cut off", () => {
    document.body.innerHTML = invite;
    for (const id of ["season", "inviter", "sentence-season"]) {
      expect(inheritedValue(document.getElementById(id)!, "overflow-wrap", PHONE_VIEWPORT), id).toBe("anywhere");
    }
  });
});

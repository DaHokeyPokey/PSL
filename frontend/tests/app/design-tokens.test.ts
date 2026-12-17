import { fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { RowPager } from "../../src/features/vault/ImportPreviewReview";
import { SourceResultControls } from "../../src/features/vault/VaultCardPresentation";
import { VAULT_DEFAULT_CARD_ORDER, VAULT_DEFAULT_PAGE_SIZE } from "../../src/features/vault/vaultDeckBuilderTypes";
import { appStyles, browserCascadedValue, cascadedValue, cssRules, declarations } from "../cssCascade";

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
      ".psl-season-seat,\n.psl-season-match-record,\n.psl-season-card-stats span",
      ".psl-season-info-item dt",
      ".psl-playoff-matchup-label",
      ".psl-admin-role-summary dt",
      ".psl-admin-health-card > span",
      ".psl-home-band-eyebrow",
      ".psl-home-week-key h3",
      ".psl-profile-season-stat dt",
      ".psl-profile-league-stat dt",
      ".psl-profile-history-table th",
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

    // The profile's cap is scoped to its panel, so the page's own paragraph rule doesn't win over it.
    for (const selector of [".psl-season-kicker", ".psl-profile-season-panel .psl-profile-season-kicker"]) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-section-cap-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }
    // Home's section names are the home mockup's .hm-sect, a little larger and wider: its size is in the weight test below.
    expect(declarations(cssRule(".psl-home-section-label"), "letter-spacing")).toEqual(["0.08em"]);
    expect(cssRule(".psl-home-section-label")).not.toMatch(colorLiteral);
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
    for (const selector of [
      ".psl-profile-win-rate-center strong",
      ".psl-profile-win-rate-center span",
      ".psl-profile-league-stat dd"
    ]) {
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
      /\.psl-(profile|profile-sidebar|upcoming-season)-edit-button(?![\w-])/.test(rule.selector)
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

    for (const [theme, variables] of themes()) {
      const text = resolveColor(declarations(body, "color")[0], variables);
      const fill = resolveColor(declarations(body, "background")[0], variables);
      expect(contrast(text, fill), `${theme} theme`).toBeGreaterThanOrEqual(4.5);
      expect(text, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
      expect(fill, `${theme} theme`).not.toBe(resolveColor("var(--accent-gold)", variables));
    }
  });

  it("gives the import pager's button at either end that disabled look, and keeps it focusable (#685)", () => {
    const onPageChange = vi.fn();
    const disabledFill = "var(--psl-surface-soft) !important";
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
        expect(cascadedValue(stuck, "color", states)).toBe("var(--psl-text-muted) !important");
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
    ".psl-create-season-set-option", // a dropdown menu's set row
    ".psl-set-filter-expand", // a set group's disclosure arrow
    ".psl-create-season-check-go", // a checklist row's link
    ".psl-season-week-picker-step" // the Season page's own buttons move in #785
  ];

  function renderButtons(markup: string): (id: string) => Element {
    document.body.innerHTML = markup;
    return (id) => document.getElementById(id)!;
  }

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
      [".psl-current-season-message-head span", "400", "var(--psl-label-size)"],
      [".psl-current-season-stage span", "400", "var(--psl-label-size)"],
      [".psl-current-season-timeline span", "400", "var(--psl-label-size)"],
      [".psl-create-season-stage::before", "400", "var(--psl-label-size)"],
      [".psl-upcoming-queue-stage span,\n.psl-upcoming-queue-metrics span", "400", "var(--psl-label-size)"],
      [".psl-season-kicker", "400", "var(--psl-section-cap-size)"],
      [".psl-admin-role-flags small,\n.psl-admin-status-badge", "400", "0.72rem"],
      [".psl-admin-role-summary dt", "400", "var(--psl-label-size)"],
      [".psl-admin-member-pagination", "400", "0.82rem"],
      [".psl-admin-health-card > span", "400", "var(--psl-label-size)"],
      [".psl-home-band-eyebrow", "400", "var(--psl-label-size)"],
      [".psl-home-section-label", "400", "0.8125rem"],
      [".psl-home-week-key h3", "400", "var(--psl-label-size)"],
      [".psl-profile-season-panel .psl-profile-season-kicker", "400", "var(--psl-section-cap-size)"],
      [".psl-profile-season-stat dt", "400", "var(--psl-label-size)"],
      [".psl-profile-league-stat dt", "400", "var(--psl-label-size)"],
      [".psl-vault-inline-select-label", "400", "var(--psl-label-size)"],
      [".psl-vault-mana-choice", "400", undefined],
      [".psl-folder-tab", "400", undefined],
      // Copy, like the sign-in card's .ac-sub and the profile's .empty: Cormorant regular.
      [".login-slogan", "400", "1.0625rem"],
      [".psl-profile-league-insights-empty", "400", "1.08rem"],
      // Panel titles, like the mockups' .ph3: Cinzel regular at 15px.
      [".psl-season-panel-title", "400", "0.9375rem"],
      [".psl-vault-pane-heading", "400", "0.9375rem"],
      [".psl-vault-page .psl-library-heading-title", "400", "0.9375rem"],
      // Table headers, like the mockups' th: 600.
      [".psl-admin-rbac-table th", "600", undefined],
      [".psl-admin-member-table th", "600", "0.78rem"],
      [".psl-profile-history-table th", "600", "var(--psl-label-size)"],
      [".psl-deck-library-table th", "600", "var(--psl-label-size)"],
      // Values and button-like text, like the profile's .kv2 b and .bigav .cam: 600, and 500 under the win rate.
      [".psl-profile-sidebar-item", "600", "0.82rem"],
      [".psl-profile-picture-edit-overlay", "600", "0.85rem"],
      [".psl-profile-season-stat dd", "600", "1.22rem"],
      [".psl-profile-league-stat dd", "600", "1.3rem"],
      [".psl-profile-win-rate-center span", "500", "1rem"],
      // Page, band and card titles, names, scores and counts: 700.
      [".psl-season-emblem", "700", "0.9375rem"],
      [".psl-season-band-name", "700", "1.5rem"],
      [".psl-season-champion-name", undefined, "1.125rem"],
      [".psl-match-player-name b", "700", "1.375rem"],
      [".psl-match-score", "700", "2.25rem"],
      [".psl-navbar-page-title", "700", "clamp(0.9375rem, 2vw, 1.375rem)"],
      [".psl-home-hero-name", "700", "1.625rem"],
      [".psl-home-band-emblem", "700", "0.9375rem"],
      [".psl-home-tile-title", "700", "1rem"],
      [".psl-profile-stat-grid span", "700", undefined],
      [".psl-profile-sidebar-panel h2", "700", "1.35rem"],
      [".psl-profile-section-page h2", "700", "1.08rem"],
      [".psl-profile-season-panel h3", "700", "clamp(1.65rem, 3vw, 2.25rem)"],
      [".psl-profile-current-season-heading h3", "700", "1.55rem"],
      [".psl-profile-win-rate-center strong", "700", "1.75rem"],
      [".psl-profile-streak-chip", "700", undefined],
      [".psl-deck-card-stack-count", "700", "0.82rem"],
      [".psl-vault-search-card-image-empty", "700", "0.71875rem"],
      [".psl-card-inspector .psl-card-inspector-name", "700", "1.35rem"],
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
      <button class="button is-ghost" id="ghost">Cancel</button>`);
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
      <div class="field psl-create-season-field"><div class="psl-filter-dropdown">
        <button class="button psl-filter-dropdown-trigger psl-create-season-set-trigger has-selection" id="sets" type="button">
          <span>Foundations (FDN)</span>
        </button>
        <div class="psl-filter-dropdown-menu"><div class="control psl-set-filter-search"><input class="input" id="set-search" /></div></div>
      </div></div>
      <div class="psl-create-season-select-field"><div class="select"><select id="season-select"></select></div></div>
      <div class="psl-commissioner-dashboard-match-edit"><select id="match-edit"></select></div>
      <div class="psl-playoff-week-select"><div class="select"><select id="week"></select></div></div>
      <div class="psl-admin-member-role-control"><div class="select"><select id="role"></select></div></div>
      <div class="psl-sandbox-toolbar"><div class="select"><select id="sandbox"></select></div></div>
      <input class="input arcane-input" id="sign-in" />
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

    // The navbar avatar with a photo, as AppShell draws it in its navbar item: no padding and no navbar image cap, so the
    // square photo fills the round 40px button inside its border (38×38) instead of a 10×28 strip or a 38×28 oval.
    const byId = renderButtons(`
      <div class="navbar-item"><div class="psl-profile-menu"><button class="button psl-avatar-button" id="avatar">
        <img alt="" class="psl-avatar-image" id="photo" src="/api/profile/avatar.png" />
      </button></div></div>`);
    expect(browserCascadedValue(byId("avatar"), ["padding", "padding-left", "padding-inline"])).toBe("0");
    expect(browserCascadedValue(byId("avatar"), "box-sizing")).toBe("border-box");
    expect(browserCascadedValue(byId("avatar"), ["width", "inline-size"])).toBe("2.5rem");
    expect(browserCascadedValue(byId("avatar"), ["height", "block-size"])).toBe("2.5rem");
    expect(browserCascadedValue(byId("avatar"), "border-radius")).toBe("999px");
    expect(browserCascadedValue(byId("photo"), ["width", "inline-size"])).toBe("100%");
    expect(browserCascadedValue(byId("photo"), ["height", "block-size"])).toBe("100%");
    expect(browserCascadedValue(byId("photo"), "object-fit")).toBe("cover");
    // Bulma caps a navbar item's images at 1.75rem.
    expect(browserCascadedValue(byId("photo"), ["max-height", "max-block-size"])).toBe("none");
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

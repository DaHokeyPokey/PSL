import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { RowPager } from "../../src/features/vault/ImportPreviewReview";
import { SourceResultControls } from "../../src/features/vault/VaultCardPresentation";
import { VAULT_DEFAULT_CARD_ORDER, VAULT_DEFAULT_PAGE_SIZE } from "../../src/features/vault/vaultDeckBuilderTypes";
import { appStyles, cascadedValue, cssRules, declarations } from "../cssCascade";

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
      ".psl-season-week-table-cell > span,\n.psl-season-week-player span,\n.psl-season-week-empty-seat,\n.psl-season-week-versus,\n.psl-season-week-match-meta > div > span",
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
      ".psl-vault-inline-select-label",
      ".psl-deck-library-table th"
    ];
    for (const selector of labels) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-label-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }

    // The profile's cap is scoped to its panel, so the page's own paragraph rule doesn't win over it.
    for (const selector of [
      ".psl-section-kicker",
      ".psl-profile-season-panel .psl-profile-season-kicker",
      ".psl-home-section-label"
    ]) {
      const rule = cssRule(selector);
      expect(declarations(rule, "font-size"), selector).toEqual(["var(--psl-section-cap-size)"]);
      expect(declarations(rule, "letter-spacing"), selector).toEqual(["var(--psl-label-tracking)"]);
      expect(rule, selector).not.toMatch(colorLiteral);
    }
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
      // The select keeps its own size and the 44px hit target, and so does the label around it.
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

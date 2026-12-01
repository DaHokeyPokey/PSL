import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { manaFontClassName } from "../../src/features/vault/VaultCardPresentation";

const FRONTEND_ROOT = process.cwd();
const SOURCE_ROOT = join(FRONTEND_ROOT, "src");

const MANA_COLORS = ["W", "U", "B", "R", "G"];
const MANA_HYBRID_PAIRS = ["W/U", "W/B", "U/B", "U/R", "B/R", "B/G", "R/W", "R/G", "G/W", "G/U"];
// Two-part Scryfall symbols: the font draws a ::before and an ::after half.
const SPLIT_MANA_SYMBOLS = [
  ...MANA_HYBRID_PAIRS,
  ...MANA_HYBRID_PAIRS.map((pair) => `${pair}/P`),
  ...MANA_COLORS.map((color) => `2/${color}`),
  ...MANA_COLORS.map((color) => `C/${color}`)
];
// Every Scryfall symbol family the Vault draws with the Mana font.
const FONT_MANA_SYMBOLS = [
  ...Array.from({ length: 21 }, (_, number) => String(number)),
  ...MANA_COLORS,
  "C",
  "X",
  "S",
  "E",
  "T",
  "Q",
  ...MANA_COLORS.map((color) => `${color}/P`),
  ...SPLIT_MANA_SYMBOLS
];
const CARD_TYPES = ["creature", "planeswalker", "battle", "instant", "sorcery", "artifact", "enchantment", "land"];

function sourceFile(relativePath: string): string {
  return readFileSync(join(SOURCE_ROOT, relativePath), "utf8");
}

// Exact selectors, so ".ms-wu::before" is not satisfied by ".ms-cost.ms-wu::before".
function cssSelectors(css: string): Set<string> {
  return new Set(
    [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((rule) =>
      (rule[1] ?? "").split(",").map((selector) => selector.trim())
    )
  );
}

describe("frontend payload contracts", () => {
  it("loads only source-scoped Bulma CSS", () => {
    const main = sourceFile("main.tsx");
    const bulmaSubsetPath = join(SOURCE_ROOT, "styles", "bulma-subset.css");
    const bulmaSubset = readFileSync(bulmaSubsetPath, "utf8");

    expect(main).not.toContain("bulma/css/bulma.min.css");
    expect(main).toContain("./styles/bulma-subset.css");
    expect(statSync(bulmaSubsetPath).size).toBeLessThan(400_000);
    expect(bulmaSubset).toContain(".button");
    expect(bulmaSubset).toContain(".modal-card");
    expect(bulmaSubset).not.toMatch(/(?:^|[,{])\s*\.hero(?:[\s:{>,]|$)/m);
  });

  // AppShell and index.html pin data-theme="dark"; that wins over the device setting only
  // because Bulma's [data-theme=dark] rules come after its prefers-color-scheme blocks.
  it("keeps Bulma's dark data-theme rules after its device color-scheme blocks", () => {
    const bulmaSubset = sourceFile("styles/bulma-subset.css");
    const lightSchemeBlock = bulmaSubset.lastIndexOf("@media (prefers-color-scheme:light)");
    const darkSchemeBlock = bulmaSubset.lastIndexOf("@media (prefers-color-scheme:dark)");
    const darkThemeRules = bulmaSubset.indexOf("[data-theme=dark]");

    expect(lightSchemeBlock).toBeGreaterThanOrEqual(0);
    expect(darkSchemeBlock).toBeGreaterThanOrEqual(0);
    expect(darkThemeRules).toBeGreaterThan(Math.max(lightSchemeBlock, darkSchemeBlock));
  });

  it("ships only the Mana rules card symbols use and no archived runtime image", () => {
    const manaPath = join(SOURCE_ROOT, "assets", "mana-font", "css", "mana.css");
    const manaCss = readFileSync(manaPath, "utf8");
    const archivedImagePath = join(FRONTEND_ROOT, "public", "archive", "psl-symbol-original.png");

    // The full upstream mana.css is about 54 KB; the card-symbol subset is about 11 KB.
    expect(statSync(manaPath).size).toBeLessThan(16_000);
    // manaFontClassName accepts one class per symbol in these families: 67 in all.
    const fontClasses = FONT_MANA_SYMBOLS.map((symbol) => manaFontClassName(symbol));
    expect(fontClasses).not.toContain(null);
    expect(new Set(fontClasses).size).toBe(67);
    // Every symbol needs its glyph rule, and a split symbol also needs its second-half glyph and cost layer.
    const selectors = cssSelectors(manaCss);
    const missingSelectors = [
      ...fontClasses.map((fontClass) => `.ms-${fontClass}::before`),
      ...SPLIT_MANA_SYMBOLS.map((symbol) => manaFontClassName(symbol)).flatMap((fontClass) => [
        `.ms-${fontClass}::after`,
        `.ms-cost.ms-${fontClass}::after`
      ]),
      ...CARD_TYPES.map((type) => `.ms-${type}::before`)
    ].filter((selector) => !selectors.has(selector));
    expect(missingSelectors).toEqual([]);
    expect(manaCss).toContain(".ms-cost.ms-wu, .ms-cost.ms-wb");
    expect(manaCss).toContain(".ms-cost.ms-s::after");
    expect(manaCss).toContain('src: url("../fonts/mana.woff2?v=1.18.0") format("woff2");');
    // Rules only the full upstream file has.
    expect(manaCss).not.toContain("MPlantin");
    expect(manaCss).not.toContain(".ms-guild-");
    expect(manaCss).not.toContain(".ms-watermark-");
    expect(existsSync(archivedImagePath)).toBe(false);
  });
});

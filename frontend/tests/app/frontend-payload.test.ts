import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { manaFontClassName } from "../../src/features/vault/VaultCardPresentation";

const FRONTEND_ROOT = process.cwd();
const SOURCE_ROOT = join(FRONTEND_ROOT, "src");

function sourceFile(relativePath: string): string {
  return readFileSync(join(SOURCE_ROOT, relativePath), "utf8");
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

  it("ships only the Mana rules card symbols use and no archived runtime image", () => {
    const manaPath = join(SOURCE_ROOT, "assets", "mana-font", "css", "mana.css");
    const manaCss = readFileSync(manaPath, "utf8");
    const archivedImagePath = join(FRONTEND_ROOT, "public", "archive", "psl-symbol-original.png");

    // The full upstream mana.css is about 54 KB; the card-symbol subset is about 11 KB.
    expect(statSync(manaPath).size).toBeLessThan(16_000);
    // Every Scryfall symbol the Vault draws with the font needs its glyph rule.
    for (const symbol of ["W", "0", "2", "20", "X", "C", "S", "E", "T", "Q", "W/U", "G/U", "2/W", "C/G", "W/P", "G/U/P"]) {
      expect(manaCss).toContain(`.ms-${manaFontClassName(symbol)}::before`);
    }
    for (const type of ["creature", "planeswalker", "battle", "instant", "sorcery", "artifact", "enchantment", "land"]) {
      expect(manaCss).toContain(`.ms-${type}::before`);
    }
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

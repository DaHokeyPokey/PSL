import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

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

  it("ships only used Mana rules and no archived runtime image", () => {
    const manaPath = join(SOURCE_ROOT, "assets", "mana-font", "css", "mana.css");
    const manaCss = readFileSync(manaPath, "utf8");
    const archivedImagePath = join(FRONTEND_ROOT, "public", "archive", "psl-symbol-original.png");

    expect(statSync(manaPath).size).toBeLessThan(10_000);
    expect(manaCss).toContain(".ms-w::before");
    expect(manaCss).toContain(".ms-planeswalker::before");
    expect(manaCss).toContain(".ms-cost");
    expect(manaCss).not.toContain(".ms-0");
    expect(existsSync(archivedImagePath)).toBe(false);
  });
});

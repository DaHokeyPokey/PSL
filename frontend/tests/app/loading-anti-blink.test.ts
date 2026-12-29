import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const SOURCE_ROOT = join(process.cwd(), "src");
const ALLOWED_FULL_PAGE_LOADING = new Set(["routes/RouteGuards.tsx"]);
const FULL_PAGE_LOADING_RETURN = /if \([^)]*isLoading[^)]*\)\s*{\s*return \(\s*<section[^>]*psl-page-section/i;
const VISIBLE_LOADING_BANNER = /notification is-info is-light[\s\S]{0,120}Loading [^<{}]*\.\.\./i;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        return sourceFiles(path);
      }
      return /\.(tsx|ts)$/.test(entry) ? [path] : [];
    });
}

describe("anti-blink loading UX", () => {
  it("keeps route data loading out of full-page shells", () => {
    const offenders = sourceFiles(SOURCE_ROOT)
      .map((path) => ({
        path,
        relativePath: relative(SOURCE_ROOT, path).replace(/\\/g, "/"),
        source: readFileSync(path, "utf8")
      }))
      .filter(({ relativePath }) => !ALLOWED_FULL_PAGE_LOADING.has(relativePath))
      .filter(({ source }) => FULL_PAGE_LOADING_RETURN.test(source))
      .map(({ relativePath }) => relativePath);

    expect(offenders).toEqual([]);
  });

  it("does not render visible loading banners", () => {
    const offenders = sourceFiles(SOURCE_ROOT)
      .map((path) => ({
        path,
        relativePath: relative(SOURCE_ROOT, path).replace(/\\/g, "/"),
        source: readFileSync(path, "utf8")
      }))
      .filter(({ source }) => VISIBLE_LOADING_BANNER.test(source))
      .map(({ relativePath }) => relativePath);

    expect(offenders).toEqual([]);
  });

  it("passes known season names into season routes before fetches resolve", () => {
    const appShell = readFileSync(join(SOURCE_ROOT, "app/AppShell.tsx"), "utf8");
    const homePage = readFileSync(join(SOURCE_ROOT, "features/home/HomePage.tsx"), "utf8");
    const seasonPage = readFileSync(join(SOURCE_ROOT, "features/seasons/SeasonPage.tsx"), "utf8");
    const backLink = readFileSync(join(SOURCE_ROOT, "components/BackLink.tsx"), "utf8");
    const seasonVault = readFileSync(join(SOURCE_ROOT, "features/decks/SeasonVaultDeckBuilderPage.tsx"), "utf8");

    expect(appShell).toContain("routeSeasonName");
    expect(appShell).toContain("seasonVaultTitle");
    expect(appShell).toContain("seasonName: currentSeason.seasonName");
    // The top bar's Season link passes the name on; the user menu has no Season entry (#690).
    expect(appShell).toContain("state={seasonState}");
    // Home's season band and Standing card pass the season's name on (#742).
    expect(homePage).toContain("const linkState = { seasonName: season.seasonName };");
    expect(homePage).toContain("state={linkState}");
    // The season page's top bar reads "Season" before and after its fetches (#704); it passes the name on.
    expect(seasonPage).toContain(
      "navigate(`/seasons/${encodeURIComponent(season.id)}/season-vault-deck-builder?open=${open}`, {"
    );
    expect(seasonPage).toContain("state: { seasonName: season.name }");
    expect(backLink).toContain("state={{ seasonName: season.name }}");
    expect(seasonVault).toContain("routeSeasonName");
  });
});

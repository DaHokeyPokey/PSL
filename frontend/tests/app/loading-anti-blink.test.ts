import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const SOURCE_ROOT = join(process.cwd(), "src");
const ALLOWED_FULL_PAGE_LOADING = new Set(["routes/RouteGuards.tsx"]);
const FULL_PAGE_LOADING_RETURN = /if \([^)]*isLoading[^)]*\)\s*{\s*return \(\s*<section[^>]*psl-page-section/i;
const VISIBLE_LOADING_BANNER = /(?:role="status"[^>]*>\s*Loading|notification is-info is-light[\s\S]{0,120}Loading [^<{}]*\.\.\.)/i;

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
    const scheduleViews = readFileSync(join(SOURCE_ROOT, "features/schedule/ScheduleViews.tsx"), "utf8");
    const seasonVault = readFileSync(join(SOURCE_ROOT, "features/decks/SeasonVaultDeckBuilderPage.tsx"), "utf8");

    expect(appShell).toContain("routeSeasonName");
    expect(appShell).toContain("seasonVaultTitle");
    expect(appShell).toContain("seasonName: currentSeason.seasonName");
    expect(appShell).toContain("handleUserMenuNavigation(item.path, item.state)");
    expect(homePage).toContain("seasonName: profile.currentSeason.seasonName");
    expect(homePage).toContain("state={card.state}");
    expect(seasonPage).toContain("routeSeasonName");
    expect(seasonPage).toContain("navigate(`/seasons/${seasonId}/season-vault-deck-builder`, {");
    expect(scheduleViews).toContain("state={{ seasonName: season.name }}");
    expect(seasonVault).toContain("routeSeasonName");
  });
});

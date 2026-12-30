/// <reference types="node" />

import type { ReactNode } from "react";
import { MemoryDataRouter } from "../../dataRouter";
import { switchLocale } from "../../locale";
import { describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";

import type {
  ProfileCurrentSeason,
  ProfileDeckSpotlight,
  ProfileLeagueInsights,
  ProfileRecentMatch,
  ProfileSeasonHistoryRow,
  ProfileSeasonMatch,
  ProfileSeasonProgress,
  ProfileStreak
} from "../../../src/api/profile";
import {
  DashboardDeckSpotlightPanel,
  DashboardLeagueInsights,
  DashboardLeaguePanel,
  DashboardRecentFormPanel,
  DashboardVaultSummaryPanel
} from "../../../src/features/profile/ProfileDashboardPanels";
import {
  CurrentSeasonPanel,
  PastSeasonsPanel,
  WinRateBySeasonPanel
} from "../../../src/features/profile/ProfileSeasonTab";

const EMPTY_INSIGHTS: ProfileLeagueInsights = {
  mostPlayedColor: null,
  mostPlayedColorMatches: 0,
  toughestOpponent: null,
  sweepRate: null,
  sweeps: 0,
  sweepMatches: 0
};

const SPOTLIGHT: ProfileDeckSpotlight = {
  deckId: "deck-1",
  seasonId: "season-1",
  seasonName: "Spring League",
  name: "Izzet Tempo",
  representativeCard: {
    name: "Counterspell",
    imageUris: {
      art_crop: "https://cards.scryfall.io/art_crop/front/counterspell.jpg",
      normal: "https://cards.scryfall.io/normal/front/counterspell.jpg"
    }
  },
  colorIdentity: ["U", "R"],
  stats: {
    matchesPlayed: 9,
    matchWins: 7,
    matchLosses: 2,
    gameWins: 15,
    gameLosses: 6,
    matchWinRate: "78%",
    gameWinRate: "71%",
    lastPlayedAt: "2026-06-20T20:00:00Z"
  }
};

function historyRow(overrides: Partial<ProfileSeasonHistoryRow>): ProfileSeasonHistoryRow {
  return {
    seasonId: "season-1",
    seasonName: "Spring League",
    setName: "Foundations",
    setCode: "fdn",
    finish: "2nd of 8",
    matchWins: 3,
    matchLosses: 1,
    gameWins: 6,
    gameLosses: 3,
    matchWinRate: "75%",
    gameWinRate: "67%",
    playoffResult: "Champion",
    ...overrides
  };
}

function recentMatch(overrides: Partial<ProfileRecentMatch>): ProfileRecentMatch {
  return {
    matchId: "match-1",
    seasonId: "season-1",
    seasonName: "Spring League",
    roundLabel: "Round 3",
    isPlayoff: false,
    opponentDisplayName: "Ember Mage",
    won: true,
    isForfeit: false,
    gameWins: 2,
    gameLosses: 1,
    deckName: "Izzet Tempo",
    currentDeckName: "Izzet Tempo",
    ...overrides
  };
}

function renderWithRouter(element: ReactNode) {
  return render(<MemoryDataRouter>{element}</MemoryDataRouter>);
}

function seasonMatch(overrides: Partial<ProfileSeasonMatch>): ProfileSeasonMatch {
  return {
    matchId: "match-1",
    roundLabel: "Round 1",
    isPlayoff: false,
    isBye: false,
    opponentDisplayName: "Ember Mage",
    result: "W",
    isForfeit: false,
    gameWins: 2,
    gameLosses: 1,
    deckName: "Izzet Tempo",
    currentDeckName: "Izzet Tempo",
    ...overrides
  };
}

const UPCOMING = { result: null, gameWins: null, gameLosses: null, deckName: null, currentDeckName: null };

// The deck name shown in each row's deck column.
function deckColumns(rows: HTMLElement[]): (string | null | undefined)[] {
  return rows.map((row) => row.querySelector(".psl-profile-recent-match-deck")?.textContent);
}

const NO_STREAK: ProfileStreak = {
  recentResults: [],
  currentStreakResult: null,
  currentStreak: 0,
  bestWinStreak: 0,
  worstLosingStreak: 0
};

function renderCurrentSeason(summary: ProfileCurrentSeason, progress = summary.seasonProgress ?? WEEK_ONE_PROGRESS) {
  return renderWithRouter(
    <CurrentSeasonPanel decks={[]} isPhone={false} progress={progress} summary={summary} title="Spring League · Foundations (FDN)" />
  );
}

// The Season tab's week table rows, without the heading row.
function weekRows(): HTMLElement[] {
  return within(screen.getByRole("table", { name: "Season matches" })).getAllByRole("row").slice(1);
}

// Week 1 before any result.
const WEEK_ONE_PROGRESS: ProfileSeasonProgress = {
  matches: [seasonMatch(UPCOMING)],
  currentStreakResult: null,
  currentStreak: 0,
  bestWinStreak: 0,
  trend: [],
  record: {
    matchesPlayed: 0,
    matchWins: 0,
    matchLosses: 0,
    gameWins: 0,
    gameLosses: 0,
    matchWinRate: null,
    gameWinRate: null,
    lastPlayedAt: null
  },
  currentDeck: null,
  poolProgress: { ownedCardNames: 0, totalCardNames: 281 }
};

const CURRENT_SEASON: ProfileCurrentSeason = {
  state: "current",
  seasonId: "season-1",
  seasonName: "Spring League",
  allowedSet: null,
  allowedSetDisplay: "Foundations (FDN)",
  startDate: "2026-06-06",
  deckSize: 40,
  participantLimit: 8,
  currentRecord: "0-0",
  currentStanding: null,
  currentWinRate: "0%",
  packsRemaining: null,
  remainingPacks: null,
  remainingCards: null,
  seasonPackCount: null,
  opponent: { userId: "user-2", username: "ember", displayName: "Ember Mage", matchId: "match-1" },
  hasBye: false,
  message: null,
  seasonProgress: WEEK_ONE_PROGRESS,
  runningSeasonName: null
};

function thisWeekText(overrides: Partial<ProfileCurrentSeason>): string | null | undefined {
  renderCurrentSeason({ ...CURRENT_SEASON, ...overrides });
  expect(screen.queryByText("Next Opponent")).toBeNull();
  return screen.getByText("This week").nextElementSibling?.textContent;
}

describe("profile dashboard panels", () => {
  it.each([
    ["no result yet", UPCOMING, "vs Ember Mage · No result yet"],
    ["a win", {}, "vs Ember Mage · W 2-1"],
    ["a loss", { result: "L", gameWins: 0, gameLosses: 2 }, "vs Ember Mage · L 0-2"],
    ["a forfeit win", { isForfeit: true, gameWins: 2, gameLosses: 0 }, "vs Ember Mage · W Forfeit"],
    ["a forfeit loss", { result: "L", isForfeit: true, gameWins: 0, gameLosses: 2 }, "vs Ember Mage · L Forfeit"]
  ] satisfies [string, Partial<ProfileSeasonMatch>, string][])(
    "shows this week's opponent with %s (#708)",
    (_state, match, text) => {
      // Another week's result never shows here.
      const matches = [seasonMatch({ matchId: "match-0", result: "L", gameWins: 1, gameLosses: 2 }), seasonMatch(match)];
      expect(thisWeekText({ seasonProgress: { ...WEEK_ONE_PROGRESS, matches } })).toBe(text);
    }
  );

  it("shows this week's opponent alone when the season's matches don't list the match (#708)", () => {
    expect(thisWeekText({ seasonProgress: { ...WEEK_ONE_PROGRESS, matches: [] } })).toBe("vs Ember Mage");
  });

  it("shows a bye, or no match, under This week (#708)", () => {
    expect(thisWeekText({ opponent: null, hasBye: true })).toBe("Bye this week");
    cleanup();
    expect(thisWeekText({ opponent: null })).toBe("Not available");
  });

  it("shows the current season's stats in strips, the packs and pool with meters (#707)", () => {
    switchLocale("en-US");
    const { container } = renderCurrentSeason({
      ...CURRENT_SEASON,
      currentRecord: "1-0",
      currentStanding: "4th of 9",
      currentWinRate: "100%",
      remainingPacks: 7,
      remainingCards: 104,
      seasonPackCount: 15
    });

    expect(screen.getByText("Standing").nextElementSibling?.textContent).toBe("4th of 9");
    expect(screen.getByText("Record").nextElementSibling?.textContent).toBe("1-0");
    expect(screen.getByText("Game record").nextElementSibling?.textContent).toBe("0-0");
    expect(screen.getByText("Win rate").nextElementSibling?.textContent).toBe("100%");
    expect(screen.getByText("Packs remaining").nextElementSibling?.textContent).toBe("7 of 15 · 104 cards");
    expect(screen.getByText("Deck size · player limit").nextElementSibling?.textContent).toBe("40 · 8 players");
    // 8 of 15 packs used, and none of 281 cards yet.
    const meters = [...container.querySelectorAll<HTMLElement>(".psl-meter i")].map((bar) => bar.style.width);
    expect(meters).toEqual(["53.3333%", "0%"]);
  });

  it("shows the vault summary from the profile's vault_summary and hides an unknown value", () => {
    switchLocale("en-US");
    const { unmount } = renderWithRouter(
      <DashboardVaultSummaryPanel
        summary={{
          cardsAvailable: 12700,
          uniquePrintings: 5300,
          cardsAvailableDisplay: "12700 (5300)",
          decksCreated: 3,
          totalVaultValueDisplay: "Not available"
        }}
      />
    );

    expect(screen.getByRole("heading", { name: "Vault" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Vault" }).getAttribute("href")).toBe("/vault");
    expect(screen.getByText("Cards available").nextElementSibling?.textContent).toBe("12,700");
    expect(screen.getByText("Unique printings").nextElementSibling?.textContent).toBe("5,300");
    expect(screen.getByText("Decks created").nextElementSibling?.textContent).toBe("3");
    expect(screen.queryByText("Total value")).toBeNull();
    unmount();

    renderWithRouter(
      <DashboardVaultSummaryPanel
        summary={{
          cardsAvailable: 0,
          uniquePrintings: 0,
          cardsAvailableDisplay: "0 (0)",
          decksCreated: 0,
          totalVaultValueDisplay: "Not available"
        }}
      />
    );
    expect(screen.getByText("Your Vault has no cards or decks yet.")).toBeTruthy();
    expect(screen.queryByText("Cards available")).toBeNull();
  });

  it("shows the last results as chips with the current, best and worst streak", () => {
    const streak: ProfileStreak = {
      recentResults: ["L", "L", "L", "W", "W", "W", "W", "L", "W", "W"],
      currentStreakResult: "W",
      currentStreak: 2,
      bestWinStreak: 4,
      worstLosingStreak: 3
    };

    renderWithRouter(<DashboardRecentFormPanel matches={[]} streak={streak} />);

    const chips = within(
      screen.getByRole("list", { name: "Last 10 results, oldest to newest" })
    ).getAllByRole("listitem");
    expect(chips.map((chip) => chip.textContent)).toEqual(["L", "L", "L", "W", "W", "W", "W", "L", "W", "W"]);
    expect(chips[0].className).toContain("is-loss");
    expect(chips[9].className).toContain("is-win");
    expect(chips[0].getAttribute("title")).toBe("Loss");
    expect(screen.getByText("current").nextElementSibling?.textContent).toBe("W2");
    expect(screen.getByText("best win").nextElementSibling?.textContent).toBe("4");
    expect(screen.getByText("worst losing").nextElementSibling?.textContent).toBe("3");
    expect(screen.getByText("All seasons, playoffs included")).toBeTruthy();
  });

  it("shows empty recent form for a new player", () => {
    renderWithRouter(<DashboardRecentFormPanel matches={[]} streak={NO_STREAK} />);

    expect(screen.getByText("No counted matches yet.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Last 10 results, oldest to newest" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links each recent match to its match page with the result, score and deck", () => {
    renderWithRouter(
      <DashboardRecentFormPanel
        matches={[
          recentMatch({
            matchId: "match-final",
            roundLabel: "Final",
            isPlayoff: true,
            won: true,
            isForfeit: true,
            gameWins: 2,
            gameLosses: 0,
            deckName: null
          }),
          recentMatch({ won: false, gameWins: 1, gameLosses: 2 })
        ]}
        streak={NO_STREAK}
      />
    );

    const [forfeit, loss] = within(screen.getByRole("table", { name: "Recent matches" })).getAllByRole("row");
    expect(within(forfeit).getByRole("link").getAttribute("href")).toBe("/seasons/season-1/matches/match-final");
    expect(forfeit.textContent).toContain("Final");
    expect(forfeit.textContent).toContain("W Forfeit");
    expect(forfeit.textContent).toContain("No deck");
    expect(within(loss).getByRole("link", { name: "Match details: Spring League · Week 3 vs Ember Mage" }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-1"
    );
    expect(loss.textContent).toContain("vs Ember Mage");
    expect(within(loss).getByText("L 1-2").className).toBe("psl-result-loss");
    expect(loss.textContent).toContain("Izzet Tempo");
  });

  it("shows a renamed deck under the name it was played with, then its name now in small brackets (#466)", () => {
    renderWithRouter(
      <DashboardRecentFormPanel
        matches={[
          recentMatch({ matchId: "renamed", currentDeckName: "Izzet Control" }),
          recentMatch({ matchId: "same" }),
          // The deck is gone: only the name it was played under.
          recentMatch({ matchId: "gone", currentDeckName: null })
        ]}
        streak={NO_STREAK}
      />
    );

    expect(deckColumns(within(screen.getByRole("table")).getAllByRole("row"))).toEqual([
      "Izzet Tempo (Izzet Control)",
      "Izzet Tempo",
      "Izzet Tempo"
    ]);
    expect(screen.getByText("(Izzet Control)").tagName).toBe("SMALL");
  });

  it("shows the league insights, with the spotlight deck as the most-played deck", () => {
    render(
      <DashboardLeagueInsights
        insights={{
          mostPlayedColor: "U",
          mostPlayedColorMatches: 6,
          toughestOpponent: { userId: "user-2", displayName: "Ember Mage", wins: 1, losses: 2 },
          sweepRate: "44%",
          sweeps: 4,
          sweepMatches: 9
        }}
        spotlight={SPOTLIGHT}
      />
    );

    expect(screen.getByText("Most-played deck").nextElementSibling?.textContent).toBe("Izzet Tempo · 9 matches");
    expect(screen.getByText("Most-played color").nextElementSibling?.textContent).toBe("Blue · 6 matches");
    expect(screen.getByText("Toughest opponent").nextElementSibling?.textContent).toBe("Ember Mage · 1-2");
    expect(screen.getByText("2-0 sweep rate").nextElementSibling?.textContent).toBe("44% · 4 of 9");
  });

  it("shows empty league insights for a new player", () => {
    render(<DashboardLeagueInsights insights={EMPTY_INSIGHTS} spotlight={null} />);

    expect(screen.getByText("Insights appear after your first counted matches.")).toBeTruthy();
    expect(screen.queryByText("Most-played deck")).toBeNull();
  });

  it("draws neutral rings that say No matches yet, with no 0%, before any match (#681)", () => {
    render(
      <DashboardLeaguePanel
        insights={EMPTY_INSIGHTS}
        leagueStats={{
          careerWins: 0,
          careerLosses: 0,
          careerWinRate: "0%",
          mostWinsInASeason: 0,
          bestRegularSeasonFinish: null,
          longestWinStreak: 0
        }}
        playoffStats={{ appearances: 0, wins: 0, losses: 0, winRate: "0%", championships: 0, bestPlayoffFinish: null }}
        spotlight={null}
      />
    );

    const rings = screen.getAllByRole("img");
    expect(rings.map((ring) => ring.textContent)).toEqual(["No matches yet", "No matches yet"]);
    expect(rings.every((ring) => ring.className === "psl-profile-ring is-empty")).toBe(true);
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.getByText("Career record").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("Best playoff finish").nextElementSibling?.textContent).toBe("—");
  });

  it("rings the career and playoff win rates and shows the best playoff finish (#707)", () => {
    render(
      <DashboardLeaguePanel
        insights={EMPTY_INSIGHTS}
        leagueStats={{
          careerWins: 15,
          careerLosses: 12,
          careerWinRate: "56%",
          mostWinsInASeason: 6,
          bestRegularSeasonFinish: "2nd",
          longestWinStreak: 5
        }}
        playoffStats={{ appearances: 2, wins: 3, losses: 2, winRate: "60%", championships: 0, bestPlayoffFinish: "Runner-up" }}
        spotlight={null}
      />
    );

    expect(screen.getByRole("img", { name: "Career win rate 56% with 15 wins and 12 losses" }).textContent).toBe("56%win rate");
    expect(screen.getByRole("img", { name: "Playoff win rate 60% with record 3-2" }).textContent).toBe("60%playoffs");
    expect(screen.getByText("Career record").nextElementSibling?.textContent).toBe("15W - 12L");
    expect(screen.getByText("Playoff record").nextElementSibling?.textContent).toBe("3W - 2L");
    expect(screen.getByText("Championships").nextElementSibling?.textContent).toBe("0");
    expect(screen.getByText("Best playoff finish").nextElementSibling?.textContent).toBe("Runner-up");
    expect(screen.getByText("Finished seasons, playoffs included")).toBeTruthy();
  });

  it("spotlights the most-played deck with its art, season and set, record and both win rates", () => {
    renderWithRouter(<DashboardDeckSpotlightPanel setName="Foundations" spotlight={SPOTLIGHT} />);

    expect(screen.getByText("Izzet Tempo").tagName).toBe("B");
    expect(screen.getByText("Spring League · Foundations")).toBeTruthy();
    // The card's art crop, as deck boxes show covers (#467).
    expect(screen.getByRole("img", { name: "Counterspell" }).getAttribute("src")).toBe(
      "https://cards.scryfall.io/art_crop/front/counterspell.jpg"
    );
    expect(screen.getByText("7W - 2L · match win rate 78% · game win rate 71%")).toBeTruthy();
    expect(screen.getByRole("link", { name: "All decks" }).getAttribute("href")).toBe("/profile?tab=decks");
  });

  it("falls back to the full card image when the spotlight card has no art crop", () => {
    const normal = "https://cards.scryfall.io/normal/front/counterspell.jpg";
    renderWithRouter(
      <DashboardDeckSpotlightPanel
        spotlight={{ ...SPOTLIGHT, representativeCard: { name: "Counterspell", imageUris: { normal } } }}
      />
    );

    expect(screen.getByRole("img", { name: "Counterspell" }).getAttribute("src")).toBe(normal);
  });

  it("shows the spotlight card's name in a framed card when its art fails to load (#683)", () => {
    renderWithRouter(<DashboardDeckSpotlightPanel spotlight={SPOTLIGHT} />);

    fireEvent.error(screen.getByRole("img", { name: "Counterspell" }));

    const fallback = screen.getByRole("img", { name: "Counterspell" });
    expect(fallback.tagName).not.toBe("IMG");
    expect(fallback.className).toContain("psl-profile-deck-cover psl-card-image-fallback");
    // The spotlight's card has no mana cost, so the frame shows the name alone.
    expect(fallback.textContent).toBe("Counterspell");
  });

  it("shows no deck spotlight for a new player", () => {
    renderWithRouter(<DashboardDeckSpotlightPanel spotlight={null} />);

    expect(screen.getByText("No season deck has a counted match yet.")).toBeTruthy();
  });

  it("lists each past season, newest first, with its set, place, record, win rates and playoff result", () => {
    renderWithRouter(
      <PastSeasonsPanel
        onSelectSeason={() => undefined}
        rows={[
          historyRow({
            seasonId: "season-2",
            seasonName: "Summer League",
            setName: null,
            finish: null,
            matchWins: 0,
            matchLosses: 0,
            gameWins: 0,
            gameLosses: 0,
            matchWinRate: null,
            gameWinRate: null,
            playoffResult: null
          }),
          historyRow({})
        ]}
        selectedId="season-1"
      />
    );

    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole(row === rows[0] ? "columnheader" : "cell")
          .map((cell) => cell.textContent)
      )
    ).toEqual([
      ["Season", "Set", "Finish", "Record", "Match win rate", "Game win rate", "Playoffs", "Show"],
      ["Summer League", "—", "—", "0-0", "—", "—", "—", "View ›"],
      ["Spring League", "Foundations", "2nd", "3-1", "75%", "67%", "Champion", "Showing"]
    ]);
    // The shown season's row, as the mockup's .st tr.open (#707).
    expect(rows[2].className).toBe("is-open");
    expect(within(rows[2]).getByText("Showing").className).toBe("psl-season-status is-wait");
    expect(within(rows[1]).getByRole("button", { name: "View Summer League" }).className).toBe("button psl-button-inline");
  });

  it("charts one match win rate point per season on a 0 to 100% axis", () => {
    const { container } = render(
      <WinRateBySeasonPanel
        history={[
          historyRow({}),
          // A season without a counted match has no rate to chart.
          historyRow({ seasonId: "season-2", seasonName: "Fall League", matchWins: 0, matchLosses: 0 }),
          historyRow({
            seasonId: "season-3",
            seasonName: "Summer League",
            matchWins: 1,
            matchLosses: 3,
            matchWinRate: "25%"
          })
        ]}
      />
    );

    expect(
      screen.getByRole("img", {
        name: "Match win rate by season, oldest first: Spring League 75%, Summer League 25%"
      })
    ).toBeTruthy();
    // The mockup draws the line alone (#707); each season keeps its hover target and tooltip.
    expect(container.querySelectorAll(".psl-profile-trend-point")).toHaveLength(0);
    expect(container.querySelector(".psl-profile-trend-line")).toBeTruthy();
    const points = container.querySelectorAll(".psl-profile-trend-hit");
    expect(points).toHaveLength(2);
    expect(points[0].querySelector("title")?.textContent).toBe("Spring League: 75%");
    // The axis runs from 100% at the top to 0% at the bottom, so the better season sits higher.
    expect(Number(points[0].getAttribute("cy"))).toBeLessThan(Number(points[1].getAttribute("cy")));
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getByText("Seasons with matches")).toBeTruthy();
    expect([...container.querySelectorAll(".psl-profile-chart-x span")].map((label) => label.textContent)).toEqual([
      "Spring League",
      "Summer League"
    ]);
  });

  it("styles the chips and the trend line with colors that hold up in both themes", () => {
    const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    // The mockup's see-through chips in the dark theme (#707); the light theme keeps solid fills under light text.
    expect(styles).toContain(".psl-profile-streak-chip.is-win {\n  background: rgba(80, 125, 88, 0.5);\n  color: #dff0e2;");
    expect(styles).toContain(".psl-profile-streak-chip.is-loss {\n  background: rgba(135, 59, 44, 0.6);\n  color: #f6d9cf;");
    expect(styles).toContain(':root[data-psl-theme="light"] .psl-profile-streak-chip.is-win {\n  background: #2f6e40;\n  color: #fff8e6;');
    expect(styles).toContain(':root[data-psl-theme="light"] .psl-profile-streak-chip.is-loss {\n  background: #a24f45;\n  color: #fff8e6;');
    // Each chip's text keeps at least 4.5:1 on its fill; a see-through fill lies over the dark card (#18120f).
    const channel = (value: number) => {
      const scaled = value / 255;
      return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([red, green, blue]: number[]) => 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
    const hex = (color: string) => [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
    const overCard = ([red, green, blue, alpha]: number[]) =>
      [red, green, blue].map((value, index) => value * alpha + hex("#18120f")[index] * (1 - alpha));
    const contrast = (text: number[], fill: number[]) => {
      const [light, dark] = [luminance(text), luminance(fill)].sort((left, right) => right - left);
      return (light + 0.05) / (dark + 0.05);
    };
    for (const [text, fill] of [
      [hex("#dff0e2"), overCard([80, 125, 88, 0.5])],
      [hex("#f6d9cf"), overCard([135, 59, 44, 0.6])],
      [hex("#fff8e6"), hex("#2f6e40")],
      [hex("#fff8e6"), hex("#a24f45")]
    ]) {
      expect(contrast(text, fill)).toBeGreaterThanOrEqual(4.5);
    }
    expect(styles).toContain(
      ".psl-profile-trend-line {\n  fill: none;\n  stroke: var(--psl-profile-trend-line);\n  stroke-width: 2.5;"
    );
    // The gold line is too light on the light card, so the light theme darkens it.
    expect(styles).toContain(
      ':root[data-psl-theme="light"] .psl-profile-chart {\n  --psl-profile-trend-line: #8a6420;'
    );
  });

  it("lists this season's matches week by week and links each match to its page", () => {
    renderCurrentSeason(CURRENT_SEASON, {
      ...WEEK_ONE_PROGRESS,
      matches: [
        seasonMatch({ result: "L", gameWins: 1, gameLosses: 2 }),
        seasonMatch({
          matchId: "match-2",
          roundLabel: "Round 2",
          opponentDisplayName: "Rune Smith",
          isForfeit: true,
          gameWins: 2,
          gameLosses: 0,
          deckName: null
        }),
        seasonMatch({
          matchId: "match-3",
          roundLabel: "Week 3",
          isBye: true,
          opponentDisplayName: null,
          ...UPCOMING
        }),
        seasonMatch({
          matchId: "match-4",
          roundLabel: "Semifinal",
          isPlayoff: true,
          opponentDisplayName: "Tide Caller",
          ...UPCOMING
        })
      ]
    });

    const rows = weekRows();
    expect(rows).toHaveLength(4);
    const [loss, forfeit, bye, upcoming] = rows;
    // This week's match is marked.
    expect(loss.className).toBe("is-viewer");
    for (const text of ["Week 1", "vs Ember Mage", "L 1-2", "Izzet Tempo"]) {
      expect(loss.textContent).toContain(text);
    }
    for (const text of ["Week 2", "vs Rune Smith", "W Forfeit", "No deck"]) {
      expect(forfeit.textContent).toContain(text);
    }
    expect(bye.textContent).toContain("Week 3");
    expect(bye.textContent).toContain("Bye");
    for (const text of ["Semifinal", "vs Tide Caller", "No result yet"]) {
      expect(upcoming.textContent).toContain(text);
    }
    // Every match links to its match page; a bye has no match to open.
    expect(within(bye).queryByRole("link")).toBeNull();
    expect([loss, forfeit, upcoming].map((row) => within(row).getByRole("link").getAttribute("href"))).toEqual([
      "/seasons/season-1/matches/match-1",
      "/seasons/season-1/matches/match-2",
      "/seasons/season-1/matches/match-4"
    ]);
  });

  it("shows a renamed deck in the season's matches under the name it was played with, then its name now (#466)", () => {
    renderCurrentSeason(CURRENT_SEASON, {
      ...WEEK_ONE_PROGRESS,
      matches: [
        seasonMatch({ currentDeckName: "Izzet Control" }),
        seasonMatch({ matchId: "match-2", roundLabel: "Week 2" })
      ]
    });

    const rows = weekRows();
    expect(deckColumns(rows)).toEqual(["Izzet Tempo (Izzet Control)", "Izzet Tempo"]);
    expect(within(rows[0]).getByText("(Izzet Control)").tagName).toBe("SMALL");
  });

  it("shows the season streak, the weekly win-rate trend, the current deck and pool progress", () => {
    switchLocale("en-US");
    const { container } = renderCurrentSeason(CURRENT_SEASON, {
      ...WEEK_ONE_PROGRESS,
      currentStreakResult: "W",
      currentStreak: 2,
      trend: [
        {
          roundLabel: "Round 1",
          isPlayoff: false,
          matchWins: 0,
          matchLosses: 1,
          matchWinRate: "0%",
          gameWins: 1,
          gameLosses: 2,
          isForfeit: false
        },
        {
          roundLabel: "Round 2",
          isPlayoff: false,
          matchWins: 1,
          matchLosses: 1,
          matchWinRate: "50%",
          gameWins: 0,
          gameLosses: 0,
          isForfeit: true
        },
        {
          roundLabel: "Semifinal",
          isPlayoff: true,
          matchWins: 2,
          matchLosses: 1,
          matchWinRate: "67%",
          gameWins: 2,
          gameLosses: 0,
          isForfeit: false
        }
      ],
      currentDeck: { deckId: "deck-1", name: "Izzet Tempo", stats: SPOTLIGHT.stats },
      poolProgress: { ownedCardNames: 1200, totalCardNames: 1281 }
    });

    expect(screen.getByText("Season streak").nextElementSibling?.textContent).toBe("W2");
    expect(screen.getByText("Pool progress").nextElementSibling?.textContent).toBe("1,200 of 1,281 cards");
    // The season's match win rate after each played week, with that week's games alongside.
    expect(
      screen.getByRole("img", {
        name: "Match win rate by week, oldest first: Week 1 0% (1-2), Week 2 50% (Forfeit), Semifinal 67% (2-0)"
      })
    ).toBeTruthy();
    const points = container.querySelectorAll(".psl-profile-trend-point");
    expect(points).toHaveLength(3);
    expect(Number(points[0].getAttribute("cy"))).toBeGreaterThan(Number(points[2].getAttribute("cy")));
    const deck = screen.getByText("Current deck").nextElementSibling as HTMLElement;
    expect(within(deck).getByText("Izzet Tempo")).toBeTruthy();
    expect(within(deck).getByText("7W - 2L · match 78% · games 71%")).toBeTruthy();
  });

  it("shows the season's empty states in week one", () => {
    const { unmount } = renderCurrentSeason(CURRENT_SEASON);

    expect(weekRows()[0].textContent).toContain("No result yet");
    expect(screen.getByText("Season streak").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("No played weeks yet.")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Shown when your latest submitted result names a deck.")).toBeTruthy();
    expect(screen.getByText("Pool progress").nextElementSibling?.textContent).toBe("0 of 281 cards");
    unmount();

    // Before the schedule is published, and for a season with no sets.
    renderCurrentSeason(CURRENT_SEASON, { ...WEEK_ONE_PROGRESS, matches: [], poolProgress: null });
    expect(screen.getByText("No matches scheduled yet.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Pool progress").nextElementSibling?.textContent).toBe("—");
  });

  it("shows no current deck when the latest submitted result names none", () => {
    renderCurrentSeason(CURRENT_SEASON, {
      ...WEEK_ONE_PROGRESS,
      matches: [seasonMatch({ result: "W", gameWins: 2, gameLosses: 0, deckName: null })]
    });

    const deck = screen.getByText("Current deck").nextElementSibling as HTMLElement;
    // A deck is optional on a result, so a played season can have no current deck.
    expect(within(deck).getByText("Shown when your latest submitted result names a deck.")).toBeTruthy();
    expect(within(deck).queryByText(/No deck submitted/)).toBeNull();
  });

  it("shows no trend or past seasons for a new player", () => {
    renderWithRouter(
      <>
        <WinRateBySeasonPanel history={[]} />
        <PastSeasonsPanel onSelectSeason={() => undefined} rows={[]} selectedId={null} />
      </>
    );

    expect(screen.getByText("No finished seasons yet.")).toBeTruthy();
    expect(screen.getByText("No past seasons yet.")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

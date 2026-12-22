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
  DashboardRecentMatchesPanel,
  DashboardSeasonHistoryPanel,
  DashboardSeasonProgress,
  DashboardStreakPanel,
  DashboardVaultSummaryPanel,
  DashboardWinRateTrend
} from "../../../src/features/profile/ProfileDashboardPanels";
import { DashboardSeasonPanel } from "../../../src/features/profile/ProfilePage";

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

// Week 1 before any result.
const WEEK_ONE_PROGRESS: ProfileSeasonProgress = {
  matches: [seasonMatch(UPCOMING)],
  currentStreakResult: null,
  currentStreak: 0,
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
  opponent: { userId: "user-2", username: "ember", displayName: "Ember Mage", matchId: "match-1" },
  hasBye: false,
  message: null,
  seasonProgress: WEEK_ONE_PROGRESS,
  runningSeasonName: null
};

function thisWeekText(overrides: Partial<ProfileCurrentSeason>): string | null | undefined {
  render(<DashboardSeasonPanel summary={{ ...CURRENT_SEASON, ...overrides }} />);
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

  it("shows the vault summary from the profile's vault_summary and hides an unknown value", () => {
    switchLocale("en-US");
    const { unmount } = render(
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

    expect(screen.getByRole("heading", { name: "Vault Summary" })).toBeTruthy();
    expect(screen.getByText("Cards Available").nextElementSibling?.textContent).toBe("12,700");
    expect(screen.getByText("Unique Printings").nextElementSibling?.textContent).toBe("5,300");
    expect(screen.getByText("Decks Created").nextElementSibling?.textContent).toBe("3");
    expect(screen.queryByText("Total Vault Value")).toBeNull();
    unmount();

    render(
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
    expect(screen.queryByText("Cards Available")).toBeNull();
  });

  it("shows the last results as chips with the current, best and worst streak", () => {
    const streak: ProfileStreak = {
      recentResults: ["L", "L", "L", "W", "W", "W", "W", "L", "W", "W"],
      currentStreakResult: "W",
      currentStreak: 2,
      bestWinStreak: 4,
      worstLosingStreak: 3
    };

    render(<DashboardStreakPanel streak={streak} />);

    const chips = within(
      screen.getByRole("list", { name: "Last 10 results, oldest to newest" })
    ).getAllByRole("listitem");
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "L",
      "L",
      "L",
      "W",
      "W",
      "W",
      "W",
      "L",
      "W",
      "W"
    ]);
    expect(chips[0].className).toContain("is-loss");
    expect(chips[9].className).toContain("is-win");
    expect(screen.getByText("Current Streak").nextElementSibling?.textContent).toBe("W2");
    expect(screen.getByText("Best Win Streak").nextElementSibling?.textContent).toBe("4");
    expect(screen.getByText("Worst Losing Streak").nextElementSibling?.textContent).toBe("3");
    expect(screen.getByText("All seasons, playoffs included.")).toBeTruthy();
  });

  it("shows an empty streak for a new player", () => {
    render(
      <DashboardStreakPanel
        streak={{
          recentResults: [],
          currentStreakResult: null,
          currentStreak: 0,
          bestWinStreak: 0,
          worstLosingStreak: 0
        }}
      />
    );

    expect(screen.getByText("No counted matches yet.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Last 10 results, oldest to newest" })).toBeNull();
  });

  it("links each recent match to its match page with the result, score and deck", () => {
    renderWithRouter(
      <DashboardRecentMatchesPanel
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
      />
    );

    const [forfeit, loss] = screen.getAllByRole("link");
    expect(forfeit.getAttribute("href")).toBe("/seasons/season-1/matches/match-final");
    expect(forfeit.textContent).toContain("Final");
    expect(forfeit.textContent).toContain("Forfeit");
    expect(forfeit.textContent).toContain("No deck");
    expect(loss.getAttribute("href")).toBe("/seasons/season-1/matches/match-1");
    expect(loss.textContent).toContain("Spring League");
    expect(loss.textContent).toContain("Week 3");
    expect(loss.textContent).toContain("vs Ember Mage");
    expect(loss.textContent).toContain("L 1-2");
    expect(loss.textContent).toContain("Izzet Tempo");
  });

  it("shows a renamed deck under the name it was played with, then its name now in small brackets (#466)", () => {
    renderWithRouter(
      <DashboardRecentMatchesPanel
        matches={[
          recentMatch({ matchId: "renamed", currentDeckName: "Izzet Control" }),
          recentMatch({ matchId: "same" }),
          // The deck is gone: only the name it was played under.
          recentMatch({ matchId: "gone", currentDeckName: null })
        ]}
      />
    );

    expect(deckColumns(screen.getAllByRole("link"))).toEqual([
      "Izzet Tempo (Izzet Control)",
      "Izzet Tempo",
      "Izzet Tempo"
    ]);
    expect(screen.getByText("(Izzet Control)").tagName).toBe("SMALL");
  });

  it("shows no recent matches for a new player", () => {
    renderWithRouter(<DashboardRecentMatchesPanel matches={[]} />);

    expect(screen.getByText("No counted matches yet.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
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

    expect(screen.getByText("Most-Played Deck").nextElementSibling?.textContent).toBe(
      "Izzet Tempo · 9 matches"
    );
    expect(screen.getByText("Most-Played Color").nextElementSibling?.textContent).toBe(
      "Blue · 6 matches"
    );
    expect(screen.getByText("Toughest Opponent").nextElementSibling?.textContent).toBe(
      "Ember Mage · 1-2"
    );
    expect(screen.getByText("2-0 Sweep Rate").nextElementSibling?.textContent).toBe(
      "44% · 4 of 9"
    );
  });

  it("shows empty league insights for a new player", () => {
    render(<DashboardLeagueInsights insights={EMPTY_INSIGHTS} spotlight={null} />);

    expect(screen.getByText("Insights appear after your first counted matches.")).toBeTruthy();
    expect(screen.queryByText("Most-Played Deck")).toBeNull();
  });

  it("spotlights the most-played deck with its art, record and both win rates", () => {
    render(<DashboardDeckSpotlightPanel spotlight={SPOTLIGHT} />);

    expect(screen.getByRole("heading", { name: "Izzet Tempo" })).toBeTruthy();
    expect(screen.getByText("Spring League")).toBeTruthy();
    // The card's art crop, as deck boxes show covers (#467).
    expect(screen.getByRole("img", { name: "Counterspell" }).getAttribute("src")).toBe(
      "https://cards.scryfall.io/art_crop/front/counterspell.jpg"
    );
    expect(screen.getByText("Record").nextElementSibling?.textContent).toBe("7W - 2L");
    expect(screen.getByText("Match Win Rate").nextElementSibling?.textContent).toBe("78%");
    expect(screen.getByText("Game Win Rate").nextElementSibling?.textContent).toBe("71%");
  });

  it("falls back to the full card image when the spotlight card has no art crop", () => {
    const normal = "https://cards.scryfall.io/normal/front/counterspell.jpg";
    render(
      <DashboardDeckSpotlightPanel
        spotlight={{ ...SPOTLIGHT, representativeCard: { name: "Counterspell", imageUris: { normal } } }}
      />
    );

    expect(screen.getByRole("img", { name: "Counterspell" }).getAttribute("src")).toBe(normal);
  });

  it("shows the spotlight card's name in a framed card when its art fails to load (#683)", () => {
    render(<DashboardDeckSpotlightPanel spotlight={SPOTLIGHT} />);

    fireEvent.error(screen.getByRole("img", { name: "Counterspell" }));

    const fallback = screen.getByRole("img", { name: "Counterspell" });
    expect(fallback.tagName).not.toBe("IMG");
    expect(fallback.className).toContain("psl-profile-deck-spotlight-art psl-card-image-fallback");
    // The spotlight's card has no mana cost, so the frame shows the name alone.
    expect(fallback.textContent).toBe("Counterspell");
  });

  it("shows no deck spotlight for a new player", () => {
    render(<DashboardDeckSpotlightPanel spotlight={null} />);

    expect(screen.getByText("No season deck has a counted match yet.")).toBeTruthy();
  });

  it("lists each season with its set, finish, record, win rates and playoff result", () => {
    render(
      <DashboardSeasonHistoryPanel
        history={[
          historyRow({}),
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
          })
        ]}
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
      ["Season", "Set", "Finish", "Record", "Match Win Rate", "Game Win Rate", "Playoffs"],
      ["Spring League", "Foundations", "2nd of 8", "3-1", "75%", "67%", "Champion"],
      ["Summer League", "—", "—", "0-0", "—", "—", "—"]
    ]);
  });

  it("charts one match win rate point per season on a 0 to 100% axis", () => {
    const { container } = render(
      <DashboardWinRateTrend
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
    const points = container.querySelectorAll(".psl-profile-trend-point");
    expect(points).toHaveLength(2);
    // The axis runs from 100% at the top to 0% at the bottom, so the better season sits higher.
    expect(Number(points[0].getAttribute("cy"))).toBeLessThan(Number(points[1].getAttribute("cy")));
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("0%")).toBeTruthy();
  });

  it("styles the chips and the trend line with colors that hold up in both themes", () => {
    const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    // White chip text keeps at least 4.5:1 contrast on both chip colors.
    expect(styles).toContain(".psl-profile-streak-chip.is-win {\n  background: #2f6e40;");
    expect(styles).toContain(".psl-profile-streak-chip.is-loss {\n  background: #a24f45;");
    expect(styles).toContain(
      ".psl-profile-trend-line {\n  fill: none;\n  stroke: var(--psl-profile-trend-line);\n  stroke-width: 2;"
    );
    // The dark theme's green is too light on the light card, so the light theme darkens it.
    expect(styles).toContain(
      ':root[data-psl-theme="light"] .psl-profile-trend-chart {\n  --psl-profile-trend-line: #3d8a51;'
    );
    // The history headings take the theme's strong text color, as the shared table headings do.
    expect(styles).toContain(
      ".psl-profile-history-table th {\n  color: var(--psl-text-strong);\n  font-family:"
    );
  });

  it("lists this season's matches week by week and links each match to its page", () => {
    renderWithRouter(
      <DashboardSeasonProgress
        progress={{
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
        }}
        seasonId="season-1"
      />
    );

    const rows = within(
      screen.getByRole("list", { name: "This Season's Matches" })
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    const [loss, forfeit, bye, upcoming] = rows;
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
    expect(
      [loss, forfeit, upcoming].map((row) => within(row).getByRole("link").getAttribute("href"))
    ).toEqual([
      "/seasons/season-1/matches/match-1",
      "/seasons/season-1/matches/match-2",
      "/seasons/season-1/matches/match-4"
    ]);
  });

  it("shows a renamed deck in This Season's Matches under the name it was played with, then its name now (#466)", () => {
    renderWithRouter(
      <DashboardSeasonProgress
        progress={{
          ...WEEK_ONE_PROGRESS,
          matches: [
            seasonMatch({ currentDeckName: "Izzet Control" }),
            seasonMatch({ matchId: "match-2", roundLabel: "Week 2" })
          ]
        }}
        seasonId="season-1"
      />
    );

    const rows = within(screen.getByRole("list", { name: "This Season's Matches" })).getAllByRole("listitem");
    expect(deckColumns(rows)).toEqual(["Izzet Tempo (Izzet Control)", "Izzet Tempo"]);
    expect(within(rows[0]).getByText("(Izzet Control)").tagName).toBe("SMALL");
  });

  it("shows the season streak, the weekly win-rate trend, the current deck and pool progress", () => {
    switchLocale("en-US");
    const { container } = renderWithRouter(
      <DashboardSeasonProgress
        progress={{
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
        }}
        seasonId="season-1"
      />
    );

    expect(screen.getByText("Season Streak").nextElementSibling?.textContent).toBe("W2");
    expect(screen.getByText("Pool Progress").nextElementSibling?.textContent).toBe(
      "1,200 of 1,281 cards"
    );
    // The season's match win rate after each played week, with that week's games alongside.
    expect(
      screen.getByRole("img", {
        name: "Match win rate by week, oldest first: Week 1 0% (1-2), Week 2 50% (Forfeit), Semifinal 67% (2-0)"
      })
    ).toBeTruthy();
    const points = container.querySelectorAll(".psl-profile-trend-point");
    expect(points).toHaveLength(3);
    expect(Number(points[0].getAttribute("cy"))).toBeGreaterThan(Number(points[2].getAttribute("cy")));
    const deck = screen
      .getByRole("heading", { name: "Current Deck" })
      .closest(".psl-profile-panel-section") as HTMLElement;
    expect(within(deck).getByRole("heading", { name: "Izzet Tempo" })).toBeTruthy();
    expect(within(deck).getByText("Record").nextElementSibling?.textContent).toBe("7W - 2L");
    expect(within(deck).getByText("Match Win Rate").nextElementSibling?.textContent).toBe("78%");
    expect(within(deck).getByText("Game Win Rate").nextElementSibling?.textContent).toBe("71%");
  });

  it("shows the season's empty states in week one", () => {
    const { unmount } = renderWithRouter(
      <DashboardSeasonProgress progress={WEEK_ONE_PROGRESS} seasonId="season-1" />
    );

    expect(screen.getByRole("link").textContent).toContain("No result yet");
    expect(screen.getByText("Season Streak").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("No played weeks yet.")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Shown when your latest submitted result names a deck.")).toBeTruthy();
    expect(screen.getByText("Pool Progress").nextElementSibling?.textContent).toBe("0 of 281 cards");
    unmount();

    // Before the schedule is published, and for a season with no sets.
    renderWithRouter(
      <DashboardSeasonProgress
        progress={{ ...WEEK_ONE_PROGRESS, matches: [], poolProgress: null }}
        seasonId="season-1"
      />
    );
    expect(screen.getByText("No matches scheduled yet.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Pool Progress").nextElementSibling?.textContent).toBe("—");
  });

  it("shows no current deck when the latest submitted result names none", () => {
    renderWithRouter(
      <DashboardSeasonProgress
        progress={{
          ...WEEK_ONE_PROGRESS,
          matches: [seasonMatch({ result: "W", gameWins: 2, gameLosses: 0, deckName: null })]
        }}
        seasonId="season-1"
      />
    );

    const deck = screen
      .getByRole("heading", { name: "Current Deck" })
      .closest(".psl-profile-panel-section") as HTMLElement;
    // A deck is optional on a result, so a played season can have no current deck.
    expect(within(deck).getByText("Shown when your latest submitted result names a deck.")).toBeTruthy();
    expect(within(deck).queryByText(/No deck submitted/)).toBeNull();
  });

  it("shows no trend or history for a new player", () => {
    render(
      <>
        <DashboardWinRateTrend history={[]} />
        <DashboardSeasonHistoryPanel history={[]} />
      </>
    );

    expect(screen.getAllByText("No finished seasons yet.")).toHaveLength(2);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

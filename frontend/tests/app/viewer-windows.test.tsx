/// <reference types="node" />

import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { loadCurrentUser, loginUser } from "../../src/api/auth";
import {
  listSeasonRulesVersions,
  loadMatchResult,
  loadSeason,
  loadSeasonRulesVersionText,
  loadSeasonStandings,
  type MatchResult,
  type SeasonDetail,
  type StandingRow
} from "../../src/api/seasons";
import { loadCompleteCardPool, type CardPoolCard } from "../../src/api/vault";
import { announce, openViewerWindow, useAnnouncements, type PslAnnouncement } from "../../src/app/viewerWindows";
import { AppRoutes } from "../../src/routes/AppRoutes";
import type { CurrentUser } from "../../src/types/auth";

vi.mock("../../src/api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/auth")>()),
  loadCurrentUser: vi.fn(),
  loginUser: vi.fn()
}));

vi.mock("../../src/api/seasons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/seasons")>()),
  listSeasonRulesVersions: vi.fn(),
  loadMatchResult: vi.fn(),
  loadSeason: vi.fn(),
  loadSeasonRulesVersionText: vi.fn(),
  loadSeasonStandings: vi.fn()
}));

vi.mock("../../src/api/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/vault")>()),
  loadCompleteCardPool: vi.fn()
}));

const PLAYER: CurrentUser = {
  disabled: false,
  displayName: "Planeswalker",
  email: "player@example.test",
  emailVerified: true,
  id: "user-1",
  permissions: [],
  roles: ["user"],
  timezone: null,
  titles: [],
  username: "planeswalker"
};

const SEASON = {
  activeParticipantCount: 8,
  deckMinimumSize: 40,
  id: "season-1",
  includedBasicLandFallbackSet: null,
  lifecyclePhase: "regular_season",
  maxCopiesPerCard: null,
  name: "Friday Sealed",
  participantLimit: 8,
  playoffEndDate: "2026-09-12",
  playoffStartDate: "2026-09-05",
  rulesText: "Play **nice**.",
  rulesUpdatedAt: null,
  rulesUpdatedByName: null,
  selectedSet: { code: "fdn", id: "set-1", name: "Foundations" }
} as SeasonDetail;

const BOLT: CardPoolCard = {
  cmc: "1",
  collectorNumber: "141",
  finishes: ["nonfoil"],
  id: "printing-bolt",
  imageUris: {},
  manaCost: "{R}",
  name: "Lightning Bolt",
  oracleText: "Lightning Bolt deals 3 damage to any target.",
  rarity: "uncommon",
  set: {
    code: "fdn",
    groupCode: null,
    groupName: null,
    iconSvgUri: null,
    id: "set-1",
    name: "Foundations",
    releasedAt: null
  },
  typeLine: "Instant"
};

const MEMBER_STANDING: StandingRow = {
  gameWins: 2,
  matchRecord: "1-0",
  member: { avatarUrl: null, displayName: "Member", id: "user-2", username: "member" },
  powerRanking: "-",
  rank: 1,
  totalPoints: 3
};

function matchResult(status: MatchResult["status"]): MatchResult {
  return {
    attemptNumber: 1,
    autoConfirmAt: null,
    id: "result-1",
    matchId: "match-1",
    playerOneGameWins: 2,
    playerTwoGameWins: 1,
    status,
    submissions: [
      {
        hasDeck: true,
        id: "submission-2",
        kind: "entry",
        note: null,
        playerOneGameWins: 2,
        playerTwoGameWins: 1,
        seasonDeckId: "deck-2",
        seasonDeckName: "Red Deck",
        submittedAt: "2026-06-07T20:30:00Z",
        submittedDeck: {
          cards: [
            {
              card: { ...BOLT, colorIdentity: ["R"], colors: ["R"], keywords: [], layout: "normal", power: null, toughness: null },
              cardName: "Lightning Bolt",
              cardPrintingId: "printing-bolt",
              collectorNumber: "141",
              setCode: "fdn"
            }
          ],
          currentDeckName: "Red Deck",
          seasonDeckId: "deck-2",
          seasonDeckName: "Red Deck"
        },
        updatedAt: "2026-06-07T20:30:00Z",
        userId: "user-2",
        winnerUserId: "user-2"
      }
    ],
    winnerUserId: "user-2"
  };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: PLAYER });
  vi.mocked(loadSeason).mockResolvedValue(SEASON);
  vi.mocked(loadSeasonStandings).mockResolvedValue([MEMBER_STANDING]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("viewer window styles", () => {
  it("lays out a viewer window as a slim PSL header over the viewer", () => {
    const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    expect(styles).toContain(".psl-viewer-window {\n  display: grid;\n  gap: 1rem;\n}");
    expect(styles).toContain(".psl-viewer-window-header {\n  display: flex;\n  align-items: center;\n  gap: 0.75rem;\n}");
    expect(styles).toContain(".psl-viewer-window-header .title {\n  flex: 1;\n  margin-bottom: 0;\n}");
  });
});

describe("openViewerWindow", () => {
  it("opens one named window per kind at its size, brings it to the front, and reuses it", () => {
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);

    expect(openViewerWindow("card", "/window/cards/card-1")).toBe("window");
    expect(openViewerWindow("card", "/window/cards/card-2")).toBe("window");
    expect(openViewerWindow("weekly-add", "/window/seasons/season-1/weekly-add?week=3")).toBe("window");

    expect(vi.mocked(window.open).mock.calls).toEqual([
      ["/window/cards/card-1", "psl-card", "popup,width=520,height=760"],
      ["/window/cards/card-2", "psl-card", "popup,width=520,height=760"],
      ["/window/seasons/season-1/weekly-add?week=3", "psl-weekly-add", "popup,width=1200,height=900"]
    ]);
    expect(opened.focus).toHaveBeenCalledTimes(3);
  });

  it("names and sizes the pool, deck, import and rules windows", () => {
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);

    openViewerWindow("pool", "/pool");
    openViewerWindow("deck", "/deck");
    openViewerWindow("import", "/import");
    openViewerWindow("rules", "/rules");

    expect(vi.mocked(window.open).mock.calls.map(([, name, features]) => [name, features])).toEqual([
      ["psl-pool", "popup,width=1200,height=850"],
      ["psl-deck", "popup,width=1200,height=850"],
      ["psl-import", "popup,width=900,height=850"],
      ["psl-rules", "popup,width=760,height=850"]
    ]);
  });

  it("reports a window the browser blocked", () => {
    vi.mocked(window.open).mockReturnValue(null);

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("blocked");
  });

  it("keeps the in-page pop-up under 768 px wide, without opening a window", () => {
    vi.stubGlobal("innerWidth", 767);

    expect(openViewerWindow("card", "/window/cards/card-1")).toBe("narrow");
    expect(window.open).not.toHaveBeenCalled();
  });
});

function Listener({ onAnnouncement }: { onAnnouncement: (message: PslAnnouncement) => void }) {
  useAnnouncements(onAnnouncement);
  return null;
}

describe("announcements", () => {
  it("reach every other PSL page on the psl BroadcastChannel, but not the page that sent them", async () => {
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);
    const otherPage = new BroadcastChannel("psl");

    announce({ type: "vault-changed" });
    otherPage.postMessage({ deckIds: ["deck-1"], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });

    await waitFor(() => {
      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({ deckIds: ["deck-1"], seasonId: "season-1", type: "season-pool-changed" })
      );
    });
    expect(received).toHaveBeenCalledTimes(1);
    otherPage.close();
  });

  it("go through the storage event without BroadcastChannel, leaving nothing stored", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);

    announce({ type: "vault-changed" });
    expect(setItem).toHaveBeenCalledWith("psl", expect.stringContaining('"type":"vault-changed"'));
    expect(localStorage.getItem("psl")).toBeNull();

    window.dispatchEvent(
      new StorageEvent("storage", { key: "psl", newValue: JSON.stringify({ from: "other-page", type: "vault-changed" }) })
    );
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ type: "vault-changed" }));
    setItem.mockRestore();
  });
});

describe("viewer window routes", () => {
  // The windows are lazy route chunks: importing them first keeps a busy run's cold imports out of each test's waits.
  beforeAll(async () => {
    await Promise.all([
      import("../../src/features/commissioner/SeasonRulesSection"),
      import("../../src/features/results/SubmittedDeckModal"),
      import("../../src/features/seasons/SeasonPage"),
      import("../../src/features/seasons/SeasonPlayerPoolModal")
    ]);
  });

  it("show the season rules alone, with the window's title and an Open PSL link instead of the navbar", async () => {
    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    const openPsl = screen.getByRole("link", { name: "Open PSL" });
    expect(openPsl.getAttribute("href")).toBe("/home");
    expect(openPsl.getAttribute("target")).toBe("_blank");
    await waitFor(() => expect(document.title).toBe("Season rules · Friday Sealed · PSL"));
    expect(screen.getByText("nice")).toBeTruthy();
    expect(screen.getByText("Configured season settings:")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadSeason).toHaveBeenCalledWith("season-1");
  });

  it("show another player's card pool alone, with details-only card pop-ups (#328)", async () => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([
      {
        card: BOLT,
        finish: "nonfoil",
        id: "entry-1",
        includedBasicLand: false,
        ownerUserId: "user-2",
        quantity: 3,
        seasonId: "season-1",
        updatedAt: "2026-06-07T20:30:00Z"
      }
    ]);
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/pools/user-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's card pool" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's card pool · PSL"));
    expect(await screen.findByText("3 cards")).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-2");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    const card = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/You own/)).toBeNull();
  });

  it("show a match's played deck alone, titled with the player and the deck", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck · PSL"));
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View details for Lightning Bolt" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadMatchResult).toHaveBeenCalledWith("season-1", "match-1");
  });

  it("show no deck for a forfeit, as Deck used does", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("forfeit"));

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This deck is not available.");
    expect(screen.queryByRole("button", { name: "View details for Lightning Bolt" })).toBeNull();
  });

  it("show a saved rules version to a commissioner, whose Restore goes to the page that opened it", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    const openerPage = new BroadcastChannel("psl");
    const restored = vi.fn();
    openerPage.onmessage = (event: MessageEvent) => restored(event.data);
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    const title = await screen.findByRole("heading", { level: 1, name: /^Version from Nov 20, 2026, 10:30\sAM EST$/ });
    await waitFor(() => expect(document.title).toBe(`${title.textContent} · PSL`));
    expect(screen.getByRole("heading", { name: "First rules" })).toBeTruthy();
    expect(loadSeasonRulesVersionText).toHaveBeenCalledWith("season-1", "version-1");

    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(restored).toHaveBeenCalledWith(
        expect.objectContaining({
          pageId: "opener-page",
          rulesText: "# First rules",
          seasonId: "season-1",
          type: "rules-version-restore"
        })
      );
    });
    expect(close).toHaveBeenCalled();
    openerPage.close();
    close.mockRestore();
  });

  it("keep a saved rules version from a player without the commissioner portal", async () => {
    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(loadSeasonRulesVersionText).not.toHaveBeenCalled();
  });

  it("ask a signed-out visitor to sign in and come back to the window afterwards", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "unauthenticated" });
    vi.mocked(loginUser).mockResolvedValue({ status: "authenticated", user: PLAYER });
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules");

    await user.type(await screen.findByLabelText("Username or email"), "planeswalker");
    await user.type(screen.getByLabelText("Password"), "secret-password");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
  });
});

/// <reference types="node" />

import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";
import { headingProblems } from "../headings";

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
import { loadSandboxStatus } from "../../src/api/sandbox";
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
  additionalSelectedSets: [] as SeasonDetail["additionalSelectedSets"],
  businessTimezone: "America/New_York",
  deckMinimumSize: 40,
  id: "season-1",
  includedBasicLandFallbackSet: null,
  initialPackCount: 6,
  lifecyclePhase: "regular_season",
  maxCopiesPerCard: null,
  name: "Friday Sealed",
  participantLimit: 8,
  playoffEndDate: "2026-09-12",
  playoffStartDate: "2026-09-05",
  rulesText: "Play **nice**.",
  rulesUpdatedAt: null,
  rulesUpdatedByName: null,
  seasonEndDate: "2026-08-29",
  seasonPackCount: 15,
  seasonStartDate: "2026-06-06",
  secondarySeasonPackCount: 0,
  selectedSet: { code: "fdn", id: "set-1", name: "Foundations" },
  status: "active",
  weekStartDay: "saturday"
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
    resolutionSource: null,
    resolvedAt: null,
    resolvedByUserId: null,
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

// No BroadcastChannel, and storage refuses PSL's messages, as a full or denied localStorage does: nothing goes out.
function refuseAnnouncements() {
  vi.stubGlobal("BroadcastChannel", undefined);
  const setItem = Storage.prototype.setItem;
  const refuse = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === "psl") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    });
  onTestFinished(() => refuse.mockRestore());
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

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("window");
    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-3")).toBe("window");
    expect(openViewerWindow("weekly-add", "/window/seasons/season-1/weekly-add?week=3")).toBe("window");

    expect(vi.mocked(window.open).mock.calls).toEqual([
      ["/window/seasons/season-1/pools/user-2", "psl-pool", "popup,width=1200,height=850"],
      ["/window/seasons/season-1/pools/user-3", "psl-pool", "popup,width=1200,height=850"],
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

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("narrow");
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

  it("say whether they went out, and never throw when storage refuses them", () => {
    expect(announce({ type: "vault-changed" })).toBe(true);

    vi.stubGlobal("BroadcastChannel", undefined);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    onTestFinished(() => setItem.mockRestore());

    expect(announce({ type: "vault-changed" })).toBe(false);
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

  function listenAsAnotherPage() {
    const channel = new BroadcastChannel("psl");
    const heard = vi.fn();
    channel.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => channel.close());
    return { channel, heard };
  }

  // Cards open in-page everywhere (#523): an old card window's address is no page now.
  it("have no card window", async () => {
    renderAt("/window/cards/printing-bolt");

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
  });

  // The router matches "/window/" in any case, and so does the shell's navbar check (#684).
  it("show a window without the navbar at an upper-case /WINDOW/ path", async () => {
    renderAt("/WINDOW/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(headingProblems()).toEqual([]);
  });

  it("show the season rules alone, with the window's title and no navbar or Open PSL link (#524)", async () => {
    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    // The player closes the window to get back to PSL (#524).
    expect(screen.queryByRole("link", { name: "Open PSL" })).toBeNull();
    await waitFor(() => expect(document.title).toBe("Season rules · Friday Sealed · PSL"));
    expect(screen.getByText("nice")).toBeTruthy();
    // League information first, then the written rules (#521).
    const text = document.body.textContent ?? "";
    expect(text.indexOf(screen.getByRole("region", { name: "League information" }).textContent ?? "")).toBeLessThan(
      text.indexOf("nice")
    );
    expect(screen.queryByText("Configured season settings:")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadSeason).toHaveBeenCalledWith("season-1");
  });

  // The pop-up's rules headings start at h3 under its h2 title; the window keeps them under an h2 too (#684).
  it.each([
    ["saved rules with headings", "# League Rules\n\n## Decks\n\nPlay **nice**.", "League Rules", 4],
    ['saved rules that start at "##"', "## Decks\n\nPlay **nice**.", "Decks", 3],
    ["the Season 4 rules", null, "Overview", null]
  ])("keep the rules window's headings in order for %s", async (_name, rulesText, firstHeading, decksLevel) => {
    vi.mocked(loadSeason).mockResolvedValue({ ...SEASON, rulesText });

    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 3, name: firstHeading })).toBeTruthy();
    if (decksLevel !== null) {
      // "##" is an h3 until a "#" heading has come, then an h4; as an h3 it keeps the h4 look.
      expect(screen.getByRole("heading", { level: decksLevel, name: "Decks" }).className).toBe(
        decksLevel === 3 ? "psl-rules-subheading" : ""
      );
    }
    expect(headingProblems()).toEqual([]);
  });

  it("leave the sandbox toolbar out of a window, while a normal page keeps it (#524)", async () => {
    // The sandbox is on. No clock offset, so the sign-in check stores nothing and reloads nothing.
    vi.mocked(loadSandboxStatus).mockResolvedValue({
      clock: null,
      currentUserId: "user-1",
      enabled: true,
      seasons: [],
      users: []
    });
    onTestFinished(() => {
      vi.mocked(loadSandboxStatus).mockReset();
    });

    const viewerWindow = renderAt("/window/seasons/season-1/rules");
    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    // The window still checks the sandbox clock, so it follows the sandbox date; it only shows no toolbar.
    await waitFor(() => expect(loadSandboxStatus).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("region", { name: "Sandbox tools" })).toBeNull();
    viewerWindow.unmount();

    renderAt("/seasons/season-1");
    const toolbar = await screen.findByRole("region", { name: "Sandbox tools" });
    expect(screen.getByRole("navigation", { name: "main navigation" }).nextElementSibling).toBe(toolbar);
  });

  it("show another player's card pool alone, with details-only card pop-ups inside the window (#328, #523)", async () => {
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
    // Without ?week=, today's pool.
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-2", null);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();

    // The browser would open a window; the card still opens in this one.
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    expect(window.open).not.toHaveBeenCalled();
    const card = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/You own/)).toBeNull();
    expect(within(card).queryByText(/blocked the window/)).toBeNull();
  });

  it.each([
    ["?week=2", 2, "Member's card pool, Week 2"],
    ["?week=1000", 1000, "Member's card pool, Week 1000"],
    // Not a week: today's pool, and the title names none.
    ["?week=next", null, "Member's card pool"],
    ["?week=0", null, "Member's card pool"],
    ["?week=1001", null, "Member's card pool"],
    [`?week=${"9".repeat(400)}`, null, "Member's card pool"]
  ])("show another player's card pool as of the week in the address (%s) (#655)", async (search, week, title) => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([]);

    renderAt(`/window/seasons/season-1/pools/user-2${search}`);

    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe(`${title} · PSL`));
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-2", week);
  });

  it("load the card pool again when this season's pool changes elsewhere, not another season's", async () => {
    const poolEntry = (quantity: number) => ({
      card: BOLT,
      finish: "nonfoil" as const,
      id: "entry-1",
      includedBasicLand: false,
      ownerUserId: "user-2",
      quantity,
      seasonId: "season-1",
      updatedAt: "2026-06-07T20:30:00Z"
    });
    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(3)]);
    const otherPage = listenAsAnotherPage();

    renderAt("/window/seasons/season-1/pools/user-2");
    expect(await screen.findByText("3 cards")).toBeTruthy();

    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(4)]);
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-2", type: "season-pool-changed" });
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });

    expect(await screen.findByText("4 cards")).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledTimes(2);
  });

  it("show a match's played deck alone, titled with the player and the deck, with details-only card pop-ups inside the window (#328, #523)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck · PSL"));
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadMatchResult).toHaveBeenCalledWith("season-1", "match-1");
    // With no pop-up title, the deck's chart names sit right under the window's h1 (#684).
    expect(headingProblems()).toEqual([]);

    // The browser would open a window; the card still opens in this one.
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    expect(window.open).not.toHaveBeenCalled();
    const card = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/blocked the window/)).toBeNull();
  });

  it("title a renamed deck with the name it was played under, then its name now (#466)", async () => {
    const renamed = matchResult("confirmed");
    renamed.submissions = renamed.submissions.map((submission) => ({
      ...submission,
      submittedDeck: submission.submittedDeck && { ...submission.submittedDeck, currentDeckName: "Red Aggro" }
    }));
    vi.mocked(loadMatchResult).mockResolvedValue(renamed);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck (Red Aggro) · PSL"));
  });

  it("say a played deck under the season's minimum was entered short, with its snapshot as it was (#756)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByText("Entered with 1 of 40 cards.")).toBeTruthy();
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(loadSeason).toHaveBeenCalledWith("season-1");
  });

  it("show no deck for a match with no result (#740)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(null);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This deck is not available.");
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
    // The rules' "#" heading is an h3, under the window's h2 as in the pop-up (#684).
    expect(headingProblems()).toEqual([]);
    expect(loadSeasonRulesVersionText).toHaveBeenCalledWith("season-1", "version-1");

    await user.click(screen.getByRole("button", { name: "Restore" }));
    // Restore asks first, and tells the opener nothing until it's confirmed (#361).
    const restoreStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(
      within(restoreStep).getByText(
        "Replace the rules text in the editor that opened this window with this version? Save rules there to keep it."
      )
    ).toBeTruthy();
    expect(restored).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await confirmStep(user, "Restore");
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

  it("keep a rules version window open and say so when Restore cannot reach the page that opened it", async () => {
    refuseAnnouncements();
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    await confirmStep(user, "Restore");

    // The reason shows in the confirm step, which stays open (#361).
    const restoreStep = screen.getByRole("dialog", { name: "Restore rules version" });
    expect((await within(restoreStep).findByRole("alert")).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Restore this version from there."
    );
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "First rules" })).toBeTruthy();
  });

  // A version whose rules start at "##" keeps that heading an h3, under the window's h2 (#684).
  it('keep a rules version that starts at "##" in heading order', async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("## Decks\n\n- Forty cards");

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect((await screen.findByRole("heading", { level: 3, name: "Decks" })).className).toBe("psl-rules-subheading");
    expect(headingProblems()).toEqual([]);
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

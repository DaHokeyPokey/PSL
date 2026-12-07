/// <reference types="node" />

import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";

import { loadCurrentUser, loginUser } from "../../src/api/auth";
import { loadCard, type CardSearchItem } from "../../src/api/cards";
import { loadProfileDeckCardUsage, loadSeasonCardUsage } from "../../src/api/decks";
import { loadProfileVault } from "../../src/api/profile";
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
import { changeCardPoolFinish, loadCompleteCardPool, type CardPoolCard, type CardPoolEntry } from "../../src/api/vault";
import { announce, openViewerWindow, useAnnouncements, type PslAnnouncement } from "../../src/app/viewerWindows";
import { AppRoutes } from "../../src/routes/AppRoutes";
import type { CurrentUser } from "../../src/types/auth";

vi.mock("../../src/api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/auth")>()),
  loadCurrentUser: vi.fn(),
  loginUser: vi.fn()
}));

vi.mock("../../src/api/cards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/cards")>()),
  loadCard: vi.fn()
}));

vi.mock("../../src/api/decks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/decks")>()),
  loadProfileDeckCardUsage: vi.fn(),
  loadSeasonCardUsage: vi.fn()
}));

vi.mock("../../src/api/profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/profile")>()),
  loadProfileVault: vi.fn()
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
  changeCardPoolFinish: vi.fn(),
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
  secondarySelectedSet: null,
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

const NO_RECORD = {
  gameLosses: 0,
  gameWinRate: null,
  gameWins: 0,
  lastPlayedAt: null,
  matchLosses: 0,
  matchWinRate: null,
  matchWins: 0,
  matchesPlayed: 0
};

// Lightning Bolt as card search lists it, which the card window loads by id.
const BOLT_ITEM: CardSearchItem = {
  ...BOLT,
  colorIdentity: ["R"],
  colors: ["R"],
  keywords: [],
  layout: "normal",
  power: null,
  toughness: null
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
      import("../../src/features/seasons/SeasonPlayerPoolModal"),
      import("../../src/features/vault/VaultCardInspector")
    ]);
  });

  function listenAsAnotherPage() {
    const channel = new BroadcastChannel("psl");
    const heard = vi.fn();
    channel.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => channel.close());
    return { channel, heard };
  }

  it("show a card alone with its details only when it opened without the player's context (#328)", async () => {
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);

    renderAt("/window/cards/printing-bolt");

    expect(await screen.findByRole("heading", { level: 1, name: "Lightning Bolt" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Lightning Bolt · PSL"));
    expect(screen.getByRole("link", { name: "Open PSL" }).getAttribute("href")).toBe("/home");
    const card = screen.getByRole("region", { name: "Lightning Bolt details" });
    expect(within(card).getByText("Lightning Bolt deals 3 damage to any target.")).toBeTruthy();
    expect(within(card).getByText(/Foundations \(FDN\) #141/)).toBeTruthy();
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/You own/)).toBeNull();
    // The window closes like any browser window; the pop-up's close buttons stay out.
    expect(within(card).queryByRole("button", { name: "Close card details" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(loadCard).toHaveBeenCalledWith("printing-bolt");
    expect(loadProfileVault).not.toHaveBeenCalled();
    expect(loadCompleteCardPool).not.toHaveBeenCalled();
    expect(loadProfileDeckCardUsage).not.toHaveBeenCalled();
    expect(loadSeasonCardUsage).not.toHaveBeenCalled();
  });

  it("show a Vault card with the saved Vault's copies and profile decks, whose tags open the deck on the opener", async () => {
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);
    vi.mocked(loadProfileVault).mockResolvedValue({
      items: [
        {
          card: BOLT,
          id: "vault-entry-1",
          ownerUserId: "user-1",
          personalQuantity: 2,
          seasonFloorQuantity: 0,
          seasonHolds: [],
          totalQuantity: 2,
          updatedAt: "2026-06-07T20:30:00Z"
        }
      ],
      owner: { displayName: "Planeswalker", id: "user-1", username: "planeswalker" },
      version: "vault-v1"
    });
    vi.mocked(loadProfileDeckCardUsage).mockResolvedValue([{ copyCount: 2, deckId: "deck-1", name: "Burn" }]);
    const opener = listenAsAnotherPage();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();

    renderAt("/window/cards/printing-bolt?opener=opener-page&vault=profile");

    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    expect(await within(card).findByText("You own 2")).toBeTruthy();
    expect(loadProfileDeckCardUsage).toHaveBeenCalledWith("Lightning Bolt");
    await user.click(await within(card).findByRole("button", { name: "Open Burn, 2 copies" }));

    await waitFor(() => {
      expect(opener.heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckId: "deck-1", pageId: "opener-page", type: "open-deck" })
      );
    });
    expect(close).toHaveBeenCalled();
    expect(within(card).queryByRole("heading", { name: "Card record" })).toBeNull();
    expect(loadCompleteCardPool).not.toHaveBeenCalled();
  });

  it("show a Season Pool card with the pool's copies, season decks and card record, and change its finish there", async () => {
    const entry: CardPoolEntry = {
      card: { ...BOLT, finishes: ["nonfoil", "foil"] },
      finish: "nonfoil",
      id: "entry-1",
      includedBasicLand: false,
      ownerUserId: "user-1",
      quantity: 3,
      seasonId: "season-1",
      updatedAt: "2026-06-07T20:30:00Z"
    };
    vi.mocked(loadCard).mockResolvedValue({ ...BOLT_ITEM, finishes: ["nonfoil", "foil"] });
    vi.mocked(loadCompleteCardPool).mockResolvedValue([entry]);
    vi.mocked(loadSeasonCardUsage).mockResolvedValue({
      decks: [{ copyCount: 3, deckId: "season-deck-1", name: "Red Deck" }],
      record: {
        gameLosses: 1,
        gameWinRate: "0.6667",
        gameWins: 2,
        lastPlayedAt: null,
        matchLosses: 0,
        matchWinRate: "1.0000",
        matchWins: 1,
        matchesPlayed: 1
      }
    });
    vi.mocked(changeCardPoolFinish).mockResolvedValue({
      fromEntry: { ...entry, quantity: 2 },
      toEntry: { ...entry, finish: "foil", id: "entry-2", quantity: 1 }
    });
    const pages = listenAsAnotherPage();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();

    renderAt("/window/cards/printing-bolt?entry=entry-1&opener=opener-page&season=season-1");

    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    expect(await within(card).findByText("You own 3")).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-1");
    expect(loadSeasonCardUsage).toHaveBeenCalledWith("season-1", "Lightning Bolt");
    expect(await within(card).findByRole("heading", { name: "Card record" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Open Red Deck, 3 copies" })).toBeTruthy();
    expect(loadProfileVault).not.toHaveBeenCalled();

    const form = within(card).getByRole("form", { name: "Change finish" });
    await user.click(within(form).getByRole("button", { name: "Change finish" }));
    // Asks first in the window too, and sends nothing until it's confirmed (#361).
    const changeStep = await screen.findByRole("dialog", { name: "Change finish" });
    expect(within(changeStep).getByText("Move 1 copy of Lightning Bolt from nonfoil to foil?")).toBeTruthy();
    expect(changeCardPoolFinish).not.toHaveBeenCalled();
    await confirmStep(user, "Change finish");

    expect((await screen.findByText("Moved 1 copy to foil.")).closest(".psl-toast-notification-success")).toBeTruthy();
    expect(changeCardPoolFinish).toHaveBeenCalledWith({
      cardPrintingId: "printing-bolt",
      fromFinish: "nonfoil",
      quantity: 1,
      seasonId: "season-1",
      toFinish: "foil"
    });
    // Both rows count: 2 nonfoil and 1 foil.
    expect(within(card).getByText("You own 3")).toBeTruthy();
    // The Season Vault that opened the window reloads its pool, as after a Weekly Add save.
    await waitFor(() => {
      expect(pages.heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckIds: [], seasonId: "season-1", type: "season-pool-changed" })
      );
    });

    // Its deck tag names the season, so the opener's season modules open the deck, not its profile ones.
    await user.click(within(card).getByRole("button", { name: "Open Red Deck, 3 copies" }));
    await waitFor(() => {
      expect(pages.heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckId: "season-deck-1", pageId: "opener-page", seasonId: "season-1", type: "open-deck" })
      );
    });
    expect(close).toHaveBeenCalled();
  });

  it("keep a finish change when the pool load sent before it answers after it", async () => {
    const entry: CardPoolEntry = {
      card: { ...BOLT, finishes: ["nonfoil", "foil"] },
      finish: "nonfoil",
      id: "entry-1",
      includedBasicLand: false,
      ownerUserId: "user-1",
      quantity: 3,
      seasonId: "season-1",
      updatedAt: "2026-06-07T20:30:00Z"
    };
    vi.mocked(loadCard).mockResolvedValue({ ...BOLT_ITEM, finishes: ["nonfoil", "foil"] });
    vi.mocked(loadCompleteCardPool).mockResolvedValue([entry]);
    vi.mocked(loadSeasonCardUsage).mockResolvedValue({ decks: [], record: { ...NO_RECORD } });
    vi.mocked(changeCardPoolFinish).mockResolvedValue({
      fromEntry: { ...entry, quantity: 2 },
      toEntry: { ...entry, finish: "foil", id: "entry-2", quantity: 1 }
    });
    const otherPage = listenAsAnotherPage();
    const user = userEvent.setup();

    renderAt("/window/cards/printing-bolt?entry=entry-1&opener=opener-page&season=season-1");
    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    const form = await within(card).findByRole("form", { name: "Change finish" });
    expect(within(form).getByRole("spinbutton").getAttribute("max")).toBe("3");

    // Another page's change loads the pool again; that load answers with the pool as it stood before the move.
    let releaseLoad = () => undefined as void;
    vi.mocked(loadCompleteCardPool).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseLoad = () => resolve([entry]);
        })
    );
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });
    await waitFor(() => expect(loadCompleteCardPool).toHaveBeenCalledTimes(2));
    await user.click(within(form).getByRole("button", { name: "Change finish" }));
    await confirmStep(user, "Change finish");
    expect(await screen.findByText("Moved 1 copy to foil.")).toBeTruthy();
    expect(within(form).getByRole("spinbutton").getAttribute("max")).toBe("2");

    await act(async () => {
      releaseLoad();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(form).getByRole("spinbutton").getAttribute("max")).toBe("2");
  });

  it("stay open and say so when a deck tag cannot reach the page that opened the window", async () => {
    refuseAnnouncements();
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);
    vi.mocked(loadProfileVault).mockResolvedValue({
      items: [],
      owner: { displayName: "Planeswalker", id: "user-1", username: "planeswalker" },
      version: "vault-v1"
    });
    vi.mocked(loadProfileDeckCardUsage).mockResolvedValue([{ copyCount: 2, deckId: "deck-1", name: "Burn" }]);
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();

    renderAt("/window/cards/printing-bolt?opener=opener-page&vault=profile");
    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    await user.click(await within(card).findByRole("button", { name: "Open Burn, 2 copies" }));

    expect(
      (await screen.findByRole("alert")).textContent
    ).toBe("Couldn't reach the PSL page that opened this window. Open the deck from there.");
    expect(close).not.toHaveBeenCalled();
  });

  it("load a Season Pool card's copies and decks again when this season's pool changes elsewhere, not another's", async () => {
    const entry: CardPoolEntry = {
      card: BOLT,
      finish: "nonfoil",
      id: "entry-1",
      includedBasicLand: false,
      ownerUserId: "user-1",
      quantity: 3,
      seasonId: "season-1",
      updatedAt: "2026-06-07T20:30:00Z"
    };
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);
    vi.mocked(loadCompleteCardPool).mockResolvedValue([entry]);
    vi.mocked(loadSeasonCardUsage).mockResolvedValue({
      decks: [{ copyCount: 3, deckId: "season-deck-1", name: "Red Deck" }],
      record: { ...NO_RECORD }
    });
    const otherPage = listenAsAnotherPage();

    renderAt("/window/cards/printing-bolt?opener=opener-page&season=season-1");
    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    expect(await within(card).findByText("You own 3")).toBeTruthy();
    expect(await within(card).findByRole("button", { name: "Open Red Deck, 3 copies" })).toBeTruthy();

    // A Weekly Add save elsewhere took a copy out of the pool and out of Red Deck.
    vi.mocked(loadCompleteCardPool).mockResolvedValue([{ ...entry, quantity: 2 }]);
    vi.mocked(loadSeasonCardUsage).mockResolvedValue({
      decks: [{ copyCount: 2, deckId: "season-deck-1", name: "Red Deck" }],
      record: { ...NO_RECORD }
    });
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-2", type: "season-pool-changed" });
    otherPage.channel.postMessage({ deckIds: ["season-deck-1"], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });

    expect(await within(card).findByText("You own 2")).toBeTruthy();
    expect(await within(card).findByRole("button", { name: "Open Red Deck, 2 copies" })).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledTimes(2);
    expect(loadSeasonCardUsage).toHaveBeenCalledTimes(2);
  });

  it("show a deck's new name on its tag when it is renamed elsewhere, for this card's decks only (#466)", async () => {
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);
    vi.mocked(loadCompleteCardPool).mockResolvedValue([
      {
        card: BOLT,
        finish: "nonfoil",
        id: "entry-1",
        includedBasicLand: false,
        ownerUserId: "user-1",
        quantity: 3,
        seasonId: "season-1",
        updatedAt: "2026-06-07T20:30:00Z"
      }
    ]);
    vi.mocked(loadSeasonCardUsage).mockResolvedValue({
      decks: [{ copyCount: 3, deckId: "season-deck-1", name: "Red Deck" }],
      record: { ...NO_RECORD }
    });
    const otherPage = listenAsAnotherPage();

    renderAt("/window/cards/printing-bolt?opener=opener-page&season=season-1");
    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    expect(await within(card).findByRole("button", { name: "Open Red Deck, 3 copies" })).toBeTruthy();

    vi.mocked(loadSeasonCardUsage).mockResolvedValue({
      decks: [{ copyCount: 3, deckId: "season-deck-1", name: "Red Aggro" }],
      record: { ...NO_RECORD }
    });
    // A profile deck and another season's deck are not this card's season decks.
    otherPage.channel.postMessage({ deckId: "deck-1", from: "other-page", name: "Burn", type: "deck-renamed" });
    otherPage.channel.postMessage({
      deckId: "season-deck-9",
      from: "other-page",
      name: "Elsewhere",
      seasonId: "season-2",
      type: "deck-renamed"
    });
    otherPage.channel.postMessage({
      deckId: "season-deck-1",
      from: "other-page",
      name: "Red Aggro",
      seasonId: "season-1",
      type: "deck-renamed"
    });

    expect(await within(card).findByRole("button", { name: "Open Red Aggro, 3 copies" })).toBeTruthy();
    expect(loadSeasonCardUsage).toHaveBeenCalledTimes(2);
  });

  it("load a Vault card's copies again when the Vault changes elsewhere, through the storage event too", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const vaultWith = (totalQuantity: number) => ({
      items: [
        {
          card: BOLT,
          id: "vault-entry-1",
          ownerUserId: "user-1",
          personalQuantity: totalQuantity,
          seasonFloorQuantity: 0,
          seasonHolds: [],
          totalQuantity,
          updatedAt: "2026-06-07T20:30:00Z"
        }
      ],
      owner: { displayName: "Planeswalker", id: "user-1", username: "planeswalker" },
      version: "vault-v1"
    });
    vi.mocked(loadCard).mockResolvedValue(BOLT_ITEM);
    vi.mocked(loadProfileVault).mockResolvedValue(vaultWith(2));
    vi.mocked(loadProfileDeckCardUsage).mockResolvedValue([]);

    renderAt("/window/cards/printing-bolt?opener=opener-page&vault=profile");
    const card = await screen.findByRole("region", { name: "Lightning Bolt details" });
    expect(await within(card).findByText("You own 2")).toBeTruthy();

    // An Import window added two more.
    vi.mocked(loadProfileVault).mockResolvedValue(vaultWith(4));
    window.dispatchEvent(
      new StorageEvent("storage", { key: "psl", newValue: JSON.stringify({ from: "import-window", type: "vault-changed" }) })
    );

    expect(await within(card).findByText("You own 4")).toBeTruthy();
    expect(loadProfileDeckCardUsage).toHaveBeenCalledTimes(2);
  });

  it("say so when the card cannot load", async () => {
    vi.mocked(loadCard).mockRejectedValue(new Error("Card not found."));

    renderAt("/window/cards/missing-printing");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "We could not load this card.");
    expect(loadCard).toHaveBeenCalledWith("missing-printing");
  });

  it("show the season rules alone, with the window's title and an Open PSL link instead of the navbar", async () => {
    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    const openPsl = screen.getByRole("link", { name: "Open PSL" });
    expect(openPsl.getAttribute("href")).toBe("/home");
    expect(openPsl.getAttribute("target")).toBe("_blank");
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

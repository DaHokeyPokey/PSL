import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";
import { switchLocale } from "../locale";

import { DeckLibraryPanel } from "../../src/features/vault/DeckLibraryPanel";
import type { LibraryView } from "../../src/features/vault/LibraryPrimitives";

import {
  COUNTERSPELL_CARD,
  createDeckFromHome,
  dragEventInit,
  findNamedCardTile,
  jsonResponse,
  normalizedAppStyles,
  openPaneModule,
  openSourceFromHome,
  originalFetch,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  resultsCount,
  searchPaneCards,
  vaultRouteFetch,
  verifiedUserResponse
} from "./vault-test-support";

const BURN_ART = "https://img.example.test/cards/burn-normal.jpg";
const FIREBALL_ART = "https://img.example.test/cards/fireball-normal.jpg";

function representativeCard(id: string, name: string, imageUrl: string) {
  return {
    id,
    name,
    set: { id: "set-m10", code: "m10", name: "Magic 2010", released_at: null },
    collector_number: "146",
    rarity: "common",
    mana_cost: "{R}",
    cmc: "1",
    type_line: "Instant",
    oracle_text: null,
    image_uris: { normal: imageUrl }
  };
}

const EMPTY_CURVE = [0, 0, 0, 0, 0, 0, 0, 0];

function deckSummary({
  art = null,
  cardCount,
  colorIdentity,
  id,
  keyCards = [],
  manaCurve = EMPTY_CURVE,
  minimum,
  name,
  position,
  updatedAt
}: {
  art?: ReturnType<typeof representativeCard> | null;
  cardCount: number;
  colorIdentity: string[];
  id: string;
  keyCards?: ReturnType<typeof representativeCard>[];
  manaCurve?: number[];
  minimum: number;
  name: string;
  position: number;
  updatedAt: string;
}) {
  return {
    id,
    name,
    minimum_legal_card_count: minimum,
    card_count: cardCount,
    position,
    representative_card: art,
    color_identity: colorIdentity,
    key_cards: keyCards,
    mana_curve: manaCurve,
    created_at: "2026-05-01T12:00:00Z",
    updated_at: updatedAt
  };
}

// Persisted order is not alphabetical so the table must prove it renders the same filtered/sorted list as the grid.
const DECKS = [
  deckSummary({
    art: representativeCard("lightning-bolt-m10-146", "Lightning Bolt", BURN_ART),
    cardCount: 60,
    colorIdentity: ["R"],
    id: "deck-burn",
    keyCards: [
      representativeCard("fireball-m10-136", "Fireball", FIREBALL_ART),
      representativeCard("lightning-bolt-m10-146", "Lightning Bolt", BURN_ART)
    ],
    manaCurve: [0, 4, 2, 1, 0, 0, 0, 1],
    minimum: 60,
    name: "Burn",
    position: 0,
    updatedAt: "2026-06-01T12:00:00Z"
  }),
  deckSummary({
    cardCount: 38,
    colorIdentity: ["W", "U"],
    id: "deck-angels",
    minimum: 40,
    name: "Angels",
    position: 1,
    // 9:00 PM on Dec 5 in New York, already Dec 6 in UTC.
    updatedAt: "2026-12-06T02:00:00Z"
  }),
  deckSummary({
    cardCount: 12,
    colorIdentity: [],
    id: "deck-artifacts",
    minimum: 40,
    name: "Artifacts",
    position: 2,
    updatedAt: "2026-06-05T12:00:00Z"
  })
];

function tableFetch(deckList: ReturnType<typeof deckSummary>[] = DECKS) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse(profileVaultEnvelope());
    }
    if (url.pathname.endsWith("/profile/me/decks") && method === "GET") {
      return jsonResponse(profileDeckListEnvelope(deckList));
    }
    const copyMatch = url.pathname.match(/\/profile\/me\/decks\/([^/]+)\/copy$/);
    if (copyMatch && method === "POST") {
      return jsonResponse(profileDeckEnvelope({ deckId: `${copyMatch[1]}-copy`, name: "Burn Copy", position: 9 }), {
        status: 201
      });
    }
    const detailMatch = url.pathname.match(/\/profile\/me\/decks\/([^/]+)$/);
    if (detailMatch && method === "GET") {
      const deck = deckList.find((candidate) => candidate.id === detailMatch[1]);
      return jsonResponse(profileDeckDetailEnvelope({ deckId: detailMatch[1], name: deck?.name ?? detailMatch[1] }));
    }
    return jsonResponse({ detail: `Unhandled ${method} ${url.pathname}` }, { status: 500 });
  });
}

function deckDetailRequests(fetchMock: ReturnType<typeof tableFetch>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => (init?.method ?? "GET") === "GET")
    .map(([input]) => requestUrl(input).pathname)
    .filter((pathname) => /\/profile\/me\/decks\/[^/]+$/.test(pathname));
}

async function openDeckLibrary(fetchMock: ReturnType<typeof tableFetch>, firstDeckName: string | null = "Burn") {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();
  const view = renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  if (firstDeckName) {
    await within(library).findByRole("button", { name: new RegExp(`^${firstDeckName}.*cards`) });
  } else {
    await within(library).findByText(resultsCount("0 decks"));
  }
  return { library, user, view };
}

function viewToggle(library: HTMLElement) {
  return within(library).getByRole("group", { name: "Deck library view" });
}

function tableRow(library: HTMLElement, deckName: string): HTMLTableRowElement {
  const row = within(library).getByRole("button", { name: `Open ${deckName}` }).closest("tr");
  expect(row).not.toBeNull();
  return row as HTMLTableRowElement;
}

function tableDeckNames(library: HTMLElement): string[] {
  return within(library)
    .queryAllByRole("button", { name: /^Open / })
    .map((button) => (button.getAttribute("aria-label") ?? "").replace(/^Open /, ""));
}

describe("Deck Library table view", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("defaults to grid, switches modes with pressed state, and falls back to grid on a fresh load", async () => {
    const { library, user, view } = await openDeckLibrary(tableFetch());

    expect(within(viewToggle(library)).getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(library).queryByRole("table")).toBeNull();
    expect(library.querySelectorAll(".psl-deck-box-card")).toHaveLength(3);

    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    expect(within(viewToggle(library)).getByRole("button", { name: "Table view" }).getAttribute("aria-pressed")).toBe("true");
    const table = within(library).getByRole("table", { name: "Decks table" });
    // Profile decks have no season stats columns.
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Deck",
      "Colors",
      "Key cards",
      "Curve",
      "Cards",
      "Minimum",
      "Updated",
      "Actions"
    ]);
    expect(library.querySelectorAll(".psl-deck-box-card")).toHaveLength(0);
    expect(within(library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();

    await user.click(within(viewToggle(library)).getByRole("button", { name: "Grid view" }));
    expect(within(library).queryByRole("table")).toBeNull();
    expect(library.querySelectorAll(".psl-deck-box-card")).toHaveLength(3);

    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));
    view.unmount();
    const reloaded = await openDeckLibrary(tableFetch());
    expect(
      within(viewToggle(reloaded.library)).getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect(within(reloaded.library).queryByRole("table")).toBeNull();
  });

  it("renders the required PSL columns from the deck summary without per-row detail fetches", async () => {
    const fetchMock = tableFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const burnCells = within(tableRow(library, "Burn")).getAllByRole("cell");
    expect(burnCells).toHaveLength(8);
    expect(burnCells[0]?.querySelector("img")?.getAttribute("src")).toBe(BURN_ART);
    expect(burnCells[0]?.textContent).toContain("Burn");
    expect(within(burnCells[1] as HTMLElement).getByText("Red color identity")).toBeTruthy();
    expect(
      within(burnCells[2] as HTMLElement)
        .getAllByRole("img")
        .map((image) => [image.getAttribute("alt"), image.getAttribute("src")])
    ).toEqual([
      ["Fireball", FIREBALL_ART],
      ["Lightning Bolt", BURN_ART]
    ]);
    expect(within(burnCells[3] as HTMLElement).getByRole("img").getAttribute("aria-label")).toBe(
      "Mana curve: 0: 0, 1: 4, 2: 2, 3: 1, 4: 0, 5: 0, 6: 0, 7+: 1"
    );
    expect(burnCells[4]?.textContent).toBe("60");
    expect(burnCells[5]?.textContent).toBe("60");
    expect(burnCells[6]?.textContent).toBe("Jun 1, 2026");
    expect(within(burnCells[7] as HTMLElement).getByRole("button", { name: "Copy Burn" })).toBeTruthy();
    expect(within(burnCells[7] as HTMLElement).getByRole("button", { name: "Delete Burn" })).toBeTruthy();

    const angelsCells = within(tableRow(library, "Angels")).getAllByRole("cell");
    expect(within(angelsCells[1] as HTMLElement).getByText("White and Blue color identity")).toBeTruthy();
    expect(angelsCells[4]?.textContent).toBe("38");
    expect(angelsCells[5]?.textContent).toBe("40");
    expect(angelsCells[6]?.textContent).toBe("Dec 5, 2026");

    // An empty deck's summary: no key cards and an all-zero curve.
    const artifactsCells = within(tableRow(library, "Artifacts")).getAllByRole("cell");
    expect(artifactsCells[0]?.querySelector("img")).toBeNull();
    expect(within(artifactsCells[1] as HTMLElement).getByText("Colorless identity")).toBeTruthy();
    expect(within(artifactsCells[2] as HTMLElement).queryAllByRole("img")).toEqual([]);
    expect(within(artifactsCells[3] as HTMLElement).getByRole("img").getAttribute("aria-label")).toBe(
      "Mana curve: 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7+: 0"
    );

    expect(deckDetailRequests(fetchMock)).toEqual([]);
  });

  it("groups thousands in a deck's card count (#686)", async () => {
    switchLocale("en-US");
    const fetchMock = tableFetch([
      deckSummary({
        cardCount: 1500,
        colorIdentity: [],
        id: "deck-big",
        minimum: 100,
        name: "Big",
        position: 0,
        updatedAt: "2026-06-05T12:00:00Z"
      })
    ]);
    const { library, user } = await openDeckLibrary(fetchMock, "Big");
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    expect(within(tableRow(library, "Big")).getAllByRole("cell")[4]?.textContent).toBe("1,500");
  });

  it("shows framed cards with names for deck and key-card art that fails to load (#683)", async () => {
    const { library, user } = await openDeckLibrary(tableFetch());
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const burnCells = within(tableRow(library, "Burn")).getAllByRole("cell");
    const [deckCell, , keyCardsCell] = burnCells as HTMLElement[];
    for (const image of [...deckCell.querySelectorAll("img"), ...keyCardsCell.querySelectorAll("img")]) {
      fireEvent.error(image);
    }

    expect(deckCell.querySelector("img")).toBeNull();
    expect(deckCell.querySelector(".psl-deck-library-table-art.psl-card-image-fallback")?.textContent).toContain(
      "Lightning Bolt"
    );
    expect(keyCardsCell.querySelector("img")).toBeNull();
    const keyCardFallbacks = [...keyCardsCell.querySelectorAll(".psl-card-image-fallback")];
    // The hover title names each key card, as the loaded picture's does.
    expect(
      keyCardFallbacks.map((fallback) => [
        fallback.getAttribute("role"),
        fallback.getAttribute("aria-label"),
        fallback.getAttribute("title")
      ])
    ).toEqual([
      ["img", "Fireball", "Fireball"],
      ["img", "Lightning Bolt", "Lightning Bolt"]
    ]);
  });

  it("opens a deck from a row click and from the Deck cell with the keyboard, keeping table mode on return", async () => {
    const fetchMock = tableFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const burnCells = within(tableRow(library, "Burn")).getAllByRole("cell");
    await user.click(burnCells[4] as HTMLElement);
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
    expect(deckDetailRequests(fetchMock)).toEqual(["/api/v1/profile/me/decks/deck-burn"]);

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const libraryAfterReturn = await screen.findByRole("region", { name: "Decks" });
    expect(within(libraryAfterReturn).getByRole("table", { name: "Decks table" })).toBeTruthy();

    within(libraryAfterReturn).getByRole("button", { name: "Open Angels" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("region", { name: "Angels" })).toBeTruthy();
  });

  it("keeps Copy and Delete independent from row open and reuses the delete confirmation", async () => {
    const fetchMock = tableFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    await user.click(within(tableRow(library, "Burn")).getByRole("button", { name: "Delete Burn" }));
    const deleteDialog = screen.getByRole("dialog", { name: "Delete Burn" });
    expect(within(deleteDialog).getByText("Delete Burn? This removes the full deck and its current draft cards. This can't be undone in the app.")).toBeTruthy();
    await user.click(within(deleteDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Burn" })).toBeNull();

    await user.click(within(tableRow(library, "Burn")).getByRole("button", { name: "Copy Burn" }));
    await confirmStep(user, "Copy Deck");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-burn/copy",
        expect.objectContaining({ method: "POST" })
      );
    });

    expect(deckDetailRequests(fetchMock)).toEqual([]);
    expect(screen.getByRole("region", { name: "Decks" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();
  });

  it("renders the same filtered and sorted collection as the grid", async () => {
    const { library, user } = await openDeckLibrary(tableFetch());
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    expect(tableDeckNames(library)).toEqual(["Burn", "Angels", "Artifacts"]);

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "an");
    expect(tableDeckNames(library)).toEqual(["Angels"]);
    await user.click(within(library).getByRole("button", { name: "Clear deck search" }));

    await user.selectOptions(within(library).getByRole("combobox", { name: "Sort decks" }), "name");
    expect(tableDeckNames(library)).toEqual(["Angels", "Artifacts", "Burn"]);
    await user.click(within(library).getByRole("button", { name: "Sort direction: ascending" }));
    expect(tableDeckNames(library)).toEqual(["Burn", "Artifacts", "Angels"]);

    await user.click(within(library).getByRole("group", { name: "Filter decks by color identity" }).querySelector(
      "[aria-label='Filter colorless decks']"
    ) as HTMLElement);
    expect(tableDeckNames(library)).toEqual(["Artifacts"]);
  });

  it("matches grid empty-state semantics for zero matches and zero decks", async () => {
    const withDecks = await openDeckLibrary(tableFetch());
    await withDecks.user.click(within(viewToggle(withDecks.library)).getByRole("button", { name: "Table view" }));
    await withDecks.user.type(within(withDecks.library).getByRole("searchbox", { name: "Search decks" }), "zzz");

    expect(within(withDecks.library).queryByRole("table")).toBeNull();
    const message = within(withDecks.library).getByText("No decks match your search.");
    expect(message.closest(".psl-deck-library-table-region")).not.toBeNull();
    expect(within(withDecks.library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();
    withDecks.view.unmount();

    const empty = await openDeckLibrary(tableFetch([]), null);
    await empty.user.click(within(viewToggle(empty.library)).getByRole("button", { name: "Table view" }));
    expect(within(empty.library).queryByRole("table")).toBeNull();
    expect(within(empty.library).queryByText(/No decks match/)).toBeNull();
    expect(within(empty.library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();
  });

  it("keeps every table row a deck drop target for selected source cards", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    await createDeckFromHome(user, "Deck 1");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const library = await screen.findByRole("region", { name: "Decks" });
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const tile = await findNamedCardTile(searchPanel, COUNTERSPELL_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${COUNTERSPELL_CARD.name}` }));

    const row = tableRow(library, "Deck 1");
    expect(within(row).getAllByRole("cell")[4]?.textContent).toBe("0");
    const drag = dragEventInit();
    fireEvent.dragStart(tile, drag);
    expect(tableRow(library, "Deck 1").className).toContain("psl-deck-drop-target");
    fireEvent.dragEnter(tableRow(library, "Deck 1"), drag);
    expect(tableRow(library, "Deck 1").className).toContain("psl-deck-drop-target-active");
    fireEvent.dragOver(tableRow(library, "Deck 1"), drag);
    fireEvent.drop(tableRow(library, "Deck 1"), drag);
    fireEvent.dragEnd(tile, drag);

    await waitFor(() => {
      expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[4]?.textContent).toBe("1");
    });
  }, 10000);

  it("adds a pointer-dragged source card to the row's deck without opening it", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    await createDeckFromHome(user, "Deck 1");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const library = await screen.findByRole("region", { name: "Decks" });
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));
    const detailRequestsBeforeDrop = deckDetailRequests(fetchMock as unknown as ReturnType<typeof tableFetch>);

    const tile = await findNamedCardTile(searchPanel, COUNTERSPELL_CARD);
    expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[4]?.textContent).toBe("0");
    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(tableRow(library, "Deck 1"), { clientX: 80, clientY: 80 });

    await waitFor(() => {
      expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[4]?.textContent).toBe("1");
    });
    expect(screen.getByRole("region", { name: "Decks" })).toBe(library);
    expect(within(library).getByRole("table", { name: "Decks table" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Deck 1" })).toBeNull();
    expect(deckDetailRequests(fetchMock as unknown as ReturnType<typeof tableFetch>)).toEqual(detailRequestsBeforeDrop);
  }, 10000);

  it("scrolls the table horizontally on narrow widths instead of dropping columns", () => {
    expect(normalizedAppStyles).toContain(".psl-deck-library-table-scroll {\n  overflow-x: auto;");
    expect(normalizedAppStyles).toContain(".psl-deck-library-table {\n  width: 100%;\n  min-width: 40rem;");
  });

  it("styles the curve bars, key-card row, sortable headers, column menu, and page controls", () => {
    expect(normalizedAppStyles).toContain(".psl-deck-library-curve {\n  display: inline-flex;\n  align-items: flex-end;");
    expect(normalizedAppStyles).toContain(".psl-deck-library-curve > span {\n  width: 0.35rem;");
    expect(normalizedAppStyles).toContain(".psl-deck-library-table-key-cards {\n  display: inline-flex;");
    expect(normalizedAppStyles).toContain(".psl-deck-library-table-sort {\n  display: inline-flex;");
    // The column menu floats over the table instead of pushing it down.
    expect(normalizedAppStyles).toContain(".psl-deck-library-columns-menu {\n  position: absolute;");
    expect(normalizedAppStyles).toContain(".psl-deck-library-pagination {\n  display: flex;");
  });

  // Rendered directly: the season route needs season-pool fixtures that are irrelevant to the button's name.
  it("names the season table create button by its visible text", () => {
    renderPanel({ decks: [], isSeasonWorkspace: true });

    expect(screen.getByRole("button", { name: "New season deck" })).toBeTruthy();
  });
});

type PanelDeck = Parameters<typeof DeckLibraryPanel>[0]["decks"][number];
type PanelStats = NonNullable<PanelDeck["stats"]>;

const NO_MATCHES: PanelStats = {
  matchesPlayed: 0,
  matchWins: 0,
  matchLosses: 0,
  gameWins: 0,
  gameLosses: 0,
  matchWinRate: null,
  gameWinRate: null,
  lastPlayedAt: null
};

function seasonStats(
  matchWins: number,
  matchLosses: number,
  matchWinRate: string,
  gameWinRate: string,
  lastPlayedAt: string
): PanelStats {
  return { ...NO_MATCHES, matchesPlayed: matchWins + matchLosses, matchWins, matchLosses, matchWinRate, gameWinRate, lastPlayedAt };
}

function panelDeck(index: number, overrides: Partial<PanelDeck> = {}): PanelDeck {
  return {
    cards: [],
    cardCount: 40,
    collection: null,
    colorIdentity: ["R"],
    coverCardPrintingId: null,
    deckId: `deck-${index}`,
    deckSize: 40,
    isCollection: false,
    isLoaded: false,
    keyCards: [],
    manaCurve: EMPTY_CURVE,
    matches: null,
    maxCopiesPerCard: null,
    name: `Deck ${String(index).padStart(2, "0")}`,
    ownerUserId: "user-1",
    representativeCard: null,
    savedCards: [],
    stats: null,
    updatedAt: "2026-06-01T12:00:00Z",
    version: null,
    ...overrides
  };
}

function renderPanel({
  decks,
  isCopyingDeck = false,
  isDeletingDeck = false,
  isSeasonWorkspace = false,
  libraryView = "table",
  openRenameDeckDialog = vi.fn()
}: {
  decks: PanelDeck[];
  isCopyingDeck?: boolean;
  isDeletingDeck?: boolean;
  isSeasonWorkspace?: boolean;
  libraryView?: LibraryView;
  openRenameDeckDialog?: (deck: PanelDeck) => void;
}) {
  const view = render(
    <DeckLibraryPanel
      deckDropTargetClassName={() => ""}
      deckError={null}
      deckSuccess={null}
      decks={decks}
      dropSourceCardsIntoDeck={vi.fn()}
      enterDeckDropTarget={vi.fn()}
      handleCopyDeck={vi.fn()}
      isCopyingDeck={isCopyingDeck}
      isDeletingDeck={isDeletingDeck}
      isLoadingDecks={false}
      isSeasonWorkspace={isSeasonWorkspace}
      leaveDeckDropTarget={vi.fn()}
      libraryDensity="large"
      libraryView={libraryView}
      onLibraryDensityChange={vi.fn()}
      onLibraryViewChange={vi.fn()}
      openCreateDeckDialog={vi.fn()}
      openDeck={vi.fn()}
      openDeckCoverDialog={vi.fn()}
      openDeckExport={vi.fn()}
      openDeleteDeckDialog={vi.fn()}
      openRenameDeckDialog={openRenameDeckDialog}
      paneTabs={null}
      releaseSourceCardsIntoDeck={vi.fn()}
      setDeckSuccess={vi.fn()}
    />
  );
  // The pane around it is named Decks (#682); rendered alone, the library surface is the container.
  return { library: view.container.querySelector(".psl-deck-home-surface") as HTMLElement, view };
}

function columnHeaders(library: HTMLElement): (string | null)[] {
  return within(library)
    .getAllByRole("columnheader")
    .map((header) => header.textContent);
}

function sortedHeaders(library: HTMLElement): HTMLElement[] {
  return within(library)
    .getAllByRole("columnheader")
    .filter((header) => header.hasAttribute("aria-sort"));
}

// Persisted order is not by name or win rate, so every sort is observable.
const SEASON_DECKS = [
  panelDeck(1, { name: "Control", stats: NO_MATCHES }),
  panelDeck(2, { name: "Aggro", stats: seasonStats(2, 1, "67%", "57%", "2026-06-27T20:00:00Z") }),
  panelDeck(3, { name: "Delver", stats: seasonStats(3, 0, "100%", "86%", "2026-06-25T20:00:00Z") }),
  panelDeck(4, { name: "Brawl", stats: seasonStats(1, 3, "25%", "33%", "2026-06-20T20:00:00Z") })
];

// Persisted order is by none of the sorts, so every sort is observable.
const SORT_DECKS = [
  panelDeck(1, { name: "Control", cardCount: 41, updatedAt: "2026-06-03T12:00:00Z" }),
  panelDeck(2, { name: "Aggro", cardCount: 38, updatedAt: "2026-06-05T12:00:00Z" }),
  panelDeck(3, { name: "Delver", cardCount: 40, updatedAt: "2026-06-01T12:00:00Z" }),
  panelDeck(4, { name: "Brawl", cardCount: 45, updatedAt: "2026-06-04T12:00:00Z" })
];

const COLUMNS_STORAGE_KEY = "psl.deckLibrary.columns";

describe("Deck Library table columns, sorting, and pages", () => {
  afterEach(() => {
    window.localStorage.removeItem(COLUMNS_STORAGE_KEY);
  });

  // The deck box and row actions are icons with brief titles (#674); their names keep the deck name (#466).
  it("titles Rename, Change cover, Export, Copy and Delete briefly in both views, keeping the deck name for screen readers (#466)", () => {
    for (const libraryView of ["grid", "table"] as const) {
      for (const [isBusy, labels] of [
        [false, ["Rename", "Change cover", "Export", "Copy", "Delete"]],
        [true, ["Rename", "Change cover", "Export", "Copying…", "Deleting…"]]
      ] as const) {
        const openRenameDeckDialog = vi.fn();
        const { library, view } = renderPanel({
          decks: [panelDeck(1, { name: "Burn" })],
          isCopyingDeck: isBusy,
          isDeletingDeck: isBusy,
          libraryView,
          openRenameDeckDialog
        });

        const actions = ["Rename Burn", "Change cover of Burn", "Export Burn", "Copy Burn", "Delete Burn"].map((name) =>
          within(library).getByRole("button", { name })
        );
        expect(actions.map((action) => action.title)).toEqual(labels);
        expect(actions.map((action) => action.textContent)).toEqual(["", "", "", "", ""]);
        expect(actions.map((action) => (action as HTMLButtonElement).disabled)).toEqual([false, false, false, isBusy, isBusy]);
        fireEvent.click(within(library).getByRole("button", { name: "Rename Burn" }));
        expect(openRenameDeckDialog).toHaveBeenCalledWith(expect.objectContaining({ deckId: "deck-1", name: "Burn" }));
        view.unmount();
      }
    }
  });

  // The owner's decision in #674: no match columns or sorts, season decks included.
  it("shows the same columns and sorts for season and profile decks, with no match information", () => {
    const season = renderPanel({ decks: SEASON_DECKS, isSeasonWorkspace: true });

    expect(columnHeaders(season.library)).toEqual([
      "Deck",
      "Colors",
      "Key cards",
      "Curve",
      "Cards",
      "Minimum",
      "Updated",
      "Actions"
    ]);
    expect(within(tableRow(season.library, "Aggro")).getAllByRole("cell")).toHaveLength(8);
    expect(tableRow(season.library, "Aggro").textContent).not.toContain("2-1");
    expect(
      within(within(season.library).getByRole("combobox", { name: "Sort decks" }))
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual(["Library order", "Deck name", "Card count", "Last updated"]);
    season.view.unmount();

    const profile = renderPanel({ decks: SEASON_DECKS.map((deck) => ({ ...deck, stats: null })) });
    expect(columnHeaders(profile.library)).toEqual([
      "Deck",
      "Colors",
      "Key cards",
      "Curve",
      "Cards",
      "Minimum",
      "Updated",
      "Actions"
    ]);
    expect(
      within(within(profile.library).getByRole("combobox", { name: "Sort decks" }))
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual(["Library order", "Deck name", "Card count", "Last updated"]);
  });

  it("shows no record on deck boxes, played or not (#674)", () => {
    const boxText = (library: HTMLElement, deckName: string) =>
      within(library).getByRole("button", { name: new RegExp(`^${deckName}.*cards`) }).textContent;
    const season = renderPanel({ decks: SEASON_DECKS, isSeasonWorkspace: true, libraryView: "grid" });

    expect(boxText(season.library, "Aggro")).not.toContain("2-1");
    expect(boxText(season.library, "Aggro")).not.toContain("67%");
    expect(boxText(season.library, "Delver")).not.toContain("3-0");
    expect(boxText(season.library, "Control")).not.toContain("·");
    season.view.unmount();

    const profile = renderPanel({ decks: SEASON_DECKS.map((deck) => ({ ...deck, stats: null })), libraryView: "grid" });
    expect(boxText(profile.library, "Aggro")).not.toContain("·");
  });

  it("sorts from headers in both directions, sets aria-sort, and keeps the sort dropdown in step", async () => {
    const user = userEvent.setup();
    const { library } = renderPanel({ decks: SORT_DECKS, isSeasonWorkspace: true });
    const sortSelect = within(library).getByRole("combobox", { name: "Sort decks" }) as HTMLSelectElement;
    const header = (name: string) => within(library).getByRole("columnheader", { name });
    const clickHeader = (name: string) => user.click(within(header(name)).getByRole("button", { name }));

    expect(sortedHeaders(library)).toEqual([]);

    await clickHeader("Deck");
    expect(tableDeckNames(library)).toEqual(["Aggro", "Brawl", "Control", "Delver"]);
    expect(sortedHeaders(library)).toEqual([header("Deck")]);
    expect(header("Deck").getAttribute("aria-sort")).toBe("ascending");
    expect(sortSelect.value).toBe("name");

    await clickHeader("Deck");
    expect(tableDeckNames(library)).toEqual(["Delver", "Control", "Brawl", "Aggro"]);
    expect(header("Deck").getAttribute("aria-sort")).toBe("descending");
    expect(within(library).getByRole("button", { name: "Sort direction: descending" })).toBeTruthy();

    // A new header starts ascending.
    await clickHeader("Cards");
    expect(sortSelect.value).toBe("cardCount");
    expect(sortedHeaders(library)).toEqual([header("Cards")]);
    expect(header("Cards").getAttribute("aria-sort")).toBe("ascending");
    expect(tableDeckNames(library)).toEqual(["Aggro", "Delver", "Control", "Brawl"]);
    await clickHeader("Cards");
    expect(header("Cards").getAttribute("aria-sort")).toBe("descending");
    expect(tableDeckNames(library)).toEqual(["Brawl", "Control", "Delver", "Aggro"]);

    // The dropdown moves the header state too.
    await user.selectOptions(sortSelect, "updatedAt");
    expect(sortedHeaders(library)).toEqual([header("Updated")]);
    expect(header("Updated").getAttribute("aria-sort")).toBe("descending");
    expect(tableDeckNames(library)).toEqual(["Aggro", "Brawl", "Control", "Delver"]);

    // Library order has no header.
    await user.selectOptions(sortSelect, "position");
    expect(sortedHeaders(library)).toEqual([]);
    expect(tableDeckNames(library)).toEqual(["Control", "Aggro", "Delver", "Brawl"]);
  });

  it("hides and shows optional columns from the column chooser and remembers the choice", async () => {
    const user = userEvent.setup();
    const first = renderPanel({ decks: [panelDeck(1)] });

    await user.click(within(first.library).getByText("Columns"));
    const chooser = within(first.library).getByRole("group", { name: "Show columns" });
    expect(within(chooser).getAllByRole("checkbox").map((box) => (box as HTMLInputElement).checked)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true
    ]);
    // Deck and Actions always show; profile decks get no stats columns to choose.
    expect(within(chooser).queryByRole("checkbox", { name: "Deck" })).toBeNull();
    expect(within(chooser).queryByRole("checkbox", { name: "Win rate" })).toBeNull();

    await user.click(within(chooser).getByRole("checkbox", { name: "Curve" }));
    expect(columnHeaders(first.library)).toEqual(["Deck", "Colors", "Key cards", "Cards", "Minimum", "Updated", "Actions"]);
    expect(within(tableRow(first.library, "Deck 01")).getAllByRole("cell")).toHaveLength(7);
    expect(JSON.parse(window.localStorage.getItem(COLUMNS_STORAGE_KEY) ?? "null")).toEqual(["curve"]);
    first.view.unmount();

    const reloaded = renderPanel({ decks: [panelDeck(1)] });
    expect(columnHeaders(reloaded.library)).not.toContain("Curve");
    await user.click(within(reloaded.library).getByText("Columns"));
    const reloadedCurve = within(reloaded.library).getByRole("checkbox", { name: "Curve" }) as HTMLInputElement;
    expect(reloadedCurve.checked).toBe(false);
    await user.click(reloadedCurve);
    expect(columnHeaders(reloaded.library)).toContain("Curve");
    expect(JSON.parse(window.localStorage.getItem(COLUMNS_STORAGE_KEY) ?? "null")).toEqual([]);
  });

  it("ignores unknown and unreadable saved columns", () => {
    window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(["winRate", "bogus", "deck"]));
    const season = renderPanel({ decks: SEASON_DECKS, isSeasonWorkspace: true });
    expect(columnHeaders(season.library)).not.toContain("Win rate");
    expect(columnHeaders(season.library)).toContain("Deck");
    season.view.unmount();

    window.localStorage.setItem(COLUMNS_STORAGE_KEY, "not json");
    const profile = renderPanel({ decks: [panelDeck(1)] });
    expect(columnHeaders(profile.library)).toHaveLength(8);
  });

  it("pages 25 decks at a time with a filtered deck count, keeping sort and filters across pages", async () => {
    const user = userEvent.setup();
    // Decks 01-27 are red and 28-30 blue, so the red filter still leaves two pages.
    const decks = Array.from({ length: 30 }, (_, index) =>
      panelDeck(index + 1, { colorIdentity: index < 27 ? ["R"] : ["U"] })
    );
    const { library } = renderPanel({ decks });
    const pages = () => within(library).getByRole("navigation", { name: "Deck pages" });

    expect(within(library).getByText(resultsCount("30 decks"))).toBeTruthy();
    expect(within(pages()).getByText("1-25 out of 30 decks")).toBeTruthy();
    expect(tableDeckNames(library)).toHaveLength(25);

    await user.click(within(library).getByRole("button", { name: "Filter red decks" }));
    await user.selectOptions(within(library).getByRole("combobox", { name: "Sort decks" }), "name");
    await user.click(within(library).getByRole("button", { name: "Sort direction: ascending" }));
    expect(within(library).getByText(resultsCount("27 decks"))).toBeTruthy();
    expect(tableDeckNames(library).slice(0, 2)).toEqual(["Deck 27", "Deck 26"]);

    await user.click(within(pages()).getByRole("button", { name: "Next deck page" }));
    expect(within(pages()).getByText("26-27 out of 27 decks")).toBeTruthy();
    expect(tableDeckNames(library)).toEqual(["Deck 02", "Deck 01"]);
    expect(within(library).getByRole("button", { name: "Filter red decks" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(library).getByRole("combobox", { name: "Sort decks" }) as HTMLSelectElement).value).toBe("name");

    // Changing the sort or filters goes back to the first page.
    await user.click(within(library).getByRole("button", { name: "Sort direction: descending" }));
    expect(within(pages()).getByText("1-25 out of 27 decks")).toBeTruthy();
    expect(tableDeckNames(library)[0]).toBe("Deck 01");

    // One page of matches shows the count without page controls.
    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "Deck 1");
    expect(within(library).getByText(resultsCount("10 decks"))).toBeTruthy();
    expect(within(library).queryByRole("navigation", { name: "Deck pages" })).toBeNull();
    expect(tableDeckNames(library)).toHaveLength(10);
  });

  it("pages the grid view too and shows no page controls for 25 decks or fewer", async () => {
    const user = userEvent.setup();
    const grid = renderPanel({ decks: Array.from({ length: 26 }, (_, index) => panelDeck(index + 1)), libraryView: "grid" });

    expect(within(grid.library).getAllByRole("article")).toHaveLength(25);
    await user.click(within(grid.library).getByRole("button", { name: "Next deck page" }));
    expect(within(grid.library).getAllByRole("article").map((article) => article.getAttribute("aria-label"))).toEqual([
      "Deck 26 deck"
    ]);
    grid.view.unmount();

    const single = renderPanel({ decks: Array.from({ length: 25 }, (_, index) => panelDeck(index + 1)), libraryView: "grid" });
    expect(within(single.library).getByText(resultsCount("25 decks"))).toBeTruthy();
    expect(within(single.library).getAllByRole("article")).toHaveLength(25);
    expect(within(single.library).queryByRole("navigation", { name: "Deck pages" })).toBeNull();
  });
});

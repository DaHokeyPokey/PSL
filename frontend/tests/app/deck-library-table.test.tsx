import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DeckLibraryPanel } from "../../src/features/vault/DeckLibraryPanel";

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
  searchPaneCards,
  vaultRouteFetch,
  verifiedUserResponse
} from "./vault-test-support";

const BURN_ART = "https://img.example.test/cards/burn-normal.jpg";

function representativeCard(id: string, name: string, imageUrl: string) {
  return {
    id,
    name,
    set: { id: "set-m10", code: "m10", name: "Magic 2010", released_at: null },
    collector_number: "146",
    rarity: "common",
    mana_cost: "{R}",
    cmc: 1,
    type_line: "Instant",
    oracle_text: null,
    image_uris: { normal: imageUrl }
  };
}

function deckSummary({
  art = null,
  cardCount,
  colorIdentity,
  id,
  minimum,
  name,
  position,
  updatedAt
}: {
  art?: ReturnType<typeof representativeCard> | null;
  cardCount: number;
  colorIdentity: string[];
  id: string;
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
    updatedAt: "2026-06-10T12:00:00Z"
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
    await within(library).findByText("0 decks");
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
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Deck",
      "Colors",
      "Cards",
      "Minimum",
      "Updated",
      "Actions"
    ]);
    expect(library.querySelectorAll(".psl-deck-box-card")).toHaveLength(0);
    expect(within(library).getByRole("button", { name: "Create deck" })).toBeTruthy();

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
    expect(burnCells).toHaveLength(6);
    expect(burnCells[0]?.querySelector("img")?.getAttribute("src")).toBe(BURN_ART);
    expect(burnCells[0]?.textContent).toContain("Burn");
    expect(within(burnCells[1] as HTMLElement).getByText("Red color identity")).toBeTruthy();
    expect(burnCells[2]?.textContent).toBe("60");
    expect(burnCells[3]?.textContent).toBe("60");
    expect(burnCells[4]?.textContent).toBe("Jun 1, 2026");
    expect(within(burnCells[5] as HTMLElement).getByRole("button", { name: "Copy Burn" })).toBeTruthy();
    expect(within(burnCells[5] as HTMLElement).getByRole("button", { name: "Delete Burn" })).toBeTruthy();

    const angelsCells = within(tableRow(library, "Angels")).getAllByRole("cell");
    expect(within(angelsCells[1] as HTMLElement).getByText("White and Blue color identity")).toBeTruthy();
    expect(angelsCells[2]?.textContent).toBe("38");
    expect(angelsCells[3]?.textContent).toBe("40");
    expect(angelsCells[4]?.textContent).toBe("Jun 10, 2026");

    const artifactsCells = within(tableRow(library, "Artifacts")).getAllByRole("cell");
    expect(artifactsCells[0]?.querySelector("img")).toBeNull();
    expect(within(artifactsCells[1] as HTMLElement).getByText("Colorless identity")).toBeTruthy();

    expect(deckDetailRequests(fetchMock)).toEqual([]);
  });

  it("opens a deck from a row click and from the Deck cell with the keyboard, keeping table mode on return", async () => {
    const fetchMock = tableFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const burnCells = within(tableRow(library, "Burn")).getAllByRole("cell");
    await user.click(burnCells[4] as HTMLElement);
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
    expect(deckDetailRequests(fetchMock)).toEqual(["/api/v1/profile/me/decks/deck-burn"]);

    await user.click(screen.getByRole("button", { name: "Deck home" }));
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
    expect(within(deleteDialog).getByText("Are you sure you want to delete this deck?")).toBeTruthy();
    await user.click(within(deleteDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Burn" })).toBeNull();

    await user.click(within(tableRow(library, "Burn")).getByRole("button", { name: "Copy Burn" }));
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
    expect(within(withDecks.library).getByRole("button", { name: "Create deck" })).toBeTruthy();
    withDecks.view.unmount();

    const empty = await openDeckLibrary(tableFetch([]), null);
    await empty.user.click(within(viewToggle(empty.library)).getByRole("button", { name: "Table view" }));
    expect(within(empty.library).queryByRole("table")).toBeNull();
    expect(within(empty.library).queryByText(/No decks match/)).toBeNull();
    expect(within(empty.library).getByRole("button", { name: "Create deck" })).toBeTruthy();
  });

  it("keeps every table row a deck drop target for selected source cards", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    await createDeckFromHome(user, "Deck 1");
    await user.click(screen.getByRole("button", { name: "Deck home" }));
    const library = await screen.findByRole("region", { name: "Decks" });
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));

    const tile = await findNamedCardTile(searchPanel, COUNTERSPELL_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${COUNTERSPELL_CARD.name}` }));

    const row = tableRow(library, "Deck 1");
    expect(within(row).getAllByRole("cell")[2]?.textContent).toBe("0");
    const drag = dragEventInit();
    fireEvent.dragStart(tile, drag);
    expect(tableRow(library, "Deck 1").className).toContain("psl-deck-drop-target");
    fireEvent.dragEnter(tableRow(library, "Deck 1"), drag);
    expect(tableRow(library, "Deck 1").className).toContain("psl-deck-drop-target-active");
    fireEvent.dragOver(tableRow(library, "Deck 1"), drag);
    fireEvent.drop(tableRow(library, "Deck 1"), drag);
    fireEvent.dragEnd(tile, drag);

    await waitFor(() => {
      expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[2]?.textContent).toBe("1");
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
    await user.click(screen.getByRole("button", { name: "Deck home" }));
    const library = await screen.findByRole("region", { name: "Decks" });
    await user.click(within(viewToggle(library)).getByRole("button", { name: "Table view" }));
    const detailRequestsBeforeDrop = deckDetailRequests(fetchMock as unknown as ReturnType<typeof tableFetch>);

    const tile = await findNamedCardTile(searchPanel, COUNTERSPELL_CARD);
    expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[2]?.textContent).toBe("0");
    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(tableRow(library, "Deck 1"), { clientX: 80, clientY: 80 });

    await waitFor(() => {
      expect(within(tableRow(library, "Deck 1")).getAllByRole("cell")[2]?.textContent).toBe("1");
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

  // Rendered directly: the season route needs season-pool fixtures that are irrelevant to the button's name.
  it("names the season table create button by its visible text", () => {
    render(
      <DeckLibraryPanel
        deckDropTargetClassName={() => ""}
        deckError={null}
        deckSuccess={null}
        decks={[]}
        dropSourceCardsIntoDeck={vi.fn()}
        enterDeckDropTarget={vi.fn()}
        handleCopyDeck={vi.fn()}
        headerActions={null}
        isCopyingDeck={false}
        isDeletingDeck={false}
        isLoadingDecks={false}
        isSeasonWorkspace
        leaveDeckDropTarget={vi.fn()}
        libraryDensity="large"
        libraryView="table"
        onLibraryDensityChange={vi.fn()}
        onLibraryViewChange={vi.fn()}
        openCreateDeckDialog={vi.fn()}
        openDeck={vi.fn()}
        openDeleteDeckDialog={vi.fn()}
        releaseSourceCardsIntoDeck={vi.fn()}
        setDeckSuccess={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Create season deck" })).toBeTruthy();
  });
});

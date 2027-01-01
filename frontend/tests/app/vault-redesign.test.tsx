import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ProfileDeckCollection } from "../../src/api/decks";
import { ActiveDeckHeader, type ActiveDeckHeaderProps } from "../../src/features/vault/ActiveDeckHeader";
import { ActiveDeckList } from "../../src/features/vault/ActiveDeckList";
import { CollectionSetsPanel } from "../../src/features/vault/CollectionSetsPanel";
import { DeckAnalyticsPanel } from "../../src/features/vault/DeckAnalyticsPanel";
import { VaultSearchCardTile } from "../../src/features/vault/VaultCardPresentation";
import type { DeckCardStack } from "../../src/features/vault/vaultDeckBuilderTypes";
import { browserCascadedValue, cascadedValue, cssRules, declarations, DESKTOP_VIEWPORT, PHONE_VIEWPORT } from "../cssCascade";

import {
  addSearchCardToDeck,
  BASE_LIGHTNING_BOLT_CARD,
  createDeckFromHome,
  deckCount,
  dragEventInit,
  dragSelectedTileToTarget,
  findNamedCardTile,
  generatedSearchCards,
  jsonResponse,
  normalizedAppStyles,
  openDeckFromHome,
  paneDropTarget,
  profileVaultCardFixture,
  profileVaultEnvelope,
  renderSeasonVaultRoute,
  renderVaultRoute,
  requestUrl,
  resultsCount,
  searchPaneCards,
  vaultRouteFetch
} from "./vault-test-support";

type User = ReturnType<typeof userEvent.setup>;

function pane(side: "left" | "right"): HTMLElement {
  return document.getElementById(side === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane") as HTMLElement;
}

function tabs(side: "left" | "right"): HTMLElement[] {
  return within(within(pane(side)).getByRole("tablist", { name: "Modules" })).getAllByRole("tab");
}

async function openTile(user: User, side: "left" | "right", label: string) {
  await user.click(screen.getByRole("button", { name: `Open ${side} ${label}` }));
}

async function renderPanes(user: User, left: string, right: string) {
  globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openTile(user, "left", left);
  await openTile(user, "right", right);
}

describe("Vault / Deck Builder panes (#674, #682)", () => {
  it("names each pane for the module it shows, on desktop and phones, and an empty pane for its home", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });

    expect(pane("left").getAttribute("aria-label")).toBe("Left home");
    expect(pane("right").getAttribute("aria-label")).toBe("Right home");
    expect(screen.queryByRole("region", { name: "Left pane" })).toBeNull();
    expect(screen.queryByText("Left pane")).toBeNull();

    await openTile(user, "left", "Card search");
    await openTile(user, "right", "Decks");

    expect(screen.getByRole("region", { name: "Card search" })).toBe(pane("left"));
    expect(screen.getByRole("region", { name: "Decks" })).toBe(pane("right"));
    expect(within(switcher).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "1Card search",
      "2Decks"
    ]);
    expect(within(switcher).getByRole("button", { name: "Card search workspace" })).toBeTruthy();
  });

  it("shows every module as a tab, dims the one the other pane shows, and switches modules with them", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Vault");

    const leftTabs = tabs("left");
    expect(leftTabs.map((tab) => tab.textContent)).toEqual(["Card search", "Vault", "Decks"]);
    expect(leftTabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(leftTabs.map((tab) => (tab as HTMLButtonElement).disabled)).toEqual([false, true, false]);
    expect(leftTabs[1]?.className).toContain("is-dimmed");
    // The tabs replace the switch buttons and the pane's home button.
    expect(screen.queryByRole("button", { name: "Left home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Right home" })).toBeNull();

    await user.click(leftTabs[2] as HTMLElement);
    expect(pane("left").getAttribute("aria-label")).toBe("Decks");
    expect(tabs("right").map((tab) => (tab as HTMLButtonElement).disabled)).toEqual([false, false, true]);
  });

  it("adds cards dropped on the Vault tab to the Vault and opens it there, as the Vault tile did", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");

    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(tile, within(pane("right")).getByRole("tab", { name: "Vault" }));

    expect(pane("right").getAttribute("aria-label")).toBe("Vault");
    expect(await within(pane("right")).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(pane("right")).getByText("Unsaved changes")).toBeTruthy();
    // Only the workspace's own Vault tab takes cards: Card search and Decks tabs do not.
    expect(within(pane("right")).getByRole("tab", { name: "Decks" }).className).not.toContain("drop");
  });

  // An open deck's tabs sit inside the deck, but a card let go on its Vault tab goes to the Vault only (#682).
  it("adds cards let go on an open deck's Vault tab to the Vault only, and cards let go on the deck to the deck", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await searchPaneCards(user, pane("left"), "Lightning");
    const selectBolt = async () => {
      const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
      await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
      return tile;
    };

    // A pointer drag, let go on the tab.
    fireEvent.mouseDown(await selectBolt(), { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(within(pane("right")).getByRole("tab", { name: "Vault" }), { clientX: 80, clientY: 80 });
    await waitFor(() => expect(pane("right").getAttribute("aria-label")).toBe("Vault"));
    expect(await within(pane("right")).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(await openDeckFromHome(user, "Burn")).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    // A browser drag, dropped on the tab.
    dragSelectedTileToTarget(await selectBolt(), within(pane("right")).getByRole("tab", { name: "Vault" }));
    expect(pane("right").getAttribute("aria-label")).toBe("Vault");
    expect(within(await openDeckFromHome(user, "Burn")).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    // On the deck itself, both still add to the deck.
    fireEvent.mouseDown(await selectBolt(), { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(within(pane("right")).getByRole("toolbar", { name: "Library toolbar" }), { clientX: 80, clientY: 80 });
    expect(await within(screen.getByRole("region", { name: "Burn" })).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    dragSelectedTileToTarget(await selectBolt(), pane("right"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Burn" })).getByText(deckCount("2 of 60 cards"))).toBeTruthy());
  });

  // An open deck Burn beside Card search, Lightning Bolt selected there, and a Vault that never loads.
  async function selectBoltBesideDeckWithUnloadedVault(user: User) {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") ? new Promise<Response>(() => undefined) : routeFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openTile(user, "left", "Card search");
    await openTile(user, "right", "Decks");
    await createDeckFromHome(user, "Burn");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    return { tile, vaultTab: within(pane("right")).getByRole("tab", { name: "Vault" }) };
  }

  // With the Vault not loaded, its tab refuses the cards, and the deck around it doesn't take them either (#627, #682).
  it("adds nothing when cards let go on an open deck's Vault tab are refused by an unloaded Vault", async () => {
    const user = userEvent.setup();
    const { tile, vaultTab } = await selectBoltBesideDeckWithUnloadedVault(user);

    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultTab, { clientX: 80, clientY: 80 });
    dragSelectedTileToTarget(tile, vaultTab);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const deck = screen.getByRole("region", { name: "Burn" });
    expect(within(deck).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deck).getByText(deckCount("0 of 60 cards"))).toBeTruthy();
    expect(within(deck).queryByText("Unsaved changes")).toBeNull();
  });

  // Over its Vault tab a card is not the deck's, so the deck it crossed stops looking like the drop target, also while
  // the tab refuses the card and after the refused drop (#682).
  it("stops marking the deck as the drop target over its Vault tab, also when the tab refuses the card", async () => {
    const user = userEvent.setup();
    const { tile, vaultTab } = await selectBoltBesideDeckWithUnloadedVault(user);
    const drag = dragEventInit();
    const deckTarget = paneDropTarget(pane("right"));

    fireEvent.dragStart(tile, drag);
    fireEvent.dragEnter(deckTarget, drag);
    fireEvent.dragOver(deckTarget, drag);
    expect(deckTarget.className).toContain("psl-deck-drop-target-active");

    fireEvent.dragEnter(vaultTab, drag);
    fireEvent.dragOver(vaultTab, drag);
    expect(document.querySelector(".psl-deck-drop-target-active")).toBeNull();
    fireEvent.drop(vaultTab, drag);
    expect(document.querySelector(".psl-deck-drop-target-active")).toBeNull();
    fireEvent.dragEnd(tile, drag);
  });

  // Its Card search and Decks tabs take no card either, so over them the deck stops looking like the drop target (#797).
  it("stops marking the deck as the drop target over its Card search and Decks tabs", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    const drag = dragEventInit();
    const deckTarget = paneDropTarget(pane("right"));

    fireEvent.dragStart(tile, drag);
    for (const name of ["Card search", "Decks"]) {
      fireEvent.dragEnter(deckTarget, drag);
      fireEvent.dragOver(deckTarget, drag);
      expect(deckTarget.className).toContain("psl-deck-drop-target-active");

      const tab = within(pane("right")).getByRole("tab", { name });
      fireEvent.dragEnter(tab, drag);
      fireEvent.dragOver(tab, drag);
      expect(document.querySelector(".psl-deck-drop-target-active")).toBeNull();
    }
    fireEvent.dragEnd(tile, drag);
  });

  // Clear all is a new look at the whole Vault, so it starts again on the first page, as Search does.
  it("goes back to the Vault's first page when Clear all drops its filters", async () => {
    const user = userEvent.setup();
    const routeFetch = vaultRouteFetch();
    const items = [
      ...generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card"),
      ...generatedSearchCards("tle", "Avatar: The Last Airbender Eternal", "TLE Fixture Card")
    ].map((card) => ({ card: profileVaultCardFixture(card), personalQuantity: 1, seasonFloorQuantity: 0 }));
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault")
        ? jsonResponse(profileVaultEnvelope({ items }))
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openTile(user, "left", "Vault");
    const vault = pane("left");
    // The Vault's bar counts printings and copies (#788); the page box shows the page.
    const count = () => vault.querySelector(".psl-vault-results-count")?.textContent;
    const page = () => (within(vault).getByLabelText("Vault source page") as HTMLSelectElement).value;
    await user.selectOptions(await within(vault).findByLabelText("Cards per page"), "25");
    await waitFor(() => expect([count(), page()]).toEqual(["150 printings · 150 copies", "1"]));

    await user.click(within(vault).getByRole("button", { name: "Set" }));
    await user.click(within(vault).getByRole("checkbox", { name: "Edge of Eternities (EOE)" }));
    await user.click(within(vault).getByRole("button", { name: "Search" }));
    await waitFor(() => expect([count(), page()]).toEqual(["75 printings · 75 copies", "1"]));
    await user.click(within(vault).getByRole("button", { name: "Last source page" }));
    await waitFor(() => expect(page()).toBe("3"));

    await user.click(within(vault).getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect([count(), page()]).toEqual(["150 printings · 150 copies", "1"]));
  });

  it("keeps one filter row, the filter chips with Clear all, one results bar and a selection bar", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const left = pane("left");

    const searchField = within(left).getByLabelText("Card search", { selector: "input" }).closest(".psl-vault-search-field") as HTMLElement;
    expect(within(searchField).getByRole("button", { name: "Search" })).toBeTruthy();
    const filterRow = searchField.parentElement as HTMLElement;
    expect(filterRow.className).toContain("psl-vault-filter-row");
    expect(
      within(filterRow)
        .getAllByRole("button", { expanded: false })
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual(["Set", "Colors", "Rarity", "Mana value"]);
    expect(within(left).queryByRole("group", { name: "Active filters" })).toBeNull();

    await user.click(within(left).getByRole("button", { name: "Colors" }));
    await user.click(within(left).getByRole("checkbox", { name: "W" }));
    await user.click(within(left).getByRole("checkbox", { name: "U" }));
    const chips = within(left).getByRole("group", { name: "Active filters" });
    expect(within(chips).getByRole("button", { name: "Remove filter: White or blue" })).toBeTruthy();
    await user.click(within(chips).getByRole("button", { name: "Remove filter: White or blue" }));
    expect(within(left).queryByRole("group", { name: "Active filters" })).toBeNull();

    // A set chip keeps the set's name while the set search hides it from the list.
    await user.click(within(left).getByRole("button", { name: "Set" }));
    await user.click(await within(left).findByRole("checkbox", { name: "Magic 2010 (M10)" }));
    await user.type(within(left).getByLabelText("Search sets"), "Dominaria");
    await waitFor(() => expect(within(left).queryByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeNull());
    const setChips = within(left).getByRole("group", { name: "Active filters" });
    expect(within(setChips).getByRole("button", { name: "Remove filter: Set: Magic 2010" })).toBeTruthy();
    await user.click(within(setChips).getByRole("button", { name: "Remove filter: Set: Magic 2010" }));
    expect(within(left).queryByRole("button", { name: "Remove filter: Set: Magic 2010" })).toBeNull();

    // Count, then Sort, Show and the pager, in one bar.
    const order = within(left).getByLabelText("Order source cards");
    const bar = order.closest(".psl-vault-results-bar") as HTMLElement;
    const parts = [
      bar.querySelector(".psl-vault-source-range"),
      order,
      within(bar).getByLabelText("Cards per page"),
      within(bar).getByRole("navigation", { name: "Vault source pages" })
    ];
    for (const [index, part] of parts.slice(1).entries()) {
      expect((parts[index] as Node).compareDocumentPosition(part as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(within(bar).getByText("Sort")).toBeTruthy();
    expect(within(bar).getByText("Show")).toBeTruthy();

    expect(within(left).queryByRole("group", { name: "Selection" })).toBeNull();
    await searchPaneCards(user, left, "Lightning");
    const tile = await findNamedCardTile(left, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    const selection = within(left).getByRole("group", { name: "Selection" });
    expect(selection.textContent).toContain("1 selected");
    expect(selection.textContent).toContain("1 copy");
    expect(within(selection).getByRole("button", { name: "Select all source cards" }).textContent).toBe("Select all");
    expect(within(selection).getByRole("button", { name: "Select none source cards" }).textContent).toBe("Select none");
    // The hint names the Add buttons beside it too (#935).
    expect(selection.textContent).toContain("Add, or drag onto a deck or the Vault tab");
  });

  it("shows a selected card's checkbox and its − N + stepper without hovering", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    expect(tile.className).toContain("psl-vault-search-card-tile-actions-visible");

    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.unhover(tile);
    await user.click(within(tile).getByRole("button", { name: "Add one Lightning Bolt" }));

    expect(within(tile).getByLabelText("2 selected Lightning Bolt cards").textContent).toBe("2");
    expect(within(tile).getByRole("button", { name: "Remove one Lightning Bolt" })).toBeTruthy();
    expect(tile.querySelector(".psl-vault-search-card-frame > .psl-deck-card-stack-count")?.textContent).toBe("×2");
    expect(within(pane("left")).getByRole("group", { name: "Selection" }).textContent).toContain("2 copies");
  });

  it("puts the Vault's actions in one row and its Columns chooser beside the view toggle", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Vault", "Decks");
    const left = pane("left");

    const actions = within(left).getByRole("group", { name: "Vault actions" });
    expect(within(actions).getByRole("checkbox", { name: "Show unowned cards" })).toBeTruthy();
    expect(within(actions).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Import",
      "Export",
      "Save Vault"
    ]);
    expect(left.querySelector(".psl-vault-pane-head summary")).toBeNull();

    await user.click(within(left).getByRole("button", { name: "Table view" }));
    const head = left.querySelector(".psl-vault-pane-head") as HTMLElement;
    expect(within(head).getByText("Columns")).toBeTruthy();
    expect(left.querySelectorAll("summary")).toHaveLength(1);
  });

  it("opens a deck with ‹ Decks, a name that switches decks, rename, the ⋯ menu, Discard, Save deck and a status row", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await createDeckFromHome(user, "Burn", "right", "40");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    await createDeckFromHome(user, "Control", "right", "40");
    const deckPanel = screen.getByRole("region", { name: "Control" });

    const switcher = within(deckPanel).getByRole("combobox", { name: "Open deck" }) as HTMLSelectElement;
    expect([...switcher.options].map((option) => option.textContent)).toEqual(["Burn", "Control"]);
    expect(within(deckPanel).getByRole("button", { name: "Rename deck" })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Discard Deck" }).textContent).toBe("Discard");
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" }).textContent).toBe("Save deck");
    const menu = deckPanel.querySelector(".psl-active-deck-menu") as HTMLElement;
    expect(menu.querySelector("summary")?.getAttribute("aria-label")).toBe("More deck actions");
    expect(
      [...menu.querySelectorAll(".psl-active-deck-menu-item")].map((item) => item.textContent)
    ).toEqual(["Change cover", "Export", "Copy deck", "Delete deck"]);
    // Escape closes the menu from any of its items, and focus goes back to ⋯.
    const summary = menu.querySelector("summary") as HTMLElement;
    await user.click(summary);
    expect((menu as HTMLDetailsElement).open).toBe(true);
    (menu.querySelectorAll(".psl-active-deck-menu-item")[1] as HTMLElement).focus();
    await user.keyboard("{Escape}");
    expect((menu as HTMLDetailsElement).open).toBe(false);
    expect(document.activeElement).toBe(summary);

    const status = within(deckPanel).getByRole("list", { name: "Deck status" });
    expect(within(status).getByText(deckCount("0 of 40 cards"))).toBeTruthy();
    expect(within(status).getByText("40 short")).toBeTruthy();
    expect(deckPanel.querySelector(".psl-active-deck-meter")).toBeTruthy();
    expect(screen.queryByText("Matches with this deck")).toBeNull();

    await user.selectOptions(switcher, "Burn");
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
  });

  // Each deck keeps its own unsaved draft while the deck name switches between decks (#674).
  it("keeps a deck's unsaved cards when switching to another deck and back", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Alpha");
    await createDeckFromHome(user, "Bravo");
    const openDeck = async (name: string) => {
      await user.selectOptions(within(pane("right")).getByRole("combobox", { name: "Open deck" }), name);
      return screen.findByRole("region", { name });
    };

    const alpha = await openDeck("Alpha");
    await addSearchCardToDeck(user, pane("left"), alpha, BASE_LIGHTNING_BOLT_CARD);
    expect(within(alpha).getByText("Unsaved changes")).toBeTruthy();

    const bravo = await openDeck("Bravo");
    expect(within(bravo).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(bravo).queryByText("Unsaved changes")).toBeNull();

    const alphaAgain = await openDeck("Alpha");
    expect(within(alphaAgain).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(alphaAgain).getByText("Unsaved changes")).toBeTruthy();
    expect(within(alphaAgain).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
  });

  it("gives each deck box rename, cover, export, copy and delete, a + New deck tile, and no match sorts", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await createDeckFromHome(user, "Burn", "right", "40");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    const library = pane("right");

    expect(within(library).getByRole("button", { name: "New deck" }).textContent).toBe("New deck");
    const box = within(library).getByRole("article", { name: "Burn deck" });
    expect(
      within(box)
        .getAllByRole("button")
        .slice(1)
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual(["Rename Burn", "Change cover of Burn", "Export Burn", "Copy Burn", "Delete Burn"]);
    expect(box.textContent).not.toMatch(/\d+-\d+ ·/);
    const sort = within(library).getByRole("combobox", { name: "Sort decks" }) as HTMLSelectElement;
    expect([...sort.options].map((option) => option.textContent)).toEqual([
      "Library order",
      "Deck name",
      "Card count",
      "Last updated"
    ]);
    expect(within(library).queryByText(/^Sorted by/)).toBeNull();
    expect(within(library).getByText(resultsCount("1 deck"))).toBeTruthy();
    expect(within(library).getByText("Drop cards on a deck to add them")).toBeTruthy();

    await user.click(within(box).getByRole("button", { name: "Export Burn" }));
    expect(await screen.findByRole("dialog", { name: /Export/ })).toBeTruthy();
  });

  it("keeps tile and toolbar icons from shrinking, and the tabs in one row", () => {
    expect(normalizedAppStyles).toContain(".psl-vault-icon {\n  flex-shrink: 0;\n  width: var(--psl-vault-icon-size, 1rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-page svg.lucide,\n.psl-season-vault-strip svg.lucide {\n  flex-shrink: 0;");
    expect(normalizedAppStyles).toMatch(/\.psl-vault-pane-tabs \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/);
  });
});

describe("Vault / Deck Builder empty states stay (#674)", () => {
  it("still tells Card search to search first", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await waitFor(() => expect(within(pane("left")).getByText("Search to show cards.")).toBeTruthy());
  });
});

// The mockup's look, item by item (#788, D-215): PSL mockups/psl-card-search-weekly-add-mockup.html frames 1-3.
describe("Vault / Deck Builder drawn as its mockup (#788)", () => {
  function markup(html: string): (id: string) => HTMLElement {
    document.body.innerHTML = html;
    return (id) => document.getElementById(id) as HTMLElement;
  }

  function rule(selector: string): string {
    return cssRules().filter((candidate) => candidate.selector === selector).pop()?.body ?? "";
  }

  it("centers an empty pane's module tiles and fills the pane's width with them, on every page (items 1, 5, #797)", () => {
    const byId = markup(
      `<section class="psl-source-home-surface" id="surface"><div class="psl-source-home-grid" id="grid">` +
        `<button class="psl-source-home-card" id="tile">Vault</button></div></section>`
    );
    // The grid fills the pane, so its centered tiles sit in the pane's middle.
    expect(cascadedValue(byId("surface"), "grid-template-rows")).toBe("minmax(0, 1fr)");
    expect(cascadedValue(byId("grid"), "align-content")).toBe("center");
    expect(cascadedValue(byId("grid"), "grid-template-columns")).toBe("repeat(var(--psl-source-home-columns), minmax(0, 1fr))");
    // A short, wide pane stops the tiles' card shape at its height.
    expect(cascadedValue(byId("grid"), "grid-template-rows")).toBe("minmax(0, 1fr)");
    expect(cascadedValue(byId("tile"), "max-height")).toBe("100%");
    // A lone tile, as when the Season page's other pane has the decks, keeps the size it has beside another (D-233).
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      expect(cascadedValue(byId("tile"), "width", [], viewport)).toBe("calc(50% - 0.5rem)");
      expect(cascadedValue(byId("tile"), "grid-column", [], viewport)).toBe("1 / -1");
      expect(cascadedValue(byId("tile"), "justify-self", [], viewport)).toBe("center");
    }
    byId("grid").insertAdjacentHTML("beforeend", '<button class="psl-source-home-card">Decks</button>');
    expect(cascadedValue(byId("tile"), "width")).toBe("100%");
    // Five across a phone are 50px wide and their names spill out, so a phone has two a row.
    expect(cascadedValue(byId("grid"), "grid-template-columns", [], PHONE_VIEWPORT)).toBe("repeat(2, minmax(0, 1fr))");
    expect(cascadedValue(byId("grid"), "grid-template-rows", [], PHONE_VIEWPORT)).toBe("none");
  });

  it("draws the module tabs as one compact strip in small Inter text, with a boxed active tab (items 2, 3)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Vault");
    const tablist = within(pane("left")).getByRole("tablist", { name: "Modules" });
    expect(cascadedValue(tablist, "padding")).toBe("0.1875rem");
    expect(cascadedValue(tablist, "gap")).toBe("0.125rem");
    expect(cascadedValue(tablist, "border")).toBe("1px solid var(--border-color)");
    expect(cascadedValue(tablist, "border-radius")).toBe("8px");
    expect(cascadedValue(tablist, "background")).toBe("var(--field-bg)");

    // Card search is this pane's, Vault the other pane's, Decks one it can open.
    const [active, dimmed, open] = tabs("left") as [HTMLElement, HTMLElement, HTMLElement];
    expect(dimmed.className).toContain("is-dimmed");
    for (const tab of [active, open, dimmed]) {
      expect(cascadedValue(tab, ["height", "block-size"])).toBe("1.875rem");
      expect(cascadedValue(tab, ["min-height", "min-block-size"])).toBe("1.875rem");
      expect(cascadedValue(tab, "padding")).toBe("0 0.6875rem");
      expect(cascadedValue(tab, "gap")).toBe("0.3125rem");
      expect(cascadedValue(tab, "font-family")).toBe("var(--psl-font-ui)");
      expect(cascadedValue(tab, "font-size")).toBe("0.84375rem");
      expect(cascadedValue(tab, "font-weight")).toBe("400");
      expect(cascadedValue(tab, "border-radius")).toBe("var(--radius-control)");
    }
    expect(cascadedValue(active, "background")).toBe("var(--psl-gold-soft)");
    expect(cascadedValue(active, "color")).toBe("var(--accent-gold-hover)");
    expect(cascadedValue(active, "box-shadow")).toBe("inset 0 0 0 1px var(--accent-gold)");
    expect(cascadedValue(dimmed, "opacity")).toBe("0.42");
  });

  it("puts each filter's name inside its field, the picked colors as pips and a gold count for the rest (items 6, 7, 8, 10)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const left = pane("left");
    const filterRow = left.querySelector(".psl-vault-filter-row") as HTMLElement;
    const trigger = (name: string) => within(filterRow).getByRole("button", { name });
    expect(["Set", "Colors", "Rarity", "Mana value"].map((name) => trigger(name).textContent)).toEqual([
      "Set",
      "Colors",
      "Rarity",
      "Mana value"
    ]);
    expect(filterRow.querySelector(".label")).toBeNull();

    await user.click(trigger("Colors"));
    await user.click(within(left).getByRole("checkbox", { name: "W" }));
    await user.click(within(left).getByRole("checkbox", { name: "U" }));
    expect(trigger("Colors").querySelectorAll(".psl-filter-field-pips .psl-mana-token")).toHaveLength(2);
    await user.click(trigger("Rarity"));
    await user.click(within(left).getByRole("checkbox", { name: "Rare" }));
    expect(trigger("Rarity").querySelector(".psl-filter-field-count")?.textContent).toBe("1");
    expect(trigger("Set").querySelector(".psl-filter-field-count")).toBeNull();

    const count = trigger("Rarity").querySelector(".psl-filter-field-count") as HTMLElement;
    expect(cascadedValue(count, "background")).toBe("var(--accent-gold)");
    expect(cascadedValue(count, "min-width")).toBe("1.125rem");
    expect(cascadedValue(count, "height")).toBe("1.125rem");
    expect(cascadedValue(count, "font-size")).toBe("0.6875rem");
    expect(cascadedValue(count, "font-weight")).toBe("700");
    const pip = trigger("Colors").querySelector(".psl-mana-token") as HTMLElement;
    expect(cascadedValue(pip, "--psl-mana-token-box-size")).toBe("1.25rem");
    // The fields take their text's width, so the search keeps the rest and its placeholder whole.
    const dropdown = trigger("Set").closest(".psl-filter-dropdown") as HTMLElement;
    expect(cascadedValue(dropdown, "flex")).toBe("0 0 auto");
    expect(cascadedValue(dropdown, "min-width")).toBe("0");
  });

  it("heads each filter menu with its name and Clear selected, over compact rows of gold boxes (items 9, 20)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const left = pane("left");
    await user.click(within(left).getByRole("button", { name: "Colors" }));
    await user.click(within(left).getByRole("checkbox", { name: "W" }));
    const menu = left.querySelector(".psl-filter-dropdown-menu") as HTMLElement;
    const head = menu.querySelector(".psl-filter-menu-head") as HTMLElement;
    expect(head.firstElementChild?.textContent).toBe("Colors");
    expect(within(head).getByRole("button", { name: "Clear selected" })).toBeTruthy();
    const boxes = within(menu).getAllByRole("checkbox");
    expect(boxes).toHaveLength(6);
    expect(boxes.every((box) => box.classList.contains("psl-checkbox"))).toBe(true);

    expect(cascadedValue(menu, "width")).toBe("min(16.75rem, calc(100vw - 2rem))");
    expect(cascadedValue(menu, "padding")).toBe("0.5rem");
    expect(cascadedValue(menu, "border-radius")).toBe("10px");
    expect(cascadedValue(menu, "font-size")).toBe("0.8125rem");
    expect(cascadedValue(head, "font-size")).toBe("0.75rem");
    const clear = within(head).getByRole("button", { name: "Clear selected" });
    expect(cascadedValue(clear, "color")).toBe("var(--accent-gold-hover)");
    expect(cascadedValue(clear, "font-family")).toBe("var(--psl-font-ui)");
    expect(cascadedValue(clear, "text-transform")).toBe("none");
    const row = boxes[0]?.closest(".psl-filter-option") as HTMLElement;
    expect(cascadedValue(row, "padding")).toBe("0.375rem");
    expect(cascadedValue(row, "gap")).toBe("0.5rem");

    // The mockups' .box: a 16px gold-outlined square, gold with a dark tick once checked, on a 24px target.
    expect(rule(".psl-checkbox")).toContain("appearance: none;");
    expect(declarations(rule(".psl-checkbox::before"), "inline-size")).toEqual(["1rem"]);
    expect(declarations(rule(".psl-checkbox::before"), "border")).toEqual(["1.5px solid var(--text-secondary)"]);
    expect(declarations(rule(".psl-checkbox::before"), "border-radius")).toEqual(["4px"]);
    expect(
      declarations(rule(".psl-checkbox:checked::before,\n.psl-checkbox:indeterminate::before"), "background")
    ).toEqual(["var(--accent-gold)"]);
  });

  it("shows Clear all after the filter chips only, not for a typed search alone (item 11)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await user.type(within(pane("left")).getByLabelText("Card search", { selector: "input" }), "bolt");
    expect(within(pane("left")).queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("keeps one results bar row: the count, Sort and Show with their labels inside, and a small pager (items 4, 12-15)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Vault");
    await searchPaneCards(user, pane("left"), "Lightning");
    await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    const order = within(pane("left")).getByLabelText("Order source cards");
    const bar = order.closest(".psl-vault-results-bar") as HTMLElement;
    const count = bar.querySelector(".psl-vault-results-count") as HTMLElement;
    expect(count.textContent).toMatch(/^\d+(–\d+)? of \d+$/);
    expect(count.querySelectorAll("b")).toHaveLength(2);
    // One row where it fits, as at 1440; it wraps in a narrower pane (#788 review).
    expect(cascadedValue(bar, "flex-wrap")).toBe("wrap");

    const sort = order.closest("label") as HTMLElement;
    const show = within(bar).getByLabelText("Cards per page").closest("label") as HTMLElement;
    for (const field of [sort, show]) {
      expect(cascadedValue(field, ["height", "block-size"])).toBe("1.875rem");
      expect(cascadedValue(field, "border")).toBe("1px solid var(--border-color)");
      expect(cascadedValue(field, "background")).toBe("var(--field-bg)");
      expect(cascadedValue(field, "font-family")).toBe("var(--psl-font-ui)");
      expect(cascadedValue(field, "font-size")).toBe("0.8125rem");
      expect(cascadedValue(field, "letter-spacing")).toBe("0");
      const label = field.querySelector("span") as HTMLElement;
      expect(cascadedValue(label, "font-size")).toBe("0.75rem");
      expect(cascadedValue(label, "color")).toBe("var(--text-secondary)");
      const select = field.querySelector("select") as HTMLElement;
      expect(cascadedValue(select, "border")).toBe("0");
      expect(cascadedValue(select, "background")).toBe("transparent");
    }
    const pager = within(bar).getByRole("navigation", { name: "Vault source pages" });
    expect(cascadedValue(within(pager).getByRole("button", { name: "Next source page" }), "width")).toBe("1.6875rem");
    const page = within(pager).getByLabelText("Vault source page");
    expect(cascadedValue(page, ["height", "block-size"])).toBe("1.875rem");
    expect(cascadedValue(page.parentElement as HTMLElement, "font-family")).toBe("var(--psl-font-ui)");

    // The Vault counts printings and copies only.
    const vaultCount = await waitFor(() => {
      const element = pane("right").querySelector(".psl-vault-results-count") as HTMLElement;
      expect(element.textContent).toMatch(/printings? · /);
      return element;
    });
    expect(vaultCount.textContent).not.toContain("out of");
  });

  it("counts a deck's cards and copies in its results bar (item 13)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    const deck = screen.getByRole("region", { name: "Burn" });
    await addSearchCardToDeck(user, pane("left"), deck, BASE_LIGHTNING_BOLT_CARD, 2);
    await waitFor(() =>
      expect(deck.querySelector(".psl-vault-results-count")?.textContent).toBe("1 card · 2 copies")
    );
  });

  it("sizes Large cards as an open deck's, with rarity and set under a card and a boxed stepper under a selected one (items 16, 17, 18)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    const meta = tile.querySelector(".psl-vault-card-meta") as HTMLElement;
    expect([...meta.children].map((part) => part.textContent)).toEqual(["Common", "M10 146"]);
    // The rarity · finish part can end in an ellipsis, so its full text is its title.
    expect(meta.children[0].getAttribute("title")).toBe("Common");
    expect(cascadedValue(meta, "justify-content")).toBe("space-between");
    expect(cascadedValue(meta, "font-size")).toBe("0.75rem");

    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(tile.querySelector(".psl-vault-card-meta")).toBeNull();
    const stepper = tile.querySelector(".psl-vault-card-stepper") as HTMLElement;
    expect(cascadedValue(stepper, "height")).toBe("1.75rem");
    expect(cascadedValue(stepper, "border")).toBe("1px solid var(--border-color-strong)");
    expect(cascadedValue(stepper, "justify-content")).toBe("space-between");
    const step = within(stepper).getByRole("button", { name: "Add one Lightning Bolt" });
    expect(cascadedValue(step, ["min-block-size", "min-height"])).toBe("1.625rem");
    expect(cascadedValue(step, "width")).toBe("1.75rem");

    const area = tile.closest(".psl-vault-card-scroll-area") as HTMLElement;
    area.classList.add("psl-vault-card-density-large");
    // On a desktop the Vault's Large cards are the size of an open deck's (#797), which has no density of its own.
    const deckArea = document.createElement("div");
    deckArea.className = "psl-vault-card-scroll-area psl-deck-card-scroll-area";
    document.body.append(deckArea);
    for (const property of ["--psl-vault-search-card-min", "--psl-vault-search-card-gap"]) {
      expect(cascadedValue(area, property), property).toBe(cascadedValue(deckArea, property));
    }
    expect(cascadedValue(area, "--psl-vault-search-card-min")).toBe("13.5rem");
  });

  it("puts the flip button at the top right of the art, and draws each card's checkbox as a gold-outlined box (items 19, 20)", () => {
    const byId = markup(
      `<article class="psl-vault-search-card-tile psl-vault-search-card-tile-flippable psl-vault-search-card-tile-actions-visible" id="tile">` +
        `<div class="psl-vault-search-card-frame"><label class="psl-vault-card-selection-hotspot" id="hotspot">` +
        `<input class="psl-vault-card-select-checkbox psl-checkbox" id="box" type="checkbox" /></label>` +
        `<button class="psl-profile-edit-button psl-vault-transform-button" id="flip">↻</button></div></article>`
    );
    const flip = byId("flip");
    expect(cascadedValue(flip, "top")).toBe("2.125rem");
    expect(cascadedValue(flip, "right")).toBe("0.6875rem");
    expect(cascadedValue(flip, ["bottom"])).toBe("auto");
    expect(cascadedValue(flip, "left")).toBe("auto");
    expect(cascadedValue(flip, "transform")).toBe("none");
    expect(cascadedValue(flip, "width")).toBe("1.5rem");
    expect(cascadedValue(flip, ["min-block-size", "min-height"])).toBe("1.5rem");
    expect(cascadedValue(byId("tile"), "padding-bottom")).toBe("0");
    expect(cascadedValue(byId("hotspot"), "top")).toBe("-0.5rem");
    expect(cascadedValue(byId("hotspot"), "left")).toBe("-0.5rem");
    expect(declarations(rule(".psl-vault-card-select-checkbox::before"), "inline-size")).toEqual(["1.375rem"]);
  });

  it("draws the selection bar as a thin bar with a line under it, and Delete selected as red text (items 21, 22)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    const deck = screen.getByRole("region", { name: "Burn" });
    await addSearchCardToDeck(user, pane("left"), deck, BASE_LIGHTNING_BOLT_CARD);
    const tile = await within(deck).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    const bar = within(deck).getByRole("group", { name: "Selection" });
    expect(cascadedValue(bar, "border")).toBe("0");
    expect(cascadedValue(bar, "border-bottom")).toBe("1px solid var(--border-color)");
    expect(cascadedValue(bar, "border-radius")).toBe("0");
    expect(cascadedValue(bar, "padding")).toBe("0.4375rem 0.875rem");
    // One line while it fits; a narrow pane wraps its controls, the Add buttons with them (#935).
    expect(cascadedValue(bar, "flex-wrap")).toBe("wrap");
    const remove = within(bar).getByRole("button", { name: "Delete selected deck cards" });
    expect(remove.className).not.toContain("button");
    expect(remove.querySelector("svg")).toBeTruthy();
    expect(cascadedValue(remove, "color")).toBe("var(--danger-text)");
    expect(cascadedValue(remove, "font-weight")).toBe("600");
  });

  it("makes Columns a small icon button beside the view toggle, in the size toggle's place in table view (item 23, AID-705)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Vault", "Decks");
    await user.click(within(pane("left")).getByRole("button", { name: "Table view" }));
    const tools = pane("left").querySelector(".psl-vault-pane-head-tools") as HTMLElement;
    expect([...tools.children].map((child) => child.getAttribute("aria-label") ?? child.className)).toEqual([
      "Vault card view",
      "psl-deck-library-columns"
    ]);
    const summary = tools.querySelector("summary") as HTMLElement;
    expect(summary.getAttribute("aria-label")).toBe("Columns");
    // The shared small icon button: square, the toggles' height (D-211).
    expect(summary.className).toBe("button is-small psl-button-icon");
    expect(cascadedValue(summary, ["width", "inline-size"])).toBe("1.875rem");
    expect(cascadedValue(summary, ["min-block-size", "min-height"])).toBe("1.875rem");
  });

  it("shows the Vault table's mockup columns by default in one-line rows, with a stepper for selected copies (items 24, 25, 26)", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("psl.vaultCards.columns");
    const routeFetch = vaultRouteFetch();
    const items = generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card").map((card) => ({
      card: profileVaultCardFixture(card),
      personalQuantity: 2,
      seasonFloorQuantity: 0
    }));
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault")
        ? jsonResponse(profileVaultEnvelope({ items }))
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openTile(user, "left", "Vault");
    await user.click(within(pane("left")).getByRole("button", { name: "Table view" }));
    const table = await within(pane("left")).findByRole("table", { name: "Vault cards" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Select",
      "Card",
      "Cost",
      "Set",
      "Rarity",
      "Finish",
      "Qty",
      "Selected",
      "Actions"
    ]);
    const header = within(table).getAllByRole("columnheader")[1] as HTMLElement;
    expect(cascadedValue(header, "font-family")).toBe("var(--psl-font-ui)");
    expect(cascadedValue(header, "font-size")).toBe("var(--psl-label-size)");
    expect(cascadedValue(header, "letter-spacing")).toBe("0");
    expect(cascadedValue(header, "padding")).toBe("0.5rem 0.375rem");
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cascadedValue(cells[1] as HTMLElement, "padding")).toBe("0.3125rem 0.375rem");
    expect(cells[1]?.querySelector(".psl-vault-card-table-art, .psl-deck-library-table-art")).toBeTruthy();
    expect(cells[3]?.textContent).toMatch(/^[A-Z0-9]+ \S+$/);
    expect(cells[4]?.querySelector(".psl-rarity-swatch")).toBeTruthy();
    // The others stay in the Columns chooser.
    await user.click(pane("left").querySelector(".psl-vault-pane-head summary") as HTMLElement);
    const chooser = pane("left").querySelector(".psl-deck-library-columns-menu") as HTMLElement;
    for (const name of ["Mana value", "Type", "Release date"]) {
      expect((within(chooser).getByRole("checkbox", { name }) as HTMLInputElement).checked).toBe(false);
    }

    const name = within(cells[1] as HTMLElement).getByRole("button").textContent ?? "";
    await user.click(within(row).getByRole("checkbox", { name: `Select ${name}` }));
    const stepper = row.querySelector(".psl-vault-card-stepper") as HTMLElement;
    expect(within(stepper).getByRole("button", { name: `Add one ${name}` })).toBeTruthy();
    expect(cascadedValue(stepper, "width")).toBe("4.5rem");
    expect(cascadedValue(stepper, "height")).toBe("1.5rem");
  });
});

// The deck editor, the deck library and the Season page version (#788, frames 1-3).
describe("Deck editor, deck library and Season page drawn as the mockup (#788)", () => {
  function stack(name: string, typeLine: string, colors: string[], manaValue: string, quantity: number): DeckCardStack {
    return {
      card: {
        cardId: name,
        collectorNumber: "1",
        colors,
        finishes: ["Nonfoil"],
        imageUris: null,
        keywords: [],
        layout: null,
        manaCost: "{R}",
        manaValue,
        name,
        rarity: "common",
        setCode: "m10",
        setName: "Magic 2010",
        typeLine
      } as unknown as DeckCardStack["card"],
      excessQuantity: 0,
      hasCopyLimitWarning: false,
      hasOwnershipWarning: name === "Shock",
      quantity,
      stackKey: name,
      uncoveredQuantity: 0
    };
  }

  const stacks = [
    stack("Lightning Bolt", "Instant", ["R"], "1", 2),
    stack("Shock", "Instant", ["R"], "1", 1),
    stack("Serra Angel", "Creature — Angel", ["W"], "5", 1),
    stack("Mountain", "Basic Land — Mountain", [], "0", 16)
  ];

  function headerProps(overrides: Partial<ActiveDeckHeaderProps> = {}): ActiveDeckHeaderProps {
    const noop = vi.fn();
    return {
      deck: { cardCount: 38, minimumCardCount: 40, name: "Away Team" },
      deckId: "deck-1",
      deckOptions: [{ id: "deck-1", name: "Away Team" }],
      hasCopyLimitWarning: false,
      hasOwnershipWarning: true,
      homeLabel: "Decks",
      isCopying: false,
      isDeleting: false,
      isDirty: true,
      isExporting: false,
      isSaving: false,
      nameDraft: null,
      onChangeCover: noop,
      onCopy: noop,
      onDelete: noop,
      onDeckHome: noop,
      onDiscard: noop,
      onDownload: noop,
      onExport: null,
      onNameDraftChange: noop,
      onRename: noop,
      onRenameCancel: noop,
      onRenameSubmit: noop,
      onSave: noop,
      onSwitchDeck: noop,
      ownershipCheckStatus: null,
      ...overrides
    } as ActiveDeckHeaderProps;
  }

  it("writes the count in regular text with a bold number, and marks the Ownership warning with ⚠ (item 27)", () => {
    render(<ActiveDeckHeader {...headerProps()} />);
    const count = document.querySelector(".psl-active-deck-count") as HTMLElement;
    expect(count.textContent).toBe("38 of 40 cards");
    expect(count.querySelector("b")?.textContent).toBe("38");
    expect(cascadedValue(count, "font-family")).toBe("var(--psl-font-ui)");
    expect(cascadedValue(count, "font-size")).toBe("0.875rem");
    expect(cascadedValue(count, "font-weight")).toBe("400");
    expect(cascadedValue(count, "color")).toBe("var(--text-secondary)");
    expect(cascadedValue(count.querySelector("b") as HTMLElement, "color")).toBe("var(--text-primary)");
    expect(cascadedValue(count.querySelector("b") as HTMLElement, "font-weight")).toBe("600");
    const warning = screen.getByText("Ownership warning");
    expect(warning.querySelector("svg") ?? warning.parentElement?.querySelector("svg")).toBeTruthy();
  });

  it("sizes the deck name field and keeps the ⋯ menu's items compact, Delete deck in red (items 33, 35)", () => {
    render(<ActiveDeckHeader {...headerProps()} />);
    const name = screen.getByLabelText("Open deck");
    expect(cascadedValue(name, ["height", "block-size"])).toBe("2.25rem");
    expect(cascadedValue(name, "font-family")).toBe("var(--psl-font-display)");
    expect(cascadedValue(name, "font-size")).toBe("1rem");
    expect(cascadedValue(name, "font-weight")).toBe("700");
    const deleteItem = screen.getByRole("button", { name: "Delete deck" });
    expect(cascadedValue(deleteItem, ["min-block-size", "min-height"])).toBe("2rem");
    expect(cascadedValue(deleteItem, "padding")).toBe("0.4375rem 0.5rem");
    expect(cascadedValue(deleteItem, "font-size")).toBe("0.84375rem");
    expect(cascadedValue(deleteItem, "color")).toBe("var(--danger-text)");
    const list = deleteItem.parentElement as HTMLElement;
    expect(cascadedValue(list, "width")).toBe("13.125rem");
    expect(cascadedValue(list, "border-radius")).toBe("10px");
  });

  it("shows the deck's colors as pips with counts, a vertical mana curve and a plain type list (items 28, 29, 30)", () => {
    render(<DeckAnalyticsPanel stacks={stacks} />);
    const rows = (name: string) =>
      within(screen.getByRole("list", { name })).getAllByRole("listitem").map((row) => row.textContent);
    // Only the colors in the deck, each a pip and its count.
    expect(rows("Colors")).toEqual(["White: 1", "Red: 3"]);
    for (const row of within(screen.getByRole("list", { name: "Colors" })).getAllByRole("listitem")) {
      expect(row.querySelector(".psl-mana-token")).toBeTruthy();
    }
    expect(rows("Mana value curve")).toEqual(["0: 0", "1: 3", "2: 0", "3: 0", "4: 0", "5: 1", "6: 0", "7+: 0"]);
    expect(rows("Card types")).toEqual(["Creatures: 1", "Instants: 3", "Lands: 16"]);

    const curve = screen.getByRole("list", { name: "Mana value curve" });
    expect(cascadedValue(curve, "display")).toBe("flex");
    const bar = curve.querySelector(".psl-deck-analytics-bar") as HTMLElement;
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    expect(cascadedValue(bar, "background")).toBe("linear-gradient(var(--accent-gold), #8a6420)");
    const types = screen.getByRole("list", { name: "Card types" });
    expect(cascadedValue(types, "display")).toBe("grid");
    const summary = screen.getByText("Deck composition");
    expect(cascadedValue(summary, "font-family")).toBe("var(--psl-font-display)");
    expect(cascadedValue(summary, "font-size")).toBe("0.75rem");
  });

  it("lists each card on one line with a small box, ⚠ mark and trash icon, under headings with counts (items 31, 32)", () => {
    render(
      <ActiveDeckList
        isSelected={() => false}
        onDelete={vi.fn()}
        onDragEnd={vi.fn()}
        onDragStart={vi.fn()}
        onMouseDown={vi.fn()}
        onSelect={vi.fn()}
        onSelectionChange={vi.fn()}
        selectedQuantity={() => 0}
        stacks={stacks}
      />
    );
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Creatures · 1",
      "Instants · 3",
      "Lands · 16"
    ]);
    const shock = screen.getByRole("button", { name: "View details for Shock" }).closest("li") as HTMLElement;
    expect(cascadedValue(shock, "flex-wrap")).toBe("nowrap");
    expect(cascadedValue(shock, "padding")).toBe("0.25rem 0.125rem");
    expect(cascadedValue(shock, "font-size")).toBe("0.84375rem");
    expect(within(shock).getByRole("checkbox", { name: "Select Shock" }).className).toBe("psl-checkbox");
    const warning = shock.querySelector(".psl-active-deck-list-warning") as HTMLElement;
    expect(warning.textContent).toBe("Ownership warning");
    expect(cascadedValue(warning, "border")).toBe("0");
    expect(cascadedValue(warning, "color")).toBe("var(--danger-text)");
    const remove = within(shock).getByRole("button", { name: "Delete Shock" });
    expect(remove.className).toBe("psl-icon-action is-danger");
    const name = within(shock).getByRole("button", { name: "View details for Shock" });
    expect(cascadedValue(name, "white-space")).toBe("nowrap");
    expect(cascadedValue(name, "text-overflow")).toBe("ellipsis");
  });

  it("remembers the deck's Grid or List view (item 34)", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("psl.deckCards.view");
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    const deck = screen.getByRole("region", { name: "Burn" });
    await user.click(within(within(deck).getByRole("group", { name: "Deck card view" })).getByRole("button", { name: "List view" }));
    expect(window.localStorage.getItem("psl.deckCards.view")).toBe("list");

    // A fresh visit opens decks in the saved view (AID-711).
    cleanup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    const view = within(within(screen.getByRole("region", { name: "Burn" })).getByRole("group", { name: "Deck card view" }));
    expect(view.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");
    expect(view.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe("false");
    window.localStorage.removeItem("psl.deckCards.view");
  });

  it("draws the deck library's toolbar in one row and its boxes four to a half pane, actions inside (items 4, 36, 37, 38)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    const library = await screen.findByRole("region", { name: "Decks" });
    const toolbar = within(library).getByRole("toolbar", { name: "Deck library toolbar" });
    // One row where it fits, as at 1440; it wraps in a narrower pane (#788 review).
    expect(cascadedValue(toolbar, "flex-wrap")).toBe("wrap");
    const pip = within(toolbar).getByRole("button", { name: "Filter white decks" });
    expect(cascadedValue(pip, "width")).toBe("1.625rem");
    expect(cascadedValue(pip, "border-radius")).toBe("50%");
    expect(cascadedValue(pip, "opacity")).toBe("0.55");
    const sort = within(toolbar).getByLabelText("Sort decks").closest("label") as HTMLElement;
    expect(cascadedValue(sort, "border")).toBe("1px solid var(--border-color)");
    expect(cascadedValue(sort, "font-family")).toBe("var(--psl-font-ui)");

    const grid = library.querySelector(".psl-deck-home-grid") as HTMLElement;
    expect(cascadedValue(grid, "--psl-deck-home-card-min")).toBe("9.25rem");
    expect(cascadedValue(grid, "grid-template-columns")).toBe(
      "repeat(auto-fill, minmax(min(100%, var(--psl-deck-home-card-min)), 1fr))"
    );
    const box = within(library).getByRole("article", { name: "Burn deck" });
    expect(cascadedValue(box, "border")).toBe("1px solid var(--border-color-strong)");
    expect(cascadedValue(box, "padding")).toBe("0");
    const cover = box.querySelector(".psl-deck-box-card-visual") as HTMLElement;
    expect(cascadedValue(cover, "height")).toBe("7rem");
    expect(cascadedValue(cover, "aspect-ratio")).toBe("auto");
    const sub = box.querySelector(".psl-deck-box-card-sub") as HTMLElement;
    expect(sub.textContent).toBe("0 / 60 cardsProfile");
    expect(cascadedValue(sub, "justify-content")).toBe("space-between");
    const tag = box.querySelector(".psl-deck-box-card-context") as HTMLElement;
    expect(cascadedValue(tag, "font-family")).toBe("var(--psl-font-ui)");
    expect(cascadedValue(tag, "font-size")).toBe("0.625rem");
    const actions = box.querySelector(".psl-deck-home-card-actions") as HTMLElement;
    expect(cascadedValue(actions, "border-top")).toBe("1px solid var(--border-color)");
    expect(cascadedValue(actions, "justify-content")).toBe("space-around");
    for (const action of within(actions).getAllByRole("button")) {
      expect(action.classList.contains("psl-icon-action")).toBe(true);
    }
    expect(within(actions).getByRole("button", { name: "Delete Burn" }).className).toBe("psl-icon-action is-danger");

    const create = within(library).getByRole("button", { name: "New deck" });
    expect(cascadedValue(create, "min-height")).toBe("14.125rem");
    expect(cascadedValue(create, "aspect-ratio")).toBe("auto");
    expect(cascadedValue(create, "white-space")).toBe("nowrap");
    expect(cascadedValue(create, "font-size")).toBe("0.875rem");
  });

  it("draws set completion as two columns: each set's count with a bar, then the value (item 39)", () => {
    const collection = {
      priceCurrency: "usd",
      pricesSyncedAt: null,
      sets: [{ cardCount: 290, ownedPrintingCount: 212, set: { code: "trk", id: "set-1", name: "Star Trek" } }],
      unpricedCardCount: 14,
      value: "412.5"
    } as unknown as ProfileDeckCollection;
    render(<CollectionSetsPanel collection={collection} />);
    const list = screen.getByRole("list", { name: "Set completion" });
    const row = within(list).getByRole("listitem");
    expect(row.textContent).toBe("Star Trek: 212 / 290");
    const meter = row.querySelector(".psl-meter > i") as HTMLElement;
    // 212 / 290, to the six digits a style keeps.
    expect(meter.style.width).toBe("73.1034%");
    expect(screen.getByText("Value $412.50")).toBeTruthy();
    expect(screen.getByText("14 cards have no price")).toBeTruthy();
    const body = list.parentElement as HTMLElement;
    expect(cascadedValue(body, "grid-template-columns")).toBe("1fr 1fr");
  });

  it("draws the gold boxes for Show unowned cards, and small buttons in the Vault's row (item 20)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Vault", "Decks");
    const row = within(pane("left")).getByRole("group", { name: "Vault actions" });
    expect(within(row).getByRole("checkbox", { name: "Show unowned cards" }).className).toBe("psl-checkbox");
    for (const name of ["Import", "Export", "Save Vault"]) {
      expect(within(row).getByRole("button", { name }).className).toContain("is-small");
    }
  });

  // The side-by-side check of #788 at 1440 x 900 (D-215), round 2. jsdom draws nothing, so each test pins the rules
  // that give the mockup's measured sizes; the decisions are AID-698, AID-699, AID-701 and AID-702.
  describe("Vault / Deck Builder after the side-by-side check (#788, round 2)", () => {
    function rule(selector: string): string {
      return cssRules().filter((candidate) => candidate.selector === selector).pop()?.body ?? "";
    }

    function deckStack(name: string, typeLine: string, overrides: Partial<DeckCardStack> = {}): DeckCardStack {
      return {
        card: {
          cardId: name,
          collectorNumber: "1",
          colors: ["R"],
          finishes: ["Nonfoil"],
          imageUris: null,
          keywords: [],
          layout: null,
          manaCost: "{1}{R}",
          manaValue: "2",
          name,
          rarity: "common",
          setCode: "m10",
          setName: "Magic 2010",
          typeLine
        } as unknown as DeckCardStack["card"],
        excessQuantity: 0,
        hasCopyLimitWarning: false,
        hasOwnershipWarning: false,
        quantity: 2,
        stackKey: name,
        uncoveredQuantity: 0,
        ...overrides
      };
    }

    function renderList(stacks: DeckCardStack[], selected: string[] = []) {
      render(
        <ActiveDeckList
          isSelected={(stack) => selected.includes(stack.card.name)}
          onDelete={vi.fn()}
          onDragEnd={vi.fn()}
          onDragStart={vi.fn()}
          onMouseDown={vi.fn()}
          onSelect={vi.fn()}
          onSelectionChange={vi.fn()}
          selectedQuantity={() => 1}
          stacks={stacks}
        />
      );
    }

    it("fits five tabs and the view buttons in one row: 14px tab icons 5px from the name, 10px before the tools (item 1, AID-701)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      const head = pane("left").querySelector(".psl-vault-pane-head") as HTMLElement;
      expect(cascadedValue(head, "gap")).toBe("0.625rem");
      for (const tab of tabs("left")) {
        expect(cascadedValue(tab, "gap")).toBe("0.3125rem");
        expect(cascadedValue(tab, "padding")).toBe("0 0.6875rem");
        expect(cascadedValue(tab, "font-size")).toBe("0.84375rem");
        expect(cascadedValue(tab.querySelector("svg") as Element, "--psl-vault-icon-size")).toBe("0.875rem");
      }
    });

    it("counts the deck library's decks as the results bars do: a bold number, then regular muted text (item 2)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      await createDeckFromHome(user, "Burn");
      await user.click(screen.getByRole("button", { name: "Back to Decks" }));
      const library = await screen.findByRole("region", { name: "Decks" });
      const count = within(library).getByText(resultsCount("1 deck"));
      expect(count.querySelector("b")?.textContent).toBe("1");
      expect(library.querySelector(".psl-deck-builder-subheading")).toBeNull();
      expect(rule(".psl-deck-builder-subheading")).toBe("");
    });

    it("draws deck boxes 155px wide in a grid with the mockup's 14px padding, one-line counts and 16px color symbols (item 3)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      await createDeckFromHome(user, "Burn");
      await user.click(screen.getByRole("button", { name: "Back to Decks" }));
      const library = await screen.findByRole("region", { name: "Decks" });
      const grid = library.querySelector(".psl-deck-home-grid") as HTMLElement;
      // The grid reaches 14px from the pane's edges and keeps no scrollbar gutter, so four boxes are 155px wide.
      expect(cascadedValue(grid, "margin-inline")).toBe("-0.875rem");
      expect(cascadedValue(grid, "padding")).toBe("0.875rem");
      expect(cascadedValue(grid, "scrollbar-gutter")).toBe("auto");
      expect(cascadedValue(grid, "gap")).toBe("1rem 0.875rem");
      const box = within(library).getByRole("article", { name: "Burn deck" });
      const sub = box.querySelector(".psl-deck-box-card-sub") as HTMLElement;
      expect(cascadedValue(sub, "font-weight")).toBe("400");
      expect(cascadedValue(box.querySelector(".psl-deck-box-card-count") as HTMLElement, "white-space")).toBe("nowrap");
      expect(cascadedValue(box.querySelector(".psl-deck-box-card-name") as HTMLElement, "line-height")).toBe("normal");
      expect(cascadedValue(within(box).getByRole("button", { name: "Delete Burn" }), "color")).toBe("#d98a72");

      document.body.innerHTML =
        `<div class="psl-deck-home-existing-card"><span class="psl-mana-token psl-deck-box-card-identity-pip">` +
        `<i class="ms ms-r ms-cost psl-mana-token-icon" id="pip"></i></span></div>`;
      const pip = document.getElementById("pip") as HTMLElement;
      expect(cascadedValue(pip, "width")).toBe("1rem");
      expect(cascadedValue(pip, "height")).toBe("1rem");
    });

    it("draws 22 short as the mockup's badge and the status chips as its chips, warnings red and Unsaved changes gold (items 4, 5)", () => {
      render(<ActiveDeckHeader {...headerProps({ hasCopyLimitWarning: true, ownershipCheckStatus: "checking" })} />);
      const status = screen.getByRole("list", { name: "Deck status" });
      const short = within(status).getByText("2 short");
      expect(cascadedValue(short, "height")).toBe("1.75rem");
      expect(cascadedValue(short, "padding")).toBe("0 0.625rem");
      expect(cascadedValue(short, ["border", "border-color"])).toBe("var(--border-color-strong)");
      expect(cascadedValue(short, "border-radius")).toBe("14px");
      expect(cascadedValue(short, "background")).toBe("var(--bg-secondary)");
      expect(cascadedValue(short, "color")).toBe("var(--text-primary)");
      expect(cascadedValue(short, "font-size")).toBe("0.8125rem");
      expect(cascadedValue(short, "font-weight")).toBe("400");

      for (const name of ["Unsaved changes", "Copy-limit warning", "Ownership warning", "Checking ownership"]) {
        const chip = within(status).getByText(name);
        expect(cascadedValue(chip, "height")).toBe("1.625rem");
        expect(cascadedValue(chip, "padding")).toBe("0 0.625rem");
        expect(cascadedValue(chip, "border-radius")).toBe("13px");
        expect(cascadedValue(chip, "font-size")).toBe("0.78125rem");
        expect(cascadedValue(chip, "font-weight")).toBe("400");
      }
      const unsaved = within(status).getByText("Unsaved changes");
      expect(cascadedValue(unsaved, ["border", "border-color"])).toBe("var(--accent-gold)");
      expect(cascadedValue(unsaved, "background")).toBe("rgba(201, 163, 95, 0.16)");
      expect(cascadedValue(unsaved, "color")).toBe("var(--accent-gold-hover)");
      for (const name of ["Copy-limit warning", "Ownership warning"]) {
        const chip = within(status).getByText(name);
        expect(cascadedValue(chip, ["border", "border-color"])).toBe("rgba(210, 106, 75, 0.6)");
        expect(cascadedValue(chip, "background")).toBe("rgba(135, 59, 44, 0.25)");
        const icon = chip.querySelector("svg") as Element;
        expect(cascadedValue(icon, "width")).toBe("1rem");
        expect(cascadedValue(icon, "height")).toBe("0.8125rem");
      }
      const checking = within(status).getByText("Checking ownership");
      expect(cascadedValue(checking, "background")).toBe("rgba(201, 163, 95, 0.16)");
      expect(cascadedValue(checking, "color")).toBe("var(--text-primary)");
    });

    it("keeps Deck composition's type rows 16px tall with the name across the row, and its color symbols 16px (item 6, AID-702)", () => {
      render(<DeckAnalyticsPanel stacks={[deckStack("Shock", "Instant")]} />);
      const row = within(screen.getByRole("list", { name: "Card types" })).getByRole("listitem");
      expect(cascadedValue(row, "line-height")).toBe("normal");
      expect(cascadedValue(row.firstElementChild as HTMLElement, "flex")).toBe("1 1 auto");
      const icon = screen.getByRole("list", { name: "Colors" }).querySelector(".psl-mana-token-icon") as HTMLElement;
      expect(cascadedValue(icon, "width")).toBe("1rem");
      expect(cascadedValue(icon, "height")).toBe("1rem");
    });

    it("draws the list's and the table's boxes at 14px on their 24px targets, with no label growing the row (item 7)", () => {
      renderList([deckStack("Shock", "Instant")]);
      const box = screen.getByRole("checkbox", { name: "Select Shock" });
      expect(box.parentElement?.tagName).toBe("LI");
      expect(cascadedValue(box, "margin")).toBe("-0.3125rem");
      const small = rule(".psl-active-deck-list-row > .psl-checkbox::before,\n.psl-vault-card-table td > .psl-checkbox::before");
      expect(declarations(small, "inline-size")).toEqual(["0.875rem"]);
      expect(declarations(small, "block-size")).toEqual(["0.875rem"]);
      expect(declarations(small, "border-width")).toEqual(["1px"]);
      // A card's own checkbox stays the mockup's 22px .cb.
      expect(declarations(rule(".psl-vault-card-select-checkbox::before"), "inline-size")).toEqual(["1.375rem"]);
      expect(declarations(rule(".psl-vault-card-select-checkbox::before"), "border-radius")).toEqual(["5px"]);
    });

    it("shows each list row's name in full: warnings as icons only, 14px mana symbols and 18px controls (items 8, 9, AID-698, AID-702)", () => {
      renderList(
        [
          deckStack("Bridge Commander", "Creature — Human", { hasOwnershipWarning: true }),
          deckStack("Tactical Officer", "Creature — Human", { hasCopyLimitWarning: true })
        ],
        ["Tactical Officer"]
      );
      const row = screen.getByRole("button", { name: "View details for Bridge Commander" }).closest("li") as HTMLElement;
      expect(cascadedValue(row, "line-height")).toBe("normal");
      const warning = row.querySelector(".psl-active-deck-list-warning") as HTMLElement;
      expect(warning.getAttribute("title")).toBe("Ownership warning");
      // Icon only: the name is the hover title and screen-reader text.
      expect([...warning.childNodes].filter((node) => !(node as Element).classList?.contains("is-sr-only")).map((node) => node.nodeName)).toEqual(["svg"]);
      expect(warning.textContent).toBe("Ownership warning");
      const cost = row.querySelector(".psl-card-modal-mana-cost > .ms-cost") as HTMLElement;
      expect(cascadedValue(cost, "width")).toBe("0.875rem");
      expect(cascadedValue(cost, "height")).toBe("0.875rem");
      const name = within(row).getByRole("button", { name: "View details for Bridge Commander" });
      expect(cascadedValue(name, ["min-block-size", "min-height"])).toBe("1.5rem");
      expect(cascadedValue(name, "margin-block")).toBe("-0.1875rem");
      expect(cascadedValue(within(row).getByRole("button", { name: "Delete Bridge Commander" }), "margin-block")).toBe("-0.3125rem");

      // A selected row is only filled; the count of its selected copies is for screen readers.
      const selected = screen.getByRole("button", { name: "View details for Tactical Officer" }).closest("li") as HTMLElement;
      expect(selected.className).toContain("is-selected");
      const count = within(selected).getByText("1 selected");
      expect(count.className).toBe("is-sr-only");
    });

    it("keeps the selection bar 32px tall: a normal line and 24px links that don't grow it (item 10)", () => {
      document.body.innerHTML =
        `<div class="psl-vault-selection-bar" id="bar"><strong>1 selected</strong>` +
        `<button class="psl-vault-selection-link" id="link">Select all</button></div>`;
      const bar = document.getElementById("bar") as HTMLElement;
      expect(cascadedValue(bar, "padding")).toBe("0.4375rem 0.875rem");
      expect(cascadedValue(bar, "line-height")).toBe("normal");
      const link = document.getElementById("link") as HTMLElement;
      expect(cascadedValue(link, ["min-block-size", "min-height"])).toBe("1.5rem");
      expect(cascadedValue(link, "margin-block")).toBe("-0.21875rem");
    });

    // Five tabs fit beside the tools in every view only without it (AID-705); it shows again in grid and list views.
    it("hides the Small/Large toggle in table views, where it does nothing, and shows it in grid views (AID-701, AID-705)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Vault", "Decks");
      const vaultView = within(pane("left")).getByRole("group", { name: "Vault card view" });
      expect(within(pane("left")).getByRole("group", { name: "Library density" })).toBeTruthy();
      await user.click(within(vaultView).getByRole("button", { name: "Table view" }));
      expect(within(pane("left")).queryByRole("group", { name: "Library density" })).toBeNull();
      expect(pane("left").querySelector(".psl-vault-pane-head summary")?.getAttribute("aria-label")).toBe("Columns");
      await user.click(within(vaultView).getByRole("button", { name: "Grid view" }));
      expect(within(pane("left")).getByRole("group", { name: "Library density" })).toBeTruthy();

      const libraryView = within(pane("right")).getByRole("group", { name: "Deck library view" });
      expect(within(pane("right")).getByRole("group", { name: "Deck library density" })).toBeTruthy();
      await user.click(within(libraryView).getByRole("button", { name: "Table view" }));
      expect(within(pane("right")).queryByRole("group", { name: "Deck library density" })).toBeNull();
      await user.click(within(libraryView).getByRole("button", { name: "Grid view" }));
      expect(within(pane("right")).getByRole("group", { name: "Deck library density" })).toBeTruthy();
    });

    it("draws the list's headings on a normal line, 6px above their rows (item 11)", () => {
      renderList([deckStack("Shock", "Instant")]);
      const heading = screen.getByRole("heading", { name: "Instants · 2" });
      expect(cascadedValue(heading, "line-height")).toBe("normal");
      expect(cascadedValue(heading, "margin")).toBe("0 0 0.375rem");
    });

    it("lets the panes' card grids, list and table reach 14px from the pane's edges with no scrollbar gutter (items 12, 14)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      await createDeckFromHome(user, "Burn");
      await addSearchCardToDeck(user, pane("left"), screen.getByRole("region", { name: "Burn" }), BASE_LIGHTNING_BOLT_CARD);
      for (const area of [pane("left"), pane("right")].map((side) => side.querySelector(".psl-vault-card-scroll-area") as HTMLElement)) {
        expect(cascadedValue(area, "margin-inline")).toBe("-0.875rem");
        // The pane's padding beats the shared scroll area's 16px right padding.
        expect(cascadedValue(area, ["padding", "padding-inline", "padding-right"])).toBe("0.875rem");
        expect(cascadedValue(area, "overflow-y")).toBe("auto");
        expect(cascadedValue(area, "scrollbar-gutter")).toBe("auto");
      }
    });

    // Round 3: a pane tile's checkbox sits 8px above its card, as the mockup's .cb sits 7px above, so the scroll area
    // needs the mockup's 14px .grid padding on top too, or the first row's boxes are cut off where it clips.
    it("pads the panes' card grids 14px on every side, so the first row's checkboxes show in full (round 3)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      await createDeckFromHome(user, "Burn");
      await addSearchCardToDeck(user, pane("left"), screen.getByRole("region", { name: "Burn" }), BASE_LIGHTNING_BOLT_CARD);
      for (const side of [pane("left"), pane("right")]) {
        // The pane frame adds nothing on top, so the first row starts 14px under the bar, as the mockup's .grid.
        const frame = side.querySelector(".psl-vault-card-list, .psl-deck-builder-surface") as HTMLElement;
        expect(cascadedValue(frame, ["padding", "padding-top"])).toBe("0");
        const area = side.querySelector(".psl-vault-card-scroll-area") as HTMLElement;
        expect(cascadedValue(area, ["padding", "padding-top"])).toBe("0.875rem");
        expect(cascadedValue(area, ["padding", "padding-bottom"])).toBe("0.875rem");
        expect(cascadedValue(area, ["padding", "padding-inline", "padding-right"])).toBe("0.875rem");
        const hotspot = side.querySelector(".psl-vault-card-selection-hotspot") as HTMLElement;
        const offset = -Number.parseFloat(cascadedValue(hotspot, "top") ?? "0");
        expect(offset).toBe(0.5);
        expect(offset).toBeLessThan(0.875);
      }
    });

    // The 14px is the mockup's .grid padding only: its table (.tblwrap) starts right under the bar and its deck list
    // (.decklist) keeps 10px on top and 12px at the bottom, so those two take the difference back.
    it("keeps the table flush under the bar and the deck list 10px under it inside the 14px padding (round 3)", () => {
      document.body.innerHTML =
        `<div class="psl-vault-card-list"><div class="psl-vault-card-scroll-area">` +
        `<div class="psl-deck-library-table-scroll psl-vault-card-table-scroll" id="table"></div></div></div>` +
        `<div class="psl-deck-builder-surface"><div class="psl-vault-card-scroll-area">` +
        `<section class="psl-active-deck-list" id="list"></section></div></div>`;
      const table = document.getElementById("table") as HTMLElement;
      expect(cascadedValue(table, ["margin", "margin-block"])).toBe("-0.875rem");
      expect(cascadedValue(document.getElementById("list") as HTMLElement, ["margin", "margin-block"])).toBe(
        "-0.25rem -0.125rem"
      );
      // The table's own -6px sides still win across.
      expect(cascadedValue(table, ["margin", "margin-inline"])).toBe("-0.375rem");
    });

    it("draws the deck's ⋯ menu 210px wide in #1b1410 with 32px rows (item 13)", () => {
      render(<ActiveDeckHeader {...headerProps()} />);
      const item = screen.getByRole("button", { name: "Delete deck" });
      expect(cascadedValue(item, "box-sizing")).toBe("border-box");
      expect(cascadedValue(item, ["min-block-size", "min-height"])).toBe("2rem");
      expect(cascadedValue(item, "line-height")).toBe("normal");
      const list = item.parentElement as HTMLElement;
      expect(cascadedValue(list, "box-sizing")).toBe("border-box");
      expect(cascadedValue(list, "width")).toBe("13.125rem");
      expect(cascadedValue(list, "background")).toBe("#1b1410");
    });

    it("puts each card's rarity and set on a normal 16px line, 5px under the card (item 15)", () => {
      document.body.innerHTML = `<div class="psl-vault-card-meta" id="meta"><span>Mythic</span><span>V11 2</span></div>`;
      const meta = document.getElementById("meta") as HTMLElement;
      expect(cascadedValue(meta, "line-height")).toBe("normal");
      expect(cascadedValue(meta, "margin-top")).toBe("0.3125rem");
    });

    // A long rarity · finish line ("Uncommon · Nonfoil" is 164px) must not widen its tile: the tile's one column stays
    // the grid column's width, so the card image does too, and the rarity · finish part ends in an ellipsis while the
    // set number stays whole.
    it("keeps a long rarity · finish line inside its tile, cut with an ellipsis (round 3)", () => {
      document.body.innerHTML =
        `<article class="psl-vault-search-card-tile psl-vault-search-card-tile-actions-visible" id="tile">` +
        `<div class="psl-vault-card-meta" id="meta"><span id="left">Uncommon<span class="psl-vault-card-finish">Nonfoil</span></span>` +
        `<span id="right">TRK 276</span></div></article>`;
      const byId = (id: string) => document.getElementById(id) as HTMLElement;
      expect(cascadedValue(byId("tile"), "grid-template-columns")).toBe("minmax(0, 1fr)");
      expect(cascadedValue(byId("meta"), "min-width")).toBe("0");
      expect(cascadedValue(byId("left"), "min-width")).toBe("0");
      expect(cascadedValue(byId("left"), "overflow")).toBe("hidden");
      expect(cascadedValue(byId("left"), "text-overflow")).toBe("ellipsis");
      expect(cascadedValue(byId("right"), ["flex", "flex-shrink"])).toBe("none");
    });

    // AID-707: a grid tile names its finish only when it isn't the default Nonfoil, so "Uncommon · Nonfoil" stops
    // filling the tile; the title keeps the full rarity · finish.
    it("shows a tile's finish only when it isn't Nonfoil, with the full rarity · finish as its title (AID-707)", () => {
      const card = { ...stack("Mire Lord", "Creature", ["B"], "3", 1).card, imageUris: {}, rarity: "uncommon" };
      const leftPart = (finishLabel: string) => {
        const { container, unmount } = render(
          <VaultSearchCardTile
            card={card}
            finishLabel={finishLabel}
            isSelected={false}
            onSelect={() => undefined}
            onSelectionChange={() => undefined}
            selectionMode={false}
            showActions
          />
        );
        const left = container.querySelector(".psl-vault-card-meta > span") as HTMLElement;
        const shown = [left.textContent, left.querySelector(".psl-vault-card-finish")?.textContent ?? null];
        const result = [...shown, left.getAttribute("title")];
        unmount();
        return result;
      };
      expect(leftPart("Nonfoil")).toEqual(["Uncommon", null, "Uncommon · Nonfoil"]);
      expect(leftPart("Foil")).toEqual(["UncommonFoil", "Foil", "Uncommon · Foil"]);
    });

    it("draws the quantity badge as the mockup's .qty: ×2 in small gold text on the panel color (item 16)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      await searchPaneCards(user, pane("left"), "Lightning");
      const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
      await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
      const badge = tile.querySelector(".psl-deck-card-stack-count") as HTMLElement;
      expect(badge.textContent).toBe("×1");
      expect(cascadedValue(badge, "font-family")).toBe("var(--psl-font-ui)");
      expect(cascadedValue(badge, "font-size")).toBe("0.75rem");
      expect(cascadedValue(badge, "font-weight")).toBe("700");
      expect(cascadedValue(badge, "color")).toBe("var(--accent-gold-hover)");
      expect(cascadedValue(badge, "border")).toBe("1px solid var(--accent-gold)");
      expect(cascadedValue(badge, "background")).toBe("var(--bg-secondary)");
      expect(cascadedValue(badge, "height")).toBe("1.5rem");
      expect(cascadedValue(badge, "min-width")).toBe("1.875rem");
      expect(cascadedValue(badge, "padding")).toBe("0 0.4375rem");
      expect(cascadedValue(badge, "border-radius")).toBe("12px");
      expect(cascadedValue(badge, "box-shadow")).toBe("none");
    });

    it("fits the Vault table in its pane: an unframed wrapper 8px from the edges, short names, 35px headers (items 17, 18, 19)", async () => {
      const user = userEvent.setup();
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        requestUrl(input).pathname.endsWith("/profile/me/vault")
          ? jsonResponse(profileVaultEnvelope({ items: [{ card: profileVaultCardFixture(generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card")[0]!), personalQuantity: 2, seasonFloorQuantity: 0 }] }))
          : vaultRouteFetch()(input, init)
      ) as unknown as typeof fetch;
      renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      await openTile(user, "left", "Vault");
      await user.click(within(pane("left")).getByRole("button", { name: "Table view" }));
      const table = await within(pane("left")).findByRole("table", { name: "Vault cards" });
      const wrapper = table.parentElement as HTMLElement;
      expect(wrapper.className).toBe("psl-deck-library-table-scroll psl-vault-card-table-scroll");
      expect(cascadedValue(wrapper, "margin-inline")).toBe("-0.375rem");
      expect(cascadedValue(wrapper, "border")).toBe("0");
      expect(cascadedValue(wrapper, "border-radius")).toBe("0");
      // The shared wrapper keeps its frame for the deck library's table and the pop-ups' tables.
      expect(declarations(rule(".psl-deck-library-table-scroll"), "border")).toEqual(["1px solid rgba(184, 134, 47, 0.42)"]);

      const header = within(table).getAllByRole("columnheader")[1] as HTMLElement;
      expect(cascadedValue(header, "vertical-align")).toBe("middle");
      expect(cascadedValue(header, "line-height")).toBe("normal");
      const sort = within(header).getByRole("button");
      expect(cascadedValue(sort, ["min-block-size", "min-height"])).toBe("1.5rem");
      expect(cascadedValue(sort, "margin-block")).toBe("-0.1875rem");

      const row = within(table).getAllByRole("row")[1] as HTMLElement;
      const box = within(row).getByRole("checkbox");
      expect(box.parentElement?.tagName).toBe("TD");
      const open = within(row).getByRole("button", { name: /^View details for / });
      expect(open.getAttribute("title")).toBe(open.textContent);
      expect(cascadedValue(open, "max-width")).toBe("8.625rem");
      expect(cascadedValue(open, "text-overflow")).toBe("ellipsis");
      expect(cascadedValue(open, "overflow")).toBe("hidden");
    });

    it("closes a filter menu with Escape from its button or its rows, and puts focus back on the button (item 20)", async () => {
      const user = userEvent.setup();
      await renderPanes(user, "Card search", "Decks");
      const left = pane("left");
      for (const name of ["Colors", "Rarity"]) {
        const trigger = within(left).getByRole("button", { name });
        await user.click(trigger);
        expect(trigger.getAttribute("aria-expanded")).toBe("true");
        await user.keyboard("{Escape}");
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(trigger);

        await user.click(trigger);
        (within(left.querySelector(".psl-filter-dropdown-menu") as HTMLElement).getAllByRole("checkbox")[0] as HTMLElement).focus();
        await user.keyboard("{Escape}");
        expect(left.querySelector(".psl-filter-dropdown-menu")).toBeNull();
        expect(document.activeElement).toBe(trigger);
      }
      // The deck's ⋯ menu closes from ⋯ itself too.
      render(<ActiveDeckHeader {...headerProps()} />);
      const menu = document.querySelector(".psl-active-deck-header .psl-active-deck-menu") as HTMLDetailsElement;
      const summary = menu.querySelector("summary") as HTMLElement;
      await user.click(summary);
      expect(menu.open).toBe(true);
      summary.focus();
      await user.keyboard("{Escape}");
      expect(menu.open).toBe(false);
      expect(document.activeElement).toBe(summary);
    });

    it("names the last price sync with the time in its title, and draws the filter menus' rows 28px tall (AID-699)", () => {
      const collection = {
        priceCurrency: "usd",
        pricesSyncedAt: "2026-12-08T03:00:00Z",
        sets: [
          { cardCount: 290, ownedPrintingCount: 212, set: { code: "trk", id: "set-1", name: "Star Trek" } },
          { cardCount: 120, ownedPrintingCount: 31, set: { code: "trc", id: "set-2", name: "Star Trek Commander" } }
        ],
        unpricedCardCount: 14,
        value: "412.5"
      } as unknown as ProfileDeckCollection;
      render(<CollectionSetsPanel collection={collection} />);
      const sync = screen.getByText("Prices from the last Scryfall sync");
      expect(sync.getAttribute("title")).toBe("Dec 7, 2026, 10:00 PM EST");
      // Frame 3's set rows: one column of names and counts over their bars, on normal 12.5px lines.
      const list = screen.getByRole("list", { name: "Set completion" });
      expect(cascadedValue(list, "grid-template-columns")).toBe("1fr");
      expect(cascadedValue(list, "line-height")).toBe("normal");
      expect(cascadedValue(list, "font-size")).toBe("0.78125rem");

      document.body.innerHTML = `<div class="psl-filter-field"><label class="psl-filter-option" id="row">W</label></div>`;
      expect(cascadedValue(document.getElementById("row") as HTMLElement, ["min-block-size", "min-height"])).toBe("1.75rem");
    });
  });
});

// The Season workspace's Weekly Add answers with these open weeks; the season itself does not load, which leaves
// the strip as it is.
function seasonStripFetch(openWeeks: unknown[]) {
  const routeFetch = vaultRouteFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!requestUrl(input).pathname.endsWith("/season-1/card-pool/weekly-submission")) {
      return routeFetch(input, init);
    }
    return jsonResponse({
      submission: {
        week_number: 1,
        items: [],
        allowance: {
          week_number: 1,
          allowance_cards: 2,
          submitted_cards: 0,
          remaining_cards: 2,
          season_card_cap: 84,
          season_submitted_cards: 0,
          season_remaining_cards: 84,
          eligible: true,
          bye_cards: 0,
          open_weeks: openWeeks,
          locked_weeks: []
        }
      }
    });
  });
}

describe("Season page version drawn as the mockup (#788)", () => {
  it("links back as plain gold text, then a gold Weekly Add with its deadline beside it (items 40, 41)", async () => {
    globalThis.fetch = seasonStripFetch([
      { week_number: 1, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 0 }
    ]) as unknown as typeof fetch;
    renderSeasonVaultRoute();
    const note = await screen.findByText("Open until your next match starts");
    const strip = note.closest(".psl-season-vault-strip") as HTMLElement;
    const back = within(strip).getByRole("link", { name: "Back to season page" });
    expect(back.getAttribute("href")).toBe("/seasons/season-1");
    expect(cascadedValue(back, "color")).toBe("var(--accent-gold-hover)");
    expect(cascadedValue(back, "font-size")).toBe("0.84375rem");
    expect(within(strip).getByRole("button", { name: /Weekly Add/ }).className).toContain("is-primary");
    expect(note.className).toBe("psl-season-vault-weekly-add-deadline");
    expect(cascadedValue(note, "color")).toBe("var(--text-secondary)");
    expect(cascadedValue(note, "font-size")).toBe("0.84375rem");
  });

  it("leaves the deadline out while no week is open (AID-711)", async () => {
    globalThis.fetch = seasonStripFetch([]) as unknown as typeof fetch;
    renderSeasonVaultRoute();
    // The note under the button shows once the Weekly Add status has loaded.
    const shut = await screen.findByText(/^No Weekly Add is open\./);
    const strip = shut.closest(".psl-season-vault-strip") as HTMLElement;
    expect(within(strip).getByRole("link", { name: "Back to season page" })).toBeTruthy();
    expect(within(strip).getByRole("button", { name: /Weekly Add/ }).getAttribute("aria-disabled")).toBe("true");
    expect(strip.querySelector(".psl-season-vault-weekly-add-deadline")).toBeNull();
  });
});

// PR #800's review, round 1: jsdom lays nothing out, so each test pins the rules that size the rows and boxes.
describe("Vault / Deck Builder after the PR review (#788)", () => {
  it("keeps Small deck boxes narrower than Large at 1440 and on a phone, their actions wrapping inside the box (R1)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    const library = await screen.findByRole("region", { name: "Decks" });
    const grid = library.querySelector(".psl-deck-home-grid") as HTMLElement;
    // Large stretches its 148px tracks, four to a half pane at 1440.
    expect(cascadedValue(grid, "grid-template-columns")).toBe(
      "repeat(auto-fill, minmax(min(100%, var(--psl-deck-home-card-min)), 1fr))"
    );

    await user.click(within(library).getByRole("button", { name: "Small density" }));
    expect(grid.className).toContain("psl-deck-home-grid-density-small");
    const actions = within(library).getByRole("article", { name: "Burn deck" }).querySelector(
      ".psl-deck-home-card-actions"
    ) as HTMLElement;
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      // Small's tracks never stretch past their 116px, under Large's 148px least, so a Small box is the narrower one
      // even where both sizes fit the same number of columns (two on a phone).
      expect(cascadedValue(grid, "--psl-deck-home-card-min", [], viewport)).toBe("7.25rem");
      expect(cascadedValue(grid, "grid-template-columns", [], viewport)).toBe(
        "repeat(auto-fill, minmax(min(100%, var(--psl-deck-home-card-min)), var(--psl-deck-home-card-min)))"
      );
      // Five 26px actions don't fit a 116px box, which clips its overflow: they wrap to a second row.
      expect(cascadedValue(actions, "display", [], viewport)).toBe("flex");
      expect(cascadedValue(actions, "flex-wrap", [], viewport)).toBe("wrap");
    }
  });

  it("stacks a Small deck box's count over its Profile, Season or Collection tag, and keeps Large's one row where it fits (R6, AID-719)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    const library = await screen.findByRole("region", { name: "Decks" });
    const sub = within(library).getByRole("article", { name: "Burn deck" }).querySelector(
      ".psl-deck-box-card-sub"
    ) as HTMLElement;
    // The density is remembered per browser, so an earlier test may have left Small on.
    await user.click(within(library).getByRole("button", { name: "Large density" }));
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      expect(cascadedValue(sub, "flex-direction", [], viewport)).toBeUndefined();
      // Without Inter (a font app.css doesn't ship), "38 / 40 cards" and PROFILE can outgrow a 155px box: the tag
      // drops under the count then, instead of being clipped (AID-719).
      expect(cascadedValue(sub, "flex-wrap", [], viewport)).toBe("wrap");
    }

    await user.click(within(library).getByRole("button", { name: "Small density" }));
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      // A 116px box has ~94px for the row: "38 / 40 cards" and the tag can't share it, so the tag goes under the count.
      expect(cascadedValue(sub, "flex-direction", [], viewport)).toBe("column");
      expect(cascadedValue(sub, "align-items", [], viewport)).toBe("flex-start");
    }
  });

  it("wraps the filter rows, results bars and pager only where they don't fit, so a phone's pane holds them (R4)", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await searchPaneCards(user, pane("left"), "Lightning");
    await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    const toolbar = within(pane("right")).getByRole("toolbar", { name: "Deck library toolbar" });
    const deckSearch = toolbar.querySelector(".psl-deck-library-search") as HTMLElement;
    const searchBar = within(pane("left")).getByLabelText("Order source cards").closest(".psl-vault-results-bar") as HTMLElement;
    const pager = within(searchBar).getByRole("navigation", { name: "Vault source pages" });
    const rows = [
      toolbar,
      pane("left").querySelector(".psl-vault-filter-row") as HTMLElement,
      searchBar,
      pane("right").querySelector(".psl-vault-results-bar") as HTMLElement
    ];
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      for (const row of rows) {
        expect(cascadedValue(row, "flex-wrap", [], viewport), `${row.className} at ${viewport.width}px`).toBe("wrap");
      }
    }
    // The search field asks for no more than its least and grows into the rest, so the toolbar breaks only where
    // search, the six color pips and Sort can't share a line: one row at 1440, three on a phone.
    expect(cascadedValue(deckSearch, "flex")).toBe("1 1 150px");
    expect(cascadedValue(deckSearch, ["min-width", "min-inline-size"])).toBe("12rem");
    // The pager's buttons stay on one line at 1440 and wrap on a phone.
    expect(cascadedValue(pager, "flex-wrap")).not.toBe("wrap");
    expect(cascadedValue(pager, "flex-wrap", [], PHONE_VIEWPORT)).toBe("wrap");
  });
});

// What the user asked for when we went through the page together (D-229), where it differs from the mockup too.
describe("Vault / Deck Builder walkthrough fixes (#797)", () => {
  const rule = (selector: string) => cssRules().filter((candidate) => candidate.selector === selector).pop()?.body ?? "";

  it("keeps the search bar's size while filters are picked: the filters after it move", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const search = pane("left").querySelector(".psl-vault-search-field") as HTMLElement;
    expect(cascadedValue(search, ["flex", "flex-grow", "flex-shrink", "flex-basis"])).toBe("0 0 max(15.75rem, 100% - 38rem)");
    // Room for the longest hint, "Search Season Pool", beside the Search button at 1440px.
    expect(cascadedValue(within(search).getByRole("searchbox"), ["padding", "padding-right"])).toBe("5rem");
    expect(cascadedValue(search, "flex-basis", [], PHONE_VIEWPORT)).toBe("100%");
  });

  it("shows a card's selection box on hover, keyboard focus or once picked, and always on a touch screen", () => {
    const opacity = (tileClass: string, states: string[] = [], viewport = DESKTOP_VIEWPORT) => {
      document.body.innerHTML =
        `<article class="psl-vault-search-card-tile psl-vault-search-card-tile-actions-visible ${tileClass}">` +
        `<label class="psl-vault-card-selection-hotspot" id="hotspot"><input type="checkbox" /></label></article>`;
      return cascadedValue(document.getElementById("hotspot") as HTMLElement, "opacity", states, viewport);
    };
    expect(opacity("")).toBe("0");
    // Picking one card doesn't bring every other card's box back.
    expect(opacity("psl-vault-search-card-tile-selection-mode")).toBe("0");
    expect(opacity("", [":hover"])).toBe("1");
    expect(opacity("", [":focus-visible"])).toBe("1");
    expect(opacity("psl-vault-search-card-tile-selected")).toBe("1");
    expect(opacity("", [], PHONE_VIEWPORT)).toBe("1");
  });

  it("draws one focus ring on Sort, Show and the page picker, on the field's own edge, not a second box inside or around it", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const states = [":focus-visible", ":focus-within"];
    const ring = (element: HTMLElement) =>
      [cascadedValue(element, "outline", states), cascadedValue(element, "outline-offset", states)];
    const bar = within(pane("left")).getByLabelText("Order source cards").closest(".psl-vault-results-bar") as HTMLElement;
    const selects = [bar, pane("right")].flatMap((area) => [
      ...area.querySelectorAll<HTMLElement>(".psl-vault-order-select, .psl-vault-page-size-select, .psl-deck-library-sort-control select")
    ]);
    expect(selects).toHaveLength(3);
    for (const select of selects) {
      expect(cascadedValue(select, "outline", states), select.className).toBe("none");
      expect(ring(select.parentElement as HTMLElement), select.className).toEqual(["2px solid var(--focus-ring)", "-1px"]);
    }
    expect(ring(bar.querySelector(".psl-vault-page-select") as HTMLElement)).toEqual(["2px solid var(--focus-ring)", "-1px"]);
  });

  it("draws Large and Small cards at their sizes from before the redesign, so their text can be read", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const area = pane("left").querySelector(".psl-vault-card-scroll-area") as HTMLElement;
    const size = (viewport = DESKTOP_VIEWPORT) =>
      ["--psl-vault-search-card-min", "--psl-vault-search-card-gap"].map((property) => cascadedValue(area, property, [], viewport));
    expect([size(), size(PHONE_VIEWPORT)]).toEqual([["13.5rem", "1rem"], ["13.5rem", "1rem"]]);
    await user.click(within(pane("left")).getByRole("button", { name: "Small density" }));
    expect([size(), size(PHONE_VIEWPORT)]).toEqual([["10.5rem", "0.65rem"], ["10.5rem", "0.65rem"]]);
  });

  it("centers the picked colors' pips in the Colors filter", () => {
    document.body.innerHTML =
      `<span class="psl-filter-field-pips"><span class="psl-mana-token psl-filter-field-pip" id="pip"></span></span>`;
    // The token's own padding pushes the 16px symbol 3px down and right in its 20px box.
    expect(cascadedValue(document.getElementById("pip") as HTMLElement, "padding")).toBe("0");
  });

  it("fills Deck composition's height with the mana curve: the tallest bar reaches the top, the others are sized from it", () => {
    const stack = (manaValue: string, quantity: number) =>
      ({ card: { colors: ["R"], manaValue, name: `Spell ${manaValue}`, typeLine: "Instant" }, quantity }) as unknown as DeckCardStack;
    render(<DeckAnalyticsPanel stacks={[stack("1", 4), stack("2", 2), stack("3", 1)]} />);
    const curve = screen.getByRole("list", { name: "Mana value curve" });
    const bars = [...curve.querySelectorAll<HTMLElement>(".psl-deck-analytics-bar")];
    expect(bars.map((bar) => bar.style.height)).toEqual(["0%", "100%", "50%", "25%", "0%", "0%", "0%", "0%"]);
    // The list takes the whole height under its title, and each bar's percent is of the room above its number: with
    // no cap, so the tallest one isn't cut short while the others keep their size.
    const chart = curve.parentElement as HTMLElement;
    expect(cascadedValue(chart, "display")).toBe("flex");
    expect(cascadedValue(chart, "flex-direction")).toBe("column");
    expect(cascadedValue(curve, "flex")).toBe("1");
    expect(cascadedValue(curve, "min-height")).toBe("4.5rem");
    const column = bars[1]?.parentElement as HTMLElement;
    expect(cascadedValue(column, "display")).toBe("grid");
    expect(cascadedValue(column, "grid-template-rows")).toBe("minmax(0, 1fr) auto");
    expect(cascadedValue(bars[1] as HTMLElement, "align-self")).toBe("end");
    expect(cascadedValue(bars[1] as HTMLElement, "max-height")).toBeUndefined();
    // Each bar has its number of cards on top, in the room the column keeps for the tallest one's; none has no number.
    expect(bars.map((bar) => bar.dataset.count)).toEqual([undefined, "4", "2", "1", undefined, undefined, undefined, undefined]);
    expect(cascadedValue(column, "padding-top")).toBe("1rem");
    expect(cascadedValue(bars[1] as HTMLElement, "position")).toBe("relative");
    const number = rule(".psl-deck-analytics-curve .psl-deck-analytics-bar::before");
    expect(declarations(number, "content")).toEqual(["attr(data-count)"]);
    expect(declarations(number, "bottom")).toEqual(["100%"]);
  });

  it("leaves 16px under the panes and lines the deck library's tabs up with the other pane's", () => {
    document.body.innerHTML =
      `<section class="psl-vault-page" id="page"><div class="psl-deck-home-surface" id="library"></div>` +
      `<div class="psl-deck-builder-surface" id="deck"></div>` +
      `<div class="psl-vault-search-panel psl-vault-pane-rows" id="rows"></div></section>`;
    const byId = (id: string) => document.getElementById(id) as HTMLElement;
    expect(cascadedValue(byId("page"), ["padding", "padding-bottom"])).toBe("1rem");
    expect(cascadedValue(byId("rows"), ["padding", "padding-top"])).toBe("0.75rem 1rem");
    expect(cascadedValue(byId("library"), ["padding", "padding-top"])).toBe("0.75rem");
    // An open deck's cards scroll in the room that is left; a least height pushed them past the pane's bottom.
    expect(cascadedValue(byId("deck"), "min-height")).toBe("0");
  });

  it("sizes Sort, Show and the page picker to their text, so the page controls fit one row at 1440px", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await searchPaneCards(user, pane("left"));
    const bar = (await within(pane("left")).findByLabelText("Order source cards")).closest(".psl-vault-results-bar") as HTMLElement;
    expect(cascadedValue(within(bar).getByLabelText("Order source cards"), "min-width")).toBe("0");
    const widths = [".psl-vault-page-size-select", ".psl-vault-page-select"].map(
      (selector) => (bar.querySelector(selector) as HTMLElement).style.width
    );
    expect(widths).toEqual(["", ""]);
  });

  it("keeps the card table inside a phone's screen, the costs off the names, and every tab in view", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const tablist = within(pane("left")).getByRole("tablist", { name: "Modules" });
    for (const row of [tablist, tablist.parentElement as HTMLElement]) {
      expect(cascadedValue(row, "flex-wrap", [], PHONE_VIEWPORT), row.className).toBe("wrap");
    }
    document.body.innerHTML =
      `<div class="psl-deck-library-table-scroll" id="scroll"><table class="psl-deck-library-table psl-vault-card-table"><tbody><tr>` +
      `<td><img alt="" class="psl-deck-library-table-art psl-vault-card-table-art" id="art" /></td></tr></tbody></table></div>`;
    // The last heading's hidden "Actions" text is positioned, so only a positioned scroller keeps it off the page's width.
    expect(cascadedValue(document.getElementById("scroll") as HTMLElement, "position")).toBe("relative");
    // With Bulma's max-width: 100% a table gives the picture no width of its own.
    expect(browserCascadedValue(document.getElementById("art") as HTMLElement, "max-width")).toBe("none");
  });
});

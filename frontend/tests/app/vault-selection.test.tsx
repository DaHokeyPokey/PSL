import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findStepDialog } from "../confirmStep";

import {
  normalizedAppStyles,
  vaultRouteFetch,
  renderVaultRoute,
  dragEventInit,
  BASE_LIGHTNING_BOLT_CARD,
  AVATAR_AANG_CARD,
  openSourceFromHome,
  findNamedCardTile,
  getNamedCardTile,
  searchPaneCards,
  dragSelectedTileToTarget,
  addSearchCardToVault,
  addSearchCardToDeck,
  addVaultCardToDeck,
  createDeckFromHome,
  workspacePane,
  paneShowing,
  deckCount,
  jsonResponse,
  openDeckFromHome,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  requestUrl,
  resultsCount,
} from "./vault-test-support";

// The saved profile deck Deck 1, whose detail read answers as `detail` says.
function deckOneFetch(detail: () => Promise<Response>) {
  const baseFetch = vaultRouteFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = requestUrl(input).pathname;
    if ((init?.method ?? "GET") === "GET" && path.endsWith("/profile/me/decks")) {
      return jsonResponse(profileDeckListEnvelope([(profileDeckEnvelope() as { deck: unknown }).deck]));
    }
    if ((init?.method ?? "GET") === "GET" && path.endsWith("/profile/me/decks/deck-1")) {
      return detail();
    }
    return baseFetch(input, init);
  });
}

describe("Vault selection and quantities", () => {
  it("shows card selection controls after checking a tile and scopes bulk selection by pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);

    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–100 of 305"))).toBeTruthy();
    });
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();
    expect(normalizedAppStyles).toContain(".psl-vault-card-selection-hotspot:hover");
    expect(normalizedAppStyles).toContain(".psl-vault-search-card-tile-selection-mode .psl-vault-card-selection-hotspot");

    const sourceTile = within(searchPanel).getByRole("article", { name: "Avatar Aang" });
    const sourceCheckbox = within(sourceTile).getByRole("checkbox", { name: "Select Avatar Aang" });
    expect(sourceCheckbox.closest(".psl-vault-card-selection-hotspot")).toBeTruthy();
    await user.click(sourceCheckbox);

    expect((sourceCheckbox as HTMLInputElement).checked).toBe(true);
    expect(within(searchPanel).getByRole("tab", { name: "Vault" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("button", { name: "Card Search" })).toBeNull();
    const sourceSelectAllButton = within(searchPanel).getByRole("button", { name: "Select all source cards" });
    const sourceSelectNoneButton = within(searchPanel).getByRole("button", { name: "Select none source cards" });
    // The selection bar spells its links out (#674).
    expect(sourceSelectAllButton.textContent).toBe("Select all");
    expect(sourceSelectNoneButton.textContent).toBe("Select none");
    expect(sourceSelectAllButton.closest(".psl-vault-selection-bar")).toBeTruthy();
    expect(within(searchPanel).getAllByRole("checkbox", { name: /^Select / })).toHaveLength(100);

    await user.click(sourceSelectAllButton);
    expect(
      within(searchPanel)
        .getAllByRole("checkbox", { name: /^Select / })
        .every((checkbox) => (checkbox as HTMLInputElement).checked)
    ).toBe(true);

    await user.click(sourceSelectNoneButton);
    expect((sourceCheckbox as HTMLInputElement).checked).toBe(false);
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();

    const deckPanel = await createDeckFromHome(user, "Selection Deck");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    const deckLightningTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.click(within(deckLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));

    expect(within(deckPanel).getByRole("button", { name: "Select all deck cards" })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Select none deck cards" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();

    await user.type(screen.getByLabelText("Deck search"), "Serra");
    expect(within(deckPanel).queryByRole("button", { name: "Select all deck cards" })).toBeNull();
  }, 20000);

  it("lets selected Card Search and Vault cards adjust quantity before adding them to a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const rightVaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, rightVaultPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    const deckPanel = await createDeckFromHome(user, "Quantity Deck");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getSearchPanel = () => screen.getByRole("region", { name: "Card search" });
    const getSearchLightningTile = () => getNamedCardTile(getSearchPanel(), BASE_LIGHTNING_BOLT_CARD);
    let searchLightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(searchLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    // A selected tile shows its − / + stepper without hover (#674).
    const searchQuantityBadge = within(searchLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(searchQuantityBadge.textContent).toBe("1");
    await user.unhover(searchLightningTile);
    for (let index = 0; index < 3; index += 1) {
      fireEvent.click(within(getSearchLightningTile()).getByRole("button", { name: "Add one Lightning Bolt" }));
    }
    searchLightningTile = getSearchLightningTile();
    await waitFor(() => {
      expect(within(searchLightningTile).getByLabelText("4 selected Lightning Bolt cards").textContent).toBe("4");
    });

    dragSelectedTileToTarget(searchLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("×4");
    });

    await user.click(within(searchPanel).getByRole("tab", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    await searchPaneCards(user, leftVaultPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getLeftVaultPanel = () => screen.getByRole("region", { name: "Vault" });
    const getVaultLightningTile = () => getNamedCardTile(getLeftVaultPanel(), BASE_LIGHTNING_BOLT_CARD);
    let vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(vaultLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    const vaultQuantityBadge = within(vaultLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(vaultQuantityBadge.textContent).toBe("1");
    await user.unhover(vaultLightningTile);
    for (let index = 0; index < 2; index += 1) {
      fireEvent.click(within(getVaultLightningTile()).getByRole("button", { name: "Add one Lightning Bolt" }));
    }
    vaultLightningTile = getVaultLightningTile();
    await waitFor(() => {
      expect(within(vaultLightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
    });

    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("7 cards in Lightning Bolt stack").textContent).toBe("×7");
    });
  }, 20000);

  it("shows selected Card Search quantity after dropping multiple copies into Vault", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    let lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));

    for (let index = 0; index < 2; index += 1) {
      lightningTile = getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
      await user.hover(lightningTile);
      await waitFor(() => {
        expect(within(lightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
      });
      fireEvent.click(within(lightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    }

    lightningTile = getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await waitFor(() => {
      expect(within(lightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
    });

    dragSelectedTileToTarget(lightningTile, vaultHomeCard);
    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    const vaultLightningTile = await findNamedCardTile(rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
  }, 10000);

  it("removes Vault cards when dragged outside Vault instead of into a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    let vaultLightningTile = await findNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");

    const vaultDrag = dragEventInit();
    fireEvent.dragStart(vaultLightningTile, vaultDrag);
    fireEvent.mouseDown(vaultLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(searchPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(vaultLightningTile, vaultDrag);

    // The drop asks first; on Cancel the card stays where it was (#361).
    const removeDialog = await findStepDialog("Remove card");
    expect(within(removeDialog).getByText("Remove 1 card from your Vault?")).toBeTruthy();
    expect(within(removeDialog).getByRole("button", { name: "Remove card" }).className).toContain("is-danger");
    await user.click(within(removeDialog).getByRole("button", { name: "Cancel" }));
    expect(within(getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();

    fireEvent.dragStart(vaultLightningTile, vaultDrag);
    fireEvent.mouseDown(vaultLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(searchPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(vaultLightningTile, vaultDrag);
    await confirmStep(user, "Remove card");
    expect(await screen.findByText("1 card removed. Save Vault to keep this.")).toBeTruthy();

    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("×2");
    });
  }, 10000);

  // An editable deck's grid tiles get the Vault tiles' selection stepper (AID-669): it picks how many of the stack's
  // copies a drag out removes, from 1 up to the copies in the deck, and never changes the deck's count.
  it("shows a selected deck tile's stepper, up to the stack's copies, and a drag out removes that many", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Stepper Deck");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    await addSearchCardToDeck(user, searchPanel, deckPanel, AVATAR_AANG_CARD);
    const deck = () => screen.getByRole("region", { name: "Stepper Deck" });
    const deckTile = (card: typeof BASE_LIGHTNING_BOLT_CARD) => getNamedCardTile(deck(), card);
    const aang = AVATAR_AANG_CARD.name;
    expect(within(deck()).getByText(deckCount("4 of 60 cards"))).toBeTruthy();

    // A single copy: the stepper shows 1, and + goes no higher; − at 1 lets the card go.
    await user.click(within(deckTile(AVATAR_AANG_CARD)).getByRole("checkbox", { name: `Select ${aang}` }));
    await user.unhover(deckTile(AVATAR_AANG_CARD));
    expect(within(deckTile(AVATAR_AANG_CARD)).getByLabelText(`1 selected ${aang} card`).textContent).toBe("1");
    expect(within(deckTile(AVATAR_AANG_CARD)).getByRole("button", { name: `Delete ${aang}` })).toBeTruthy();
    fireEvent.click(within(deckTile(AVATAR_AANG_CARD)).getByRole("button", { name: `Add one ${aang}` }));
    expect(within(deckTile(AVATAR_AANG_CARD)).getByLabelText(`1 selected ${aang} card`)).toBeTruthy();
    fireEvent.click(within(deckTile(AVATAR_AANG_CARD)).getByRole("button", { name: `Remove one ${aang}` }));
    await waitFor(() => {
      expect((within(deckTile(AVATAR_AANG_CARD)).getByRole("checkbox", { name: `Select ${aang}` }) as HTMLInputElement).checked).toBe(false);
    });
    expect(within(deckTile(AVATAR_AANG_CARD)).queryByRole("button", { name: `Add one ${aang}` })).toBeNull();

    // Three copies: + stops at 3; the deck keeps its count.
    await user.click(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.unhover(deckTile(BASE_LIGHTNING_BOLT_CARD));
    for (let index = 0; index < 3; index += 1) {
      fireEvent.click(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByRole("button", { name: "Add one Lightning Bolt" }));
    }
    await waitFor(() => {
      expect(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
    });
    fireEvent.click(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByRole("button", { name: "Remove one Lightning Bolt" }));
    await waitFor(() => {
      expect(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByLabelText("2 selected Lightning Bolt cards").textContent).toBe("2");
    });
    expect(within(deck()).getByText(deckCount("4 of 60 cards"))).toBeTruthy();

    // The List keeps the selection, and tells screen readers how many of the row's copies are picked (#788); back in
    // Grid the stepper has it.
    const deckCardView = () => within(deck()).getByRole("group", { name: "Deck card view" });
    await user.click(within(deckCardView()).getByRole("button", { name: "List view" }));
    const boltRow = within(within(deck()).getByRole("region", { name: "Deck list" }))
      .getByRole("button", { name: "View details for Lightning Bolt" })
      .closest("li") as HTMLElement;
    expect((within(boltRow).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(true);
    expect(within(boltRow).getByText("2 selected").className).toBe("is-sr-only");
    await user.click(within(deckCardView()).getByRole("button", { name: "Grid view" }));
    expect(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).getByLabelText("2 selected Lightning Bolt cards").textContent).toBe("2");

    // A drag out of the deck removes the 2 selected copies.
    const boltTile = deckTile(BASE_LIGHTNING_BOLT_CARD);
    const deckDrag = dragEventInit();
    fireEvent.dragStart(boltTile, deckDrag);
    fireEvent.mouseDown(boltTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(searchPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(boltTile, deckDrag);
    const removeDialog = await findStepDialog("Remove 2 cards");
    expect(within(removeDialog).getByText("Remove 2 cards from Stepper Deck?")).toBeTruthy();
    await confirmStep(user, "Remove 2 cards");
    expect(await screen.findByText("2 cards removed from Stepper Deck. Save Deck to keep this.")).toBeTruthy();
    await waitFor(() => expect(within(deck()).getByText(deckCount("2 of 60 cards"))).toBeTruthy());
    expect(within(deckTile(BASE_LIGHTNING_BOLT_CARD)).queryByLabelText(/cards in Lightning Bolt stack/)).toBeNull();
  }, 20000);

  it("removes deck cards when dragged outside the deck instead of touching Vault", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    const deckPanel = await createDeckFromHome(user, "Drag Out Deck", "left");
    await addVaultCardToDeck(user, vaultPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 3);

    let deckLightningTile = await findNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(deckLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
    const vaultLightningTile = getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");

    const deckDrag = dragEventInit();
    fireEvent.dragStart(deckLightningTile, deckDrag);
    fireEvent.mouseDown(deckLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(deckLightningTile, deckDrag);

    const removeDialog = await findStepDialog("Remove card");
    expect(within(removeDialog).getByText("Remove 1 card from Drag Out Deck?")).toBeTruthy();
    await user.click(within(removeDialog).getByRole("button", { name: "Cancel" }));
    expect(within(getNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();

    fireEvent.dragStart(deckLightningTile, deckDrag);
    fireEvent.mouseDown(deckLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(deckLightningTile, deckDrag);
    await confirmStep(user, "Remove card");
    expect(await screen.findByText("1 card removed from Drag Out Deck. Save Deck to keep this.")).toBeTruthy();

    await waitFor(() => {
      deckLightningTile = getNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(deckLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("×2");
    });
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
  }, 10000);

  it("drags unselected Card Search cards into Vault and decks as single copies", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    let lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);

    dragSelectedTileToTarget(lightningTile, vaultHomeCard);
    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    let vaultLightningTile = await findNamedCardTile(rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(vaultLightningTile).toBeTruthy();

    // Switched away by its tab, the Vault takes a card dropped on the Vault tab and opens again, as its tile did (#674).
    await user.click(within(rightVaultPanel).getByRole("tab", { name: "Decks" }));
    const vaultTab = within(workspacePane("right")).getByRole("tab", { name: "Vault" });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(lightningTile, vaultTab);
    const reopenedRightVaultPanel = await paneShowing(workspacePane("right"), "Vault");
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("×2");
    });

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    fireEvent.mouseDown(lightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultLightningTile, { clientX: 80, clientY: 80 });
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
    });

    const drag = dragEventInit();
    fireEvent.dragStart(lightningTile, drag);
    expect(drag.dataTransfer.setDragImage).toHaveBeenCalledOnce();
    fireEvent.dragEnd(lightningTile, drag);

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    const deckPanel = await createDeckFromHome(user, "Unselected Drag Deck");

    dragSelectedTileToTarget(lightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    });

    await user.click(within(searchPanel).getByRole("tab", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("×2");
    });
  }, 10000);

  it("clears selected source cards when the search page changes", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);
    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–100 of 305"))).toBeTruthy();
    });

    const avatarTile = within(searchPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    expect(within(searchPanel).getByRole("button", { name: "Select all source cards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).toContain(
      "psl-vault-drop-target"
    );

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText(resultsCount("101–200 of 305"))).toBeTruthy();
    });
    expect(
      within(screen.getByRole("region", { name: "Card search" })).queryByRole("button", {
        name: "Select all source cards"
      })
    ).toBeNull();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).not.toContain(
      "psl-vault-drop-target"
    );
  }, 20000);
});

// The selection bar's Add buttons (#935): a key, a tap or a click adds the selected cards where a drag drops them.
describe("Adding selected cards without a drag (#935)", () => {
  // fe-collection-4: a keyboard adds a Card Search card to the open deck.
  it("adds a Card Search card selected by keyboard to the open deck with Add to <deck>", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck A");
    const saveDeck = () => within(deckPanel).getByRole("button", { name: "Save Deck" }) as HTMLButtonElement;
    expect(saveDeck().disabled).toBe(true);

    await searchPaneCards(user, searchPanel, "Bolt");
    const boltTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }).focus();
    await user.keyboard(" ");
    const selection = within(searchPanel).getByRole("group", { name: "Selection" });
    expect(within(selection).getByText("Add, or drag onto a deck or the Vault tab")).toBeTruthy();
    const ownershipChecks = () =>
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/ownership-check")).length;
    const checksBeforeAdd = ownershipChecks();

    const addButton = within(selection).getByRole("button", { name: /\badd\b.*\bdeck\b/i });
    expect(addButton.textContent).toBe("Add to Deck A");
    addButton.focus();
    await user.keyboard("{Enter}");

    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(saveDeck().disabled).toBe(false);
    // Said in the page's polite status, outside both panes, so a screen reader and a phone's one pane get it.
    const notice = await screen.findByText("Added 1 card to Deck A.");
    expect(notice.closest('[role="status"]')?.getAttribute("aria-live")).toBe("polite");
    expect(workspacePane("left").contains(notice) || workspacePane("right").contains(notice)).toBe(false);
    // As after a drop: the selection clears, and the deck's ownership check runs again.
    expect(within(searchPanel).queryByRole("group", { name: "Selection" })).toBeNull();
    await waitFor(() => expect(ownershipChecks()).toBeGreaterThan(checksBeforeAdd));
  }, 20000);

  it("adds Card Search cards to the Vault with Add to Vault: the other pane's Vault, or else this pane's", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    const saveVault = () => within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement;
    expect(saveVault().disabled).toBe(true);

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    await user.click(
      within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    // Two copies, so the notice counts the copies added, as the deck's and the Vault's counts do.
    fireEvent.click(
      within(getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("button", { name: "Add one Lightning Bolt" })
    );
    const selection = within(searchPanel).getByRole("group", { name: "Selection" });
    // No deck is open, so the Vault's is the only Add.
    expect(within(selection).queryByRole("button", { name: /\badd\b.*\bdeck\b/i })).toBeNull();
    await user.click(within(selection).getByRole("button", { name: "Add to Vault" }));

    await waitFor(() => {
      expect(
        within(getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("2 cards in Lightning Bolt stack")
      ).toBeTruthy();
    });
    expect((await screen.findByText("Added 2 cards to the Vault.")).closest('[role="status"]')).toBeTruthy();
    expect(saveVault().disabled).toBe(false);
    expect(within(searchPanel).queryByRole("group", { name: "Selection" })).toBeNull();
    expect(workspacePane("left").getAttribute("aria-label")).toBe("Card search");

    // With the Vault closed, the Vault opens in this pane, as a card dropped on its Vault tab does.
    await user.click(within(vaultPanel).getByRole("tab", { name: "Decks" }));
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    await user.click(
      within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    await user.click(
      within(within(searchPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Vault" })
    );
    const leftVaultPanel = await paneShowing(workspacePane("left"), "Vault");
    await waitFor(() => {
      expect(
        within(getNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("3 cards in Lightning Bolt stack")
      ).toBeTruthy();
    });
    expect(await screen.findByText("Added 1 card to the Vault.")).toBeTruthy();
  }, 20000);

  it("adds selected Vault cards to the open deck with Add to <deck>, and says how before a deck opens", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    await user.click(
      within(await findNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    const selection = () => within(vaultPanel).getByRole("group", { name: "Selection" });
    expect(within(selection()).getByText("Open a deck to add, or drag onto one")).toBeTruthy();
    expect(within(selection()).queryByRole("button", { name: /^Add to / })).toBeNull();

    const deckPanel = await createDeckFromHome(user, "Keyboard Deck", "left");
    expect(within(selection()).getByText("Add, or drag onto a deck")).toBeTruthy();
    // Only Card Search adds to the Vault.
    expect(within(selection()).queryByRole("button", { name: "Add to Vault" })).toBeNull();
    await user.click(within(selection()).getByRole("button", { name: "Add to Keyboard Deck" }));

    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
    expect((within(deckPanel).getByRole("button", { name: "Save Deck" }) as HTMLButtonElement).disabled).toBe(false);
    // A deck takes a copy; the Vault keeps its cards.
    expect(
      within(getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("3 cards in Lightning Bolt stack")
    ).toBeTruthy();
    expect(within(vaultPanel).queryByRole("group", { name: "Selection" })).toBeNull();
  }, 20000);

  // Under 1050px one pane shows at a time (phones at 390px), so the deck is never on screen beside the cards.
  it("adds a card tapped in the source pane to the deck in the hidden pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    const paneSwitcher = await screen.findByRole("group", { name: "Workspace panes" });
    const tap = (target: Element) => user.pointer({ keys: "[TouchA]", target });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await tap(within(paneSwitcher).getByRole("button", { name: "Right home workspace" }));
    const deckPanel = await createDeckFromHome(user, "Phone Deck");
    await tap(within(paneSwitcher).getByRole("button", { name: "Card search workspace" }));
    expect(workspacePane("right").className).not.toContain("psl-vault-mobile-pane-active");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    await tap(
      within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    await tap(
      within(within(searchPanel).getByRole("group", { name: "Selection" })).getByRole("button", {
        name: "Add to Phone Deck"
      })
    );

    await tap(within(paneSwitcher).getByRole("button", { name: "Decks workspace" }));
    expect(workspacePane("right").className).toContain("psl-vault-mobile-pane-active");
    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect((within(deckPanel).getByRole("button", { name: "Save Deck" }) as HTMLButtonElement).disabled).toBe(false);

    // The bar fits a 390px pane: its controls wrap onto more lines, and a long deck name ends in an ellipsis.
    expect(normalizedAppStyles).toContain(".psl-vault-selection-bar {\n  flex-wrap: wrap;");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-selection-add {\n  max-width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}"
    );
  }, 20000);

  // A deck opened from the library shows before its cards load. A drop waits for them, but a phone hides the deck, so
  // an Add refuses until they have, in the page toast, and keeps the selection and its copies.
  it("refuses Add while the open deck's cards load, with the deck pane hidden, then adds them once, once loaded", async () => {
    let answerDetail: () => void = () => undefined;
    globalThis.fetch = deckOneFetch(
      () =>
        new Promise<Response>((resolve) => {
          answerDetail = () => resolve(jsonResponse(profileDeckDetailEnvelope({ name: "Deck 1" })));
        })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    const paneSwitcher = await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(await within(deckPanel).findByText("Loading deck.")).toBeTruthy();
    await user.click(within(paneSwitcher).getByRole("button", { name: "Card search workspace" }));
    expect(workspacePane("right").className).not.toContain("psl-vault-mobile-pane-active");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    await user.click(
      within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    fireEvent.click(
      within(getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("button", { name: "Add one Lightning Bolt" })
    );
    const addToDeck = () =>
      within(within(searchPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Deck 1" });
    await user.click(addToDeck());

    const refusal = await screen.findByText("Deck 1 is still loading. Try again in a moment.");
    expect(refusal.closest('[role="status"]')).toBeTruthy();
    expect(workspacePane("left").contains(refusal) || workspacePane("right").contains(refusal)).toBe(false);
    expect(screen.queryByText(/^Added /)).toBeNull();
    expect(
      within(getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("2 selected Lightning Bolt cards")
    ).toBeTruthy();

    await act(async () => answerDetail());
    expect(await within(deckPanel).findByText("Empty deck")).toBeTruthy();
    await user.click(addToDeck());
    expect(await screen.findByText("Added 2 cards to Deck 1.")).toBeTruthy();
    // One insertion: the refused Add queued nothing for the load to add.
    expect(
      within(await findNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD)).getByLabelText("2 cards in Lightning Bolt stack")
    ).toBeTruthy();
  }, 20000);

  it("refuses Add to a deck whose cards failed to load with the deck's own error, and asks for it again as a drop does", async () => {
    let detailReads = 0;
    globalThis.fetch = deckOneFetch(async () => {
      detailReads += 1;
      return detailReads === 1
        ? jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 })
        : jsonResponse(profileDeckDetailEnvelope({ name: "Deck 1" }));
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(deckPanel.querySelector(".notification.is-warning")).toBeTruthy());
    const loadError = deckPanel.querySelector(".notification.is-warning")?.textContent ?? "";
    expect(loadError).not.toBe("");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    await user.click(
      within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    const addToDeck = () =>
      within(within(searchPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Deck 1" });
    await user.click(addToDeck());

    // The page toast, outside both panes, says what the deck pane says.
    const pageToastText = () =>
      screen
        .getAllByRole("status")
        .find((status) => !workspacePane("left").contains(status) && !workspacePane("right").contains(status))
        ?.textContent;
    await waitFor(() => expect(pageToastText()).toBe(loadError));
    expect(screen.queryByText(/^Added /)).toBeNull();
    expect(within(searchPanel).getByRole("group", { name: "Selection" })).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    // The refused Add asked for the deck again, so the next one finds it loaded and adds the card once.
    await waitFor(() => expect(detailReads).toBe(2));
    expect(await within(deckPanel).findByText("Empty deck")).toBeTruthy();
    await user.click(addToDeck());
    expect(await screen.findByText("Added 1 card to Deck 1.")).toBeTruthy();
    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
  }, 20000);

  // A profile deck may be named Vault: its Add then says "deck:", so it and Add to Vault keep their own names (R3).
  it("names Add to a deck called Vault apart from Add to Vault, and each adds only to its own place", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Vault");
    const selectBolt = async () => {
      await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
      await user.click(
        within(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD)).getByRole("checkbox", {
          name: "Select Lightning Bolt"
        })
      );
      return within(searchPanel).getByRole("group", { name: "Selection" });
    };

    let selection = await selectBolt();
    const deckButton = within(selection).getByRole("button", { name: "Add to deck: Vault" });
    expect(deckButton.textContent).toBe("Add to deck: Vault");
    expect(within(selection).getAllByRole("button", { name: "Add to Vault" })).toHaveLength(1);
    await user.click(deckButton);
    expect(await screen.findByText("Added 1 card to deck: Vault.")).toBeTruthy();
    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    selection = await selectBolt();
    await user.click(within(selection).getByRole("button", { name: "Add to Vault" }));
    expect(await screen.findByText("Added 1 card to the Vault.")).toBeTruthy();
    // The Vault opens in the Card Search pane with the one copy Add to Vault gave it, and the deck keeps its one.
    const vaultPanel = await paneShowing(workspacePane("left"), "Vault");
    const vaultBolt = await findNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultBolt).queryByLabelText("2 cards in Lightning Bolt stack")).toBeNull();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(deckPanel).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
  }, 20000);
});

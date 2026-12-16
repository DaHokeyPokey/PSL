import { describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { confirmStep, findStepDialog } from "../confirmStep";
import {
  normalizedAppStyles,
  jsonResponse,
  searchCardFixture,
  vaultRouteFetch,
  requestUrl,
  renderVaultRoute,
  dragEventInit,
  BASE_LIGHTNING_BOLT_CARD,
  PROMO_LIGHTNING_BOLT_CARD,
  ORNITHOPTER_CARD,
  SERRA_ANGEL_CARD,
  COUNTERSPELL_CARD,
  AVATAR_AANG_CARD,
  openSourceFromHome,
  paneContent,
  submitPaneSearch,
  findNamedCardTile,
  getNamedCardTile,
  searchPaneCards,
  dragSelectedTileToTarget,
  addSearchCardToVault,
  addSearchCardToDeck,
  addVaultCardToDeck,
  createDeckFromHome,

} from "./vault-test-support";

describe("Vault drag and drop", () => {
  it("supports the colorless mana filter in Card Search, Vault, and active deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, ORNITHOPTER_CARD);
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(screen.getByRole("button", { name: "Right home" }));
    const deckPanel = await createDeckFromHome(user, "Colorless Deck");
    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    await addVaultCardToDeck(user, leftVaultPanel, deckPanel, ORNITHOPTER_CARD);
    await addVaultCardToDeck(user, leftVaultPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(within(leftVaultPanel).getByRole("button", { name: "Card Search" }));
    const refreshedSearchPanel = screen.getByRole("region", { name: "Card Search" });
    await searchPaneCards(user, refreshedSearchPanel);
    await user.click(within(paneContent(refreshedSearchPanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(refreshedSearchPanel)).getByRole("checkbox", { name: "C" }));
    await submitPaneSearch(user, refreshedSearchPanel);
    expect(await within(refreshedSearchPanel).findByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(refreshedSearchPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(within(refreshedSearchPanel).getByRole("button", { name: "Vault" }));
    const refreshedVaultPanel = screen.getByRole("region", { name: "Vault" });
    await searchPaneCards(user, refreshedVaultPanel);
    await user.click(within(paneContent(refreshedVaultPanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(refreshedVaultPanel)).getByRole("checkbox", { name: "C" }));
    await submitPaneSearch(user, refreshedVaultPanel);
    expect(await within(refreshedVaultPanel).findByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(refreshedVaultPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    await user.click(screen.getByRole("checkbox", { name: "C" }));
    expect(within(deckPanel).getByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
  }, 20000);

  it("drags all selected distinct source cards into a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await searchPaneCards(user, searchPanel);
    const selectedTiles = within(searchPanel).getAllByRole("article").slice(0, 4);
    for (const tile of selectedTiles) {
      await user.click(within(tile).getByRole("checkbox"));
    }

    dragSelectedTileToTarget(selectedTiles[0] as HTMLElement, deckPanel);

    await waitFor(() => {
      expect(within(deckPanel).getByText("4 total cards")).toBeTruthy();
    });
  }, 10000);

  it("drops only the dragged selected card when related faces share printing details", async () => {
    const airNomad = {
      ...searchCardFixture({
        colors: ["U"],
        collectorNumber: "1",
        id: "aang-shared-printing",
        manaCost: "{1}{U}",
        manaValue: "2",
        name: "Aang, Air Nomad",
        rarity: "rare",
        setCode: "tla",
        setName: "Avatar: The Last Airbender",
        typeLine: "Creature - Avatar"
      }),
      image_uris: { normal: "https://cards.example.test/aang-air-nomad-shared.jpg" }
    };
    const airbendingMaster = {
      ...searchCardFixture({
        colors: ["U"],
        collectorNumber: "1",
        id: "aang-shared-printing",
        manaCost: "{1}{U}",
        manaValue: "2",
        name: "Aang, Airbending Master",
        rarity: "rare",
        setCode: "tla",
        setName: "Avatar: The Last Airbender",
        typeLine: "Creature - Avatar"
      }),
      image_uris: { normal: "https://cards.example.test/aang-airbending-master-shared.jpg" }
    };
    const duplicateIdCards = [airNomad, airbendingMaster];
    const airNomadTarget = { imageSrcIncludes: "aang-air-nomad-shared", name: "Aang, Air Nomad", query: "Aang" };
    const airbendingMasterTarget = { imageSrcIncludes: "aang-airbending-master-shared", name: "Aang, Airbending Master", query: "Aang" };
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fallbackFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/cards/search")) {
        return jsonResponse({
          items: duplicateIdCards,
          pagination: { limit: 25, offset: 0, has_more: false, total_count: duplicateIdCards.length }
        });
      }

      return fallbackFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await searchPaneCards(user, searchPanel, "Aang");
    const airNomadTile = getNamedCardTile(searchPanel, airNomadTarget);
    const airbendingMasterTile = getNamedCardTile(searchPanel, airbendingMasterTarget);

    await user.click(within(airNomadTile).getByRole("checkbox", { name: `Select ${airNomadTarget.name}` }));
    await user.click(within(airbendingMasterTile).getByRole("checkbox", { name: `Select ${airbendingMasterTarget.name}` }));
    expect((within(airNomadTile).getByRole("checkbox", { name: `Select ${airNomadTarget.name}` }) as HTMLInputElement).checked).toBe(true);
    expect((within(airbendingMasterTile).getByRole("checkbox", { name: `Select ${airbendingMasterTarget.name}` }) as HTMLInputElement).checked).toBe(true);

    dragSelectedTileToTarget(airNomadTile, deckPanel);

    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: airNomadTarget.name })).toBeTruthy();
    });
    expect(within(deckPanel).getByText("1 total card")).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: airNomadTarget.name }).getAttribute("src")).toContain("aang-air-nomad-shared");
    expect(within(deckPanel).queryByRole("article", { name: airbendingMasterTarget.name })).toBeNull();
    expect(consoleErrorSpy).not.toHaveBeenCalledWith(expect.stringContaining("Encountered two children with the same key"), expect.anything());
  }, 10000);

  it("keeps the drag preview image mounted through the first drag frame", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, AVATAR_AANG_CARD.query ?? "");
    const avatarTile = await findNamedCardTile(searchPanel, AVATAR_AANG_CARD);
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
      fillRect: vi.fn(),
      strokeRect: vi.fn()
    } as unknown as CanvasRenderingContext2D);
    vi.useFakeTimers();
    const drag = dragEventInit();
    const dragStartEvent = createEvent.dragStart(avatarTile, drag);
    Object.defineProperty(dragStartEvent, "clientX", { value: 120 });
    Object.defineProperty(dragStartEvent, "clientY", { value: 160 });
    fireEvent(avatarTile, dragStartEvent);
    const [dragPreview] = drag.dataTransfer.setDragImage.mock.calls[0];
    expect(dragPreview).toBeInstanceOf(HTMLCanvasElement);
    expect(drawImage).toHaveBeenCalledOnce();
    expect((dragPreview as HTMLElement).style.left).toBe("84px");
    expect((dragPreview as HTMLElement).style.top).toBe("109px");
    expect((dragPreview as HTMLElement).style.opacity).toBe("");
    expect((dragPreview as HTMLElement).style.zIndex).not.toBe("-1");

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(document.body.contains(dragPreview as HTMLElement)).toBe(true);
  }, 10000);

  it("adds selected Card Search cards to Vault and decks, and Vault cards to decks through drag and drop targets", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);
    await waitFor(() => {
      expect(screen.getByText("1-100 out of 305 cards")).toBeTruthy();
    });

    const avatarTile = within(searchPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    expect(vaultHomeCard.className).toContain("psl-vault-drop-target");

    const searchToVaultDrag = dragEventInit();
    fireEvent.dragStart(avatarTile, searchToVaultDrag);
    expect(searchToVaultDrag.dataTransfer.setDragImage).toHaveBeenCalledOnce();
    const [dragPreview] = searchToVaultDrag.dataTransfer.setDragImage.mock.calls[0];
    expect(dragPreview).toBeInstanceOf(HTMLCanvasElement);
    expect((dragPreview as HTMLElement).className).toBe("psl-vault-drag-preview-card");
    fireEvent.dragEnter(vaultHomeCard, searchToVaultDrag);
    fireEvent.dragOver(vaultHomeCard, searchToVaultDrag);
    fireEvent.drop(vaultHomeCard, searchToVaultDrag);
    fireEvent.dragEnd(avatarTile, searchToVaultDrag);

    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    await waitFor(() => {
      expect(within(rightVaultPanel).getByRole("article", { name: AVATAR_AANG_CARD.name })).toBeTruthy();
    });
    expect((within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }) as HTMLInputElement).checked).toBe(false);


    await user.click(screen.getByRole("button", { name: "Right home" }));
    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    const vaultAvatarTile = within(leftVaultPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(vaultAvatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    const deckOnePanel = await createDeckFromHome(user, "Deck 1");
    expect(deckOnePanel.className).toContain("psl-deck-drop-target");
    await addVaultCardToDeck(user, leftVaultPanel, deckOnePanel, AVATAR_AANG_CARD);

    await user.click(within(leftVaultPanel).getByRole("button", { name: "Card Search" }));
    const leftSearchPanel = screen.getByRole("region", { name: "Card Search" });
    await addSearchCardToDeck(user, leftSearchPanel, deckOnePanel, COUNTERSPELL_CARD);

    expect(within(deckOnePanel).getByRole("article", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(deckOnePanel.textContent).toContain("Deck 1");
    expect(deckOnePanel.textContent).toContain("2 cards");
    expect(within(deckOnePanel).getByText("2 total cards")).toBeTruthy();
  }, 10000);

  it("stacks duplicate deck cards by card name in the deck workspace", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    expect(within(deckPanel).getAllByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toHaveLength(1);
    expect(within(deckPanel).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();

    await searchPaneCards(user, searchPanel, PROMO_LIGHTNING_BOLT_CARD.query);
    await waitFor(() => {
      expect(within(searchPanel).getAllByRole("article", { name: PROMO_LIGHTNING_BOLT_CARD.name })).toHaveLength(2);
    });

    await addSearchCardToDeck(user, searchPanel, deckPanel, PROMO_LIGHTNING_BOLT_CARD);

    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("5 cards in Lightning Bolt stack").textContent).toBe("x5");
    });
    expect(within(deckPanel).getAllByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toHaveLength(1);
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();
  }, 20000);

  it("deletes all selected deck stacks from the active deck workspace", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    const lightningBoltTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    const serraAngelTile = within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name });
    await user.click(within(lightningBoltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(serraAngelTile).getByRole("checkbox", { name: "Select Serra Angel" }));

    await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    const confirmDialog = screen.getByRole("dialog", { name: "Delete selected deck cards" });
    expect(within(confirmDialog).getByText("Delete 2 selected cards from Deck 1?")).toBeTruthy();
    expect(within(confirmDialog).getByRole("button", { name: "Delete 2 cards" }).className).toContain("is-danger");
    expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" })).toBeTruthy();

    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete selected deck cards" })).toBeNull();
    expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    const confirmedDialog = screen.getByRole("dialog", { name: "Delete selected deck cards" });
    await user.click(within(confirmedDialog).getByRole("button", { name: "Delete 2 cards" }));

    await waitFor(() => {
      expect(within(deckPanel).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
      expect(within(deckPanel).queryByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeNull();
    });
    expect(screen.getByRole("status").textContent).toBe("2 cards removed from Deck 1. Save Deck to keep this.");
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByRole("button", { name: "Delete selected deck cards" })).toBeNull();
  }, 10000);

  it("shows tile delete actions for selected Vault and deck cards", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    // The quantity badge sits off the card's bottom-right corner (mockup #674, #683), never over the card's name;
    // its hover buttons stack above it, inside the card's edge.
    expect(normalizedAppStyles).toContain(
      ".psl-vault-card-quantity-controls {\n  position: absolute;\n  z-index: 5;\n  right: -6px;\n  bottom: -8px;\n"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-vault-card-quantity-controls > .psl-vault-card-quantity-button:first-child {\n  bottom: calc(100% + 0.3rem);\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-vault-card-quantity-controls > .psl-vault-card-quantity-button:last-child {\n  bottom: calc(100% + 2.5rem);\n}"
    );
    expect(normalizedAppStyles).toContain("pointer-events: none;");
    expect(normalizedAppStyles).not.toContain(".psl-vault-search-card-tile:focus-within .psl-vault-card-quantity-button,");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-search-card-frame > .psl-deck-card-stack-count {\n  position: absolute;\n  z-index: 5;\n  right: -6px;\n  bottom: -8px;\n}"
    );
    expect(normalizedAppStyles).not.toContain("top: 1.25rem;\n  left: 50%;");
    expect(normalizedAppStyles).not.toContain("top: 0.48rem;");
    expect(normalizedAppStyles).toContain(".psl-vault-card-delete-button");

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToVault(user, searchPanel, vaultPanel, SERRA_ANGEL_CARD);
    const getVaultPanel = () => screen.getByRole("region", { name: "Vault" });
    let vaultLightningTile = await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(within(vaultLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();

    await user.click(within(vaultLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    vaultLightningTile = within(getVaultPanel()).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
    await user.hover(vaultLightningTile);
    const deleteVaultLightningButton = within(vaultLightningTile).getByRole("button", {
      name: "Delete Lightning Bolt"
    });
    expect(deleteVaultLightningButton.querySelector(".psl-vault-delete-symbol .ms-x")).toBeTruthy();
    fireEvent.click(deleteVaultLightningButton);
    expect(within(await findStepDialog("Delete card")).getByText("Remove Lightning Bolt from your Vault?")).toBeTruthy();
    await confirmStep(user, "Delete card");
    expect(await screen.findByText("1 card removed. Save Vault to keep this.")).toBeTruthy();
    await waitFor(() => {
      expect(within(getVaultPanel()).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    });
    expect(within(getVaultPanel()).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.click(within(vaultPanel).getByRole("button", { name: "Decks" }));
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
    const getDeckPanel = () => screen.getByRole("region", { name: "Deck 1" });
    let deckLightningTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(within(deckLightningTile).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    expect(within(deckLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();

    await user.click(within(deckLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    deckLightningTile = within(getDeckPanel()).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.unhover(deckLightningTile);
    expect(within(deckLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
    await user.hover(deckLightningTile);
    const deleteDeckLightningButton = within(deckLightningTile).getByRole("button", {
      name: "Delete Lightning Bolt"
    });
    expect(deleteDeckLightningButton.querySelector(".psl-vault-delete-symbol .ms-x")).toBeTruthy();
    fireEvent.click(deleteDeckLightningButton);
    expect(within(await findStepDialog("Delete card")).getByText("Remove Lightning Bolt from Deck 1?")).toBeTruthy();
    await confirmStep(user, "Delete card");
    expect(await screen.findByText("4 cards removed from Deck 1. Save Deck to keep this.")).toBeTruthy();
    await waitFor(() => {
      expect(within(getDeckPanel()).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    });
    expect(within(getDeckPanel()).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByText("1 out of 1 card")).toBeTruthy();
    expect(within(deckPanel).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
  }, 20000);
});

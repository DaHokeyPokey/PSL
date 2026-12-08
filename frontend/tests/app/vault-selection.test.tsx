import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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

} from "./vault-test-support";

describe("Vault selection and quantities", () => {
  it("shows card selection controls after checking a tile and scopes bulk selection by pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);

    await waitFor(() => {
      expect(screen.getByText("1-100 out of 305 cards")).toBeTruthy();
    });
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();
    expect(normalizedAppStyles).toContain(".psl-vault-card-selection-hotspot:hover");
    expect(normalizedAppStyles).toContain(".psl-vault-search-card-tile-selection-mode .psl-vault-card-selection-hotspot");

    const sourceTile = within(searchPanel).getByRole("article", { name: "Avatar Aang" });
    const sourceCheckbox = within(sourceTile).getByRole("checkbox", { name: "Select Avatar Aang" });
    expect(sourceCheckbox.closest(".psl-vault-card-selection-hotspot")).toBeTruthy();
    await user.click(sourceCheckbox);

    expect((sourceCheckbox as HTMLInputElement).checked).toBe(true);
    expect(within(searchPanel).getByRole("button", { name: "Vault" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("button", { name: "Card Search" })).toBeNull();
    const sourceSelectAllButton = within(searchPanel).getByRole("button", { name: "Select all source cards" });
    const sourceSelectNoneButton = within(searchPanel).getByRole("button", { name: "Select none source cards" });
    expect(sourceSelectAllButton.textContent).toContain("All");
    expect(sourceSelectAllButton.textContent).not.toContain("Select all");
    expect(sourceSelectNoneButton.textContent).toContain("None");
    expect(sourceSelectNoneButton.textContent).not.toContain("Select none");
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
    await user.click(screen.getByRole("button", { name: "Right home" }));
    const deckPanel = await createDeckFromHome(user, "Quantity Deck");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getSearchPanel = () => screen.getByRole("region", { name: "Card Search" });
    const getSearchLightningTile = () => getNamedCardTile(getSearchPanel(), BASE_LIGHTNING_BOLT_CARD);
    let searchLightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(searchLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    const searchQuantityBadge = within(searchLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(searchQuantityBadge.textContent).toBe("x1");
    await user.unhover(searchLightningTile);
    expect(within(searchLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await waitFor(() => {
      expect(within(searchLightningTile).getByLabelText("4 selected Lightning Bolt cards").textContent).toBe("x4");
    });
    await user.unhover(searchLightningTile);
    expect(within(searchLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();

    dragSelectedTileToTarget(searchLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    });

    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    await searchPaneCards(user, leftVaultPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getLeftVaultPanel = () => screen.getByRole("region", { name: "Vault" });
    const getVaultLightningTile = () => getNamedCardTile(getLeftVaultPanel(), BASE_LIGHTNING_BOLT_CARD);
    let vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(vaultLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    const vaultQuantityBadge = within(vaultLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(vaultQuantityBadge.textContent).toBe("x1");
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    await user.hover(vaultLightningTile);
    await waitFor(() => {
      expect(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    await user.hover(vaultLightningTile);
    await waitFor(() => {
      expect(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    await waitFor(() => {
      expect(within(vaultLightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("x3");
    });
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();

    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("7 cards in Lightning Bolt stack").textContent).toBe("x7");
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
      expect(within(lightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("x3");
    });

    dragSelectedTileToTarget(lightningTile, vaultHomeCard);
    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    const vaultLightningTile = await findNamedCardTile(rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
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
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");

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
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });
  }, 10000);

  it("removes deck cards when dragged outside the deck instead of touching Vault", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    await user.click(screen.getByRole("button", { name: "Left home" }));
    const deckPanel = await createDeckFromHome(user, "Drag Out Deck", "left");
    await addVaultCardToDeck(user, vaultPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 3);

    let deckLightningTile = await findNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(deckLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
    const vaultLightningTile = getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");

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
      expect(within(deckLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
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

    await user.click(screen.getByRole("button", { name: "Right home" }));
    const reopenedVaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(lightningTile, reopenedVaultHomeCard);
    const reopenedRightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    fireEvent.mouseDown(lightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultLightningTile, { clientX: 80, clientY: 80 });
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
    });

    const drag = dragEventInit();
    fireEvent.dragStart(lightningTile, drag);
    expect(drag.dataTransfer.setDragImage).toHaveBeenCalledOnce();
    fireEvent.dragEnd(lightningTile, drag);

    await user.click(screen.getByRole("button", { name: "Right home" }));
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    const deckPanel = await createDeckFromHome(user, "Unselected Drag Deck");

    dragSelectedTileToTarget(lightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    });

    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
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
      expect(screen.getByText("1-100 out of 305 cards")).toBeTruthy();
    });

    const avatarTile = within(searchPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    expect(within(searchPanel).getByRole("button", { name: "Select all source cards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).toContain(
      "psl-vault-drop-target"
    );

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText("101-200 out of 305 cards")).toBeTruthy();
    });
    expect(
      within(screen.getByRole("region", { name: "Card Search" })).queryByRole("button", {
        name: "Select all source cards"
      })
    ).toBeNull();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).not.toContain(
      "psl-vault-drop-target"
    );
  }, 20000);
});

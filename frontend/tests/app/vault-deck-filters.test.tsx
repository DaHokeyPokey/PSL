import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  vaultRouteFetch,
  renderVaultRoute,
  BASE_LIGHTNING_BOLT_CARD,
  SERRA_ANGEL_CARD,
  COUNTERSPELL_CARD,
  openDeckFromHome,
  openSourceFromHome,
  addSearchCardToDeck,
  createDeckFromHome,
  resultsCount
} from "./vault-test-support";

describe("Active deck filters", () => {
  it("filters the active deck cards independently from the source pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
    const deckPageSizeSelect = screen.getByLabelText("Deck cards per page") as HTMLSelectElement;
    const deckPageSelect = screen.getByLabelText("Deck page") as HTMLSelectElement;
    const deckOrderSelect = screen.getByLabelText("Order deck cards") as HTMLSelectElement;
    const deckCardNames = () =>
      within(deckPanel)
        .getAllByRole("img")
        .map((image) => image.getAttribute("alt"));

    expect(deckPageSizeSelect.value).toBe("100");
    expect(deckPageSelect.value).toBe("1");
    expect(deckOrderSelect.value).toBe("collector_number_asc");
    expect(screen.getByRole("navigation", { name: "Deck pages" })).toBeTruthy();
    expect(deckPanel.querySelector(".psl-deck-card-scroll-area")).toBeTruthy();
    expect(within(deckPanel).getByText(resultsCount("2 cards · 2 copies"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "First deck page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next deck page" })).toHaveProperty("disabled", true);
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();

    await user.selectOptions(deckOrderSelect, "mana_desc");
    expect(deckCardNames()).toEqual(["Serra Angel", "Lightning Bolt"]);

    await user.type(screen.getByLabelText("Deck search"), "Serra");
    expect(within(deckPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckPanel).getByText(resultsCount("1 card · 1 copy"))).toBeTruthy();

    await user.clear(screen.getByLabelText("Deck search"));
    await user.click(screen.getByRole("button", { name: "Deck colors" }));
    await user.click(screen.getByRole("checkbox", { name: "R" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear all deck filters" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckPanel).getByText(resultsCount("2 cards · 2 copies"))).toBeTruthy();
  }, 10000);

  it("adapts right-side deck filter choices to the active deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    let deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const deckTwoPanel = await createDeckFromHome(user, "Deck 2");
    await addSearchCardToDeck(user, searchPanel, deckTwoPanel, COUNTERSPELL_CARD);

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Deck set" }));
    expect(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Dominaria United (DMU)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Modern Horizons 2 (MH2)" })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck colors" }));
    expect(screen.getByRole("checkbox", { name: "R" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "U" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    deckPanel = await openDeckFromHome(user, "Deck 2");
    await waitFor(() => {
      expect(within(deckPanel).getByRole("img", { name: "Counterspell" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Deck colors" }));
    expect(screen.getByRole("checkbox", { name: "U" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "R" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
  }, 10000);
});

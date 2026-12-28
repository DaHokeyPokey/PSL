import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import * as deckDrafts from "../../src/features/decks/deckDrafts";
import * as analytics from "../../src/features/vault/deckAnalytics";
import * as builderState from "../../src/features/vault/vaultDeckBuilderState";
import * as presentation from "../../src/features/vault/VaultCardPresentation";
import {
  BASE_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  SERRA_ANGEL_CARD,
  addSearchCardToDeck,
  createDeckFromHome,
  jsonResponse,
  openPaneModule,
  openSourceFromHome,
  ownershipCheckDraft,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  resultsCount,
  submitPaneSearch,
  vaultRouteFetch
} from "./vault-test-support";

// The page's own calls, each doing its real work, so a test can tell which ran (#551).
vi.mock("../../src/features/vault/VaultCardPresentation", async (importOriginal) => {
  const actual = await importOriginal<typeof presentation>();
  return {
    ...actual,
    cardMatchesVaultFilters: vi.fn(actual.cardMatchesVaultFilters),
    facetDeckCards: vi.fn(actual.facetDeckCards),
    groupSetFilterItems: vi.fn(actual.groupSetFilterItems),
    orderDeckCardStacks: vi.fn(actual.orderDeckCardStacks),
    orderVaultCards: vi.fn(actual.orderVaultCards),
    setsForCards: vi.fn(actual.setsForCards),
    vaultCardTotalsLabel: vi.fn(actual.vaultCardTotalsLabel)
  };
});
vi.mock("../../src/features/vault/vaultDeckBuilderState", async (importOriginal) => {
  const actual = await importOriginal<typeof builderState>();
  return {
    ...actual,
    deckCardsMatch: vi.fn(actual.deckCardsMatch),
    profileVaultDraftIsDirty: vi.fn(actual.profileVaultDraftIsDirty)
  };
});
vi.mock("../../src/features/vault/deckAnalytics", async (importOriginal) => {
  const actual = await importOriginal<typeof analytics>();
  return { ...actual, deckAnalytics: vi.fn(actual.deckAnalytics) };
});
vi.mock("../../src/features/decks/deckDrafts", async (importOriginal) => {
  const actual = await importOriginal<typeof deckDrafts>();
  return { ...actual, ownershipCheckCardsFromDraft: vi.fn(actual.ownershipCheckCardsFromDraft) };
});

const work = {
  deckCharts: vi.mocked(analytics.deckAnalytics),
  deckUnsaved: vi.mocked(builderState.deckCardsMatch),
  facets: vi.mocked(presentation.facetDeckCards),
  filter: vi.mocked(presentation.cardMatchesVaultFilters),
  ownershipKey: vi.mocked(deckDrafts.ownershipCheckCardsFromDraft),
  setGroups: vi.mocked(presentation.groupSetFilterItems),
  setNames: vi.mocked(presentation.setsForCards),
  sortDeck: vi.mocked(presentation.orderDeckCardStacks),
  sortVault: vi.mocked(presentation.orderVaultCards),
  vaultTotals: vi.mocked(presentation.vaultCardTotalsLabel),
  vaultUnsaved: vi.mocked(builderState.profileVaultDraftIsDirty)
};

function clearWork() {
  Object.values(work).forEach((spy) => spy.mockClear());
}

// The calls that ran, by name, leaving out those given an empty list.
function workDone(): Record<string, number> {
  return Object.fromEntries(
    Object.entries(work)
      .map(([name, spy]): [string, number] => [
        name,
        (spy.mock.calls as unknown[][]).filter(([input]) => !Array.isArray(input) || input.length > 0).length
      ])
      .filter(([, calls]) => calls > 0)
  );
}

// A Vault of two cards.
function vaultFetch() {
  const routeFetch = vaultRouteFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    requestUrl(input).pathname.endsWith("/profile/me/vault")
      ? jsonResponse(
          profileVaultEnvelope({
            items: [PROFILE_VAULT_LIGHTNING_BOLT_CARD, PROFILE_VAULT_SERRA_ANGEL_CARD].map((card) => ({
              card,
              personalQuantity: 1,
              seasonFloorQuantity: 0
            }))
          })
        )
      : routeFetch(input, init)
  );
}

describe("Vault filtering and sorting", () => {
  beforeEach(() => {
    globalThis.fetch = vaultFetch() as unknown as typeof fetch;
  });

  it("filters and sorts the Vault again only when its filters or order change", async () => {
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("img", { name: "Lightning Bolt" });
    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New deck$/i }));

    clearWork();
    await user.type(screen.getByLabelText("Deck name"), "Burn");
    expect(workDone()).toEqual({});
    await user.keyboard("{Escape}");

    clearWork();
    await user.selectOptions(screen.getByLabelText("Order source cards"), "mana_desc");
    expect(work.sortVault).toHaveBeenCalled();
    expect(work.filter).not.toHaveBeenCalled();

    clearWork();
    // Typed text filters once Search submits it.
    await user.type(within(vaultPanel).getByLabelText("Card search", { selector: "input" }), "Serra");
    expect(workDone()).toEqual({});
    await submitPaneSearch(user, vaultPanel);
    await waitFor(() => expect(within(vaultPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull());
    expect(within(vaultPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();
    // Once for each of the Vault's cards.
    expect(work.filter).toHaveBeenCalledTimes(2);
    expect(within(vaultPanel).getByText(resultsCount("1 printing · 1 copy"))).toBeTruthy();
  }, 10000);

  it("updates the Vault's totals, set options and unsaved changes when its cards change", async () => {
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("img", { name: "Lightning Bolt" });
    const setOptions = () =>
      within(vaultPanel)
        .getAllByRole("checkbox", { name: /\([A-Z0-9]+\)$/ })
        .map((option) => option.closest("label")?.textContent);
    await user.click(within(vaultPanel).getByRole("button", { name: "Set" }));
    expect(setOptions()).toEqual(["Dominaria United (DMU)", "Magic 2010 (M10)"]);
    await user.click(within(vaultPanel).getByRole("button", { name: "Set" }));
    expect(within(vaultPanel).getByText(resultsCount("2 printings · 2 copies"))).toBeTruthy();
    expect(within(vaultPanel).queryByText("Unsaved changes")).toBeNull();

    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    await user.click(screen.getByRole("button", { name: "Delete card" }));

    expect(within(vaultPanel).getByText(resultsCount("1 printing · 1 copy"))).toBeTruthy();
    expect(within(vaultPanel).getByText("Unsaved changes")).toBeTruthy();
    await user.click(within(vaultPanel).getByRole("button", { name: "Set" }));
    expect(setOptions()).toEqual(["Dominaria United (DMU)"]);
  }, 10000);

  it("filters and sorts a deck's cards again only when the cards, filters or order change", async () => {
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    // The server's ownership answer for both cards redraws the deck's cards, so it lands first.
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/ownership-check"))
          .map(([, init]) => ownershipCheckDraft(init).size)
      ).toContain(2)
    );
    await act(async () => {});

    // Card Search's own text, which the deck and the Vault never read.
    clearWork();
    await user.type(within(searchPanel).getByLabelText("Card search", { selector: "input" }), "Counter");
    expect(workDone()).toEqual({});

    await user.type(screen.getByLabelText("Deck search"), "S");
    expect(work.filter).toHaveBeenCalledTimes(2);
    expect(work.facets).toHaveBeenCalled();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();

    clearWork();
    await user.selectOptions(screen.getByLabelText("Order deck cards"), "mana_desc");
    expect(work.sortDeck).toHaveBeenCalled();
    expect(work.filter).not.toHaveBeenCalled();
  }, 10000);
});

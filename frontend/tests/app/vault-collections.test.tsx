import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { confirmStep, findStepDialog } from "../confirmStep";
import {
  BASE_SEARCH_CARDS,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  type SearchCardFixture,
  cardSearchResponse,
  dragSelectedTileToTarget,
  jsonResponse,
  normalizedAppStyles,
  openDeckFromHome,
  openPaneModule,
  openSourceFromHome,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileVaultCardFixture,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  setCompletionRow,
  setSearchResponse,
  verifiedUserResponse
} from "./vault-test-support";

// Collections (#283): a deck whose cards are the player's Vault cards from the sets picked when it was made.

const PROFILE_VAULT_ORNITHOPTER_CARD = profileVaultCardFixture(BASE_SEARCH_CARDS[4] as SearchCardFixture);

// Bolt and Ornithopter are Magic 2010 cards; Serra Angel is from Dominaria United, outside the Collection.
const VAULT_ITEMS = [
  { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 1 },
  { card: PROFILE_VAULT_ORNITHOPTER_CARD, finish: "foil" as const, personalQuantity: 1, seasonFloorQuantity: 0 },
  { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 2, seasonFloorQuantity: 0 }
];

const M10 = {
  id: "set-m10",
  code: "m10",
  name: "Magic 2010",
  released_at: null,
  icon_svg_uri: null,
  group_code: "m10",
  group_name: "Magic 2010"
};
const PROMOS = { ...M10, id: "set-slp", code: "slp", name: "Secret Lair Promo", group_code: "slp", group_name: "Secret Lair Promo" };

function collectionSummary(cardCount: number) {
  return {
    id: "collection-1",
    name: "Core Set",
    minimum_legal_card_count: null,
    is_collection: true,
    card_count: cardCount,
    position: 0,
    created_at: "2026-12-09T12:00:00Z",
    updated_at: "2026-12-09T12:00:00Z"
  };
}

// The Collection after 0, 1 and 2 Vault saves: the first removes Lightning Bolt (3 copies, $6.00), the second
// Ornithopter ($1.25).
const COLLECTION_AFTER_SAVES = [
  { cardCount: 4, owned: 2, value: "7.25" },
  { cardCount: 1, owned: 1, value: "1.25" },
  { cardCount: 0, owned: 0, value: "0.00" }
];

function collectionDetail({ cardCount, owned, value }: { cardCount: number; owned: number; value: string }) {
  return {
    deck: {
      ...collectionSummary(cardCount),
      has_ownership_warnings: false,
      version: "collection-version",
      groups: [],
      collection: {
        sets: [
          { set: M10, owned_printing_count: owned, card_count: 249 },
          // Scryfall has no card count for this set.
          { set: PROMOS, owned_printing_count: 0, card_count: null }
        ],
        price_currency: "usd",
        value,
        unpriced_card_count: 1,
        // 10:00 PM on Dec 7 in New York.
        prices_synced_at: "2026-12-08T03:00:00Z"
      }
    }
  };
}

// The Collection is listed from the start, or only once the test creates it. Each Vault save removes the next
// Magic 2010 card (COLLECTION_AFTER_SAVES).
function collectionFetch({ exists = true }: { exists?: boolean } = {}) {
  let vaultSaves = 0;
  let isListed = exists;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/profile/me/vault") && method === "PUT") {
      vaultSaves += 1;
      return jsonResponse(
        profileVaultEnvelope({ items: VAULT_ITEMS.slice(vaultSaves), version: `vault-v${vaultSaves + 1}` })
      );
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse(profileVaultEnvelope({ items: VAULT_ITEMS.slice(vaultSaves) }));
    }
    const collection = COLLECTION_AFTER_SAVES[vaultSaves]!;
    if (url.pathname.endsWith("/profile/me/decks") && method === "POST") {
      isListed = true;
      return jsonResponse({ deck: collectionSummary(4) }, { status: 201 });
    }
    if (url.pathname.endsWith("/profile/me/decks")) {
      return jsonResponse(
        profileDeckListEnvelope([
          ...(isListed ? [collectionSummary(collection.cardCount)] : []),
          (profileDeckEnvelope({ deckId: "deck-1", name: "Burn", position: 1 }) as { deck: unknown }).deck
        ])
      );
    }
    if (url.pathname.endsWith("/profile/me/decks/collection-1")) {
      return jsonResponse(collectionDetail(collection));
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
      return jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-1", name: "Burn" }));
    }
    if (url.pathname.endsWith("/cards/sets/search")) {
      return setSearchResponse(url);
    }
    if (url.pathname.endsWith("/cards/search")) {
      return cardSearchResponse(url);
    }
    return verifiedUserResponse();
  });
}

async function openCollection(user: ReturnType<typeof userEvent.setup>) {
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  await user.click(await within(library).findByRole("button", { name: /^Core Set.*cards/ }));
  const panel = screen.getByRole("region", { name: "Core Set" });
  await within(panel).findByText(setCompletionRow("Magic 2010: 2 / 249"));
  return panel;
}

describe("Collections (#283)", () => {
  it("creates a Collection from the sets picked in a dropdown, and Save waits for a set (#604)", async () => {
    const fetchMock = collectionFetch({ exists: false });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");

    await user.click(await screen.findByRole("button", { name: /^New (season )?deck$/i }));
    await user.type(screen.getByLabelText("Deck name"), "Core Set");
    expect(screen.queryByRole("group", { name: "Collection sets" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Deck size"), "Collection");
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    // jsdom applies no CSS, so read the app.css rule: the dialog stays within the window and scrolls inside, so no
    // content can push Save and Cancel off-screen.
    const dialog = screen.getByRole("dialog", { name: "Create Deck" });
    expect(dialog.classList.contains("psl-vault-modal")).toBe(true);
    const modalDeclarations = [...normalizedAppStyles.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selectors = ""]) => selectors.split(",").some((selector) => selector.trim() === ".psl-vault-modal"))
      .map(([, , declarations = ""]) => declarations)
      .join("");
    expect(modalDeclarations).toContain("max-height: calc(100dvh - 2rem);");
    expect(modalDeclarations).toContain("overflow-y: auto;");

    // The sets sit in a closed dropdown, like the Vault Set filter, not a list at full length.
    const picker = screen.getByRole("group", { name: "Collection sets" });
    const setsDropdown = within(picker).getByRole("button", { name: "Sets" });
    expect(setsDropdown.getAttribute("aria-expanded")).toBe("false");
    expect(setsDropdown.textContent).toBe("None");
    expect(within(picker).queryByRole("searchbox", { name: "Search Collection sets" })).toBeNull();
    expect(within(picker).queryByRole("checkbox")).toBeNull();
    expect(within(picker).getByText("0 sets picked")).toBeTruthy();

    // Opened, it holds the Vault Set filter's list and search: a set and a set inside a group.
    await user.click(setsDropdown);
    expect(setsDropdown.getAttribute("aria-expanded")).toBe("true");
    await user.type(within(picker).getByRole("searchbox", { name: "Search Collection sets" }), "magic");
    expect(within(picker).queryByRole("checkbox", { name: "Dominaria United (DMU)" })).toBeNull();
    await user.click(within(picker).getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(save.disabled).toBe(false);
    await user.click(within(picker).getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(save.disabled).toBe(true);
    await user.click(within(picker).getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    await user.clear(within(picker).getByRole("searchbox", { name: "Search Collection sets" }));
    await user.click(within(picker).getByRole("button", { name: "Expand Edge of Eternities sets" }));
    await user.click(within(picker).getByRole("checkbox", { name: "Edge of Eternities: Stellar Sights (EOS)" }));
    expect(within(picker).getByText("2 sets picked")).toBeTruthy();
    expect(setsDropdown.textContent).toBe("2");

    await user.click(save);
    expect(within(await findStepDialog("Create deck")).getByText("Create Collection Core Set?")).toBeTruthy();
    await confirmStep(user, "Create deck");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks",
        expect.objectContaining({
          body: JSON.stringify({ is_collection: true, name: "Core Set", set_ids: ["set-m10", "set-eos"] }),
          method: "POST"
        })
      );
    });
    // The new Collection opens with its Vault cards and sets.
    const panel = screen.getByRole("region", { name: "Core Set" });
    expect(await within(panel).findByText(setCompletionRow("Magic 2010: 2 / 249"))).toBeTruthy();
    expect(within(panel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  });

  it("shows its sets' Vault cards, X out of Y per set and the value, and offers no way to edit them", async () => {
    globalThis.fetch = collectionFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    const library = await screen.findByRole("region", { name: "Decks" });

    // N cards, with no size target; no cover to choose.
    const tile = await within(library).findByRole("button", { name: /^Core Set.*cards/ });
    expect(tile.querySelector(".psl-deck-box-card-count")?.textContent).toBe("4 cards");
    expect(within(library).queryByRole("button", { name: "Change cover of Core Set" })).toBeNull();
    expect(within(library).getByRole("button", { name: "Change cover of Burn" })).toBeTruthy();
    await user.click(within(within(library).getByRole("group", { name: "Deck library view" })).getByRole("button", { name: "Table view" }));
    const row = within(library).getByRole("button", { name: "Open Core Set" }).closest("tr") as HTMLTableRowElement;
    const cells = within(row).getAllByRole("cell");
    expect([cells[4]?.textContent, cells[5]?.textContent]).toEqual(["4", "Collection"]);
    await user.click(within(within(library).getByRole("group", { name: "Deck library view" })).getByRole("button", { name: "Grid view" }));

    const panel = await openCollection(user);
    expect(within(panel).getByText(setCompletionRow("Secret Lair Promo: 0 cards"))).toBeTruthy();
    expect(within(panel).getByText("Value $7.25")).toBeTruthy();
    expect(within(panel).getByText("1 card has no price")).toBeTruthy();
    // The mockup's line, with the sync's time as its title (AID-699).
    expect(within(panel).getByText("Prices from the last Scryfall sync").getAttribute("title")).toBe("Dec 7, 2026, 10:00 PM EST");
    expect(within(panel).queryByText("Deck composition")).toBeNull();
    expect(within(panel).getByRole("list", { name: "Deck status" }).textContent).toBe("4 cards");
    for (const name of ["Save Deck", "Discard Deck", "Change cover"]) {
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    }
    expect(within(panel).getByRole("button", { name: "Export" })).toBeTruthy();

    // Every Vault card from its sets, personal and season-held copies; none from other sets.
    const bolt = within(panel).getByRole("article", { name: "Lightning Bolt" });
    expect(within(bolt).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
    const ornithopter = within(panel).getByRole("article", { name: "Ornithopter" });
    expect(within(ornithopter).getByText("Foil")).toBeTruthy();
    expect(within(panel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    // The card list keeps its search.
    await user.type(within(panel).getByRole("searchbox", { name: "Deck search" }), "Ornithopter");
    await waitFor(() => expect(within(panel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull());
    await user.clear(within(panel).getByRole("searchbox", { name: "Deck search" }));

    // No selecting, removing or dragging its cards.
    await user.hover(within(panel).getByRole("article", { name: "Lightning Bolt" }));
    expect(within(panel).queryByRole("checkbox", { name: "Select Lightning Bolt" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
    // Nor the deck tiles' selection stepper (AID-669).
    expect(within(panel).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    expect(within(panel).queryByLabelText(/selected Lightning Bolt card/)).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "List view" }));
    const list = within(panel).getByRole("region", { name: "Deck list" });
    expect(within(list).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(list).queryByRole("checkbox")).toBeNull();
    expect(within(list).queryByRole("button", { name: /^Delete / })).toBeNull();

    // A Vault card dropped on it adds nothing and stays in the Vault.
    const vaultPanel = await openSourceFromHome(user, "Vault", "left");
    const serra = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serra).getByRole("checkbox", { name: "Select Serra Angel" }));
    dragSelectedTileToTarget(serra, panel);
    expect(
      await within(panel).findByText("Core Set is a Collection: its cards come from your Vault, so add them there.")
    ).toBeTruthy();
    expect(within(panel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
  }, 20000);

  // The selection bar's Add button refuses what a drop refuses (#935), in the page's toast, so a phone showing only the
  // Vault pane shows it too, and the selection stays for another try.
  it("refuses a Vault card's Add to a Collection with the drop's message, in the page toast, keeping the selection", async () => {
    globalThis.fetch = collectionFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const panel = await openCollection(user);
    const vaultPanel = await openSourceFromHome(user, "Vault", "left");
    const serra = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serra).getByRole("checkbox", { name: "Select Serra Angel" }));

    await user.click(
      within(within(vaultPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Core Set" })
    );

    const refusal = await screen.findByText(
      "Core Set is a Collection: its cards come from your Vault, so add them there."
    );
    expect(refusal.closest('[role="status"]')).toBeTruthy();
    expect(panel.contains(refusal)).toBe(false);
    expect(vaultPanel.contains(refusal)).toBe(false);
    expect(within(panel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (within(vaultPanel).getByRole("checkbox", { name: "Select Serra Angel" }) as HTMLInputElement).checked
    ).toBe(true);
    expect(within(vaultPanel).getByRole("group", { name: "Selection" })).toBeTruthy();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(true);
  }, 20000);

  it("follows a saved Vault change at once, and not an unsaved one", async () => {
    const fetchMock = collectionFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const panel = await openCollection(user);
    const vaultPanel = await openSourceFromHome(user, "Vault", "left");

    const vaultBolt = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(vaultBolt).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.hover(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" }));
    fireEvent.click(within(vaultPanel).getByRole("button", { name: "Delete Lightning Bolt" }));
    await confirmStep(user, "Delete card");
    // Unsaved: the Collection still shows the saved Vault.
    expect(within(panel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    expect(await within(panel).findByText(setCompletionRow("Magic 2010: 1 / 249"))).toBeTruthy();
    expect(within(panel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(panel).getByRole("article", { name: "Ornithopter" })).toBeTruthy();
    expect(within(panel).getByText("Value $1.25")).toBeTruthy();
    expect(within(panel).getByRole("list", { name: "Deck status" }).textContent).toBe("1 card");
  }, 20000);

  it("reads a Collection again when it opens after a Vault save made while another deck was open", async () => {
    globalThis.fetch = collectionFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openCollection(user);
    const vaultPanel = await openSourceFromHome(user, "Vault", "left");

    // Burn is open, with an unsaved card, while the Vault save lands.
    const burn = await openDeckFromHome(user, "Burn");
    const serra = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serra).getByRole("checkbox", { name: "Select Serra Angel" }));
    dragSelectedTileToTarget(serra, burn);
    expect(await within(burn).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
    await deleteVaultCardAndSave(user, vaultPanel, "Lightning Bolt");

    // Its tile now reads "1 card".
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Core Set.*1 card/ }));
    const collection = screen.getByRole("region", { name: "Core Set" });
    expect(await within(collection).findByText(setCompletionRow("Magic 2010: 1 / 249"))).toBeTruthy();
    expect(within(collection).getByText("Value $1.25")).toBeTruthy();

    // Burn's draft is untouched.
    const reopenedBurn = await openDeckFromHome(user, "Burn");
    expect(await within(reopenedBurn).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect((within(reopenedBurn).getByRole("button", { name: "Save Deck" }) as HTMLButtonElement).disabled).toBe(false);
  }, 20000);

  it("waits for the Vault before calling a Collection empty, and retries a failed Vault read", async () => {
    const collectionServer = collectionFetch();
    let answerFirstVaultRead: ((response: Response) => void) | undefined;
    let vaultReads = 0;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && requestUrl(input).pathname.endsWith("/profile/me/vault")) {
        vaultReads += 1;
        if (vaultReads === 1) {
          return new Promise<Response>((resolve) => {
            answerFirstVaultRead = resolve;
          });
        }
      }
      return collectionServer(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const panel = await openCollection(user);

    expect(within(panel).getByText("Loading Vault.")).toBeTruthy();
    expect(within(panel).queryByText("No Vault cards from these sets")).toBeNull();

    answerFirstVaultRead?.(jsonResponse({}, { status: 500 }));
    expect(await within(panel).findByText("The request could not be completed. Please try again.")).toBeTruthy();
    expect(within(panel).queryByText("No Vault cards from these sets")).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(panel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  }, 20000);

  it("keeps the latest Vault save's counts when an earlier save's deck list answers last", async () => {
    const collectionServer = collectionFetch();
    // Deck list and Collection reads after each Vault save, held until the test answers them.
    const held: Array<{ save: number; path: string; answer: () => void }> = [];
    let save = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await collectionServer(input, init);
      const path = requestUrl(input).pathname;
      if (save > 0 && (init?.method ?? "GET") === "GET" && /\/profile\/me\/decks(\/collection-1)?$/.test(path)) {
        const heldSave = save;
        return new Promise<Response>((resolve) => held.push({ save: heldSave, path, answer: () => resolve(response) }));
      }
      return response;
    }) as unknown as typeof fetch;
    const answer = (heldSave: number, isDeckList: boolean) =>
      held.find((read) => read.save === heldSave && read.path.endsWith("/decks") === isDeckList)!.answer();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const panel = await openCollection(user);
    const vaultPanel = await openSourceFromHome(user, "Vault", "left");

    save = 1;
    await deleteVaultCardAndSave(user, vaultPanel, "Lightning Bolt");
    save = 2;
    await deleteVaultCardAndSave(user, vaultPanel, "Ornithopter");
    await waitFor(() => expect(held).toHaveLength(4));

    // The second save's reads answer first; the first save's deck list answers last.
    answer(2, true);
    answer(2, false);
    expect(await within(panel).findByText(setCompletionRow("Magic 2010: 0 / 249"))).toBeTruthy();
    answer(1, false);
    answer(1, true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(within(panel).getByRole("list", { name: "Deck status" }).textContent).toBe("0 cards");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const tile = await screen.findByRole("button", { name: /^Core Set.*cards/ });
    expect(tile.querySelector(".psl-deck-box-card-count")?.textContent).toBe("0 cards");
  }, 20000);
});

// Deletes a Vault card through its tile and saves the Vault.
async function deleteVaultCardAndSave(user: ReturnType<typeof userEvent.setup>, vaultPanel: HTMLElement, name: string) {
  const tile = await within(vaultPanel).findByRole("article", { name });
  await user.click(within(tile).getByRole("checkbox", { name: `Select ${name}` }));
  await user.hover(within(vaultPanel).getByRole("article", { name }));
  fireEvent.click(within(vaultPanel).getByRole("button", { name: `Delete ${name}` }));
  await confirmStep(user, "Delete card");
  await user.click(screen.getByRole("button", { name: "Save Vault" }));
  await confirmStep(user, "Save Vault");
}

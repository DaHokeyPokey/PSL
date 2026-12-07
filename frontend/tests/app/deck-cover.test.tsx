import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { confirmStep, findStepDialog } from "../confirmStep";
import {
  cardSearchResponse,
  jsonResponse,
  openDeckFromHome,
  openPaneModule,
  ownershipCheckBody,
  profileDeckDetailEnvelope,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  setSearchResponse,
  verifiedUserResponse
} from "./vault-test-support";

const DECK_CARDS = [
  ["card-zap", "Zap", "1"],
  ["card-burst", "Burst Lightning", "2"]
] as const;

function cardJson(id: string) {
  const [, name, collectorNumber] = DECK_CARDS.find(([cardId]) => cardId === id)!;
  return {
    id,
    name,
    set: { id: "set-fdn", code: "fdn", name: "Foundations", released_at: null },
    collector_number: collectorNumber,
    rarity: "rare",
    mana_cost: "{R}",
    cmc: "1",
    type_line: "Instant",
    oracle_text: null,
    image_uris: {
      art_crop: `https://cards.example.test/${id}-art.jpg`,
      normal: `https://cards.example.test/${id}.jpg`
    }
  };
}

// The server's deck Burn: Zap is its top key card, so the default cover (#467). A refused card is not in the
// deck any more, as when another window saved it without that card; the first failed card loads answer 503.
function coverFetch(
  initialCover: string | null,
  { failedCardLoads = 0, refusedCard = null }: { failedCardLoads?: number; refusedCard?: string | null } = {}
) {
  let cover = initialCover;
  const coverFields = () => ({
    cover_card_printing_id: cover,
    key_cards: [cardJson("card-zap")],
    representative_card: cardJson(cover ?? "card-zap")
  });
  const summary = () => ({
    id: "deck-burn",
    name: "Burn",
    minimum_legal_card_count: 60,
    card_count: DECK_CARDS.length,
    position: 0,
    created_at: "2026-06-01T12:00:00Z",
    updated_at: "2026-06-01T12:00:00Z",
    ...coverFields()
  });
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/ownership-check")) {
      return jsonResponse(ownershipCheckBody([]));
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse(profileVaultEnvelope());
    }
    if (url.pathname.endsWith("/cards/sets/search")) {
      return setSearchResponse(url);
    }
    if (url.pathname.endsWith("/cards/search")) {
      return cardSearchResponse(url);
    }
    if (url.pathname.endsWith("/profile/me/decks") && method === "GET") {
      return jsonResponse({ decks: [summary()] });
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-burn") && method === "PATCH") {
      const chosen = (JSON.parse(String(init?.body)) as { cover_card_printing_id: string | null }).cover_card_printing_id;
      if (chosen !== null && chosen === refusedCard) {
        return jsonResponse(
          { error: { code: "cover_card_not_in_deck", message: "That card is not in this deck." } },
          { status: 422 }
        );
      }
      cover = chosen;
      return jsonResponse({ deck: summary() });
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-burn")) {
      if (failedCardLoads > 0) {
        failedCardLoads -= 1;
        return jsonResponse({}, { status: 503 });
      }
      const detail = profileDeckDetailEnvelope({
        cards: DECK_CARDS.map(([cardId, name, collectorNumber]) => ({
          cardId,
          collectorNumber,
          manaCost: "{R}",
          manaValue: "1",
          name,
          rarity: "rare",
          selectedCardId: `selected-${cardId}`,
          setCode: "FDN",
          setName: "Foundations",
          typeLine: "Instant"
        })),
        deckId: "deck-burn",
        name: "Burn"
      }) as { deck: Record<string, unknown> };
      return jsonResponse({ deck: { ...detail.deck, ...coverFields() } });
    }
    return verifiedUserResponse();
  });
}

function coverRequests(fetchMock: ReturnType<typeof coverFetch>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([input, init]) => `${requestUrl(input).pathname} ${String(init?.body)}`);
}

async function openDeckLibrary(fetchMock: ReturnType<typeof coverFetch>) {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  await within(library).findByRole("button", { name: /^Burn.*cards/ });
  return { library, user };
}

function boxArt(library: HTMLElement): string | null | undefined {
  return within(library)
    .getByRole("article", { name: "Burn deck" })
    .querySelector(".psl-deck-box-card-art")
    ?.getAttribute("src");
}

describe("Choosing a deck cover (#467)", () => {
  it("changes a deck's cover from its deck box through the gallery and the confirm step", async () => {
    const fetchMock = coverFetch(null);
    const { library, user } = await openDeckLibrary(fetchMock);
    // The default cover: the top key card's art crop.
    expect(boxArt(library)).toBe("https://cards.example.test/card-zap-art.jpg");

    await user.click(within(library).getByRole("button", { name: "Change cover of Burn" }));
    const gallery = screen.getByRole("dialog", { name: "Change cover" });
    await user.click(await within(gallery).findByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" }));

    const step = await findStepDialog("Change cover");
    expect(within(step).getByText("Use Burst Lightning as the cover of Burn?")).toBeTruthy();
    await confirmStep(user, "Change cover");

    expect(await screen.findByText("Deck cover updated.")).toBeTruthy();
    expect(coverRequests(fetchMock)).toEqual([
      '/api/v1/profile/me/decks/deck-burn {"cover_card_printing_id":"card-burst"}'
    ]);
    expect(screen.queryByRole("dialog", { name: "Change cover" })).toBeNull();
    expect(boxArt(library)).toBe("https://cards.example.test/card-burst-art.jpg");
  });

  it("goes back to the default cover from the open deck's header", async () => {
    const fetchMock = coverFetch("card-burst");
    const { user } = await openDeckLibrary(fetchMock);
    const deckPanel = await openDeckFromHome(user, "Burn");

    await user.click(within(deckPanel).getByRole("button", { name: "Change cover" }));
    const gallery = screen.getByRole("dialog", { name: "Change cover" });
    await waitFor(() =>
      expect(
        within(gallery).getByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" }).getAttribute("aria-pressed")
      ).toBe("true")
    );
    await user.click(within(gallery).getByRole("button", { name: "Use default" }));

    expect(within(await findStepDialog("Change cover")).getByText("Use the default cover for Burn?")).toBeTruthy();
    await confirmStep(user, "Change cover");

    expect(await screen.findByText("Deck cover updated.")).toBeTruthy();
    expect(coverRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-burn {"cover_card_printing_id":null}']);
    expect(screen.queryByRole("dialog", { name: "Change cover" })).toBeNull();
  });

  it("sends Use default while no chosen cover shows, so a chosen card that left the deck is cleared", async () => {
    // The server shows no chosen cover once its card leaves the deck, yet keeps it for a re-add (AID-430).
    const fetchMock = coverFetch(null);
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Change cover of Burn" }));
    const gallery = screen.getByRole("dialog", { name: "Change cover" });
    await within(gallery).findByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" });
    await user.click(within(gallery).getByRole("button", { name: "Use default" }));
    await confirmStep(user, "Change cover");

    expect(await screen.findByText("Deck cover updated.")).toBeTruthy();
    expect(coverRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-burn {"cover_card_printing_id":null}']);
  });

  it("moves focus into the gallery, then the confirm step, and back to where each opened (#361)", async () => {
    const fetchMock = coverFetch(null);
    const { library, user } = await openDeckLibrary(fetchMock);
    const opener = within(library).getByRole("button", { name: "Change cover of Burn" });
    opener.focus();

    await user.keyboard("{Enter}");
    const gallery = screen.getByRole("dialog", { name: "Change cover" });
    expect(gallery.contains(document.activeElement)).toBe(true);
    const burst = await within(gallery).findByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" });
    burst.focus();
    await user.keyboard("{Enter}");

    // The confirm step on top takes focus; Escape there gives it back to the card in the gallery.
    const step = await findStepDialog("Change cover");
    expect(step.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(burst));

    await user.keyboard("{Enter}");
    await confirmStep(user, "Change cover");
    expect(await screen.findByText("Deck cover updated.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Change cover" })).toBeNull();
    expect(document.activeElement).toBe(within(library).getByRole("button", { name: "Change cover of Burn" }));
  });

  it("keeps the confirm step and the gallery open when the server refuses the card (#361)", async () => {
    const fetchMock = coverFetch(null, { refusedCard: "card-burst" });
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Change cover of Burn" }));
    const gallery = screen.getByRole("dialog", { name: "Change cover" });
    await user.click(await within(gallery).findByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" }));
    await confirmStep(user, "Change cover");

    const step = await findStepDialog("Change cover");
    expect((await within(step).findByRole("alert")).textContent).toBe("That card is not in this deck.");
    expect(screen.queryByText("Deck cover updated.")).toBeNull();
    expect(gallery.isConnected).toBe(true);
    // The cover stays the default.
    expect(boxArt(library)).toBe("https://cards.example.test/card-zap-art.jpg");
  });

  it("shows a failed card load in the gallery instead of loading forever, and loads again on Try again", async () => {
    const fetchMock = coverFetch(null, { failedCardLoads: 1 });
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Change cover of Burn" }));
    const gallery = screen.getByRole("dialog", { name: "Change cover" });

    expect((await within(gallery).findByRole("alert")).textContent).toBe(
      "The request could not be completed. Please try again."
    );
    expect(within(gallery).queryByText("Loading the deck's cards.")).toBeNull();
    expect(within(gallery).getByRole("button", { name: "Close cover chooser" })).toBeTruthy();

    await user.click(within(gallery).getByRole("button", { name: "Try again" }));
    expect(await within(gallery).findByRole("button", { name: "Use Burst Lightning (FDN 2) as the cover" })).toBeTruthy();
    expect(within(gallery).queryByRole("alert")).toBeNull();
  });
});

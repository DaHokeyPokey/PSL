import { afterEach, describe, expect, it, vi } from "vitest";

import { loadCardPool, updateCardPoolEntry } from "../../src/api/vault";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function cardPoolEnvelope(quantity = 3): unknown {
  return {
    pool: {
      season_id: "season-1",
      owner: {
        id: "user-1",
        username: "planeswalker",
        display_name: "Planeswalker"
      },
      items: [
        {
          id: "entry-1",
          season_id: "season-1",
          owner_user_id: "user-1",
          card: {
            id: "card-1",
            name: "Helpful Hunter",
            set: {
              id: "set-1",
              code: "fdn",
              name: "Foundations",
              released_at: "2024-11-15"
            },
            collector_number: "16",
            rarity: "common",
            mana_cost: "{1}{W}",
            cmc: "2",
            type_line: "Creature - Cat",
            oracle_text: "When Helpful Hunter enters, gain 1 life.",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
          },
          finish: "nonfoil",
          quantity,
          updated_at: "2026-05-25T12:00:00Z"
        }
      ],
      pagination: { limit: 25, offset: 0, has_more: false }
    }
  };
}

function cardPoolEntryEnvelope(quantity = 4): unknown {
  const pool = cardPoolEnvelope(quantity) as {
    pool: {
      items: unknown[];
    };
  };
  return {
    entry: pool.pool.items[0]
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("card pool API", () => {
  it("loads a participant-visible card pool through the scoped season endpoint", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(cardPoolEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pool = await loadCardPool({
      seasonId: "season-1",
      ownerUserId: "user-1"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pools/user-1?limit=25&offset=0",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(pool.owner.displayName).toBe("Planeswalker");
    expect(pool.items[0]).toMatchObject({
      finish: "nonfoil",
      quantity: 3,
      card: {
        name: "Helpful Hunter",
        collectorNumber: "16",
        set: { code: "fdn", name: "Foundations" }
      }
    });
  });

  it("updates the current user's card-pool quantity with card printing, finish, and quantity", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(cardPoolEntryEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const entry = await updateCardPoolEntry({
      cardPrintingId: "card-1",
      finish: "foil",
      seasonId: "season-1",
      quantity: 4
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/entries",
      expect.objectContaining({
        body: JSON.stringify({
          card_printing_id: "card-1",
          finish: "foil",
          quantity: 4
        }),
        credentials: "include",
        method: "PUT"
      })
    );
    expect(entry.finish).toBe("nonfoil");
    expect(entry.quantity).toBe(4);
  });

  it("supports owner-targeted season-vault updates for elevated editors", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(cardPoolEntryEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await updateCardPoolEntry({
      cardPrintingId: "card-1",
      finish: "foil",
      ownerUserId: "user-2",
      seasonId: "season-1",
      quantity: 4
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/entries",
      expect.objectContaining({
        body: JSON.stringify({
          card_printing_id: "card-1",
          finish: "foil",
          owner_user_id: "user-2",
          quantity: 4
        }),
        credentials: "include",
        method: "PUT"
      })
    );
  });
});

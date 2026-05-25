import { afterEach, describe, expect, it, vi } from "vitest";

import { searchCards, searchSets } from "../../src/api/cards";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("card search API", () => {
  it("searches global cards through the backend card search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "card-1",
            name: "Lightning Bolt",
            set: {
              id: "set-1",
              code: "m11",
              name: "Magic 2011",
              released_at: "2010-07-16"
            },
            collector_number: "149",
            rarity: "common",
            mana_cost: "{R}",
            cmc: "1",
            type_line: "Instant",
            oracle_text: "Lightning Bolt deals 3 damage to any target.",
            power: null,
            toughness: null,
            colors: ["R"],
            color_identity: ["R"],
            keywords: [],
            layout: "normal",
            image_uris: { normal: "https://cards.scryfall.io/normal/front/test.jpg" },
            finishes: ["nonfoil", "foil"]
          }
        ],
        pagination: { limit: 10, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchCards({ limit: 10, offset: 0, query: "Lightning Bolt" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?q=Lightning+Bolt&limit=10&offset=0",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(result.items[0].name).toBe("Lightning Bolt");
    expect(result.items[0].set.name).toBe("Magic 2011");
  });

  it("searches global sets through the backend set search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "set-1",
            code: "m11",
            name: "Magic 2011",
            set_type: "core",
            released_at: "2010-07-16",
            card_count: 249,
            icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg"
          }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchSets({ query: "Magic 2011" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/sets/search?q=Magic+2011&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.items[0]).toMatchObject({ code: "m11", name: "Magic 2011" });
  });
});

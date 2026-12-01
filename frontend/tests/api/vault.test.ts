import { afterEach, describe, expect, it, vi } from "vitest";

import { loadCardPool, loadWeeklySubmission, recordWeeklyIntake, updateCardPoolEntry, upsertWeeklySubmission } from "../../src/api/vault";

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
              released_at: "2024-11-15",
              icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg"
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

function weeklyIntakeEnvelope(quantity = 6): unknown {
  return {
    intake: {
      id: "intake-1",
      week_number: 2,
      quantity_delta: 3,
      entry_type: "player_add",
      created_at: "2026-06-08T12:00:00Z"
    },
    entry: (cardPoolEntryEnvelope(quantity) as { entry: unknown }).entry
  };
}

function weeklySubmissionEnvelope(): unknown {
  return {
    submission: {
      week_number: 1,
      items: [
        {
          card: (cardPoolEntryEnvelope() as { entry: { card: unknown } }).entry.card,
          finish: "nonfoil",
          quantity: 2
        }
      ],
      allowance: {
        week_number: 1,
        allowance_cards: 2,
        submitted_cards: 2,
        remaining_cards: 0,
        season_card_cap: 84,
        season_submitted_cards: 84,
        season_remaining_cards: 0,
        eligible: false
      }
    }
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
        set: { code: "fdn", iconSvgUri: "https://svgs.scryfall.io/sets/fdn.svg", name: "Foundations" }
      }
    });
    expect(pool.items[0]?.includedBasicLand).toBe(false);
  });

  it("marks the season basic lands every pool includes", async () => {
    const envelope = cardPoolEnvelope(1) as { pool: { items: Record<string, unknown>[] } };
    envelope.pool.items[0] = { ...envelope.pool.items[0], included_basic_land: true };
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const pool = await loadCardPool({ seasonId: "season-1", ownerUserId: "user-1" });

    expect(pool.items[0]?.includedBasicLand).toBe(true);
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

  it("records weekly intake through the player weekly-intake endpoint", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(weeklyIntakeEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await recordWeeklyIntake({
      cardPrintingId: "card-1",
      finish: "nonfoil",
      quantityDelta: 3,
      seasonId: "season-1",
      weekNumber: 2
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-intake",
      expect.objectContaining({
        body: JSON.stringify({
          card_printing_id: "card-1",
          finish: "nonfoil",
          quantity_delta: 3,
          week_number: 2
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(result.intake).toMatchObject({
      entryType: "player_add",
      quantityDelta: 3,
      weekNumber: 2
    });
    expect(result.entry.quantity).toBe(6);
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

  it("loads vault eligibility for the season vault entry point", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(weeklySubmissionEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const submission = await loadWeeklySubmission({ seasonId: "season-1", weekNumber: 1 });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=1",
      expect.objectContaining({ credentials: "include" })
    );
    expect(submission.allowance).toMatchObject({
      eligible: false,
      remainingCards: 0,
      seasonRemainingCards: 0,
      submittedCards: 2
    });
    expect(submission.items[0]).toMatchObject({ quantity: 2, card: { name: "Helpful Hunter" } });
  });

  it("upserts the current weekly submission", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(weeklySubmissionEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await upsertWeeklySubmission({
      seasonId: "season-1",
      weekNumber: 1,
      items: [{ cardPrintingId: "card-1", finish: "nonfoil", quantity: 2 }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission",
      expect.objectContaining({
        body: JSON.stringify({
          week_number: 1,
          items: [{ card_printing_id: "card-1", finish: "nonfoil", quantity: 2 }]
        }),
        credentials: "include",
        method: "PUT"
      })
    );
  });
});

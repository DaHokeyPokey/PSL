import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeCardPoolFinish,
  closeWeeklyAddWeek,
  loadCardPool,
  loadCardPoolBreakdown,
  loadCompleteCardPool,
  loadWeeklyAddReopenings,
  loadWeeklySubmission,
  recordCommissionerWeeklyAdjustment,
  reopenWeeklyAddWeek,
  updateCardPoolEntry,
  upsertWeeklySubmission
} from "../../src/api/vault";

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
              icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg",
              group_code: "fdn",
              group_name: "Foundations"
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

function weeklySubmissionEnvelope(): unknown {
  return {
    submission: {
      week_number: 1,
      version: "version-2",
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
        eligible: false,
        bye_cards: 0,
        open_weeks: [
          {
            week_number: 2,
            closes_at: "2026-06-16T04:00:00Z",
            closes_with: "agreed_date",
            eligible: false,
            submitted_cards: 2
          },
          { week_number: 3, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 0 }
        ],
        locked_weeks: [{ week_number: 1, submitted_cards: 84 }]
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
        set: {
          code: "fdn",
          groupCode: "fdn",
          groupName: "Foundations",
          iconSvgUri: "https://svgs.scryfall.io/sets/fdn.svg",
          name: "Foundations"
        }
      }
    });
    expect(pool.items[0]?.includedBasicLand).toBe(false);
  });

  it("loads a whole card pool as of a week (a round number), or today's without one", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(cardPoolEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await loadCompleteCardPool("season-1", "user-1", 2);
    await loadCompleteCardPool("season-1", "user-1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/card-pools/user-1?limit=100&offset=0&week=2",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/card-pools/user-1?limit=100&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("loads every readable pool's rarity counts and packs as of a week in one season request", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        players: [
          {
            user_id: "user-1",
            common: 3,
            uncommon: 2,
            rare: 1,
            mythic: 1,
            total: 8,
            packs_earned: 9,
            season_pack_count: 16
          }
        ]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const breakdown = await loadCardPoolBreakdown("season-1", 2);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
      expect.objectContaining({ credentials: "include" })
    );
    expect(breakdown).toEqual([
      {
        userId: "user-1",
        common: 3,
        uncommon: 2,
        rare: 1,
        mythic: 1,
        total: 8,
        packsEarned: 9,
        seasonPackCount: 16
      }
    ]);
  });

  it("marks the season basic lands every pool includes", async () => {
    const envelope = cardPoolEnvelope(1) as { pool: { items: Record<string, unknown>[] } };
    envelope.pool.items[0] = { ...envelope.pool.items[0], included_basic_land: true };
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const pool = await loadCardPool({ seasonId: "season-1", ownerUserId: "user-1" });

    expect(pool.items[0]?.includedBasicLand).toBe(true);
  });

  it("reads each pool card's printing finishes", async () => {
    const envelope = cardPoolEnvelope(1) as { pool: { items: { card: Record<string, unknown> }[] } };
    envelope.pool.items[0]!.card.finishes = ["nonfoil", "foil", 7];
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const pool = await loadCardPool({ seasonId: "season-1", ownerUserId: "user-1" });

    expect(pool.items[0]?.card.finishes).toEqual(["nonfoil", "foil"]);
  });

  it("changes a pool card's finish and returns both changed rows", async () => {
    const fromEntry = (cardPoolEntryEnvelope(1) as { entry: Record<string, unknown> }).entry;
    const toEntry = { ...fromEntry, id: "entry-2", finish: "foil", quantity: 2 };
    const fetchMock = vi.fn(async () => jsonResponse({ from_entry: fromEntry, to_entry: toEntry }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const change = await changeCardPoolFinish({
      cardPrintingId: "card-1",
      fromFinish: "nonfoil",
      quantity: 2,
      seasonId: "season-1",
      toFinish: "foil"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/finish-changes",
      expect.objectContaining({
        body: JSON.stringify({
          card_printing_id: "card-1",
          from_finish: "nonfoil",
          to_finish: "foil",
          quantity: 2
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect([change.fromEntry, change.toEntry].map((entry) => [entry.id, entry.finish, entry.quantity])).toEqual([
      ["entry-1", "nonfoil", 1],
      ["entry-2", "foil", 2]
    ]);
  });

  it("updates the current user's card-pool quantity with card printing, finish, quantity and the count it was shown", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(cardPoolEntryEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const entry = await updateCardPoolEntry({
      cardPrintingId: "card-1",
      expectedQuantity: 2,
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
          quantity: 4,
          expected_quantity: 2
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
      expectedQuantity: 0,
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
          quantity: 4,
          expected_quantity: 0
        }),
        credentials: "include",
        method: "PUT"
      })
    );
  });

  it("lists, reopens and closes a player's Weekly Add weeks (#871)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        weekly_reopenings: {
          season_id: "season-1",
          reopenings: [
            {
              owner: { id: "user-2", username: "member", display_name: null },
              week_number: 2,
              reopened_at: "2026-06-20T16:00:00Z"
            }
          ],
          locked_weeks: [1]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const week = { ownerUserId: "user-2", seasonId: "season-1", weekNumber: 2 };

    const answers = [
      await loadWeeklyAddReopenings("season-1", null),
      await loadWeeklyAddReopenings("season-1", "user-2"),
      await reopenWeeklyAddWeek(week),
      await closeWeeklyAddWeek(week)
    ];

    for (const answer of answers) {
      expect(answer).toEqual({
        lockedWeeks: [1],
        reopenings: [
          {
            owner: { displayName: null, id: "user-2", username: "member" },
            reopenedAt: "2026-06-20T16:00:00Z",
            weekNumber: 2
          }
        ]
      });
    }
    const requests = (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([path, init]) => [
      init.method ?? "GET",
      path,
      init.body
    ]);
    const path = "/api/v1/seasons/season-1/card-pool/weekly-reopenings";
    expect(requests).toEqual([
      ["GET", path, undefined],
      ["GET", `${path}?owner_user_id=user-2`, undefined],
      ["POST", path, JSON.stringify({ owner_user_id: "user-2", week_number: 2 })],
      ["DELETE", `${path}/user-2/2`, undefined]
    ]);
  });

  it("records a commissioner's change to a player's Weekly Add week and returns the pool row", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ intake: { id: "intake-1" }, entry: (cardPoolEntryEnvelope(2) as { entry: unknown }).entry })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const entry = await recordCommissionerWeeklyAdjustment({
      cardPrintingId: "card-1",
      finish: "foil",
      ownerUserId: "user-2",
      quantityDelta: -1,
      seasonId: "season-1",
      weekNumber: 3
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-adjustments",
      expect.objectContaining({
        body: JSON.stringify({
          card_printing_id: "card-1",
          finish: "foil",
          owner_user_id: "user-2",
          quantity_delta: -1,
          week_number: 3
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(entry.quantity).toBe(2);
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
      byeCards: 0,
      eligible: false,
      remainingCards: 0,
      seasonRemainingCards: 0,
      submittedCards: 2
    });
    expect(submission.allowance.openWeeks).toEqual([
      { weekNumber: 2, closesAt: "2026-06-16T04:00:00Z", closesWith: "agreed_date", eligible: false, submittedCards: 2 },
      { weekNumber: 3, closesAt: null, closesWith: "next_match", eligible: true, submittedCards: 0 }
    ]);
    // The weeks that locked, which the Weekly Add shows read-only (#527).
    expect(submission.allowance.lockedWeeks).toEqual([{ weekNumber: 1, submittedCards: 84 }]);
    expect(submission.items[0]).toMatchObject({ quantity: 2, card: { name: "Helpful Hunter" } });
    expect(submission.version).toBe("version-2");
  });

  it("upserts the current weekly submission", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(weeklySubmissionEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const saved = await upsertWeeklySubmission({
      seasonId: "season-1",
      version: "version-1",
      weekNumber: 1,
      items: [{ cardPrintingId: "card-1", finish: "nonfoil", quantity: 2 }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission",
      expect.objectContaining({
        body: JSON.stringify({
          week_number: 1,
          items: [{ card_printing_id: "card-1", finish: "nonfoil", quantity: 2 }],
          version: "version-1"
        }),
        credentials: "include",
        method: "PUT"
      })
    );
    // The version of the picks it saved, for the next save (#809).
    expect(saved.version).toBe("version-2");
  });

  it("reads the season deck copies a weekly submission save replaced or removed", async () => {
    const change = {
      deck_id: "deck-1",
      deck_name: "Deck X",
      card_name: "Helpful Hunter",
      from_card_printing_id: "card-1",
      count: 1
    };
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        ...(weeklySubmissionEnvelope() as Record<string, unknown>),
        deck_changes: [
          { ...change, kind: "replaced", to_card_printing_id: "card-2" },
          { ...change, kind: "removed", to_card_printing_id: null }
        ]
      })
    ) as unknown as typeof fetch;

    const saved = await upsertWeeklySubmission({ seasonId: "season-1", version: null, weekNumber: 1, items: [] });

    expect(saved.deckChanges).toEqual([
      {
        deckId: "deck-1",
        deckName: "Deck X",
        kind: "replaced",
        cardName: "Helpful Hunter",
        fromCardPrintingId: "card-1",
        toCardPrintingId: "card-2",
        count: 1
      },
      {
        deckId: "deck-1",
        deckName: "Deck X",
        kind: "removed",
        cardName: "Helpful Hunter",
        fromCardPrintingId: "card-1",
        toCardPrintingId: null,
        count: 1
      }
    ]);
    expect(saved.items[0]).toMatchObject({ quantity: 2, card: { name: "Helpful Hunter" } });
  });
});

describe("card pool and Weekly Add answers missing a required field (#950)", () => {
  type Envelope = Record<string, Record<string, unknown>>;

  function answerWith(body: unknown): void {
    globalThis.fetch = vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch;
  }

  function pool(change: (pool: Record<string, unknown>) => void): unknown {
    const envelope = cardPoolEnvelope() as Envelope;
    change(envelope.pool);
    return envelope;
  }

  function submission(change: (submission: Record<string, unknown>) => void): unknown {
    const envelope = weeklySubmissionEnvelope() as Envelope;
    change(envelope.submission);
    return envelope;
  }

  const firstItem = (value: Record<string, unknown>) => (value.items as Record<string, unknown>[])[0];
  const loadPool = () => loadCardPool({ ownerUserId: "user-1", seasonId: "season-1" });
  const loadSubmission = () => loadWeeklySubmission({ seasonId: "season-1", weekNumber: 1 });

  it("reads the unchanged answers", async () => {
    answerWith(cardPoolEnvelope());
    await expect(loadPool()).resolves.toMatchObject({ items: [{ quantity: 3 }] });
    answerWith(weeklySubmissionEnvelope());
    await expect(loadSubmission()).resolves.toMatchObject({ items: [{ quantity: 2 }] });
  });

  it("refuses a pool card whose quantity is a string", async () => {
    answerWith(pool((value) => (firstItem(value).quantity = "3")));
    await expect(loadPool()).rejects.toThrow();
  });

  it("refuses a Weekly Add pick whose quantity is a string", async () => {
    answerWith(submission((value) => (firstItem(value).quantity = "2")));
    await expect(loadSubmission()).rejects.toThrow();
  });

  it.fails("refuses a pool without its items list (fails until #937)", async () => {
    answerWith(pool((value) => delete value.items));
    await expect(loadPool()).rejects.toThrow();
  });

  it.fails("refuses a pool whose items list is a string (fails until #937)", async () => {
    answerWith(pool((value) => (value.items = "none")));
    await expect(loadPool()).rejects.toThrow();
  });

  it.fails("refuses a Weekly Add without its picks list (fails until #937)", async () => {
    answerWith(submission((value) => delete value.items));
    await expect(loadSubmission()).rejects.toThrow();
  });

  it.fails("refuses a Weekly Add whose open weeks list is a string (fails until #937)", async () => {
    answerWith(submission((value) => ((value.allowance as Record<string, unknown>).open_weeks = "none")));
    await expect(loadSubmission()).rejects.toThrow();
  });

  it.fails("refuses a Weekly Add allowance without its eligible flag (fails until #937)", async () => {
    answerWith(submission((value) => delete (value.allowance as Record<string, unknown>).eligible));
    await expect(loadSubmission()).rejects.toThrow();
  });
});

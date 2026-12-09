import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiClientError } from "../../src/api/client";
import {
  commitImportToProfileDeck,
  commitImportToProfileVault,
  downloadExport,
  type ImportPreview,
  previewImportFile,
  previewImportText
} from "../../src/api/imports";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function mockFetch(response: () => Response) {
  const fetchMock = vi.fn<typeof fetch>(async () => response());
  globalThis.fetch = fetchMock;
  return fetchMock;
}

function printing(): unknown {
  return {
    id: "printing-1",
    name: "Helpful Hunter",
    collector_number: "16",
    rarity: "common",
    finishes: ["nonfoil", "foil"],
    set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" }
  };
}

function previewEnvelope(overrides: Record<string, unknown> = {}): unknown {
  return {
    preview: {
      destination: "profile_vault",
      source_format: "text",
      filename: null,
      provider_hint: null,
      status: "ready",
      selected_worksheet: null,
      worksheets: [],
      total_rows: 1,
      counts: {
        exact: 1,
        inferred: 0,
        ambiguous: 0,
        unresolved: 0,
        unsupported: 0,
        parse_error: 0
      },
      rows: [
        {
          line_number: 1,
          source_text: "2 Helpful Hunter (FDN) 16",
          quantity: 2,
          card_name: "Helpful Hunter",
          set_code: "fdn",
          collector_number: "16",
          scryfall_id: null,
          finish_hint: null,
          section: "mainboard",
          source_metadata: { category: "Lifegain" },
          status: "exact",
          issue: null,
          printing: printing(),
          candidate_count: 1,
          candidate_set: 0
        }
      ],
      candidate_sets: [[printing()]],
      ...overrides
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("imports API", () => {
  it("previews pasted text as JSON and returns a camelCase preview", async () => {
    const fetchMock = mockFetch(() => jsonResponse(previewEnvelope()));

    const preview = await previewImportText("profile_vault", "2 Helpful Hunter (FDN) 16");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/imports/preview",
      expect.objectContaining({
        body: JSON.stringify({ destination: "profile_vault", text: "2 Helpful Hunter (FDN) 16" }),
        credentials: "include",
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
        method: "POST"
      })
    );
    expect(preview.sourceFormat).toBe("text");
    expect(preview.totalRows).toBe(1);
    expect(preview.counts.parseError).toBe(0);
    expect(preview.rows[0]).toMatchObject({
      lineNumber: 1,
      sourceText: "2 Helpful Hunter (FDN) 16",
      cardName: "Helpful Hunter",
      sourceMetadata: { category: "Lifegain" },
      candidateCount: 1,
      candidateSet: 0,
      printing: {
        id: "printing-1",
        collectorNumber: "16",
        set: { code: "fdn", releasedAt: "2024-11-15" }
      }
    });
    expect(preview.candidateSets[0]?.[0]?.set.releasedAt).toBe("2024-11-15");
  });

  it("keeps source metadata keys as the server sent them", async () => {
    const envelope = previewEnvelope() as { preview: { rows: Record<string, unknown>[] } };
    envelope.preview.rows[0] = {
      ...envelope.preview.rows[0],
      source_metadata: { vendor_key: "A", vendorKey: "B", section: "Sideboard" }
    };
    mockFetch(() => jsonResponse(envelope));

    const preview = await previewImportText("profile_deck", "1 Helpful Hunter");

    // Typed so the check fails to compile unless sourceMetadata is a string-keyed record of strings.
    const sentMetadata: ImportPreview["rows"][number]["sourceMetadata"] = {
      vendor_key: "A",
      vendorKey: "B",
      section: "Sideboard"
    };
    expect(preview.rows[0]?.sourceMetadata).toEqual(sentMetadata);
    expect(preview.rows[0]).toMatchObject({
      lineNumber: 1,
      cardName: "Helpful Hunter",
      printing: { collectorNumber: "16", set: { releasedAt: "2024-11-15" } }
    });
  });

  it("previews an uploaded file as its raw bytes with the filename and destination", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse(previewEnvelope({ destination: "profile_deck", source_format: "csv" }))
    );
    const file = new File(["Count,Name\n2,Helpful Hunter\n"], "my deck.csv", { type: "text/csv" });

    const preview = await previewImportFile("profile_deck", file);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const query = new URL(String(url), "http://localhost").searchParams;
    expect(String(url)).toMatch(/^\/api\/v1\/imports\/preview\/file\?/);
    expect(query.get("destination")).toBe("profile_deck");
    expect(query.get("filename")).toBe("my deck.csv");
    expect(query.has("worksheet")).toBe(false);
    expect(init).toMatchObject({
      body: file,
      credentials: "include",
      headers: expect.objectContaining({ "Content-Type": "application/octet-stream" }),
      method: "POST"
    });
    expect(preview.destination).toBe("profile_deck");
    expect(preview.sourceFormat).toBe("csv");
  });

  it("sends the selected XLSX worksheet, including the first one, to preview", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse(
        previewEnvelope({
          source_format: "xlsx",
          filename: "collection.xlsx",
          selected_worksheet: 0,
          worksheets: [
            { index: 0, name: "Cards" },
            { index: 1, name: "Notes" }
          ]
        })
      )
    );
    const file = new File(["xlsx-bytes"], "collection.xlsx");

    const preview = await previewImportFile("profile_vault", file, 0);

    const [url] = fetchMock.mock.calls[0] ?? [];
    expect(new URL(String(url), "http://localhost").searchParams.get("worksheet")).toBe("0");
    expect(preview.selectedWorksheet).toBe(0);
    expect(preview.worksheets).toEqual([
      { index: 0, name: "Cards" },
      { index: 1, name: "Notes" }
    ]);
  });

  it("sends the season id with a Weekly Add text or file preview", async () => {
    const fetchMock = mockFetch(() => jsonResponse(previewEnvelope({ destination: "season_weekly_add" })));
    const file = new File(["Name,Quantity\nOpt,1\n"], "cards.csv", { type: "text/csv" });

    const preview = await previewImportText("season_weekly_add", "1 Opt", "season-1");
    await previewImportFile("season_weekly_add", file, null, "season-1");

    const [textUrl, textInit] = fetchMock.mock.calls[0] ?? [];
    expect(textUrl).toBe("/api/v1/imports/preview");
    expect(textInit?.body).toBe(JSON.stringify({ destination: "season_weekly_add", text: "1 Opt", season_id: "season-1" }));
    const [fileUrl] = fetchMock.mock.calls[1] ?? [];
    const query = new URL(String(fileUrl), "http://localhost").searchParams;
    expect(query.get("destination")).toBe("season_weekly_add");
    expect(query.get("season_id")).toBe("season-1");
    expect(query.has("worksheet")).toBe(false);
    expect(preview.destination).toBe("season_weekly_add");
  });

  it("commits reviewed rows to the Profile Vault and returns the normalized Vault", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        vault: {
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: [
            {
              id: "profile-entry-1",
              owner_user_id: "user-1",
              card: {
                id: "printing-1",
                name: "Helpful Hunter",
                set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" },
                collector_number: "16",
                rarity: "common",
                mana_cost: "{1}{W}",
                cmc: "2",
                type_line: "Creature - Cat",
                oracle_text: "When Helpful Hunter enters, gain 1 life.",
                image_uris: {},
                finishes: ["nonfoil", "foil"]
              },
              finish: "foil",
              personal_quantity: 2,
              season_floor_quantity: 0,
              total_quantity: 2,
              updated_at: "2026-11-26T12:00:00Z"
            }
          ]
        }
      })
    );

    const vault = await commitImportToProfileVault([
      { cardPrintingId: "printing-1", finishHint: "foil", lineNumber: 1, quantity: 2 }
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/imports/commit/profile-vault",
      expect.objectContaining({
        body: JSON.stringify({
          // The file's finish goes with the row; the server falls back to the preferred finish (#577).
          rows: [{ card_printing_id: "printing-1", line_number: 1, quantity: 2, finish_hint: "foil" }]
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(vault.items[0]?.personalQuantity).toBe(2);
    expect(vault.items[0]?.finish).toBe("foil");
    expect(vault.items[0]?.card.id).toBe("printing-1");
  });

  it("commits reviewed rows as a new Profile Deck and returns the normalized deck", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse(
        {
          deck: {
            id: "deck-1",
            name: "Imported Lifegain",
            minimum_legal_card_count: 40,
            card_count: 2,
            position: 0,
            created_at: "2026-11-26T12:00:00Z",
            updated_at: "2026-11-26T12:00:00Z"
          }
        },
        { status: 201 }
      )
    );

    const deck = await commitImportToProfileDeck({
      name: "Imported Lifegain",
      minimumLegalCardCount: 40,
      rows: [{ cardPrintingId: "printing-1", lineNumber: 1, quantity: 2, section: "mainboard" }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/imports/commit/profile-deck",
      expect.objectContaining({
        body: JSON.stringify({
          minimum_legal_card_count: 40,
          name: "Imported Lifegain",
          rows: [
            { card_printing_id: "printing-1", line_number: 1, quantity: 2, section: "mainboard" }
          ]
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(deck).toMatchObject({ id: "deck-1", cardCount: 2, minimumLegalCardCount: 40 });
  });

  it("keeps a rejected commit's error code and details on the shared API error", async () => {
    mockFetch(() =>
      jsonResponse(
        {
          error: {
            code: "import_vault_quantity_exceeded",
            message: "The import would put more copies of a card in the Vault than it can hold.",
            details: { line_numbers: [3] }
          }
        },
        { status: 422 }
      )
    );

    const result = commitImportToProfileVault([
      { cardPrintingId: "printing-1", lineNumber: 3, quantity: 99 }
    ]);

    await expect(result).rejects.toBeInstanceOf(ApiClientError);
    await expect(result).rejects.toMatchObject({
      code: "import_vault_quantity_exceeded",
      error: { details: { line_numbers: [3] } },
      kind: "structured",
      status: 422
    });
  });

  it("surfaces a rejected file preview as the shared API error with the server message", async () => {
    mockFetch(() =>
      jsonResponse(
        { error: { code: "import_too_large", message: "Import must be 5,242,880 bytes or smaller." } },
        { status: 413 }
      )
    );

    await expect(
      previewImportFile("profile_vault", new File(["x"], "big.csv"))
    ).rejects.toMatchObject({
      code: "import_too_large",
      kind: "structured",
      status: 413,
      userMessage: "Import must be 5,242,880 bytes or smaller."
    });
  });
});

describe("exports API (#274)", () => {
  it.each([
    [{ kind: "profile-vault" }, "csv", "/api/v1/profile/me/vault/download?format=csv"],
    [{ kind: "profile-deck", deckId: "deck 1" }, "xlsx", "/api/v1/profile/me/decks/deck%201/download?format=xlsx"],
    [{ kind: "season-pool", seasonId: "season-1" }, "moxfield", "/api/v1/seasons/season-1/card-pool/download?format=moxfield"],
    [
      { kind: "season-deck", seasonId: "season-1", deckId: "deck-2" },
      "archidekt",
      "/api/v1/seasons/season-1/decks/deck-2/download?format=archidekt"
    ]
  ] as const)("downloads %o as %s from its own path", async (target, format, path) => {
    const fetchMock = mockFetch(
      () => new Response("x", { headers: { "Content-Disposition": 'attachment; filename="burn.csv"' } })
    );

    const file = await downloadExport(target, format);

    expect(fetchMock).toHaveBeenCalledWith(path, expect.objectContaining({ credentials: "include" }));
    expect(file.filename).toBe("burn.csv");
  });
});

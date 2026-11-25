import { describe, expect, it, onTestFinished, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  SearchCardFixture,
  BASE_SEARCH_CARDS,
  jsonResponse,
  verifiedUserResponse,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  profileVaultEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileDeckDetailEnvelope,
  vaultRouteFetch,
  requestUrl,
  setSearchResponse,
  cardSearchResponse,
  renderVaultRoute,
  renderSeasonVaultRoute,
  BASE_LIGHTNING_BOLT_CARD,
  openDeckFromHome,
  openSourceFromHome,
  addSearchCardToVault,
  addSearchCardToDeck,
  createDeckFromHome,

} from "./vault-test-support";
import { SANDBOX_OFFSET_STORAGE_KEY } from "../../src/app/sandboxClock";

describe("Vault and season persistence", () => {
  it("loads the saved profile vault and persists explicit vault saves", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(profileVaultEnvelope({ personalQuantity: 3, seasonFloorQuantity: 1 }));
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
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await user.click(within(vaultPanel.parentElement as HTMLElement).getByRole("button", { name: "Search" }));
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();

    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    const saveVaultButton = screen.getByRole("button", { name: "Save Vault" });
    await user.click(saveVaultButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                personal_quantity: 3
              }
            ]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("bulk deletes selected profile Vault cards and keeps season floor copies", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 0, seasonFloorQuantity: 1 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 1 },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel.parentElement as HTMLElement).getByRole("button", { name: "Search" }));
    expect(within(vaultPanel).queryByRole("button", { name: "Discard Vault" })).toBeNull();
    const bulkDeleteButton = within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" });
    expect((bulkDeleteButton as HTMLButtonElement).disabled).toBe(true);
    const lightningTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    const serraTile = within(vaultPanel).getByRole("article", { name: "Serra Angel" });
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));

    expect((bulkDeleteButton as HTMLButtonElement).disabled).toBe(false);
    await user.click(bulkDeleteButton);

    await waitFor(() => {
      expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                personal_quantity: 0
              }
            ]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("loads saved profile decks and explicitly saves deck changes", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(profileDeckListEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
        return jsonResponse(profileDeckEnvelope(), { status: 201 });
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(profileDeckDetailEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1/cards") && init?.method === "PUT") {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: BASE_LIGHTNING_BOLT_CARD.imageSrcIncludes ?? "lightning-bolt-m10-146",
                collectorNumber: PROFILE_VAULT_LIGHTNING_BOLT_CARD.collectorNumber,
                manaCost: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaCost,
                manaValue: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaValue,
                name: PROFILE_VAULT_LIGHTNING_BOLT_CARD.name,
                rarity: PROFILE_VAULT_LIGHTNING_BOLT_CARD.rarity,
                selectedCardId: "selected-1",
                setCode: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setCode,
                setName: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setName,
                typeLine: PROFILE_VAULT_LIGHTNING_BOLT_CARD.typeLine
              }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(screen.getByRole("button", { name: "Save Deck" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1/cards",
        expect.objectContaining({
          body: JSON.stringify({
            cards: [{ card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id }]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("hides ownership and minimum-size notification banners in the active deck workspace", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[2];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(
          profileDeckListEnvelope([
            {
              id: "deck-1",
              name: "Deck 1",
              minimum_legal_card_count: 40,
              card_count: 1,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ])
        );
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: savedDeckCard?.id ?? "serra-angel-dmu-32",
                collectorNumber: savedDeckCard?.collector_number ?? "32",
                manaCost: savedDeckCard?.mana_cost ?? "{3}{W}{W}",
                manaValue: savedDeckCard?.cmc ?? "5",
                name: savedDeckCard?.name ?? "Serra Angel",
                rarity: savedDeckCard?.rarity ?? "uncommon",
                selectedCardId: "selected-serra-1",
                setCode: savedDeckCard?.set.code ?? "dmu",
                setName: savedDeckCard?.set.name ?? "Dominaria United",
                typeLine: savedDeckCard?.type_line ?? "Creature - Angel"
              }
            ],
            minimumLegalCardCount: 40
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(within(deckPanel).getByText("1 out of 1 card")).toBeTruthy();
    expect(screen.queryByText("Ownership warnings match your last saved Vault state.")).toBeNull();
    expect(screen.queryByText("39 more cards needed to reach 40.")).toBeNull();
  });

  it("resets weekly add state to the current week instead of editing a prior week", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-06-09T12:00:00Z"));
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1") && !url.pathname.includes("/card-pool")) {
        return weekTwoSeasonResponse();
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission") && init?.method === "PUT") {
        return jsonResponse({
          submission: {
            week_number: 2,
            items: [{ card: selectedCard, finish: "nonfoil", quantity: 1 }],
            allowance: {
              week_number: 2,
              allowance_cards: 2,
              submitted_cards: 1,
              remaining_cards: 1,
              season_card_cap: 84,
              season_submitted_cards: 1,
              season_remaining_cards: 83,
              eligible: true
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse({
          submission: {
            week_number: 2,
            items: [],
            allowance: {
              week_number: 2,
              allowance_cards: 2,
              submitted_cards: 0,
              remaining_cards: 2,
              season_card_cap: 84,
              season_submitted_cards: 0,
              season_remaining_cards: 84,
              eligible: true
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/selected-set/cards")) {
        return jsonResponse({
          items: [selectedCard],
          pagination: { limit: 25, offset: 0, has_more: false, total_count: 1 }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=2",
        expect.anything()
      );
    });
    await user.click(await screen.findByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(await within(dialog).findByRole("button", { name: "Add Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 2,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 1 }]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("picks the weekly add week from the sandbox clock", async () => {
    // Real time is still week 1; the sandbox clock runs a week ahead.
    vi.useFakeTimers({ now: new Date("2026-06-03T12:00:00Z"), toFake: ["Date"] });
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(7 * 86_400));
    onTestFinished(() => {
      vi.useRealTimers();
      window.localStorage.removeItem(SANDBOX_OFFSET_STORAGE_KEY);
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse();
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderSeasonVaultRoute();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=2",
        expect.anything()
      );
    });
  });

  it("opens the weekly add modal, blocks overage, submits quantities, and keeps selections", async () => {
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let savedQuantity = 0;
    const weeklySubmission = () => ({
      submission: {
        week_number: 1,
        items: savedQuantity
          ? [
              {
                card: selectedCard,
                finish: "nonfoil",
                quantity: savedQuantity
              }
            ]
          : [],
        allowance: {
          week_number: 1,
          allowance_cards: 2,
          submitted_cards: savedQuantity,
          remaining_cards: Math.max(0, 2 - savedQuantity),
          season_card_cap: 84,
          season_submitted_cards: savedQuantity,
          season_remaining_cards: Math.max(0, 84 - savedQuantity),
          eligible: true
        }
      }
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission") && init?.method === "PUT") {
        const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : { items: [] };
        savedQuantity = Number(requestBody.items?.[0]?.quantity ?? 0);
        return jsonResponse(weeklySubmission());
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(weeklySubmission());
      }
      if (url.pathname.endsWith("/seasons/season-1/selected-set/cards")) {
        return jsonResponse({
          items: [selectedCard],
          pagination: { limit: 25, offset: 0, has_more: false, total_count: 1 }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await user.click(await screen.findByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.type(within(dialog).getByLabelText("Card"), "Lightning");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    await user.click(await within(dialog).findByRole("button", { name: "Add Lightning Bolt" }));

    const quantityInput = within(dialog).getByLabelText("Lightning Bolt quantity");
    await user.clear(quantityInput);
    await user.type(quantityInput, "3");
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    expect(within(dialog).getByText("Weekly Add cannot exceed 2 cards.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission",
      expect.objectContaining({ method: "PUT" })
    );

    await user.clear(quantityInput);
    await user.type(quantityInput, "2");
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 1,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 2 }]
          }),
          method: "PUT"
        })
      );
    });

    await user.click(screen.getByRole("button", { name: "Close Weekly Add" }));
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    expect((screen.getByLabelText("Lightning Bolt quantity") as HTMLInputElement).value).toBe("2");
  });

  it("keeps Season Pool read-only across densities and table view and preserves deck copy-limit feedback", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[0];
    const cardSummary = {
      id: savedDeckCard?.id ?? "lightning-bolt-m10-146",
      name: savedDeckCard?.name ?? "Lightning Bolt",
      set: {
        id: `set-${savedDeckCard?.set.code ?? "m10"}`,
        code: savedDeckCard?.set.code ?? "m10",
        name: savedDeckCard?.set.name ?? "Magic 2010",
        released_at: null
      },
      collector_number: savedDeckCard?.collector_number ?? "146",
      rarity: savedDeckCard?.rarity ?? "common",
      mana_cost: savedDeckCard?.mana_cost ?? "{R}",
      cmc: Number(savedDeckCard?.cmc ?? "1"),
      type_line: savedDeckCard?.type_line ?? "Instant",
      oracle_text: null,
      image_uris: {
        normal: "https://cards.example.test/lightning-bolt-m10-146.jpg",
        small: "https://cards.example.test/lightning-bolt-m10-146-small.jpg"
      }
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1") && !url.pathname.includes("/decks") && !url.pathname.includes("/card-pools")) {
        return jsonResponse({
          season: {
            id: "season-1",
            name: "Copy Limit Season",
            status: "active",
            selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
            selected_set_id: "set-1",
            secondary_selected_set: null,
            secondary_selected_set_id: null,
            season_start_date: "2026-06-06",
            week_start_day: "saturday",
            business_timezone: "America/New_York",
            season_end_date: "2026-08-29",
            playoff_start_date: "2026-09-05",
            playoff_end_date: "2026-09-12",
            playoff_slots: 4,
            participant_limit: 8,
            deck_minimum_size: 40,
            initial_pack_count: 6,
            season_pack_count: 15,
            secondary_season_pack_count: 0,
            include_commissioner_as_member: true,
            max_copies_per_card: 2,
            active_participant_count: 2,
            pending_invite_count: 0,
            current_user_role: "member",
            user_is_participant: true,
            user_has_pending_invite: false,
            lifecycle_phase: "regular_season",
            can_publish: false,
            publish_blockers: [],
            can_archive: false,
            auto_archive_due_at: null
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
        // Mirror the backend route: limit is Query(ge=1, le=100).
        const requestedLimit = Number(url.searchParams.get("limit"));
        if (requestedLimit > 100) {
          return jsonResponse(
            { error: { code: "validation_error", message: "Request validation failed." } },
            { status: 422 }
          );
        }
        return jsonResponse({
          pool: {
            season_id: "season-1",
            owner: {
              id: "user-1",
              username: "planeswalker",
              display_name: "Planeswalker"
            },
            items: [
              {
                id: "season-entry-lightning-bolt",
                season_id: "season-1",
                owner_user_id: "user-1",
                card: cardSummary,
                finish: "nonfoil",
                quantity: 3,
                updated_at: "2026-06-05T12:00:00Z"
              }
            ],
            pagination: {
              limit: requestedLimit,
              offset: 0,
              has_more: false
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1") && !init?.method) {
        return jsonResponse({
          decks: [
            {
              id: "season-deck-1",
              season_id: "season-1",
              owner_user_id: "user-1",
              name: "Copy Limit Deck",
              minimum_legal_card_count: 1,
              max_copies_per_card: 2,
              card_count: 3,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
        return jsonResponse({
          deck: {
            id: "season-deck-1",
            season_id: "season-1",
            owner_user_id: "user-1",
            name: "Copy Limit Deck",
            minimum_legal_card_count: 1,
            max_copies_per_card: 2,
            card_count: 3,
            position: 0,
            created_at: "2026-06-05T12:00:00Z",
            updated_at: "2026-06-05T12:00:00Z",
            has_minimum_size_warning: false,
            minimum_size_shortfall: 0,
            has_ownership_warnings: false,
            has_copy_limit_warnings: true,
            groups: [
              {
                name: "Lightning Bolt",
                representative_card: cardSummary,
                total_quantity: 3,
                owned_quantity: 3,
                uncovered_quantity: 0,
                has_ownership_warning: false,
                allowed_quantity: 2,
                excess_quantity: 1,
                has_copy_limit_warning: true,
                selected_cards: ["selected-bolt-1", "selected-bolt-2", "selected-bolt-3"].map(
                  (selectedCardId) => ({
                    selected_card_id: selectedCardId,
                    is_owned: true,
                    has_ownership_warning: false,
                    card: cardSummary
                  })
                )
              }
            ]
          }
        });
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    expect(screen.getByRole("button", { name: "Weekly Add" })).toBeTruthy();
    expect(screen.queryByText("Build season decks from your saved season card pool and export snapshots to your profile decks.")).toBeNull();
    expect(screen.getByRole("button", { name: "Season Pool workspace" })).toBeTruthy();
    const seasonPoolHomeButton = screen.getByRole("button", { name: "Open left Season Pool" });
    expect(seasonPoolHomeButton).toBeTruthy();

    await user.click(seasonPoolHomeButton);
    const seasonPoolPanel = screen.getByRole("region", { name: "Season Pool" });
    expect(within(seasonPoolPanel).getByText("Search to show Season Pool cards.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Season Pool source pages" })).toBeTruthy();

    await user.click(within(seasonPoolPanel.parentElement as HTMLElement).getByRole("button", { name: "Search" }));
    const poolCard = await within(seasonPoolPanel).findByRole("article", { name: cardSummary.name });
    await user.click(within(poolCard).getByRole("checkbox", { name: `Select ${cardSummary.name}` }));

    for (const density of ["Small", "Large"]) {
      const densityGroup = within(seasonPoolPanel).getByRole("group", { name: "Library density" });
      const densityButton = within(densityGroup).getByRole("button", { name: `${density} density` });
      await user.click(densityButton);
      expect(densityButton.getAttribute("aria-pressed")).toBe("true");
      expect(seasonPoolPanel.querySelector(".psl-vault-card-scroll-area-vault")?.className)
        .toContain(`psl-vault-card-density-${density.toLowerCase()}`);
      const currentCard = within(seasonPoolPanel).getByRole("article", { name: cardSummary.name });
      expect(within(currentCard).getByRole("img", { name: cardSummary.name })).toBeTruthy();
      expect(within(currentCard).getByRole("checkbox", { name: `Select ${cardSummary.name}` }))
        .toHaveProperty("checked", true);

      await user.hover(currentCard);
      expect(within(seasonPoolPanel).queryByRole("button", { name: "Save Vault" })).toBeNull();
      expect(within(seasonPoolPanel).queryByRole("button", { name: "Bulk delete selected Vault cards" })).toBeNull();
      expect(within(currentCard).queryByRole("button", { name: `Delete ${cardSummary.name}` })).toBeNull();
    }

    const seasonViewGroup = within(seasonPoolPanel).getByRole("group", { name: "Season Pool card view" });
    await user.click(within(seasonViewGroup).getByRole("button", { name: "Table view" }));
    const poolTable = within(seasonPoolPanel).getByRole("table", { name: "Season Pool cards" });
    expect(within(poolTable).getByRole("checkbox", { name: `Select ${cardSummary.name}` }))
      .toHaveProperty("checked", true);
    expect(within(poolTable).queryByRole("columnheader", { name: "Actions" })).toBeNull();
    expect(within(poolTable).queryByRole("button", { name: `Delete ${cardSummary.name}` })).toBeNull();
    expect(within(seasonPoolPanel).queryByRole("button", { name: "Save Vault" })).toBeNull();
    await user.click(within(seasonViewGroup).getByRole("button", { name: "Grid view" }));

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(
      within(deckPanel).getByText("This deck exceeds the configured copy limit for at least one card.")
    ).toBeTruthy();
  });
});

function weekTwoSeasonResponse(): Response {
  return jsonResponse({
    season: {
      id: "season-1",
      name: "Week Two Season",
      status: "active",
      selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
      selected_set_id: "set-1",
      secondary_selected_set: null,
      secondary_selected_set_id: null,
      season_start_date: "2026-06-02",
      week_start_day: "tuesday",
      business_timezone: "UTC",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-09-12",
      playoff_slots: 4,
      participant_limit: 8,
      deck_minimum_size: 40,
      initial_pack_count: 6,
      season_pack_count: 15,
      secondary_season_pack_count: 0,
      include_commissioner_as_member: true,
      max_copies_per_card: 2,
      active_participant_count: 2,
      pending_invite_count: 0,
      current_user_role: "member",
      user_is_participant: true,
      user_has_pending_invite: false,
      lifecycle_phase: "regular_season",
      can_publish: false,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  });
}

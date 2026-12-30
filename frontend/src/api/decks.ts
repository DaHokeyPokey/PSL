import { apiFetch } from "./client";

const INVALID_DECK_RESPONSE = "Invalid deck response.";

export interface DeckSetSummary {
  id: string;
  code: string;
  name: string;
  releasedAt: string | null;
  iconSvgUri: string | null;
  groupCode: string | null;
  groupName: string | null;
}

export interface DeckCardSummary {
  id: string;
  name: string;
  set: DeckSetSummary;
  collectorNumber: string;
  rarity: string | null;
  manaCost: string | null;
  cmc: number | null;
  // The saved colors the color filters read, never worked out from the mana cost (#835).
  colors: string[];
  typeLine: string | null;
  oracleText: string | null;
  imageUris: Record<string, unknown>;
}

export interface DeckSelectedCard {
  selectedCardId: string;
  card: DeckCardSummary;
  isOwned: boolean;
  hasOwnershipWarning: boolean;
}

export interface ProfileDeckCardGroup {
  name: string;
  representativeCard: DeckCardSummary;
  totalQuantity: number;
  ownedQuantity: number;
  uncoveredQuantity: number;
  hasOwnershipWarning: boolean;
  selectedCards: DeckSelectedCard[];
}

export interface SeasonDeckCardGroup extends ProfileDeckCardGroup {
  allowedQuantity: number | null;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
}

export interface ProfileDeckSummary {
  id: string;
  name: string;
  // Null for a Collection, which has no size (#283).
  minimumLegalCardCount: number | null;
  // A Collection's cards are the player's Vault cards from its sets; cardCount is their copies.
  isCollection: boolean;
  cardCount: number;
  position: number;
  // The deck's cover: the chosen card while it is in the deck, else the top key card (#467).
  representativeCard: DeckCardSummary | null;
  // The card the player chose as the cover, while it shows; null while the default shows.
  coverCardPrintingId: string | null;
  colorIdentity: string[];
  keyCards: DeckCardSummary[];
  // Card counts by mana value 0 to 6, then 7+.
  manaCurve: number[];
  createdAt: string;
  updatedAt: string;
}

export interface ProfileDeckDetail extends ProfileDeckSummary {
  hasOwnershipWarnings: boolean;
  groups: ProfileDeckCardGroup[];
  // Of these cards; a save sends back the one its list was built on (#810).
  version: string;
  // A Collection's sets and value; null for a deck.
  collection: ProfileDeckCollection | null;
}

// One of a Collection's sets: X out of Y, or X cards when Scryfall has no count (cardCount null).
export interface CollectionSet {
  set: DeckSetSummary;
  ownedPrintingCount: number;
  cardCount: number | null;
}

export interface ProfileDeckCollection {
  sets: CollectionSet[];
  priceCurrency: "usd" | "eur";
  // A decimal string, as the API sends it.
  value: string;
  // Copies with no price for their finish, left out of the value.
  unpricedCardCount: number;
  // The last successful card sync, which stored the prices; null before the first.
  pricesSyncedAt: string | null;
}

export interface SeasonDeckStats {
  matchesPlayed: number;
  matchWins: number;
  matchLosses: number;
  gameWins: number;
  gameLosses: number;
  matchWinRate: string | null;
  gameWinRate: string | null;
  lastPlayedAt: string | null;
}

export interface SeasonDeckSummary {
  id: string;
  seasonId: string;
  ownerUserId: string;
  name: string;
  minimumLegalCardCount: number;
  maxCopiesPerCard: number | null;
  cardCount: number;
  position: number;
  // The deck's cover: the chosen card while it is in the deck, else the top key card (#467).
  representativeCard: DeckCardSummary | null;
  // The card the player chose as the cover, while it shows; null while the default shows.
  coverCardPrintingId: string | null;
  colorIdentity: string[];
  keyCards: DeckCardSummary[];
  manaCurve: number[];
  stats: SeasonDeckStats;
  createdAt: string;
  updatedAt: string;
}

export interface SeasonDeckMatch {
  matchId: string;
  // The regular-season week, or the playoff round when isPlayoff.
  weekNumber: number;
  isPlayoff: boolean;
  opponentDisplayName: string;
  won: boolean;
  gameWins: number;
  gameLosses: number;
  playedAt: string;
}

export interface SeasonDeckDetail extends SeasonDeckSummary {
  hasMinimumSizeWarning: boolean;
  minimumSizeShortfall: number;
  hasOwnershipWarnings: boolean;
  hasCopyLimitWarnings: boolean;
  groups: SeasonDeckCardGroup[];
  // As on ProfileDeckDetail.
  version: string;
  // The matches the stats count, in week order.
  matches: SeasonDeckMatch[];
}

// A deck holding a card, for the card pop-up's deck tags.
export interface DeckCardUsage {
  deckId: string;
  name: string;
  // Copies of the card in the deck, all printings together.
  copyCount: number;
}

export interface SeasonCardUsage {
  decks: DeckCardUsage[];
  // Matches where the card was in the player's submitted deck, counted as deck stats count them.
  record: SeasonDeckStats;
}

// A deck with its size, or a Collection with its sets (#283).
export type CreateProfileDeckPayload =
  | { name: string; minimumLegalCardCount: number }
  | { name: string; collectionSetIds: string[] };

export interface CreateSeasonDeckPayload {
  name: string;
}

export interface SaveDeckCardInput {
  selectedCardId?: string;
  cardPrintingId: string;
}

// A deck-builder draft's printing and its copies.
export interface DeckOwnershipCheckCard {
  cardPrintingId: string;
  quantity: number;
}

// The server's ownership and copy-limit answer for a draft, as for a saved deck with the same cards (#495).
export interface DeckOwnershipCheck {
  hasOwnershipWarnings: boolean;
  hasCopyLimitWarnings: boolean;
  groups: SeasonDeckCardGroup[];
}

export async function loadProfileDecks(): Promise<ProfileDeckSummary[]> {
  const response = await apiFetch<unknown>("/profile/me/decks");
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return readArray(body, "decks").map(normalizeProfileDeckSummary);
}

// By card name, so every printing counts.
export async function loadProfileDeckCardUsage(cardName: string): Promise<DeckCardUsage[]> {
  const response = await apiFetch<unknown>(
    `/profile/me/decks/card-usage?${new URLSearchParams({ name: cardName }).toString()}`
  );
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return readArray(body, "decks").map(normalizeDeckCardUsage);
}

export async function loadSeasonCardUsage(seasonId: string, cardName: string): Promise<SeasonCardUsage> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/card-usage?${new URLSearchParams({ name: cardName }).toString()}`
  );
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return {
    decks: readArray(body, "decks").map(normalizeDeckCardUsage),
    record: normalizeSeasonDeckStats(readRecord(body, "record"))
  };
}

export async function createProfileDeck(
  payload: CreateProfileDeckPayload
): Promise<ProfileDeckSummary> {
  const response = await apiFetch<unknown>("/profile/me/decks", {
    body:
      "collectionSetIds" in payload
        ? { is_collection: true, name: payload.name, set_ids: payload.collectionSetIds }
        : { minimum_legal_card_count: payload.minimumLegalCardCount, name: payload.name },
    method: "POST"
  });
  return normalizeProfileDeckEnvelope(response);
}

export async function loadProfileDeck(deckId: string): Promise<ProfileDeckDetail> {
  const response = await apiFetch<unknown>(`/profile/me/decks/${encodeURIComponent(deckId)}`);
  return normalizeProfileDeckDetailEnvelope(response);
}

export async function saveProfileDeckCards(
  deckId: string,
  cards: SaveDeckCardInput[],
  version: string | null
): Promise<ProfileDeckDetail> {
  const response = await apiFetch<unknown>(`/profile/me/decks/${encodeURIComponent(deckId)}/cards`, {
    body: { cards: cards.map(saveDeckCardRequestBody), version },
    method: "PUT"
  });
  return normalizeProfileDeckDetailEnvelope(response);
}

export async function reorderProfileDecks(deckIds: string[]): Promise<ProfileDeckSummary[]> {
  const response = await apiFetch<unknown>("/profile/me/decks/reorder", {
    body: { deck_ids: deckIds },
    method: "PUT"
  });
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return readArray(body, "decks").map(normalizeProfileDeckSummary);
}

export async function copyProfileDeck(deckId: string): Promise<ProfileDeckSummary> {
  const response = await apiFetch<unknown>(`/profile/me/decks/${encodeURIComponent(deckId)}/copy`, {
    method: "POST"
  });
  return normalizeProfileDeckEnvelope(response);
}

// The server trims the name and refuses one another of the player's decks has (#466).
export async function renameProfileDeck(deckId: string, name: string): Promise<ProfileDeckSummary> {
  const response = await apiFetch<unknown>(`/profile/me/decks/${encodeURIComponent(deckId)}`, {
    body: { name },
    method: "PATCH"
  });
  return normalizeProfileDeckEnvelope(response);
}

// A card in the deck, or null for the default cover; the server refuses a card outside the deck (#467).
export async function setProfileDeckCover(
  deckId: string,
  cardPrintingId: string | null
): Promise<ProfileDeckSummary> {
  const response = await apiFetch<unknown>(`/profile/me/decks/${encodeURIComponent(deckId)}`, {
    body: { cover_card_printing_id: cardPrintingId },
    method: "PATCH"
  });
  return normalizeProfileDeckEnvelope(response);
}

export async function deleteProfileDeck(deckId: string): Promise<void> {
  await apiFetch(`/profile/me/decks/${encodeURIComponent(deckId)}`, { method: "DELETE" });
}

export async function loadSeasonDecks(
  seasonId: string,
  ownerUserId: string
): Promise<SeasonDeckSummary[]> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(ownerUserId)}`
  );
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return readArray(body, "decks").map(normalizeSeasonDeckSummary);
}

export async function createSeasonDeck(
  seasonId: string,
  payload: CreateSeasonDeckPayload
): Promise<SeasonDeckSummary> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/decks`, {
    body: { name: payload.name },
    method: "POST"
  });
  return normalizeSeasonDeckEnvelope(response);
}

export async function loadSeasonDeck(
  seasonId: string,
  ownerUserId: string,
  deckId: string
): Promise<SeasonDeckDetail> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(
      ownerUserId
    )}/${encodeURIComponent(deckId)}`
  );
  return normalizeSeasonDeckDetailEnvelope(response);
}

export async function saveSeasonDeckCards(
  seasonId: string,
  deckId: string,
  cards: SaveDeckCardInput[],
  version: string | null
): Promise<SeasonDeckDetail> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}/cards`,
    {
      body: { cards: cards.map(saveDeckCardRequestBody), version },
      method: "PUT"
    }
  );
  return normalizeSeasonDeckDetailEnvelope(response);
}

export async function reorderSeasonDecks(
  seasonId: string,
  deckIds: string[]
): Promise<SeasonDeckSummary[]> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/reorder`,
    {
      body: { deck_ids: deckIds },
      method: "PUT"
    }
  );
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return readArray(body, "decks").map(normalizeSeasonDeckSummary);
}

export async function copySeasonDeck(
  seasonId: string,
  deckId: string
): Promise<SeasonDeckSummary> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}/copy`,
    {
      method: "POST"
    }
  );
  return normalizeSeasonDeckEnvelope(response);
}

export async function exportSeasonDeckToProfile(
  seasonId: string,
  deckId: string
): Promise<ProfileDeckSummary> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}/export`,
    {
      method: "POST"
    }
  );
  return normalizeProfileDeckEnvelope(response);
}

export async function renameSeasonDeck(
  seasonId: string,
  deckId: string,
  name: string
): Promise<SeasonDeckSummary> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}`,
    {
      body: { name },
      method: "PATCH"
    }
  );
  return normalizeSeasonDeckEnvelope(response);
}

export async function setSeasonDeckCover(
  seasonId: string,
  deckId: string,
  cardPrintingId: string | null
): Promise<SeasonDeckSummary> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}`,
    {
      body: { cover_card_printing_id: cardPrintingId },
      method: "PATCH"
    }
  );
  return normalizeSeasonDeckEnvelope(response);
}

export async function deleteSeasonDeck(seasonId: string, deckId: string): Promise<void> {
  await apiFetch(
    `/seasons/${encodeURIComponent(seasonId)}/decks/${encodeURIComponent(deckId)}`,
    { method: "DELETE" }
  );
}

// Checks against the current user's own Vault.
export async function checkProfileDeckOwnership(cards: DeckOwnershipCheckCard[]): Promise<DeckOwnershipCheck> {
  const response = await apiFetch<unknown>("/profile/me/decks/ownership-check", {
    body: { cards: cards.map(ownershipCheckCardRequestBody) },
    method: "POST"
  });
  return normalizeDeckOwnershipCheck(response);
}

// Checks against the current user's own Season Pool.
export async function checkSeasonDeckOwnership(
  seasonId: string,
  cards: DeckOwnershipCheckCard[]
): Promise<DeckOwnershipCheck> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/decks/ownership-check`, {
    body: { cards: cards.map(ownershipCheckCardRequestBody) },
    method: "POST"
  });
  return normalizeDeckOwnershipCheck(response);
}

function ownershipCheckCardRequestBody(card: DeckOwnershipCheckCard): Record<string, unknown> {
  return { card_printing_id: card.cardPrintingId, quantity: card.quantity };
}

function normalizeDeckOwnershipCheck(response: unknown): DeckOwnershipCheck {
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return {
    hasOwnershipWarnings: readBoolean(body, "has_ownership_warnings"),
    hasCopyLimitWarnings: readBoolean(body, "has_copy_limit_warnings"),
    groups: readArray(body, "groups").map(normalizeSeasonDeckCardGroup)
  };
}

function saveDeckCardRequestBody(card: SaveDeckCardInput): Record<string, unknown> {
  return {
    card_printing_id: card.cardPrintingId,
    ...(card.selectedCardId ? { selected_card_id: card.selectedCardId } : {})
  };
}

export function normalizeProfileDeckEnvelope(response: unknown): ProfileDeckSummary {
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return normalizeProfileDeckSummary(body.deck);
}

function normalizeProfileDeckDetailEnvelope(response: unknown): ProfileDeckDetail {
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return normalizeProfileDeckDetail(body.deck);
}

function normalizeSeasonDeckEnvelope(response: unknown): SeasonDeckSummary {
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return normalizeSeasonDeckSummary(body.deck);
}

function normalizeSeasonDeckDetailEnvelope(response: unknown): SeasonDeckDetail {
  const body = requireRecord(response, INVALID_DECK_RESPONSE);
  return normalizeSeasonDeckDetail(body.deck);
}

function normalizeProfileDeckSummary(value: unknown): ProfileDeckSummary {
  const deck = requireRecord(value, INVALID_DECK_RESPONSE);
  const isCollection = readBoolean(deck, "is_collection");
  return {
    id: readString(deck, "id", INVALID_DECK_RESPONSE),
    name: readString(deck, "name", INVALID_DECK_RESPONSE),
    minimumLegalCardCount: isCollection
      ? null
      : readNumber(deck, "minimum_legal_card_count", INVALID_DECK_RESPONSE),
    isCollection,
    cardCount: readNumber(deck, "card_count", INVALID_DECK_RESPONSE),
    position: readNumber(deck, "position", INVALID_DECK_RESPONSE),
    representativeCard:
      deck.representative_card === null || deck.representative_card === undefined
        ? null
        : normalizeDeckCardSummary(deck.representative_card),
    coverCardPrintingId: readNullableString(deck, "cover_card_printing_id"),
    colorIdentity: readStringArray(deck, "color_identity", INVALID_DECK_RESPONSE),
    keyCards: readArray(deck, "key_cards").map(normalizeDeckCardSummary),
    manaCurve: readArray(deck, "mana_curve").map((count) => (typeof count === "number" ? count : 0)),
    createdAt: readString(deck, "created_at", INVALID_DECK_RESPONSE),
    updatedAt: readString(deck, "updated_at", INVALID_DECK_RESPONSE)
  };
}

function normalizeProfileDeckDetail(value: unknown): ProfileDeckDetail {
  const deck = requireRecord(value, INVALID_DECK_RESPONSE);
  const summary = normalizeProfileDeckSummary(deck);
  const groups = readRequiredArray(deck, "groups").map(normalizeProfileDeckCardGroup);
  // A Collection's count is its Vault cards, which are never listed as deck cards (#283).
  if (!summary.isCollection) {
    requireAllDeckCards(groups, summary.cardCount);
  }
  return {
    ...summary,
    hasOwnershipWarnings: readBoolean(deck, "has_ownership_warnings"),
    groups,
    version: readString(deck, "version", INVALID_DECK_RESPONSE),
    collection: isRecord(deck.collection) ? normalizeProfileDeckCollection(deck.collection) : null
  };
}

function normalizeProfileDeckCollection(collection: Record<string, unknown>): ProfileDeckCollection {
  return {
    sets: readArray(collection, "sets").map((value) => {
      const item = requireRecord(value, INVALID_DECK_RESPONSE);
      return {
        set: normalizeDeckSetSummary(item.set),
        ownedPrintingCount: readNumber(item, "owned_printing_count", INVALID_DECK_RESPONSE),
        cardCount: readNullableNumber(item, "card_count")
      };
    }),
    priceCurrency: collection.price_currency === "eur" ? "eur" : "usd",
    value: readString(collection, "value", INVALID_DECK_RESPONSE),
    unpricedCardCount: readNumber(collection, "unpriced_card_count", INVALID_DECK_RESPONSE),
    pricesSyncedAt: readNullableString(collection, "prices_synced_at")
  };
}

function normalizeSeasonDeckSummary(value: unknown): SeasonDeckSummary {
  const deck = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    id: readString(deck, "id", INVALID_DECK_RESPONSE),
    seasonId: readString(deck, "season_id", INVALID_DECK_RESPONSE),
    ownerUserId: readString(deck, "owner_user_id", INVALID_DECK_RESPONSE),
    name: readString(deck, "name", INVALID_DECK_RESPONSE),
    minimumLegalCardCount: readNumber(deck, "minimum_legal_card_count", INVALID_DECK_RESPONSE),
    maxCopiesPerCard: readNullableNumber(deck, "max_copies_per_card"),
    cardCount: readNumber(deck, "card_count", INVALID_DECK_RESPONSE),
    position: readNumber(deck, "position", INVALID_DECK_RESPONSE),
    representativeCard:
      deck.representative_card === null || deck.representative_card === undefined
        ? null
        : normalizeDeckCardSummary(deck.representative_card),
    coverCardPrintingId: readNullableString(deck, "cover_card_printing_id"),
    colorIdentity: readStringArray(deck, "color_identity", INVALID_DECK_RESPONSE),
    keyCards: readArray(deck, "key_cards").map(normalizeDeckCardSummary),
    manaCurve: readArray(deck, "mana_curve").map((count) => (typeof count === "number" ? count : 0)),
    stats: normalizeSeasonDeckStats(readRecord(deck, "stats")),
    createdAt: readString(deck, "created_at", INVALID_DECK_RESPONSE),
    updatedAt: readString(deck, "updated_at", INVALID_DECK_RESPONSE)
  };
}

export function normalizeSeasonDeckStats(stats: Record<string, unknown>): SeasonDeckStats {
  return {
    matchesPlayed: readNullableNumber(stats, "matches_played") ?? 0,
    matchWins: readNullableNumber(stats, "match_wins") ?? 0,
    matchLosses: readNullableNumber(stats, "match_losses") ?? 0,
    gameWins: readNullableNumber(stats, "game_wins") ?? 0,
    gameLosses: readNullableNumber(stats, "game_losses") ?? 0,
    matchWinRate: readNullableString(stats, "match_win_rate"),
    gameWinRate: readNullableString(stats, "game_win_rate"),
    lastPlayedAt: readNullableString(stats, "last_played_at")
  };
}

function normalizeDeckCardUsage(value: unknown): DeckCardUsage {
  const deck = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    deckId: readString(deck, "id", INVALID_DECK_RESPONSE),
    name: readString(deck, "name", INVALID_DECK_RESPONSE),
    copyCount: readNumber(deck, "copy_count", INVALID_DECK_RESPONSE)
  };
}

function normalizeSeasonDeckDetail(value: unknown): SeasonDeckDetail {
  const deck = requireRecord(value, INVALID_DECK_RESPONSE);
  const summary = normalizeSeasonDeckSummary(deck);
  const groups = readRequiredArray(deck, "groups").map(normalizeSeasonDeckCardGroup);
  requireAllDeckCards(groups, summary.cardCount);
  return {
    ...summary,
    hasMinimumSizeWarning: readBoolean(deck, "has_minimum_size_warning"),
    minimumSizeShortfall: readNumber(deck, "minimum_size_shortfall", INVALID_DECK_RESPONSE),
    hasOwnershipWarnings: readBoolean(deck, "has_ownership_warnings"),
    hasCopyLimitWarnings: readBoolean(deck, "has_copy_limit_warnings"),
    groups,
    version: readString(deck, "version", INVALID_DECK_RESPONSE),
    matches: readArray(deck, "matches").map(normalizeSeasonDeckMatch)
  };
}

export function normalizeSeasonDeckMatch(value: unknown): SeasonDeckMatch {
  const match = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    matchId: readString(match, "match_id", INVALID_DECK_RESPONSE),
    weekNumber: readNumber(match, "week_number", INVALID_DECK_RESPONSE),
    isPlayoff: readBoolean(match, "is_playoff"),
    opponentDisplayName: readString(match, "opponent_display_name", INVALID_DECK_RESPONSE),
    won: readBoolean(match, "won"),
    gameWins: readNumber(match, "game_wins", INVALID_DECK_RESPONSE),
    gameLosses: readNumber(match, "game_losses", INVALID_DECK_RESPONSE),
    playedAt: readString(match, "played_at", INVALID_DECK_RESPONSE)
  };
}

// A deck save replaces the whole deck, so saving a list that loaded with cards missing would delete them (#427).
function requireAllDeckCards(groups: ProfileDeckCardGroup[], cardCount: number): void {
  const listedCount = groups.reduce((total, group) => total + group.selectedCards.length, 0);
  if (listedCount !== cardCount || groups.some((group) => group.selectedCards.length !== group.totalQuantity)) {
    throw new Error(INVALID_DECK_RESPONSE);
  }
}

function normalizeProfileDeckCardGroup(value: unknown): ProfileDeckCardGroup {
  const group = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    name: readString(group, "name", INVALID_DECK_RESPONSE),
    representativeCard: normalizeDeckCardSummary(group.representative_card),
    totalQuantity: readNumber(group, "total_quantity", INVALID_DECK_RESPONSE),
    ownedQuantity: readNumber(group, "owned_quantity", INVALID_DECK_RESPONSE),
    uncoveredQuantity: readNumber(group, "uncovered_quantity", INVALID_DECK_RESPONSE),
    hasOwnershipWarning: readBoolean(group, "has_ownership_warning"),
    selectedCards: readRequiredArray(group, "selected_cards").map(normalizeDeckSelectedCard)
  };
}

function normalizeSeasonDeckCardGroup(value: unknown): SeasonDeckCardGroup {
  const group = requireRecord(value, INVALID_DECK_RESPONSE);
  const normalized = normalizeProfileDeckCardGroup(group);
  return {
    ...normalized,
    allowedQuantity: readNullableNumber(group, "allowed_quantity"),
    excessQuantity: readNumber(group, "excess_quantity", INVALID_DECK_RESPONSE),
    hasCopyLimitWarning: readBoolean(group, "has_copy_limit_warning")
  };
}

function normalizeDeckSelectedCard(value: unknown): DeckSelectedCard {
  const selectedCard = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    selectedCardId: readString(selectedCard, "selected_card_id", INVALID_DECK_RESPONSE),
    card: normalizeDeckCardSummary(selectedCard.card),
    isOwned: readBoolean(selectedCard, "is_owned"),
    hasOwnershipWarning: readBoolean(selectedCard, "has_ownership_warning")
  };
}

function normalizeDeckSetSummary(value: unknown): DeckSetSummary {
  const set = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    id: readString(set, "id", INVALID_DECK_RESPONSE),
    code: readString(set, "code", INVALID_DECK_RESPONSE),
    name: readString(set, "name", INVALID_DECK_RESPONSE),
    releasedAt: readNullableString(set, "released_at"),
    iconSvgUri: readNullableString(set, "icon_svg_uri"),
    groupCode: readNullableString(set, "group_code"),
    groupName: readNullableString(set, "group_name")
  };
}

function normalizeDeckCardSummary(value: unknown): DeckCardSummary {
  const card = requireRecord(value, INVALID_DECK_RESPONSE);
  return {
    id: readString(card, "id", INVALID_DECK_RESPONSE),
    name: readString(card, "name", INVALID_DECK_RESPONSE),
    set: normalizeDeckSetSummary(card.set),
    collectorNumber: readString(card, "collector_number", INVALID_DECK_RESPONSE),
    rarity: readNullableString(card, "rarity"),
    manaCost: readNullableString(card, "mana_cost"),
    cmc: readNullableNumeric(card, "cmc"),
    colors: readStringArray(card, "colors", INVALID_DECK_RESPONSE),
    typeLine: readNullableString(card, "type_line"),
    oracleText: readNullableString(card, "oracle_text"),
    imageUris: readRecord(card, "image_uris")
  };
}

function requireRecord(value: unknown, errorMessage: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(errorMessage);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const fieldValue = value[field];
  return isRecord(fieldValue) ? fieldValue : {};
}

function readArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue) ? fieldValue : [];
}

function readRequiredArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  if (!Array.isArray(fieldValue)) {
    throw new Error(INVALID_DECK_RESPONSE);
  }
  return fieldValue;
}

function readStringArray(
  value: Record<string, unknown>,
  field: string,
  errorMessage: string
): string[] {
  const items = readArray(value, field);
  if (items.some((item) => typeof item !== "string")) {
    throw new Error(errorMessage);
  }
  return items as string[];
}

function readString(value: Record<string, unknown>, field: string, errorMessage: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNullableString(value: Record<string, unknown>, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}

function readNumber(value: Record<string, unknown>, field: string, errorMessage: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNullableNumber(value: Record<string, unknown>, field: string): number | null {
  const fieldValue = value[field];
  return typeof fieldValue === "number" ? fieldValue : null;
}

// Reads a number the API may send as a decimal string ("3", "2.0").
function readNullableNumeric(value: Record<string, unknown>, field: string): number | null {
  const fieldValue = value[field];
  if (typeof fieldValue === "number") {
    return fieldValue;
  }
  if (typeof fieldValue !== "string" || fieldValue.trim() === "") {
    return null;
  }
  const parsed = Number(fieldValue);
  return Number.isFinite(parsed) ? parsed : null;
}

function readBoolean(value: Record<string, unknown>, field: string): boolean {
  return value[field] === true;
}

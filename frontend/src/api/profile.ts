import { apiFetch } from "./client";
import {
  normalizeSeasonDeckMatch,
  normalizeSeasonDeckStats,
  type SeasonDeckMatch,
  type SeasonDeckStats
} from "./decks";
import type { CardFinish } from "./vault";

const INVALID_PROFILE_RESPONSE = "Invalid profile response.";

export type ProfileCurrentSeasonState = "current" | "upcoming" | "not_participating" | "none";

export interface ProfileTitleOption {
  id: string;
  name: string;
}

export interface ProfileSetSummary {
  id: string;
  code: string;
  name: string;
}

export interface ProfileOpponentSummary {
  userId: string;
  username: string;
  displayName: string | null;
  // This week's match, listed in seasonProgress.matches.
  matchId: string;
}

export interface ProfileCurrentSeason {
  state: ProfileCurrentSeasonState;
  seasonId: string | null;
  seasonName: string | null;
  allowedSet: ProfileSetSummary | null;
  allowedSetDisplay: string | null;
  startDate: string | null;
  deckSize: number | null;
  participantLimit: number | null;
  currentRecord: string | null;
  currentStanding: string | null;
  currentWinRate: string | null;
  packsRemaining: string | null;
  // packsRemaining as numbers, for the Season tab's meter (#707).
  remainingPacks: number | null;
  remainingCards: number | null;
  seasonPackCount: number | null;
  opponent: ProfileOpponentSummary | null;
  hasBye: boolean;
  message: string | null;
  // Only for a player in the current season.
  seasonProgress: ProfileSeasonProgress | null;
  // The season running now, for a player who joined only the next one (#791, D-228).
  runningSeasonName: string | null;
}

export interface ProfileSeasonMatch {
  matchId: string;
  roundLabel: string;
  isPlayoff: boolean;
  isBye: boolean;
  // None for a bye.
  opponentDisplayName: string | null;
  // None until the result counts.
  result: ProfileMatchOutcome | null;
  isForfeit: boolean;
  gameWins: number | null;
  gameLosses: number | null;
  // None for a forfeit.
  deckName: string | null;
  // The deck's name now, after a rename (#466); none once the deck is gone.
  currentDeckName: string | null;
}

export interface ProfileSeasonTrendPoint {
  roundLabel: string;
  isPlayoff: boolean;
  // The season's match record after this week.
  matchWins: number;
  matchLosses: number;
  matchWinRate: string;
  // This week's games; a forfeit plays none.
  gameWins: number;
  gameLosses: number;
  isForfeit: boolean;
}

// The player's current season so far; playoffs and forfeits count, forfeit games do not.
export interface ProfileSeasonProgress {
  // Regular-season weeks then playoff rounds, oldest first.
  matches: ProfileSeasonMatch[];
  currentStreakResult: ProfileMatchOutcome | null;
  currentStreak: number;
  bestWinStreak: number;
  // One point per played week, oldest first.
  trend: ProfileSeasonTrendPoint[];
  record: SeasonDeckStats;
  // The deck on the latest submission this season.
  currentDeck: { deckId: string; name: string; stats: SeasonDeckStats } | null;
  // Distinct card names; none when the season has no sets.
  poolProgress: { ownedCardNames: number; totalCardNames: number } | null;
}

export interface ProfileLeagueStats {
  careerWins: number;
  careerLosses: number;
  careerWinRate: string;
  mostWinsInASeason: number;
  bestRegularSeasonFinish: string | null;
  longestWinStreak: number;
}

export interface ProfilePlayoffStats {
  appearances: number;
  wins: number;
  losses: number;
  winRate: string;
  championships: number;
  bestPlayoffFinish: string | null;
}

export interface ProfileVaultSummary {
  cardsAvailable: number;
  uniquePrintings: number;
  cardsAvailableDisplay: string;
  decksCreated: number;
  totalVaultValueDisplay: string;
}

export type ProfileMatchOutcome = "W" | "L";

// Across all seasons, playoffs included.
export interface ProfileStreak {
  // Oldest first.
  recentResults: ProfileMatchOutcome[];
  currentStreakResult: ProfileMatchOutcome | null;
  currentStreak: number;
  bestWinStreak: number;
  worstLosingStreak: number;
}

export interface ProfileRecentMatch {
  matchId: string;
  seasonId: string;
  seasonName: string;
  roundLabel: string;
  isPlayoff: boolean;
  opponentDisplayName: string;
  won: boolean;
  isForfeit: boolean;
  gameWins: number;
  gameLosses: number;
  // None for a forfeit.
  deckName: string | null;
  // The deck's name now, after a rename (#466); none once the deck is gone.
  currentDeckName: string | null;
}

export interface ProfileSeasonHistoryRow {
  seasonId: string;
  seasonName: string;
  setName: string | null;
  setCode: string | null;
  finish: string | null;
  matchWins: number;
  matchLosses: number;
  gameWins: number;
  gameLosses: number;
  matchWinRate: string | null;
  gameWinRate: string | null;
  playoffResult: string | null;
}

export interface ProfileLeagueInsights {
  // W, U, B, R, G, or C for colorless.
  mostPlayedColor: string | null;
  mostPlayedColorMatches: number;
  toughestOpponent: { userId: string; displayName: string; wins: number; losses: number } | null;
  sweepRate: string | null;
  sweeps: number;
  sweepMatches: number;
}

// The most-played season deck, which is also the most-played deck insight.
export interface ProfileDeckRecord {
  // Null once the deck is deleted; its matches stay under the name they kept.
  deckId: string | null;
  seasonId: string;
  seasonName: string | null;
  name: string | null;
  // The name its last result kept, when the deck has been renamed since.
  playedAs: string | null;
  representativeCard: { name: string; imageUris: Record<string, unknown> } | null;
  stats: SeasonDeckStats;
  matches: SeasonDeckMatch[];
}

export interface ProfileSeasonDetail {
  seasonId: string;
  seasonName: string;
  allowedSet: ProfileSetSummary | null;
  allowedSetDisplay: string | null;
  // Once the regular season is finalized.
  finalStanding: string | null;
  playoffResult: string | null;
  poolCards: number;
  seasonPackCount: number;
  seasonProgress: ProfileSeasonProgress;
  // Most played first.
  decksUsed: ProfileDeckRecord[];
}

export interface ProfileDeckSpotlight {
  // Null once the deck is deleted; it can still be the most played (#511).
  deckId: string | null;
  seasonId: string;
  seasonName: string | null;
  name: string | null;
  representativeCard: { name: string; imageUris: Record<string, unknown> } | null;
  colorIdentity: string[];
  stats: SeasonDeckStats;
}

export interface ProfileVaultOwner {
  id: string;
  username: string;
  displayName: string | null;
}

export interface ProfileVaultCard {
  id: string;
  name: string;
  set: ProfileSetSummary & {
    releasedAt: string | null;
    iconSvgUri: string | null;
    groupCode: string | null;
    groupName: string | null;
  };
  collectorNumber: string;
  rarity: string | null;
  manaCost: string | null;
  cmc: string | null;
  // The saved colors the color filters read, never worked out from the mana cost (#835).
  colors: string[];
  typeLine: string | null;
  oracleText: string | null;
  imageUris: Record<string, unknown>;
  // The finishes the printing comes in, for Change finish (#577).
  finishes: string[];
}

// Copies of a card that one running season's pool holds; together they make up the floor.
export interface ProfileVaultSeasonHold {
  seasonId: string;
  seasonName: string;
  quantity: number;
}

export interface ProfileVaultEntry {
  id: string;
  ownerUserId: string;
  card: ProfileVaultCard;
  // One row per printing and finish (#577); season-held copies keep their Season Pool finish.
  finish: CardFinish;
  personalQuantity: number;
  seasonFloorQuantity: number;
  seasonHolds: ProfileVaultSeasonHold[];
  totalQuantity: number;
  updatedAt: string;
}

export interface ProfileVaultDetail {
  owner: ProfileVaultOwner;
  items: ProfileVaultEntry[];
  // Sent back with the next save; the server refuses it (409) if the Vault changed since.
  version: string | null;
}

export interface SaveProfileVaultItem {
  cardPrintingId: string;
  finish: CardFinish;
  personalQuantity: number;
}

// The currency card prices show in; each uses Scryfall's own price, with no conversion.
export type PriceCurrency = "usd" | "eur";

export interface ProfileDetail {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  // IANA zone name; null means the browser's zone.
  timezone: string | null;
  priceCurrency: PriceCurrency;
  selectedTitle: ProfileTitleOption | null;
  availableTitles: ProfileTitleOption[];
  currentSeason: ProfileCurrentSeason;
  leagueStats: ProfileLeagueStats;
  playoffStats: ProfilePlayoffStats;
  vaultSummary: ProfileVaultSummary;
  streak: ProfileStreak;
  // Newest first.
  recentMatches: ProfileRecentMatch[];
  // Oldest first; also the win-rate trend, one point per season.
  seasonHistory: ProfileSeasonHistoryRow[];
  leagueInsights: ProfileLeagueInsights;
  deckSpotlight: ProfileDeckSpotlight | null;
}

export interface UpdateProfilePayload {
  username?: string;
  selectedTitleId?: string | null;
  // null clears it; leaving it out leaves it unchanged.
  timezone?: string | null;
  priceCurrency?: PriceCurrency;
}

export async function loadProfile(): Promise<ProfileDetail> {
  const response = await apiFetch<unknown>("/profile/me");
  return normalizeProfileEnvelope(response);
}

// The profile's Season tab: one season the player is an active member of (#707).
export async function loadProfileSeason(seasonId: string): Promise<ProfileSeasonDetail> {
  const response = await apiFetch<unknown>(`/profile/me/seasons/${encodeURIComponent(seasonId)}`);
  return normalizeProfileSeasonDetail(response);
}

// The profile's Decks tab: every season deck with a counted match, last played first (#707).
export async function loadProfileSeasonDecks(): Promise<ProfileDeckRecord[]> {
  const response = requireRecord(
    await apiFetch<unknown>("/profile/me/season-decks"),
    INVALID_PROFILE_RESPONSE
  );
  return readArray(response, "decks").map(normalizeDeckRecord);
}

// The app shell's own loads, when a signed-in period starts and after joining or leaving a season: the
// same request, as its own export so app tests that queue fetch responses in call order can leave it out
// (tests/setup.ts).
export function loadSignInProfile(): Promise<ProfileDetail> {
  return loadProfile();
}

export async function updateProfile(payload: UpdateProfilePayload): Promise<ProfileDetail> {
  const body: Record<string, unknown> = {};

  if ("username" in payload) {
    body.username = payload.username;
  }

  if ("selectedTitleId" in payload) {
    body.selected_title_id = payload.selectedTitleId ?? null;
  }

  if ("timezone" in payload) {
    body.timezone = payload.timezone ?? null;
  }

  if (payload.priceCurrency !== undefined) {
    body.price_currency = payload.priceCurrency;
  }

  const response = await apiFetch<unknown>("/profile/me", {
    body,
    method: "PATCH"
  });
  return normalizeProfileEnvelope(response);
}

export async function loadProfileVault(): Promise<ProfileVaultDetail> {
  const response = await apiFetch<unknown>("/profile/me/vault");
  return normalizeProfileVaultEnvelope(response);
}

export async function saveProfileVault(
  items: SaveProfileVaultItem[],
  vaultVersion: string | null
): Promise<ProfileVaultDetail> {
  const response = await apiFetch<unknown>("/profile/me/vault", {
    body: {
      items: items.map((item) => ({
        card_printing_id: item.cardPrintingId,
        finish: item.finish,
        personal_quantity: item.personalQuantity
      })),
      vault_version: vaultVersion
    },
    method: "PUT"
  });
  return normalizeProfileVaultEnvelope(response);
}

export async function uploadProfileAvatar(file: File): Promise<ProfileDetail> {
  const response = await apiFetch<unknown>("/profile/me/avatar", {
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream" },
    method: "PUT"
  });

  return normalizeProfileEnvelope(response);
}

export async function removeProfileAvatar(): Promise<ProfileDetail> {
  const response = await apiFetch<unknown>("/profile/me/avatar", { method: "DELETE" });
  return normalizeProfileEnvelope(response);
}

function normalizeProfileEnvelope(response: unknown): ProfileDetail {
  const body = requireRecord(response, INVALID_PROFILE_RESPONSE);
  return normalizeProfile(body.profile);
}

export function normalizeProfileVaultEnvelope(response: unknown): ProfileVaultDetail {
  const body = requireRecord(response, INVALID_PROFILE_RESPONSE);
  return normalizeProfileVault(body.vault);
}

function normalizeProfile(value: unknown): ProfileDetail {
  const profile = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    id: readString(profile, "id", INVALID_PROFILE_RESPONSE),
    username: readString(profile, "username", INVALID_PROFILE_RESPONSE),
    displayName: readNullableString(profile, "display_name"),
    avatarUrl: readNullableString(profile, "avatar_url"),
    timezone: readNullableString(profile, "timezone"),
    // USD is every account's default.
    priceCurrency: profile.price_currency === "eur" ? "eur" : "usd",
    selectedTitle: normalizeNullableTitleOption(profile.selected_title),
    availableTitles: readArray(profile, "available_titles").map(normalizeTitleOption),
    currentSeason: normalizeCurrentSeason(profile.current_season),
    leagueStats: normalizeLeagueStats(profile.league_stats),
    playoffStats: normalizePlayoffStats(profile.playoff_stats),
    vaultSummary: normalizeVaultSummary(profile.vault_summary),
    streak: normalizeStreak(readRecord(profile, "streak")),
    recentMatches: readArray(profile, "recent_matches").map(normalizeRecentMatch),
    seasonHistory: readArray(profile, "season_history").map(normalizeSeasonHistoryRow),
    leagueInsights: normalizeLeagueInsights(readRecord(profile, "league_insights")),
    deckSpotlight: isRecord(profile.deck_spotlight)
      ? normalizeDeckSpotlight(profile.deck_spotlight)
      : null
  };
}

function normalizeStreak(streak: Record<string, unknown>): ProfileStreak {
  return {
    recentResults: readArray(streak, "recent_results").map(readMatchOutcome),
    currentStreakResult: readNullableMatchOutcome(streak.current_streak_result),
    currentStreak: readNullableNumber(streak, "current_streak") ?? 0,
    bestWinStreak: readNullableNumber(streak, "best_win_streak") ?? 0,
    worstLosingStreak: readNullableNumber(streak, "worst_losing_streak") ?? 0
  };
}

function readMatchOutcome(value: unknown): ProfileMatchOutcome {
  if (value === "W" || value === "L") {
    return value;
  }
  throw new Error(INVALID_PROFILE_RESPONSE);
}

function readNullableMatchOutcome(value: unknown): ProfileMatchOutcome | null {
  return value === null || value === undefined ? null : readMatchOutcome(value);
}

function normalizeRecentMatch(value: unknown): ProfileRecentMatch {
  const match = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    matchId: readString(match, "match_id", INVALID_PROFILE_RESPONSE),
    seasonId: readString(match, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readString(match, "season_name", INVALID_PROFILE_RESPONSE),
    roundLabel: readString(match, "round_label", INVALID_PROFILE_RESPONSE),
    isPlayoff: match.is_playoff === true,
    opponentDisplayName: readString(match, "opponent_display_name", INVALID_PROFILE_RESPONSE),
    won: match.won === true,
    isForfeit: match.is_forfeit === true,
    gameWins: readNumber(match, "game_wins", INVALID_PROFILE_RESPONSE),
    gameLosses: readNumber(match, "game_losses", INVALID_PROFILE_RESPONSE),
    deckName: readNullableString(match, "deck_name"),
    currentDeckName: readNullableString(match, "current_deck_name")
  };
}

function normalizeSeasonHistoryRow(value: unknown): ProfileSeasonHistoryRow {
  const row = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    seasonId: readString(row, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readString(row, "season_name", INVALID_PROFILE_RESPONSE),
    setName: readNullableString(row, "set_name"),
    setCode: readNullableString(row, "set_code"),
    finish: readNullableString(row, "finish"),
    matchWins: readNumber(row, "match_wins", INVALID_PROFILE_RESPONSE),
    matchLosses: readNumber(row, "match_losses", INVALID_PROFILE_RESPONSE),
    gameWins: readNumber(row, "game_wins", INVALID_PROFILE_RESPONSE),
    gameLosses: readNumber(row, "game_losses", INVALID_PROFILE_RESPONSE),
    matchWinRate: readNullableString(row, "match_win_rate"),
    gameWinRate: readNullableString(row, "game_win_rate"),
    playoffResult: readNullableString(row, "playoff_result")
  };
}

function normalizeLeagueInsights(insights: Record<string, unknown>): ProfileLeagueInsights {
  const opponent = insights.toughest_opponent;
  return {
    mostPlayedColor: readNullableString(insights, "most_played_color"),
    mostPlayedColorMatches: readNullableNumber(insights, "most_played_color_matches") ?? 0,
    toughestOpponent: isRecord(opponent)
      ? {
          userId: readString(opponent, "user_id", INVALID_PROFILE_RESPONSE),
          displayName: readString(opponent, "display_name", INVALID_PROFILE_RESPONSE),
          wins: readNumber(opponent, "wins", INVALID_PROFILE_RESPONSE),
          losses: readNumber(opponent, "losses", INVALID_PROFILE_RESPONSE)
        }
      : null,
    sweepRate: readNullableString(insights, "sweep_rate"),
    sweeps: readNullableNumber(insights, "sweeps") ?? 0,
    sweepMatches: readNullableNumber(insights, "sweep_matches") ?? 0
  };
}

function normalizeDeckCard(card: unknown): ProfileDeckSpotlight["representativeCard"] {
  return isRecord(card)
    ? { name: readString(card, "name", INVALID_PROFILE_RESPONSE), imageUris: readRecord(card, "image_uris") }
    : null;
}

function normalizeDeckRecord(value: unknown): ProfileDeckRecord {
  const deck = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    deckId: readNullableString(deck, "deck_id"),
    seasonId: readString(deck, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readNullableString(deck, "season_name"),
    name: readNullableString(deck, "name"),
    playedAs: readNullableString(deck, "played_as"),
    representativeCard: normalizeDeckCard(deck.representative_card),
    stats: normalizeSeasonDeckStats(readRecord(deck, "stats")),
    matches: readArray(deck, "matches").map(normalizeSeasonDeckMatch)
  };
}

function normalizeProfileSeasonDetail(value: unknown): ProfileSeasonDetail {
  const envelope = requireRecord(value, INVALID_PROFILE_RESPONSE);
  const season = readRecord(envelope, "season");
  return {
    seasonId: readString(season, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readString(season, "season_name", INVALID_PROFILE_RESPONSE),
    allowedSet: normalizeNullableSet(season.allowed_set),
    allowedSetDisplay: readNullableString(season, "allowed_set_display"),
    finalStanding: readNullableString(season, "final_standing"),
    playoffResult: readNullableString(season, "playoff_result"),
    poolCards: readNumber(season, "pool_cards", INVALID_PROFILE_RESPONSE),
    seasonPackCount: readNumber(season, "season_pack_count", INVALID_PROFILE_RESPONSE),
    seasonProgress: normalizeSeasonProgress(readRecord(season, "season_progress")),
    decksUsed: readArray(season, "decks_used").map(normalizeDeckRecord)
  };
}

function normalizeDeckSpotlight(spotlight: Record<string, unknown>): ProfileDeckSpotlight {
  const card = spotlight.representative_card;
  return {
    deckId: readNullableString(spotlight, "deck_id"),
    seasonId: readString(spotlight, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readNullableString(spotlight, "season_name"),
    name: readNullableString(spotlight, "name"),
    representativeCard: normalizeDeckCard(card),
    colorIdentity: readArray(spotlight, "color_identity").filter(
      (color): color is string => typeof color === "string"
    ),
    stats: normalizeSeasonDeckStats(readRecord(spotlight, "stats"))
  };
}

function normalizeProfileVault(value: unknown): ProfileVaultDetail {
  const vault = requireRecord(value, INVALID_PROFILE_RESPONSE);
  const owner = requireRecord(vault.owner, INVALID_PROFILE_RESPONSE);
  return {
    owner: {
      id: readString(owner, "id", INVALID_PROFILE_RESPONSE),
      username: readString(owner, "username", INVALID_PROFILE_RESPONSE),
      displayName: readNullableString(owner, "display_name")
    },
    items: readArray(vault, "items").map(normalizeProfileVaultEntry),
    version: readNullableString(vault, "vault_version")
  };
}

function normalizeProfileVaultEntry(value: unknown): ProfileVaultEntry {
  const entry = requireRecord(value, INVALID_PROFILE_RESPONSE);
  const card = requireRecord(entry.card, INVALID_PROFILE_RESPONSE);
  const set = requireRecord(card.set, INVALID_PROFILE_RESPONSE);
  return {
    id: readString(entry, "id", INVALID_PROFILE_RESPONSE),
    ownerUserId: readString(entry, "owner_user_id", INVALID_PROFILE_RESPONSE),
    card: {
      id: readString(card, "id", INVALID_PROFILE_RESPONSE),
      name: readString(card, "name", INVALID_PROFILE_RESPONSE),
      set: {
        id: readString(set, "id", INVALID_PROFILE_RESPONSE),
        code: readString(set, "code", INVALID_PROFILE_RESPONSE),
        name: readString(set, "name", INVALID_PROFILE_RESPONSE),
        releasedAt: readNullableString(set, "released_at"),
        iconSvgUri: readNullableString(set, "icon_svg_uri"),
        groupCode: readNullableString(set, "group_code"),
        groupName: readNullableString(set, "group_name")
      },
      collectorNumber: readString(card, "collector_number", INVALID_PROFILE_RESPONSE),
      rarity: readNullableString(card, "rarity"),
      manaCost: readNullableString(card, "mana_cost"),
      cmc: readNullableString(card, "cmc"),
      colors: readArray(card, "colors").filter((color): color is string => typeof color === "string"),
      typeLine: readNullableString(card, "type_line"),
      oracleText: readNullableString(card, "oracle_text"),
      imageUris: readRecord(card, "image_uris"),
      finishes: readArray(card, "finishes").filter((finish): finish is string => typeof finish === "string")
    },
    finish: readCardFinish(entry, "finish"),
    personalQuantity: readNumber(entry, "personal_quantity", INVALID_PROFILE_RESPONSE),
    seasonFloorQuantity: readNumber(entry, "season_floor_quantity", INVALID_PROFILE_RESPONSE),
    seasonHolds: readArray(entry, "season_holds").map(normalizeProfileVaultSeasonHold),
    totalQuantity: readNumber(entry, "total_quantity", INVALID_PROFILE_RESPONSE),
    updatedAt: readString(entry, "updated_at", INVALID_PROFILE_RESPONSE)
  };
}

function normalizeProfileVaultSeasonHold(value: unknown): ProfileVaultSeasonHold {
  const hold = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    seasonId: readString(hold, "season_id", INVALID_PROFILE_RESPONSE),
    seasonName: readString(hold, "season_name", INVALID_PROFILE_RESPONSE),
    quantity: readNumber(hold, "quantity", INVALID_PROFILE_RESPONSE)
  };
}

function normalizeTitleOption(value: unknown): ProfileTitleOption {
  const option = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    id: readString(option, "id", INVALID_PROFILE_RESPONSE),
    name: readString(option, "name", INVALID_PROFILE_RESPONSE)
  };
}

function normalizeNullableTitleOption(value: unknown): ProfileTitleOption | null {
  return isRecord(value) ? normalizeTitleOption(value) : null;
}

function normalizeOpponent(value: unknown): ProfileOpponentSummary {
  const opponent = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    userId: readString(opponent, "user_id", INVALID_PROFILE_RESPONSE),
    username: readString(opponent, "username", INVALID_PROFILE_RESPONSE),
    displayName: readNullableString(opponent, "display_name"),
    matchId: readString(opponent, "match_id", INVALID_PROFILE_RESPONSE)
  };
}

function normalizeNullableSet(value: unknown): ProfileSetSummary | null {
  if (!isRecord(value)) {
    return null;
  }

  return {
    id: readString(value, "id", INVALID_PROFILE_RESPONSE),
    code: readString(value, "code", INVALID_PROFILE_RESPONSE),
    name: readString(value, "name", INVALID_PROFILE_RESPONSE)
  };
}

function normalizeCurrentSeason(value: unknown): ProfileCurrentSeason {
  const season = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    state: readCurrentSeasonState(season, "state"),
    seasonId: readNullableString(season, "season_id"),
    seasonName: readNullableString(season, "season_name"),
    allowedSet: normalizeNullableSet(season.allowed_set),
    allowedSetDisplay: readNullableString(season, "allowed_set_display"),
    startDate: readNullableString(season, "start_date"),
    deckSize: readNullableNumber(season, "deck_size"),
    participantLimit: readNullableNumber(season, "participant_limit"),
    currentRecord: readNullableString(season, "current_record"),
    currentStanding: readNullableString(season, "current_standing"),
    currentWinRate: readNullableString(season, "current_win_rate"),
    packsRemaining: readNullableString(season, "packs_remaining"),
    remainingPacks: readNullableNumber(season, "remaining_packs"),
    remainingCards: readNullableNumber(season, "remaining_cards"),
    seasonPackCount: readNullableNumber(season, "season_pack_count"),
    opponent: isRecord(season.opponent) ? normalizeOpponent(season.opponent) : null,
    hasBye: season.has_bye === true,
    message: readNullableString(season, "message"),
    seasonProgress: isRecord(season.season_progress)
      ? normalizeSeasonProgress(season.season_progress)
      : null,
    runningSeasonName: readNullableString(season, "running_season_name")
  };
}

function normalizeSeasonProgress(progress: Record<string, unknown>): ProfileSeasonProgress {
  const deck = progress.current_deck;
  const pool = progress.pool_progress;
  return {
    matches: readArray(progress, "matches").map(normalizeSeasonMatch),
    currentStreakResult: readNullableMatchOutcome(progress.current_streak_result),
    currentStreak: readNullableNumber(progress, "current_streak") ?? 0,
    bestWinStreak: readNullableNumber(progress, "best_win_streak") ?? 0,
    trend: readArray(progress, "trend").map(normalizeSeasonTrendPoint),
    record: normalizeSeasonDeckStats(readRecord(progress, "record")),
    currentDeck: isRecord(deck)
      ? {
          deckId: readString(deck, "deck_id", INVALID_PROFILE_RESPONSE),
          name: readString(deck, "name", INVALID_PROFILE_RESPONSE),
          stats: normalizeSeasonDeckStats(readRecord(deck, "stats"))
        }
      : null,
    poolProgress: isRecord(pool)
      ? {
          ownedCardNames: readNumber(pool, "owned_card_names", INVALID_PROFILE_RESPONSE),
          totalCardNames: readNumber(pool, "total_card_names", INVALID_PROFILE_RESPONSE)
        }
      : null
  };
}

function normalizeSeasonMatch(value: unknown): ProfileSeasonMatch {
  const match = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    matchId: readString(match, "match_id", INVALID_PROFILE_RESPONSE),
    roundLabel: readString(match, "round_label", INVALID_PROFILE_RESPONSE),
    isPlayoff: match.is_playoff === true,
    isBye: match.is_bye === true,
    opponentDisplayName: readNullableString(match, "opponent_display_name"),
    result: readNullableMatchOutcome(match.result),
    isForfeit: match.is_forfeit === true,
    gameWins: readNullableNumber(match, "game_wins"),
    gameLosses: readNullableNumber(match, "game_losses"),
    deckName: readNullableString(match, "deck_name"),
    currentDeckName: readNullableString(match, "current_deck_name")
  };
}

function normalizeSeasonTrendPoint(value: unknown): ProfileSeasonTrendPoint {
  const point = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    roundLabel: readString(point, "round_label", INVALID_PROFILE_RESPONSE),
    isPlayoff: point.is_playoff === true,
    matchWins: readNumber(point, "match_wins", INVALID_PROFILE_RESPONSE),
    matchLosses: readNumber(point, "match_losses", INVALID_PROFILE_RESPONSE),
    matchWinRate: readString(point, "match_win_rate", INVALID_PROFILE_RESPONSE),
    gameWins: readNumber(point, "game_wins", INVALID_PROFILE_RESPONSE),
    gameLosses: readNumber(point, "game_losses", INVALID_PROFILE_RESPONSE),
    isForfeit: point.is_forfeit === true
  };
}

function normalizeLeagueStats(value: unknown): ProfileLeagueStats {
  const stats = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    careerWins: readNumber(stats, "career_wins", INVALID_PROFILE_RESPONSE),
    careerLosses: readNumber(stats, "career_losses", INVALID_PROFILE_RESPONSE),
    careerWinRate: readString(stats, "career_win_rate", INVALID_PROFILE_RESPONSE),
    mostWinsInASeason: readNumber(stats, "most_wins_in_a_season", INVALID_PROFILE_RESPONSE),
    bestRegularSeasonFinish: readNullableString(stats, "best_regular_season_finish"),
    longestWinStreak: readNumber(stats, "longest_win_streak", INVALID_PROFILE_RESPONSE)
  };
}

function normalizePlayoffStats(value: unknown): ProfilePlayoffStats {
  const stats = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    appearances: readNumber(stats, "appearances", INVALID_PROFILE_RESPONSE),
    wins: readNumber(stats, "wins", INVALID_PROFILE_RESPONSE),
    losses: readNumber(stats, "losses", INVALID_PROFILE_RESPONSE),
    winRate: readString(stats, "win_rate", INVALID_PROFILE_RESPONSE),
    championships: readNumber(stats, "championships", INVALID_PROFILE_RESPONSE),
    bestPlayoffFinish: readNullableString(stats, "best_playoff_finish")
  };
}

function normalizeVaultSummary(value: unknown): ProfileVaultSummary {
  const summary = requireRecord(value, INVALID_PROFILE_RESPONSE);
  return {
    cardsAvailable: readNumber(summary, "cards_available", INVALID_PROFILE_RESPONSE),
    uniquePrintings: readNumber(summary, "unique_printings", INVALID_PROFILE_RESPONSE),
    cardsAvailableDisplay: readString(summary, "cards_available_display", INVALID_PROFILE_RESPONSE),
    decksCreated: readNumber(summary, "decks_created", INVALID_PROFILE_RESPONSE),
    totalVaultValueDisplay: readString(
      summary,
      "total_vault_value_display",
      INVALID_PROFILE_RESPONSE
    )
  };
}

function readCurrentSeasonState(
  value: Record<string, unknown>,
  field: string
): ProfileCurrentSeasonState {
  const fieldValue = value[field];
  if (
    fieldValue === "current" ||
    fieldValue === "upcoming" ||
    fieldValue === "not_participating" ||
    fieldValue === "none"
  ) {
    return fieldValue;
  }
  throw new Error(INVALID_PROFILE_RESPONSE);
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

function readCardFinish(value: Record<string, unknown>, field: string): CardFinish {
  const fieldValue = value[field];
  if (fieldValue === "etched" || fieldValue === "foil" || fieldValue === "nonfoil") {
    return fieldValue;
  }
  throw new Error(INVALID_PROFILE_RESPONSE);
}

function readArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue) ? fieldValue : [];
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

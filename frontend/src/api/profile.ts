import { apiFetch } from "./client";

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
  opponent: ProfileOpponentSummary | null;
  message: string | null;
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

export interface ProfileVaultOwner {
  id: string;
  username: string;
  displayName: string | null;
}

export interface ProfileVaultCard {
  id: string;
  name: string;
  set: ProfileSetSummary & { releasedAt: string | null; iconSvgUri: string | null };
  collectorNumber: string;
  rarity: string | null;
  manaCost: string | null;
  cmc: string | null;
  typeLine: string | null;
  oracleText: string | null;
  imageUris: Record<string, unknown>;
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
  personalQuantity: number;
}

export interface ProfileDetail {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  selectedTitle: ProfileTitleOption | null;
  availableTitles: ProfileTitleOption[];
  currentSeason: ProfileCurrentSeason;
  leagueStats: ProfileLeagueStats;
  playoffStats: ProfilePlayoffStats;
  vaultSummary: ProfileVaultSummary;
}

export interface UpdateProfilePayload {
  username?: string;
  selectedTitleId?: string | null;
}

export async function loadProfile(): Promise<ProfileDetail> {
  const response = await apiFetch<unknown>("/profile/me");
  return normalizeProfileEnvelope(response);
}

export async function updateProfile(payload: UpdateProfilePayload): Promise<ProfileDetail> {
  const body: Record<string, unknown> = {};

  if ("username" in payload) {
    body.username = payload.username;
  }

  if ("selectedTitleId" in payload) {
    body.selected_title_id = payload.selectedTitleId ?? null;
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
    selectedTitle: normalizeNullableTitleOption(profile.selected_title),
    availableTitles: readArray(profile, "available_titles").map(normalizeTitleOption),
    currentSeason: normalizeCurrentSeason(profile.current_season),
    leagueStats: normalizeLeagueStats(profile.league_stats),
    playoffStats: normalizePlayoffStats(profile.playoff_stats),
    vaultSummary: normalizeVaultSummary(profile.vault_summary)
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
        iconSvgUri: readNullableString(set, "icon_svg_uri")
      },
      collectorNumber: readString(card, "collector_number", INVALID_PROFILE_RESPONSE),
      rarity: readNullableString(card, "rarity"),
      manaCost: readNullableString(card, "mana_cost"),
      cmc: readNullableString(card, "cmc"),
      typeLine: readNullableString(card, "type_line"),
      oracleText: readNullableString(card, "oracle_text"),
      imageUris: readRecord(card, "image_uris")
    },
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
    displayName: readNullableString(opponent, "display_name")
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
    opponent: isRecord(season.opponent) ? normalizeOpponent(season.opponent) : null,
    message: readNullableString(season, "message")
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

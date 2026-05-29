import { apiFetch } from "./client";
import { SearchPagination } from "./cards";

export type CardFinish = "etched" | "foil" | "nonfoil";

export interface CardPoolOwner {
  id: string;
  username: string;
  displayName: string | null;
}

export interface CardPoolCard {
  id: string;
  name: string;
  set: {
    id: string;
    code: string;
    name: string;
    releasedAt: string | null;
  };
  collectorNumber: string;
  rarity: string | null;
  manaCost: string | null;
  cmc: string | null;
  typeLine: string | null;
  oracleText: string | null;
  imageUris: Record<string, unknown>;
}

export interface CardPoolEntry {
  id: string;
  seasonId: string;
  leagueId: string;
  ownerUserId: string;
  card: CardPoolCard;
  finish: CardFinish;
  quantity: number;
  updatedAt: string;
}

export interface CardPoolDetail {
  seasonId: string;
  leagueId: string;
  owner: CardPoolOwner;
  items: CardPoolEntry[];
  pagination: SearchPagination;
}

export interface LoadCardPoolRequest {
  seasonId?: string;
  leagueId?: string;
  ownerUserId: string;
  limit?: number;
  offset?: number;
}

export interface UpdateCardPoolEntryRequest {
  seasonId?: string;
  leagueId?: string;
  cardPrintingId: string;
  finish: CardFinish;
  quantity: number;
}

export async function loadCardPool({
  leagueId,
  ownerUserId,
  seasonId,
  limit = 25,
  offset = 0
}: LoadCardPoolRequest): Promise<CardPoolDetail> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const scopedSeasonId = readSeasonId(seasonId, leagueId);
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(scopedSeasonId)}/card-pools/${encodeURIComponent(
      ownerUserId
    )}?${params.toString()}`
  );
  return normalizeCardPoolEnvelope(response);
}

export async function updateCardPoolEntry({
  cardPrintingId,
  finish,
  leagueId,
  seasonId,
  quantity
}: UpdateCardPoolEntryRequest): Promise<CardPoolEntry> {
  const scopedSeasonId = readSeasonId(seasonId, leagueId);
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(scopedSeasonId)}/card-pool/entries`,
    {
      body: {
        card_printing_id: cardPrintingId,
        finish,
        quantity
      },
      method: "PUT"
    }
  );
  return normalizeCardPoolEntryEnvelope(response);
}

function normalizeCardPoolEnvelope(response: unknown): CardPoolDetail {
  const body = requireRecord(response, "Invalid card pool response.");
  return normalizeCardPoolDetail(body.pool);
}

function normalizeCardPoolDetail(value: unknown): CardPoolDetail {
  const pool = requireRecord(value, "Invalid card pool response.");
  const owner = requireRecord(pool.owner, "Invalid card pool response.");
  const seasonId = readString(pool, "season_id", "Invalid card pool response.");
  return {
    seasonId,
    leagueId: seasonId,
    owner: {
      id: readString(owner, "id", "Invalid card pool response."),
      username: readString(owner, "username", "Invalid card pool response."),
      displayName: readNullableString(owner, "display_name")
    },
    items: readArray(pool, "items").map(normalizeCardPoolEntry),
    pagination: normalizePagination(pool.pagination)
  };
}

function normalizeCardPoolEntryEnvelope(response: unknown): CardPoolEntry {
  const body = requireRecord(response, "Invalid card pool entry response.");
  return normalizeCardPoolEntry(body.entry);
}

function normalizeCardPoolEntry(value: unknown): CardPoolEntry {
  const entry = requireRecord(value, "Invalid card pool entry response.");
  const card = requireRecord(entry.card, "Invalid card pool entry response.");
  const set = requireRecord(card.set, "Invalid card pool entry response.");
  const seasonId = readString(entry, "season_id", "Invalid card pool entry response.");
  return {
    id: readString(entry, "id", "Invalid card pool entry response."),
    seasonId,
    leagueId: seasonId,
    ownerUserId: readString(entry, "owner_user_id", "Invalid card pool entry response."),
    card: {
      id: readString(card, "id", "Invalid card pool entry response."),
      name: readString(card, "name", "Invalid card pool entry response."),
      set: {
        id: readString(set, "id", "Invalid card pool entry response."),
        code: readString(set, "code", "Invalid card pool entry response."),
        name: readString(set, "name", "Invalid card pool entry response."),
        releasedAt: readNullableString(set, "released_at")
      },
      collectorNumber: readString(card, "collector_number", "Invalid card pool entry response."),
      rarity: readNullableString(card, "rarity"),
      manaCost: readNullableString(card, "mana_cost"),
      cmc: readNullableString(card, "cmc"),
      typeLine: readNullableString(card, "type_line"),
      oracleText: readNullableString(card, "oracle_text"),
      imageUris: readRecord(card, "image_uris")
    },
    finish: readCardFinish(entry, "finish", "Invalid card pool entry response."),
    quantity: readNumber(entry, "quantity", "Invalid card pool entry response."),
    updatedAt: readString(entry, "updated_at", "Invalid card pool entry response.")
  };
}

function normalizePagination(value: unknown): SearchPagination {
  const pagination = requireRecord(value, "Invalid card pool pagination response.");
  return {
    limit: readNumber(pagination, "limit", "Invalid card pool pagination response."),
    offset: readNumber(pagination, "offset", "Invalid card pool pagination response."),
    hasMore: readBoolean(pagination, "has_more")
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

function readBoolean(value: Record<string, unknown>, field: string): boolean {
  return value[field] === true;
}

function readSeasonId(seasonId: string | undefined, legacyLeagueId: string | undefined): string {
  const scopedId = seasonId ?? legacyLeagueId;
  if (!scopedId) {
    throw new Error("A season id is required.");
  }
  return scopedId;
}

function readCardFinish(
  value: Record<string, unknown>,
  field: string,
  errorMessage: string
): CardFinish {
  const fieldValue = value[field];
  if (fieldValue === "etched" || fieldValue === "foil" || fieldValue === "nonfoil") {
    return fieldValue;
  }
  throw new Error(errorMessage);
}

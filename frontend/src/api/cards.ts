import { apiFetch } from "./client";

export interface SearchPagination {
  limit: number;
  offset: number;
  hasMore: boolean;
  totalCount?: number;
}

export interface CardSetSummary {
  id: string;
  code: string;
  name: string;
  releasedAt: string | null;
  iconSvgUri: string | null;
  // The set's top-level Scryfall parent, which the set filters group by; null until synced.
  groupCode: string | null;
  groupName: string | null;
}

export interface CardSearchItem {
  id: string;
  name: string;
  set: CardSetSummary;
  collectorNumber: string;
  rarity: string | null;
  manaCost: string | null;
  cmc: string | null;
  typeLine: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  colors: string[];
  colorIdentity: string[];
  keywords: string[];
  layout: string | null;
  imageUris: Record<string, unknown>;
  finishes: string[];
}

export interface CardSearchResponse {
  items: CardSearchItem[];
  pagination: SearchPagination;
}

export type CardSearchOrder =
  | "name_asc"
  | "name_desc"
  | "collector_number_asc"
  | "collector_number_desc"
  | "mana_asc"
  | "mana_desc"
  | "rarity_asc"
  | "rarity_desc";

export interface SetSearchItem {
  id: string;
  code: string;
  name: string;
  setType: string;
  releasedAt: string | null;
  cardCount: number | null;
  iconSvgUri: string | null;
  groupCode: string | null;
  groupName: string | null;
}

export interface SetSearchResponse {
  items: SetSearchItem[];
  pagination: SearchPagination;
}

export interface SearchRequest {
  query?: string;
  setQuery?: string;
  setCodes?: string[];
  colors?: string[];
  rarities?: string[];
  rarity?: string;
  manaValues?: string[];
  manaValue?: string;
  order?: CardSearchOrder;
  limit?: number;
  offset?: number;
}

export interface SetSearchRequest {
  query?: string;
  limit?: number;
  offset?: number;
}

export interface SelectedSetSearchRequest {
  seasonId: string;
  query?: string;
  limit?: number;
  offset?: number;
}

export async function searchCards({
  colors,
  manaValue,
  manaValues,
  order,
  query,
  rarities,
  rarity,
  setCodes,
  setQuery,
  limit = 25,
  offset = 0
}: SearchRequest): Promise<CardSearchResponse> {
  const response = await apiFetch<unknown>(
    cardSearchPath({
      colors,
      manaValue,
      manaValues,
      order,
      query,
      rarities,
      rarity,
      setCodes,
      setQuery,
      limit,
      offset
    })
  );
  return normalizeCardSearchResponse(response);
}

export async function searchSets({
  query,
  limit = 25,
  offset = 0
}: SetSearchRequest): Promise<SetSearchResponse> {
  const response = await apiFetch<unknown>(searchPath("/cards/sets/search", query, limit, offset));
  return normalizeSetSearchResponse(response);
}

export async function searchSelectedSetCards({
  query,
  seasonId,
  limit = 25,
  offset = 0
}: SelectedSetSearchRequest): Promise<CardSearchResponse> {
  const response = await apiFetch<unknown>(
    selectedSetSearchPath(readSeasonId(seasonId), query, limit, offset)
  );
  return normalizeCardSearchResponse(response);
}

// One printing as card search lists it: a card's own window loads its card by id (#475).
export async function loadCard(printingId: string): Promise<CardSearchItem> {
  const response = await apiFetch<unknown>(`/cards/${encodeURIComponent(printingId)}`);
  return normalizeCardSearchItem(requireRecord(response).card);
}

function searchPath(path: string, query: string | undefined, limit: number, offset: number): string {
  const params = new URLSearchParams();
  const normalizedQuery = query?.trim();
  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return `${path}?${params.toString()}`;
}

function cardSearchPath({
  colors,
  manaValue,
  manaValues,
  order,
  query,
  rarities,
  rarity,
  setCodes,
  setQuery,
  limit = 25,
  offset = 0
}: SearchRequest): string {
  const params = new URLSearchParams();
  const normalizedQuery = query?.trim();
  const normalizedSet = setQuery?.trim();
  const normalizedSetCodes = normalizeStringFilters(setCodes ?? [], "lower");
  const normalizedColors = normalizeColorFilters(colors ?? []);
  const normalizedRarities = normalizeStringFilters(rarities ?? (rarity ? [rarity] : []), "lower");
  const normalizedManaValues = normalizeStringFilters(manaValues ?? (manaValue ? [manaValue] : []));

  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  if (normalizedSet) {
    params.set("set", normalizedSet);
  }
  if (normalizedSetCodes.length > 0) {
    params.set("sets", normalizedSetCodes.join(","));
  }
  if (normalizedColors.length > 0) {
    params.set("colors", normalizedColors.join(","));
  }
  if (normalizedRarities.length > 0) {
    params.set("rarity", normalizedRarities.join(","));
  }
  if (normalizedManaValues.length > 0) {
    params.set("mana_value", normalizedManaValues.join(","));
  }
  if (order) {
    params.set("order", order);
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return `/cards/search?${params.toString()}`;
}

function normalizeColorFilters(colors: string[]): string[] {
  const normalized: string[] = [];
  for (const color of colors) {
    const colorSymbol = color.trim().toUpperCase();
    if (colorSymbol && !normalized.includes(colorSymbol)) {
      normalized.push(colorSymbol);
    }
  }
  return normalized;
}

function normalizeStringFilters(values: string[], casing: "preserve" | "lower" = "preserve"): string[] {
  const normalized: string[] = [];
  for (const value of values) {
    const normalizedValue = casing === "lower" ? value.trim().toLowerCase() : value.trim();
    if (normalizedValue && !normalized.includes(normalizedValue)) {
      normalized.push(normalizedValue);
    }
  }
  return normalized;
}

function selectedSetSearchPath(
  seasonId: string,
  query: string | undefined,
  limit: number,
  offset: number
): string {
  const params = new URLSearchParams();
  const normalizedQuery = query?.trim();
  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return `/seasons/${encodeURIComponent(seasonId)}/selected-set/cards?${params.toString()}`;
}

function readSeasonId(seasonId: string): string {
  if (!seasonId) {
    throw new Error("A season id is required.");
  }
  return seasonId;
}

function normalizeCardSearchResponse(response: unknown): CardSearchResponse {
  const body = requireRecord(response);
  return {
    items: readArray(body, "items").map(normalizeCardSearchItem),
    pagination: normalizePagination(body.pagination)
  };
}

export function normalizeCardSearchItem(value: unknown): CardSearchItem {
  const item = requireRecord(value);
  const set = requireRecord(item.set);
  return {
    id: readString(item, "id"),
    name: readString(item, "name"),
    set: {
      id: readString(set, "id"),
      code: readString(set, "code"),
      name: readString(set, "name"),
      releasedAt: readNullableString(set, "released_at"),
      iconSvgUri: readNullableString(set, "icon_svg_uri"),
      groupCode: readNullableString(set, "group_code"),
      groupName: readNullableString(set, "group_name")
    },
    collectorNumber: readString(item, "collector_number"),
    rarity: readNullableString(item, "rarity"),
    manaCost: readNullableString(item, "mana_cost"),
    cmc: readNullableString(item, "cmc"),
    typeLine: readNullableString(item, "type_line"),
    oracleText: readNullableString(item, "oracle_text"),
    power: readNullableString(item, "power"),
    toughness: readNullableString(item, "toughness"),
    colors: readStringArray(item, "colors"),
    colorIdentity: readStringArray(item, "color_identity"),
    keywords: readStringArray(item, "keywords"),
    layout: readNullableString(item, "layout"),
    imageUris: readRecord(item, "image_uris"),
    finishes: readStringArray(item, "finishes")
  };
}

function normalizeSetSearchResponse(response: unknown): SetSearchResponse {
  const body = requireRecord(response);
  return {
    items: readArray(body, "items").map(normalizeSetSearchItem),
    pagination: normalizePagination(body.pagination)
  };
}

function normalizeSetSearchItem(value: unknown): SetSearchItem {
  const item = requireRecord(value);
  return {
    id: readString(item, "id"),
    code: readString(item, "code"),
    name: readString(item, "name"),
    setType: readString(item, "set_type"),
    releasedAt: readNullableString(item, "released_at"),
    cardCount: readNullableNumber(item, "card_count"),
    iconSvgUri: readNullableString(item, "icon_svg_uri"),
    groupCode: readNullableString(item, "group_code"),
    groupName: readNullableString(item, "group_name")
  };
}

function normalizePagination(value: unknown): SearchPagination {
  const pagination = requireRecord(value);
  return {
    limit: readNumber(pagination, "limit"),
    offset: readNumber(pagination, "offset"),
    hasMore: readBoolean(pagination, "has_more"),
    totalCount: readNullableNumber(pagination, "total_count") ?? undefined
  };
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error("Invalid card search response.");
  }
  return value;
}

function readRecord(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const fieldValue = value[field];
  if (isRecord(fieldValue)) {
    return fieldValue;
  }
  return {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue) ? fieldValue : [];
}

function readString(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") {
    throw new Error("Invalid card search response.");
  }
  return fieldValue;
}

function readNullableString(value: Record<string, unknown>, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}

function readNullableNumber(value: Record<string, unknown>, field: string): number | null {
  const fieldValue = value[field];
  return typeof fieldValue === "number" ? fieldValue : null;
}

function readNumber(value: Record<string, unknown>, field: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error("Invalid card search response.");
  }
  return fieldValue;
}

function readBoolean(value: Record<string, unknown>, field: string): boolean {
  return value[field] === true;
}

function readStringArray(value: Record<string, unknown>, field: string): string[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue)
    ? fieldValue.filter((item): item is string => typeof item === "string")
    : [];
}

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
  // The printing's finishes, so a pick or pool card can change to another one (#334).
  finishes: string[];
}

export interface CardPoolEntry {
  id: string;
  seasonId: string;
  ownerUserId: string;
  card: CardPoolCard;
  finish: CardFinish;
  quantity: number;
  updatedAt: string;
  // One copy of a season basic land every pool includes: not stored, counted or editable (#333).
  includedBasicLand: boolean;
}

export interface CardPoolDetail {
  seasonId: string;
  owner: CardPoolOwner;
  items: CardPoolEntry[];
  pagination: SearchPagination;
}

export interface CardPoolBreakdownRow {
  userId: string;
  common: number;
  uncommon: number;
  rare: number;
  mythic: number;
  total: number;
  packsEarned: number;
  seasonPackCount: number;
}

export interface LoadCardPoolRequest {
  seasonId: string;
  ownerUserId: string;
  limit?: number;
  offset?: number;
  // A round number: the pool as of that week, as the Card Pool table counts it (#655). Without it, today's.
  week?: number | null;
}

export interface UpdateCardPoolEntryRequest {
  seasonId: string;
  cardPrintingId: string;
  ownerUserId?: string;
  finish: CardFinish;
  quantity: number;
  // The owner's stored copies as the page showed them, 0 for none: any other count is refused as stale (#970).
  expectedQuantity: number;
}

export interface CommissionerWeeklyAdjustmentRequest {
  seasonId: string;
  ownerUserId: string;
  // The stored week: 1 is Pre-Week 1, N + 1 is Week N.
  weekNumber: number;
  cardPrintingId: string;
  finish: CardFinish;
  // Signed: copies added to (or taken from) that week's Weekly Add.
  quantityDelta: number;
}

export interface ChangeCardPoolFinishRequest {
  seasonId: string;
  cardPrintingId: string;
  fromFinish: CardFinish;
  toFinish: CardFinish;
  quantity: number;
}

export interface CardPoolFinishChange {
  fromEntry: CardPoolEntry;
  toEntry: CardPoolEntry;
}

export interface LoadWeeklySubmissionRequest {
  seasonId: string;
  weekNumber: number;
}

export interface WeeklySubmissionAllowance {
  weekNumber: number;
  allowanceCards: number;
  submittedCards: number;
  remainingCards: number;
  seasonCardCap: number;
  seasonSubmittedCards: number;
  seasonRemainingCards: number;
  eligible: boolean;
  // The nominal bye pack before the season cap, 0 when the week is not a bye week. The cap
  // can leave allowanceCards below it, so it is not a guaranteed part of allowanceCards.
  byeCards: number;
  // Every week the player can save a Weekly Add to now, oldest first (#451).
  openWeeks: WeeklyAddOpenWeek[];
  // The weeks that opened and have locked since, which the Weekly Add shows read-only (#527).
  lockedWeeks: WeeklyAddLockedWeek[];
}

// What locks an open week (#527): Pre-Week 1's round end, catch-up being finished, the next match's
// agreed time or date, the next match starting, or, with no regular-season match left, the first playoff match.
// A week the commissioner reopened stays open until they close it (#871).
const WEEKLY_ADD_CLOSES = [
  "round_end",
  "catch_up",
  "agreed_time",
  "agreed_date",
  "next_match",
  "first_playoff_match",
  "commissioner"
] as const;
export type WeeklyAddCloses = (typeof WEEKLY_ADD_CLOSES)[number];

export interface WeeklyAddOpenWeek {
  // The stored week: 1 is Pre-Week 1, N + 1 is Week N.
  weekNumber: number;
  // When the week locks, if known: null until the next match has an agreed date or time, and while only
  // catch-up or the commissioner keeps it open.
  closesAt: string | null;
  closesWith: WeeklyAddCloses;
  eligible: boolean;
  submittedCards: number;
}

export interface WeeklyAddLockedWeek {
  weekNumber: number;
  submittedCards: number;
}

export interface WeeklySubmissionItem {
  card: CardPoolCard;
  finish: CardFinish;
  quantity: number;
}

export interface UpsertWeeklySubmissionItem {
  cardPrintingId: string;
  finish: CardFinish;
  quantity: number;
}

export interface UpsertWeeklySubmissionRequest {
  seasonId: string;
  weekNumber: number;
  items: UpsertWeeklySubmissionItem[];
  // The version of the saved picks the items were built on; picks changed since refuse the save (#809).
  version: string | null;
}

export interface WeeklySubmission {
  weekNumber: number;
  items: WeeklySubmissionItem[];
  allowance: WeeklySubmissionAllowance;
  version: string | null;
}

// Copies of one card a Weekly Add save moved to another printing or took out of a season deck.
export interface SeasonDeckChange {
  deckId: string;
  deckName: string;
  kind: "replaced" | "removed";
  cardName: string;
  fromCardPrintingId: string;
  toCardPrintingId: string | null;
  count: number;
}

export interface SavedWeeklySubmission extends WeeklySubmission {
  deckChanges: SeasonDeckChange[];
}

export async function loadCardPool({
  ownerUserId,
  seasonId,
  limit = 25,
  offset = 0,
  week = null
}: LoadCardPoolRequest): Promise<CardPoolDetail> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (week !== null) {
    params.set("week", String(week));
  }
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pools/${encodeURIComponent(
      ownerUserId
    )}?${params.toString()}`
  );
  return normalizeCardPoolEnvelope(response);
}

// The card pool route caps limit at 100.
export async function loadCompleteCardPool(
  seasonId: string,
  ownerUserId: string,
  week: number | null = null
): Promise<CardPoolEntry[]> {
  const entries: CardPoolEntry[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const pool = await loadCardPool({ limit: 100, offset, ownerUserId, seasonId, week });
    entries.push(...pool.items);
    hasMore = pool.pagination.hasMore;
    offset += pool.pagination.limit || 100;
  }

  return entries;
}

// Each pool's rarity counts as of a week (a round number), and the packs earned through it, for the
// players whose pools the viewer may read (#424, #499).
export async function loadCardPoolBreakdown(seasonId: string, week: number): Promise<CardPoolBreakdownRow[]> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/breakdown?week=${encodeURIComponent(String(week))}`
  );
  const body = requireRecord(response, "Invalid card pool breakdown response.");
  return readArray(body, "players").map((value) => {
    const player = requireRecord(value, "Invalid card pool breakdown response.");
    const count = (field: string) => readNumber(player, field, "Invalid card pool breakdown response.");
    return {
      userId: readString(player, "user_id", "Invalid card pool breakdown response."),
      common: count("common"),
      uncommon: count("uncommon"),
      rare: count("rare"),
      mythic: count("mythic"),
      total: count("total"),
      packsEarned: count("packs_earned"),
      seasonPackCount: count("season_pack_count")
    };
  });
}

export async function updateCardPoolEntry({
  cardPrintingId,
  expectedQuantity,
  finish,
  ownerUserId,
  seasonId,
  quantity
}: UpdateCardPoolEntryRequest): Promise<CardPoolEntry> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/entries`,
    {
      body: {
        card_printing_id: cardPrintingId,
        finish,
        owner_user_id: ownerUserId,
        quantity,
        expected_quantity: expectedQuantity
      },
      method: "PUT"
    }
  );
  return normalizeCardPoolEntryEnvelope(response);
}

// A season manager's change to another player's Weekly Add for a week (#731); returns that pool row.
export async function recordCommissionerWeeklyAdjustment({
  cardPrintingId,
  finish,
  ownerUserId,
  quantityDelta,
  seasonId,
  weekNumber
}: CommissionerWeeklyAdjustmentRequest): Promise<CardPoolEntry> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/weekly-adjustments`,
    {
      body: {
        card_printing_id: cardPrintingId,
        finish,
        owner_user_id: ownerUserId,
        quantity_delta: quantityDelta,
        week_number: weekNumber
      },
      method: "POST"
    }
  );
  return normalizeCardPoolEntryEnvelope(response);
}

// The season's reopened Weekly Add weeks, and one player's closed weeks: the ones that can be reopened (#871).
export interface WeeklyAddReopenings {
  lockedWeeks: number[];
  reopenings: { owner: CardPoolOwner; reopenedAt: string; weekNumber: number }[];
}

export interface WeeklyAddReopeningRequest {
  ownerUserId: string;
  seasonId: string;
  weekNumber: number;
}

const weeklyReopeningsPath = (seasonId: string) =>
  `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/weekly-reopenings`;

// Without a player only the season's reopened weeks come back.
export async function loadWeeklyAddReopenings(
  seasonId: string,
  ownerUserId: string | null
): Promise<WeeklyAddReopenings> {
  const query = ownerUserId === null ? "" : `?owner_user_id=${encodeURIComponent(ownerUserId)}`;
  return normalizeWeeklyAddReopenings(await apiFetch<unknown>(`${weeklyReopeningsPath(seasonId)}${query}`));
}

export async function reopenWeeklyAddWeek({
  ownerUserId,
  seasonId,
  weekNumber
}: WeeklyAddReopeningRequest): Promise<WeeklyAddReopenings> {
  return normalizeWeeklyAddReopenings(
    await apiFetch<unknown>(weeklyReopeningsPath(seasonId), {
      body: { owner_user_id: ownerUserId, week_number: weekNumber },
      method: "POST"
    })
  );
}

export async function closeWeeklyAddWeek({
  ownerUserId,
  seasonId,
  weekNumber
}: WeeklyAddReopeningRequest): Promise<WeeklyAddReopenings> {
  return normalizeWeeklyAddReopenings(
    await apiFetch<unknown>(`${weeklyReopeningsPath(seasonId)}/${encodeURIComponent(ownerUserId)}/${weekNumber}`, {
      method: "DELETE"
    })
  );
}

// Moves copies in the current user's own pool to another finish of the same printing.
export async function changeCardPoolFinish({
  cardPrintingId,
  fromFinish,
  quantity,
  seasonId,
  toFinish
}: ChangeCardPoolFinishRequest): Promise<CardPoolFinishChange> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/finish-changes`,
    {
      body: {
        card_printing_id: cardPrintingId,
        from_finish: fromFinish,
        to_finish: toFinish,
        quantity
      },
      method: "POST"
    }
  );
  const body = requireRecord(response, "Invalid card pool finish change response.");
  return { fromEntry: normalizeCardPoolEntry(body.from_entry), toEntry: normalizeCardPoolEntry(body.to_entry) };
}

export async function loadWeeklySubmission({
  seasonId,
  weekNumber
}: LoadWeeklySubmissionRequest): Promise<WeeklySubmission> {
  const params = new URLSearchParams({ week_number: String(weekNumber) });
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/weekly-submission?${params.toString()}`
  );
  return normalizeWeeklySubmissionEnvelope(response);
}

export async function upsertWeeklySubmission({
  items,
  seasonId,
  version,
  weekNumber
}: UpsertWeeklySubmissionRequest): Promise<SavedWeeklySubmission> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(readSeasonId(seasonId))}/card-pool/weekly-submission`,
    {
      body: {
        week_number: weekNumber,
        items: items.map((item) => ({
          card_printing_id: item.cardPrintingId,
          finish: item.finish,
          quantity: item.quantity
        })),
        version
      },
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid weekly submission response.");
  return {
    ...normalizeWeeklySubmissionEnvelope(body),
    deckChanges: readArray(body, "deck_changes").map(normalizeSeasonDeckChange)
  };
}

function normalizeCardPoolEnvelope(response: unknown): CardPoolDetail {
  const body = requireRecord(response, "Invalid card pool response.");
  return normalizeCardPoolDetail(body.pool);
}

function normalizeWeeklyAddReopenings(value: unknown): WeeklyAddReopenings {
  const message = "Invalid weekly reopenings response.";
  const lists = requireRecord(requireRecord(value, message).weekly_reopenings, message);
  return {
    lockedWeeks: readArray(lists, "locked_weeks").map((week) => {
      if (typeof week !== "number") {
        throw new Error(message);
      }
      return week;
    }),
    reopenings: readArray(lists, "reopenings").map((item) => {
      const reopening = requireRecord(item, message);
      const owner = requireRecord(reopening.owner, message);
      return {
        owner: {
          id: readString(owner, "id", message),
          username: readString(owner, "username", message),
          displayName: readNullableString(owner, "display_name")
        },
        reopenedAt: readString(reopening, "reopened_at", message),
        weekNumber: readNumber(reopening, "week_number", message)
      };
    })
  };
}

function normalizeCardPoolDetail(value: unknown): CardPoolDetail {
  const pool = requireRecord(value, "Invalid card pool response.");
  const owner = requireRecord(pool.owner, "Invalid card pool response.");
  const seasonId = readString(pool, "season_id", "Invalid card pool response.");
  return {
    seasonId,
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

function normalizeWeeklySubmissionEnvelope(response: unknown): WeeklySubmission {
  const body = requireRecord(response, "Invalid weekly submission response.");
  const submission = requireRecord(body.submission, "Invalid weekly submission response.");
  return {
    weekNumber: readNumber(submission, "week_number", "Invalid weekly submission response."),
    items: readArray(submission, "items").map(normalizeWeeklySubmissionItem),
    allowance: normalizeWeeklySubmissionAllowance(submission.allowance),
    version: readNullableString(submission, "version")
  };
}

function normalizeSeasonDeckChange(value: unknown): SeasonDeckChange {
  const change = requireRecord(value, "Invalid weekly submission response.");
  const kind = change.kind;
  if (kind !== "replaced" && kind !== "removed") {
    throw new Error("Invalid weekly submission response.");
  }
  return {
    deckId: readString(change, "deck_id", "Invalid weekly submission response."),
    deckName: readString(change, "deck_name", "Invalid weekly submission response."),
    kind,
    cardName: readString(change, "card_name", "Invalid weekly submission response."),
    fromCardPrintingId: readString(change, "from_card_printing_id", "Invalid weekly submission response."),
    toCardPrintingId: readNullableString(change, "to_card_printing_id"),
    count: readNumber(change, "count", "Invalid weekly submission response.")
  };
}

function normalizeWeeklySubmissionItem(value: unknown): WeeklySubmissionItem {
  const item = requireRecord(value, "Invalid weekly submission response.");
  return {
    card: normalizeCardPoolCard(item.card, "Invalid weekly submission response."),
    finish: readCardFinish(item, "finish", "Invalid weekly submission response."),
    quantity: readNumber(item, "quantity", "Invalid weekly submission response.")
  };
}

function normalizeWeeklySubmissionAllowance(value: unknown): WeeklySubmissionAllowance {
  const allowance = requireRecord(value, "Invalid weekly submission response.");
  return {
    weekNumber: readNumber(allowance, "week_number", "Invalid weekly submission response."),
    allowanceCards: readNumber(allowance, "allowance_cards", "Invalid weekly submission response."),
    submittedCards: readNumber(allowance, "submitted_cards", "Invalid weekly submission response."),
    remainingCards: readNumber(allowance, "remaining_cards", "Invalid weekly submission response."),
    seasonCardCap: readNumber(allowance, "season_card_cap", "Invalid weekly submission response."),
    seasonSubmittedCards: readNumber(allowance, "season_submitted_cards", "Invalid weekly submission response."),
    seasonRemainingCards: readNumber(allowance, "season_remaining_cards", "Invalid weekly submission response."),
    eligible: readBoolean(allowance, "eligible"),
    byeCards: readNumber(allowance, "bye_cards", "Invalid weekly submission response."),
    openWeeks: readArray(allowance, "open_weeks").map(normalizeWeeklyAddOpenWeek),
    lockedWeeks: readArray(allowance, "locked_weeks").map(normalizeWeeklyAddLockedWeek)
  };
}

function normalizeWeeklyAddOpenWeek(value: unknown): WeeklyAddOpenWeek {
  const week = requireRecord(value, "Invalid weekly submission response.");
  const closesWith = readString(week, "closes_with", "Invalid weekly submission response.");
  if (!(WEEKLY_ADD_CLOSES as readonly string[]).includes(closesWith)) {
    throw new Error("Invalid weekly submission response.");
  }
  return {
    weekNumber: readNumber(week, "week_number", "Invalid weekly submission response."),
    closesAt: readNullableString(week, "closes_at"),
    closesWith: closesWith as WeeklyAddCloses,
    eligible: readBoolean(week, "eligible"),
    submittedCards: readNumber(week, "submitted_cards", "Invalid weekly submission response.")
  };
}

function normalizeWeeklyAddLockedWeek(value: unknown): WeeklyAddLockedWeek {
  const week = requireRecord(value, "Invalid weekly submission response.");
  return {
    weekNumber: readNumber(week, "week_number", "Invalid weekly submission response."),
    submittedCards: readNumber(week, "submitted_cards", "Invalid weekly submission response.")
  };
}

function normalizeCardPoolEntry(value: unknown): CardPoolEntry {
  const entry = requireRecord(value, "Invalid card pool entry response.");
  const seasonId = readString(entry, "season_id", "Invalid card pool entry response.");
  return {
    id: readString(entry, "id", "Invalid card pool entry response."),
    seasonId,
    ownerUserId: readString(entry, "owner_user_id", "Invalid card pool entry response."),
    card: normalizeCardPoolCard(entry.card, "Invalid card pool entry response."),
    finish: readCardFinish(entry, "finish", "Invalid card pool entry response."),
    quantity: readNumber(entry, "quantity", "Invalid card pool entry response."),
    updatedAt: readString(entry, "updated_at", "Invalid card pool entry response."),
    includedBasicLand: readBoolean(entry, "included_basic_land")
  };
}

function normalizeCardPoolCard(value: unknown, errorMessage: string): CardPoolCard {
  const card = requireRecord(value, errorMessage);
  const set = requireRecord(card.set, errorMessage);
  return {
    id: readString(card, "id", errorMessage),
    name: readString(card, "name", errorMessage),
    set: {
      id: readString(set, "id", errorMessage),
      code: readString(set, "code", errorMessage),
      name: readString(set, "name", errorMessage),
      releasedAt: readNullableString(set, "released_at"),
      iconSvgUri: readNullableString(set, "icon_svg_uri"),
      groupCode: readNullableString(set, "group_code"),
      groupName: readNullableString(set, "group_name")
    },
    collectorNumber: readString(card, "collector_number", errorMessage),
    rarity: readNullableString(card, "rarity"),
    manaCost: readNullableString(card, "mana_cost"),
    cmc: readNullableString(card, "cmc"),
    colors: readArray(card, "colors").filter((color): color is string => typeof color === "string"),
    typeLine: readNullableString(card, "type_line"),
    oracleText: readNullableString(card, "oracle_text"),
    imageUris: readRecord(card, "image_uris"),
    finishes: readArray(card, "finishes").filter((finish): finish is string => typeof finish === "string")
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

function readSeasonId(seasonId: string): string {
  if (!seasonId) {
    throw new Error("A season id is required.");
  }
  return seasonId;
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

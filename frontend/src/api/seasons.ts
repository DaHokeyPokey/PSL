import { normalizeCardSearchItem, type CardSearchItem } from "./cards";
import { apiFetch } from "./client";
import type { components, paths } from "./generated/openapi";

type ApiSchema<Name extends keyof components["schemas"]> = components["schemas"][Name];

type SuccessStatus = 200 | 201 | 202 | 204;

type JsonResponseBody<Responses> = Responses extends object
  ? {
      [Status in keyof Responses & SuccessStatus]: Responses[Status] extends {
        content: { "application/json": infer Body };
      }
        ? Body
        : undefined;
    }[keyof Responses & SuccessStatus]
  : never;

export type ApiOperationResponse<
  Path extends keyof paths,
  Method extends keyof paths[Path]
> = paths[Path][Method] extends { responses: infer Responses }
  ? JsonResponseBody<Responses>
  : never;

export type ApiOperationRequestBody<
  Path extends keyof paths,
  Method extends keyof paths[Path]
> = paths[Path][Method] extends { requestBody: infer RequestBody }
  ? RequestBody extends { content: { "application/json": infer Body } }
    ? Body
    : never
  : never;

export type SeasonStatus = "archived" | "draft" | "scheduled" | "active" | "completed";
export type SeasonRole = "commissioner" | "member";
export type SeasonParticipantStatus = "active" | "banned" | "removed";
export type SeasonInviteStatus = "accepted" | "canceled" | "declined" | "expired" | "pending";
export type NotificationStatus = "archived" | "read" | "unread";
export type SeasonMatchStatus = "cancelled" | "completed" | "forfeit" | "scheduled";
export type SeasonMatchResultStatus =
  | "cancelled"
  | "confirmed"
  | "disputed"
  | "forfeit"
  | "pending";
// One player enters a result; the other confirms or disputes it (#498).
export type ResultSubmissionKind = ApiSchema<"SeasonResultSubmissionKind">;
export type SeasonScheduleStatus = "draft" | "published" | "replaced";
export type SeasonScheduleView = "draft" | "published";
export type SeasonScheduleKind = "playoff" | "regular_season";
export type PlayoffBracketStatus = "draft" | "finalized" | "published";
export type CommissionerSeasonFocusKind = "current" | "upcoming" | "latest_completed" | "none";
export type SeasonInviteCandidateStatus = "accepted" | "declined" | "inviteable" | "pending";
export type NotificationType = ApiSchema<"NotificationType">;
export type WeekDay =
  | "friday"
  | "monday"
  | "saturday"
  | "sunday"
  | "thursday"
  | "tuesday"
  | "wednesday";

export interface SearchPagination {
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface SeasonSelectedSet {
  id: string;
  code: string;
  name: string;
  // The set's top-level Scryfall parent, which the set filters group by; null until synced.
  groupCode: string | null;
  groupName: string | null;
}

export interface SeasonUserSummary {
  id: string;
  username: string;
  displayName: string | null;
}

// A season's own player: participants and standings rows carry their picture.
export interface SeasonMemberSummary extends SeasonUserSummary {
  avatarUrl: string | null;
}

export interface SeasonSettingsPayload {
  selectedSetId: string | null;
  secondarySelectedSetId?: string | null;
  additionalSelectedSetIds?: string[];
  seasonStartDate: string | null;
  weekStartDay: WeekDay;
  businessTimezone: string;
  seasonEndDate: string | null;
  playoffStartDate: string | null;
  playoffEndDate: string | null;
  playoffSlots: number;
  participantLimit: number;
  includeCommissionerAsMember?: boolean;
  deckMinimumSize: number;
  initialPackCount: number;
  seasonPackCount: number;
  secondarySeasonPackCount?: number;
  maxCopiesPerCard: number | null;
}

export interface SeasonCreatePayload extends SeasonSettingsPayload {
  name: string;
  rulesText?: string;
}

export interface SeasonDetail extends SeasonSettingsPayload, SeasonRulesState {
  id: string;
  name: string;
  status: SeasonStatus;
  selectedSet: SeasonSelectedSet | null;
  secondarySelectedSetId: string | null;
  additionalSelectedSets: SeasonSelectedSet[];
  additionalSelectedSetIds: string[];
  secondarySeasonPackCount: number;
  includeCommissionerAsMember: boolean;
  activeParticipantCount: number;
  pendingInviteCount: number;
  currentUserRole: SeasonRole | null;
  userIsParticipant: boolean;
  userHasPendingInvite: boolean;
  lifecyclePhase: string;
  canPublish: boolean;
  publishBlockers: string[];
  canArchive: boolean;
  autoArchiveDueAt: string | null;
  // A season published after its start date opens in catch-up until the commissioner finishes it.
  catchUp: boolean;
  catchUpFinishedAt: string | null;
  inCatchUp: boolean;
  // The week the Weekly Add opens on: today's week, from 1; in catch-up, no later than the regular season's last.
  weeklyAddCurrentWeek: number;
  // Where the pools' included basic lands come from when none of the season's sets has any.
  includedBasicLandFallbackSet: { code: string; name: string } | null;
  // The lowest pack counts the saved pools allow now; Initial packs locks once Pre-Week 1 closes.
  minSeasonPackCount: number;
  minInitialPackCount: number;
  initialPackCountLocked: boolean;
}

// The latest saved rules; all null when the commissioner never saved any.
export interface SeasonRulesState {
  rulesText: string | null;
  rulesUpdatedAt: string | null;
  rulesUpdatedByName: string | null;
}

export interface SeasonRulesVersion {
  id: string;
  createdAt: string;
  createdByName: string | null;
}

export interface SeasonRulesCopySource {
  id: string;
  name: string;
  updatedAt: string;
}

export interface CommissionerSeasonFocusResponse {
  focus: CommissionerSeasonFocusKind;
  season: SeasonDetail | null;
}

export interface CommissionerDashboardMember {
  user: SeasonUserSummary;
  position: number;
  matchRecord: string;
  totalCardPoolCount: number;
}

// A season other than the dashboard's focus that still waits on the commissioner (#628).
export interface CommissionerSeasonNeedingAction {
  id: string;
  name: string;
  action: ApiSchema<"CommissionerSeasonNeedingActionResponse">["action"];
}

export interface CommissionerDashboardResponse {
  focus: CommissionerSeasonFocusKind;
  season: SeasonDetail | null;
  currentWeekLabel: string | null;
  members: CommissionerDashboardMember[];
  seasonsNeedingAction: CommissionerSeasonNeedingAction[];
}

export interface CreateSeasonDefaults {
  seasonStartDate: string;
  weekStartDay: WeekDay;
}

export interface CommissionerDraftSeasonsResponse {
  items: SeasonDetail[];
  pagination: SearchPagination;
}

export interface CommissionerUpcomingSeasonsResponse {
  items: SeasonDetail[];
  pagination: SearchPagination;
}

export interface SeasonInviteCandidate {
  userId: string;
  username: string;
  inviteId: string | null;
  inviteStatus: SeasonInviteCandidateStatus;
  canInvite: boolean;
}

export interface SeasonInviteCandidateSearchResponse {
  items: SeasonInviteCandidate[];
  pagination: SearchPagination;
}

export interface SeasonInviteCandidateSearchRequest extends PagedRequest {
  query?: string;
}

export interface SeasonParticipant {
  id: string;
  user: SeasonMemberSummary;
  role: SeasonRole;
  status: SeasonParticipantStatus;
  joinedVia: string;
  joinedAt: string | null;
  removedAt: string | null;
  availableActions: string[];
}

export interface SeasonParticipationCapabilities {
  canInviteUsers: boolean;
  canRemoveParticipants: boolean;
}

export interface SeasonParticipantsResponse {
  items: SeasonParticipant[];
  pendingInvites: SeasonInvite[];
  capabilities: SeasonParticipationCapabilities;
  pagination: SearchPagination;
}

export interface SeasonInvite {
  id: string;
  seasonId: string;
  invitee: SeasonUserSummary;
  invitedBy: SeasonUserSummary;
  status: SeasonInviteStatus;
  expiresAt: string;
  sentAt: string | null;
  resentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  canceledAt: string | null;
  availableActions: string[];
}

// The invite behind an email link, for its invitee (#754). Another account gets null and nothing else.
export interface SeasonInviteLookup {
  status: SeasonInviteStatus;
  expiresAt: string;
  invitedByName: string;
  // Who cancelled a cancelled invite, when known (AID-784).
  canceledByName: string | null;
  season: {
    id: string;
    name: string;
    setCode: string | null;
    seasonStartDate: string | null;
    seasonEndDate: string | null;
    playoffStartDate: string | null;
    playoffEndDate: string | null;
    activePlayerCount: number;
    participantLimit: number;
    initialPackCount: number;
    joiningOpen: boolean;
    isFull: boolean;
  };
}

export interface SeasonNotification {
  id: string;
  seasonId: string | null;
  actorUserId: string | null;
  type: NotificationType;
  status: NotificationStatus;
  title: string;
  body: string | null;
  resourceType: string | null;
  resourceId: string | null;
  inviteClosed: boolean;
  // The season's name and the sender's name (display name, else username), from the list (#272).
  seasonName: string | null;
  actorName: string | null;
  metadata: Record<string, unknown>;
  readAt: string | null;
  archivedAt: string | null;
  createdAt: string | null;
}

export interface NotificationsResponse {
  items: SeasonNotification[];
  pagination: SearchPagination;
}

export interface ScheduleValidation {
  isValid: boolean;
  blockers: string[];
  expectedRounds: number;
  expectedPairings: number;
}

export interface ScheduleRound {
  id: string;
  roundNumber: number;
  label: string;
  roundStartDate: string | null;
}

export interface SchedulePlayer {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface ScheduleResultSummary {
  status: "tbd" | "entered" | "dispute" | "confirmed" | string;
  winnerUserId: string | null;
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  displayText: string;
}

export interface ScheduleMatch {
  id: string;
  roundNumber: number;
  roundLabel: string;
  roundStartDate: string | null;
  status: SeasonMatchStatus;
  isBye: boolean;
  isMainTable?: boolean;
  playerOne: SchedulePlayer | null;
  playerTwo: SchedulePlayer | null;
  byePlayer: SchedulePlayer | null;
  agreedMatchTimeAt: string | null;
  // The agreed New York date; the time is optional (D-155).
  agreedMatchDate: string | null;
  agreedMatchTimeSetByUserId: string | null;
  resultSummary: ScheduleResultSummary | null;
}

export interface SeasonSchedule {
  id: string;
  seasonId: string;
  status: SeasonScheduleStatus;
  version: number;
  publishedAt: string | null;
  rounds: ScheduleRound[];
  matches: ScheduleMatch[];
  validation: ScheduleValidation;
  warnings: string[];
  // The schedule's saved roster, including players an edit left without a fixture.
  participants: SchedulePlayer[];
}

export interface SubmittedDeckCard {
  cardPrintingId: string;
  cardName: string;
  setCode: string;
  collectorNumber: string;
  // The printing's summary, so the match page's deck pop-up needs no card search (#468).
  card: CardSearchItem;
}

export interface SubmittedDeck {
  // Null once the deck is deleted; the stored name and cards stay (#511).
  seasonDeckId: string | null;
  seasonDeckName: string;
  // The deck's name now, which a later rename can change; null once the deck is gone.
  currentDeckName: string | null;
  cards: SubmittedDeckCard[];
}

export interface ResultSubmission {
  id: string;
  userId: string;
  kind: ResultSubmissionKind;
  // An entry or a confirmation carries the score; a dispute carries none.
  winnerUserId: string | null;
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  note: string | null;
  // Null unless this viewer may see the deck; hasDeck says only whether one was chosen.
  seasonDeckId: string | null;
  seasonDeckName: string | null;
  hasDeck: boolean;
  submittedDeck: SubmittedDeck | null;
  submittedAt: string;
  // The entry's version, which Edit, Withdraw, Confirm and Dispute send back.
  updatedAt: string;
}

export interface MatchResult {
  id: string;
  matchId: string;
  status: SeasonMatchResultStatus;
  winnerUserId: string | null;
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  attemptNumber: number;
  // When the unanswered entry confirms itself, for those who see it.
  autoConfirmAt: string | null;
  // Who settled it (a commissioner or admin; null when the players did), when, and how (#733).
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionSource: string | null;
  submissions: ResultSubmission[];
}

// A match's result, null before anyone enters one (#740), and why it can't change, if it can't (#736).
export interface MatchResultState {
  lockedReason: string | null;
  result: MatchResult | null;
  // Each player's profile time zone by user id, null when they saved none or this viewer may not see it (D-214). Only
  // this read carries them, so a result action's answer never has them.
  timeZones: Record<string, string | null>;
}

export interface SubmitMatchResultPayload {
  winnerUserId: string;
  playerOneGameWins: number;
  playerTwoGameWins: number;
  note?: string | null;
  seasonDeckId?: string | null;
}

export interface EditMatchResultPayload extends SubmitMatchResultPayload {
  entryVersion: string;
}

export interface AnswerMatchResultPayload {
  entryVersion: string;
  seasonDeckId: string | null;
}

export interface DisputeMatchResultPayload extends AnswerMatchResultPayload {
  note: string | null;
}

export interface ResolveMatchResultPayload {
  submissionId?: string;
  winnerUserId?: string;
  playerOneGameWins?: number;
  playerTwoGameWins?: number;
}

export interface ForfeitMatchPayload {
  winnerUserId: string;
}

export interface StandingRow {
  rank: number;
  member: SeasonMemberSummary;
  matchRecord: string;
  gameWins: number;
  totalPoints: number;
  powerRanking: string;
}

export interface PlayoffSchedule {
  id: string;
  seasonId: string;
  kind: SeasonScheduleKind;
  status: SeasonScheduleStatus;
  version: number;
  publishedAt: string | null;
}

export interface PlayoffSeed {
  id: string;
  seedNumber: number;
  userId: string;
  seasonParticipantId: string;
  finalPlace: number | null;
  finalLabel: string | null;
}

export interface PlayoffMatch {
  id: string;
  roundNumber: number;
  matchNumber: number;
  label: string;
  bracketStage: string;
  matchId: string | null;
  playerOneSeedNumber: number | null;
  playerOneUserId: string | null;
  playerTwoSeedNumber: number | null;
  playerTwoUserId: string | null;
  winnerUserId: string | null;
  loserUserId: string | null;
  winnerPlace: number | null;
  loserPlace: number | null;
  // The bracket match (by id) and slot, player_one or player_two, that this match's winner and loser go to.
  winnerToMatchId: string | null;
  winnerToSlot: string | null;
  loserToMatchId: string | null;
  loserToSlot: string | null;
  agreedMatchTimeAt: string | null;
  // The agreed New York date; the time is optional (D-155).
  agreedMatchDate: string | null;
  agreedMatchTimeSetByUserId: string | null;
  // The linked match's result status, as on the weekly board (#498); null in a draft.
  resultStatus: string | null;
  // Each player's games won, only once the result is final (#746).
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  // The round's first and last day; null without a playoff start date (#746).
  roundStartDate: string | null;
  roundEndDate: string | null;
}

export interface PlayoffBracket {
  id: string;
  seasonId: string;
  status: PlayoffBracketStatus;
  size: number;
  schedule: PlayoffSchedule;
  generatedAt: string;
  generatedByUserId: string;
  publishedAt: string | null;
  publishedByUserId: string | null;
  finalizedAt: string | null;
  finalizedByUserId: string | null;
  reopenedAt: string | null;
  reopenedByUserId: string | null;
  championUserId: string | null;
  // Any playoff result or submission so far; null for anyone but the season's commissioners and admins (#748).
  resultActivityStarted: boolean | null;
  seeds: PlayoffSeed[];
  matches: PlayoffMatch[];
  warnings: string[];
}

export interface RegularSeasonSnapshotSeason {
  id: string;
  name: string;
  status: SeasonStatus;
  selectedSetId: string | null;
  seasonStartDate: string | null;
  seasonEndDate: string | null;
  weekStartDay: WeekDay;
  businessTimezone: string;
  regularSeasonFinalizedAt: string | null;
  playoffsFinalizedAt: string | null;
}

export interface RegularSeasonSnapshotStanding {
  rank: number;
  userId: string;
  username: string;
  displayName: string | null;
  matchRecord: string;
  gameWins: number;
  totalPoints: number;
  powerRanking: string;
}

export interface RegularSeasonSnapshotSeedPreview {
  seedNumber: number;
  userId: string;
  username: string;
  displayName: string | null;
  matchRecord: string;
  totalPoints: number;
  powerRanking: string;
}

export interface RegularSeasonSnapshotMatch {
  id: string;
  roundNumber: number | null;
  roundLabel: string | null;
  status: SeasonMatchStatus;
  isBye: boolean;
  playerOneUserId: string | null;
  playerOneUsername: string | null;
  playerTwoUserId: string | null;
  playerTwoUsername: string | null;
  byeUserId: string | null;
  byeUsername: string | null;
  agreedMatchTimeAt: string | null;
  agreedMatchDate: string | null;
  resultActivityStartedAt: string | null;
  resultStatus: SeasonMatchResultStatus | null;
  winnerUserId: string | null;
  winnerUsername: string | null;
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  resolutionSource: string | null;
}

export interface RegularSeasonSnapshot {
  capturedAt: string;
  season: RegularSeasonSnapshotSeason;
  standings: RegularSeasonSnapshotStanding[];
  leaderboard: RegularSeasonSnapshotSeedPreview[];
  matches: RegularSeasonSnapshotMatch[];
  // The season's players when the snapshot was taken; match lines look names up here by user id.
  participants: SeasonUserSummary[];
}

export interface ScheduleDraftMatchPayload {
  roundNumber: number;
  playerOneUserId: string;
  playerTwoUserId: string;
}

export interface ScheduleDraftByePayload {
  roundNumber: number;
  userId: string;
}

export interface ReplaceDraftSchedulePayload {
  byes: ScheduleDraftByePayload[];
  matches: ScheduleDraftMatchPayload[];
  replaceExisting: boolean;
}

export interface EditPublishedMatchPayload {
  roundNumber: number;
  playerOneUserId: string;
  playerTwoUserId: string;
}

export interface PagedRequest {
  limit?: number;
  offset?: number;
}

export interface NotificationListRequest extends PagedRequest {
  status?: NotificationStatus | "all";
}

export async function loadCommissionerSeasonFocus(): Promise<CommissionerSeasonFocusResponse> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/commissioner-focus", "get">>("/seasons/commissioner-focus");
  const body = requireRecord(response, "Invalid commissioner season focus response.");
  return {
    focus: readString(
      body,
      "focus",
      "Invalid commissioner season focus response."
    ) as CommissionerSeasonFocusKind,
    season: body.season === null ? null : normalizeSeasonDetail(body.season)
  };
}

export async function loadCommissionerDashboard(): Promise<CommissionerDashboardResponse> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/commissioner/dashboard", "get">>("/seasons/commissioner/dashboard");
  const body = requireRecord(response, "Invalid commissioner dashboard response.");
  return {
    focus: readString(
      body,
      "focus",
      "Invalid commissioner dashboard response."
    ) as CommissionerSeasonFocusKind,
    season: body.season === null ? null : normalizeSeasonDetail(body.season),
    currentWeekLabel: readNullableString(body, "current_week_label"),
    members: readArray(body, "members").map(normalizeCommissionerDashboardMember),
    seasonsNeedingAction: readArray(body, "seasons_needing_action").map((value) => {
      const item = requireRecord(value, "Invalid commissioner dashboard response.");
      return {
        id: readString(item, "id", "Invalid commissioner dashboard response."),
        name: readString(item, "name", "Invalid commissioner dashboard response."),
        action: readString(
          item,
          "action",
          "Invalid commissioner dashboard response."
        ) as CommissionerSeasonNeedingAction["action"]
      };
    })
  };
}

export async function loadCreateSeasonDefaults(): Promise<CreateSeasonDefaults> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/defaults/create", "get">>("/seasons/defaults/create");
  const body = requireRecord(response, "Invalid Create Season defaults response.");
  return {
    seasonStartDate: readString(body, "season_start_date", "Invalid Create Season defaults response."),
    weekStartDay: readString(body, "week_start_day", "Invalid Create Season defaults response.") as WeekDay
  };
}

export async function listCommissionerDraftSeasons({
  limit = 25,
  offset = 0
}: PagedRequest = {}): Promise<CommissionerDraftSeasonsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset)
  });
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/drafts", "get">>(`/seasons/drafts?${params.toString()}`);
  const body = requireRecord(response, "Invalid commissioner draft seasons response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonDetail),
    pagination: normalizePagination(body.pagination)
  };
}

// shortcut: the endpoint refuses offsets over 10,000, so more than 10,100 drafts fail to load; page the list if that ever happens
export async function loadAllCommissionerDraftSeasons(): Promise<SeasonDetail[]> {
  const drafts: SeasonDetail[] = [];
  for (;;) {
    const page = await listCommissionerDraftSeasons({ limit: 100, offset: drafts.length });
    drafts.push(...page.items);
    if (!page.pagination.hasMore || page.items.length === 0) {
      return drafts;
    }
  }
}

export async function listCommissionerUpcomingSeasons({
  limit = 25,
  offset = 0
}: PagedRequest = {}): Promise<CommissionerUpcomingSeasonsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset)
  });
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/commissioner/upcoming", "get">>(`/seasons/commissioner/upcoming?${params.toString()}`);
  const body = requireRecord(response, "Invalid commissioner upcoming seasons response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonDetail),
    pagination: normalizePagination(body.pagination)
  };
}

export async function deleteSeasonDraft(seasonId: string): Promise<void> {
  await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/draft", "delete">>(`/seasons/${encodeURIComponent(seasonId)}/draft`, {
    method: "DELETE"
  });
}

export async function loadSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}", "get">>(`/seasons/${encodeURIComponent(seasonId)}`);
  return normalizeSeasonEnvelope(response);
}

export async function createSeason(payload: SeasonCreatePayload): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons", "post">>("/seasons", {
    body: {
      ...createSeasonRequestBody(payload),
      // Only a new season takes its rules here; a saved one saves them through saveSeasonRules.
      ...(payload.rulesText?.trim() ? { rules_text: payload.rulesText } : {})
    } satisfies ApiOperationRequestBody<"/api/v1/seasons", "post">,
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonDraft(
  seasonId: string,
  payload: SeasonCreatePayload
): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/settings", "put">>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: createSeasonRequestBody(payload) satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/settings", "put">,
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonSettings(
  seasonId: string,
  payload: SeasonSettingsPayload
): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/settings", "put">>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: settingsRequestBody(payload) satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/settings", "put">,
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function saveSeasonRules(
  seasonId: string,
  rulesText: string
): Promise<SeasonRulesState> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/rules", "put">>(
    `/seasons/${encodeURIComponent(seasonId)}/rules`,
    {
      body: { rules_text: rulesText } satisfies ApiOperationRequestBody<
        "/api/v1/seasons/{season_id}/rules",
        "put"
      >,
      method: "PUT"
    }
  );
  return normalizeSeasonRules(requireRecord(response, "Invalid season rules response."));
}

export async function listSeasonRulesVersions(seasonId: string): Promise<SeasonRulesVersion[]> {
  const response = await apiFetch<
    ApiOperationResponse<"/api/v1/seasons/{season_id}/rules/versions", "get">
  >(`/seasons/${encodeURIComponent(seasonId)}/rules/versions`);
  const body = requireRecord(response, "Invalid season rules versions response.");
  return readArray(body, "items").map(normalizeSeasonRulesVersion);
}

export async function loadSeasonRulesVersionText(
  seasonId: string,
  versionId: string
): Promise<string> {
  const response = await apiFetch<
    ApiOperationResponse<"/api/v1/seasons/{season_id}/rules/versions/{version_id}", "get">
  >(`/seasons/${encodeURIComponent(seasonId)}/rules/versions/${encodeURIComponent(versionId)}`);
  const body = requireRecord(response, "Invalid season rules version response.");
  return readString(body, "rules_text", "Invalid season rules version response.");
}

// Seasons the signed-in commissioner (or admin) manages that have saved rules to copy.
export async function listSeasonRulesCopySources(
  excludeSeasonId?: string
): Promise<SeasonRulesCopySource[]> {
  const query = excludeSeasonId
    ? `?${new URLSearchParams({ exclude_season_id: excludeSeasonId }).toString()}`
    : "";
  const response = await apiFetch<
    ApiOperationResponse<"/api/v1/seasons/rules/copy-sources", "get">
  >(`/seasons/rules/copy-sources${query}`);
  const body = requireRecord(response, "Invalid season rules copy sources response.");
  return readArray(body, "items").map((item) => {
    const source = requireRecord(item, "Invalid season rules copy sources response.");
    return {
      id: readString(source, "id", "Invalid season rules copy sources response."),
      name: readString(source, "name", "Invalid season rules copy sources response."),
      updatedAt: readString(source, "updated_at", "Invalid season rules copy sources response.")
    };
  });
}

// A season's current rules text: the text of its newest version.
export async function loadCurrentSeasonRulesText(seasonId: string): Promise<string> {
  const [latest] = await listSeasonRulesVersions(seasonId);
  return latest ? await loadSeasonRulesVersionText(seasonId, latest.id) : "";
}

export async function publishSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/publish", "post">>(`/seasons/${encodeURIComponent(seasonId)}/publish`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function archiveSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/archive", "post">>(`/seasons/${encodeURIComponent(seasonId)}/archive`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}


export async function finishCatchUp(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/catch-up/finish", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/catch-up/finish`,
    { method: "POST" }
  );
  return normalizeSeasonEnvelope(response);
}

export interface SeasonCatchUpStatus {
  missingResults: Array<{ matchId: string; roundNumber: number; playerOneName: string; playerTwoName: string }>;
  missingWeeklyAdds: Array<{ userId: string; displayName: string; weekNumbers: number[] }>;
}

export async function loadCatchUpStatus(seasonId: string): Promise<SeasonCatchUpStatus> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/catch-up", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/catch-up`
  );
  const body = requireRecord(response, "Invalid catch-up response.");
  // A missing list would read as nothing missing, and finishing catch-up can't be undone.
  return {
    missingResults: readRequiredArray(body, "missing_results", "Invalid catch-up response.").map((item) => {
      const row = requireRecord(item, "Invalid catch-up response.");
      return {
        matchId: readString(row, "match_id", "Invalid catch-up response."),
        roundNumber: readNumber(row, "round_number", "Invalid catch-up response."),
        playerOneName: readString(row, "player_one_name", "Invalid catch-up response."),
        playerTwoName: readString(row, "player_two_name", "Invalid catch-up response.")
      };
    }),
    missingWeeklyAdds: readRequiredArray(body, "missing_weekly_adds", "Invalid catch-up response.").map((item) => {
      const row = requireRecord(item, "Invalid catch-up response.");
      return {
        userId: readString(row, "user_id", "Invalid catch-up response."),
        displayName: readString(row, "display_name", "Invalid catch-up response."),
        weekNumbers: readRequiredArray(row, "week_numbers", "Invalid catch-up response.").map((week) => {
          if (typeof week !== "number") {
            throw new Error("Invalid catch-up response.");
          }
          return week;
        })
      };
    })
  };
}

export async function cancelSeason(seasonId: string): Promise<void> {
  await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/cancel", "post">>(`/seasons/${encodeURIComponent(seasonId)}/cancel`, {
    method: "POST"
  });
}

export async function cancelUpcomingSeason(seasonId: string): Promise<void> {
  await cancelSeason(seasonId);
}

export async function loadSeasonSchedule(
  seasonId: string,
  view: SeasonScheduleView = "published"
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule?view=${encodeURIComponent(view)}`
  );
  return normalizeScheduleEnvelope(response);
}

export async function replaceDraftSchedule(
  seasonId: string,
  payload: ReplaceDraftSchedulePayload
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/draft", "put">>(`/seasons/${encodeURIComponent(seasonId)}/schedule/draft`, {
    body: {
      byes: payload.byes.map((bye) => ({
        round_number: bye.roundNumber,
        user_id: bye.userId
      })),
      matches: payload.matches.map((match) => ({
        player_one_user_id: match.playerOneUserId,
        player_two_user_id: match.playerTwoUserId,
        round_number: match.roundNumber
      })),
      replace_existing: payload.replaceExisting
    } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/draft", "put">,
    method: "PUT"
  });
  return normalizeScheduleEnvelope(response);
}

export async function generateDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/draft/generate", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/generate`,
    {
      body: { replace_existing: replaceExisting } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/draft/generate", "post">,
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function shuffleDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/draft/shuffle", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/shuffle`,
    {
      body: { replace_existing: replaceExisting } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/draft/shuffle", "post">,
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function validateDraftSchedule(seasonId: string): Promise<ScheduleValidation> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/draft/validation", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/validation`
  );
  const body = requireRecord(response, "Invalid schedule validation response.");
  return normalizeScheduleValidation(body.validation);
}

export async function publishSeasonSchedule(seasonId: string): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/publish", "post">>(`/seasons/${encodeURIComponent(seasonId)}/schedule/publish`, {
    method: "POST"
  });
  return normalizeScheduleEnvelope(response);
}

export async function setScheduleMainTable(
  seasonId: string,
  matchId: string,
  isMainTable: boolean
): Promise<ScheduleMatch> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}/main-table", "put">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(
      matchId
    )}/main-table`,
    {
      body: { is_main_table: isMainTable } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}/main-table", "put">,
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

// A time sets its New York date on the server; a date without a time goes as agreedMatchDate (D-155).
// No time and no date clears the agreement.
export async function setScheduleAgreedTime(
  seasonId: string,
  matchId: string,
  agreedMatchTimeAt: string | null,
  agreedMatchDate: string | null = null
): Promise<ScheduleMatch> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}/agreed-time", "put">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(
      matchId
    )}/agreed-time`,
    {
      body: {
        ...(agreedMatchDate === null ? {} : { agreed_match_date: agreedMatchDate }),
        agreed_match_time_at: agreedMatchTimeAt
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}/agreed-time", "put">,
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

export async function editPublishedMatch(
  seasonId: string,
  matchId: string,
  payload: EditPublishedMatchPayload
): Promise<ScheduleMatch> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}", "put">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(matchId)}`,
    {
      body: {
        player_one_user_id: payload.playerOneUserId,
        player_two_user_id: payload.playerTwoUserId,
        round_number: payload.roundNumber
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/schedule/matches/{match_id}", "put">,
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

export async function loadMatchResultState(seasonId: string, matchId: string): Promise<MatchResultState> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result`
  );
  const body = requireRecord(response, "Invalid match result response.");
  return {
    lockedReason: readNullableString(body, "locked_reason"),
    result: body.result === null ? null : normalizeMatchResult(body.result),
    timeZones: Object.fromEntries(
      [body.player_one, body.player_two].flatMap((player) => (player ? [[player.id, player.time_zone]] : []))
    )
  };
}

// The result alone: null while the match has none.
export async function loadMatchResult(seasonId: string, matchId: string): Promise<MatchResult | null> {
  return (await loadMatchResultState(seasonId, matchId)).result;
}

function matchResultPath(seasonId: string, matchId: string): string {
  return `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result`;
}

export async function submitMatchResult(
  seasonId: string,
  matchId: string,
  payload: SubmitMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "post">>(
    matchResultPath(seasonId, matchId),
    {
      body: resultScoreRequestBody(payload),
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function editMatchResult(
  seasonId: string,
  matchId: string,
  payload: EditMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "patch">>(
    matchResultPath(seasonId, matchId),
    {
      body: {
        ...resultScoreRequestBody(payload),
        entry_version: payload.entryVersion
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "patch">,
      method: "PATCH"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function withdrawMatchResult(
  seasonId: string,
  matchId: string,
  entryVersion: string
): Promise<MatchResult> {
  const params = new URLSearchParams({ entry_version: entryVersion });
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "delete">>(
    `${matchResultPath(seasonId, matchId)}?${params.toString()}`,
    { method: "DELETE" }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function confirmMatchResult(
  seasonId: string,
  matchId: string,
  payload: AnswerMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/confirm", "post">>(
    `${matchResultPath(seasonId, matchId)}/confirm`,
    {
      body: {
        entry_version: payload.entryVersion,
        season_deck_id: payload.seasonDeckId
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result/confirm", "post">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function disputeMatchResult(
  seasonId: string,
  matchId: string,
  payload: DisputeMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/dispute", "post">>(
    `${matchResultPath(seasonId, matchId)}/dispute`,
    {
      body: {
        entry_version: payload.entryVersion,
        season_deck_id: payload.seasonDeckId,
        note: payload.note
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result/dispute", "post">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function resolveMatchResult(
  seasonId: string,
  matchId: string,
  payload: ResolveMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/resolve", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/resolve`,
    {
      body: {
        submission_id: payload.submissionId,
        winner_user_id: payload.winnerUserId,
        player_one_game_wins: payload.playerOneGameWins,
        player_two_game_wins: payload.playerTwoGameWins
      } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result/resolve", "post">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function resetMatchResult(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/reset", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result/reset`,
    { method: "POST" }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function forfeitMatch(
  seasonId: string,
  matchId: string,
  payload: ForfeitMatchPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/forfeit", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/forfeit`,
    {
      body: { winner_user_id: payload.winnerUserId } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result/forfeit", "post">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function cancelMatch(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/matches/{match_id}/result/cancel", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result/cancel`,
    { method: "POST" }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function loadSeasonStandings(seasonId: string): Promise<StandingRow[]> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/standings", "get">>(`/seasons/${encodeURIComponent(seasonId)}/standings`);
  const body = requireRecord(response, "Invalid standings response.");
  return readArray(body, "standings").map(normalizeStandingRow);
}

export async function loadWeeklySeasonStandings(
  seasonId: string,
  weekNumber: number
): Promise<StandingRow[]> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/standings", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/standings?week=${encodeURIComponent(String(weekNumber))}`
  );
  const body = requireRecord(response, "Invalid standings response.");
  return readArray(body, "standings").map(normalizeStandingRow);
}

export async function loadPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs", "get">>(`/seasons/${encodeURIComponent(seasonId)}/playoffs`);
  return normalizePlayoffBracketEnvelope(response);
}

export async function loadPlayoffBracketById(
  seasonId: string,
  playoffId: string
): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/{playoff_id}", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}`
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function loadRegularSeasonSnapshotForPlayoff(
  seasonId: string,
  playoffId: string
): Promise<RegularSeasonSnapshot> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/{playoff_id}/regular-season", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}/regular-season`
  );
  return normalizeRegularSeasonSnapshotEnvelope(response);
}

export async function generatePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/generate", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/generate`,
    {
      body: {} satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/playoffs/generate", "post">,
      method: "POST"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function adjustDraftPlayoffSeeds(
  seasonId: string,
  seedUserIds: string[]
): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/draft/seeds", "put">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/draft/seeds`,
    {
      body: { seed_user_ids: seedUserIds } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/playoffs/draft/seeds", "put">,
      method: "PUT"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

// keepSeedOrder publishes the draft's seeds even when the standings now order the players differently (#594).
export async function publishPlayoffBracket(seasonId: string, keepSeedOrder = false): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/publish", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/publish`,
    {
      // The body is optional, so ApiOperationRequestBody can't name it.
      body: { keep_seed_order: keepSeedOrder } satisfies ApiSchema<"PlayoffPublishRequest">,
      method: "POST"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function finalizePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/finalize", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/finalize`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function reopenPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/playoffs/reopen", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/reopen`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function loadSeasonParticipants(
  seasonId: string,
  { limit = 50, offset = 0 }: PagedRequest = {}
): Promise<SeasonParticipantsResponse> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/participants", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/participants?${params.toString()}`
  );
  const body = requireRecord(response, "Invalid season participants response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonParticipant),
    pendingInvites: readArray(body, "pending_invites").map(normalizeInvite),
    capabilities: normalizeParticipationCapabilities(body.capabilities),
    pagination: normalizePagination(body.pagination)
  };
}

export async function searchSeasonInviteCandidates(
  seasonId: string,
  { query = "", limit = 25, offset = 0 }: SeasonInviteCandidateSearchRequest = {}
): Promise<SeasonInviteCandidateSearchResponse> {
  const params = new URLSearchParams();
  const normalizedQuery = query.trim();
  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/invites/search", "get">>(
    `/seasons/${encodeURIComponent(seasonId)}/invites/search?${params.toString()}`
  );
  const body = requireRecord(response, "Invalid season invite candidate response.");
  return {
    items: readArray(body, "items").map(normalizeInviteCandidate),
    pagination: normalizePagination(body.pagination)
  };
}

export async function removeSeasonParticipant(
  seasonId: string,
  participantUserId: string
): Promise<void> {
  await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/participants/{participant_user_id}", "delete">>(
    `/seasons/${encodeURIComponent(seasonId)}/participants/${encodeURIComponent(
      participantUserId
    )}`,
    { method: "DELETE" }
  );
}

export async function sendSeasonInvite(
  seasonId: string,
  inviteeUserId: string
): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/invites", "post">>(`/seasons/${encodeURIComponent(seasonId)}/invites`, {
    body: { invitee_user_id: inviteeUserId.trim() } satisfies ApiOperationRequestBody<"/api/v1/seasons/{season_id}/invites", "post">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function cancelSeasonInvite(
  seasonId: string,
  inviteId: string
): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/{season_id}/invites/{invite_id}/cancel", "post">>(
    `/seasons/${encodeURIComponent(seasonId)}/invites/${encodeURIComponent(inviteId)}/cancel`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function lookupSeasonInvite(token: string): Promise<SeasonInviteLookup | null> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/invites/lookup", "post">>("/seasons/invites/lookup", {
    body: { token: token.trim() } satisfies ApiOperationRequestBody<"/api/v1/seasons/invites/lookup", "post">,
    method: "POST"
  });
  const invite = readNullableRecord(requireRecord(response, "Invalid season invite response.").invite);
  if (!invite) {
    return null;
  }
  const season = requireRecord(invite.season, "Invalid season invite response.");
  return {
    status: readString(invite, "status", "Invalid season invite response.") as SeasonInviteStatus,
    expiresAt: readString(invite, "expires_at", "Invalid season invite response."),
    invitedByName: readString(invite, "invited_by_display_name", "Invalid season invite response."),
    canceledByName: readNullableString(invite, "canceled_by_display_name"),
    season: {
      id: readString(season, "id", "Invalid season invite response."),
      name: readString(season, "name", "Invalid season invite response."),
      setCode: readNullableString(season, "set_code"),
      seasonStartDate: readNullableString(season, "season_start_date"),
      seasonEndDate: readNullableString(season, "season_end_date"),
      playoffStartDate: readNullableString(season, "playoff_start_date"),
      playoffEndDate: readNullableString(season, "playoff_end_date"),
      activePlayerCount: readNumber(season, "active_player_count", "Invalid season invite response."),
      participantLimit: readNumber(season, "participant_limit", "Invalid season invite response."),
      initialPackCount: readNumber(season, "initial_pack_count", "Invalid season invite response."),
      joiningOpen: readBoolean(season, "joining_open"),
      isFull: readBoolean(season, "is_full")
    }
  };
}

export async function acceptSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/invites/accept", "post">>("/seasons/invites/accept", {
    body: { token: token.trim() } satisfies ApiOperationRequestBody<"/api/v1/seasons/invites/accept", "post">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function acceptSeasonInviteById(inviteId: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/invites/{invite_id}/accept", "post">>(
    `/seasons/invites/${encodeURIComponent(inviteId)}/accept`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function declineSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/invites/decline", "post">>("/seasons/invites/decline", {
    body: { token: token.trim() } satisfies ApiOperationRequestBody<"/api/v1/seasons/invites/decline", "post">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function declineSeasonInviteById(inviteId: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/invites/{invite_id}/decline", "post">>(
    `/seasons/invites/${encodeURIComponent(inviteId)}/decline`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function listNotifications({
  status = "unread",
  limit = 25,
  offset = 0
}: NotificationListRequest = {}): Promise<NotificationsResponse> {
  const params = new URLSearchParams({
    status,
    limit: String(limit),
    offset: String(offset)
  });
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/notifications", "get">>(`/seasons/notifications?${params.toString()}`);
  const body = requireRecord(response, "Invalid notification response.");
  return {
    items: readArray(body, "items").map(normalizeNotification),
    pagination: normalizePagination(body.pagination)
  };
}

export async function markNotificationRead(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/notifications/{notification_id}/read", "post">>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

export async function archiveNotification(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<ApiOperationResponse<"/api/v1/seasons/notifications/{notification_id}/archive", "post">>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/archive`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

function settingsRequestBody(
  payload: SeasonSettingsPayload
): Omit<ApiOperationRequestBody<"/api/v1/seasons/{season_id}/settings", "put">, "name"> {
  const body = {
    selected_set_id: payload.selectedSetId || null,
    secondary_selected_set_id:
      payload.additionalSelectedSetIds?.[0] ?? payload.secondarySelectedSetId ?? null,
    additional_selected_set_ids:
      payload.additionalSelectedSetIds ??
      (payload.secondarySelectedSetId ? [payload.secondarySelectedSetId] : []),
    season_start_date: payload.seasonStartDate || null,
    week_start_day: payload.weekStartDay,
    business_timezone: payload.businessTimezone,
    season_end_date: payload.seasonEndDate || null,
    playoff_start_date: payload.playoffStartDate || null,
    playoff_end_date: payload.playoffEndDate || null,
    playoff_slots: payload.playoffSlots,
    participant_limit: payload.participantLimit,
    deck_minimum_size: payload.deckMinimumSize,
    initial_pack_count: payload.initialPackCount,
    season_pack_count: payload.seasonPackCount,
    secondary_season_pack_count: payload.secondarySeasonPackCount ?? 0,
    include_commissioner_as_member: payload.includeCommissionerAsMember ?? true,
    max_copies_per_card: payload.maxCopiesPerCard
  };
  return body;
}

function createSeasonRequestBody(
  payload: SeasonCreatePayload
): ApiOperationRequestBody<"/api/v1/seasons", "post"> {
  const body = {
    name: payload.name.trim(),
    ...settingsRequestBody(payload)
  };
  return body;
}

function normalizeSeasonEnvelope(response: ApiSchema<"SeasonEnvelope">): SeasonDetail {
  const body = requireRecord(response, "Invalid season response.");
  return normalizeSeasonDetail(body.season);
}

function normalizeSeasonDetail(value: ApiSchema<"SeasonDetailResponse">): SeasonDetail {
  const season = requireRecord(value, "Invalid season response.");
  const selectedSet = readNullableRecord(season.selected_set);
  const secondarySelectedSet = readNullableRecord(season.secondary_selected_set);
  const fallbackSet = readNullableRecord(season.included_basic_land_fallback_set);
  const additionalSelectedSets = Array.isArray(season.additional_selected_sets)
    ? season.additional_selected_sets.map((set) =>
        normalizeSeasonSelectedSet(requireRecord(set, "Invalid season response."))
      )
    : secondarySelectedSet === null
      ? []
      : [normalizeSeasonSelectedSet(secondarySelectedSet)];
  const additionalSelectedSetIds = Array.isArray(season.additional_selected_set_ids)
    ? readStringArray(season, "additional_selected_set_ids")
    : additionalSelectedSets.map((set) => set.id);
  return {
    id: readString(season, "id", "Invalid season response."),
    name: readString(season, "name", "Invalid season response."),
    status: readString(season, "status", "Invalid season response.") as SeasonStatus,
    selectedSet: selectedSet === null ? null : normalizeSeasonSelectedSet(selectedSet),
    selectedSetId:
      readNullableString(season, "selected_set_id") ??
      (selectedSet === null ? null : readString(selectedSet, "id", "Invalid season response.")),
    secondarySelectedSetId:
      readNullableString(season, "secondary_selected_set_id") ?? additionalSelectedSetIds[0] ?? null,
    additionalSelectedSets,
    additionalSelectedSetIds,
    seasonStartDate: readNullableString(season, "season_start_date"),
    weekStartDay: readString(season, "week_start_day", "Invalid season response.") as WeekDay,
    businessTimezone: readString(season, "business_timezone", "Invalid season response."),
    seasonEndDate: readNullableString(season, "season_end_date"),
    playoffStartDate: readNullableString(season, "playoff_start_date"),
    playoffEndDate: readNullableString(season, "playoff_end_date"),
    playoffSlots: readNumber(season, "playoff_slots", "Invalid season response."),
    participantLimit: readNumber(season, "participant_limit", "Invalid season response."),
    includeCommissionerAsMember: season.include_commissioner_as_member !== false,
    deckMinimumSize: readNumber(season, "deck_minimum_size", "Invalid season response."),
    initialPackCount: readNumber(season, "initial_pack_count", "Invalid season response."),
    seasonPackCount: readNumber(season, "season_pack_count", "Invalid season response."),
    secondarySeasonPackCount: readNumber(
      season,
      "secondary_season_pack_count",
      "Invalid season response."
    ),
    maxCopiesPerCard: readNullableNumber(season, "max_copies_per_card"),
    activeParticipantCount: readNumber(
      season,
      "active_participant_count",
      "Invalid season response."
    ),
    pendingInviteCount: readNumber(season, "pending_invite_count", "Invalid season response."),
    currentUserRole: readNullableString(season, "current_user_role") as SeasonRole | null,
    userIsParticipant: readBoolean(season, "user_is_participant"),
    userHasPendingInvite: readBoolean(season, "user_has_pending_invite"),
    lifecyclePhase: readString(season, "lifecycle_phase", "Invalid season response."),
    canPublish: readBoolean(season, "can_publish"),
    publishBlockers: readStringArray(season, "publish_blockers"),
    canArchive: readBoolean(season, "can_archive"),
    autoArchiveDueAt: readNullableString(season, "auto_archive_due_at"),
    catchUp: readBoolean(season, "catch_up"),
    catchUpFinishedAt: readNullableString(season, "catch_up_finished_at"),
    inCatchUp: readBoolean(season, "in_catch_up"),
    weeklyAddCurrentWeek: readNullableNumber(season, "weekly_add_current_week") ?? 1,
    includedBasicLandFallbackSet:
      fallbackSet === null
        ? null
        : {
            code: readString(fallbackSet, "code", "Invalid season response."),
            name: readString(fallbackSet, "name", "Invalid season response.")
          },
    minSeasonPackCount: readNullableNumber(season, "min_season_pack_count") ?? 0,
    minInitialPackCount: readNullableNumber(season, "min_initial_pack_count") ?? 0,
    initialPackCountLocked: readBoolean(season, "initial_pack_count_locked"),
    ...normalizeSeasonRules(season)
  };
}

function normalizeSeasonRules(value: ApiSchema<"SeasonRulesResponse">): SeasonRulesState {
  return {
    rulesText: readNullableString(value, "rules_text"),
    rulesUpdatedAt: readNullableString(value, "rules_updated_at"),
    rulesUpdatedByName: readNullableString(value, "rules_updated_by_name")
  };
}

function normalizeSeasonRulesVersion(
  value: ApiSchema<"SeasonRulesVersionResponse">
): SeasonRulesVersion {
  const version = requireRecord(value, "Invalid season rules version response.");
  return {
    id: readString(version, "id", "Invalid season rules version response."),
    createdAt: readString(version, "created_at", "Invalid season rules version response."),
    createdByName: readNullableString(version, "created_by_name")
  };
}

function normalizeSeasonSelectedSet(set: ApiSchema<"SeasonSelectedSetResponse">): SeasonSelectedSet {
  return {
    id: readString(set, "id", "Invalid season response."),
    code: readString(set, "code", "Invalid season response."),
    name: readString(set, "name", "Invalid season response."),
    groupCode: readNullableString(set, "group_code"),
    groupName: readNullableString(set, "group_name")
  };
}

function normalizeCommissionerDashboardMember(
  value: ApiSchema<"CommissionerDashboardMemberResponse">
): CommissionerDashboardMember {
  const member = requireRecord(value, "Invalid commissioner dashboard response.");
  return {
    user: normalizeUserSummary(member.user, "Invalid commissioner dashboard response."),
    position: readNumber(member, "position", "Invalid commissioner dashboard response."),
    matchRecord: readString(member, "match_record", "Invalid commissioner dashboard response."),
    totalCardPoolCount: readNumber(
      member,
      "total_card_pool_count",
      "Invalid commissioner dashboard response."
    )
  };
}

function normalizeSeasonParticipant(value: ApiSchema<"SeasonParticipantResponse">): SeasonParticipant {
  const participant = requireRecord(value, "Invalid season participants response.");
  return {
    id: readString(participant, "id", "Invalid season participants response."),
    user: normalizeMemberSummary(participant.user, "Invalid season participants response."),
    role: readString(participant, "role", "Invalid season participants response.") as SeasonRole,
    status: readString(
      participant,
      "status",
      "Invalid season participants response."
    ) as SeasonParticipantStatus,
    joinedVia: readString(participant, "joined_via", "Invalid season participants response."),
    joinedAt: readNullableString(participant, "joined_at"),
    removedAt: readNullableString(participant, "removed_at"),
    availableActions: readOptionalStringArray(participant, "available_actions")
  };
}

function normalizeInviteCandidate(
  value: ApiSchema<"SeasonInviteCandidateResponse">
): SeasonInviteCandidate {
  const candidate = requireRecord(value, "Invalid season invite candidate response.");
  return {
    userId: readString(candidate, "user_id", "Invalid season invite candidate response."),
    username: readString(candidate, "username", "Invalid season invite candidate response."),
    inviteId: readNullableString(candidate, "invite_id"),
    inviteStatus: readString(
      candidate,
      "invite_status",
      "Invalid season invite candidate response."
    ) as SeasonInviteCandidateStatus,
    canInvite: readBoolean(candidate, "can_invite")
  };
}

function normalizeParticipationCapabilities(
  value: ApiSchema<"SeasonParticipationCapabilitiesResponse">
): SeasonParticipationCapabilities {
  const capabilities = requireRecord(value, "Invalid season participants response.");
  return {
    canInviteUsers: readBoolean(capabilities, "can_invite_users"),
    canRemoveParticipants: readBoolean(capabilities, "can_remove_participants")
  };
}

function normalizeInviteEnvelope(response: ApiSchema<"SeasonInviteEnvelope">): SeasonInvite {
  const body = requireRecord(response, "Invalid season invite response.");
  return normalizeInvite(body.invite);
}

function normalizeInvite(value: ApiSchema<"SeasonInviteResponse">): SeasonInvite {
  const invite = requireRecord(value, "Invalid season invite response.");
  return {
    id: readString(invite, "id", "Invalid season invite response."),
    seasonId: readString(invite, "season_id", "Invalid season invite response."),
    invitee: normalizeUserSummary(invite.invitee, "Invalid season invite response."),
    invitedBy: normalizeUserSummary(invite.invited_by, "Invalid season invite response."),
    status: readString(invite, "status", "Invalid season invite response.") as SeasonInviteStatus,
    expiresAt: readString(invite, "expires_at", "Invalid season invite response."),
    sentAt: readNullableString(invite, "sent_at"),
    resentAt: readNullableString(invite, "resent_at"),
    acceptedAt: readNullableString(invite, "accepted_at"),
    declinedAt: readNullableString(invite, "declined_at"),
    canceledAt: readNullableString(invite, "canceled_at"),
    availableActions: readOptionalStringArray(invite, "available_actions")
  };
}

function normalizeNotificationEnvelope(
  response: ApiSchema<"NotificationEnvelope">
): SeasonNotification {
  const body = requireRecord(response, "Invalid notification response.");
  return normalizeNotification(body.notification);
}

function normalizeNotification(value: ApiSchema<"NotificationResponse">): SeasonNotification {
  const notification = requireRecord(value, "Invalid notification response.");
  return {
    id: readString(notification, "id", "Invalid notification response."),
    seasonId: readNullableString(notification, "season_id"),
    actorUserId: readNullableString(notification, "actor_user_id"),
    type: readString(notification, "type", "Invalid notification response.") as NotificationType,
    status: readString(notification, "status", "Invalid notification response.") as NotificationStatus,
    title: readString(notification, "title", "Invalid notification response."),
    body: readNullableString(notification, "body"),
    resourceType: readNullableString(notification, "resource_type"),
    resourceId: readNullableString(notification, "resource_id"),
    inviteClosed: notification.invite_actionable === false,
    seasonName: readNullableString(notification, "season_name"),
    actorName: readNullableString(notification, "actor_name"),
    metadata: normalizeMetadata(notification.metadata),
    readAt: readNullableString(notification, "read_at"),
    archivedAt: readNullableString(notification, "archived_at"),
    createdAt: readNullableString(notification, "created_at")
  };
}

function resultScoreRequestBody(
  payload: SubmitMatchResultPayload
): ApiOperationRequestBody<"/api/v1/seasons/{season_id}/matches/{match_id}/result", "post"> {
  return {
    winner_user_id: payload.winnerUserId,
    player_one_game_wins: payload.playerOneGameWins,
    player_two_game_wins: payload.playerTwoGameWins,
    note: payload.note,
    season_deck_id: payload.seasonDeckId
  };
}

function normalizeScheduleEnvelope(response: ApiSchema<"ScheduleEnvelope">): SeasonSchedule {
  const body = requireRecord(response, "Invalid schedule response.");
  return normalizeSchedule(body.schedule);
}

function normalizeSchedule(value: ApiSchema<"ScheduleResponse">): SeasonSchedule {
  const schedule = requireRecord(value, "Invalid schedule response.");
  return {
    id: readString(schedule, "id", "Invalid schedule response."),
    seasonId: readString(schedule, "season_id", "Invalid schedule response."),
    status: readString(schedule, "status", "Invalid schedule response.") as SeasonScheduleStatus,
    version: readNumber(schedule, "version", "Invalid schedule response."),
    publishedAt: readNullableString(schedule, "published_at"),
    rounds: readArray(schedule, "rounds").map(normalizeScheduleRound),
    matches: readArray(schedule, "matches").map(normalizeScheduleMatch),
    validation: normalizeScheduleValidation(schedule.validation),
    warnings: readOptionalStringArray(schedule, "warnings"),
    participants: readArray(schedule, "participants").flatMap(
      (player) => normalizeNullableSchedulePlayer(player) ?? []
    )
  };
}

function normalizeScheduleRound(value: ApiSchema<"ScheduleRoundResponse">): ScheduleRound {
  const round = requireRecord(value, "Invalid schedule response.");
  return {
    id: readString(round, "id", "Invalid schedule response."),
    roundNumber: readNumber(round, "round_number", "Invalid schedule response."),
    label: readString(round, "label", "Invalid schedule response."),
    roundStartDate: readNullableString(round, "round_start_date")
  };
}

function normalizeScheduleMatch(value: ApiSchema<"ScheduleMatchResponse">): ScheduleMatch {
  const match = requireRecord(value, "Invalid schedule response.");
  return {
    id: readString(match, "id", "Invalid schedule response."),
    roundNumber: readNumber(match, "round_number", "Invalid schedule response."),
    roundLabel: readString(match, "round_label", "Invalid schedule response."),
    roundStartDate: readNullableString(match, "round_start_date"),
    status: readString(match, "status", "Invalid schedule response.") as SeasonMatchStatus,
    isBye: readBoolean(match, "is_bye"),
    isMainTable: readBoolean(match, "is_main_table"),
    playerOne: normalizeNullableSchedulePlayer(match.player_one),
    playerTwo: normalizeNullableSchedulePlayer(match.player_two),
    byePlayer: normalizeNullableSchedulePlayer(match.bye_player),
    agreedMatchTimeAt: readNullableString(match, "agreed_match_time_at"),
    agreedMatchDate: readNullableString(match, "agreed_match_date"),
    agreedMatchTimeSetByUserId: readNullableString(match, "agreed_match_time_set_by_user_id"),
    resultSummary: normalizeNullableScheduleResultSummary(match.result_summary)
  };
}

function normalizeNullableScheduleResultSummary(
  value: ApiSchema<"ScheduleResultSummaryResponse"> | null
): ScheduleResultSummary | null {
  if (value === null || value === undefined) {
    return null;
  }
  const summary = requireRecord(value, "Invalid schedule response.");
  return {
    status: readString(summary, "status", "Invalid schedule response."),
    winnerUserId: readNullableString(summary, "winner_user_id"),
    playerOneGameWins: readNullableNumber(summary, "player_one_game_wins"),
    playerTwoGameWins: readNullableNumber(summary, "player_two_game_wins"),
    displayText: readString(summary, "display_text", "Invalid schedule response.")
  };
}

// An action's answer, which always carries the result it saved.
function normalizeMatchResultEnvelope(response: ApiSchema<"MatchResultEnvelope">): MatchResult {
  const body = requireRecord(response, "Invalid match result response.");
  if (body.result === null) {
    throw new Error("Invalid match result response.");
  }
  return normalizeMatchResult(body.result);
}

function normalizeMatchResult(value: ApiSchema<"MatchResultResponse">): MatchResult {
  const result = requireRecord(value, "Invalid match result response.");
  return {
    id: readString(result, "id", "Invalid match result response."),
    matchId: readString(result, "match_id", "Invalid match result response."),
    status: readString(result, "status", "Invalid match result response.") as SeasonMatchResultStatus,
    winnerUserId: readNullableString(result, "winner_user_id"),
    playerOneGameWins: readNullableNumber(result, "player_one_game_wins"),
    playerTwoGameWins: readNullableNumber(result, "player_two_game_wins"),
    attemptNumber: readNumber(result, "attempt_number", "Invalid match result response."),
    autoConfirmAt: readNullableString(result, "auto_confirm_at"),
    resolvedByUserId: readNullableString(result, "resolved_by_user_id"),
    resolvedAt: readNullableString(result, "resolved_at"),
    resolutionSource: readNullableString(result, "resolution_source"),
    submissions: readArray(result, "submissions").map(normalizeResultSubmission)
  };
}

function normalizeResultSubmission(value: ApiSchema<"ResultSubmissionResponse">): ResultSubmission {
  const submission = requireRecord(value, "Invalid match result response.");
  return {
    id: readString(submission, "id", "Invalid match result response."),
    userId: readString(submission, "user_id", "Invalid match result response."),
    kind: readString(submission, "kind", "Invalid match result response.") as ResultSubmissionKind,
    winnerUserId: readNullableString(submission, "winner_user_id"),
    playerOneGameWins: readNullableNumber(submission, "player_one_game_wins"),
    playerTwoGameWins: readNullableNumber(submission, "player_two_game_wins"),
    note: readNullableString(submission, "note"),
    seasonDeckId: readNullableString(submission, "season_deck_id"),
    seasonDeckName: readNullableString(submission, "season_deck_name"),
    hasDeck: readBoolean(submission, "has_deck"),
    submittedDeck: normalizeNullableSubmittedDeck(submission.submitted_deck),
    submittedAt: readString(submission, "submitted_at", "Invalid match result response."),
    updatedAt: readString(submission, "updated_at", "Invalid match result response.")
  };
}

function normalizeNullableSubmittedDeck(
  value: ApiSchema<"SubmittedDeckResponse"> | null
): SubmittedDeck | null {
  if (value === null || value === undefined) {
    return null;
  }
  const deck = requireRecord(value, "Invalid match result response.");
  return {
    seasonDeckId: readNullableString(deck, "season_deck_id"),
    seasonDeckName: readString(deck, "season_deck_name", "Invalid match result response."),
    currentDeckName: readNullableString(deck, "current_deck_name"),
    cards: readArray(deck, "cards").map((cardValue) => {
      const card = requireRecord(cardValue, "Invalid match result response.");
      return {
        cardPrintingId: readString(card, "card_printing_id", "Invalid match result response."),
        cardName: readString(card, "card_name", "Invalid match result response."),
        setCode: readString(card, "set_code", "Invalid match result response."),
        collectorNumber: readString(card, "collector_number", "Invalid match result response."),
        card: normalizeCardSearchItem(card.card)
      };
    })
  };
}

function normalizeStandingRow(value: ApiSchema<"StandingRowResponse">): StandingRow {
  const row = requireRecord(value, "Invalid standings response.");
  return {
    rank: readNumber(row, "rank", "Invalid standings response."),
    member: normalizeMemberSummary(row.member, "Invalid standings response."),
    matchRecord: readString(row, "match_record", "Invalid standings response."),
    gameWins: readNumber(row, "game_wins", "Invalid standings response."),
    totalPoints: readNumber(row, "total_points", "Invalid standings response."),
    powerRanking: readString(row, "power_ranking", "Invalid standings response.")
  };
}

function normalizePlayoffBracketEnvelope(
  response: ApiSchema<"PlayoffBracketEnvelope">
): PlayoffBracket {
  const body = requireRecord(response, "Invalid playoff bracket response.");
  return normalizePlayoffBracket(body.playoff_bracket);
}

function normalizePlayoffBracket(value: ApiSchema<"PlayoffBracketResponse">): PlayoffBracket {
  const bracket = requireRecord(value, "Invalid playoff bracket response.");
  return {
    id: readString(bracket, "id", "Invalid playoff bracket response."),
    seasonId: readString(bracket, "season_id", "Invalid playoff bracket response."),
    status: readString(
      bracket,
      "status",
      "Invalid playoff bracket response."
    ) as PlayoffBracketStatus,
    size: readNumber(bracket, "size", "Invalid playoff bracket response."),
    schedule: normalizePlayoffSchedule(bracket.schedule),
    generatedAt: readString(bracket, "generated_at", "Invalid playoff bracket response."),
    generatedByUserId: readString(
      bracket,
      "generated_by_user_id",
      "Invalid playoff bracket response."
    ),
    publishedAt: readNullableString(bracket, "published_at"),
    publishedByUserId: readNullableString(bracket, "published_by_user_id"),
    finalizedAt: readNullableString(bracket, "finalized_at"),
    finalizedByUserId: readNullableString(bracket, "finalized_by_user_id"),
    reopenedAt: readNullableString(bracket, "reopened_at"),
    reopenedByUserId: readNullableString(bracket, "reopened_by_user_id"),
    championUserId: readNullableString(bracket, "champion_user_id"),
    resultActivityStarted: bracket.result_activity_started ?? null,
    seeds: readArray(bracket, "seeds").map(normalizePlayoffSeed),
    matches: readArray(bracket, "matches").map(normalizePlayoffMatch),
    warnings: readOptionalStringArray(bracket, "warnings")
  };
}

function normalizePlayoffSchedule(value: ApiSchema<"PlayoffScheduleResponse">): PlayoffSchedule {
  const schedule = requireRecord(value, "Invalid playoff bracket response.");
  return {
    id: readString(schedule, "id", "Invalid playoff bracket response."),
    seasonId: readString(schedule, "season_id", "Invalid playoff bracket response."),
    kind: readString(schedule, "kind", "Invalid playoff bracket response.") as SeasonScheduleKind,
    status: readString(
      schedule,
      "status",
      "Invalid playoff bracket response."
    ) as SeasonScheduleStatus,
    version: readNumber(schedule, "version", "Invalid playoff bracket response."),
    publishedAt: readNullableString(schedule, "published_at")
  };
}

function normalizePlayoffSeed(value: ApiSchema<"PlayoffSeedResponse">): PlayoffSeed {
  const seed = requireRecord(value, "Invalid playoff bracket response.");
  return {
    id: readString(seed, "id", "Invalid playoff bracket response."),
    seedNumber: readNumber(seed, "seed_number", "Invalid playoff bracket response."),
    userId: readString(seed, "user_id", "Invalid playoff bracket response."),
    seasonParticipantId: readString(
      seed,
      "season_participant_id",
      "Invalid playoff bracket response."
    ),
    finalPlace: readNullableNumber(seed, "final_place"),
    finalLabel: readNullableString(seed, "final_label")
  };
}

function normalizePlayoffMatch(value: ApiSchema<"PlayoffMatchResponse">): PlayoffMatch {
  const match = requireRecord(value, "Invalid playoff bracket response.");
  return {
    id: readString(match, "id", "Invalid playoff bracket response."),
    roundNumber: readNumber(match, "round_number", "Invalid playoff bracket response."),
    matchNumber: readNumber(match, "match_number", "Invalid playoff bracket response."),
    label: readString(match, "label", "Invalid playoff bracket response."),
    bracketStage: readString(match, "bracket_stage", "Invalid playoff bracket response."),
    matchId: readNullableString(match, "match_id"),
    playerOneSeedNumber: readNullableNumber(match, "player_one_seed_number"),
    playerOneUserId: readNullableString(match, "player_one_user_id"),
    playerTwoSeedNumber: readNullableNumber(match, "player_two_seed_number"),
    playerTwoUserId: readNullableString(match, "player_two_user_id"),
    winnerUserId: readNullableString(match, "winner_user_id"),
    loserUserId: readNullableString(match, "loser_user_id"),
    winnerPlace: readNullableNumber(match, "winner_place"),
    loserPlace: readNullableNumber(match, "loser_place"),
    winnerToMatchId: readNullableString(match, "winner_to_match_id"),
    winnerToSlot: readNullableString(match, "winner_to_slot"),
    loserToMatchId: readNullableString(match, "loser_to_match_id"),
    loserToSlot: readNullableString(match, "loser_to_slot"),
    agreedMatchTimeAt: readNullableString(match, "agreed_match_time_at"),
    agreedMatchDate: readNullableString(match, "agreed_match_date"),
    agreedMatchTimeSetByUserId: readNullableString(match, "agreed_match_time_set_by_user_id"),
    resultStatus: readNullableString(match, "result_status"),
    playerOneGameWins: readNullableNumber(match, "player_one_game_wins"),
    playerTwoGameWins: readNullableNumber(match, "player_two_game_wins"),
    roundStartDate: readNullableString(match, "round_start_date"),
    roundEndDate: readNullableString(match, "round_end_date")
  };
}

function normalizeRegularSeasonSnapshotEnvelope(
  response: ApiSchema<"RegularSeasonSnapshotEnvelope">
): RegularSeasonSnapshot {
  const body = requireRecord(response, "Invalid regular season snapshot response.");
  return {
    capturedAt: readString(body, "captured_at", "Invalid regular season snapshot response."),
    season: normalizeRegularSeasonSnapshotSeason(body.regular_season_snapshot),
    standings: normalizeRegularSeasonSnapshotStandings(body.regular_season_snapshot),
    leaderboard: normalizeRegularSeasonSnapshotLeaderboard(body.regular_season_snapshot),
    matches: normalizeRegularSeasonSnapshotMatches(body.regular_season_snapshot),
    participants: normalizeRegularSeasonSnapshotParticipants(body.regular_season_snapshot)
  };
}

function normalizeRegularSeasonSnapshotSeason(value: unknown): RegularSeasonSnapshotSeason {
  const snapshot = requireRecord(value, "Invalid regular season snapshot response.");
  const season = requireRecord(snapshot.season, "Invalid regular season snapshot response.");
  return {
    id: readString(season, "id", "Invalid regular season snapshot response."),
    name: readString(season, "name", "Invalid regular season snapshot response."),
    status: readString(season, "status", "Invalid regular season snapshot response.") as SeasonStatus,
    selectedSetId: readNullableString(season, "selected_set_id"),
    seasonStartDate: readNullableString(season, "season_start_date"),
    seasonEndDate: readNullableString(season, "season_end_date"),
    weekStartDay: readString(season, "week_start_day", "Invalid regular season snapshot response.") as WeekDay,
    businessTimezone: readString(
      season,
      "business_timezone",
      "Invalid regular season snapshot response."
    ),
    regularSeasonFinalizedAt: readNullableString(season, "regular_season_finalized_at"),
    playoffsFinalizedAt: readNullableString(season, "playoffs_finalized_at")
  };
}

function normalizeRegularSeasonSnapshotStandings(
  value: unknown
): RegularSeasonSnapshotStanding[] {
  const snapshot = requireRecord(value, "Invalid regular season snapshot response.");
  return readArray(snapshot, "standings").map((entry) => {
    const standing = requireRecord(entry, "Invalid regular season snapshot response.");
    return {
      rank: readNumber(standing, "rank", "Invalid regular season snapshot response."),
      userId: readString(standing, "user_id", "Invalid regular season snapshot response."),
      username: readString(standing, "username", "Invalid regular season snapshot response."),
      displayName: readNullableString(standing, "display_name"),
      matchRecord: readString(
        standing,
        "match_record",
        "Invalid regular season snapshot response."
      ),
      gameWins: readNumber(standing, "game_wins", "Invalid regular season snapshot response."),
      totalPoints: readNumber(
        standing,
        "total_points",
        "Invalid regular season snapshot response."
      ),
      powerRanking: readString(
        standing,
        "power_ranking",
        "Invalid regular season snapshot response."
      )
    };
  });
}

function normalizeRegularSeasonSnapshotLeaderboard(
  value: unknown
): RegularSeasonSnapshotSeedPreview[] {
  const snapshot = requireRecord(value, "Invalid regular season snapshot response.");
  return readArray(snapshot, "leaderboard").map((entry) => {
    const seed = requireRecord(entry, "Invalid regular season snapshot response.");
    return {
      seedNumber: readNumber(seed, "seed_number", "Invalid regular season snapshot response."),
      userId: readString(seed, "user_id", "Invalid regular season snapshot response."),
      username: readString(seed, "username", "Invalid regular season snapshot response."),
      displayName: readNullableString(seed, "display_name"),
      matchRecord: readString(seed, "match_record", "Invalid regular season snapshot response."),
      totalPoints: readNumber(seed, "total_points", "Invalid regular season snapshot response."),
      powerRanking: readString(seed, "power_ranking", "Invalid regular season snapshot response.")
    };
  });
}

function normalizeRegularSeasonSnapshotMatches(value: unknown): RegularSeasonSnapshotMatch[] {
  const snapshot = requireRecord(value, "Invalid regular season snapshot response.");
  return readArray(snapshot, "matches").map((entry) => {
    const match = requireRecord(entry, "Invalid regular season snapshot response.");
    return {
      id: readString(match, "id", "Invalid regular season snapshot response."),
      roundNumber: readNullableNumber(match, "round_number"),
      roundLabel: readNullableString(match, "round_label"),
      status: readString(match, "status", "Invalid regular season snapshot response.") as SeasonMatchStatus,
      isBye: readBoolean(match, "is_bye"),
      playerOneUserId: readNullableString(match, "player_one_user_id"),
      playerOneUsername: readNullableString(match, "player_one_username"),
      playerTwoUserId: readNullableString(match, "player_two_user_id"),
      playerTwoUsername: readNullableString(match, "player_two_username"),
      byeUserId: readNullableString(match, "bye_user_id"),
      byeUsername: readNullableString(match, "bye_username"),
      agreedMatchTimeAt: readNullableString(match, "agreed_match_time_at"),
      agreedMatchDate: readNullableString(match, "agreed_match_date"),
      resultActivityStartedAt: readNullableString(match, "result_activity_started_at"),
      resultStatus: readNullableString(match, "result_status") as SeasonMatchResultStatus | null,
      winnerUserId: readNullableString(match, "winner_user_id"),
      winnerUsername: readNullableString(match, "winner_username"),
      playerOneGameWins: readNullableNumber(match, "player_one_game_wins"),
      playerTwoGameWins: readNullableNumber(match, "player_two_game_wins"),
      resolutionSource: readNullableString(match, "resolution_source")
    };
  });
}

function normalizeRegularSeasonSnapshotParticipants(value: unknown): SeasonUserSummary[] {
  const snapshot = requireRecord(value, "Invalid regular season snapshot response.");
  return readArray(snapshot, "participants").map((entry) => {
    const participant = requireRecord(entry, "Invalid regular season snapshot response.");
    return {
      id: readString(participant, "user_id", "Invalid regular season snapshot response."),
      username: readString(participant, "username", "Invalid regular season snapshot response."),
      displayName: readNullableString(participant, "display_name")
    };
  });
}

function normalizeNullableSchedulePlayer(
  value: ApiSchema<"SchedulePlayerResponse"> | null
): SchedulePlayer | null {
  const player = readNullableRecord(value);
  if (player === null) {
    return null;
  }
  return {
    id: readString(player, "id", "Invalid schedule response."),
    username: readString(player, "username", "Invalid schedule response."),
    displayName: readNullableString(player, "display_name"),
    avatarUrl: readNullableString(player, "avatar_url")
  };
}

function normalizeScheduleValidation(
  value: ApiSchema<"ScheduleValidationResponse">
): ScheduleValidation {
  const validation = requireRecord(value, "Invalid schedule validation response.");
  return {
    isValid: readBoolean(validation, "is_valid"),
    blockers: readStringArray(validation, "blockers"),
    expectedRounds: readNumber(validation, "expected_rounds", "Invalid schedule validation response."),
    expectedPairings: readNumber(
      validation,
      "expected_pairings",
      "Invalid schedule validation response."
    )
  };
}

function normalizeUserSummary(
  value: ApiSchema<"SeasonUserSummary">,
  errorMessage: string
): SeasonUserSummary {
  const user = requireRecord(value, errorMessage);
  return {
    id: readString(user, "id", errorMessage),
    username: readString(user, "username", errorMessage),
    displayName: readNullableString(user, "display_name")
  };
}

function normalizeMemberSummary(
  value: ApiSchema<"SeasonMemberSummary"> | ApiSchema<"StandingsMemberResponse">,
  errorMessage: string
): SeasonMemberSummary {
  const user = requireRecord(value, errorMessage);
  return {
    ...normalizeUserSummary(user, errorMessage),
    avatarUrl: readNullableString(user, "avatar_url")
  };
}

function normalizePagination(value: ApiSchema<"SearchPagination">): SearchPagination {
  const pagination = requireRecord(value, "Invalid pagination response.");
  return {
    limit: readNumber(pagination, "limit", "Invalid pagination response."),
    offset: readNumber(pagination, "offset", "Invalid pagination response."),
    hasMore: readBoolean(pagination, "has_more")
  };
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, metadataValue]) => [snakeToCamel(key), metadataValue])
  );
}

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function readNullableRecord<T>(value: T | null | undefined): T | null {
  return isRecord(value) ? (value as T) : null;
}

function requireRecord<T>(
  value: T,
  errorMessage: string
): T extends object ? T : Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(errorMessage);
  }
  return value as T extends object ? T : Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ArrayValue<T, Field extends keyof T> = Extract<T[Field], readonly unknown[]> extends never
  ? unknown[]
  : Extract<T[Field], readonly unknown[]>;

function readArray<T, Field extends keyof T>(value: T, field: Field): ArrayValue<T, Field> {
  const fieldValue = value[field];
  return (Array.isArray(fieldValue) ? fieldValue : []) as ArrayValue<T, Field>;
}

function readRequiredArray<T, Field extends keyof T>(
  value: T,
  field: Field,
  errorMessage: string
): ArrayValue<T, Field> {
  if (!Array.isArray(value[field])) {
    throw new Error(errorMessage);
  }
  return readArray(value, field);
}

function readStringArray<T, Field extends keyof T>(value: T, field: Field): string[] {
  return readArray(value, field).filter((item): item is string => typeof item === "string") as string[];
}

function readOptionalStringArray<T, Field extends keyof T>(value: T, field: Field): string[] {
  return readStringArray(value, field);
}

function readString<T, Field extends keyof T>(value: T, field: Field, errorMessage: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNullableString<T, Field extends keyof T>(value: T, field: Field): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}

function readNullableNumber<T, Field extends keyof T>(value: T, field: Field): number | null {
  const fieldValue = value[field];
  return typeof fieldValue === "number" ? fieldValue : null;
}

function readNumber<T, Field extends keyof T>(value: T, field: Field, errorMessage: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readBoolean<T, Field extends keyof T>(value: T, field: Field): boolean {
  return value[field] === true;
}

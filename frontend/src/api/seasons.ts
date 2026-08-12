import { apiFetch } from "./client";
import type { components } from "./generated/openapi";

type ApiSchema<Name extends keyof components["schemas"]> = components["schemas"][Name];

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
export type SeasonScheduleStatus = "draft" | "published" | "replaced";
export type SeasonScheduleView = "draft" | "published";
export type SeasonScheduleKind = "playoff" | "regular_season";
export type PlayoffBracketStatus = "draft" | "finalized" | "published";
export type CommissionerSeasonFocusKind = "current" | "upcoming" | "latest_completed" | "none";
export type SeasonInviteCandidateStatus = "accepted" | "declined" | "inviteable" | "pending";
export type NotificationType =
  | "invite_capacity_failed"
  | "invite_declined"
  | "season_invite"
  | string;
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
}

export interface SeasonUserSummary {
  id: string;
  username: string;
  displayName: string | null;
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
}

export interface SeasonDetail extends SeasonSettingsPayload {
  id: string;
  name: string;
  status: SeasonStatus;
  selectedSet: SeasonSelectedSet | null;
  secondarySelectedSet: SeasonSelectedSet | null;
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

export interface CommissionerDashboardResponse {
  focus: CommissionerSeasonFocusKind;
  season: SeasonDetail | null;
  currentWeekLabel: string | null;
  members: CommissionerDashboardMember[];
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
  user: SeasonUserSummary;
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
}

export interface ScheduleResultSummary {
  status: "tbd" | "dispute" | "confirmed" | string;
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
}

export interface SubmittedDeckCard {
  cardPrintingId: string;
  cardName: string;
  setCode: string;
  collectorNumber: string;
}

export interface SubmittedDeck {
  seasonDeckId: string;
  seasonDeckName: string;
  cards: SubmittedDeckCard[];
}

export interface ResultSubmission {
  id: string;
  userId: string;
  winnerUserId: string;
  playerOneGameWins: number;
  playerTwoGameWins: number;
  note: string | null;
  seasonDeckId: string | null;
  seasonDeckName: string | null;
  submittedDeck: SubmittedDeck | null;
  submittedAt: string;
}

export interface MatchResult {
  id: string;
  matchId: string;
  status: SeasonMatchResultStatus;
  winnerUserId: string | null;
  playerOneGameWins: number | null;
  playerTwoGameWins: number | null;
  attemptNumber: number;
  submissions: ResultSubmission[];
}

export interface SubmitMatchResultPayload {
  winnerUserId: string;
  playerOneGameWins: number;
  playerTwoGameWins: number;
  note?: string | null;
  seasonDeckId?: string | null;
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
  member: SeasonUserSummary;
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
  const response = await apiFetch<ApiSchema<"CommissionerSeasonFocusResponse">>("/seasons/commissioner-focus");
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
  const response = await apiFetch<ApiSchema<"CommissionerDashboardResponse">>("/seasons/commissioner/dashboard");
  const body = requireRecord(response, "Invalid commissioner dashboard response.");
  return {
    focus: readString(
      body,
      "focus",
      "Invalid commissioner dashboard response."
    ) as CommissionerSeasonFocusKind,
    season: body.season === null ? null : normalizeSeasonDetail(body.season),
    currentWeekLabel: readNullableString(body, "current_week_label"),
    members: readArray(body, "members").map(normalizeCommissionerDashboardMember)
  };
}

export async function loadCreateSeasonDefaults(): Promise<CreateSeasonDefaults> {
  const response = await apiFetch<ApiSchema<"SeasonCreateDefaultsResponse">>("/seasons/defaults/create");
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
  const response = await apiFetch<ApiSchema<"SeasonDraftListResponse">>(`/seasons/drafts?${params.toString()}`);
  const body = requireRecord(response, "Invalid commissioner draft seasons response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonDetail),
    pagination: normalizePagination(body.pagination)
  };
}

export async function listCommissionerUpcomingSeasons({
  limit = 25,
  offset = 0
}: PagedRequest = {}): Promise<CommissionerUpcomingSeasonsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset)
  });
  const response = await apiFetch<ApiSchema<"SeasonListResponse">>(`/seasons/commissioner/upcoming?${params.toString()}`);
  const body = requireRecord(response, "Invalid commissioner upcoming seasons response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonDetail),
    pagination: normalizePagination(body.pagination)
  };
}

export async function deleteSeasonDraft(seasonId: string): Promise<void> {
  await apiFetch<undefined>(`/seasons/${encodeURIComponent(seasonId)}/draft`, {
    method: "DELETE"
  });
}

export async function loadSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}`);
  return normalizeSeasonEnvelope(response);
}

export async function createSeason(payload: SeasonCreatePayload): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>("/seasons", {
    body: createSeasonRequestBody(payload),
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonDraft(
  seasonId: string,
  payload: SeasonCreatePayload
): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: createSeasonRequestBody(payload),
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonSettings(
  seasonId: string,
  payload: SeasonSettingsPayload
): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: settingsRequestBody(payload),
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function publishSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/publish`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function archiveSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<ApiSchema<"SeasonEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/archive`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function cancelSeason(seasonId: string): Promise<void> {
  await apiFetch<undefined>(`/seasons/${encodeURIComponent(seasonId)}/cancel`, {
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
  const response = await apiFetch<ApiSchema<"ScheduleEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule?view=${encodeURIComponent(view)}`
  );
  return normalizeScheduleEnvelope(response);
}

export async function replaceDraftSchedule(
  seasonId: string,
  payload: ReplaceDraftSchedulePayload
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiSchema<"ScheduleEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/schedule/draft`, {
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
    } satisfies ApiSchema<"ScheduleDraftReplaceRequest">,
    method: "PUT"
  });
  return normalizeScheduleEnvelope(response);
}

export async function generateDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiSchema<"ScheduleEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/generate`,
    {
      body: { replace_existing: replaceExisting } satisfies ApiSchema<"ScheduleDraftGenerationRequest">,
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function shuffleDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiSchema<"ScheduleEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/shuffle`,
    {
      body: { replace_existing: replaceExisting } satisfies ApiSchema<"ScheduleDraftGenerationRequest">,
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function validateDraftSchedule(seasonId: string): Promise<ScheduleValidation> {
  const response = await apiFetch<ApiSchema<"ScheduleValidationEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/validation`
  );
  const body = requireRecord(response, "Invalid schedule validation response.");
  return normalizeScheduleValidation(body.validation);
}

export async function publishSeasonSchedule(seasonId: string): Promise<SeasonSchedule> {
  const response = await apiFetch<ApiSchema<"ScheduleEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/schedule/publish`, {
    method: "POST"
  });
  return normalizeScheduleEnvelope(response);
}

export async function setScheduleMainTable(
  seasonId: string,
  matchId: string,
  isMainTable: boolean
): Promise<ScheduleMatch> {
  const response = await apiFetch<ApiSchema<"ScheduleMatchEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(
      matchId
    )}/main-table`,
    {
      body: { is_main_table: isMainTable } satisfies ApiSchema<"ScheduleMainTableRequest">,
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

export async function setScheduleAgreedTime(
  seasonId: string,
  matchId: string,
  agreedMatchTimeAt: string | null
): Promise<ScheduleMatch> {
  const response = await apiFetch<ApiSchema<"ScheduleMatchEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(
      matchId
    )}/agreed-time`,
    {
      body: { agreed_match_time_at: agreedMatchTimeAt } satisfies ApiSchema<"ScheduleAgreedMatchTimeRequest">,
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
  const response = await apiFetch<ApiSchema<"ScheduleMatchEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(matchId)}`,
    {
      body: {
        player_one_user_id: payload.playerOneUserId,
        player_two_user_id: payload.playerTwoUserId,
        round_number: payload.roundNumber
      } satisfies ApiSchema<"SchedulePublishedMatchEditRequest">,
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

export async function loadMatchResult(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result`
  );
  return normalizeMatchResultEnvelope(response);
}

export async function submitMatchResult(
  seasonId: string,
  matchId: string,
  payload: SubmitMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result-submissions`,
    {
      body: resultScoreRequestBody(payload),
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
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/resolve`,
    {
      body: {
        submission_id: payload.submissionId,
        winner_user_id: payload.winnerUserId,
        player_one_game_wins: payload.playerOneGameWins,
        player_two_game_wins: payload.playerTwoGameWins
      } satisfies ApiSchema<"ResultResolutionRequest">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function resetMatchResult(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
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
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/forfeit`,
    {
      body: { winner_user_id: payload.winnerUserId } satisfies ApiSchema<"ResultForfeitRequest">,
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function cancelMatch(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<ApiSchema<"MatchResultEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result/cancel`,
    { method: "POST" }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function loadSeasonStandings(seasonId: string): Promise<StandingRow[]> {
  const response = await apiFetch<ApiSchema<"StandingsResponse">>(`/seasons/${encodeURIComponent(seasonId)}/standings`);
  const body = requireRecord(response, "Invalid standings response.");
  return readArray(body, "standings").map(normalizeStandingRow);
}

export async function loadWeeklySeasonStandings(
  seasonId: string,
  weekNumber: number
): Promise<StandingRow[]> {
  const response = await apiFetch<ApiSchema<"StandingsResponse">>(
    `/seasons/${encodeURIComponent(seasonId)}/standings?week=${encodeURIComponent(String(weekNumber))}`
  );
  const body = requireRecord(response, "Invalid standings response.");
  return readArray(body, "standings").map(normalizeStandingRow);
}

export async function loadPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/playoffs`);
  return normalizePlayoffBracketEnvelope(response);
}

export async function loadPlayoffBracketById(
  seasonId: string,
  playoffId: string
): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}`
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function loadRegularSeasonSnapshotForPlayoff(
  seasonId: string,
  playoffId: string
): Promise<RegularSeasonSnapshot> {
  const response = await apiFetch<ApiSchema<"RegularSeasonSnapshotEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}/regular-season`
  );
  return normalizeRegularSeasonSnapshotEnvelope(response);
}

export async function generatePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/generate`,
    {
      body: {} satisfies ApiSchema<"PlayoffGenerateRequest">,
      method: "POST"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function adjustDraftPlayoffSeeds(
  seasonId: string,
  seedUserIds: string[]
): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/draft/seeds`,
    {
      body: { seed_user_ids: seedUserIds } satisfies ApiSchema<"PlayoffSeedAdjustmentRequest">,
      method: "PUT"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function publishPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/publish`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function finalizePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/finalize`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function reopenPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<ApiSchema<"PlayoffBracketEnvelope">>(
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
  const response = await apiFetch<ApiSchema<"SeasonParticipantsResponse">>(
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
  const response = await apiFetch<ApiSchema<"SeasonInviteCandidateSearchResponse">>(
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
  await apiFetch<undefined>(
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
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>(`/seasons/${encodeURIComponent(seasonId)}/invites`, {
    body: { invitee_user_id: inviteeUserId.trim() } satisfies ApiSchema<"SeasonInviteCreateRequest">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function cancelSeasonInvite(
  seasonId: string,
  inviteId: string
): Promise<SeasonInvite> {
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>(
    `/seasons/${encodeURIComponent(seasonId)}/invites/${encodeURIComponent(inviteId)}/cancel`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function acceptSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>("/seasons/invites/accept", {
    body: { token: token.trim() } satisfies ApiSchema<"SeasonInviteTokenRequest">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function acceptSeasonInviteById(inviteId: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>(
    `/seasons/invites/${encodeURIComponent(inviteId)}/accept`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function declineSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>("/seasons/invites/decline", {
    body: { token: token.trim() } satisfies ApiSchema<"SeasonInviteTokenRequest">,
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function declineSeasonInviteById(inviteId: string): Promise<SeasonInvite> {
  const response = await apiFetch<ApiSchema<"SeasonInviteEnvelope">>(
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
  const response = await apiFetch<ApiSchema<"NotificationsResponse">>(`/seasons/notifications?${params.toString()}`);
  const body = requireRecord(response, "Invalid notification response.");
  return {
    items: readArray(body, "items").map(normalizeNotification),
    pagination: normalizePagination(body.pagination)
  };
}

export async function markNotificationRead(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<ApiSchema<"NotificationEnvelope">>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

export async function archiveNotification(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<ApiSchema<"NotificationEnvelope">>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/archive`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

function settingsRequestBody(
  payload: SeasonSettingsPayload
): Omit<ApiSchema<"SeasonUpdateRequest">, "name"> {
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
): ApiSchema<"SeasonCreateRequest"> {
  const body = {
    name: payload.name.trim(),
    ...settingsRequestBody(payload)
  };
  return body;
}

function normalizeSeasonEnvelope(response: unknown): SeasonDetail {
  const body = requireRecord(response, "Invalid season response.");
  return normalizeSeasonDetail(body.season);
}

function normalizeSeasonDetail(value: unknown): SeasonDetail {
  const season = requireRecord(value, "Invalid season response.");
  const selectedSet = isRecord(season.selected_set) ? season.selected_set : null;
  const secondarySelectedSet = isRecord(season.secondary_selected_set)
    ? season.secondary_selected_set
    : null;
  const additionalSelectedSets = Array.isArray(season.additional_selected_sets)
    ? season.additional_selected_sets.map((set) => {
        const record = requireRecord(set, "Invalid season response.");
        return {
          id: readString(record, "id", "Invalid season response."),
          code: readString(record, "code", "Invalid season response."),
          name: readString(record, "name", "Invalid season response.")
        };
      })
    : secondarySelectedSet === null
      ? []
      : [
          {
            id: readString(secondarySelectedSet, "id", "Invalid season response."),
            code: readString(secondarySelectedSet, "code", "Invalid season response."),
            name: readString(secondarySelectedSet, "name", "Invalid season response.")
          }
        ];
  const additionalSelectedSetIds = Array.isArray(season.additional_selected_set_ids)
    ? readStringArray(season, "additional_selected_set_ids")
    : additionalSelectedSets.map((set) => set.id);
  return {
    id: readString(season, "id", "Invalid season response."),
    name: readString(season, "name", "Invalid season response."),
    status: readString(season, "status", "Invalid season response.") as SeasonStatus,
    selectedSet:
      selectedSet === null
        ? null
        : {
            id: readString(selectedSet, "id", "Invalid season response."),
            code: readString(selectedSet, "code", "Invalid season response."),
            name: readString(selectedSet, "name", "Invalid season response.")
          },
    secondarySelectedSet:
      secondarySelectedSet === null
        ? null
        : {
            id: readString(secondarySelectedSet, "id", "Invalid season response."),
            code: readString(secondarySelectedSet, "code", "Invalid season response."),
            name: readString(secondarySelectedSet, "name", "Invalid season response.")
          },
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
    autoArchiveDueAt: readNullableString(season, "auto_archive_due_at")
  };
}

function normalizeCommissionerDashboardMember(value: unknown): CommissionerDashboardMember {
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

function normalizeSeasonParticipant(value: unknown): SeasonParticipant {
  const participant = requireRecord(value, "Invalid season participants response.");
  return {
    id: readString(participant, "id", "Invalid season participants response."),
    user: normalizeUserSummary(participant.user, "Invalid season participants response."),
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

function normalizeInviteCandidate(value: unknown): SeasonInviteCandidate {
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

function normalizeParticipationCapabilities(value: unknown): SeasonParticipationCapabilities {
  const capabilities = requireRecord(value, "Invalid season participants response.");
  return {
    canInviteUsers: readBoolean(capabilities, "can_invite_users"),
    canRemoveParticipants: readBoolean(capabilities, "can_remove_participants")
  };
}

function normalizeInviteEnvelope(response: unknown): SeasonInvite {
  const body = requireRecord(response, "Invalid season invite response.");
  return normalizeInvite(body.invite);
}

function normalizeInvite(value: unknown): SeasonInvite {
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

function normalizeNotificationEnvelope(response: unknown): SeasonNotification {
  const body = requireRecord(response, "Invalid notification response.");
  return normalizeNotification(body.notification);
}

function normalizeNotification(value: unknown): SeasonNotification {
  const notification = requireRecord(value, "Invalid notification response.");
  return {
    id: readString(notification, "id", "Invalid notification response."),
    seasonId: readNullableString(notification, "season_id"),
    actorUserId: readNullableString(notification, "actor_user_id"),
    type: readString(notification, "type", "Invalid notification response."),
    status: readString(notification, "status", "Invalid notification response.") as NotificationStatus,
    title: readString(notification, "title", "Invalid notification response."),
    body: readNullableString(notification, "body"),
    resourceType: readNullableString(notification, "resource_type"),
    resourceId: readNullableString(notification, "resource_id"),
    metadata: normalizeMetadata(notification.metadata),
    readAt: readNullableString(notification, "read_at"),
    archivedAt: readNullableString(notification, "archived_at"),
    createdAt: readNullableString(notification, "created_at")
  };
}

function resultScoreRequestBody(
  payload: SubmitMatchResultPayload
): ApiSchema<"ResultSubmissionRequest"> {
  return {
    winner_user_id: payload.winnerUserId,
    player_one_game_wins: payload.playerOneGameWins,
    player_two_game_wins: payload.playerTwoGameWins,
    note: payload.note,
    season_deck_id: payload.seasonDeckId
  };
}

function normalizeScheduleEnvelope(response: unknown): SeasonSchedule {
  const body = requireRecord(response, "Invalid schedule response.");
  return normalizeSchedule(body.schedule);
}

function normalizeSchedule(value: unknown): SeasonSchedule {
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
    warnings: readOptionalStringArray(schedule, "warnings")
  };
}

function normalizeScheduleRound(value: unknown): ScheduleRound {
  const round = requireRecord(value, "Invalid schedule response.");
  return {
    id: readString(round, "id", "Invalid schedule response."),
    roundNumber: readNumber(round, "round_number", "Invalid schedule response."),
    label: readString(round, "label", "Invalid schedule response."),
    roundStartDate: readNullableString(round, "round_start_date")
  };
}

function normalizeScheduleMatch(value: unknown): ScheduleMatch {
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
    agreedMatchTimeSetByUserId: readNullableString(match, "agreed_match_time_set_by_user_id"),
    resultSummary: normalizeNullableScheduleResultSummary(match.result_summary)
  };
}

function normalizeNullableScheduleResultSummary(value: unknown): ScheduleResultSummary | null {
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

function normalizeMatchResultEnvelope(response: unknown): MatchResult {
  const body = requireRecord(response, "Invalid match result response.");
  return normalizeMatchResult(body.result);
}

function normalizeMatchResult(value: unknown): MatchResult {
  const result = requireRecord(value, "Invalid match result response.");
  return {
    id: readString(result, "id", "Invalid match result response."),
    matchId: readString(result, "match_id", "Invalid match result response."),
    status: readString(result, "status", "Invalid match result response.") as SeasonMatchResultStatus,
    winnerUserId: readNullableString(result, "winner_user_id"),
    playerOneGameWins: readNullableNumber(result, "player_one_game_wins"),
    playerTwoGameWins: readNullableNumber(result, "player_two_game_wins"),
    attemptNumber: readNumber(result, "attempt_number", "Invalid match result response."),
    submissions: readArray(result, "submissions").map(normalizeResultSubmission)
  };
}

function normalizeResultSubmission(value: unknown): ResultSubmission {
  const submission = requireRecord(value, "Invalid match result response.");
  return {
    id: readString(submission, "id", "Invalid match result response."),
    userId: readString(submission, "user_id", "Invalid match result response."),
    winnerUserId: readString(submission, "winner_user_id", "Invalid match result response."),
    playerOneGameWins: readNumber(
      submission,
      "player_one_game_wins",
      "Invalid match result response."
    ),
    playerTwoGameWins: readNumber(
      submission,
      "player_two_game_wins",
      "Invalid match result response."
    ),
    note: readNullableString(submission, "note"),
    seasonDeckId: readNullableString(submission, "season_deck_id"),
    seasonDeckName: readNullableString(submission, "season_deck_name"),
    submittedDeck: normalizeNullableSubmittedDeck(submission.submitted_deck),
    submittedAt: readString(submission, "submitted_at", "Invalid match result response.")
  };
}

function normalizeNullableSubmittedDeck(value: unknown): SubmittedDeck | null {
  if (value === null || value === undefined) {
    return null;
  }
  const deck = requireRecord(value, "Invalid match result response.");
  return {
    seasonDeckId: readString(deck, "season_deck_id", "Invalid match result response."),
    seasonDeckName: readString(deck, "season_deck_name", "Invalid match result response."),
    cards: readArray(deck, "cards").map((cardValue) => {
      const card = requireRecord(cardValue, "Invalid match result response.");
      return {
        cardPrintingId: readString(card, "card_printing_id", "Invalid match result response."),
        cardName: readString(card, "card_name", "Invalid match result response."),
        setCode: readString(card, "set_code", "Invalid match result response."),
        collectorNumber: readString(card, "collector_number", "Invalid match result response.")
      };
    })
  };
}

function normalizeStandingRow(value: unknown): StandingRow {
  const row = requireRecord(value, "Invalid standings response.");
  return {
    rank: readNumber(row, "rank", "Invalid standings response."),
    member: normalizeUserSummary(row.member, "Invalid standings response."),
    matchRecord: readString(row, "match_record", "Invalid standings response."),
    gameWins: readNumber(row, "game_wins", "Invalid standings response."),
    totalPoints: readNumber(row, "total_points", "Invalid standings response."),
    powerRanking: readString(row, "power_ranking", "Invalid standings response.")
  };
}

function normalizePlayoffBracketEnvelope(response: unknown): PlayoffBracket {
  const body = requireRecord(response, "Invalid playoff bracket response.");
  return normalizePlayoffBracket(body.playoff_bracket);
}

function normalizePlayoffBracket(value: unknown): PlayoffBracket {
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
    seeds: readArray(bracket, "seeds").map(normalizePlayoffSeed),
    matches: readArray(bracket, "matches").map(normalizePlayoffMatch),
    warnings: readOptionalStringArray(bracket, "warnings")
  };
}

function normalizePlayoffSchedule(value: unknown): PlayoffSchedule {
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

function normalizePlayoffSeed(value: unknown): PlayoffSeed {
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

function normalizePlayoffMatch(value: unknown): PlayoffMatch {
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
    loserPlace: readNullableNumber(match, "loser_place")
  };
}

function normalizeRegularSeasonSnapshotEnvelope(response: unknown): RegularSeasonSnapshot {
  const body = requireRecord(response, "Invalid regular season snapshot response.");
  return {
    capturedAt: readString(body, "captured_at", "Invalid regular season snapshot response."),
    season: normalizeRegularSeasonSnapshotSeason(body.regular_season_snapshot),
    standings: normalizeRegularSeasonSnapshotStandings(body.regular_season_snapshot),
    leaderboard: normalizeRegularSeasonSnapshotLeaderboard(body.regular_season_snapshot),
    matches: normalizeRegularSeasonSnapshotMatches(body.regular_season_snapshot)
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

function normalizeNullableSchedulePlayer(value: unknown): SchedulePlayer | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    id: readString(value, "id", "Invalid schedule response."),
    username: readString(value, "username", "Invalid schedule response."),
    displayName: readNullableString(value, "display_name")
  };
}

function normalizeScheduleValidation(value: unknown): ScheduleValidation {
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

function normalizeUserSummary(value: unknown, errorMessage: string): SeasonUserSummary {
  const user = requireRecord(value, errorMessage);
  return {
    id: readString(user, "id", errorMessage),
    username: readString(user, "username", errorMessage),
    displayName: readNullableString(user, "display_name")
  };
}

function normalizePagination(value: unknown): SearchPagination {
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

function requireRecord(value: unknown, errorMessage: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(errorMessage);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue) ? fieldValue : [];
}

function readStringArray(value: Record<string, unknown>, field: string): string[] {
  return readArray(value, field).filter((item): item is string => typeof item === "string");
}

function readOptionalStringArray(value: Record<string, unknown>, field: string): string[] {
  return readStringArray(value, field);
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

function readNullableNumber(value: Record<string, unknown>, field: string): number | null {
  const fieldValue = value[field];
  return typeof fieldValue === "number" ? fieldValue : null;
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

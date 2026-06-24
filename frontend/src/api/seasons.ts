import { apiFetch } from "./client";

export type SeasonStatus = "archived" | "draft" | "scheduled" | "active" | "completed";
export type SeasonVisibility = "private" | "public" | "unlisted";
export type SeasonJoinPolicy = "invite_only" | "request_to_join" | "open";
export type SeasonRole = "commissioner" | "member";
export type SeasonParticipantStatus = "active" | "banned" | "removed";
export type SeasonInviteStatus = "accepted" | "canceled" | "declined" | "expired" | "pending";
export type SeasonJoinRequestStatus = "approved" | "canceled" | "declined" | "pending";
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
export type NotificationType =
  | "invite_capacity_failed"
  | "invite_declined"
  | "join_request_approved"
  | "join_request_declined"
  | "season_invite"
  | "season_join_request"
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

export interface PublicSeasonSelectedSet {
  code: string;
  name: string;
}

export interface SeasonUserSummary {
  id: string;
  username: string;
  displayName: string | null;
}

export interface SeasonCommissionerSummary {
  username: string;
  displayName: string | null;
}

export interface SeasonSettingsPayload {
  selectedSetId: string | null;
  seasonStartDate: string | null;
  weekStartDay: WeekDay;
  businessTimezone: string;
  joinPolicy: SeasonJoinPolicy;
  seasonEndDate: string | null;
  playoffStartDate: string | null;
  playoffEndDate: string | null;
  playoffSlots: number;
  participantLimit: number;
  deckMinimumSize: number;
  initialPackCount: number;
  seasonPackCount: number;
  maxCopiesPerCard: number | null;
  visibility: SeasonVisibility;
}

export interface SeasonCreatePayload extends SeasonSettingsPayload {
  name: string;
  description: string | null;
}

export interface SeasonDetail extends SeasonSettingsPayload {
  id: string;
  name: string;
  description: string | null;
  status: SeasonStatus;
  selectedSet: SeasonSelectedSet | null;
  activeParticipantCount: number;
  pendingInviteCount: number;
  pendingJoinRequestCount: number;
  currentUserRole: SeasonRole | null;
  userIsParticipant: boolean;
  userHasPendingInvite: boolean;
  userHasPendingJoinRequest: boolean;
  lifecyclePhase: string;
  canPublish: boolean;
  publishBlockers: string[];
  canArchive: boolean;
  autoArchiveDueAt: string | null;
}

export interface SeasonSearchItem {
  id: string;
  name: string;
  selectedSet: PublicSeasonSelectedSet;
  seasonStartDate: string;
  status: SeasonStatus;
  activeParticipantCount: number;
  participantLimit: number;
  commissioner: SeasonCommissionerSummary;
  userIsParticipant: boolean;
  userHasPendingInvite: boolean;
  userHasPendingJoinRequest: boolean;
  availableActions: string[];
}

export interface SeasonSearchResponse {
  items: SeasonSearchItem[];
  pagination: SearchPagination;
}

export interface CommissionerSeasonFocusResponse {
  focus: CommissionerSeasonFocusKind;
  season: SeasonDetail | null;
}

export interface CommissionerDraftSeasonsResponse {
  items: SeasonDetail[];
  pagination: SearchPagination;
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
  canRequestJoin: boolean;
  canApproveJoinRequests: boolean;
  canDenyJoinRequests: boolean;
  canRemoveParticipants: boolean;
  joinRequestCutoffDate: string | null;
  joinRequestCutoffPassed: boolean;
}

export interface SeasonParticipantsResponse {
  items: SeasonParticipant[];
  pendingInvites: SeasonInvite[];
  pendingJoinRequests: SeasonJoinRequest[];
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

export interface SeasonJoinRequest {
  id: string;
  seasonId: string;
  requester: SeasonUserSummary | null;
  status: SeasonJoinRequestStatus;
  requestNote: string | null;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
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

export interface ScheduleMatch {
  id: string;
  roundNumber: number;
  roundLabel: string;
  roundStartDate: string | null;
  status: SeasonMatchStatus;
  isBye: boolean;
  playerOne: SchedulePlayer | null;
  playerTwo: SchedulePlayer | null;
  byePlayer: SchedulePlayer | null;
  agreedMatchTimeAt: string | null;
  agreedMatchTimeSetByUserId: string | null;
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

export interface ResultSubmission {
  id: string;
  userId: string;
  winnerUserId: string;
  playerOneGameWins: number;
  playerTwoGameWins: number;
  note: string | null;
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

export interface SeasonSearchRequest {
  query: string;
  limit?: number;
  offset?: number;
}

export interface PagedRequest {
  limit?: number;
  offset?: number;
}

export interface NotificationListRequest extends PagedRequest {
  status?: NotificationStatus | "all";
}

export async function searchSeasons({
  query,
  limit = 25,
  offset = 0
}: SeasonSearchRequest): Promise<SeasonSearchResponse> {
  const response = await apiFetch<unknown>(searchPath("/seasons/search", query, limit, offset));
  const body = requireRecord(response, "Invalid season search response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonSearchItem),
    pagination: normalizePagination(body.pagination)
  };
}

export async function loadCommissionerSeasonFocus(): Promise<CommissionerSeasonFocusResponse> {
  const response = await apiFetch<unknown>("/seasons/commissioner-focus");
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

export async function listCommissionerDraftSeasons({
  limit = 25,
  offset = 0
}: PagedRequest = {}): Promise<CommissionerDraftSeasonsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset)
  });
  const response = await apiFetch<unknown>(`/seasons/drafts?${params.toString()}`);
  const body = requireRecord(response, "Invalid commissioner draft seasons response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonDetail),
    pagination: normalizePagination(body.pagination)
  };
}

export async function loadSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}`);
  return normalizeSeasonEnvelope(response);
}

export async function createSeason(payload: SeasonCreatePayload): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>("/seasons", {
    body: createSeasonRequestBody(payload),
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonDraft(
  seasonId: string,
  payload: SeasonCreatePayload
): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: createSeasonRequestBody(payload),
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function updateSeasonSettings(
  seasonId: string,
  payload: SeasonSettingsPayload
): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/settings`, {
    body: settingsRequestBody(payload),
    method: "PUT"
  });
  return normalizeSeasonEnvelope(response);
}

export async function publishSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/publish`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function archiveSeason(seasonId: string): Promise<SeasonDetail> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/archive`, {
    method: "POST"
  });
  return normalizeSeasonEnvelope(response);
}

export async function loadSeasonSchedule(
  seasonId: string,
  view: SeasonScheduleView = "published"
): Promise<SeasonSchedule> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule?view=${encodeURIComponent(view)}`
  );
  return normalizeScheduleEnvelope(response);
}

export async function replaceDraftSchedule(
  seasonId: string,
  payload: ReplaceDraftSchedulePayload
): Promise<SeasonSchedule> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/schedule/draft`, {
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
    },
    method: "PUT"
  });
  return normalizeScheduleEnvelope(response);
}

export async function generateDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/generate`,
    {
      body: { replace_existing: replaceExisting },
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function shuffleDraftSchedule(
  seasonId: string,
  replaceExisting = false
): Promise<SeasonSchedule> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/shuffle`,
    {
      body: { replace_existing: replaceExisting },
      method: "POST"
    }
  );
  return normalizeScheduleEnvelope(response);
}

export async function validateDraftSchedule(seasonId: string): Promise<ScheduleValidation> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/draft/validation`
  );
  const body = requireRecord(response, "Invalid schedule validation response.");
  return normalizeScheduleValidation(body.validation);
}

export async function publishSeasonSchedule(seasonId: string): Promise<SeasonSchedule> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/schedule/publish`, {
    method: "POST"
  });
  return normalizeScheduleEnvelope(response);
}

export async function setScheduleAgreedTime(
  seasonId: string,
  matchId: string,
  agreedMatchTimeAt: string | null
): Promise<ScheduleMatch> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/schedule/matches/${encodeURIComponent(
      matchId
    )}/agreed-time`,
    {
      body: { agreed_match_time_at: agreedMatchTimeAt },
      method: "PUT"
    }
  );
  const body = requireRecord(response, "Invalid schedule match response.");
  return normalizeScheduleMatch(body.match);
}

export async function loadMatchResult(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result`
  );
  return normalizeMatchResultEnvelope(response);
}

export async function submitMatchResult(
  seasonId: string,
  matchId: string,
  payload: SubmitMatchResultPayload
): Promise<MatchResult> {
  const response = await apiFetch<unknown>(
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
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/resolve`,
    {
      body: {
        submission_id: payload.submissionId,
        winner_user_id: payload.winnerUserId,
        player_one_game_wins: payload.playerOneGameWins,
        player_two_game_wins: payload.playerTwoGameWins
      },
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function resetMatchResult(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<unknown>(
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
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
      matchId
    )}/result/forfeit`,
    {
      body: { winner_user_id: payload.winnerUserId },
      method: "POST"
    }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function cancelMatch(seasonId: string, matchId: string): Promise<MatchResult> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(matchId)}/result/cancel`,
    { method: "POST" }
  );
  return normalizeMatchResultEnvelope(response);
}

export async function loadSeasonStandings(seasonId: string): Promise<StandingRow[]> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/standings`);
  const body = requireRecord(response, "Invalid standings response.");
  return readArray(body, "standings").map(normalizeStandingRow);
}

export async function loadPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/playoffs`);
  return normalizePlayoffBracketEnvelope(response);
}

export async function generatePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/generate`,
    {
      body: {},
      method: "POST"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function adjustDraftPlayoffSeeds(
  seasonId: string,
  seedUserIds: string[]
): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/draft/seeds`,
    {
      body: { seed_user_ids: seedUserIds },
      method: "PUT"
    }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function publishPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/publish`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function finalizePlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/playoffs/finalize`,
    { method: "POST" }
  );
  return normalizePlayoffBracketEnvelope(response);
}

export async function reopenPlayoffBracket(seasonId: string): Promise<PlayoffBracket> {
  const response = await apiFetch<unknown>(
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
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/participants?${params.toString()}`
  );
  const body = requireRecord(response, "Invalid season participants response.");
  return {
    items: readArray(body, "items").map(normalizeSeasonParticipant),
    pendingInvites: readArray(body, "pending_invites").map(normalizeInvite),
    pendingJoinRequests: readArray(body, "pending_join_requests").map(normalizeJoinRequest),
    capabilities: normalizeParticipationCapabilities(body.capabilities),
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
  const response = await apiFetch<unknown>(`/seasons/${encodeURIComponent(seasonId)}/invites`, {
    body: { invitee_user_id: inviteeUserId.trim() },
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function requestSeasonParticipation(
  seasonId: string,
  requestNote: string | null = null
): Promise<SeasonJoinRequest> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/join-requests`,
    {
      body: { request_note: requestNote?.trim() || null },
      method: "POST"
    }
  );
  return normalizeJoinRequestEnvelope(response);
}

export async function approveSeasonJoinRequest(
  seasonId: string,
  joinRequestId: string,
  decisionNote: string | null = null
): Promise<SeasonJoinRequest> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/join-requests/${encodeURIComponent(
      joinRequestId
    )}/approve`,
    {
      body: { decision_note: decisionNote?.trim() || null },
      method: "POST"
    }
  );
  return normalizeJoinRequestEnvelope(response);
}

export async function denySeasonJoinRequest(
  seasonId: string,
  joinRequestId: string,
  decisionNote: string | null = null
): Promise<SeasonJoinRequest> {
  const response = await apiFetch<unknown>(
    `/seasons/${encodeURIComponent(seasonId)}/join-requests/${encodeURIComponent(
      joinRequestId
    )}/decline`,
    {
      body: { decision_note: decisionNote?.trim() || null },
      method: "POST"
    }
  );
  return normalizeJoinRequestEnvelope(response);
}

export async function acceptSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<unknown>("/seasons/invites/accept", {
    body: { token: token.trim() },
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function declineSeasonInvite(token: string): Promise<SeasonInvite> {
  const response = await apiFetch<unknown>("/seasons/invites/decline", {
    body: { token: token.trim() },
    method: "POST"
  });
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
  const response = await apiFetch<unknown>(`/seasons/notifications?${params.toString()}`);
  const body = requireRecord(response, "Invalid notification response.");
  return {
    items: readArray(body, "items").map(normalizeNotification),
    pagination: normalizePagination(body.pagination)
  };
}

export async function markNotificationRead(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<unknown>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

export async function archiveNotification(notificationId: string): Promise<SeasonNotification> {
  const response = await apiFetch<unknown>(
    `/seasons/notifications/${encodeURIComponent(notificationId)}/archive`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

function settingsRequestBody(payload: SeasonSettingsPayload): Record<string, unknown> {
  return {
    selected_set_id: payload.selectedSetId || null,
    season_start_date: payload.seasonStartDate || null,
    week_start_day: payload.weekStartDay,
    business_timezone: payload.businessTimezone,
    join_policy: payload.joinPolicy,
    season_end_date: payload.seasonEndDate || null,
    playoff_start_date: payload.playoffStartDate || null,
    playoff_end_date: payload.playoffEndDate || null,
    playoff_slots: payload.playoffSlots,
    participant_limit: payload.participantLimit,
    deck_minimum_size: payload.deckMinimumSize,
    initial_pack_count: payload.initialPackCount,
    season_pack_count: payload.seasonPackCount,
    max_copies_per_card: payload.maxCopiesPerCard,
    visibility: payload.visibility
  };
}

function createSeasonRequestBody(payload: SeasonCreatePayload): Record<string, unknown> {
  return {
    name: payload.name.trim(),
    description: payload.description?.trim() || null,
    ...settingsRequestBody(payload)
  };
}

function searchPath(path: string, query: string, limit: number, offset: number): string {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    offset: String(offset)
  });
  return `${path}?${params.toString()}`;
}

function normalizeSeasonEnvelope(response: unknown): SeasonDetail {
  const body = requireRecord(response, "Invalid season response.");
  return normalizeSeasonDetail(body.season);
}

function normalizeSeasonDetail(value: unknown): SeasonDetail {
  const season = requireRecord(value, "Invalid season response.");
  const selectedSet = isRecord(season.selected_set) ? season.selected_set : null;
  return {
    id: readString(season, "id", "Invalid season response."),
    name: readString(season, "name", "Invalid season response."),
    description: readNullableString(season, "description"),
    status: readString(season, "status", "Invalid season response.") as SeasonStatus,
    visibility: readString(season, "visibility", "Invalid season response.") as SeasonVisibility,
    selectedSet:
      selectedSet === null
        ? null
        : {
            id: readString(selectedSet, "id", "Invalid season response."),
            code: readString(selectedSet, "code", "Invalid season response."),
            name: readString(selectedSet, "name", "Invalid season response.")
          },
    selectedSetId:
      readNullableString(season, "selected_set_id") ??
      (selectedSet === null ? null : readString(selectedSet, "id", "Invalid season response.")),
    seasonStartDate: readNullableString(season, "season_start_date"),
    weekStartDay: readString(season, "week_start_day", "Invalid season response.") as WeekDay,
    businessTimezone: readString(season, "business_timezone", "Invalid season response."),
    joinPolicy: readString(season, "join_policy", "Invalid season response.") as SeasonJoinPolicy,
    seasonEndDate: readNullableString(season, "season_end_date"),
    playoffStartDate: readNullableString(season, "playoff_start_date"),
    playoffEndDate: readNullableString(season, "playoff_end_date"),
    playoffSlots: readNumber(season, "playoff_slots", "Invalid season response."),
    participantLimit: readNumber(season, "participant_limit", "Invalid season response."),
    deckMinimumSize: readNumber(season, "deck_minimum_size", "Invalid season response."),
    initialPackCount: readNumber(season, "initial_pack_count", "Invalid season response."),
    seasonPackCount: readNumber(season, "season_pack_count", "Invalid season response."),
    maxCopiesPerCard: readNullableNumber(season, "max_copies_per_card"),
    activeParticipantCount: readNumber(
      season,
      "active_participant_count",
      "Invalid season response."
    ),
    pendingInviteCount: readNumber(season, "pending_invite_count", "Invalid season response."),
    pendingJoinRequestCount: readNumber(
      season,
      "pending_join_request_count",
      "Invalid season response."
    ),
    currentUserRole: readNullableString(season, "current_user_role") as SeasonRole | null,
    userIsParticipant: readBoolean(season, "user_is_participant"),
    userHasPendingInvite: readBoolean(season, "user_has_pending_invite"),
    userHasPendingJoinRequest: readBoolean(season, "user_has_pending_join_request"),
    lifecyclePhase: readString(season, "lifecycle_phase", "Invalid season response."),
    canPublish: readBoolean(season, "can_publish"),
    publishBlockers: readStringArray(season, "publish_blockers"),
    canArchive: readBoolean(season, "can_archive"),
    autoArchiveDueAt: readNullableString(season, "auto_archive_due_at")
  };
}

function normalizeSeasonSearchItem(value: unknown): SeasonSearchItem {
  const item = requireRecord(value, "Invalid season search response.");
  const selectedSet = requireRecord(item.selected_set, "Invalid season search response.");
  const commissioner = requireRecord(item.commissioner, "Invalid season search response.");
  return {
    id: readString(item, "id", "Invalid season search response."),
    name: readString(item, "name", "Invalid season search response."),
    selectedSet: {
      code: readString(selectedSet, "code", "Invalid season search response."),
      name: readString(selectedSet, "name", "Invalid season search response.")
    },
    seasonStartDate: readString(item, "season_start_date", "Invalid season search response."),
    status: readString(item, "status", "Invalid season search response.") as SeasonStatus,
    activeParticipantCount: readNumber(
      item,
      "active_participant_count",
      "Invalid season search response."
    ),
    participantLimit: readNumber(item, "participant_limit", "Invalid season search response."),
    commissioner: {
      username: readString(commissioner, "username", "Invalid season search response."),
      displayName: readNullableString(commissioner, "display_name")
    },
    userIsParticipant: readBoolean(item, "user_is_participant"),
    userHasPendingInvite: readBoolean(item, "user_has_pending_invite"),
    userHasPendingJoinRequest: readBoolean(item, "user_has_pending_join_request"),
    availableActions: readOptionalStringArray(item, "available_actions")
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

function normalizeParticipationCapabilities(value: unknown): SeasonParticipationCapabilities {
  const capabilities = requireRecord(value, "Invalid season participants response.");
  return {
    canInviteUsers: readBoolean(capabilities, "can_invite_users"),
    canRequestJoin: readBoolean(capabilities, "can_request_join"),
    canApproveJoinRequests: readBoolean(capabilities, "can_approve_join_requests"),
    canDenyJoinRequests: readBoolean(capabilities, "can_deny_join_requests"),
    canRemoveParticipants: readBoolean(capabilities, "can_remove_participants"),
    joinRequestCutoffDate: readNullableString(capabilities, "join_request_cutoff_date"),
    joinRequestCutoffPassed: readBoolean(capabilities, "join_request_cutoff_passed")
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

function normalizeJoinRequestEnvelope(response: unknown): SeasonJoinRequest {
  const body = requireRecord(response, "Invalid season join request response.");
  return normalizeJoinRequest(body.join_request);
}

function normalizeJoinRequest(value: unknown): SeasonJoinRequest {
  const joinRequest = requireRecord(value, "Invalid season join request response.");
  const requester = joinRequest.requester;
  return {
    id: readString(joinRequest, "id", "Invalid season join request response."),
    seasonId: readString(joinRequest, "season_id", "Invalid season join request response."),
    requester: isRecord(requester)
      ? normalizeUserSummary(requester, "Invalid season join request response.")
      : null,
    status: readString(
      joinRequest,
      "status",
      "Invalid season join request response."
    ) as SeasonJoinRequestStatus,
    requestNote: readNullableString(joinRequest, "request_note"),
    decidedByUserId: readNullableString(joinRequest, "decided_by_user_id"),
    decidedAt: readNullableString(joinRequest, "decided_at"),
    decisionNote: readNullableString(joinRequest, "decision_note"),
    availableActions: readOptionalStringArray(joinRequest, "available_actions")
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

function resultScoreRequestBody(payload: SubmitMatchResultPayload): Record<string, unknown> {
  return {
    winner_user_id: payload.winnerUserId,
    player_one_game_wins: payload.playerOneGameWins,
    player_two_game_wins: payload.playerTwoGameWins,
    note: payload.note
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
    playerOne: normalizeNullableSchedulePlayer(match.player_one),
    playerTwo: normalizeNullableSchedulePlayer(match.player_two),
    byePlayer: normalizeNullableSchedulePlayer(match.bye_player),
    agreedMatchTimeAt: readNullableString(match, "agreed_match_time_at"),
    agreedMatchTimeSetByUserId: readNullableString(match, "agreed_match_time_set_by_user_id")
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
    submittedAt: readString(submission, "submitted_at", "Invalid match result response.")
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

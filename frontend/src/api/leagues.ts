import { apiFetch } from "./client";

export type LeagueStatus = "archived" | "draft" | "active" | "completed";
export type LeagueVisibility = "private" | "public";
export type LeagueRole = "commissioner" | "member";
export type LeagueMemberStatus = "active" | "removed";
export type LeagueInviteStatus = "accepted" | "canceled" | "declined" | "expired" | "pending";
export type NotificationStatus = "archived" | "read" | "unread";
export type NotificationType =
  | "invite_capacity_failed"
  | "invite_declined"
  | "league_invite"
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

export interface LeagueSelectedSet {
  id: string;
  code: string;
  name: string;
}

export interface PublicLeagueSelectedSet {
  code: string;
  name: string;
}

export interface LeagueUserSummary {
  id: string;
  username: string;
  displayName: string | null;
}

export interface LeagueCommissionerSummary {
  username: string;
  displayName: string | null;
}

export interface LeagueSettingsPayload {
  selectedSetId: string;
  seasonStartDate: string;
  weekStartDay: WeekDay;
  seasonEndDate: string;
  playoffStartDate: string | null;
  playoffEndDate: string | null;
  playoffSlots: number;
  leagueSizeLimit: number;
  deckMinimumSize: number;
  maxCopiesPerCard: number | null;
  visibility: LeagueVisibility;
}

export interface LeagueCreatePayload extends LeagueSettingsPayload {
  name: string;
  description: string | null;
}

export interface LeagueDetail extends LeagueSettingsPayload {
  id: string;
  name: string;
  description: string | null;
  status: LeagueStatus;
  selectedSet: LeagueSelectedSet;
  activeMemberCount: number;
  pendingInviteCount: number;
  currentUserRole: LeagueRole | null;
  userIsMember: boolean;
  userHasPendingInvite: boolean;
}

export interface LeagueSearchItem {
  id: string;
  name: string;
  selectedSet: PublicLeagueSelectedSet;
  seasonStartDate: string;
  status: LeagueStatus;
  activeMemberCount: number;
  leagueSizeLimit: number;
  commissioner: LeagueCommissionerSummary;
  userIsMember: boolean;
  userHasPendingInvite: boolean;
}

export interface LeagueSearchResponse {
  items: LeagueSearchItem[];
  pagination: SearchPagination;
}

export interface LeagueMember {
  id: string;
  user: LeagueUserSummary;
  role: LeagueRole;
  status: LeagueMemberStatus;
  joinedAt: string | null;
  removedAt: string | null;
}

export interface LeagueMembersResponse {
  items: LeagueMember[];
  pagination: SearchPagination;
}

export interface LeagueInvite {
  id: string;
  leagueId: string;
  invitee: LeagueUserSummary;
  invitedBy: LeagueUserSummary;
  status: LeagueInviteStatus;
  expiresAt: string;
  sentAt: string | null;
  resentAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  canceledAt: string | null;
}

export interface LeagueNotification {
  id: string;
  leagueId: string | null;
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
  items: LeagueNotification[];
  pagination: SearchPagination;
}

export interface LeagueSearchRequest {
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

export async function createLeague(payload: LeagueCreatePayload): Promise<LeagueDetail> {
  const response = await apiFetch<unknown>("/leagues", {
    body: {
      name: payload.name.trim(),
      description: payload.description?.trim() || null,
      ...settingsRequestBody(payload)
    },
    method: "POST"
  });
  return normalizeLeagueEnvelope(response);
}

export async function searchLeagues({
  query,
  limit = 25,
  offset = 0
}: LeagueSearchRequest): Promise<LeagueSearchResponse> {
  const response = await apiFetch<unknown>(searchPath("/leagues/search", query, limit, offset));
  const body = requireRecord(response, "Invalid league search response.");
  return {
    items: readArray(body, "items").map(normalizeLeagueSearchItem),
    pagination: normalizePagination(body.pagination)
  };
}

export async function loadLeague(leagueId: string): Promise<LeagueDetail> {
  const response = await apiFetch<unknown>(`/leagues/${encodeURIComponent(leagueId)}`);
  return normalizeLeagueEnvelope(response);
}

export async function updateLeagueSettings(
  leagueId: string,
  payload: LeagueSettingsPayload
): Promise<LeagueDetail> {
  const response = await apiFetch<unknown>(`/leagues/${encodeURIComponent(leagueId)}/settings`, {
    body: settingsRequestBody(payload),
    method: "PUT"
  });
  return normalizeLeagueEnvelope(response);
}

export async function loadLeagueMembers(
  leagueId: string,
  { limit = 50, offset = 0 }: PagedRequest = {}
): Promise<LeagueMembersResponse> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const response = await apiFetch<unknown>(
    `/leagues/${encodeURIComponent(leagueId)}/members?${params.toString()}`
  );
  const body = requireRecord(response, "Invalid league members response.");
  return {
    items: readArray(body, "items").map(normalizeLeagueMember),
    pagination: normalizePagination(body.pagination)
  };
}

export async function removeLeagueMember(leagueId: string, memberUserId: string): Promise<void> {
  await apiFetch<undefined>(
    `/leagues/${encodeURIComponent(leagueId)}/members/${encodeURIComponent(memberUserId)}`,
    { method: "DELETE" }
  );
}

export async function sendLeagueInvite(
  leagueId: string,
  inviteeUserId: string
): Promise<LeagueInvite> {
  const response = await apiFetch<unknown>(`/leagues/${encodeURIComponent(leagueId)}/invites`, {
    body: { invitee_user_id: inviteeUserId.trim() },
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function resendLeagueInvite(leagueId: string, inviteId: string): Promise<LeagueInvite> {
  const response = await apiFetch<unknown>(
    `/leagues/${encodeURIComponent(leagueId)}/invites/${encodeURIComponent(inviteId)}/resend`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function cancelLeagueInvite(leagueId: string, inviteId: string): Promise<LeagueInvite> {
  const response = await apiFetch<unknown>(
    `/leagues/${encodeURIComponent(leagueId)}/invites/${encodeURIComponent(inviteId)}/cancel`,
    { method: "POST" }
  );
  return normalizeInviteEnvelope(response);
}

export async function acceptLeagueInvite(token: string): Promise<LeagueInvite> {
  const response = await apiFetch<unknown>("/leagues/invites/accept", {
    body: { token: token.trim() },
    method: "POST"
  });
  return normalizeInviteEnvelope(response);
}

export async function declineLeagueInvite(token: string): Promise<LeagueInvite> {
  const response = await apiFetch<unknown>("/leagues/invites/decline", {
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
  const response = await apiFetch<unknown>(`/leagues/notifications?${params.toString()}`);
  const body = requireRecord(response, "Invalid notification response.");
  return {
    items: readArray(body, "items").map(normalizeNotification),
    pagination: normalizePagination(body.pagination)
  };
}

export async function markNotificationRead(notificationId: string): Promise<LeagueNotification> {
  const response = await apiFetch<unknown>(
    `/leagues/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

export async function archiveNotification(notificationId: string): Promise<LeagueNotification> {
  const response = await apiFetch<unknown>(
    `/leagues/notifications/${encodeURIComponent(notificationId)}/archive`,
    { method: "POST" }
  );
  return normalizeNotificationEnvelope(response);
}

function settingsRequestBody(payload: LeagueSettingsPayload): Record<string, unknown> {
  return {
    selected_set_id: payload.selectedSetId,
    season_start_date: payload.seasonStartDate,
    week_start_day: payload.weekStartDay,
    season_end_date: payload.seasonEndDate,
    playoff_start_date: payload.playoffStartDate || null,
    playoff_end_date: payload.playoffEndDate || null,
    playoff_slots: payload.playoffSlots,
    league_size_limit: payload.leagueSizeLimit,
    deck_minimum_size: payload.deckMinimumSize,
    max_copies_per_card: payload.maxCopiesPerCard,
    visibility: payload.visibility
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

function normalizeLeagueEnvelope(response: unknown): LeagueDetail {
  const body = requireRecord(response, "Invalid league response.");
  return normalizeLeagueDetail(body.league);
}

function normalizeLeagueDetail(value: unknown): LeagueDetail {
  const league = requireRecord(value, "Invalid league response.");
  const selectedSet = requireRecord(league.selected_set, "Invalid league response.");
  return {
    id: readString(league, "id", "Invalid league response."),
    name: readString(league, "name", "Invalid league response."),
    description: readNullableString(league, "description"),
    status: readString(league, "status", "Invalid league response.") as LeagueStatus,
    visibility: readString(league, "visibility", "Invalid league response.") as LeagueVisibility,
    selectedSet: {
      id: readString(selectedSet, "id", "Invalid league response."),
      code: readString(selectedSet, "code", "Invalid league response."),
      name: readString(selectedSet, "name", "Invalid league response.")
    },
    selectedSetId: readString(selectedSet, "id", "Invalid league response."),
    seasonStartDate: readString(league, "season_start_date", "Invalid league response."),
    weekStartDay: readString(league, "week_start_day", "Invalid league response.") as WeekDay,
    seasonEndDate: readString(league, "season_end_date", "Invalid league response."),
    playoffStartDate: readNullableString(league, "playoff_start_date"),
    playoffEndDate: readNullableString(league, "playoff_end_date"),
    playoffSlots: readNumber(league, "playoff_slots", "Invalid league response."),
    leagueSizeLimit: readNumber(league, "league_size_limit", "Invalid league response."),
    deckMinimumSize: readNumber(league, "deck_minimum_size", "Invalid league response."),
    maxCopiesPerCard: readNullableNumber(league, "max_copies_per_card"),
    activeMemberCount: readNumber(league, "active_member_count", "Invalid league response."),
    pendingInviteCount: readNumber(league, "pending_invite_count", "Invalid league response."),
    currentUserRole: readNullableString(league, "current_user_role") as LeagueRole | null,
    userIsMember: readBoolean(league, "user_is_member"),
    userHasPendingInvite: readBoolean(league, "user_has_pending_invite")
  };
}

function normalizeLeagueSearchItem(value: unknown): LeagueSearchItem {
  const item = requireRecord(value, "Invalid league search response.");
  const selectedSet = requireRecord(item.selected_set, "Invalid league search response.");
  const commissioner = requireRecord(item.commissioner, "Invalid league search response.");
  return {
    id: readString(item, "id", "Invalid league search response."),
    name: readString(item, "name", "Invalid league search response."),
    selectedSet: {
      code: readString(selectedSet, "code", "Invalid league search response."),
      name: readString(selectedSet, "name", "Invalid league search response.")
    },
    seasonStartDate: readString(item, "season_start_date", "Invalid league search response."),
    status: readString(item, "status", "Invalid league search response.") as LeagueStatus,
    activeMemberCount: readNumber(item, "active_member_count", "Invalid league search response."),
    leagueSizeLimit: readNumber(item, "league_size_limit", "Invalid league search response."),
    commissioner: {
      username: readString(commissioner, "username", "Invalid league search response."),
      displayName: readNullableString(commissioner, "display_name")
    },
    userIsMember: readBoolean(item, "user_is_member"),
    userHasPendingInvite: readBoolean(item, "user_has_pending_invite")
  };
}

function normalizeLeagueMember(value: unknown): LeagueMember {
  const member = requireRecord(value, "Invalid league members response.");
  return {
    id: readString(member, "id", "Invalid league members response."),
    user: normalizeUserSummary(member.user, "Invalid league members response."),
    role: readString(member, "role", "Invalid league members response.") as LeagueRole,
    status: readString(member, "status", "Invalid league members response.") as LeagueMemberStatus,
    joinedAt: readNullableString(member, "joined_at"),
    removedAt: readNullableString(member, "removed_at")
  };
}

function normalizeInviteEnvelope(response: unknown): LeagueInvite {
  const body = requireRecord(response, "Invalid league invite response.");
  const invite = requireRecord(body.invite, "Invalid league invite response.");
  return {
    id: readString(invite, "id", "Invalid league invite response."),
    leagueId: readString(invite, "league_id", "Invalid league invite response."),
    invitee: normalizeUserSummary(invite.invitee, "Invalid league invite response."),
    invitedBy: normalizeUserSummary(invite.invited_by, "Invalid league invite response."),
    status: readString(invite, "status", "Invalid league invite response.") as LeagueInviteStatus,
    expiresAt: readString(invite, "expires_at", "Invalid league invite response."),
    sentAt: readNullableString(invite, "sent_at"),
    resentAt: readNullableString(invite, "resent_at"),
    acceptedAt: readNullableString(invite, "accepted_at"),
    declinedAt: readNullableString(invite, "declined_at"),
    canceledAt: readNullableString(invite, "canceled_at")
  };
}

function normalizeNotificationEnvelope(response: unknown): LeagueNotification {
  const body = requireRecord(response, "Invalid notification response.");
  return normalizeNotification(body.notification);
}

function normalizeNotification(value: unknown): LeagueNotification {
  const notification = requireRecord(value, "Invalid notification response.");
  return {
    id: readString(notification, "id", "Invalid notification response."),
    leagueId: readNullableString(notification, "league_id"),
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

function normalizeUserSummary(value: unknown, errorMessage: string): LeagueUserSummary {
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

function readBoolean(value: Record<string, unknown>, field: string): boolean {
  return value[field] === true;
}

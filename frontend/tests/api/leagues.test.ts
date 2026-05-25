import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acceptLeagueInvite,
  archiveNotification,
  cancelLeagueInvite,
  createLeague,
  declineLeagueInvite,
  listNotifications,
  loadLeague,
  loadLeagueMembers,
  markNotificationRead,
  removeLeagueMember,
  resendLeagueInvite,
  searchLeagues,
  sendLeagueInvite,
  updateLeagueSettings
} from "../../src/api/leagues";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function leagueEnvelope(): unknown {
  return {
    league: {
      id: "league-1",
      name: "Friday Sealed",
      description: "Weekly sealed league",
      status: "draft",
      visibility: "private",
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
      season_start_date: "2026-06-06",
      week_start_day: "saturday",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-09-12",
      playoff_slots: 4,
      league_size_limit: 8,
      deck_minimum_size: 40,
      max_copies_per_card: null,
      active_member_count: 1,
      pending_invite_count: 0,
      current_user_role: "commissioner",
      user_is_member: true,
      user_has_pending_invite: false
    }
  };
}

function inviteEnvelope(status = "pending"): unknown {
  return {
    invite: {
      id: "invite-1",
      league_id: "league-1",
      invitee: { id: "user-2", username: "invitee", display_name: "Invitee" },
      invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
      status,
      expires_at: "2026-06-01T12:00:00Z",
      sent_at: "2026-05-25T12:00:00Z",
      resent_at: null,
      accepted_at: null,
      declined_at: null,
      canceled_at: null
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("league API", () => {
  it("creates leagues with snake_case backend settings and normalizes detail responses", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(leagueEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const league = await createLeague({
      name: " Friday Sealed ",
      description: "Weekly sealed league",
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      leagueSizeLimit: 8,
      deckMinimumSize: 40,
      maxCopiesPerCard: null,
      visibility: "private"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/leagues",
      expect.objectContaining({
        body: JSON.stringify({
          name: "Friday Sealed",
          description: "Weekly sealed league",
          selected_set_id: "set-1",
          season_start_date: "2026-06-06",
          week_start_day: "saturday",
          season_end_date: "2026-08-29",
          playoff_start_date: "2026-09-05",
          playoff_end_date: "2026-09-12",
          playoff_slots: 4,
          league_size_limit: 8,
          deck_minimum_size: 40,
          max_copies_per_card: null,
          visibility: "private"
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(league.name).toBe("Friday Sealed");
    expect(league.selectedSet.name).toBe("Foundations");
    expect(league.currentUserRole).toBe("commissioner");
  });

  it("searches leagues through the limited public league search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "league-1",
            name: "Friday Sealed",
            selected_set: { code: "fdn", name: "Foundations" },
            season_start_date: "2026-06-06",
            status: "draft",
            active_member_count: 3,
            league_size_limit: 8,
            commissioner: { username: "commish", display_name: "Commissioner" },
            user_is_member: false,
            user_has_pending_invite: true
          }
        ],
        pagination: { limit: 10, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchLeagues({ limit: 10, offset: 0, query: "Friday Sealed" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/leagues/search?q=Friday+Sealed&limit=10&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.items[0]).toMatchObject({
      name: "Friday Sealed",
      selectedSet: { code: "fdn", name: "Foundations" },
      userHasPendingInvite: true
    });
  });

  it("loads and mutates commissioner league resources through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope()))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              id: "membership-1",
              user: { id: "user-2", username: "member", display_name: "Member" },
              role: "member",
              status: "active",
              joined_at: "2026-05-25T12:00:00Z",
              removed_at: null
            }
          ],
          pagination: { limit: 50, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("pending")))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("canceled")))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await loadLeague("league-1");
    const members = await loadLeagueMembers("league-1");
    await updateLeagueSettings("league-1", {
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      leagueSizeLimit: 8,
      deckMinimumSize: 40,
      maxCopiesPerCard: null,
      visibility: "private"
    });
    await sendLeagueInvite("league-1", "user-2");
    await resendLeagueInvite("league-1", "invite-1");
    await cancelLeagueInvite("league-1", "invite-1");
    await removeLeagueMember("league-1", "user-2");

    expect(members.items[0].user.username).toBe("member");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/leagues/league-1",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/leagues/league-1/members?limit=50&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/leagues/league-1/invites",
      expect.objectContaining({
        body: JSON.stringify({ invitee_user_id: "user-2" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/leagues/league-1/invites/invite-1/resend",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/leagues/league-1/invites/invite-1/cancel",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/leagues/league-1/members/user-2",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("sends invite tokens only in authenticated request bodies", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("accepted")))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("declined")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await acceptLeagueInvite("raw-token");
    await declineLeagueInvite("raw-token");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/leagues/invites/accept",
      expect.objectContaining({
        body: JSON.stringify({ token: "raw-token" }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/leagues/invites/decline",
      expect.objectContaining({
        body: JSON.stringify({ token: "raw-token" }),
        method: "POST"
      })
    );
  });

  it("loads and updates current-user notifications without exposing metadata fields", async () => {
    const notification = {
      id: "notification-1",
      league_id: "league-1",
      actor_user_id: "user-1",
      type: "league_invite",
      status: "unread",
      title: "League invite: Friday Sealed",
      body: "You were invited to Friday Sealed.",
      resource_type: "league_invite",
      resource_id: "invite-1",
      metadata: { league_name: "Friday Sealed" },
      read_at: null,
      archived_at: null,
      created_at: "2026-05-25T12:00:00Z"
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [notification],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(jsonResponse({ notification: { ...notification, status: "read" } }))
      .mockResolvedValueOnce(
        jsonResponse({ notification: { ...notification, status: "archived" } })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await listNotifications({ status: "unread" });
    await markNotificationRead("notification-1");
    await archiveNotification("notification-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/leagues/notifications?status=unread&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/leagues/notifications/notification-1/read",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/leagues/notifications/notification-1/archive",
      expect.objectContaining({ method: "POST" })
    );
    expect(result.items[0].title).toBe("League invite: Friday Sealed");
    expect(result.items[0].metadata).toEqual({ leagueName: "Friday Sealed" });
  });
});

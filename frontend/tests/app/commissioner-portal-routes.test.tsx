import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(permissions: string[] = []): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "commissioner@example.test",
      username: "commish",
      display_name: "Commissioner",
      email_verified: true,
      disabled: false,
      roles: ["member"],
      permissions
    }
  });
}

function seasonEnvelope(status = "draft"): unknown {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      description: "Weekly sealed season",
      status,
      visibility: "private",
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
      selected_set_id: "set-1",
      season_start_date: "2026-06-06",
      week_start_day: "saturday",
      business_timezone: "America/New_York",
      join_policy: "request_to_join",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-09-12",
      playoff_slots: 4,
      participant_limit: 8,
      deck_minimum_size: 40,
      max_copies_per_card: null,
      active_participant_count: 2,
      pending_invite_count: 1,
      pending_join_request_count: 1,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      user_has_pending_join_request: false,
      lifecycle_phase: status === "archived" ? "archived" : "draft",
      can_publish: status === "draft",
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  };
}

function participantsResponse(): unknown {
  return {
    items: [
      {
        id: "participant-1",
        user: { id: "user-1", username: "commish", display_name: "Commissioner" },
        role: "commissioner",
        status: "active",
        joined_via: "commissioner_action",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: []
      },
      {
        id: "participant-2",
        user: { id: "user-2", username: "member", display_name: "Member" },
        role: "member",
        status: "active",
        joined_via: "join_request_approval",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: ["remove"]
      }
    ],
    pending_invites: [
      {
        id: "invite-1",
        season_id: "season-1",
        invitee: { id: "user-3", username: "invited", display_name: "Invited" },
        invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
        status: "pending",
        expires_at: "2026-06-02T12:00:00Z",
        sent_at: "2026-05-25T12:00:00Z",
        resent_at: null,
        accepted_at: null,
        declined_at: null,
        canceled_at: null,
        available_actions: []
      }
    ],
    pending_join_requests: [
      {
        id: "join-request-1",
        season_id: "season-1",
        requester: { id: "user-4", username: "requester", display_name: "Requester" },
        status: "pending",
        request_note: "I would like to join.",
        decided_by_user_id: null,
        decided_at: null,
        decision_note: null,
        available_actions: ["approve", "deny"]
      }
    ],
    capabilities: {
      can_invite_users: true,
      can_request_join: false,
      can_approve_join_requests: true,
      can_deny_join_requests: true,
      can_remove_participants: true,
      join_request_cutoff_date: "2026-06-12",
      join_request_cutoff_passed: false
    },
    pagination: { limit: 50, offset: 0, has_more: false }
  };
}

function scheduleEnvelope(status = "draft"): unknown {
  return {
    schedule: {
      id: "schedule-1",
      season_id: "season-1",
      status,
      version: 1,
      published_at: status === "published" ? "2026-06-01T12:00:00Z" : null,
      rounds: [
        {
          id: "round-1",
          round_number: 1,
          label: "Week 1",
          round_start_date: "2026-06-06"
        }
      ],
      matches: [
        {
          id: "match-1",
          round_number: 1,
          round_label: "Week 1",
          round_start_date: "2026-06-06",
          status: "scheduled",
          is_bye: false,
          player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
          player_two: { id: "user-2", username: "member", display_name: "Member" },
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_time_set_by_user_id: null
        }
      ],
      validation: {
        is_valid: true,
        blockers: [],
        expected_rounds: 1,
        expected_pairings: 1
      },
      warnings: []
    }
  };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Commissioner portal routes", () => {
  it("blocks users without Commissioner permissions before loading season data", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the Commissioner overview landing without season browsing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(jsonResponse({ focus: "none", season: null }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Commissioner portal" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "No current season" })).toBeTruthy();
    expect(
      screen.getByText(
        "No active, upcoming, or archived Commissioner season is available for this workspace."
      )
    ).toBeTruthy();
    const sidePanel = screen.getByLabelText("Commissioner portal sections");
    expect(within(sidePanel).getByRole("link", { name: "Overview" })).toBeTruthy();
    expect(
      (within(sidePanel).getByRole("button", { name: "Season Settings" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(
      (within(sidePanel).getByRole("button", { name: "Participants" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(screen.queryByLabelText("Search seasons")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search seasons" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Browse seasons" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("loads the Commissioner focus season from the base landing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(
        jsonResponse({
          focus: "upcoming",
          season: (seasonEnvelope("scheduled") as { season: unknown }).season
        })
      )
      .mockResolvedValueOnce(jsonResponse(participantsResponse()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    expect(screen.getByText("Foundations (FDN)")).toBeTruthy();
    expect(screen.getByText("2/8 active")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "No current season" })).toBeNull();
    const sidePanel = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(sidePanel).getByRole("link", { name: "Season Settings" }).getAttribute("href")
    ).toBe("/commissioner/seasons/season-1/settings");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  it("restores the last season-specific Commissioner workspace from the base landing", async () => {
    window.localStorage.setItem(
      "psl-last-commissioner-portal-path",
      "/commissioner/seasons/season-1/schedule"
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("scheduled")))
      .mockResolvedValueOnce(jsonResponse(participantsResponse()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Schedule management" })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "Open match Commissioner vs Member" })).toBeTruthy();
    expect(screen.queryByLabelText("Search seasons")).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
  });

  it("renders the portal overview, sections, and schedule management surface", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(participantsResponse()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1");

    expect(await screen.findByRole("heading", { name: "Commissioner portal" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    expect(screen.getByText("Foundations (FDN)")).toBeTruthy();
    expect(screen.getByText("2/8 active")).toBeTruthy();
    expect(screen.getByText("No blocking season alerts.")).toBeTruthy();
    expect(screen.getByText("Participation cutoff: 2026-06-12")).toBeTruthy();

    const sidePanel = screen.getByLabelText("Commissioner portal sections");
    expect(within(sidePanel).getByRole("link", { name: "Overview" })).toBeTruthy();
    expect(within(sidePanel).getByRole("link", { name: "Season Settings" })).toBeTruthy();
    expect(within(sidePanel).getByRole("link", { name: "Participants" })).toBeTruthy();
    expect(within(sidePanel).getByRole("link", { name: "Schedule" })).toBeTruthy();
    expect(within(sidePanel).getByRole("link", { name: "Disputes" })).toBeTruthy();
    expect(within(sidePanel).getByRole("link", { name: "Archives" })).toBeTruthy();

    await user.click(within(sidePanel).getByRole("link", { name: "Season Settings" }));
    expect(await screen.findByRole("heading", { name: "Season Settings" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Lifecycle and archive" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Dates and weeks" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Invite and join policy" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Playoff settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit settings" }).getAttribute("href")).toBe(
      "/seasons/season-1"
    );

    await user.click(within(sidePanel).getByRole("link", { name: "Participants" }));
    expect(await screen.findByRole("heading", { name: "Participants" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Active participants" })).toBeTruthy();
    expect(screen.getByText("Member")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pending invitations" })).toBeTruthy();
    expect(screen.getByText("Invited")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pending join requests" })).toBeTruthy();
    expect(screen.getByText("Requester")).toBeTruthy();

    await user.click(within(sidePanel).getByRole("link", { name: "Schedule" }));
    expect(await screen.findByRole("heading", { name: "Schedule management" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shuffle draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish schedule" })).toBeTruthy();
    expect(screen.getByText("Publish ready")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open match Commissioner vs Member" })).toBeTruthy();

    await user.click(within(sidePanel).getByRole("link", { name: "Disputes" }));
    expect(await screen.findByText("Dispute resolution is not available in V2-004.")).toBeTruthy();

    await user.click(within(sidePanel).getByRole("link", { name: "Archives" }));
    expect(await screen.findByText("No archived seasons are available in this portal view.")).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
  });
});

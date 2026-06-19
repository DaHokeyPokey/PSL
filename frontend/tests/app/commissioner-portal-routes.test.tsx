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

function verifiedUserResponse(permissions: string[] = [], roles: string[] = ["member"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "commissioner@example.test",
      username: "commish",
      display_name: "Commissioner",
      email_verified: true,
      disabled: false,
      roles,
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

function playoffParticipantsResponse(): unknown {
  const names = ["Commissioner", "Member", "Drafter", "Brewer", "Pilot", "Ringer"];
  return {
    items: names.map((name, index) => ({
      id: `participant-${index + 1}`,
      user: {
        id: `user-${index + 1}`,
        username: name.toLowerCase(),
        display_name: name
      },
      role: index === 0 ? "commissioner" : "member",
      status: "active",
      joined_via: index === 0 ? "commissioner_action" : "join_request_approval",
      joined_at: "2026-05-25T12:00:00Z",
      removed_at: null,
      available_actions: []
    })),
    pending_invites: [],
    pending_join_requests: [],
    capabilities: {
      can_invite_users: true,
      can_request_join: false,
      can_approve_join_requests: true,
      can_deny_joinRequests: true,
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

function playoffNotFoundResponse(): Response {
  return jsonResponse({ code: "playoff_not_found" }, { status: 404 });
}

function playoffBracketEnvelope(
  status: "draft" | "finalized" | "published" = "published"
): unknown {
  const finalized = status === "finalized";
  const resolved = status !== "draft";
  return {
    playoff_bracket: {
      id: "bracket-1",
      season_id: "season-1",
      status,
      size: 6,
      schedule: {
        id: "playoff-schedule-1",
        season_id: "season-1",
        kind: "playoff",
        status: status === "draft" ? "draft" : "published",
        version: 1,
        published_at: status === "draft" ? null : "2026-09-05T12:00:00Z"
      },
      generated_at: "2026-09-01T12:00:00Z",
      generated_by_user_id: "user-1",
      published_at: status === "draft" ? null : "2026-09-05T12:00:00Z",
      published_by_user_id: status === "draft" ? null : "user-1",
      finalized_at: finalized ? "2026-09-20T12:00:00Z" : null,
      finalized_by_user_id: finalized ? "user-1" : null,
      reopened_at: null,
      reopened_by_user_id: null,
      champion_user_id: finalized ? "user-1" : null,
      seeds: [
        ["user-1", 1, finalized ? 1 : null, finalized ? "Champion" : null],
        ["user-2", 2, finalized ? 2 : null, finalized ? "Runner-up" : null],
        ["user-3", 3, finalized ? 3 : null, finalized ? "3rd place" : null],
        ["user-4", 4, finalized ? 4 : null, finalized ? "4th place" : null],
        ["user-5", 5, finalized ? 5 : null, finalized ? "5th place" : null],
        ["user-6", 6, finalized ? 6 : null, finalized ? "6th place" : null]
      ].map(([userId, seedNumber, finalPlace, finalLabel]) => ({
        id: `seed-${seedNumber}`,
        seed_number: seedNumber,
        user_id: userId,
        season_participant_id: `participant-${seedNumber}`,
        final_place: finalPlace,
        final_label: finalLabel
      })),
      matches: [
        {
          id: "playoff-match-1",
          round_number: 1,
          match_number: 1,
          label: "Quarterfinal 1",
          bracket_stage: "championship",
          match_id: "match-1",
          player_one_seed_number: 3,
          player_one_user_id: "user-3",
          player_two_seed_number: 6,
          player_two_user_id: "user-6",
          winner_user_id: resolved ? "user-3" : null,
          loser_user_id: resolved ? "user-6" : null,
          winner_place: null,
          loser_place: null
        },
        {
          id: "playoff-match-5",
          round_number: 3,
          match_number: 5,
          label: "Championship",
          bracket_stage: "championship",
          match_id: "match-5",
          player_one_seed_number: 1,
          player_one_user_id: "user-1",
          player_two_seed_number: 2,
          player_two_user_id: "user-2",
          winner_user_id: resolved ? "user-1" : null,
          loser_user_id: resolved ? "user-2" : null,
          winner_place: 1,
          loser_place: 2
        },
        {
          id: "playoff-match-6",
          round_number: 3,
          match_number: 6,
          label: "3rd Place",
          bracket_stage: "placement",
          match_id: "match-6",
          player_one_seed_number: 3,
          player_one_user_id: "user-3",
          player_two_seed_number: 4,
          player_two_user_id: "user-4",
          winner_user_id: resolved ? "user-3" : null,
          loser_user_id: resolved ? "user-4" : null,
          winner_place: 3,
          loser_place: 4
        }
      ],
      warnings: ["six_player_first_round_byes"]
    }
  };
}

function resultNotFoundResponse(): Response {
  return jsonResponse({ code: "result_not_found" }, { status: 404 });
}

function resultSubmissionEnvelope(
  id: string,
  userId: string,
  winnerUserId: string,
  playerOneGameWins: number,
  playerTwoGameWins: number,
  note: string
): unknown {
  return {
    id,
    user_id: userId,
    winner_user_id: winnerUserId,
    player_one_game_wins: playerOneGameWins,
    player_two_game_wins: playerTwoGameWins,
    note,
    submitted_at: "2026-06-07T20:30:00Z"
  };
}

function disputedResultEnvelope(): unknown {
  return {
    result: {
      id: "result-1",
      match_id: "match-1",
      status: "disputed",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      attempt_number: 1,
      submissions: [
        resultSubmissionEnvelope("submission-1", "user-1", "user-1", 2, 1, "I won 2-1."),
        resultSubmissionEnvelope("submission-2", "user-2", "user-2", 1, 2, "Member reported a win.")
      ]
    }
  };
}

function confirmedResultEnvelope(): unknown {
  return {
    result: {
      id: "result-1",
      match_id: "match-1",
      status: "confirmed",
      winner_user_id: "user-1",
      player_one_game_wins: 2,
      player_two_game_wins: 1,
      attempt_number: 1,
      submissions: [
        resultSubmissionEnvelope("submission-1", "user-1", "user-1", 2, 1, "I won 2-1."),
        resultSubmissionEnvelope("submission-2", "user-2", "user-2", 1, 2, "Member reported a win.")
      ]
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

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Commissioner portal" })).toBeTruthy();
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

  it("loads the Commissioner focus season for Admin without a commissioner participant role", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"], ["admin"]))
      .mockResolvedValueOnce(
        jsonResponse({
          focus: "upcoming",
          season: {
            ...(seasonEnvelope("scheduled") as { season: Record<string, unknown> }).season,
            current_user_role: null,
            user_is_participant: false
          }
        })
      )
      .mockResolvedValueOnce(jsonResponse(participantsResponse()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    expect(screen.getByText("Foundations (FDN)")).toBeTruthy();
    const sidePanel = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(sidePanel).getByRole("link", { name: "Season Settings" }).getAttribute("href")
    ).toBe("/commissioner/seasons/season-1/settings");
    expect(within(sidePanel).getByRole("link", { name: "Playoffs" })).toBeTruthy();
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
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(resultNotFoundResponse());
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
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(resultNotFoundResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Commissioner portal" })).toBeTruthy();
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
    expect(await screen.findByRole("heading", { name: "Disputes" })).toBeTruthy();
    expect(await screen.findByText("No open disputes.")).toBeTruthy();

    await user.click(within(sidePanel).getByRole("link", { name: "Archives" }));
    expect(await screen.findByText("No archived seasons are available in this portal view.")).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(7);
    });
  });

  it("lets Commissioners resolve disputed match submissions", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "results.write"]))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("scheduled")))
      .mockResolvedValueOnce(jsonResponse(participantsResponse()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(disputedResultEnvelope()))
      .mockResolvedValueOnce(jsonResponse(confirmedResultEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/disputes");

    expect(await screen.findByRole("heading", { name: "Disputes" })).toBeTruthy();
    expect(await screen.findByText("Result dispute open")).toBeTruthy();
    expect(screen.getByText("I won 2-1.")).toBeTruthy();
    expect(screen.getByText("Member reported a win.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Resolve with Commissioner submission" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result/resolve",
        expect.objectContaining({
          body: JSON.stringify({ submission_id: "submission-1" }),
          method: "POST"
        })
      );
    });
    expect((await screen.findAllByText("Commissioner wins 2-1")).length).toBeGreaterThan(0);
  });

  it("lets Commissioners manage playoff brackets and finalization", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        verifiedUserResponse(["season_settings.write", "playoffs.write", "season_lifecycle.write"])
      )
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("completed")))
      .mockResolvedValueOnce(jsonResponse(playoffParticipantsResponse()))
      .mockResolvedValueOnce(playoffNotFoundResponse())
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("draft"), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("finalized")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/playoffs");

    expect(await screen.findByRole("heading", { name: "Playoffs" })).toBeTruthy();
    expect(await screen.findByText("No playoff bracket yet.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Generate playoff bracket" }));

    expect(await screen.findByText("Draft playoff bracket generated.")).toBeTruthy();
    expect(screen.getByText("Seeds 1 and 2 have first-round byes.")).toBeTruthy();
    expect(screen.getByText("Championship")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Seed 1 player"), "user-2");
    await user.selectOptions(screen.getByLabelText("Seed 2 player"), "user-1");
    await user.click(screen.getByRole("button", { name: "Save seed order" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/playoffs/draft/seeds",
        expect.objectContaining({
          body: JSON.stringify({
            seed_user_ids: ["user-2", "user-1", "user-3", "user-4", "user-5", "user-6"]
          }),
          method: "PUT"
        })
      );
    });
    await user.click(screen.getByRole("button", { name: "Publish bracket" }));
    expect(await screen.findByText("Playoff bracket published.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Finalize season" }));

    expect(await screen.findByText("Season finalized.")).toBeTruthy();
    expect(screen.getByText("Champion: Commissioner")).toBeTruthy();
    expect(screen.getByText("Archive eligibility can now be reviewed from season lifecycle controls.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reopen season before archive" }));

    expect(await screen.findByText("Season reopened before archive.")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/playoffs/reopen",
        expect.objectContaining({ method: "POST" })
      );
    });
  });
});

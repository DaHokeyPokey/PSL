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

function verifiedUserResponse(roles: string[] = ["user"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      global_roles: roles
    }
  });
}

function leagueEnvelope(role: "commissioner" | "member" | null = "commissioner"): unknown {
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
      active_member_count: 2,
      pending_invite_count: 1,
      current_user_role: role,
      user_is_member: role !== null,
      user_has_pending_invite: false
    }
  };
}

function membersResponse(): unknown {
  return {
    items: [
      {
        id: "membership-1",
        user: { id: "user-1", username: "commish", display_name: "Commissioner" },
        role: "commissioner",
        status: "active",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null
      },
      {
        id: "membership-2",
        user: { id: "user-2", username: "member", display_name: "Member" },
        role: "member",
        status: "active",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null
      }
    ],
    pagination: { limit: 50, offset: 0, has_more: false }
  };
}

function selectedSetCardsResponse(): unknown {
  return {
    items: [
      {
        id: "card-1",
        name: "Helpful Hunter",
        set: {
          id: "set-1",
          code: "fdn",
          name: "Foundations",
          released_at: "2024-11-15"
        },
        collector_number: "16",
        rarity: "common",
        mana_cost: "{1}{W}",
        cmc: "2",
        type_line: "Creature - Cat",
        oracle_text: "When Helpful Hunter enters, gain 1 life.",
        power: "1",
        toughness: "1",
        colors: ["W"],
        color_identity: ["W"],
        keywords: [],
        layout: "normal",
        image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" },
        finishes: ["nonfoil", "foil"]
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false }
  };
}

function cardPoolEnvelope(ownerId = "user-1", ownerName = "Planeswalker", quantity = 3): unknown {
  return {
    pool: {
      league_id: "league-1",
      owner: {
        id: ownerId,
        username: ownerName.toLowerCase(),
        display_name: ownerName
      },
      items: [
        {
          id: `entry-${ownerId}`,
          league_id: "league-1",
          owner_user_id: ownerId,
          card: {
            id: "card-1",
            name: "Helpful Hunter",
            set: {
              id: "set-1",
              code: "fdn",
              name: "Foundations",
              released_at: "2024-11-15"
            },
            collector_number: "16",
            rarity: "common",
            mana_cost: "{1}{W}",
            cmc: "2",
            type_line: "Creature - Cat",
            oracle_text: "When Helpful Hunter enters, gain 1 life.",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
          },
          finish: "foil",
          quantity,
          updated_at: "2026-05-25T12:00:00Z"
        }
      ],
      pagination: { limit: 25, offset: 0, has_more: false }
    }
  };
}

function cardPoolEntryEnvelope(quantity = 3): unknown {
  const pool = cardPoolEnvelope("user-1", "Planeswalker", quantity) as {
    pool: {
      items: unknown[];
    };
  };
  return { entry: pool.pool.items[0] };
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("league routes", () => {
  it("shows limited public league search results without member-only settings", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(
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
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/leagues");

    await user.type(await screen.findByLabelText("Search leagues"), "Friday");
    await user.click(screen.getByRole("button", { name: "Search leagues" }));

    expect(await screen.findByText("Friday Sealed")).toBeTruthy();
    expect(screen.getByText("Foundations")).toBeTruthy();
    expect(screen.getByText("Invite pending")).toBeTruthy();
    expect(screen.queryByText(/Deck minimum/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "View Friday Sealed" })).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/leagues/search?q=Friday&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("lets verified users create a league after selecting a stored set", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              id: "set-1",
              code: "fdn",
              name: "Foundations",
              set_type: "core",
              released_at: "2024-11-15",
              card_count: 291,
              icon_svg_uri: null
            }
          ],
          pagination: { limit: 10, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/leagues/new");

    await user.type(await screen.findByLabelText("Find selected set"), "Foundations");
    await user.click(screen.getByRole("button", { name: "Search sets" }));
    await user.click(await screen.findByRole("button", { name: "Select Foundations" }));
    await user.type(screen.getByLabelText("League name"), "Friday Sealed");
    await user.type(screen.getByLabelText("Season start date"), "2026-06-06");
    await user.type(screen.getByLabelText("Season end date"), "2026-08-29");
    await user.clear(screen.getByLabelText("League size limit"));
    await user.type(screen.getByLabelText("League size limit"), "8");
    await user.click(screen.getByRole("button", { name: "Create league" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/leagues",
        expect.objectContaining({
          body: expect.stringContaining('"selected_set_id":"set-1"'),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("League created.")).toBeTruthy();
  });

  it("lets commissioners update settings, send invites, resend invites, and remove members", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope()))
      .mockResolvedValueOnce(jsonResponse(membersResponse()))
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("canceled")))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/leagues/league-1");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    await user.clear(screen.getByLabelText("Deck minimum size"));
    await user.type(screen.getByLabelText("Deck minimum size"), "45");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await user.type(await screen.findByLabelText("Invitee user id"), "user-2");
    await user.click(screen.getByRole("button", { name: "Send invite" }));

    const invitePanel = await screen.findByRole("region", { name: "Sent invite" });
    expect(within(invitePanel).getByText("Invitee")).toBeTruthy();
    await user.click(within(invitePanel).getByRole("button", { name: "Resend invite" }));
    await user.click(within(invitePanel).getByRole("button", { name: "Cancel invite" }));
    await user.click(screen.getByRole("button", { name: "Remove Member" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/leagues/league-1/members/user-2",
        expect.objectContaining({ method: "DELETE" })
      );
    });
  });

  it("lets league members browse selected-set cards from the league detail page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope("member")))
      .mockResolvedValueOnce(jsonResponse(membersResponse()))
      .mockResolvedValueOnce(jsonResponse(selectedSetCardsResponse()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/leagues/league-1");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Browse set" }));

    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    expect(screen.getByText(/Foundations \(FDN\) #16/)).toBeTruthy();
    expect(screen.getByText("nonfoil")).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/leagues/league-1/selected-set/cards?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("lets league members update their own pool quantity and view another member pool", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(leagueEnvelope("member")))
      .mockResolvedValueOnce(jsonResponse(membersResponse()))
      .mockResolvedValueOnce(jsonResponse(selectedSetCardsResponse()))
      .mockResolvedValueOnce(jsonResponse(cardPoolEntryEnvelope(3)))
      .mockResolvedValueOnce(jsonResponse(cardPoolEnvelope("user-1", "Planeswalker", 3)))
      .mockResolvedValueOnce(jsonResponse(cardPoolEnvelope("user-2", "Member", 4)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/leagues/league-1");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    await user.clear(screen.getByLabelText("Quantity for Helpful Hunter"));
    await user.type(screen.getByLabelText("Quantity for Helpful Hunter"), "3");
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        5,
        "/api/v1/leagues/league-1/card-pool/entries",
        expect.objectContaining({
          body: JSON.stringify({
            card_printing_id: "card-1",
            finish: "foil",
            quantity: 3
          }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Planeswalker pool" })).toBeTruthy();
    expect(screen.getByText("foil x3")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Pool owner"), "user-2");
    await user.click(screen.getByRole("button", { name: "View pool" }));

    expect(await screen.findByRole("heading", { name: "Member pool" })).toBeTruthy();
    expect(screen.getByText("foil x4")).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/leagues/league-1/card-pools/user-2?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("lets invitees accept invite links without putting the token in backend URLs", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("accepted")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/league-invites?token=raw-token");

    await user.click(await screen.findByRole("button", { name: "Accept invite" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/leagues/invites/accept",
        expect.objectContaining({
          body: JSON.stringify({ token: "raw-token" }),
          method: "POST"
        })
      );
    });
    expect(screen.queryByText("raw-token")).toBeNull();
    expect(await screen.findByText("Invite accepted.")).toBeTruthy();
  });

  it("shows unread notifications on Home and lets users mark them read", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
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
            }
          ],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          notification: {
            id: "notification-1",
            league_id: "league-1",
            actor_user_id: "user-1",
            type: "league_invite",
            status: "read",
            title: "League invite: Friday Sealed",
            body: "You were invited to Friday Sealed.",
            resource_type: "league_invite",
            resource_id: "invite-1",
            metadata: { league_name: "Friday Sealed" },
            read_at: "2026-05-25T12:01:00Z",
            archived_at: null,
            created_at: "2026-05-25T12:00:00Z"
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/home");

    expect(await screen.findByText("League invite: Friday Sealed")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Mark read" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/leagues/notifications/notification-1/read",
        expect.objectContaining({ method: "POST" })
      );
    });
  });
});

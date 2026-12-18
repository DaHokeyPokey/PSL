import { readFileSync } from "node:fs";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { headingProblems } from "../headings";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;
const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

// The last app.css rule with exactly this selector, as written, or "" when there is none.
function cssRule(selector: string): string {
  const rules = appStyles.split(`\n${selector} {\n`).slice(1);
  return rules.length === 0 ? "" : rules[rules.length - 1].split("\n}")[0];
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(displayName = "Planeswalker"): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: displayName,
      email_verified: true,
      disabled: false,
      global_roles: ["user"]
    }
  });
}

function profileResponse({
  seasonId = "season-current",
  seasonMessage = null,
  seasonName = "League Season Alpha",
  seasonState = "current"
}: {
  seasonId?: string | null;
  seasonMessage?: string | null;
  seasonName?: string | null;
  seasonState?: "current" | "upcoming" | "not_participating" | "none";
} = {}): Response {
  return jsonResponse({
    profile: {
      id: "user-1",
      username: "planeswalker",
      display_name: "Planeswalker",
      avatar_url: null,
      selected_title: null,
      available_titles: [],
      current_season: {
        state: seasonState,
        season_id: seasonId,
        season_name: seasonName,
        allowed_set: null,
        allowed_set_display: null,
        start_date: null,
        deck_size: null,
        participant_limit: null,
        current_record: null,
        current_standing: null,
        current_win_rate: null,
        packs_remaining: null,
        opponent: null,
        message: seasonMessage
      },
      league_stats: {
        career_wins: 0,
        career_losses: 0,
        career_win_rate: "0%",
        most_wins_in_a_season: 0,
        best_regular_season_finish: null,
        longest_win_streak: 0
      },
      playoff_stats: {
        appearances: 0,
        wins: 0,
        losses: 0,
        win_rate: "0%",
        championships: 0,
        best_playoff_finish: null
      },
      vault_summary: {
        cards_available: 0,
        unique_printings: 0,
        cards_available_display: "0 (0)",
        decks_created: 0,
        total_vault_value_display: "Not available"
      }
    }
  });
}

function notificationsResponse(count = 0, hasMore = false): Response {
  const items = Array.from({ length: count }, (_, index) => ({
    id: `notification-${index + 1}`,
    season_id: "season-1",
    actor_user_id: "user-2",
    type: "season_invite",
    status: "unread",
    title: "Season invite: Friday Sealed",
    body: "You were invited to Friday Sealed.",
    resource_type: "season_invite",
    resource_id: `invite-${index + 1}`,
    metadata: {
      invited_by_display_name: "Commander",
      invited_by_username: "commish",
      season_name: "Friday Sealed"
    },
    read_at: null,
    archived_at: null,
    created_at: "2026-06-25T12:00:00Z"
  }));

  return jsonResponse({
    items,
    pagination: { limit: 25, offset: 0, has_more: hasMore }
  });
}

function unverifiedUserResponse(): Response {
  return jsonResponse({
    user: {
      id: "user-2",
      email: "pending@example.test",
      username: "pending_player",
      display_name: "Pending Player",
      email_verified: false,
      disabled: false,
      global_roles: []
    }
  });
}

function renderAt(path: string, onPathChange?: (path: string) => void) {
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      {onPathChange ? <PathRecorder onPathChange={onPathChange} /> : null}
      <AppRoutes />
    </MemoryDataRouter>
  );
}

function PathRecorder({ onPathChange }: { onPathChange: (path: string) => void }) {
  const location = useLocation();

  useEffect(() => {
    onPathChange(`${location.pathname}${location.search}${location.hash}`);
  }, [location.hash, location.pathname, location.search, onPathChange]);

  return null;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

// Whether a refresh or tab close would ask first.
function leaveWarns(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("auth route behavior", () => {
  it.each([
    ["/login", false],
    ["/signup", false],
    ["/reset-password", false],
    ["/verify-email", false],
    ["/verification-required", true]
  ])(
    "fits %s to the space under the navbar, if any, so it scrolls only when its content is taller (#687)",
    async (path, isUnverified) => {
      globalThis.fetch = vi.fn(async () =>
        isUnverified
          ? unverifiedUserResponse()
          : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
      ) as unknown as typeof fetch;

      renderAt(path);

      const page = await waitFor(() => {
        const section = document.querySelector(".psl-auth-page");
        expect(section).not.toBeNull();
        return section as HTMLElement;
      });
      // The rules below follow the page up through the shell: .container, main, .psl-app.
      const main = page.parentElement?.parentElement;
      expect(page.parentElement?.className).toBe("container");
      expect(main?.className).toBe("psl-main");
      expect(main?.parentElement?.className).toBe("psl-app");
      // A signed-in, unverified player has the navbar above the page.
      expect(main?.previousElementSibling?.tagName ?? null).toBe(isUnverified ? "NAV" : null);
      // The shell is a column that the page fills under the navbar: no viewport-tall min-height and no bottom
      // padding under it, so the page plus the navbar is the viewport's height. Taller content still grows and scrolls.
      expect(cssRule(".psl-app:has(.psl-auth-page)")).toBe("  display: flex;\n  flex-direction: column;");
      expect(cssRule(".psl-main:has(.psl-auth-page)")).toBe(
        "  display: flex;\n  flex: 1 0 auto;\n  flex-direction: column;\n  min-height: 0;\n  padding-bottom: 0;"
      );
      expect(cssRule(".psl-main:has(.psl-auth-page) > .container")).toBe(
        "  display: flex;\n  flex: 1 0 auto;\n  flex-direction: column;"
      );
      expect(cssRule(".psl-auth-page")).toBe("  flex: 1 0 auto;\n  width: 100%;\n  justify-content: center;\n  max-width: 42rem;");
    }
  );

  it("uses login as the unauthenticated landing route", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByText("Account access")).toBeNull();
    expect(screen.queryByText("Use your PSL email or username to continue.")).toBeNull();
    expect(screen.getByRole("img", { name: "PSL league symbol" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Reset password" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
    expect(screen.queryByRole("link", { name: /home/i })).toBeNull();
    expect(screen.queryByText("Progressive Sealed League")).toBeNull();
    expect(document.querySelectorAll(".login-mana-row .psl-mana-token").length).toBe(0);
  });

  it("presents accessible login form states", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login");

    const form = await screen.findByRole("form", { name: "Log in" });
    expect(form.closest(".psl-login-page")?.classList.contains("arcane-login-surface")).toBe(true);
    const identifier = within(form).getByLabelText("Username or email");
    const password = within(form).getByLabelText("Password");

    expect(identifier.getAttribute("aria-describedby")).toBe("login-identifier-help");
    expect(screen.getByText("Use your PSL username or account email.")).toBeTruthy();

    const actions = within(form).getByRole("button", { name: "Log in" }).closest(".login-action-row");
    expect(actions).not.toBeNull();
    expect(actions?.classList.contains("is-justify-content-center")).toBe(true);

    await user.tab();
    expect(document.activeElement).toBe(identifier);
    await user.tab();
    expect(document.activeElement).toBe(password);
    await user.tab();
    expect(document.activeElement).toBe(within(form).getByRole("button", { name: "Log in" }));

    await user.click(within(form).getByRole("button", { name: "Log in" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Enter your email or username and password."
    );
    expect(identifier.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-invalid")).toBe("true");
  });

  it("requests password reset from the login page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(
        jsonResponse({ message: "If an account exists, reset instructions were sent." }, { status: 202 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login");

    await user.click(await screen.findByRole("link", { name: "Reset password" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Reset password" })).toBeTruthy();
    });
    await user.type(screen.getByLabelText("Email"), "Player@Example.com");
    await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
    // Requesting a reset confirms first and answers in a toast (#361).
    const requestDialog = await findStepDialog("Send reset instructions");
    expect(within(requestDialog).getByText("Send password reset instructions to Player@Example.com?")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await confirmStep(user, "Send reset instructions");

    expect(await screen.findByText("If an account exists, reset instructions were sent.")).toBeTruthy();
    expect(document.querySelector(".psl-auth-form .help.is-success")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/auth/password-reset/request",
      expect.objectContaining({
        body: JSON.stringify({ email: "Player@Example.com" }),
        method: "POST"
      })
    );
    expect(screen.getByRole("link", { name: "Back to log in" })).toBeTruthy();
  });

  it("warns before leaving a typed reset email, and Stay keeps it until it is sent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(
        jsonResponse({ message: "If an account exists, reset instructions were sent." }, { status: 202 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/reset-password");
    expect(await screen.findByRole("heading", { name: "Reset password" })).toBeTruthy();
    expect(leaveWarns()).toBe(false);
    await user.type(screen.getByLabelText("Email"), "Player@Example.com");

    // A typed email warns on refresh and on Back to log in; Stay keeps it (#361).
    expect(leaveWarns()).toBe(true);
    await user.click(screen.getByRole("link", { name: "Back to log in" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to this form. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("Player@Example.com");

    // Once the instructions are sent, nothing is left to lose.
    await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
    await confirmStep(user, "Send reset instructions");
    expect(await screen.findByText("If an account exists, reset instructions were sent.")).toBeTruthy();
    expect(leaveWarns()).toBe(false);
  });

  it("warns before leaving a typed new password until the reset succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ message: "Password reset." }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/reset-password#token=raw-reset-token");
    expect(await screen.findByRole("heading", { name: "Set new password" })).toBeTruthy();
    expect(leaveWarns()).toBe(false);
    await user.type(screen.getByLabelText("New password"), "Passw0rd!");
    // #361
    expect(leaveWarns()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    await confirmStep(user, "Reset password");
    expect(await screen.findByText("Password reset.")).toBeTruthy();
    expect(leaveWarns()).toBe(false);
  });

  it("submits reset tokens and scrubs the reset URL", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ message: "Password reset." }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/reset-password#token=raw-reset-token", (path) => paths.push(path));

    expect(await screen.findByRole("heading", { name: "Set new password" })).toBeTruthy();
    expect(
      screen.getByText("Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.")
    ).toBeTruthy();
    const newPassword = screen.getByLabelText("New password") as HTMLInputElement;
    expect(newPassword.minLength).toBe(8);
    expect(newPassword.maxLength).toBe(128);
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/reset-password");
    });
    await user.type(screen.getByLabelText("New password"), "Passw0rd!");
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    const resetDialog = await findStepDialog("Reset password");
    expect(within(resetDialog).getByText("Reset your password? You'll use the new password the next time you sign in.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await confirmStep(user, "Reset password");

    expect(await screen.findByText("Password reset.")).toBeTruthy();
    expect(document.querySelector(".psl-auth-form .help.is-success")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/auth/password-reset/confirm",
      expect.objectContaining({
        body: JSON.stringify({ password: "Passw0rd!", token: "raw-reset-token" }),
        method: "POST"
      })
    );
    expect(screen.queryByText("raw-reset-token")).toBeNull();
  });

  // One h1 per page (#684): the navbar's page title where the section has one, else "Page not found".
  it.each([
    ["a top-level path", "/missing", 1],
    ["a titled section's sub-path", "/vault/missing", 2]
  ])("shows not found to authenticated users on %s and safely falls back home", async (_place, path, level) => {
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return notificationsResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt(path, (nextPath) => paths.push(nextPath));

    expect(await screen.findByRole("heading", { level, name: "Page not found" })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
  });

  it("keeps unknown routes behind unauthenticated and verification guards", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    const unauthenticatedView = renderAt("/missing");
    expect(await screen.findByRole("button", { name: "Log in" })).toBeTruthy();
    unauthenticatedView.unmount();

    globalThis.fetch = vi.fn(async () => unverifiedUserResponse()) as unknown as typeof fetch;
    renderAt("/missing");
    expect(await screen.findByRole("heading", { name: "Verification required" })).toBeTruthy();
  });

  it("redirects unauthenticated users from /profile to the login page", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/profile");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "planeswalker" })).toBeNull();
  });

  it("redirects unauthenticated users from /vault to the login page", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/vault");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "Vault / Deck Builder" })).toBeNull();
  });

  it("redirects unverified users from /profile to the verification-required page", async () => {
    globalThis.fetch = vi.fn(async () => unverifiedUserResponse()) as unknown as typeof fetch;

    renderAt("/profile");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Verification required" })).toBeTruthy();
    });
    expect(screen.getByText(/pending@example\.test/i)).toBeTruthy();
  });

  it("submits the login form and navigates to home without global session status", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(verifiedUserResponse("Season Player"))
      .mockResolvedValueOnce(profileResponse())
      .mockResolvedValueOnce(notificationsResponse())
      // Home's season band reads the schedule, the season's phase and its bracket, in that order (#742).
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "season_not_found", message: "Season not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(profileResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login", (path) => paths.push(path));

    await user.type(await screen.findByLabelText("Username or email"), "player@example.test");
    await user.type(screen.getByLabelText("Password"), "Passw0rd!");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    // The nav appears as soon as the session is set, just before the redirect reaches /home. There its title is not a
    // heading: Home's own name is the page's h1 (D-216).
    expect(await within(mainNavigation).findByText("Progressive Sealed League")).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 1, name: "Progressive Sealed League" })).toBeTruthy();
    expect(within(mainNavigation).getByRole("link", { name: "Home" })).toBeTruthy();
    // Signing in is its own confirmation; the next page says who signed in (#361).
    expect(await screen.findByText("Signed in as planeswalker.")).toBeTruthy();
    expect((await screen.findAllByRole("img", { name: "PSL league symbol" })).length).toBe(2);
    expect(screen.queryByText(/Welcome back/i)).toBeNull();
    expect(screen.queryByText("Signed in as Season Player")).toBeNull();
    expect(screen.queryByText(/manage season notifications/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    // A player's Profile and Vault / Deck Builder tiles keep their mana symbols (#742).
    expect(document.querySelectorAll(".psl-home-tile-symbol.psl-mana-token").length).toBe(2);

    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect(screen.queryByRole("menuitem", { name: "Home" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Profile" })).toBeTruthy();

    await user.click(await screen.findByRole("menuitem", { name: "Season" }));
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-current");
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("keeps the home page free of placeholder History links", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse("Season Player");
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({
          seasonId: null,
          seasonMessage: "No active season",
          seasonName: null,
          seasonState: "none"
        });
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return notificationsResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/home");

    await screen.findByRole("link", { name: /^Profile\b/i });

    expect(screen.queryByRole("link", { name: /History/i })).toBeNull();
    expect(screen.queryByText(/graveyard is still face down/i)).toBeNull();
  });

  // Home loads one page of 25, so more unread than that shows as "25+" (#641).
  it.each([
    [1, false, "1", "1 unread notification"],
    [2, false, "2", "2 unread notifications"],
    [25, true, "25+", "25+ unread notifications"]
  ])("shows the unread notification count on the home Profile card: %i unread, more: %s", async (count, hasMore, badge, label) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse("Season Player");
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return notificationsResponse(count, hasMore);
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/home");

    const profileCard = await screen.findByRole("link", { name: /^Profile\b/i });
    // The count is read as words, from text: a screen reader skips a plain span's aria-label (#684).
    expect(await within(profileCard).findByText(label)).toBeTruthy();
    expect(within(profileCard).getByText(badge).getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("link", { name: (name) => name.includes(label) })).toBe(profileCard);
    // Home's one h1 is the navbar's page title (#684).
    expect(headingProblems()).toEqual([]);
  });

  it("explains invite-only signup when no token is present", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/signup");

    expect(await screen.findByRole("heading", { name: "Sign up" })).toBeTruthy();
    expect(screen.getByText(/PSL beta signup is invite-only/i)).toBeTruthy();
    expect(screen.queryByText("Use the signup link from your invite email to create an account.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });

  it("submits invite signup with a long passphrase", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(verifiedUserResponse("Pending Player"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/signup#token=signup-invite-token");

    expect(await screen.findByRole("img", { name: "PSL league symbol" })).toBeTruthy();
    expect((screen.getByLabelText("Password") as HTMLInputElement).maxLength).toBe(128);
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByLabelText("Display name")).toBeNull();
    await user.type(screen.getByLabelText("Username"), "Pending1");
    await user.type(
      screen.getByLabelText("Password"),
      "correct horse battery staple with additional words",
    );
    await user.type(
      screen.getByLabelText("Confirm password"),
      "correct horse battery staple with additional words",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));
    const signupDialog = await findStepDialog("Create account");
    expect(within(signupDialog).getByText("Create the account Pending1?")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await confirmStep(user, "Create account");

    expect(await screen.findByText("Account created. You can now log in.")).toBeTruthy();
    expect(document.querySelector(".psl-auth-form .help.is-success")).toBeNull();
    expect(screen.queryByText("signup-invite-token")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/auth/register",
      expect.objectContaining({
        body: JSON.stringify({
          invite_token: "signup-invite-token",
          password: "correct horse battery staple with additional words",
          username: "Pending1"
        }),
        method: "POST"
      })
    );
  });

  it("warns before leaving a typed signup until the account is created", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(verifiedUserResponse("Pending Player"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/signup#token=signup-invite-token");
    expect(await screen.findByLabelText("Username")).toBeTruthy();
    expect(leaveWarns()).toBe(false);
    await user.type(screen.getByLabelText("Username"), "Pending1");
    // #361
    expect(leaveWarns()).toBe(true);
    await user.type(screen.getByLabelText("Password"), "correct horse battery staple");
    await user.type(screen.getByLabelText("Confirm password"), "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await confirmStep(user, "Create account");
    expect(await screen.findByText("Account created. You can now log in.")).toBeTruthy();
    expect(leaveWarns()).toBe(false);
  });

  it("scrubs signup token URLs after capturing the token", async () => {
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/signup#token=signup-invite-token", (path) => paths.push(path));

    expect(await screen.findByLabelText("Username")).toBeTruthy();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/signup");
    });
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
  });

  it("validates invite signup username and password before submitting", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/signup#token=signup-invite-token");

    await user.type(await screen.findByLabelText("Username"), "bad_name");
    await user.type(screen.getByLabelText("Password"), "password");
    await user.type(screen.getByLabelText("Confirm password"), "different");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByText("Username must be 6 to 15 letters or numbers.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("scrubs verification token URLs after capturing the token", async () => {
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/verify-email#token=raw-verification-token", (path) => paths.push(path));

    expect(await screen.findByDisplayValue("raw-verification-token")).toBeTruthy();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/verify-email");
    });
  });

  it("verifies an email after a confirm step and says so in a toast", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/auth/verify-email" && init?.method === "POST") {
        return verifiedUserResponse();
      }
      return jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/verify-email");

    await user.type(await screen.findByLabelText("Verification code"), "typed-token");
    // Plain words: no "token" or "local email preview" (#686).
    expect(screen.getByText("Opening the link in your verification email fills this in.")).toBeTruthy();
    expect(screen.queryByText(/token|email preview/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Verify email" }));
    const dialog = await findStepDialog("Verify email");
    expect(within(dialog).getByText("Verify your email with this code?")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/auth/verify-email", expect.anything());
    await confirmStep(user, "Verify email");

    expect(await screen.findByText("Email verified. You can log in now.")).toBeTruthy();
    expect(document.querySelector(".psl-auth-form .help.is-success")).toBeNull();
  });

  it("logs out through the backend and returns to the login page", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse("Season Player");
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (url === "/api/v1/auth/logout" && method === "POST") {
        return new Response(undefined, { status: 204 });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/profile");

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    const logoutButton = await screen.findByRole("menuitem", { name: "Logout" });
    fireEvent.click(logoutButton);
    // Signing out confirms first; Cancel keeps the session (#361).
    const dialog = await findStepDialog("Sign out");
    expect(within(dialog).getByText("Sign out?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/auth/logout", expect.anything());
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/logout",
      expect.objectContaining({ method: "POST" })
    );
    expect(await screen.findByText("Signed out.")).toBeTruthy();
  });

  it("returns to the season invite link after logging in", async () => {
    const paths: string[] = [];
    globalThis.fetch = sessionAwareFetch({ loggedIn: false });
    const user = userEvent.setup();

    renderAt("/season-invites#token=invite-token", (path) => paths.push(path));
    await submitLogin(user);

    expect(await screen.findByRole("button", { name: "Accept invite" })).toBeTruthy();
    expect(await screen.findByText("Signed in as planeswalker.")).toBeTruthy();
    expect(paths).not.toContain("/home");
  });

  it("goes home when logging back in after a logout", async () => {
    const paths: string[] = [];
    globalThis.fetch = sessionAwareFetch({ loggedIn: true });
    const user = userEvent.setup();

    renderAt("/profile", (path) => paths.push(path));
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");
    await submitLogin(user);

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
  });

  it("ignores a saved login destination that leaves the site", async () => {
    const paths: string[] = [];
    globalThis.fetch = sessionAwareFetch({ loggedIn: true });

    render(
      <MemoryDataRouter
        initialEntries={[{ pathname: "/login", state: { from: { pathname: "//evil.example" } } }]}
      >
        <PathRecorder onPathChange={(path) => paths.push(path)} />
        <AppRoutes />
      </MemoryDataRouter>
    );

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
  });

  it("still sends a signed-in browser from login to home", async () => {
    const paths: string[] = [];
    globalThis.fetch = sessionAwareFetch({ loggedIn: true });

    renderAt("/login", (path) => paths.push(path));

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
  });

  // An invite or reset link opened in a signed-in browser keeps its token and opens its form (#643).
  it("opens an invite signup link in a signed-in browser", async () => {
    const paths: string[] = [];
    const sessionFetch = sessionAwareFetch({ loggedIn: true });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/auth/register"
        ? verifiedUserResponse("Pending Player")
        : sessionFetch(input, init)
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/signup#token=signed-in-invite", (path) => paths.push(path));

    await user.type(await screen.findByLabelText("Username"), "Pending1");
    await user.type(screen.getByLabelText("Password"), "correct horse battery staple");
    await user.type(screen.getByLabelText("Confirm password"), "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await confirmStep(user, "Create account");

    expect(await screen.findByText("Account created. You can now log in.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/register",
      expect.objectContaining({
        body: JSON.stringify({
          invite_token: "signed-in-invite",
          password: "correct horse battery staple",
          username: "Pending1"
        }),
        method: "POST"
      })
    );
    expect(paths).not.toContain("/home");
  });

  it("opens a password reset link in a signed-in browser", async () => {
    const paths: string[] = [];
    const sessionFetch = sessionAwareFetch({ loggedIn: true });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/auth/password-reset/confirm"
        ? jsonResponse({ message: "Password reset." })
        : sessionFetch(input, init)
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/reset-password#token=signed-in-reset", (path) => paths.push(path));

    expect(await screen.findByRole("heading", { name: "Set new password" })).toBeTruthy();
    await user.type(screen.getByLabelText("New password"), "Passw0rd!");
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    await confirmStep(user, "Reset password");

    expect(await screen.findByText("Password reset.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-reset/confirm",
      expect.objectContaining({
        body: JSON.stringify({ password: "Passw0rd!", token: "signed-in-reset" }),
        method: "POST"
      })
    );
    expect(paths).not.toContain("/home");
  });

  it("signs out when a signed-in page's data load gets a 401, and returns to that page after signing in", async () => {
    const paths: string[] = [];
    // The session was fine at startup and has ended since (expired, or a password changed elsewhere).
    let sessionEnded = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/auth/login" && method === "POST") {
        sessionEnded = false;
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return sessionEnded
          ? jsonResponse({ error: { code: "unauthenticated", message: "Authentication required." } }, { status: 401 })
          : profileResponse();
      }

      if (url.startsWith("/api/v1/seasons/notifications") && method === "GET") {
        return notificationsResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/profile", (path) => paths.push(path));

    // #589: one handler for every page; the top bar no longer shows the player signed in.
    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Your session ended. Sign in again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open user menu" })).toBeNull();
    expect(screen.queryByText("Please sign in to continue.")).toBeNull();

    await submitLogin(user);

    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/profile");
    });
  });

  it("keeps a 401 on the sign-in page a form error", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/auth/login" && init?.method === "POST") {
        return jsonResponse(
          { error: { code: "invalid_credentials", message: "Invalid email/username or password." } },
          { status: 401 }
        );
      }
      return jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login");
    await submitLogin(user);

    expect((await screen.findByRole("alert")).textContent).toContain("Invalid email/username or password.");
    expect(screen.getByRole("form", { name: "Log in" })).toBeTruthy();
    expect(screen.queryByText("Your session ended. Sign in again.")).toBeNull();
  });

  it("ends the session on a 401 whose body cannot be read", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return unreadableUnauthorizedResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;

    renderAt("/profile");

    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Your session ended. Sign in again.")).toBeTruthy();
  });

  it.each([
    ["a 401", () => jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })],
    ["a 401 whose body cannot be read", unreadableUnauthorizedResponse]
  ])(
    "keeps a new sign-in when %s comes late from a request of the ended session",
    async (_label, lateAnswer) => {
      // Both of the Home page's loads go out on a session that has ended; the answers come when the test says.
      let answerOldProfile: (response: Response) => void = () => undefined;
      let answerOldNotifications: (response: Response) => void = () => undefined;
      let profileCalls = 0;
      let notificationCalls = 0;
      let sessionEnded = false;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";

        if (url === "/api/v1/auth/me" && method === "GET") {
          return verifiedUserResponse();
        }

        if (url === "/api/v1/auth/login" && method === "POST") {
          sessionEnded = false;
          return verifiedUserResponse();
        }

        if (url === "/api/v1/profile/me" && method === "GET") {
          profileCalls += 1;
          if (profileCalls === 1) {
            return new Promise<Response>((resolve) => {
              answerOldProfile = resolve;
            });
          }
          return sessionEnded
            ? jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
            : profileResponse();
        }

        if (url.startsWith("/api/v1/seasons/notifications") && method === "GET") {
          notificationCalls += 1;
          if (notificationCalls === 1) {
            return new Promise<Response>((resolve) => {
              answerOldNotifications = resolve;
            });
          }
          return notificationsResponse();
        }

        throw new Error(`Unexpected request: ${method} ${url}`);
      }) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/home");
      await waitFor(() => {
        expect(notificationCalls).toBe(1);
      });

      // The first answer ends the session; the player signs in again and is back on Home.
      answerOldProfile(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));
      expect(await screen.findByText("Your session ended. Sign in again.")).toBeTruthy();
      await submitLogin(user);
      expect(await screen.findByRole("button", { name: "Open user menu" })).toBeTruthy();
      await waitFor(() => {
        expect(notificationCalls).toBe(2);
      });

      // The old request's late 401 belongs to the ended session, so the new one stays (#589 review).
      answerOldNotifications(lateAnswer());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
      expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();

      // A 401 from a request of the new session still ends it.
      sessionEnded = true;
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open user menu" })).toBeNull();
    }
  );
});

// A 401 whose JSON body the client cannot read.
function unreadableUnauthorizedResponse(): Response {
  return new Response("not json", { headers: { "Content-Type": "application/json" }, status: 401 });
}

function sessionAwareFetch({ loggedIn }: { loggedIn: boolean }): typeof fetch {
  let isLoggedIn = loggedIn;

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === "/api/v1/auth/me" && method === "GET") {
      return isLoggedIn
        ? verifiedUserResponse()
        : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
    }

    if (url === "/api/v1/auth/login" && method === "POST") {
      isLoggedIn = true;
      return verifiedUserResponse();
    }

    if (url === "/api/v1/auth/logout" && method === "POST") {
      isLoggedIn = false;
      return new Response(undefined, { status: 204 });
    }

    if (url === "/api/v1/profile/me" && method === "GET") {
      return profileResponse();
    }

    if (url.startsWith("/api/v1/seasons/notifications") && method === "GET") {
      return notificationsResponse();
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

async function submitLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Username or email"), "player@example.test");
  await user.type(screen.getByLabelText("Password"), "Passw0rd!");
  await user.click(screen.getByRole("button", { name: "Log in" }));
}

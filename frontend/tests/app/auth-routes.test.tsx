import { readFileSync } from "node:fs";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { browserCascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT, shownText } from "../cssCascade";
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

// A verified account other than verifiedUserResponse's.
function userResponse(id: string, username: string): Response {
  return jsonResponse({ user: { id, email: `${username}@example.test`, username, email_verified: true, global_roles: ["user"] } });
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

// Renders this history at its last entry and returns the browser's Back.
function renderHistory(entries: string[]): () => void {
  let back: () => void = () => undefined;
  function BackRecorder() {
    const navigate = useNavigate();
    useEffect(() => {
      back = () => void navigate(-1);
    }, [navigate]);
    return null;
  }
  render(
    <MemoryDataRouter initialEntries={entries}>
      <BackRecorder />
      <AppRoutes />
    </MemoryDataRouter>
  );
  return () => act(() => back());
}

// Answers the first /auth/me with this, and holds every later one until the test answers it.
function holdSessionChecks(first: (() => Response) | null, sessionFetch: typeof fetch) {
  const held: Array<(response: Response) => void> = [];
  let checks = 0;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "/api/v1/auth/me") {
      return sessionFetch(input, init);
    }
    checks += 1;
    return checks === 1 && first ? first() : new Promise<Response>((resolve) => held.push(resolve));
  }) as unknown as typeof fetch;
  return held;
}

// A held answer that lands after everything since, then lets its effects settle.
async function answerLate(answer: (response: Response) => void, response: Response) {
  await act(async () => {
    answer(response);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

function badGatewayResponse(): Response {
  return jsonResponse({ detail: "Bad Gateway" }, { status: 502 });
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

// A signed-out browser whose request to this path gets this answer.
function answerSignedOut(path: string, answer: () => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
    String(input) === `/api/v1${path}`
      ? answer()
      : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

// The server's refusal (backend/app/core/errors.py); a validation_error names each field in its details.
function refused(status: number, code: string, message: string, fields: string[] = []): Response {
  const details =
    code === "validation_error"
      ? fields.map((field) => ({ loc: ["body", field], msg: "Value error, refused.", type: "value_error" }))
      : undefined;
  return jsonResponse({ error: { code, message, request_id: "request-1", details } }, { status });
}

// The element whose whole text this is, across a bold name inside it.
function hasText(text: string) {
  return (_content: string, element: Element | null) => element?.tagName === "P" && element.textContent === text;
}

// The page that replaces a finished form: its heading has the focus, with no form, step or toast beside it (#752).
async function expectResultPage(name: string) {
  const heading = await screen.findByRole("heading", { level: 1, name });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(document.querySelector("form")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".psl-toast-notification")).toBeNull();
}

// A browser still signed in can't reach Log in, so the card offers the shell's own sign-out, which asks first (#752).
async function signOutFromResult(user: ReturnType<typeof userEvent.setup>, fetchMock: ReturnType<typeof vi.fn>) {
  expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  const dialog = await findStepDialog("Sign out");
  expect(within(dialog).getByText("Sign out?")).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/auth/logout", expect.anything());
  await confirmStep(user, "Sign out");
  expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
  expect(await screen.findByText("Signed out.")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith("/api/v1/auth/logout", expect.objectContaining({ method: "POST" }));
}

function expectToastTone(message: HTMLElement, tone: "info" | "success") {
  expect(message.closest(".psl-toast-notification")?.classList).toContain(`psl-toast-notification-${tone}`);
}

// Verify's one field, under the emailed link (#750).
const CODE_LABEL = "Or paste the code from that email";

// A refused field is marked, and described by its reason (#752).
function expectMarked(label: string, reason: string) {
  const field = screen.getByLabelText(label);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toBe(reason);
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
        // The page itself, not the session check before it.
        const section = document.querySelector(".psl-auth-card:not(.psl-auth-checking)")?.parentElement;
        expect(section?.className).toBe("psl-auth-page");
        return section as HTMLElement;
      });
      // The rules below follow the page up through the shell: .container, main, .psl-app.
      const main = page.parentElement?.parentElement;
      expect(page.parentElement?.className).toBe("container");
      expect(main?.className).toBe("psl-main");
      expect(main?.parentElement?.className).toBe("psl-app psl-app-sign-in");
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
      expect(browserCascadedValue(page, "flex")).toBe("1 0 auto");
      expect(browserCascadedValue(page, "justify-content")).toBe("center");
      expect(browserCascadedValue(page, "padding")).toBe("1.75rem 0");
      // Phones start at the top, as the mockup's do, 14px in from the sides: 12px of them the page frame's.
      expect(browserCascadedValue(page, "justify-content", [], PHONE_VIEWPORT)).toBe("flex-start");
      expect(browserCascadedValue(page, "padding", [], PHONE_VIEWPORT)).toBe("1.375rem 0.125rem");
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
    expect(screen.getByRole("link", { name: "Forgot your password?" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
    expect(screen.queryByRole("link", { name: /home/i })).toBeNull();
    expect(screen.queryByText("Progressive Sealed League")).toBeNull();
  });

  it("presents accessible login form states", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login");

    const form = await screen.findByRole("form", { name: "Log in" });
    const identifier = within(form).getByLabelText("Username or email");
    const password = within(form).getByLabelText("Password");

    expect(identifier.getAttribute("aria-describedby")).toBe("login-identifier-help");
    expect(screen.getByText("Use your PSL username or account email.")).toBeTruthy();

    await user.tab();
    expect(document.activeElement).toBe(identifier);
    await user.tab();
    expect(document.activeElement).toBe(password);
    // Beside the Password label to the eye, after the field for the keyboard: the name still leads to the password (#750).
    await user.tab();
    expect(document.activeElement).toBe(within(form).getByRole("link", { name: "Forgot your password?" }));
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

    await user.click(await screen.findByRole("link", { name: "Forgot your password?" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Reset password" })).toBeTruthy();
    });
    await user.type(screen.getByLabelText("Email"), "Player@Example.com");
    await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
    // Requesting a reset confirms first (#361); its result page replaces the form (#752).
    const requestDialog = await findStepDialog("Send reset instructions");
    expect(within(requestDialog).getByText("Send password reset instructions to Player@Example.com?")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await confirmStep(user, "Send reset instructions");

    await expectResultPage("Check your email");
    expect(
      screen.getByText(hasText("If an account uses Player@Example.com, reset instructions are on their way. The link works for 15 minutes."))
    ).toBeTruthy();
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
    await expectResultPage("Check your email");
    expect(leaveWarns()).toBe(false);
  });

  it("warns before leaving a typed new password until the reset succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ message: "Password reset." }))
      // A finished reset checks the session again (#752).
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));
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
    await expectResultPage("Password reset");
    expect(leaveWarns()).toBe(false);
  });

  it("submits reset tokens and scrubs the reset URL", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ message: "Password reset." }))
      // A finished reset checks the session again (#752).
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/reset-password#token=raw-reset-token", (path) => paths.push(path));

    expect(await screen.findByRole("heading", { name: "Set new password" })).toBeTruthy();
    expect(
      screen.getByText("Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.")
    ).toBeTruthy();
    const newPassword = screen.getByLabelText("New password") as HTMLInputElement;
    expect(newPassword.minLength).toBe(8);
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/reset-password");
    });
    await user.type(screen.getByLabelText("New password"), "Passw0rd!");
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    const resetDialog = await findStepDialog("Reset password");
    expect(within(resetDialog).getByText("Reset your password? You'll use the new password the next time you sign in.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await confirmStep(user, "Reset password");

    await expectResultPage("Password reset");
    expect(screen.getByText("Log in with your new password.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
    expect(fetchMock).toHaveBeenCalledWith(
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
    expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeTruthy();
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
      expect(screen.getByRole("heading", { name: "Verify your email" })).toBeTruthy();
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
      // The user menu's profile and unread count, loaded when it opens (#690).
      .mockResolvedValueOnce(profileResponse())
      .mockResolvedValueOnce(notificationsResponse());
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
    // The top bar's links are not in the user menu (#690).
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Notifications",
      "Settings",
      "Logout"
    ]);

    await user.click(screen.getByRole("menuitem", { name: "Notifications" }));
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/profile?tab=notifications");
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

    await expectResultPage("Account created");
    expect(screen.getByText(hasText("Your account Pending1 is ready. Log in to get started."))).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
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
    await expectResultPage("Account created");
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

    expect(screen.getByRole("alert").textContent).toBe("Fix the 2 marked fields.");
    expectMarked("Username", "Username must be 6 to 15 letters or numbers.");
    expectMarked("Confirm password", "Passwords must match.");
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).not.toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Username"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("scrubs verification token URLs after capturing the token", async () => {
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/verify-email#token=raw-verification-token", (path) => paths.push(path));

    expect(await screen.findByDisplayValue("raw-verification-token")).toBeTruthy();
    // The link's page says where the code in the field came from.
    expect(screen.getByText("Opening the link in your verification email fills this in.")).toBeTruthy();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/verify-email");
    });
  });

  it("verifies an email after a confirm step and says so on its own page", async () => {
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

    await user.type(await screen.findByLabelText(CODE_LABEL), "typed-verification-token");
    // Plain words: no "token" or "local email preview" (#686), and nothing about a link no one opened (#750).
    expect(screen.queryByText("Opening the link in your verification email fills this in.")).toBeNull();
    expect(screen.queryByText(/token|email preview/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Verify email" }));
    const dialog = await findStepDialog("Verify email");
    expect(within(dialog).getByText("Verify your email with this code?")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/auth/verify-email", expect.anything());
    await confirmStep(user, "Verify email");

    await expectResultPage("Email verified");
    expect(screen.getByText("Your email is verified. Log in to continue.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
  });

  it("names the signed-in account's email on Verify, and none a link's state hands it", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={[{ pathname: "/verify-email", state: { email: "someone@example.test" } }]}>
        <AppRoutes />
      </MemoryDataRouter>
    );

    expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeTruthy();
    expect(screen.queryByText(/someone@example\.test/)).toBeNull();
  });

  describe("refused sign-in forms (#752)", () => {
    const PASSWORD_RULE = "Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.";
    const USERNAME_RULE = '6 to 15 letters or numbers. It can\'t contain "admin" or "commissioner".';

    async function fillSignup(user: ReturnType<typeof userEvent.setup>, username = "Pending1") {
      await user.type(await screen.findByLabelText("Username"), username);
      await user.type(screen.getByLabelText("Password"), "correct horse battery staple");
      await user.type(screen.getByLabelText("Confirm password"), "correct horse battery staple");
      await user.click(screen.getByRole("button", { name: "Create account" }));
    }

    async function fillNewPassword(user: ReturnType<typeof userEvent.setup>, password = "Passw0rd!") {
      await user.type(await screen.findByLabelText("New password"), password);
      await user.click(screen.getByRole("button", { name: "Reset password" }));
    }

    it.each(["DataAdmin", "commissioner1"])("marks the reserved username %s before the confirm step", async (username) => {
      const fetchMock = answerSignedOut("/auth/register", verifiedUserResponse);
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      expect(await screen.findByText(USERNAME_RULE)).toBeTruthy();
      await fillSignup(user, username);

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("Username", 'Usernames can\'t contain "admin" or "commissioner".');
      expect(document.activeElement).toBe(screen.getByLabelText("Username"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Fixed, the next try clears the mark and asks to confirm.
      await user.clear(screen.getByLabelText("Username"));
      await user.type(screen.getByLabelText("Username"), "Pending1");
      await user.click(screen.getByRole("button", { name: "Create account" }));
      await findStepDialog("Create account");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByLabelText("Username").getAttribute("aria-invalid")).not.toBe("true");
    });

    it("closes the confirm step and marks each field the server refused", async () => {
      answerSignedOut("/auth/register", () => refused(422, "validation_error", "Request validation failed.", ["password", "username"]));
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await fillSignup(user);
      await confirmStep(user, "Create account");

      expect((await screen.findByRole("alert")).textContent).toBe("Fix the 2 marked fields.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectMarked("Username", USERNAME_RULE);
      expectMarked("Password", PASSWORD_RULE);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Username")));
      expect(screen.queryByText(/highlighted fields/)).toBeNull();
      // What was typed stays, to be fixed.
      expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("Pending1");
      expect(leaveWarns()).toBe(true);
    });

    it("puts a refused password's reason under the password on Sign up", async () => {
      const reason = "This password is too common. Choose one that's harder to guess.";
      answerSignedOut("/auth/register", () => refused(422, "password_policy_failed", reason));
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await fillSignup(user);
      await confirmStep(user, "Create account");

      expect((await screen.findByRole("alert")).textContent).toBe("Fix the marked field.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectMarked("Password", reason);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Password")));
    });

    it("puts a refused password's reason under the new password on Reset password", async () => {
      const reason = "Don't repeat one character 8 times in a row.";
      answerSignedOut("/auth/password-reset/confirm", () => refused(422, "password_policy_failed", reason));
      const user = userEvent.setup();
      renderAt("/reset-password#token=raw-reset-token");

      await fillNewPassword(user, "aaaaaaaa1");
      await confirmStep(user, "Reset password");

      expect((await screen.findByRole("alert")).textContent).toBe("Fix the marked field.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectMarked("New password", reason);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New password")));
    });

    it.each([
      ["", "Enter a new password."],
      ["short", PASSWORD_RULE]
    ])("marks the new password %j before the confirm step", async (password, reason) => {
      const fetchMock = answerSignedOut("/auth/password-reset/confirm", () => jsonResponse({ message: "Password reset." }));
      const user = userEvent.setup();
      renderAt("/reset-password#token=raw-reset-token");

      const field = await screen.findByLabelText("New password");
      if (password) {
        await user.type(field, password);
      }
      await user.click(screen.getByRole("button", { name: "Reset password" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("New password", reason);
      expect(document.activeElement).toBe(field);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // userEvent.paste cuts at a maxLength as a browser does, so a field with one would keep 128 and go on to confirm.
    it("marks a new password over the limit on Sign up instead of cutting it", async () => {
      const fetchMock = answerSignedOut("/auth/register", verifiedUserResponse);
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await user.type(await screen.findByLabelText("Username"), "Pending1");
      for (const label of ["Password", "Confirm password"]) {
        await user.click(screen.getByLabelText(label));
        await user.paste("x1".repeat(70));
        expect((screen.getByLabelText(label) as HTMLInputElement).value.length).toBe(140);
      }
      await user.click(screen.getByRole("button", { name: "Create account" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("Password", PASSWORD_RULE);
      expect(document.activeElement).toBe(screen.getByLabelText("Password"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("marks a new password over the limit on Reset password instead of cutting it", async () => {
      const fetchMock = answerSignedOut("/auth/password-reset/confirm", () => jsonResponse({ message: "Password reset." }));
      const user = userEvent.setup();
      renderAt("/reset-password#token=raw-reset-token");

      const field = (await screen.findByLabelText("New password")) as HTMLInputElement;
      await user.click(field);
      await user.paste("x1".repeat(70));
      expect(field.value.length).toBe(140);
      await user.click(screen.getByRole("button", { name: "Reset password" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("New password", PASSWORD_RULE);
      expect(document.activeElement).toBe(field);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // The server counts code points: an emoji outside the basic plane is one character, not its two UTF-16 units.
    describe.each([
      ["Sign up", "/signup#token=signup-invite-token", "/auth/register", "Create account", ["Password", "Confirm password"]],
      ["Reset password", "/reset-password#token=raw-reset-token", "/auth/password-reset/confirm", "Reset password", ["New password"]]
    ])("a password of emoji on %s", (_page, path, endpoint, confirm, labels) => {
      async function submitEmoji(count: number) {
        const password = "\u{1F9D9}".repeat(count);
        const fetchMock = answerSignedOut(endpoint, () => refused(429, "rate_limit_exceeded", "Too many requests."));
        const user = userEvent.setup();
        renderAt(path);
        await screen.findByLabelText(labels[0]);
        if (screen.queryByLabelText("Username")) {
          await user.type(screen.getByLabelText("Username"), "Pending1");
        }
        for (const label of labels) {
          await user.click(screen.getByLabelText(label));
          await user.paste(password);
        }
        await user.click(screen.getByRole("button", { name: confirm }));
        return { fetchMock, password, user };
      }

      it.each([7, 129])("marks %i of them", async (count) => {
        const { fetchMock } = await submitEmoji(count);

        expectMarked(labels[0], PASSWORD_RULE);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it.each([8, 128])("sends %i of them unchanged after the confirm step", async (count) => {
        const { fetchMock, password, user } = await submitEmoji(count);

        await confirmStep(user, confirm);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
        expect(JSON.parse(String(init.body)).password).toBe(password);
      });
    });

    it.each([
      ["", "Enter your email address."],
      ["data", "Enter a full email address, like name@example.com."],
      ["a@b", "Enter a full email address, like name@example.com."]
    ])("marks the reset email %j before the confirm step", async (email, reason) => {
      const fetchMock = answerSignedOut("/auth/password-reset/request", () => jsonResponse({ message: "Sent." }));
      const user = userEvent.setup();
      renderAt("/reset-password");

      const field = (await screen.findByLabelText("Email")) as HTMLInputElement;
      expect(field.maxLength).toBe(320);
      if (email) {
        await user.type(field, email);
      }
      await user.click(screen.getByRole("button", { name: "Send reset instructions" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("Email", reason);
      expect(document.activeElement).toBe(field);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("marks an email the server refused", async () => {
      answerSignedOut("/auth/password-reset/request", () => refused(422, "validation_error", "Request validation failed.", ["email"]));
      const user = userEvent.setup();
      renderAt("/reset-password");

      await user.type(await screen.findByLabelText("Email"), "data@example.com");
      await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
      await confirmStep(user, "Send reset instructions");

      expect((await screen.findByRole("alert")).textContent).toBe("Fix the marked field.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectMarked("Email", "Enter a full email address, like name@example.com.");
    });

    it.each([
      ["", "Enter the verification code from your email."],
      ["too-short-code", "That code isn't complete. Paste the whole code from your email."]
    ])("marks the verification code %j before the confirm step", async (code, reason) => {
      const fetchMock = answerSignedOut("/auth/verify-email", verifiedUserResponse);
      const user = userEvent.setup();
      renderAt("/verify-email");

      const field = (await screen.findByLabelText(CODE_LABEL)) as HTMLInputElement;
      expect(field.maxLength).toBe(512);
      if (code) {
        await user.type(field, code);
      }
      await user.click(screen.getByRole("button", { name: "Verify email" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked(CODE_LABEL, reason);
      expect(document.activeElement).toBe(field);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["invalid_or_expired_token", 400, "This code has expired or was already used."],
      ["validation_error", 422, "That code isn't complete. Paste the whole code from your email."]
    ])("marks a verification code the server refused with %s", async (code, status, reason) => {
      answerSignedOut("/auth/verify-email", () => refused(status, code, "Invalid or expired token.", ["token"]));
      const user = userEvent.setup();
      renderAt("/verify-email");

      await user.type(await screen.findByLabelText(CODE_LABEL), "typed-verification-token");
      await user.click(screen.getByRole("button", { name: "Verify email" }));
      await confirmStep(user, "Verify email");

      expect((await screen.findByRole("alert")).textContent).toBe("Fix the marked field.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectMarked(CODE_LABEL, reason);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(CODE_LABEL)));
    });

    it.each([
      ["invalid_or_expired_token", 400],
      ["validation_error", 422]
    ])("says the reset link expired on %s and offers a new one", async (code, status) => {
      const fetchMock = answerSignedOut("/auth/password-reset/confirm", () => refused(status, code, "Invalid or expired token.", ["token", "password"]));
      const user = userEvent.setup();
      renderAt("/reset-password#token=raw-reset-token");

      await fillNewPassword(user);
      await confirmStep(user, "Reset password");

      await expectResultPage("Link expired");
      expect(
        screen.getByText("This reset link has expired or was already used. Reset links work for 15 minutes.")
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Back to log in" }).getAttribute("href")).toBe("/login");
      expect(leaveWarns()).toBe(false);

      // A new link starts at Reset password without the used token.
      await user.click(screen.getByRole("link", { name: "Send a new link" }));
      expect(await screen.findByRole("heading", { name: "Reset password" })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByLabelText("Email"));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["invalid_or_expired_token", 400, ["token"]],
      ["validation_error", 422, ["invite_token", "username"]]
    ])("says the invite expired on %s", async (code, status, fields) => {
      answerSignedOut("/auth/register", () => refused(status, code, "Invalid or expired token.", fields));
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await fillSignup(user);
      await confirmStep(user, "Create account");

      await expectResultPage("Invite expired");
      expect(
        screen.getByText(
          "This invite link has expired or was already used. Invites work for 7 days. Ask the person who invited you to send a new one."
        )
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Back to log in" }).getAttribute("href")).toBe("/login");
      expect(leaveWarns()).toBe(false);
    });

    it("goes back to the reset form to send the instructions again", async () => {
      answerSignedOut("/auth/password-reset/request", () => jsonResponse({ message: "Sent." }, { status: 202 }));
      const user = userEvent.setup();
      renderAt("/reset-password");

      await user.type(await screen.findByLabelText("Email"), "data@example.com");
      await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
      await confirmStep(user, "Send reset instructions");
      await expectResultPage("Check your email");
      expect(screen.getByRole("link", { name: "Back to log in" }).getAttribute("href")).toBe("/login");

      await user.click(screen.getByRole("link", { name: "Send it again" }));
      const email = (await screen.findByLabelText("Email")) as HTMLInputElement;
      expect(email.value).toBe("data@example.com");
      expect(document.activeElement).toBe(email);
      await user.click(screen.getByRole("button", { name: "Send reset instructions" }));
      await confirmStep(user, "Send reset instructions");
      await expectResultPage("Check your email");
    });

    it.each([
      ["rate_limit_exceeded", 429, "Too many requests. Please try again later."],
      ["registration_failed", 400, "Unable to register with those credentials."]
    ])("keeps %s in the confirm step and marks nothing", async (code, status, message) => {
      answerSignedOut("/auth/register", () => refused(status, code, message));
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await fillSignup(user);
      await confirmStep(user, "Create account");

      const dialog = await findStepDialog("Create account");
      expect((await within(dialog).findByRole("alert")).textContent).toBe(message);
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    });

    it("says a Log in password is over the limit instead of cutting it into a wrong one", async () => {
      const fetchMock = answerSignedOut("/auth/login", () => refused(401, "invalid_credentials", "Invalid email/username or password."));
      const user = userEvent.setup();
      renderAt("/login");

      const password = (await screen.findByLabelText("Password")) as HTMLInputElement;
      expect((screen.getByLabelText("Username or email") as HTMLInputElement).maxLength).toBe(320);
      await user.type(screen.getByLabelText("Username or email"), "data");
      await user.click(password);
      await user.paste("x".repeat(129));
      expect(password.value.length).toBe(129);
      await user.click(screen.getByRole("button", { name: "Log in" }));

      expect(screen.getByRole("alert").textContent).toBe("Fix the marked field.");
      expectMarked("Password", "PSL passwords have 128 characters at most, and this one is longer.");
      expect(document.activeElement).toBe(password);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // At the limit it is sent, and a wrong password reads as today.
      await user.clear(password);
      await user.click(password);
      await user.paste("x".repeat(128));
      await user.click(screen.getByRole("button", { name: "Log in" }));
      expect((await screen.findByText("Invalid email/username or password.")).getAttribute("role")).toBe("alert");
      expect(password.getAttribute("aria-describedby")).toBe("login-error");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("draws the result card, the marked field and the alert as the sign-in mockup does", () => {
      const card = cssRule(".psl-auth-card");
      expect(card).toContain("max-width: 26.25rem;");
      expect(card).toContain("gap: 0.75rem;");
      expect(card).toContain("padding: 1.375rem 1.5rem 1.25rem;");
      expect(card).toContain("border-radius: 16px;");
      expect(cssRule(".psl-auth-card h1")).toContain("font-size: 1.5rem;");
      expect(cssRule(".psl-auth-result-icon")).toContain("width: 3rem;");
      // Frame 5's cards, with their buttons in the middle: "Couldn't load your session" stays on one line (#753).
      expect(cssRule(".psl-auth-card:has(> .psl-auth-actions) :is(h1, h2)")).toBe("  font-size: 1.25rem;");
      expect(cssRule(".psl-auth-card:has(> .psl-auth-actions)")).toBe("  padding: 1.25rem 1.125rem 1.125rem;\n  box-shadow: none;");
      expect(cssRule(".button.psl-button-wide")).toContain("min-block-size: 2.625rem;");
      expect(cssRule(".psl-auth-card .input.is-refused")).toContain("border-color: var(--psl-dot-bad);");
      expect(cssRule(".psl-auth-card .psl-field-reason")).toBe("  color: var(--psl-field-reason-text);");
      expect(cssRule(".psl-match-inline.psl-auth-alert")).toContain("padding: 0.5625rem 0.75rem;");
    });
  });

  describe("one layout for the sign-in pages (#750)", () => {
    const signedOut = () => jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
    const follows = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

    // The page's card, once the session check has answered this.
    async function openCard(path: string, title: string, me: () => Response = signedOut): Promise<HTMLElement> {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/v1/auth/me" ? me() : jsonResponse({ error: { code: "not_found" } }, { status: 404 })
      ) as unknown as typeof fetch;
      renderAt(path);
      return (await screen.findByRole("heading", { name: title })).closest<HTMLElement>(".psl-auth-card")!;
    }

    it.each([
      ["Log in", "/login", signedOut, "5.25rem"],
      ["Sign up", "/signup#token=signup-invite-token", signedOut, "3.5rem"],
      ["Sign up", "/signup", signedOut, "3.5rem"],
      ["Reset password", "/reset-password", signedOut, "3.5rem"],
      ["Set new password", "/reset-password#token=raw-reset-token", signedOut, "3.5rem"],
      ["Verify your email", "/verify-email", signedOut, "3.5rem"],
      ["Verify your email", "/verification-required", unverifiedUserResponse, "3.5rem"]
    ])("draws %s at %s as the crest above one centered card", async (title, path, me, crestWidth) => {
      const card = await openCard(path, title, me);

      expect(card.parentElement?.className).toBe("psl-auth-page");
      expect(browserCascadedValue(card, "width")).toBe("100%");
      expect(browserCascadedValue(card, "max-width")).toBe("26.25rem");
      expect(browserCascadedValue(card, "margin")).toBe("0 auto");
      const crest = card.previousElementSibling!;
      expect([crest.tagName, crest.getAttribute("alt")]).toEqual(["IMG", "PSL league symbol"]);
      expect(browserCascadedValue(crest, "width")).toBe(crestWidth);
      expect(browserCascadedValue(crest, "width", [], PHONE_VIEWPORT)).toBe("3.5rem");
      expect(document.querySelector(".psl-app-sign-in")).not.toBeNull();
      expect(headingProblems()).toEqual([]);
    });

    it("asks for a forgotten password beside the Password label and says how sign-up works", async () => {
      const card = await openCard("/login", "Log in");

      const password = within(card).getByLabelText("Password");
      const forgot = within(card).getByRole("link", { name: "Forgot your password?" });
      expect(forgot.getAttribute("href")).toBe("/reset-password");
      expect(forgot.closest(".field")).toBe(password.closest(".field"));
      expect(browserCascadedValue(forgot, "grid-area")).toBe("1 / 2");
      expect(follows(password, forgot)).toBe(true);
      expect(within(card).queryByRole("link", { name: "Reset password" })).toBeNull();

      const newHere = card.lastElementChild!;
      expect(shownText(newHere, DESKTOP_VIEWPORT)).toBe(
        "New to PSL? Sign-up is by invite. Open the link in your invite email."
      );
      // The phone frame leaves out the invite email, the line above and the first field's help, which still describes it.
      expect(shownText(newHere, PHONE_VIEWPORT)).toBe("New to PSL? Sign-up is by invite.");
      const help = document.getElementById("login-identifier-help")!;
      for (const element of [help, card.querySelector("hr")!]) {
        expect(browserCascadedValue(element, "display", [], PHONE_VIEWPORT)).toBe("none");
        expect(browserCascadedValue(element, "display")).not.toBe("none");
      }
      expect(within(card).getByLabelText("Username or email").getAttribute("aria-describedby")).toBe(help.id);
    });

    it("says a refused sign-in in the alert at the top of the card", async () => {
      answerSignedOut("/auth/login", () => refused(429, "rate_limit_exceeded", "Too many requests. Please try again later."));
      const user = userEvent.setup();
      renderAt("/login");

      const identifier = await screen.findByLabelText("Username or email");
      await user.type(identifier, "data");
      await user.type(screen.getByLabelText("Password"), "wrong-password");
      await user.click(screen.getByRole("button", { name: "Log in" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("Too many requests. Please try again later.");
      expect(alert.className).toBe("psl-match-inline is-error psl-auth-alert");
      expect(alert.nextElementSibling).toBe(identifier.closest(".field"));
      expect(follows(screen.getByRole("heading", { name: "Log in" }), alert)).toBe(true);
    });

    it("welcomes an invited player to Sign up and points a player with an account to Log in", async () => {
      const card = await openCard("/signup#token=signup-invite-token", "Sign up");

      expect(within(card).getByText("You're invited to PSL. Choose your username and password.")).toBeTruthy();
      expect(within(card).queryByText(/Become a legend/)).toBeNull();
      expect(card.lastElementChild?.textContent).toBe("Already have an account? Log in");
      expect(within(card).getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
    });

    it("says how invites arrive on Sign up without one", async () => {
      const card = await openCard("/signup", "Sign up");

      expect(within(card).getByText("PSL beta signup is invite-only.")).toBeTruthy();
      const how = within(card).getByText(
        "A league commissioner or admin sends invites by email. Open the sign-up link in that email to create your account."
      );
      // The mockup's one paragraph that isn't centered.
      expect(browserCascadedValue(how, "text-align")).toBe("start");
      const back = within(card).getByRole("link", { name: "Back to log in" });
      expect(back.textContent).toBe("‹ Back to log in");
      expect(back.className).toBe("button psl-button-wide");
    });

    it.each([
      ["Reset password", "/reset-password", "Email", "name@example.com"],
      ["Set new password", "/reset-password#token=raw-reset-token", "New password", "New password"]
    ])("draws %s without an eyebrow, with the one way back", async (title, path, label, placeholder) => {
      const card = await openCard(path, title);

      expect(screen.queryByText("Account recovery")).toBeNull();
      expect(within(card).getByLabelText(label).getAttribute("placeholder")).toBe(placeholder);
      expect(card.lastElementChild?.textContent).toBe("‹ Back to log in");
      expect(within(card).getByRole("link", { name: "Back to log in" }).getAttribute("href")).toBe("/login");
    });

    it.each([
      [
        "signed in",
        "/verification-required",
        unverifiedUserResponse,
        "Check your email at pending@example.test for the PSL verification message, then open its link.",
        "Wrong account? Sign out"
      ],
      [
        "signed out",
        "/verify-email",
        signedOut,
        "Check your email for the PSL verification message, then open its link.",
        "‹ Back to log in"
      ]
    ])("puts the emailed link before the code on Verify, %s", async (_who, path, me, message, lastLine) => {
      const card = await openCard(path, "Verify your email", me);

      const lead = within(card).getByText(hasText(message));
      const code = within(card).getByLabelText(CODE_LABEL);
      expect(code.getAttribute("placeholder")).toBe("Verification code");
      expect(follows(lead, card.querySelector("hr")!)).toBe(true);
      expect(follows(card.querySelector("hr")!, code)).toBe(true);
      // The link is the way in, so the code's button isn't the primary one.
      expect(within(card).getByRole("button", { name: "Verify email" }).className).toBe("button psl-button-wide");
      expect(card.lastElementChild?.textContent).toBe(lastLine);
      // Sign out stays beside its question, not at the card's right edge like the Match page's links.
      const signOut = within(card).queryByRole("button", { name: "Sign out" });
      expect(signOut && browserCascadedValue(signOut, "margin-left")).toBe(signOut && "0");
      expect(screen.queryByText("Email verification")).toBeNull();
    });

    it("offers Back and Go to Home on Page not found", async () => {
      const paths: string[] = [];
      globalThis.fetch = sessionAwareFetch({ loggedIn: true });
      const user = userEvent.setup();
      renderAt("/missing", (path) => paths.push(path));

      const card = (await screen.findByRole("heading", { level: 1, name: "Page not found" })).closest<HTMLElement>(".psl-auth-card")!;
      // Frame 5 draws this page's crest inside its card, unlike the sign-in pages'.
      const crest = within(card).getByRole("img", { name: "PSL league symbol" });
      expect(card.firstElementChild).toBe(crest);
      expect(crest.nextElementSibling?.textContent).toBe("404");
      expect(document.querySelectorAll(".psl-auth-crest")).toHaveLength(1);
      expect(
        within(card).getByText("That page doesn't exist or has moved. Check the address, or head back.")
      ).toBeTruthy();
      expect(screen.queryByText("Requested page does not exist.")).toBeNull();
      expect(within(card).getByRole("button", { name: "Back" }).textContent).toBe("‹ Back");
      await user.click(within(card).getByRole("link", { name: "Go to Home" }));
      await waitFor(() => expect(paths.at(-1)).toBe("/home"));
    });

    // Frame 2 draws the check on the sign-in pages under the crest; frame 5, elsewhere, without one.
    it.each([
      ["/login", true],
      ["/vault", false],
      ["/missing", false]
    ])("draws the session check at %s in the card", async (path, hasCrest) => {
      globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
      renderAt(path);

      const check = await screen.findByText("Checking your PSL session...");
      expect(check.getAttribute("role")).toBe("status");
      expect(check.classList).toContain("psl-auth-card");
      expect(check.querySelector(".psl-auth-spinner")?.getAttribute("aria-hidden")).toBe("true");
      expect(document.querySelector(".psl-auth-crest") !== null).toBe(hasCrest);
      expect(browserCascadedValue(check, "padding")).toBe(hasCrest ? "1.625rem 1.5rem" : "1.25rem 1.125rem 1.125rem");
    });

    it("sizes the card's text, fields and buttons as the mockup does", async () => {
      const card = await openCard("/login", "Log in");
      const password = within(card).getByLabelText("Password");
      const looks: [string, Element, Record<string, string>][] = [
        ["title", within(card).getByRole("heading", { name: "Log in" }), { "font-size": "1.5rem", "font-weight": "700", "letter-spacing": "0.04em" }],
        ["slogan", card.querySelector(".psl-auth-sub")!, { "font-size": "1.0625rem", "line-height": "1.35", margin: "-0.25rem 0 0.125rem" }],
        ["field", password.closest(".field")!, { gap: "0.3125rem 0", margin: "0" }],
        ["label", card.querySelector("label")!, { "font-size": "0.84375rem", "font-weight": "600", margin: "0" }],
        ["input", password, { "border-radius": "8px", "font-size": "0.90625rem", "min-block-size": "2.5rem", "padding-inline": "0.75rem" }],
        ["help", document.getElementById("login-identifier-help")!, { "font-size": "0.78125rem", "line-height": "1.4", margin: "0", "text-wrap": "wrap" }],
        // Its 24px to tap mustn't make the label's 18px line any taller.
        ["forgot", within(card).getByRole("link", { name: "Forgot your password?" }), { color: "var(--accent-gold-hover)", "font-size": "0.8125rem", "margin-bottom": "-0.375rem" }],
        ["button", within(card).getByRole("button", { name: "Log in" }), { "font-size": "0.875rem", "min-block-size": "2.625rem", width: "100%" }],
        ["last line", card.querySelector(".psl-auth-alt")!, { "font-size": "0.84375rem", "text-align": "center" }]
      ];
      for (const [name, element, look] of looks) {
        for (const [property, value] of Object.entries(look)) {
          expect(browserCascadedValue(element, property), `${name} ${property}`).toBe(value);
        }
      }
      // The keyboard lights a field gold, as the mockup's .ac-in.focus, not the shared fields' blue.
      expect(browserCascadedValue(password, "border-color", [":focus"])).toBe("var(--accent-gold)");
      // The old sign-in styles went with the old layout.
      expect(appStyles).not.toMatch(/\.(arcane-|login-|psl-login-|psl-auth-brand|psl-form-actions)/);
    });

    it("sizes Page not found as the mockup's frame 5", async () => {
      const card = await openCard("/missing", "Page not found", verifiedUserResponse);

      expect(browserCascadedValue(card, "max-width")).toBe("28.75rem");
      expect(browserCascadedValue(card, "padding", [], PHONE_VIEWPORT)).toBe("1.625rem 1.625rem 1.375rem");
      // As wide as a phone's page frame allows, 12px from its sides.
      expect(browserCascadedValue(card.parentElement!, "padding", [], PHONE_VIEWPORT)).toBe("1.875rem 0 2.5rem");
      const crest = within(card).getByRole("img", { name: "PSL league symbol" });
      expect(browserCascadedValue(crest, "width")).toBe("3.5rem");
      expect(browserCascadedValue(crest, "align-self")).toBe("center");
      // Only the sign-in pages have the mockup's sign-in background.
      expect(document.querySelector(".psl-app-sign-in")).toBeNull();
      expect(browserCascadedValue(within(card).getByRole("heading"), "font-size")).toBe("1.625rem");
      expect(browserCascadedValue(within(card).getByText(/^That page/), "font-size")).toBe("0.90625rem");
      expect(browserCascadedValue(within(card).getByText("404"), "color")).toBe("var(--accent-gold)");
      for (const button of [within(card).getByRole("button", { name: "Back" }), within(card).getByRole("link", { name: "Go to Home" })]) {
        expect(browserCascadedValue(button, "min-block-size")).toBe("2.5rem");
        expect(browserCascadedValue(button, "padding")).toBe("0 1rem");
        expect(browserCascadedValue(button, "font-size")).toBe("0.8125rem");
      }
    });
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

    await expectResultPage("Account created");
    expect(
      screen.getByText(
        hasText("Your account Pending1 is ready. You're still signed in as planeswalker. Sign out to log in as Pending1.")
      )
    ).toBeTruthy();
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
    await signOutFromResult(user, fetchMock);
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

    await expectResultPage("Password reset");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-reset/confirm",
      expect.objectContaining({
        body: JSON.stringify({ password: "Passw0rd!", token: "signed-in-reset" }),
        method: "POST"
      })
    );
    // The reset was another account's, so this browser's session goes on (#752).
    expect(
      screen.getByText(hasText("You're still signed in as planeswalker. Sign out to log in with your new password."))
    ).toBeTruthy();
    await signOutFromResult(user, fetchMock);
    expect(paths).not.toContain("/home");
  });

  describe("after a finished sign-in form (#752)", () => {
    async function signUp(user: ReturnType<typeof userEvent.setup>) {
      await user.type(await screen.findByLabelText("Username"), "Pending1");
      await user.type(screen.getByLabelText("Password"), "correct horse battery staple");
      await user.type(screen.getByLabelText("Confirm password"), "correct horse battery staple");
      await user.click(screen.getByRole("button", { name: "Create account" }));
      await confirmStep(user, "Create account");
      await expectResultPage("Account created");
    }

    async function resetPassword(user: ReturnType<typeof userEvent.setup>) {
      await user.type(await screen.findByLabelText("New password"), "Passw0rd!");
      await user.click(screen.getByRole("button", { name: "Reset password" }));
      await confirmStep(user, "Reset password");
      await expectResultPage("Password reset");
    }

    async function verifyCode(user: ReturnType<typeof userEvent.setup>) {
      await user.type(await screen.findByLabelText(CODE_LABEL), "typed-verification-token");
      await user.click(screen.getByRole("button", { name: "Verify email" }));
      await confirmStep(user, "Verify email");
    }

    // Signed in as "planeswalker" until the reset; then the session check answers this.
    function answerReset(afterReset: () => Response) {
      const sessionFetch = sessionAwareFetch({ loggedIn: true });
      let isReset = false;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/v1/auth/password-reset/confirm") {
          isReset = true;
          return jsonResponse({ message: "Password reset." });
        }
        return isReset && String(input) === "/api/v1/auth/me" ? afterReset() : sessionFetch(input, init);
      }) as unknown as typeof fetch;
    }

    it.each([
      [
        "its own session was ended",
        () => jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
      ],
      [
        "the session check fails",
        () => {
          throw new TypeError("Failed to fetch");
        }
      ]
    ])("stays on Password reset when %s, and Log in opens the form", async (_case, afterReset) => {
      const paths: string[] = [];
      answerReset(afterReset);
      const user = userEvent.setup();
      renderAt("/reset-password#token=raw-reset-token", (path) => paths.push(path));
      expect(await screen.findByRole("navigation", { name: "main navigation" })).toBeTruthy();

      await resetPassword(user);

      expect(paths.at(-1)).toBe("/reset-password");
      expect(screen.getByText("Log in with your new password.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
      await user.click(screen.getByRole("link", { name: "Log in" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(paths).not.toContain("/home");
    });

    it.each([
      ["pending_player", unverifiedUserResponse, "You're still signed in as pending_player."],
      [
        "no one it can name",
        () => jsonResponse({ error: { code: "email_verification_required", message: "Verify." } }, { status: 403 }),
        "You're still signed in to another account."
      ]
    ])("offers Sign out to an unverified session with %s", async (_who, me, stillSignedIn) => {
      let isSignedIn = true;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/auth/register") {
          return verifiedUserResponse("Pending Player");
        }
        if (url === "/api/v1/auth/logout") {
          isSignedIn = false;
          return new Response(undefined, { status: 204 });
        }
        return isSignedIn ? me() : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt("/signup#token=signup-invite-token");

      await signUp(user);

      expect(
        screen.getByText(hasText(`Your account Pending1 is ready. ${stillSignedIn} Sign out to log in as Pending1.`))
      ).toBeTruthy();
      await signOutFromResult(user, fetchMock);
    });

    it.each([
      ["unverified", unverifiedUserResponse, "pending_player"],
      ["verified", () => userResponse("user-9", "other_player"), "other_player"]
    ])("offers Sign out when another account's email is verified in a browser signed in as %s", async (_kind, me, username) => {
      let isSignedIn = true;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/v1/auth/verify-email") {
          return verifiedUserResponse();
        }
        if (url === "/api/v1/auth/logout") {
          isSignedIn = false;
          return new Response(undefined, { status: 204 });
        }
        if (url === "/api/v1/auth/me") {
          return isSignedIn ? me() : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
        }
        return sessionAwareFetch({ loggedIn: true })(input, init);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt("/verify-email");

      await verifyCode(user);

      await expectResultPage("Email verified");
      expect(
        screen.getByText(
          hasText(`Your email is verified. You're still signed in as ${username}. Sign out to log in.`)
        )
      ).toBeTruthy();
      await signOutFromResult(user, fetchMock);
    });

    it("goes Home when the signed-in account's own email is verified", async () => {
      const paths: string[] = [];
      const sessionFetch = sessionAwareFetch({ loggedIn: true });
      let isVerified = false;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/v1/auth/verify-email") {
          isVerified = true;
          return verifiedUserResponse();
        }
        return url === "/api/v1/auth/me" && !isVerified ? unverifiedUserResponse() : sessionFetch(input, init);
      }) as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt("/verify-email", (path) => paths.push(path));

      await verifyCode(user);

      expectToastTone(await screen.findByText("Email verified."), "success");
      expect(paths.at(-1)).toBe("/home");
    });

    it.each([
      ["Account created", "/signup#token=signup-invite-token", signUp],
      ["Password reset", "/reset-password#token=raw-reset-token", resetPassword],
      ["Email verified", "/verify-email", verifyCode]
    ])("signed out, Log in on %s opens the form", async (title, path, finishForm) => {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/v1/auth/me"
          ? jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
          : String(input).startsWith("/api/v1/auth/password-reset")
            ? jsonResponse({ message: "Password reset." })
            : verifiedUserResponse()
      ) as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt(path);

      await finishForm(user);
      await expectResultPage(title);
      expect(document.body.textContent).not.toContain("still signed in");
      expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
      await user.click(screen.getByRole("link", { name: "Log in" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    });
  });

  describe("session screens (#753)", () => {
    it.each([
      ["the Log in page", "/login"],
      ["a guarded page", "/vault"],
      ["an unknown address", "/missing"]
    ])("lets a disabled account's browser log in as someone else from %s", async (_place, path) => {
      const paths: string[] = [];
      const sessionFetch = sessionAwareFetch({ loggedIn: false });
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/v1/auth/me"
          ? refused(403, "account_disabled", "This account cannot access PSL.")
          : sessionFetch(input, init)
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();
      render(
        // Log in can hold the page a signed-out visitor came from; it was the disabled player's.
        <MemoryDataRouter
          initialEntries={[{ pathname: path, state: path === "/login" ? { from: { pathname: "/vault" } } : null }]}
        >
          <PathRecorder onPathChange={(nextPath) => paths.push(nextPath)} />
          <AppRoutes />
        </MemoryDataRouter>
      );

      await expectResultPage("Can't sign in");
      expect(screen.getByText("This account cannot access PSL.")).toBeTruthy();
      expect(document.querySelector(".psl-auth-result-icon.is-warn .lucide-lock")).not.toBeNull();
      expect(headingProblems()).toEqual([]);
      expect(paths).toEqual([path]);

      // The server has already ended the session, so this asks it nothing and says nothing.
      const requestCount = fetchMock.mock.calls.length;
      await user.click(screen.getByRole("button", { name: "Log in as someone else" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(paths.at(-1)).toBe("/login");
      expect(fetchMock).toHaveBeenCalledTimes(requestCount);
      expect(document.querySelector(".psl-toast-notification")).toBeNull();

      await submitLogin(user);
      expect(await screen.findByText("Signed in as planeswalker.")).toBeTruthy();
      await waitFor(() => expect(paths.at(-1)).toBe("/home"));
      expect(paths.slice(1)).not.toContain(path === "/login" ? "/vault" : path);
    });

    it.each([
      ["a guarded page", "/profile", "planeswalker"],
      ["an unknown address", "/missing", "Page not found"]
    ])("says why a session failed to load on %s, and tries again", async (_place, path, recovered) => {
      const sessionFetch = sessionAwareFetch({ loggedIn: true });
      const answers = [() => Promise.resolve(jsonResponse({ detail: "Bad Gateway" }, { status: 502 }))];
      let answerRetry: (response: Response) => void = () => undefined;
      answers.push(() => new Promise<Response>((resolve) => (answerRetry = resolve)));
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/v1/auth/me" ? answers.shift()!() : sessionFetch(input, init)
      ) as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt(path);

      await expectResultPage("Couldn't load your session");
      expect(screen.getByText("We could not load your session. Please try again.")).toBeTruthy();
      expect(screen.queryByText("This page is unavailable.")).toBeNull();
      // Frame 5 draws this card without an icon (#750).
      expect(document.querySelector(".psl-auth-result-icon")).toBeNull();
      expect(headingProblems()).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(screen.getByRole("button", { name: "Trying again" })).toHaveProperty("disabled", true);
      answerRetry(verifiedUserResponse());
      expect(await screen.findByRole("heading", { name: recovered })).toBeTruthy();
      expect(screen.queryByText("We could not load your session. Please try again.")).toBeNull();
    });

    // Each address has its own card, but one session: only the latest check's answer counts (#753 review).
    it("keeps the session a newer Try again loaded when an older one fails late", async () => {
      const held = holdSessionChecks(badGatewayResponse, sessionAwareFetch({ loggedIn: true }));
      const user = userEvent.setup();
      const goBack = renderHistory(["/profile", "/missing"]);

      await expectResultPage("Couldn't load your session");
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(held).toHaveLength(1));

      goBack();
      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(retry).toHaveProperty("disabled", false);
      await user.click(retry);
      await waitFor(() => expect(held).toHaveLength(2));
      held[1]!(verifiedUserResponse());
      expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();

      await answerLate(held[0]!, badGatewayResponse());
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
      expect(screen.queryByText("We could not load your session. Please try again.")).toBeNull();
    });

    it("keeps a sign-in made while a Try again waits", async () => {
      const held = holdSessionChecks(badGatewayResponse, sessionAwareFetch({ loggedIn: false }));
      const user = userEvent.setup();
      const goBack = renderHistory(["/login", "/missing"]);

      await expectResultPage("Couldn't load your session");
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(held).toHaveLength(1));

      goBack();
      await submitLogin(user);
      expect(await screen.findByRole("button", { name: "Open user menu" })).toBeTruthy();

      await answerLate(held[0]!, badGatewayResponse());
      expect(screen.queryByText("We could not load your session. Please try again.")).toBeNull();
      expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
    });

    // A reset link opens before the first session check answers; that check is older than the reset's own.
    it("keeps the session a password reset found when the first session check answers late", async () => {
      const sessionFetch = sessionAwareFetch({ loggedIn: false });
      const held = holdSessionChecks(null, (input, init) =>
        String(input) === "/api/v1/auth/password-reset/confirm"
          ? Promise.resolve(jsonResponse({ message: "Password reset." }))
          : sessionFetch(input, init)
      );
      const user = userEvent.setup();
      renderAt("/reset-password#token=late-check");

      await user.type(await screen.findByLabelText("New password"), "Passw0rd!");
      await user.click(screen.getByRole("button", { name: "Reset password" }));
      await confirmStep(user, "Reset password");
      await waitFor(() => expect(held).toHaveLength(2));
      held[1]!(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));
      await expectResultPage("Password reset");
      expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();

      await answerLate(held[0]!, verifiedUserResponse());
      expect(document.body.textContent).not.toContain("still signed in");
      expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();
    });

    it.each([
      ["unverified", "/verification-required", unverifiedUserResponse],
      ["verified", "/verify-email", verifiedUserResponse]
    ])("offers Sign out on Verify to an account signed in and %s", async (_kind, path, me) => {
      let isSignedIn = true;
      const sessionFetch = sessionAwareFetch({ loggedIn: true });
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/v1/auth/logout") {
          isSignedIn = false;
          return new Response(undefined, { status: 204 });
        }
        if (url === "/api/v1/auth/me") {
          return isSignedIn ? me() : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
        }
        return sessionFetch(input, init);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt(path);

      const line = (await screen.findByRole("button", { name: "Sign out" })).parentElement;
      expect(line?.textContent).toBe("Wrong account? Sign out");
      // Log in would send this session straight back here.
      expect(screen.queryByRole("link", { name: /log ?in/i })).toBeNull();
      await signOutFromResult(user, fetchMock);
    });

    // A tab not verified yet still knows who it is signed in as, so its Sign out never ends another tab's player, and a
    // return that finds nobody signed in shows Verify as for a signed-out browser (#941).
    describe("a return to Verify your email (#941)", () => {
      const otherUnverifiedUserResponse = () =>
        jsonResponse({
          user: { id: "user-3", email: "other@example.test", username: "other_player", email_verified: false, global_roles: [] }
        });
      const sessionEndedResponse = () => jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
      const serverErrorResponse = () =>
        jsonResponse({ error: { code: "internal_error", message: "Server error." } }, { status: 500 });

      async function returnToTheTab() {
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
          document.dispatchEvent(new Event("visibilitychange"));
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      }

      // Unverified pending_player with Sign out open. tab.signedIn answers each session check as it is sent; with
      // tab.hold set, that answer waits for tab.answerHeld.
      async function openSignOutOnAnUnverifiedTab() {
        const held: Array<() => void> = [];
        const tab = {
          answerHeld: () =>
            act(async () => {
              held.shift()?.();
              await new Promise((resolve) => setTimeout(resolve, 50));
            }),
          hold: false,
          signedIn: unverifiedUserResponse as () => Response
        };
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/v1/auth/logout") {
            return new Response(undefined, { status: 204 });
          }
          if (url === "/api/v1/auth/me") {
            const answer = tab.signedIn();
            return tab.hold ? new Promise<Response>((resolve) => held.push(() => resolve(answer))) : answer;
          }
          return sessionAwareFetch({ loggedIn: true })(input, init);
        });
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => String(url) === path).length;
        const user = userEvent.setup();
        renderAt("/verification-required");
        await user.click(await screen.findByRole("button", { name: "Sign out" }));
        return {
          logoutCalls: () => calls("/api/v1/auth/logout"),
          sessionChecks: () => calls("/api/v1/auth/me"),
          step: await findStepDialog("Sign out"),
          tab,
          user
        };
      }

      function expectSignedOutVerify() {
        expect(screen.getByRole("link", { name: "Back to log in" })).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByText("pending@example.test")).toBeNull();
        expect(screen.queryByText("Wrong account?")).toBeNull();
      }

      it("closes the step and never signs out the player another tab signed in", async () => {
        const { logoutCalls, tab } = await openSignOutOnAnUnverifiedTab();
        tab.signedIn = otherUnverifiedUserResponse;
        await returnToTheTab();

        expect(await screen.findByText("Signed in as other_player in another tab.")).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(await screen.findByText("other@example.test")).toBeTruthy();
        expect(logoutCalls()).toBe(0);
      });

      it("still signs out the same player once", async () => {
        const { logoutCalls, user } = await openSignOutOnAnUnverifiedTab();
        await returnToTheTab();

        await confirmStep(user, "Sign out");
        expect(await screen.findByText("Signed out.")).toBeTruthy();
        expect(logoutCalls()).toBe(1);
      });

      it("shows the signed-out Verify when nobody is signed in any more, and asks no more", async () => {
        const { logoutCalls, sessionChecks, tab, user } = await openSignOutOnAnUnverifiedTab();
        tab.signedIn = sessionEndedResponse;
        await returnToTheTab();

        await screen.findByRole("link", { name: "Back to log in" });
        expectSignedOutVerify();
        const checks = sessionChecks();
        await returnToTheTab();
        expect(sessionChecks()).toBe(checks);
        expect(logoutCalls()).toBe(0);

        await user.click(screen.getByRole("link", { name: "Back to log in" }));
        expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      });

      it("sends nothing for a Sign out confirmed while that check is out, then shows the signed-out Verify", async () => {
        const { logoutCalls, tab, user } = await openSignOutOnAnUnverifiedTab();
        tab.signedIn = sessionEndedResponse;
        tab.hold = true;
        await returnToTheTab();
        await confirmStep(user, "Sign out");
        expect(logoutCalls()).toBe(0);

        await tab.answerHeld();
        await screen.findByRole("link", { name: "Back to log in" });
        expectSignedOutVerify();
        expect(logoutCalls()).toBe(0);
      });

      it("keeps the player's Verify and a Sign out to retry when the check fails", async () => {
        const { logoutCalls, step, tab, user } = await openSignOutOnAnUnverifiedTab();
        tab.signedIn = serverErrorResponse;
        await returnToTheTab();
        expect(screen.getByText("pending@example.test")).toBeTruthy();
        expect(await findStepDialog("Sign out")).toBe(step);

        await confirmStep(user, "Sign out");
        expect(await within(step).findByText("Sign out failed. Try again.")).toBeTruthy();
        expect(logoutCalls()).toBe(0);

        tab.signedIn = unverifiedUserResponse;
        await confirmStep(user, "Sign out");
        expect(await screen.findByText("Signed out.")).toBeTruthy();
        expect(logoutCalls()).toBe(1);
      });

      it("keeps a signed-out Verify as it is on a return, asking nothing", async () => {
        const fetchMock = vi.fn(async () => sessionEndedResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        renderAt("/verify-email");
        await screen.findByRole("link", { name: "Back to log in" });
        const requests = fetchMock.mock.calls.length;

        await returnToTheTab();
        expect(fetchMock.mock.calls.length).toBe(requests);
        expectSignedOutVerify();
      });
    });

    it("offers Back to log in on Verify only once the session check says no one is signed in", async () => {
      let answerSession: (response: Response) => void = () => undefined;
      globalThis.fetch = vi.fn(
        () => new Promise<Response>((resolve) => (answerSession = resolve))
      ) as unknown as typeof fetch;
      const user = userEvent.setup();
      renderAt("/verify-email");

      expect(await screen.findByLabelText(CODE_LABEL)).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Back to log in" })).toBeNull();
      answerSession(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));
      await user.click(await screen.findByRole("link", { name: "Back to log in" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(screen.queryByText("Wrong account?")).toBeNull();
    });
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
    // Information, not a green success (#753).
    expectToastTone(await screen.findByText("Your session ended. Sign in again."), "info");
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

    // The season invite page reads its link's invite first (#754).
    if (url === "/api/v1/seasons/invites/lookup" && method === "POST") {
      return jsonResponse({
        invite: {
          status: "pending",
          expires_at: "2099-06-08T12:00:00Z",
          invited_by_display_name: "Commander",
          season: {
            id: "season-1",
            name: "Friday Sealed",
            set_code: "tst",
            season_start_date: null,
            season_end_date: null,
            playoff_start_date: null,
            playoff_end_date: null,
            active_player_count: 1,
            participant_limit: 8,
            initial_pack_count: 6,
            joining_open: true,
            is_full: false
          }
        }
      });
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

async function submitLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Username or email"), "player@example.test");
  await user.type(screen.getByLabelText("Password"), "Passw0rd!");
  await user.click(screen.getByRole("button", { name: "Log in" }));
}

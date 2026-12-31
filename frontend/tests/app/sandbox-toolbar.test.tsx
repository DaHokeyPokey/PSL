/// <reference types="node" />

import { StrictMode } from "react";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { confirmStep, findStepDialog } from "../confirmStep";
import { readFileSync } from "node:fs";

import type { SandboxStatus } from "../../src/api/sandbox";
import { SandboxToolbar, SandboxToolbarPlaceholder } from "../../src/app/SandboxToolbar";
import {
  SANDBOX_OFFSET_STORAGE_KEY,
  SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY,
  SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY
} from "../../src/app/sandboxClock";
import { AppRoutes } from "../../src/routes/AppRoutes";

vi.unmock("../../src/api/sandbox");

const COLLAPSED_KEY = "psl.sandbox.toolbarCollapsed";
const SEASON_KEY = "psl.sandbox.selectedSeasonId";
const originalFetch = globalThis.fetch;

const STATUS: SandboxStatus = {
  enabled: true,
  currentUserId: "user-1",
  clock: {
    now: "2026-06-04T12:00:00Z",
    realNow: "2026-06-03T12:00:00Z",
    offsetSeconds: 86_400,
    businessToday: "2026-06-04"
  },
  seasons: [
    season({
      id: "season-1",
      name: "Alpha Season",
      phase: "regular_season",
      currentWeek: 2,
      jumpTargets: [
        { key: "next_week", label: "Next week", targetDate: "2026-06-09" },
        { key: "last_regular_day", label: "Last regular-season day", targetDate: "2026-07-21" }
      ]
    }),
    season({
      id: "season-2",
      name: "Beta Season",
      phase: "pre_playoffs",
      currentWeek: null,
      jumpTargets: [{ key: "playoffs_start", label: "Playoffs start", targetDate: "2026-08-01" }]
    })
  ],
  users: [
    { id: "user-1", username: "planeswalker", displayName: "Planeswalker", roleSlugs: ["member"] },
    { id: "user-2", username: "commish", displayName: null, roleSlugs: ["commissioner", "member"] },
    { id: "user-3", username: "root", displayName: "Root Admin", roleSlugs: ["admin"] }
  ]
};

function season(
  fields: Pick<SandboxStatus["seasons"][number], "id" | "name" | "phase" | "currentWeek" | "jumpTargets">
): SandboxStatus["seasons"][number] {
  return {
    status: "active",
    activeParticipantCount: 4,
    openRegularMatchCount: 2,
    readyPlayoffMatchCount: 0,
    seasonStartDate: "2026-05-26",
    seasonEndDate: "2026-07-21",
    playoffStartDate: "2026-08-01",
    playoffEndDate: "2026-08-15",
    playoffSlots: 4,
    ...fields
  };
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function clockBody(offsetSeconds: number) {
  return {
    now: "2026-06-05T12:00:00Z",
    real_now: "2026-06-03T12:00:00Z",
    offset_seconds: offsetSeconds,
    business_today: "2026-06-05"
  };
}

function weekSummaryBody() {
  return {
    phase: "regular_season",
    week_completed: 2,
    sandbox_date: "2026-06-09",
    clock_advanced: true,
    playoffs_finalized: false,
    players: [
      {
        user_id: "user-2",
        username: "commish",
        cards_added: 5,
        remaining_allowance: 0,
        deck_card_count: 45,
        matches_reported: 1,
        errors: []
      },
      {
        user_id: "user-3",
        username: "root",
        cards_added: 3,
        remaining_allowance: 2,
        deck_card_count: null,
        matches_reported: 0,
        errors: ["not_enough_cards"]
      }
    ],
    open_matches: [
      { match_id: "match-1", reason: "excluded_player", error_code: null },
      { match_id: "match-2", reason: "excluded_player", error_code: null },
      { match_id: "match-3", reason: "no_sandbox_deck", error_code: "not_enough_cards" }
    ]
  };
}

// Each call returns the offset stored at that moment, so tests can check what was saved before the reload.
function stubReload() {
  const reload = vi.fn(() => localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY));
  vi.stubGlobal("location", { ...window.location, reload });
  return reload;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function isDisabled(container: HTMLElement, name: string): boolean {
  return (within(container).getByRole("button", { name }) as HTMLButtonElement).disabled;
}

function mockFetch(answer: (path: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => answer(String(input)));
  globalThis.fetch = fetchMock;
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof mockFetch>, path: string): unknown {
  const call = fetchMock.mock.calls.find(([input]) => String(input) === path);
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

function renderToolbar(status: SandboxStatus = STATUS) {
  render(<SandboxToolbar status={status} />);
  return screen.getByRole("region", { name: "Sandbox tools" });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  localStorage.removeItem(SANDBOX_OFFSET_STORAGE_KEY);
  localStorage.removeItem(COLLAPSED_KEY);
  localStorage.removeItem(SEASON_KEY);
  localStorage.removeItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY);
  localStorage.removeItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SandboxToolbar", () => {
  it("shows the Sandbox label and the simulated date, with the real time in a tooltip", () => {
    const toolbar = renderToolbar();

    expect(within(toolbar).getByText("Sandbox")).toBeTruthy();
    const date = within(toolbar).getByText("2026-06-04");
    expect(date.getAttribute("title")).toBe(`Real time: ${new Date("2026-06-03T12:00:00Z").toLocaleString()}`);
  });

  it.each([
    ["+1 day", { advance_days: 1 }],
    ["+1 week", { advance_days: 7 }],
    ["Reset to real time", { reset: true }]
  ])("%s changes the clock, stores the new offset and reloads", async (buttonName, body) => {
    const reload = stubReload();
    const fetchMock = mockFetch(() => jsonResponse(clockBody(172_800)));
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole("button", { name: buttonName }));
    // Every clock change confirms first (#361).
    expect(fetchMock).not.toHaveBeenCalled();
    await confirmStep(user, "Set clock");

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(sentBody(fetchMock, "/api/v1/sandbox/clock")).toEqual(body);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "PUT" });
    // Stored before the reload, so the sign-in check after it has nothing to change.
    expect(reload).toHaveReturnedWith("172800");
  });

  it("jumps to a picked date", async () => {
    const reload = stubReload();
    const fetchMock = mockFetch(() => jsonResponse(clockBody(864_000)));
    const user = userEvent.setup();
    renderToolbar();

    const dateInput = screen.getByLabelText("Sandbox date");
    expect((dateInput as HTMLInputElement).value).toBe("2026-06-04");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-13");
    await user.click(screen.getByRole("button", { name: "Go to date" }));
    const dialog = await findStepDialog("Set clock");
    expect(within(dialog).getByText("Set the sandbox date to 2026-06-13? The page reloads.")).toBeTruthy();
    await confirmStep(user, "Set clock");

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(sentBody(fetchMock, "/api/v1/sandbox/clock")).toEqual({ target_date: "2026-06-13" });
  });

  it("shows each season's phase and week and offers one button per jump target", async () => {
    const reload = stubReload();
    const fetchMock = mockFetch(() => jsonResponse(clockBody(518_400)));
    const user = userEvent.setup();
    const toolbar = renderToolbar();

    const picker = within(toolbar).getByLabelText("Season");
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Alpha Season",
      "Beta Season"
    ]);
    expect(within(toolbar).getByText("regular season · week 2")).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Last regular-season day" })).toBeTruthy();

    await user.click(within(toolbar).getByRole("button", { name: "Start of week 3" }));
    await confirmStep(user, "Set clock");

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(sentBody(fetchMock, "/api/v1/sandbox/clock")).toEqual({ target_date: "2026-06-09" });
  });

  it("remembers the selected season and falls back to the first one when the stored season is gone", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SandboxToolbar status={STATUS} />);

    await user.selectOptions(screen.getByLabelText("Season"), "season-2");

    expect(localStorage.getItem(SEASON_KEY)).toBe("season-2");
    expect(screen.getByText("pre playoffs")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Playoffs start" })).toBeTruthy();
    unmount();

    const remembered = render(<SandboxToolbar status={STATUS} />);
    expect((screen.getByLabelText("Season") as HTMLSelectElement).value).toBe("season-2");
    remembered.unmount();

    localStorage.setItem(SEASON_KEY, "season-gone");
    renderToolbar();
    expect((screen.getByLabelText("Season") as HTMLSelectElement).value).toBe("season-1");
  });

  it("completes the week for the selected season with Include me off by default and shows the summary", async () => {
    const reload = stubReload();
    const fetchMock = mockFetch(() => jsonResponse(weekSummaryBody()));
    const user = userEvent.setup();
    const toolbar = renderToolbar();

    const includeMe = within(toolbar).getByRole("checkbox", { name: "Include me" }) as HTMLInputElement;
    expect(includeMe.checked).toBe(false);
    // The checkbox and its button wrap as one unit, apart from the jump targets.
    const completeGroup = within(toolbar).getByRole("button", { name: "Complete this week" }).parentElement;
    expect(completeGroup?.contains(includeMe)).toBe(true);
    expect(completeGroup && within(completeGroup).queryByRole("button", { name: "Start of week 3" })).toBeNull();
    await user.click(within(toolbar).getByRole("button", { name: "Complete this week" }));
    const dialog = await findStepDialog("Complete week");
    expect(within(dialog).getByText("Complete this week of Alpha Season? This can't be undone in the app.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await confirmStep(user, "Complete week");
    expect(await screen.findByText("Week 2 completed.")).toBeTruthy();

    const summary = await within(toolbar).findByRole("region", { name: "Week summary" });
    expect(sentBody(fetchMock, "/api/v1/sandbox/seasons/season-1/complete-week")).toEqual({
      include_current_user: false
    });
    expect(summary.textContent).toContain("Week 2 completed. Sandbox date is now 2026-06-09.");
    expect(summary.textContent).toContain("commish: 5 cards added, 45-card deck, 1 match reported");
    expect(summary.textContent).toContain("root: 3 cards added, no deck saved, 0 matches reported (not_enough_cards)");
    expect(summary.textContent).toContain("Matches left open: 3 (excluded player: 2, no Sandbox Deck: 1).");
    // The summary stays until the user reloads.
    expect(reload).not.toHaveBeenCalled();
    expect((within(toolbar).getByRole("button", { name: "Complete this week" }) as HTMLButtonElement).disabled).toBe(
      false
    );

  });

  it("locks every toolbar action while Reload page waits for the status, then stores its offset and reloads once", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "86400");
    const status = deferred<Response>();
    const fetchMock = mockFetch((path) =>
      path === "/api/v1/sandbox/status" ? status.promise : jsonResponse(weekSummaryBody())
    );
    const user = userEvent.setup();
    const toolbar = renderToolbar();

    await user.click(within(toolbar).getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");
    const summary = await within(toolbar).findByRole("region", { name: "Week summary" });
    // Another user is picked, so only the lock can disable Switch.
    await user.selectOptions(within(toolbar).getByLabelText("Switch user"), "user-2");
    await user.click(within(summary).getByRole("button", { name: "Reload page" }));

    for (const name of [
      "+1 day",
      "+1 week",
      "Go to date",
      "Reset to real time",
      "Start of week 3",
      "Complete this week",
      "Switch",
      "Reload page"
    ]) {
      expect(isDisabled(toolbar, name), name).toBe(true);
    }
    expect(reload).not.toHaveBeenCalled();

    status.resolve(jsonResponse({ enabled: true, current_user_id: "user-1", clock: clockBody(604_800) }));

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    // Stored before the reload, so the sign-in check after it does not reload a second time.
    expect(reload).toHaveReturnedWith("604800");
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/sandbox/status")).toHaveLength(1);
  });

  it("disables Reload page while another toolbar request runs", async () => {
    const reload = stubReload();
    const clock = deferred<Response>();
    mockFetch((path) => (path === "/api/v1/sandbox/clock" ? clock.promise : jsonResponse(weekSummaryBody())));
    const user = userEvent.setup();
    const toolbar = renderToolbar();

    await user.click(within(toolbar).getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");
    const summary = await within(toolbar).findByRole("region", { name: "Week summary" });
    await user.click(within(toolbar).getByRole("button", { name: "+1 day" }));
    await confirmStep(user, "Set clock");

    expect(isDisabled(summary, "Reload page")).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    clock.resolve(jsonResponse(clockBody(172_800)));
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  it("still reloads after a completed week when the status check fails", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "86400");
    const status = deferred<Response>();
    mockFetch((path) => (path === "/api/v1/sandbox/status" ? status.promise : jsonResponse(weekSummaryBody())));
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");
    const summary = await screen.findByRole("region", { name: "Week summary" });
    await user.click(within(summary).getByRole("button", { name: "Reload page" }));
    expect(reload).not.toHaveBeenCalled();

    status.resolve(jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 }));

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(reload).toHaveReturnedWith("86400");
  });

  it("sends Include me when checked", async () => {
    stubReload();
    const fetchMock = mockFetch(() => jsonResponse(weekSummaryBody()));
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole("checkbox", { name: "Include me" }));
    await user.click(screen.getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");

    await screen.findByRole("region", { name: "Week summary" });
    expect(sentBody(fetchMock, "/api/v1/sandbox/seasons/season-1/complete-week")).toEqual({
      include_current_user: true
    });
  });

  it("shows the 409 guidance in a toast and does not reload", async () => {
    const reload = stubReload();
    mockFetch(() =>
      jsonResponse(
        {
          error: {
            code: "sandbox_week_not_available",
            message: "Generate and publish the playoff bracket, then jump to Playoffs start."
          }
        },
        { status: 409 }
      )
    );
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");

    const dialog = await findStepDialog("Complete week");
    expect(await within(dialog).findByText("Generate and publish the playoff bracket, then jump to Playoffs start.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Week summary" })).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Complete this week" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables the buttons while a request runs and keeps them disabled while the page reloads", async () => {
    const reload = stubReload();
    let answer: (response: Response) => void = () => undefined;
    mockFetch(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        })
    );
    const user = userEvent.setup();
    const toolbar = renderToolbar();

    await user.click(within(toolbar).getByRole("button", { name: "+1 day" }));
    await confirmStep(user, "Set clock");

    for (const name of ["+1 day", "+1 week", "Reset to real time", "Complete this week", "Start of week 3"]) {
      expect((within(toolbar).getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    answer(jsonResponse(clockBody(172_800)));
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect((within(toolbar).getByRole("button", { name: "+1 week" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists the users with their roles and the current user, and switches to another user", async () => {
    const reload = stubReload();
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const user = userEvent.setup();
    renderToolbar();

    const picker = screen.getByLabelText("Switch user");
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Planeswalker (planeswalker) · you",
      "commish · Commissioner",
      "Root Admin (root) · Admin"
    ]);
    const switchButton = screen.getByRole("button", { name: "Switch" }) as HTMLButtonElement;
    expect(switchButton.disabled).toBe(true);

    await user.selectOptions(picker, "user-2");
    await user.click(switchButton);
    const dialog = await findStepDialog("Switch user");
    expect(within(dialog).getByText("Switch to commish? The page reloads signed in as them.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await confirmStep(user, "Switch user");

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(sentBody(fetchMock, "/api/v1/sandbox/switch-user")).toEqual({ user_id: "user-2" });
  });

  it("collapses to the label and date and remembers it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SandboxToolbar status={STATUS} />);

    await user.click(screen.getByRole("button", { name: "Hide sandbox tools" }));

    expect(screen.queryByRole("button", { name: "+1 day" })).toBeNull();
    expect(screen.getByText("2026-06-04")).toBeTruthy();
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe("true");
    unmount();

    render(<SandboxToolbar status={STATUS} />);
    const showButton = screen.getByRole("button", { name: "Show sandbox tools" });
    expect(showButton.getAttribute("aria-expanded")).toBe("false");
    await user.click(showButton);
    expect(screen.getByRole("button", { name: "+1 day" })).toBeTruthy();
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe("false");
  });

  it("keeps its open height without a week's summary, and its collapsed height, for the next page load to hold (#687)", async () => {
    // jsdom has no layout: the open bar is 180px tall, 260px with a week's summary, and 40px collapsed.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      if (!this.querySelector("#psl-sandbox-tools")) {
        return 40;
      }
      return this.querySelector(".psl-sandbox-toolbar-summary") ? 260 : 180;
    });
    stubReload();
    mockFetch(() => jsonResponse(weekSummaryBody()));
    const user = userEvent.setup();
    const toolbar = renderToolbar();
    const openHeight = () => localStorage.getItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY);
    const collapsedHeight = () => localStorage.getItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY);

    expect(openHeight()).toBe("180");
    expect(collapsedHeight()).toBeNull();

    // A week's summary leaves with the next reload, so the bar is never kept at its height.
    await user.click(within(toolbar).getByRole("button", { name: "Complete this week" }));
    await confirmStep(user, "Complete week");
    await within(toolbar).findByRole("region", { name: "Week summary" });
    expect(openHeight()).toBe("180");
    await user.click(within(toolbar).getByRole("button", { name: "Hide sandbox tools" }));
    expect(collapsedHeight()).toBe("40");
    expect(openHeight()).toBe("180");
    await user.click(within(toolbar).getByRole("button", { name: "Show sandbox tools" }));
    expect(within(toolbar).getByRole("region", { name: "Week summary" })).toBeTruthy();
    expect(openHeight()).toBe("180");
    expect(collapsedHeight()).toBe("40");

    // The next page load holds the open height, or the collapsed one when the bar was left collapsed.
    const open = render(<SandboxToolbarPlaceholder />);
    expect((open.container.firstElementChild as HTMLElement).style.height).toBe("180px");
    await user.click(within(toolbar).getByRole("button", { name: "Hide sandbox tools" }));
    const collapsed = render(<SandboxToolbarPlaceholder />);
    expect((collapsed.container.firstElementChild as HTMLElement).style.height).toBe("40px");
  });

  it("keeps working when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    const user = userEvent.setup();
    renderToolbar();

    await user.selectOptions(screen.getByLabelText("Season"), "season-2");
    await user.click(screen.getByRole("button", { name: "Hide sandbox tools" }));

    expect(screen.getByRole("button", { name: "Show sandbox tools" })).toBeTruthy();
  });
});

describe("sandbox toolbar in the app shell", () => {
  function verifiedUserResponse(): Response {
    return jsonResponse({
      user: {
        id: "user-1",
        email: "player@example.test",
        username: "planeswalker",
        display_name: "Planeswalker",
        email_verified: true,
        disabled: false,
        roles: ["member"],
        permissions: [],
        titles: []
      }
    });
  }

  function statusBody() {
    return {
      enabled: true,
      current_user_id: "user-1",
      clock: clockBody(86_400),
      seasons: [],
      users: [{ id: "user-1", username: "planeswalker", display_name: "Planeswalker", role_slugs: ["member"] }]
    };
  }

  function createAppFetch(answerStatus: () => Response) {
    let signedIn = false;
    return mockFetch((path) => {
      if (path === "/api/v1/auth/login") {
        signedIn = true;
        return verifiedUserResponse();
      }
      if (path === "/api/v1/auth/me") {
        return signedIn
          ? verifiedUserResponse()
          : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
      }
      if (path === "/api/v1/sandbox/status") {
        return answerStatus();
      }
      // The pages' own requests do not matter here.
      return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
    });
  }

  function statusCallCount(fetchMock: ReturnType<typeof mockFetch>): number {
    return fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/sandbox/status").length;
  }

  async function renderAndSignIn(user: UserEvent) {
    render(
      <StrictMode>
        <MemoryDataRouter initialEntries={["/login"]}>
          <AppRoutes />
        </MemoryDataRouter>
      </StrictMode>
    );
    const form = await screen.findByRole("form", { name: "Log in" });
    await user.type(within(form).getByLabelText("Username or email"), "planeswalker");
    await user.type(within(form).getByLabelText("Password"), "correct horse battery");
    await user.click(within(form).getByRole("button", { name: "Log in" }));
    await screen.findByRole("button", { name: "Open user menu" });
  }

  it("renders directly below the navbar from the sign-in status check, also on vault pages", async () => {
    stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "86400");
    const fetchMock = createAppFetch(() => jsonResponse(statusBody()));
    const user = userEvent.setup();

    await renderAndSignIn(user);

    const toolbar = await screen.findByRole("region", { name: "Sandbox tools" });
    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    expect(navbar.nextElementSibling).toBe(toolbar);
    expect(statusCallCount(fetchMock)).toBe(1);

    await user.click(screen.getByRole("link", { name: "Go to Vault / Deck Builder" }));
    // The navigation finishes once the lazy vault page has loaded.
    await waitFor(() => {
      expect(document.querySelector(".psl-app-vault > .psl-sandbox-toolbar")).toBe(
        screen.getByRole("region", { name: "Sandbox tools" })
      );
    });
    expect(statusCallCount(fetchMock)).toBe(1);
  });

  it.each([404, 500])("renders nothing when the status check answers %s", async (statusCode) => {
    stubReload();
    const fetchMock = createAppFetch(() =>
      jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: statusCode })
    );
    const user = userEvent.setup();

    await renderAndSignIn(user);
    await waitFor(() => {
      expect(statusCallCount(fetchMock)).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByRole("region", { name: "Sandbox tools" })).toBeNull();
  });

  // Another tab signed out and someone else in: once this tab finds out, the toolbar is the new player's (#941).
  it("checks the status again for the player another tab signed in (#941)", async () => {
    stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "86400");
    const users = [
      { id: "user-1", username: "planeswalker", display_name: "Planeswalker", role_slugs: ["member"] },
      { id: "user-2", username: "commish", display_name: null, role_slugs: ["member"] }
    ];
    let signedInId: string | null = null;
    let answerNewPlayerStatus: () => void = () => undefined;
    mockFetch((path) => {
      if (path === "/api/v1/auth/login") {
        signedInId = "user-1";
      }
      if (path === "/api/v1/auth/login" || path === "/api/v1/auth/me") {
        const signedIn = users.find((candidate) => candidate.id === signedInId);
        return signedIn
          ? jsonResponse({
              user: {
                ...signedIn,
                email: `${signedIn.username}@example.test`,
                email_verified: true,
                disabled: false,
                roles: ["member"],
                permissions: [],
                titles: []
              }
            })
          : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
      }
      if (path === "/api/v1/sandbox/status") {
        const status = jsonResponse({ ...statusBody(), current_user_id: signedInId, users });
        return signedInId === "user-2"
          ? new Promise<Response>((resolve) => {
              answerNewPlayerStatus = () => resolve(status);
            })
          : status;
      }
      return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
    });
    const switchUserOptions = () =>
      within(screen.getByLabelText("Switch user"))
        .getAllByRole("option")
        .map((option) => option.textContent);
    const user = userEvent.setup();

    await renderAndSignIn(user);
    await screen.findByRole("region", { name: "Sandbox tools" });
    expect(switchUserOptions()).toEqual(["Planeswalker (planeswalker) · you", "commish"]);

    signedInId = "user-2";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    // The first player's toolbar goes at the switch, before the new player's status answers.
    await waitFor(() => {
      expect(screen.queryByLabelText("Switch user")).toBeNull();
    });
    await act(async () => answerNewPlayerStatus());
    await waitFor(() => {
      expect(switchUserOptions()).toEqual(["Planeswalker (planeswalker)", "commish · you"]);
    });
    expect((screen.getByRole("button", { name: "Switch" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("gives the toolbar its own row in the fixed-height vault layout", () => {
    const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    expect(appStyles).toContain(
      ".psl-app.psl-app-vault:has(> .psl-sandbox-toolbar) {\n  grid-template-rows: auto auto minmax(0, 1fr);\n}"
    );
  });

  it("keeps the space held for the bar unseen (#687)", () => {
    const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    // The held space carries the bar's class, so the vault layout's toolbar row rule above applies to it too.
    expect(appStyles).toContain(".psl-sandbox-toolbar-placeholder {\n  visibility: hidden;\n}");
  });

  it("lets the toolbar's groups and selects shrink so a long option label cannot widen the page", () => {
    const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    expect(appStyles).toContain(
      ".psl-sandbox-toolbar,\n.psl-sandbox-toolbar-group,\n.psl-sandbox-toolbar .select,\n.psl-sandbox-toolbar select {\n  min-width: 0;\n  max-width: 100%;\n}"
    );
  });
});

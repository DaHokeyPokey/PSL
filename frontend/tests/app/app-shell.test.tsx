/// <reference types="node" />

import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";

import { AppRoutes } from "../../src/routes/AppRoutes";

const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(
  displayName = "Planeswalker",
  permissions: string[] = [],
  titles: string[] = []
): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: displayName,
      email_verified: true,
      disabled: false,
      roles: ["member"],
      permissions,
      titles
    }
  });
}

function renderProfileShell() {
  return render(
    <MemoryRouter initialEntries={["/profile"]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-psl-theme");
  vi.restoreAllMocks();
});

describe("AppShell", () => {
  it("shows a loading state while the current user request is pending", () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    renderProfileShell();

    expect(screen.getByRole("status").textContent).toContain("Checking your PSL session");
  });

  it("shows the demo top navbar for authenticated pages", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vi.fn(async () =>
      verifiedUserResponse("Planeswalker", ["season_overview.read"], [
        "League Champion",
        "Draft Master"
      ])
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    const profilePicture = screen.getByRole("img", { name: "planeswalker profile picture" });
    expect(profilePicture).toBeTruthy();
    expect(profilePicture.querySelector(".psl-profile-picture-symbol .ms-w")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Current season win rate 0% with 0 wins and 0 losses"
      })
    ).toBeTruthy();
    expect(screen.getByText("Current Season")).toBeTruthy();
    expect(screen.getByText("Friday Night Sealed")).toBeTruthy();
    expect(screen.getByText("Foundations")).toBeTruthy();
    expect(screen.getByText("Current Week")).toBeTruthy();
    expect(screen.getByText("Week 3")).toBeTruthy();
    expect(screen.getByText("Next Opponent")).toBeTruthy();
    expect(screen.getByText("embermage")).toBeTruthy();
    expect(screen.getByText("Standing")).toBeTruthy();
    expect(screen.getByText("4th of 12")).toBeTruthy();
    expect(screen.getByText("Pool Count")).toBeTruthy();
    expect(screen.getAllByText("84 cards").length).toBe(2);
    expect(screen.getByRole("heading", { name: "Vault" })).toBeTruthy();
    expect(screen.getByText("Cards Available")).toBeTruthy();
    expect(screen.getByText("Decks Created")).toBeTruthy();
    expect(screen.getByText("Total Vault Value")).toBeTruthy();
    expect(screen.getByText("Not available")).toBeTruthy();
    expect(screen.getByText("Title")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Return home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Profile Picture" })).toBeNull();
    const profileSummaryEditButton = screen.getByRole("button", { name: "Edit profile summary" });
    expect(profileSummaryEditButton).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit Dashboard section" })).toBeNull();
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Profile" }).className).toContain(
      "psl-navbar-page-title"
    );
    const profileHomeLink = within(mainNavigation).getByRole("link", { name: "Home" });
    expect(profileHomeLink.querySelector(".psl-navbar-brand-symbol .ms-w")).toBeTruthy();
    expect(profileHomeLink.querySelector(".psl-mana-token")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(document.querySelector(".psl-profile-page .psl-mana-row")).toBeNull();
    expect(
      screen.queryByText("Your planeswalker record and vault summary for the Progressive Sealed League.")
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Light Mode" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Logout" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Cards" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open user menu" })).toBeNull();
    expect(screen.queryByText("Notifications")).toBeNull();

    await user.click(profileSummaryEditButton);
    const profilePictureEditButton = screen.getByRole("button", { name: "Edit Profile Picture" });
    expect(profilePictureEditButton).toBeTruthy();
    expect(profilePictureEditButton.querySelector(".psl-profile-picture-symbol .ms-w")).toBeTruthy();
    await user.click(profilePictureEditButton);
    expect(screen.getByRole("dialog", { name: "Edit Profile Picture" })).toBeTruthy();
    await user.upload(
      screen.getByLabelText("Profile picture upload"),
      new File(["avatar"], "avatar.png", { type: "image/png" })
    );
    expect(screen.getByText("Selected: avatar.png")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close profile picture editor" }));

    const usernameInput = screen.getByLabelText("Username") as HTMLInputElement;
    const titleSelect = screen.getByLabelText("Title") as HTMLSelectElement;
    expect(usernameInput.value).toBe("planeswalker");
    expect(Array.from(titleSelect.options).map((option) => option.textContent)).toEqual([
      "Title",
      "League Champion",
      "Draft Master"
    ]);

    await user.clear(usernameInput);
    await user.type(usernameInput, "deckmaster");
    await user.selectOptions(titleSelect, "Draft Master");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save profile summary" }));

    expect(screen.getByRole("heading", { name: "deckmaster" })).toBeTruthy();
    expect(screen.getByText("Draft Master")).toBeTruthy();
  });

  it("keeps role-specific portal links out of the demo top navbar", async () => {
    globalThis.fetch = vi.fn(async () =>
      verifiedUserResponse("Admin", ["role_management.read", "season_settings.write"])
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: "Admin portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Commissioner portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Scryfall sync" })).toBeNull();
  });

  it("toggles light and dark mode from the demo top navbar", async () => {
    globalThis.fetch = vi.fn(async () => verifiedUserResponse()) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    });

    await user.click(screen.getByRole("button", { name: "Light Mode" }));

    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("light");
    });
    expect(window.localStorage.getItem("psl-theme")).toBe("light");
    expect(screen.getByRole("button", { name: "Dark Mode" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Dark Mode" }));

    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    });
    expect(window.localStorage.getItem("psl-theme")).toBe("dark");
  });

  it("self-hosts the demo font pair and uses the example theme tokens", () => {
    expect(appStyles).toContain("@font-face");
    expect(appStyles).toContain('@import "../assets/mana-font/css/mana.css";');
    expect(appStyles).toContain('url("../assets/fonts/Cinzel-latin.woff2")');
    expect(appStyles).toContain('url("../assets/fonts/CormorantGaramond-latin.woff2")');
    expect(appStyles).toContain('font-family: "Cinzel", "Trajan Pro", Georgia, serif;');
    expect(appStyles).toContain('font-family: "Cormorant Garamond", Georgia, serif;');
    expect(appStyles).toContain(':root[data-psl-theme="light"]');
    expect(appStyles).toContain("--bg-primary: #f4ead2;");
    expect(appStyles).toContain("--card-bg: rgba(255, 248, 230, 0.88);");
    expect(appStyles).toContain("--accent-gold: #b8862f;");
    expect(appStyles).toContain(".psl-home-card-row");
  });

  it("uses the demo navbar and text button styling", () => {
    expect(normalizedAppStyles).toContain(
      ".psl-navbar,\n.league-navbar {\n  border-bottom: 1px solid var(--border-color);\n  background: rgba(10, 8, 7, 0.32);\n  backdrop-filter: blur(12px);\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".theme-toggle,\n.logout-button {\n  border: 1px solid var(--psl-border);\n  background: transparent;\n  color: var(--psl-text);\n  font-family: \"Cormorant Garamond\", Georgia, serif;\n  text-transform: none;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".theme-toggle:hover,\n.theme-toggle:focus-visible,\n.logout-button:hover,\n.logout-button:focus-visible {\n  border-color: var(--psl-gold);\n  color: var(--psl-gold);\n}"
    );
  });

  it("keeps home slogan and card descriptions in normal case", () => {
    expect(normalizedAppStyles).toContain(
      ".league-subtitle,\n.psl-profile-heading .subtitle {\n  color: var(--text-secondary);\n  font-family: \"Cormorant Garamond\", Georgia, serif;\n  font-size: 1.25rem;\n  text-transform: none;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-home-card-copy {\n  max-width: 170px;\n  margin-top: 0.35rem;\n  color: var(--text-secondary);\n  font-family: \"Cormorant Garamond\", Georgia, serif;\n  font-size: 0.86rem;\n  line-height: 1.25;\n  text-transform: none;\n}"
    );
  });

  it("logs out from the demo top navbar", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse("Planeswalker"))
      .mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Logout" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/logout",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  });

  it("keeps backend details out of user-facing session errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: "traceback: internal database host" }), {
        headers: { "Content-Type": "application/json" },
        status: 500
      })
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByText("We could not load your session. Please try again.")).toBeTruthy();
    });
    expect(screen.queryByText(/database host/i)).toBeNull();
  });
});

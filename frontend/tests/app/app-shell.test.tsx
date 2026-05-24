import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { AppShell } from "../../src/app/AppShell";
import { HomePage } from "../../src/features/home/HomePage";

const originalFetch = globalThis.fetch;

function renderHomeShell() {
  return render(
    <MemoryRouter initialEntries={["/home"]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/home" element={<HomePage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("AppShell", () => {
  it("shows a loading state while the current user request is pending", () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    renderHomeShell();

    expect(screen.getByRole("status").textContent).toContain("Loading your PSL session");
  });

  it("shows the authenticated shell after /auth/me returns a verified user", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          user: {
            id: "user-1",
            email: "player@example.test",
            username: "planeswalker",
            display_name: "Planeswalker",
            email_verified: true,
            disabled: false,
            roles: ["user"]
          }
        }),
        { headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    renderHomeShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Home" })).toBeTruthy();
    });
    expect(screen.getByText("Signed in as Planeswalker")).toBeTruthy();
  });

  it("keeps backend details out of user-facing session errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: "traceback: internal database host" }), {
        headers: { "Content-Type": "application/json" },
        status: 500
      })
    ) as unknown as typeof fetch;

    renderHomeShell();

    await waitFor(() => {
      expect(screen.getByText("We could not load your session. Please try again.")).toBeTruthy();
    });
    expect(screen.queryByText(/database host/i)).toBeNull();
  });
});

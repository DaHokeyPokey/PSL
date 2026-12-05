import { render, screen } from "@testing-library/react";
import { useBlocker } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

// useBlocker only works inside a data router, so this probe proves App provides one (#361, D-142).
vi.mock("../../src/routes/AppRoutes", () => ({
  AppRoutes: function BlockerProbe() {
    useBlocker(false);
    return <p>Data router ready</p>;
  }
}));

import { App } from "../../src/app/App";

describe("App router", () => {
  it("renders the app routes inside a data router so pages can block navigation", () => {
    render(<App />);

    expect(screen.getByText("Data router ready")).toBeTruthy();
  });
});

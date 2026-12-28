import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

// Named "Adjust Helpful Hunter" in the browser, where hidden text is out of the line it sits in.
function AdjustButton() {
  return (
    <button type="button">
      <span>
        Adjust<span className="is-sr-only"> Helpful Hunter</span>
      </span>
    </button>
  );
}

// tests/setup.ts gives jsdom the part of the app's layout that separates words, so names are the browser's (#845).
describe("accessible names in tests", () => {
  it("separates words the app's layout separates", () => {
    render(
      <>
        <AdjustButton />
        <a className="psl-home-tile" href="/profile">
          <span>Profile</span>
          <span>Your stats</span>
        </a>
      </>
    );

    expect(screen.getByRole("button", { name: "Adjust Helpful Hunter" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Profile Your stats" })).toBeTruthy();
  });

  it("joins text the browser shows as one word", () => {
    render(
      <button type="button">
        Re<b style={{ display: "inline" }}>try</b>
      </button>
    );

    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Re try" })).toBeNull();
  });

  it("still separates words after a test clears the page, and lets the test's own styles win", () => {
    document.head.innerHTML = "<style>.psl-home-tile > span { display: none }</style>";
    document.body.innerHTML = "";
    render(
      <>
        <AdjustButton />
        <a aria-label="Profile" className="psl-home-tile" href="/profile">
          <span>Hidden by the test</span>
        </a>
      </>
    );

    expect(screen.getByRole("button", { name: "Adjust Helpful Hunter" })).toBeTruthy();
    expect(getComputedStyle(screen.getByText("Hidden by the test")).display).toBe("none");
    document.head.innerHTML = "";
  });
});

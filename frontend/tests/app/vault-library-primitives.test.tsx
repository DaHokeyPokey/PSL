import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  LibraryDensityToggle,
  LibraryHeadingRow,
  LibraryToolbar,
  LibraryViewToggle
} from "../../src/features/vault/LibraryPrimitives";

describe("library primitives", () => {
  it("renders heading and toolbar content", () => {
    render(
      <>
        <LibraryHeadingRow
          actions={<button type="button">Add library item</button>}
          itemCount={12}
          title="Card Library"
        />
        <LibraryToolbar>
          <button type="button">Search</button>
        </LibraryToolbar>
      </>
    );

    expect(screen.getByRole("heading", { name: "Card Library" })).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add library item" })).toBeTruthy();
    expect(screen.getByRole("toolbar", { name: "Library toolbar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
  });

  it("keeps view selection controlled and exposes pressed state", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const view = render(<LibraryViewToggle value="grid" onChange={onChange} />);
    const group = screen.getByRole("group", { name: "Library view" });
    const gridButton = within(group).getByRole("button", { name: "Grid view" });
    const tableButton = within(group).getByRole("button", { name: "Table view" });

    expect(gridButton.getAttribute("aria-pressed")).toBe("true");
    expect(tableButton.getAttribute("aria-pressed")).toBe("false");
    expect(tableButton.getAttribute("title")).toBe("Table view");

    await user.click(tableButton);
    expect(onChange).toHaveBeenCalledWith("table");

    view.rerender(<LibraryViewToggle value="table" onChange={onChange} />);
    expect(gridButton.getAttribute("aria-pressed")).toBe("false");
    expect(tableButton.getAttribute("aria-pressed")).toBe("true");
  });

  it("supports controlled density state and disabled controls", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<LibraryDensityToggle value="large" onChange={onChange} />);
    const group = within(container).getByRole("group", { name: "Library density" });
    const smallButton = within(group).getByRole("button", { name: "Small density" });
    const largeButton = within(group).getByRole("button", { name: "Large density" });

    expect(smallButton.getAttribute("aria-pressed")).toBe("false");
    expect(largeButton.getAttribute("aria-pressed")).toBe("true");
    await user.click(smallButton);
    expect(onChange).toHaveBeenCalledWith("small");

    const { container: disabledContainer } = render(
      <LibraryDensityToggle disabled onChange={onChange} value="large" />
    );
    const disabledGroup = within(disabledContainer).getByRole("group", { name: "Library density" });
    expect((within(disabledGroup).getByRole("button", { name: "Small density" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(disabledGroup).getByRole("button", { name: "Large density" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

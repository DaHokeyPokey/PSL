import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ConfirmationDialog } from "../../src/components/ConfirmationDialog";

function DialogHarness({ isPending = false, onClose = vi.fn() }) {
  const [isOpen, setIsOpen] = useState(false);

  function close() {
    onClose();
    setIsOpen(false);
  }

  return (
    <>
      <button onClick={() => setIsOpen(true)} type="button">Open confirmation</button>
      <ConfirmationDialog
        actions={
          <>
            <button onClick={close} type="button">Cancel</button>
            <button disabled={isPending} type="button">Confirm</button>
          </>
        }
        closeAriaLabel="Close confirmation"
        headingId="confirmation-heading"
        isOpen={isOpen}
        isPending={isPending}
        onClose={close}
        title="Confirm action"
      >
        <p>Protected action details.</p>
      </ConfirmationDialog>
    </>
  );
}

describe("ConfirmationDialog", () => {
  it("contains focus, cancels with Escape, and returns focus to its opener", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    const opener = screen.getByRole("button", { name: "Open confirmation" });
    await user.click(opener);

    const closeButton = screen.getByRole("button", { name: "Close confirmation" });
    const confirmButton = screen.getByRole("button", { name: "Confirm" });
    expect(document.activeElement).toBe(closeButton);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("cannot be dismissed while pending", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<DialogHarness isPending onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "Open confirmation" }));
    const dialog = screen.getByRole("dialog", { name: "Confirm action" });
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "Close confirmation" }) as HTMLButtonElement).disabled).toBe(true);

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Confirm action" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("moves focus from the dialog itself to its edges instead of out of the dialog", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    await user.click(screen.getByRole("button", { name: "Open confirmation" }));
    const dialog = screen.getByRole("dialog", { name: "Confirm action" });

    dialog.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm" }));

    dialog.focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close confirmation" }));
  });

  it("wraps focus at each radio group's tab stop and skips controls in a disabled fieldset", async () => {
    const user = userEvent.setup();
    render(
      <>
        <ConfirmationDialog
          actions={
            <fieldset disabled>
              <button type="button">Unavailable</button>
            </fieldset>
          }
          headingId="radio-dialog-heading"
          isOpen
          title="Pick options"
        >
          <label>
            <input name="size" type="radio" />
            Small
          </label>
          <label>
            <input defaultChecked name="size" type="radio" />
            Large
          </label>
          <button type="button">Middle</button>
          <label>
            <input defaultChecked name="color" type="radio" />
            Red
          </label>
          <label>
            <input name="color" type="radio" />
            Blue
          </label>
        </ConfirmationDialog>
        <button type="button">After dialog</button>
      </>
    );

    // Native Tab reaches only the checked radio of a group, so that radio is the trap's boundary.
    const large = screen.getByRole("radio", { name: "Large" });
    const red = screen.getByRole("radio", { name: "Red" });
    expect(document.activeElement).toBe(large);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(red);
    await user.tab();
    expect(document.activeElement).toBe(large);
  });
});

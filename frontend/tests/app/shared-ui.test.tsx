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
});

import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Link, Route, Routes, useLocation } from "react-router-dom";

import { ConfirmationDialog } from "../../src/components/ConfirmationDialog";
import { NavigationSuccessToast } from "../../src/components/NavigationSuccessToast";
import { useConfirmAction } from "../../src/components/useConfirmAction";
import { currentUnsavedChanges, useUnsavedChangesWarning } from "../../src/components/useUnsavedChangesWarning";
import { findLeaveDialog } from "../confirmStep";
import { MemoryDataRouter } from "../dataRouter";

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

function ConfirmActionHarness({ danger = false, run }: { danger?: boolean; run: () => unknown }) {
  const { confirmAction, confirmElements } = useConfirmAction();
  return (
    <>
      <button
        onClick={() =>
          confirmAction({
            confirmLabel: "Save Vault",
            danger,
            message: "Save your Vault? 3 cards added, 2 removed.",
            run,
            success: "Vault saved.",
            title: "Save Vault"
          })
        }
        type="button"
      >
        Open save
      </button>
      {confirmElements}
    </>
  );
}

describe("useConfirmAction", () => {
  it("asks first and changes nothing until confirmed, and Cancel changes nothing", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(<ConfirmActionHarness run={run} />);

    await user.click(screen.getByRole("button", { name: "Open save" }));

    const dialog = screen.getByRole("dialog", { name: "Save Vault" });
    expect(within(dialog).getByText("Save your Vault? 3 cards added, 2 removed.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save Vault" }).className).not.toContain("is-danger");
    expect(run).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("runs the action once on confirm, closes and shows the success message", async () => {
    const user = userEvent.setup();
    const run = vi.fn(async () => undefined);
    render(<ConfirmActionHarness run={run} />);

    await user.click(screen.getByRole("button", { name: "Open save" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save Vault" }));

    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    const toast = await screen.findByRole("status");
    expect(toast.textContent).toBe("Vault saved.");
    expect(toast.className).toContain("psl-toast-notification-success");
  });

  it("uses the message the action returns, when it returns one", async () => {
    const user = userEvent.setup();
    render(<ConfirmActionHarness run={async () => "Invite sent to Rowan."} />);

    await user.click(screen.getByRole("button", { name: "Open save" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save Vault" }));

    expect((await screen.findByRole("status")).textContent).toBe("Invite sent to Rowan.");
  });

  it("keeps the dialog open with the error and shows no success message when the action fails", async () => {
    const user = userEvent.setup();
    const run = vi.fn(async () => {
      throw new Error("The Vault changed on the server.");
    });
    render(<ConfirmActionHarness run={run} />);

    await user.click(screen.getByRole("button", { name: "Open save" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save Vault" }));

    const dialog = await screen.findByRole("dialog", { name: "Save Vault" });
    expect(within(dialog).getByRole("alert").textContent).toBe("The Vault changed on the server.");
    expect(screen.queryByRole("status")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Save Vault" }));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("styles a destructive confirm button as danger", async () => {
    const user = userEvent.setup();
    render(<ConfirmActionHarness danger run={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Open save" }));

    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Save Vault" }).className).toContain("is-danger");
  });
});

function UnsavedPage() {
  const [isDirty, setIsDirty] = useState(true);
  const warning = useUnsavedChangesWarning(isDirty, "your Vault");
  return (
    <>
      <p>Vault page</p>
      <Link to="/home">Home</Link>
      <Link to="/vault?open=pool">Open pool</Link>
      <button onClick={() => setIsDirty(false)} type="button">Save</button>
      <button onClick={() => setIsDirty(true)} type="button">Edit</button>
      {/* An action that already asked, as Sign out does. */}
      <button onClick={() => currentUnsavedChanges()?.allowLeaving()} type="button">Allow leaving</button>
      {warning}
    </>
  );
}

function renderUnsavedPage() {
  return render(
    <MemoryDataRouter initialEntries={["/vault"]}>
      <Routes>
        <Route element={<UnsavedPage />} path="/vault" />
        <Route element={<p>Home page</p>} path="/home" />
      </Routes>
    </MemoryDataRouter>
  );
}

function fireBeforeUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useUnsavedChangesWarning", () => {
  it("asks before leaving with unsaved changes: Stay keeps the page, Leave without saving navigates", async () => {
    const user = userEvent.setup();
    renderUnsavedPage();

    await user.click(screen.getByRole("link", { name: "Home" }));
    const dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your Vault. Leave without saving?")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Leave without saving" }).className).toContain("is-danger");

    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Vault page")).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Home" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Home page")).toBeTruthy();
  });

  it("does not ask for a change within the same page, or after the changes are saved", async () => {
    const user = userEvent.setup();
    renderUnsavedPage();

    await user.click(screen.getByRole("link", { name: "Open pool" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("link", { name: "Home" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Home page")).toBeTruthy();
  });

  it("lets an action that already asked leave without the page's prompt", async () => {
    const user = userEvent.setup();
    renderUnsavedPage();

    await user.click(screen.getByRole("button", { name: "Allow leaving" }));
    await user.click(screen.getByRole("link", { name: "Home" }));

    expect(await screen.findByText("Home page")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks again for changes made after the ones it let go were dropped (#594)", async () => {
    const user = userEvent.setup();
    renderUnsavedPage();

    await user.click(screen.getByRole("button", { name: "Allow leaving" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("link", { name: "Home" }));

    expect(within(await findLeaveDialog()).getByText("You have unsaved changes to your Vault. Leave without saving?")).toBeTruthy();
  });

  it("registers a beforeunload warning while unsaved and removes it once saved", async () => {
    const user = userEvent.setup();
    renderUnsavedPage();

    expect(fireBeforeUnload()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(fireBeforeUnload()).toBe(false);
  });
});

function ToastPage() {
  const location = useLocation();
  const [mount, setMount] = useState(0);
  return (
    <>
      <p>State: {JSON.stringify(location.state)}</p>
      <button onClick={() => setMount((current) => current + 1)} type="button">Reload</button>
      <NavigationSuccessToast key={mount} />
    </>
  );
}

describe("NavigationSuccessToast", () => {
  it("shows the message passed with a navigation once, and clears it so a reload doesn't show it again", async () => {
    const user = userEvent.setup();
    render(
      <MemoryDataRouter initialEntries={[{ pathname: "/home", state: { seasonName: "Spring", successMessage: "Signed in as ada." } }]}>
        <Routes>
          <Route element={<ToastPage />} path="/home" />
        </Routes>
      </MemoryDataRouter>
    );

    expect(await screen.findByText("Signed in as ada.")).toBeTruthy();
    expect(await screen.findByText('State: {"seasonName":"Spring"}')).toBeTruthy();
    expect(screen.getByText("Signed in as ada.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.queryByText("Signed in as ada.")).toBeNull();
  });
});

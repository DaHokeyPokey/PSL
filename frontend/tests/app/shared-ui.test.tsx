import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Link, Route, Routes, useLocation } from "react-router-dom";

import { CardGoLink } from "../../src/components/CardGoLink";
import { ConfirmationDialog } from "../../src/components/ConfirmationDialog";
import { NotificationItem } from "../../src/components/NotificationItem";
import { SegmentedControl } from "../../src/components/SegmentedControl";
import { Tabs, tabId, tabPanelId } from "../../src/components/Tabs";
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

// The page's own rule for a move within it that drops changes, such as leaving Profile's Settings tab (#707).
function TabbedUnsavedPage() {
  const warning = useUnsavedChangesWarning(
    true,
    "your timezone",
    undefined,
    (current, next) => current.search === "?tab=settings" && next.search !== "?tab=settings"
  );
  const location = useLocation();
  return (
    <>
      <p>Tab {location.search}</p>
      <Link to="/profile?tab=notifications">Notifications</Link>
      <Link to="/profile?tab=settings">Settings</Link>
      {warning}
    </>
  );
}

describe("useUnsavedChangesWarning within a page", () => {
  it("asks for a move within the page that the page says drops its changes, and only for that one (#707)", async () => {
    const user = userEvent.setup();
    render(
      <MemoryDataRouter initialEntries={["/profile?tab=settings"]}>
        <Routes>
          <Route element={<TabbedUnsavedPage />} path="/profile" />
        </Routes>
      </MemoryDataRouter>
    );

    await user.click(screen.getByRole("link", { name: "Notifications" }));
    const dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your timezone. Leave without saving?")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(screen.getByText("Tab ?tab=settings")).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Notifications" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Tab ?tab=notifications")).toBeTruthy();

    // Coming back drops nothing.
    await user.click(screen.getByRole("link", { name: "Settings" }));
    expect(await screen.findByText("Tab ?tab=settings")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

const PROFILE_TABS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "season", label: "Season" },
  { id: "settings", label: "Settings" }
] as const;

function TabsHarness({ onSelect = vi.fn() }: { onSelect?: (id: string) => void }) {
  const [selected, setSelected] = useState<string>("season");
  return (
    <>
      <Tabs
        idPrefix="profile"
        label="Profile sections"
        onSelect={(id) => {
          onSelect(id);
          setSelected(id);
        }}
        selected={selected}
        tabs={PROFILE_TABS}
      />
      <div aria-labelledby={tabId("profile", selected)} id={tabPanelId("profile")} role="tabpanel">
        {selected} panel
      </div>
    </>
  );
}

describe("Tabs (#707)", () => {
  it("is a tablist whose open tab names the panel, and a click opens a tab", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<TabsHarness onSelect={onSelect} />);

    const list = screen.getByRole("tablist", { name: "Profile sections" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-selected"), tab.tabIndex])).toEqual([
      ["Dashboard", "false", -1],
      ["Season", "true", 0],
      ["Settings", "false", -1]
    ]);
    expect(tabs[1].getAttribute("aria-controls")).toBe(tabPanelId("profile"));
    expect(screen.getByRole("tabpanel", { name: "Season" }).textContent).toBe("season panel");

    await user.click(tabs[2]);
    expect(onSelect).toHaveBeenLastCalledWith("settings");
    expect(screen.getByRole("tabpanel", { name: "Settings" })).toBeTruthy();
  });

  it("moves between tabs with the arrow keys, Home and End, opening the one it reaches", async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);

    await user.click(screen.getByRole("tab", { name: "Season" }));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Settings", selected: true }));
    // Past the last one it wraps to the first, and back.
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Dashboard", selected: true }));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Settings", selected: true }));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Dashboard", selected: true }));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Settings", selected: true }));
  });
});

describe("SegmentedControl (#707)", () => {
  it("is a group of pressed buttons and reports the one picked", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <SegmentedControl
        label="Show"
        onChange={onChange}
        options={[
          { label: "Unread · 3", value: "unread" },
          { label: "All", value: "all" }
        ]}
        value="unread"
      />
    );

    const group = screen.getByRole("group", { name: "Show" });
    expect(group.className).toBe("psl-season-toggle");
    expect(
      within(group)
        .getAllByRole("button")
        .map((button) => [button.textContent, button.getAttribute("aria-pressed")])
    ).toEqual([
      ["Unread · 3", "true"],
      ["All", "false"]
    ]);
    await user.click(within(group).getByRole("button", { name: "All" }));
    expect(onChange).toHaveBeenCalledWith("all");
  });
});

describe("CardGoLink (#707)", () => {
  it("is a link whose › is for the eye only", () => {
    render(
      <MemoryDataRouter>
        <CardGoLink to="/vault">Open Vault</CardGoLink>
      </MemoryDataRouter>
    );

    const link = screen.getByRole("link", { name: "Open Vault" });
    expect(link.getAttribute("href")).toBe("/vault");
    expect(link.className).toBe("psl-card-go-link");
    expect(link.textContent).toBe("Open Vault ›");
  });
});

describe("NotificationItem (#707)", () => {
  it("shows the title, its other lines and a short time with the full time in its title", () => {
    render(
      <NotificationItem
        createdAt="2026-12-15T15:00:00Z"
        isUnread
        lines={["Message 0.", "Friday Sealed"]}
        now={Date.parse("2026-12-15T17:00:00Z")}
        title="Bea entered a result"
      />
    );

    expect(screen.getByText("Unread").className).toBe("is-sr-only");
    expect(screen.getByText("Bea entered a result").className).toBe("psl-notification-item-title");
    expect(screen.getByText("Message 0.").className).toBe("psl-notification-item-line");
    const time = screen.getByText("2h");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("dateTime")).toBe("2026-12-15T15:00:00Z");
    expect(time.getAttribute("title")).toBe("Dec 15, 2026, 10:00 AM EST");
  });

  it("has no dot for a read message, nor for a list without one", () => {
    const { container, rerender } = render(
      <NotificationItem createdAt={null} isUnread={false} now={0} title="Welcome" />
    );
    expect(container.querySelector(".psl-notification-dot.is-read")).toBeTruthy();
    expect(screen.queryByText("Unread")).toBeNull();
    rerender(<NotificationItem createdAt={null} now={0} title="Welcome" />);
    expect(container.querySelector(".psl-notification-dot")).toBeNull();
    expect(container.querySelector("time")).toBeNull();
  });
});

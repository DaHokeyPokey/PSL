import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

// The dialog on top, as the browser stacks them (app.css): confirm steps and the dialogs built like them
// (z-index 80) over Bulma modals (40-50); among equals, the later one in the page. A step still running
// (aria-busy) from another action is left out: only jsdom lets a test click past it.
export function topmostDialog(): HTMLElement | undefined {
  const layer = (dialog: HTMLElement) =>
    dialog.closest(".psl-vault-modal-backdrop, .psl-profile-picture-modal-backdrop")
      ? 2
      : dialog.closest(".modal.is-active")
        ? 1
        : 0;
  return screen
    .queryAllByRole("dialog")
    .filter((dialog) => dialog.getAttribute("aria-busy") !== "true")
    .reduce<HTMLElement | undefined>((top, dialog) => (!top || layer(dialog) >= layer(top) ? dialog : top), undefined);
}

// The open dialog (the last one, when a confirm step opens over another dialog) that has this button (#361).
// It must be the dialog on top: a confirm step under the dialog that opened it can't be clicked.
export async function findStepDialog(buttonName: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = screen
      .getAllByRole("dialog")
      .filter((candidate) => within(candidate).queryByRole("button", { name: buttonName }) !== null)
      .at(-1);
    if (!dialog) {
      throw new Error(`No open dialog has a ${String(buttonName)} button.`);
    }
    const top = topmostDialog();
    if (top && dialog !== top && dialog.getAttribute("aria-busy") !== "true") {
      throw new Error(`The dialog with a ${String(buttonName)} button is covered by another dialog.`);
    }
    return dialog;
  });
}

// Confirms the shared confirm step by clicking its confirm button.
export async function confirmStep(user: UserEvent, buttonName: string | RegExp) {
  await user.click(within(await findStepDialog(buttonName)).getByRole("button", { name: buttonName }));
}

// The same, for tests that click with fireEvent.
export async function fireConfirmStep(buttonName: string | RegExp) {
  fireEvent.click(within(await findStepDialog(buttonName)).getByRole("button", { name: buttonName }));
}

// The page's "Leave without saving?" warning, which must also be the dialog on top (#361).
export function findLeaveDialog(): Promise<HTMLElement> {
  return findStepDialog("Leave without saving");
}

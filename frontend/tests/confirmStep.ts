import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

// The open dialog (the last one, when a confirm step opens over another dialog) that has this button (#361).
export async function findStepDialog(buttonName: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = screen
      .getAllByRole("dialog")
      .filter((candidate) => within(candidate).queryByRole("button", { name: buttonName }) !== null)
      .at(-1);
    if (!dialog) {
      throw new Error(`No open dialog has a ${String(buttonName)} button.`);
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

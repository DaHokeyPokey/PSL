import { useCallback, useId, useState, type ReactNode } from "react";

import { ConfirmationDialog, focusOpenDialog } from "./ConfirmationDialog";
import { ToastNotification } from "./ToastNotification";

export const CANNOT_UNDO = "This can't be undone in the app.";

export interface ConfirmActionRequest {
  // A second choice beside the confirm button; its run follows the same rules as run (#594).
  alternative?: { label: string; run: () => unknown };
  cancelLabel?: string;
  confirmLabel: string;
  danger?: boolean;
  message: ReactNode;
  // Throw to keep the dialog open with the error; return a string to replace the success message,
  // or null to close with no message (the action showed its own outcome).
  run: () => unknown;
  success?: string;
  title: string;
}

// The shared confirm step and success message for every action that changes data (#361). fallbackFocus takes
// focus when the step closes and the button that opened it is gone (#738).
export function useConfirmAction({
  fallbackFocus,
  hasQuietCancel = false
}: {
  fallbackFocus?: () => HTMLElement | null;
  // Cancel as the Commissioner portal mockup's plain .btn.ghost (#722); the other pages' mockups frame it.
  hasQuietCancel?: boolean;
} = {}) {
  const headingId = useId();
  const [request, setRequest] = useState<ConfirmActionRequest | null>(null);
  // Per request, so an action still running never disables or closes a newer confirm step.
  const [pendingRequest, setPendingRequest] = useState<ConfirmActionRequest | null>(null);
  const isPending = request !== null && pendingRequest === request;
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ id: number; message: string } | null>(null);

  function confirmAction(next: ConfirmActionRequest) {
    setError(null);
    setRequest(next);
  }

  function showSuccess(message: string) {
    setSuccess((current) => ({ id: (current?.id ?? 0) + 1, message }));
  }

  const cancel = useCallback(() => {
    setRequest(null);
    setError(null);
  }, []);

  async function confirm(chooseAlternative = false) {
    const current = request;
    const run = chooseAlternative ? current?.alternative?.run : current?.run;
    if (!current || !run) {
      return;
    }
    focusOpenDialog();
    setPendingRequest(current);
    setError(null);
    try {
      const result = await run();
      setRequest((shown) => (shown === current ? null : shown));
      const message = typeof result === "string" ? result : result === null ? undefined : current.success;
      if (message) {
        showSuccess(message);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong. Try again.");
    } finally {
      setPendingRequest((pending) => (pending === current ? null : pending));
    }
  }

  const confirmElements = (
    <>
      <ConfirmationDialog
        actions={
          <>
            <button
              className={hasQuietCancel ? "button is-ghost" : "button"}
              disabled={isPending}
              onClick={cancel}
              type="button"
            >
              {request?.cancelLabel ?? "Cancel"}
            </button>
            {request?.alternative ? (
              <button className="button is-light" disabled={isPending} onClick={() => void confirm(true)} type="button">
                {request.alternative.label}
              </button>
            ) : null}
            <button
              className={`button ${request?.danger ? "is-danger" : "is-primary"}`}
              disabled={isPending}
              onClick={() => void confirm()}
              type="button"
            >
              {request?.confirmLabel}
            </button>
          </>
        }
        fallbackFocus={fallbackFocus}
        headingId={headingId}
        isOpen={request !== null}
        isPending={isPending}
        onClose={cancel}
        title={request?.title}
      >
        <p>{request?.message}</p>
        {error ? (
          <p className="help is-danger" role="alert">
            {error}
          </p>
        ) : null}
      </ConfirmationDialog>
      {success ? (
        <ToastNotification key={success.id} onDismiss={() => setSuccess(null)} tone="success">
          {success.message}
        </ToastNotification>
      ) : null}
    </>
  );

  return {
    // Closes the open step without running its action, as its Cancel button does (#735).
    cancelAction: cancel,
    confirmAction,
    confirmElements,
    // The open step while its action isn't running, so cancelAction can still stop it; a caller compares it with the
    // request it opened to know the step is still its own (#780).
    awaitingRequest: isPending ? null : request,
    showSuccess
  };
}

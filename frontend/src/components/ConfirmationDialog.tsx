import type { ReactNode } from "react";

import { useDialogFocus } from "./useDialogFocus";

interface ConfirmationDialogProps {
  // The buttons under the content; left out when the header holds them.
  actions?: ReactNode;
  children: ReactNode;
  closeAriaLabel?: string;
  descriptionId?: string;
  // Where focus goes on close when the button that opened the dialog is gone, such as an action's own button.
  fallbackFocus?: () => HTMLElement | null;
  // One row with the title, the state and the buttons, over content that reaches the edges (#702). It replaces the
  // title row, its × and the buttons under the content, and it holds the heading, whose id is headingId.
  header?: ReactNode;
  headingId: string;
  // In a viewer's own window (#475): the content and actions alone, without the pop-up around them.
  inWindow?: boolean;
  isOpen: boolean;
  isPending?: boolean;
  onClose?: () => void;
  title: ReactNode;
}

export function ConfirmationDialog({
  actions,
  children,
  closeAriaLabel,
  descriptionId,
  fallbackFocus,
  header,
  headingId,
  inWindow = false,
  isOpen,
  isPending = false,
  onClose,
  title
}: ConfirmationDialogProps) {
  const { dialogRef, handleKeyDown } = useDialogFocus({ fallbackFocus, isOpen, isPending, onClose });

  if (!isOpen) {
    return null;
  }

  const content = header ? (
    <>
      {header}
      {children}
    </>
  ) : (
    <>
      <div className="psl-vault-confirmation-copy">{children}</div>
      <div className="psl-vault-confirmation-actions">{actions}</div>
    </>
  );

  if (inWindow) {
    return (
      <section
        aria-busy={isPending || undefined}
        aria-label={typeof title === "string" ? title : undefined}
        className={header ? "psl-viewer-window-panel psl-headed-panel" : "box psl-viewer-window-panel"}
        ref={dialogRef}
        // Holds focus while the window's controls are disabled, as the pop-up does (#755).
        tabIndex={-1}
      >
        {content}
      </section>
    );
  }

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-busy={isPending || undefined}
        aria-describedby={descriptionId}
        aria-labelledby={headingId}
        aria-modal="true"
        className={header ? "psl-vault-modal psl-headed-panel" : "psl-vault-modal"}
        onKeyDown={handleKeyDown}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        {header ? null : (
          <div className="psl-vault-modal-header">
            <h2 id={headingId}>{title}</h2>
            {closeAriaLabel && onClose ? (
              <button
                aria-label={closeAriaLabel}
                className="psl-vault-modal-close"
                disabled={isPending}
                onClick={onClose}
                type="button"
              />
            ) : null}
          </div>
        )}
        {content}
      </section>
    </div>
  );
}

// Call before the pressed button is disabled or goes away: the browser would drop its focus to the page, out of reach
// of the dialog's Escape and Tab.
export function focusOpenDialog() {
  document.activeElement?.closest<HTMLElement>('[role="dialog"]')?.focus();
}

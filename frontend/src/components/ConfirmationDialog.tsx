import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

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
  const dialogRef = useRef<HTMLElement>(null);
  const fallbackFocusRef = useRef(fallbackFocus);
  useEffect(() => {
    fallbackFocusRef.current = fallbackFocus;
  });

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = getFocusableElements(dialogRef.current);
    (focusable[0] ?? dialogRef.current)?.focus();

    return () => {
      if (opener?.isConnected) {
        opener.focus();
      } else {
        fallbackFocusRef.current?.()?.focus();
      }
    };
  }, [isOpen]);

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

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!isPending) {
        onClose?.();
      }
      return;
    }

    if (event.key !== "Tab") {
      return;
    }

    const focusable = getFocusableElements(dialogRef.current);
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable.at(-1)!;
    const active = document.activeElement;
    // From the dialog itself or a tabIndex=-1 element in it, native Tab could leave the dialog,
    // so move to the neighbouring candidate in document order, wrapping at the edges.
    if (!focusable.includes(active as HTMLElement)) {
      event.preventDefault();
      const neighbour =
        active && dialogRef.current?.contains(active) ? adjacentCandidate(focusable, active, event.shiftKey) : undefined;
      (neighbour ?? (event.shiftKey ? last : first)).focus();
      return;
    }

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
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

function adjacentCandidate(focusable: HTMLElement[], from: Element, backwards: boolean): HTMLElement | undefined {
  if (!backwards) {
    // Descendants count as following, so from the dialog root this is the first candidate.
    return focusable.find((candidate) => (from.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  }
  return focusable
    .filter((candidate) => {
      const position = from.compareDocumentPosition(candidate);
      return (position & Node.DOCUMENT_POSITION_PRECEDING) !== 0 && (position & Node.DOCUMENT_POSITION_CONTAINS) === 0;
    })
    .at(-1);
}

function getFocusableElements(dialog: HTMLElement | null): HTMLElement[] {
  if (!dialog) {
    return [];
  }

  // `:disabled` also covers controls inside a disabled fieldset, which have no `disabled` attribute.
  const enabled = Array.from(
    dialog.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter((element) => !element.matches(":disabled"));

  // Tab stops once per radio group, on its checked radio (or its first one when none is checked).
  return enabled.filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name) {
      return true;
    }
    const group = enabled.filter(
      (other): other is HTMLInputElement =>
        other instanceof HTMLInputElement && other.type === "radio" && other.name === element.name
    );
    return element === (group.find((radio) => radio.checked) ?? group[0]);
  });
}

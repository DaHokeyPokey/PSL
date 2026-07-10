import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

interface ConfirmationDialogProps {
  actions: ReactNode;
  children: ReactNode;
  closeAriaLabel?: string;
  headingId: string;
  isOpen: boolean;
  isPending?: boolean;
  onClose?: () => void;
  title: ReactNode;
}

export function ConfirmationDialog({
  actions,
  children,
  closeAriaLabel,
  headingId,
  isOpen,
  isPending = false,
  onClose,
  title
}: ConfirmationDialogProps) {
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = getFocusableElements(dialogRef.current);
    (focusable[0] ?? dialogRef.current)?.focus();

    return () => opener?.focus();
  }, [isOpen]);

  if (!isOpen) {
    return null;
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
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-busy={isPending || undefined}
        aria-labelledby={headingId}
        aria-modal="true"
        className="psl-vault-modal"
        onKeyDown={handleKeyDown}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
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
        <div className="psl-vault-confirmation-copy">{children}</div>
        <div className="psl-vault-confirmation-actions">{actions}</div>
      </section>
    </div>
  );
}

function getFocusableElements(dialog: HTMLElement | null): HTMLElement[] {
  if (!dialog) {
    return [];
  }

  return Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  );
}

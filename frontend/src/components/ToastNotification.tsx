import { useEffect, useRef, useState, type ReactNode } from "react";

export type ToastTone = "success" | "info" | "warning" | "danger";

interface ToastNotificationProps {
  children: ReactNode;
  durationMs?: number;
  onDismiss?: () => void;
  tone?: ToastTone;
}

const DEFAULT_TOAST_DURATION_MS = 5000;

export function ToastNotification({
  children,
  durationMs = DEFAULT_TOAST_DURATION_MS,
  onDismiss,
  tone = "info"
}: ToastNotificationProps) {
  const [isVisible, setIsVisible] = useState(true);
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    setIsVisible(true);
  }, [children, tone]);

  function dismiss() {
    setIsVisible(false);
    onDismissRef.current?.();
  }

  useEffect(() => {
    if (durationMs <= 0) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      dismiss();
    }, durationMs);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [children, durationMs]);

  if (!isVisible) {
    return null;
  }

  return (
    <div className={`psl-toast-notification psl-toast-notification-${tone}`} role="status" aria-live="polite">
      <span>{children}</span>
      <button
        aria-label="Dismiss notification"
        className="psl-toast-dismiss-button"
        onClick={dismiss}
        type="button"
      >
        x
      </button>
    </div>
  );
}

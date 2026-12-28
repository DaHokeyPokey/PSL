import { AlertCircle } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";

import { ApiClientError } from "../../api/client";

export const PASSWORD_HELP =
  "Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.";

// A password's length as the server counts it (check_password_strength, auth/passwords.py): an emoji is one, not two.
export function passwordLength(password: string): number {
  return [...password].length;
}

// Each refused field's reason, by the field's name in the request.
export type FieldErrors = Partial<Record<string, string>>;

export function formErrorMessage(error: unknown): string {
  return error instanceof ApiClientError
    ? error.userMessage
    : "We could not complete that request. Please try again.";
}

// Whether the server's details name this field: each one's loc ends with it (_safe_validation_errors, core/errors.py).
function namesField(error: unknown, field: string): boolean {
  const details = error instanceof ApiClientError && error.code === "validation_error" ? error.error?.details : null;
  return (
    Array.isArray(details) &&
    details.some((detail: { loc?: unknown } | null) => Array.isArray(detail?.loc) && detail.loc.at(-1) === field)
  );
}

// The link's own token was refused, so no change to the form can help.
export function isLinkRefused(error: unknown, tokenField: string): boolean {
  return (
    (error instanceof ApiClientError && error.code === "invalid_or_expired_token") || namesField(error, tokenField)
  );
}

// The reasons for the fields a refusal names, for the form to mark. One that names none is thrown, so the confirm step
// shows it. Takes each field's reason in the form's order.
export function refusedFields(error: unknown, reasons: Record<string, string>): FieldErrors {
  if (error instanceof ApiClientError && error.code === "password_policy_failed") {
    return { password: error.userMessage };
  }
  const refused = Object.entries(reasons).filter(([field]) => namesField(error, field));
  if (refused.length === 0) {
    throw new Error(formErrorMessage(error));
  }
  return Object.fromEntries(refused);
}

// Why a form was refused, at the top of its card.
export function AuthAlert({ children, ...line }: ComponentProps<"p">) {
  return (
    <p {...line} className="psl-match-inline is-error psl-auth-alert" role="alert">
      <AlertCircle aria-hidden="true" size={16} />
      {children}
    </p>
  );
}

// The line at the top of a form with marked fields. New errors put the focus on the first one.
export function MarkedFieldsAlert({ errors }: { errors: FieldErrors }) {
  const alertRef = useRef<HTMLParagraphElement>(null);
  const count = Object.keys(errors).length;

  useEffect(() => {
    alertRef.current?.closest("form")?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  if (count === 0) {
    return null;
  }
  return (
    <AuthAlert ref={alertRef}>
      {count === 1 ? "Fix the marked field." : `Fix the ${count} marked fields.`}
    </AuthAlert>
  );
}

interface AuthFieldProps extends ComponentProps<"input"> {
  // A .psl-auth-field-action link beside the label. The keyboard reaches it after the field.
  action?: ReactNode;
  // Why it was refused; takes the help's place and marks the field.
  error?: string;
  help?: string;
  id: string;
  label: string;
}

export function AuthField({ action, error, help, id, label, ...input }: AuthFieldProps) {
  const note = error ?? help;
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="control">
        <input
          {...input}
          aria-describedby={note ? `${id}-help` : input["aria-describedby"]}
          aria-invalid={error ? true : input["aria-invalid"]}
          className={error ? "input is-refused" : "input"}
          id={id}
        />
      </div>
      {note ? (
        <p className={error ? "help psl-field-reason" : "help"} id={`${id}-help`}>
          {note}
        </p>
      ) : null}
      {action}
    </div>
  );
}

import { useState, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { loginUser } from "../api/auth";
import {
  AuthAlert,
  AuthField,
  formErrorMessage,
  MarkedFieldsAlert,
  passwordLength,
  type FieldErrors
} from "../features/auth/authForm";
import type { CurrentUserSession } from "../types/auth";

interface SignInFormProps extends Omit<ComponentProps<"form">, "onSubmit"> {
  // Above the fields, such as Log in's heading.
  children?: ReactNode;
  // Under the Log in button.
  footer?: ReactNode;
  // Starts the ids of the fields and the refusal line, unique on the page.
  idPrefix: string;
  // Whether a sign-in request is out, for controls beside the form that must wait for its answer.
  onPendingChange?: (isPending: boolean) => void;
  // The server's answer to a sign-in it took.
  onSignedIn: (session: CurrentUserSession) => void;
  // A link beside the Password label, such as Log in's "Forgot your password?".
  passwordAction?: ReactNode;
}

// The one sign-in form: the Log in page's card, and the sign-in step over a page whose session ended (#939).
export function SignInForm({
  children,
  footer,
  idPrefix,
  onPendingChange,
  onSignedIn,
  passwordAction,
  ...form
}: SignInFormProps) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmittingState] = useState(false);
  const errorId = `${idPrefix}-error`;

  function setIsSubmitting(isPending: boolean) {
    setIsSubmittingState(isPending);
    onPendingChange?.(isPending);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});

    if (!identifier.trim() || !password) {
      setErrorMessage("Enter your email or username and password.");
      return;
    }
    // Said here, not cut by a maxLength: a pasted password cut short would come back as a wrong one (#752).
    if (passwordLength(password) > 128) {
      setFieldErrors({ password: "PSL passwords have 128 characters at most, and this one is longer." });
      return;
    }

    setIsSubmitting(true);
    try {
      onSignedIn(await loginUser({ identifier, password }));
    } catch (error) {
      setErrorMessage(formErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form {...form} aria-busy={isSubmitting} onSubmit={handleSubmit}>
      {children}
      <MarkedFieldsAlert errors={fieldErrors} />
      {errorMessage ? <AuthAlert id={errorId}>{errorMessage}</AuthAlert> : null}

      <AuthField
        aria-invalid={Boolean(errorMessage)}
        autoComplete="username"
        help="Use your PSL username or account email."
        id={`${idPrefix}-identifier`}
        label="Username or email"
        maxLength={320}
        onChange={(event) => setIdentifier(event.target.value)}
        placeholder="Planeswalker name"
        type="text"
        value={identifier}
      />

      <AuthField
        action={passwordAction}
        aria-describedby={errorMessage ? errorId : undefined}
        aria-invalid={Boolean(errorMessage)}
        autoComplete="current-password"
        error={fieldErrors.password}
        id={`${idPrefix}-password`}
        label="Password"
        onChange={(event) => setPassword(event.target.value)}
        placeholder="Password"
        type="password"
        value={password}
      />

      <button className="button is-primary psl-button-wide" disabled={isSubmitting} type="submit">
        {isSubmitting ? "Logging in" : "Log in"}
      </button>
      {footer}
    </form>
  );
}

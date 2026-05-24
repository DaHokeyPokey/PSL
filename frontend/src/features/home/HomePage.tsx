import { Link } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";

export function HomePage() {
  const session = useAuthSession();

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">
          Progressive Sealed League
        </p>
        <h1>Home</h1>
        <HomeBody />
      </div>
      {session.status === "unauthenticated" ? (
        <Link className="button is-primary" to="/login">
          Log in
        </Link>
      ) : null}
    </section>
  );
}

function HomeBody() {
  const session = useAuthSession();

  if (session.status === "loading") {
    return <p>Preparing your home view.</p>;
  }

  if (session.status === "authenticated") {
    return (
      <p>
        Your league dashboard foundation is ready. League, invite, and match widgets will
        arrive in later approved tasks.
      </p>
    );
  }

  if (session.status === "unverified") {
    return <p>Check your email verification before continuing into PSL.</p>;
  }

  if (session.status === "disabled") {
    return <p>This account cannot access PSL.</p>;
  }

  if (session.status === "error") {
    return <p>Session status is unavailable right now.</p>;
  }

  return <p>Sign in to continue to your PSL home.</p>;
}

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
    </section>
  );
}

function HomeBody() {
  const session = useAuthSession();

  if (session.status === "authenticated") {
    return (
      <p>
        Your league dashboard foundation is ready. League, invite, and match widgets will
        arrive in later approved tasks.
      </p>
    );
  }

  return <p>Preparing your home view.</p>;
}

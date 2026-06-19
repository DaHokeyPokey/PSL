import { Link } from "react-router-dom";

interface AuthPlaceholderPageProps {
  description?: string;
  intent: string;
  title: string;
}

export function AuthPlaceholderPage({
  description,
  intent,
  title
}: AuthPlaceholderPageProps) {
  return (
    <section className="section psl-page-section psl-auth-page">
      <div className="box psl-auth-form arcane-card has-text-centered">
        <h1 className="title is-3 login-form-title">{title}</h1>
        <p className="subtitle login-slogan">
          {description ?? `The ${intent} will be implemented in the next approved auth UI task.`}
        </p>
        <Link className="button is-primary psl-login-button login-button" to="/login">
          Back to log in
        </Link>
      </div>
    </section>
  );
}

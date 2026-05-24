interface AuthPlaceholderPageProps {
  intent: string;
  title: string;
}

export function AuthPlaceholderPage({ intent, title }: AuthPlaceholderPageProps) {
  return (
    <section className="section psl-page-section">
      <div className="content">
        <h1>{title}</h1>
        <p>The {intent} will be implemented in the next approved auth UI task.</p>
      </div>
    </section>
  );
}

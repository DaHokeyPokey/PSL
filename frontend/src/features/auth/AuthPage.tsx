import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { isViewerWindowPath, ViewerWindowFrame, viewerWindowTitle } from "../../app/viewerWindows";

type CrestSize = "large" | "small";

interface AuthPageProps {
  // One .psl-auth-card.
  children: ReactNode;
  crest?: CrestSize;
}

export function AuthCrest({ size }: { size: CrestSize }) {
  return (
    <img
      alt="PSL league symbol"
      className={`psl-auth-crest is-${size}`}
      height="320"
      src="/psl-symbol.png"
      width="320"
    />
  );
}

// The one layout of the sign-in pages, their result pages, the session screens and Page not found (#750): one centered
// card, on the sign-in forms with the league's crest above it. A window keeps its frame around the card instead (#753).
export function AuthPage({ children, crest }: AuthPageProps) {
  const { pathname } = useLocation();
  if (isViewerWindowPath(pathname)) {
    return <ViewerWindowFrame title={viewerWindowTitle(pathname)}>{children}</ViewerWindowFrame>;
  }
  return (
    <section className="psl-auth-page">
      {crest ? <AuthCrest size={crest} /> : null}
      {children}
    </section>
  );
}

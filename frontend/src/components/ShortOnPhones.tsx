import type { ReactNode } from "react";

// The full text, and the shorter one phones show in its place; screen readers hear the full text everywhere. For Home
// (#791), the Season page (#785) and the Match page's steps (#792). A null short leaves the text as it is.
export function ShortOnPhones({ children, short }: { children: ReactNode; short: ReactNode | null }) {
  return short === null ? (
    children
  ) : (
    <>
      <span className="psl-text-long">{children}</span>
      <span aria-hidden="true" className="psl-text-short">
        {short}
      </span>
    </>
  );
}

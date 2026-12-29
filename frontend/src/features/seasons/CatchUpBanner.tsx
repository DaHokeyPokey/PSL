import type { ReactNode } from "react";

// Shown on the Season page, in its mockup's red strip (#785), and the commissioner portal while a season is in
// catch-up (#292).
export function CatchUpBanner({ children }: { children?: ReactNode }) {
  return (
    <p className="notification is-warning is-light psl-catch-up-banner">
      This season is in catch-up. Enter past weeks, results and Weekly Adds, then finish catch-up.
      {children}
    </p>
  );
}

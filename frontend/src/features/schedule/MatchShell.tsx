import type { ReactNode } from "react";

// The match page's frame: its one h2 stays the same element from loading to loaded, so its title fills in place (#687).
// While the page's code still loads there is no title, as the page's own h2 comes with it (#792).
export function MatchShell({ busy = false, children, title }: { busy?: boolean; children: ReactNode; title?: string }) {
  return (
    <section aria-busy={busy} className="section psl-page-section">
      <div className="psl-match-shell">
        {title === undefined ? null : (
          <h2 className="is-sr-only" id="match-band-heading">
            {title}
          </h2>
        )}
        {children}
      </div>
    </section>
  );
}

// The page's loading lines, while its code loads and then its match (#734, #792).
export function MatchLoading() {
  return (
    <>
      <div aria-hidden="true" className="psl-match-loading">
        <span className="psl-skeleton" />
        <span className="psl-skeleton" />
        <span className="psl-skeleton" />
      </div>
      <p className="is-sr-only" role="status">
        Loading match…
      </p>
    </>
  );
}

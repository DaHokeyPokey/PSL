import type { ReactNode } from "react";

interface VaultCardResultSurfaceProps<TItem> {
  beforeContent?: ReactNode;
  className: string;
  fallback: ReactNode;
  hasResults: boolean;
  items: readonly TItem[];
  renderItem: (item: TItem) => ReactNode;
  // Replaces the card grid, e.g. with a table; fallback handling stays shared.
  renderResults?: (items: readonly TItem[]) => ReactNode;
}

export function VaultCardResultSurface<TItem>({
  beforeContent,
  className,
  fallback,
  hasResults,
  items,
  renderItem,
  renderResults
}: VaultCardResultSurfaceProps<TItem>) {
  return (
    <div className={className}>
      {beforeContent}
      {hasResults ? (
        renderResults ? (
          renderResults(items)
        ) : (
          <div className="psl-vault-search-card-grid">{items.map(renderItem)}</div>
        )
      ) : (
        fallback
      )}
    </div>
  );
}

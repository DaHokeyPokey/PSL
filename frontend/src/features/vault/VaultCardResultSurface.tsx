import type { ReactNode } from "react";

interface VaultCardResultSurfaceProps<TItem> {
  beforeContent?: ReactNode;
  className: string;
  fallback: ReactNode;
  hasResults: boolean;
  items: readonly TItem[];
  renderItem: (item: TItem) => ReactNode;
}

export function VaultCardResultSurface<TItem>({
  beforeContent,
  className,
  fallback,
  hasResults,
  items,
  renderItem
}: VaultCardResultSurfaceProps<TItem>) {
  return (
    <div className={className}>
      {beforeContent}
      {hasResults ? (
        <div className="psl-vault-search-card-grid">{items.map(renderItem)}</div>
      ) : (
        fallback
      )}
    </div>
  );
}

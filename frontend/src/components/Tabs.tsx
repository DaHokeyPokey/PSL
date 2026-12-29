import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
}

export function tabId(idPrefix: string, id: string): string {
  return `${idPrefix}-tab-${id}`;
}

// The one panel the tabs show; the open tab names it.
export function tabPanelId(idPrefix: string): string {
  return `${idPrefix}-tab-panel`;
}

const KEY_STEPS: Record<string, (index: number, count: number) => number> = {
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  ArrowRight: (index, count) => (index + 1) % count,
  End: (_index, count) => count - 1,
  Home: () => 0
};

// A row of underlined tabs, an ARIA tablist (#707): the arrow keys, Home and End move to a tab and open it. Only the
// open tab is in the Tab order. On a phone the row scrolls sideways, and the open tab scrolls into view.
export function Tabs<T extends string>({
  className,
  idPrefix,
  label,
  onSelect,
  selected,
  tabs
}: {
  className?: string;
  idPrefix: string;
  label: string;
  onSelect: (id: T) => void;
  selected: T;
  tabs: readonly TabItem<T>[];
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    // Only a row that overflows scrolls; a wide screen's page never moves.
    if (list && list.scrollWidth > list.clientWidth) {
      list.querySelector(`#${tabId(idPrefix, selected)}`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [idPrefix, selected]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = KEY_STEPS[event.key];
    if (!step) {
      return;
    }
    event.preventDefault();
    const next = tabs[step(Math.max(0, tabs.findIndex((tab) => tab.id === selected)), tabs.length)];
    listRef.current?.querySelector<HTMLElement>(`#${tabId(idPrefix, next.id)}`)?.focus();
    onSelect(next.id);
  }

  return (
    <div
      aria-label={label}
      className={className ? `psl-tabs ${className}` : "psl-tabs"}
      onKeyDown={handleKeyDown}
      ref={listRef}
      role="tablist"
    >
      {tabs.map((tab) => (
        <button
          aria-controls={tabPanelId(idPrefix)}
          aria-selected={tab.id === selected}
          className="psl-tab"
          id={tabId(idPrefix, tab.id)}
          key={tab.id}
          onClick={() => onSelect(tab.id)}
          role="tab"
          tabIndex={tab.id === selected ? 0 : -1}
          type="button"
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

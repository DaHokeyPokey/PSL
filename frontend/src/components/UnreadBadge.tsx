// The unread count on Home's Profile tile and Notifications card and on the top bar's Profile link (#697).

// Only the first page of unread notifications is loaded, so more than that shows as "25+" (#641); "" when none.
export function unreadBadgeCount(items: readonly unknown[], hasMore: boolean): string {
  return items.length === 0 ? "" : `${items.length}${hasMore ? "+" : ""}`;
}

// "1 unread notification", "25+ unread notifications".
export function unreadNotificationsText(count: string): string {
  return `${count} unread notification${count === "1" ? "" : "s"}`;
}

export function UnreadBadge({ count }: { count: string }) {
  if (!count) {
    return null;
  }
  // A screen reader skips a plain span's aria-label, so the count is read from hidden words (#684).
  return (
    <span className="psl-home-badge">
      <span aria-hidden="true">{count}</span>
      <span className="is-sr-only">{unreadNotificationsText(count)}</span>
    </span>
  );
}

import { listNotifications } from "../../api/seasons";
import { unreadBadgeCount } from "../../components/UnreadBadge";

// The Notifications tab's count (#707): the first unread page, so "25+" over a page, as Home and the user menu count.
// Its own module so app tests, which queue fetch responses in call order, can leave it out (tests/setup.ts).
export async function loadProfileUnreadBadge(): Promise<string> {
  const { items, pagination } = await listNotifications({ status: "unread" });
  return unreadBadgeCount(items, pagination.hasMore);
}

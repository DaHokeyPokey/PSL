import { Fragment } from "react";

import { formatLogTime, formatRelativeTime } from "../app/formatTime";

// One message in a notification list, the mockups' .nrow (#707; was Home's list row and Profile's item): an unread dot
// where the list marks them, the bold line, its other lines, and a short time ("2h", "Sat", "Dec 8") with the full time
// in its title. The dot is for the eye; a screen reader hears "Unread" first (#697).
export function NotificationItem({
  createdAt,
  isUnread,
  lines = [],
  now,
  title
}: {
  createdAt: string | null;
  // Left out where the list has no dots, as on Home.
  isUnread?: boolean;
  lines?: readonly (string | null)[];
  now: number;
  title: string;
}) {
  // The spaces between the parts keep the words apart for a screen reader and in a row's text; the grid drops them.
  return (
    <>
      {isUnread === undefined ? null : (
        <span className={isUnread ? "psl-notification-dot" : "psl-notification-dot is-read"}>
          {isUnread ? <span className="is-sr-only">Unread</span> : null}
        </span>
      )}
      {isUnread === undefined ? null : " "}
      <span className="psl-notification-item-copy">
        <span className="psl-notification-item-title">{title}</span>
        {lines.map((line, index) =>
          line ? (
            <Fragment key={index}>
              {" "}
              <span className="psl-notification-item-line">{line}</span>
            </Fragment>
          ) : null
        )}
      </span>
      {createdAt ? (
        <>
          {" "}
          <time dateTime={createdAt} title={formatLogTime(createdAt)}>
            {formatRelativeTime(createdAt, now)}
          </time>
        </>
      ) : null}
    </>
  );
}

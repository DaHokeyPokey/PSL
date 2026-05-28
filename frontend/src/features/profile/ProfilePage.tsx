import { Archive, Check, ExternalLink, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  SeasonNotification,
  approveSeasonJoinRequest,
  archiveNotification,
  listNotifications,
  markNotificationRead
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";

export function ProfilePage() {
  const session = useAuthSession();

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">
          Progressive Sealed League
        </p>
        <h1>Profile</h1>
        {session.status === "authenticated" ? (
          <p>
            {session.user.displayName ?? session.user.username}, manage season notifications and
            pending actions from here.
          </p>
        ) : null}
      </div>
      <ProfileNotifications />
    </section>
  );
}

function ProfileNotifications() {
  const [notifications, setNotifications] = useState<SeasonNotification[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    void listNotifications({ status: "unread" })
      .then((response) => {
        if (isMounted) {
          setNotifications(response.items);
          setError(null);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeProfileError(caught, "We could not load notifications."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  async function handleMarkRead(notificationId: string) {
    try {
      const updated = await markNotificationRead(notificationId);
      setNotifications((current) =>
        current.map((notification) =>
          notification.id === updated.id ? updated : notification
        )
      );
    } catch (caught) {
      setError(safeProfileError(caught, "We could not update this notification."));
    }
  }

  async function handleArchive(notificationId: string) {
    try {
      const updated = await archiveNotification(notificationId);
      setNotifications((current) =>
        current.map((notification) =>
          notification.id === updated.id ? updated : notification
        )
      );
    } catch (caught) {
      setError(safeProfileError(caught, "We could not archive this notification."));
    }
  }

  async function handleApproveJoinRequest(notification: SeasonNotification) {
    if (!notification.seasonId || !notification.resourceId) {
      setError("We could not identify this join request.");
      return;
    }

    setError(null);
    setSuccess(null);
    try {
      await approveSeasonJoinRequest(notification.seasonId, notification.resourceId);
      setSuccess("Join request approved.");
    } catch (caught) {
      setError(safeProfileError(caught, "We could not approve this join request."));
    }
  }

  return (
    <section className="box psl-tool-panel" aria-labelledby="profile-notifications-heading">
      <div className="level">
        <div className="level-left">
          <h2 className="title is-5" id="profile-notifications-heading">
            Notifications
          </h2>
        </div>
        <div className="level-right">
          <span className="tag is-light">{notifications.length} unread</span>
        </div>
      </div>

      {isLoading ? (
        <div className="notification is-info is-light" role="status">
          Loading notifications...
        </div>
      ) : null}
      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {success ? (
        <div className="notification is-success is-light" role="status">
          {success}
        </div>
      ) : null}
      {!isLoading && notifications.length === 0 ? (
        <p className="has-text-grey">No unread notifications.</p>
      ) : null}
      <div className="psl-result-list">
        {notifications.map((notification) => (
          <article
            aria-label={notification.title}
            className="box psl-result-item"
            key={notification.id}
            role="region"
          >
            <div>
              <h3 className="title is-6">{notification.title}</h3>
              {notification.body ? <p>{notification.body}</p> : null}
              {notification.type === "season_invite" ? (
                <p className="is-size-7 has-text-grey">
                  Open the invite email link to accept or decline.
                </p>
              ) : null}
            </div>
            <div className="psl-action-column">
              {notification.seasonId ? (
                <Link
                  className="button is-small is-light"
                  to={`/seasons/${encodeURIComponent(notification.seasonId)}`}
                >
                  <ExternalLink aria-hidden="true" size={16} />
                  <span>View season</span>
                </Link>
              ) : null}
              {notification.resourceType === "season_join_request" ? (
                <button
                  className="button is-small is-primary"
                  onClick={() => handleApproveJoinRequest(notification)}
                  type="button"
                >
                  <UserCheck aria-hidden="true" size={16} />
                  <span>Approve join request</span>
                </button>
              ) : null}
              {notification.status === "unread" ? (
                <button
                  className="button is-small is-primary is-light"
                  onClick={() => handleMarkRead(notification.id)}
                  type="button"
                >
                  <Check aria-hidden="true" size={16} />
                  <span>Mark read</span>
                </button>
              ) : null}
              <button
                className="button is-small is-light"
                onClick={() => handleArchive(notification.id)}
                type="button"
              >
                <Archive aria-hidden="true" size={16} />
                <span>Archive</span>
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function safeProfileError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}

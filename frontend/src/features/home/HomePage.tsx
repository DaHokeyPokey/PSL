import { Archive, Check, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import {
  LeagueNotification,
  archiveNotification,
  listNotifications,
  markNotificationRead
} from "../../api/leagues";
import { useAuthSession } from "../../app/AuthSessionContext";
import { safeLeagueError } from "../leagues/LeagueCreatePage";

export function HomePage() {
  const session = useAuthSession();

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">
          Progressive Sealed League
        </p>
        <h1>Home</h1>
        <HomeBody />
      </div>
    </section>
  );
}

function HomeBody() {
  const session = useAuthSession();

  if (session.status === "authenticated") {
    return (
      <>
        <p>Manage league invites and notifications from your PSL dashboard.</p>
        <HomeNotifications />
      </>
    );
  }

  return <p>Preparing your home view.</p>;
}

function HomeNotifications() {
  const [notifications, setNotifications] = useState<LeagueNotification[]>([]);
  const [error, setError] = useState<string | null>(null);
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
          setError(safeLeagueError(caught, "We could not load notifications."));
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
      setError(safeLeagueError(caught, "We could not update this notification."));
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
      setError(safeLeagueError(caught, "We could not archive this notification."));
    }
  }

  return (
    <section className="box psl-tool-panel" aria-labelledby="home-notifications-heading">
      <div className="level">
        <div className="level-left">
          <h2 className="title is-5" id="home-notifications-heading">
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
      {!isLoading && notifications.length === 0 ? (
        <p className="has-text-grey">No unread notifications.</p>
      ) : null}
      <div className="psl-result-list">
        {notifications.map((notification) => (
          <article className="box psl-result-item" key={notification.id}>
            <div>
              <h3 className="title is-6">{notification.title}</h3>
              {notification.body ? <p>{notification.body}</p> : null}
              {notification.type === "league_invite" ? (
                <p className="is-size-7 has-text-grey">
                  Open the invite email link to accept or decline.
                </p>
              ) : null}
            </div>
            <div className="psl-action-column">
              {notification.leagueId ? (
                <Link
                  className="button is-small is-light"
                  to={`/leagues/${encodeURIComponent(notification.leagueId)}`}
                >
                  <ExternalLink aria-hidden="true" size={16} />
                  <span>View league</span>
                </Link>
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

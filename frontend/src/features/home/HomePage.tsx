import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { loadProfile, type ProfileCurrentSeason } from "../../api/profile";
import { listNotifications } from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission
} from "../../auth/permissions";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";

interface HomeCard {
  description: string;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string | null;
  state?: { seasonName: string | null };
  title: string;
  unreadCount?: number;
}

export function HomePage() {
  const session = useAuthSession();
  const [seasonCard, setSeasonCard] = useState<Pick<HomeCard, "description" | "path" | "state">>({
    description: "Finding your current season entry point.",
    path: null,
    state: undefined
  });
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;

    void loadProfile()
      .then((profile) => {
        if (!isMounted) {
          return;
        }

        setSeasonCard({
          description: seasonCardDescription(profile.currentSeason),
          path: currentSeasonPath(profile.currentSeason),
          state: { seasonName: profile.currentSeason.seasonName }
        });
      })
      .catch(() => {
        if (isMounted) {
          setSeasonCard({
            description: "Season details are not available right now.",
            path: null,
            state: undefined
          });
        }
      });

    void listNotifications({ status: "unread" })
      .then((response) => {
        if (isMounted) {
          setUnreadNotificationCount(response.items.length);
        }
      })
      .catch(() => {
        if (isMounted) {
          setUnreadNotificationCount(0);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session.status]);

  if (session.status !== "authenticated") {
    return null;
  }

  const canUseCommissionerPortal = hasAnyPermission(
    session.user.permissions,
    COMMISSIONER_PORTAL_PERMISSIONS
  ) || hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const canUseAdminPortal = hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const cards: HomeCard[] = [
    {
      description: "View your player identity, stats, and league standing.",
      manaIcon: "ms-w",
      manaClass: "mana-white",
      path: "/profile",
      title: "Profile",
      unreadCount: unreadNotificationCount
    },
    {
      description: seasonCard.description,
      manaIcon: "ms-u",
      manaClass: "mana-blue",
      path: seasonCard.path,
      state: seasonCard.state,
      title: "Season / Playoffs"
    },
    {
      description: "Manage your card pool, build decks, and tune your league list.",
      manaIcon: "ms-r",
      manaClass: "mana-red",
      path: "/vault",
      title: "Vault / Deck Builder"
    },
    {
      description: "The graveyard is still face down while the archive spell is on the stack.",
      manaIcon: "ms-g",
      manaClass: "mana-green",
      path: "/history",
      title: "History"
    }
  ];

  if (canUseCommissionerPortal) {
    cards.push({
      description: "Commander-level tools for rules, seasons, players, and rulings.",
      manaIcon: "ms-c",
      manaClass: "mana-commander",
      path: "/commissioner",
      title: "Commissioner"
    });
  }

  if (canUseAdminPortal) {
    cards.push({
      description: "Planeswalker-level access for users, roles, settings, and system tools.",
      manaIcon: "ms-planeswalker",
      manaClass: "mana-planeswalker",
      path: "/admin",
      title: "Admin"
    });
  }

  const topRowCards = cards.slice(0, 4);
  const bottomRowCards = cards.slice(4);

  return (
    <section className="section psl-page-section psl-home-page">
      <div className="psl-home-hero">
        <h1 className="is-sr-only">Progressive Sealed League</h1>
        <div className="psl-home-hero-logo-frame">
          <img
            alt="PSL league symbol"
            className="psl-home-hero-logo"
            height="320"
            src="/psl-symbol.png"
            width="320"
          />
        </div>
        <p className="subtitle league-subtitle">
          Build your Deck. Battle each season. Become a legend.
        </p>
      </div>

      <div className="psl-home-card-grid">
        <div className="psl-home-card-row psl-home-card-row-top">
          {topRowCards.map((card) => (
            <HomeFeatureCard card={card} key={card.title} />
          ))}
        </div>
        {bottomRowCards.length > 0 ? (
          <div className="psl-home-card-row psl-home-card-row-bottom">
            {bottomRowCards.map((card) => (
              <HomeFeatureCard card={card} key={card.title} />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function HomeFeatureCard({ card }: { card: HomeCard }) {
  const content = (
    <>
      <span className="psl-home-card-heading">
        <MagicSymbol className={`psl-home-card-symbol ${card.manaClass}`} symbolClass={card.manaIcon} />
        <span className="psl-home-card-title">{card.title}</span>
        {card.unreadCount && card.unreadCount > 0 ? (
          <span
            aria-label={`${card.unreadCount} unread notifications`}
            className="psl-home-card-notification-badge"
          >
            {card.unreadCount}
          </span>
        ) : null}
      </span>
      <span className="psl-home-card-copy">{card.description}</span>
    </>
  );

  if (card.path === null) {
    return (
      <article aria-disabled="true" className={`psl-home-card psl-home-card-disabled ${card.manaClass}`}>
        {content}
      </article>
    );
  }

  return (
    <Link className={`psl-home-card ${card.manaClass}`} state={card.state} to={card.path}>
      {content}
    </Link>
  );
}

function currentSeasonPath(currentSeason: ProfileCurrentSeason): string | null {
  if (
    (currentSeason.state === "current" || currentSeason.state === "upcoming") &&
    currentSeason.seasonId
  ) {
    return `/seasons/${currentSeason.seasonId}`;
  }

  return null;
}

function seasonCardDescription(currentSeason: ProfileCurrentSeason): string {
  if (currentSeason.state === "current") {
    return `Track rounds, standings, and the live playoff race for ${
      currentSeason.seasonName ?? "your active season"
    }.`;
  }

  if (currentSeason.state === "upcoming") {
    return `Review the launch details for ${
      currentSeason.seasonName ?? "your upcoming season"
    } before round one begins.`;
  }

  return currentSeason.message ?? "No current or upcoming season is linked to your profile yet.";
}

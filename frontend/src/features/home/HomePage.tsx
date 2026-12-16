import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { loadProfile, type ProfileCurrentSeason } from "../../api/profile";
import { listNotifications } from "../../api/seasons";
import { currentOrUpcomingSeason, useAuthSession } from "../../app/AuthSessionContext";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission
} from "../../auth/permissions";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";

interface HomeCard {
  actionLabel?: string;
  description: string;
  isPrimary?: boolean;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string | null;
  state?: { seasonName: string | null };
  status?: "error" | "loading" | "unavailable";
  title: string;
  unreadBadge?: string;
}

export function HomePage() {
  const session = useAuthSession();
  const [seasonCard, setSeasonCard] = useState<
    Pick<HomeCard, "actionLabel" | "description" | "path" | "state" | "status" | "title">
  >({
    actionLabel: "Loading current season",
    description: "Finding your current season entry point.",
    path: null,
    state: undefined,
    status: "loading",
    title: "Current season"
  });
  const [unreadNotificationBadge, setUnreadNotificationBadge] = useState("");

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

        const season = currentOrUpcomingSeason(profile.currentSeason);
        const path = season ? `/seasons/${season.seasonId}` : null;
        const title = profile.currentSeason.seasonName ?? seasonCardTitle(profile.currentSeason);

        setSeasonCard({
          actionLabel: path === null ? undefined : `Continue ${title}`,
          description: seasonCardDescription(profile.currentSeason),
          path,
          state: { seasonName: profile.currentSeason.seasonName },
          status: path === null ? "unavailable" : undefined,
          title
        });
      })
      .catch(() => {
        if (isMounted) {
          setSeasonCard({
            actionLabel: undefined,
            description: "Season details are not available right now. Try again later.",
            path: null,
            state: undefined,
            status: "error",
            title: "Season unavailable"
          });
        }
      });

    void listNotifications({ status: "unread" })
      .then(({ items, pagination }) => {
        if (isMounted) {
          // Only the first page is loaded, so more than that shows as "25+" (#641).
          setUnreadNotificationBadge(items.length === 0 ? "" : `${items.length}${pagination.hasMore ? "+" : ""}`);
        }
      })
      .catch(() => {
        if (isMounted) {
          setUnreadNotificationBadge("");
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
  const primarySeasonCard: HomeCard = {
    ...seasonCard,
    isPrimary: true,
    manaIcon: "ms-u",
    manaClass: "mana-blue"
  };
  const cards: HomeCard[] = [
    {
      description: "View your player identity, stats, and league standing.",
      manaIcon: "ms-w",
      manaClass: "mana-white",
      path: "/profile",
      title: "Profile",
      unreadBadge: unreadNotificationBadge
    },
    {
      description: "Manage your card pool, build decks, and tune your league list.",
      manaIcon: "ms-r",
      manaClass: "mana-red",
      path: "/vault",
      title: "Vault / Deck Builder"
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

      <nav aria-label="League destinations" className="psl-home-card-grid">
        <HomeFeatureCard card={primarySeasonCard} />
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
      </nav>
    </section>
  );
}

function HomeFeatureCard({ card }: { card: HomeCard }) {
  const className = `psl-home-card ${card.isPrimary ? "psl-home-card-primary " : ""}${card.manaClass}`;
  const content = (
    <>
      {card.isPrimary ? <span className="psl-home-card-eyebrow">Current season</span> : null}
      <span className="psl-home-card-heading">
        <MagicSymbol className={`psl-home-card-symbol ${card.manaClass}`} symbolClass={card.manaIcon} />
        <span className="psl-home-card-title">{card.title}</span>
        {card.unreadBadge ? (
          // A screen reader skips a plain span's aria-label, so the count is read from hidden words (#684).
          <span className="psl-home-card-notification-badge">
            <span aria-hidden="true">{card.unreadBadge}</span>
            <span className="is-sr-only">
              {`${card.unreadBadge} unread notification${card.unreadBadge === "1" ? "" : "s"}`}
            </span>
          </span>
        ) : null}
      </span>
      <span className="psl-home-card-copy">{card.description}</span>
      {card.actionLabel ? <span className="psl-home-card-action">{card.actionLabel}</span> : null}
    </>
  );

  if (card.path === null) {
    return (
      <article
        aria-disabled="true"
        className={`${className} psl-home-card-disabled`}
        role={card.status === "error" ? "alert" : card.status === "loading" ? "status" : undefined}
      >
        {content}
      </article>
    );
  }

  return (
    <Link aria-label={card.actionLabel} className={className} state={card.state} to={card.path}>
      {content}
    </Link>
  );
}

function seasonCardTitle(currentSeason: ProfileCurrentSeason): string {
  return currentSeason.state === "upcoming" ? "Upcoming season" : "Current season";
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

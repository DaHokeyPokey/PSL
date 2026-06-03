import { Link } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission
} from "../../auth/permissions";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";

const LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY = "psl-last-commissioner-portal-path";
const COMMISSIONER_PORTAL_PATH_PATTERN =
  /^\/commissioner\/seasons\/[^/]+(?:\/(?:archives|disputes|participants|playoffs|schedule|settings))?$/;

interface HomeCard {
  description: string;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string;
  title: string;
}

const HERO_MANA_ICONS: { manaClass: MagicSymbolToneClass; manaIcon: MagicSymbolClass }[] = [
  { manaClass: "mana-white", manaIcon: "ms-w" },
  { manaClass: "mana-blue", manaIcon: "ms-u" },
  { manaClass: "mana-black", manaIcon: "ms-b" },
  { manaClass: "mana-red", manaIcon: "ms-r" },
  { manaClass: "mana-green", manaIcon: "ms-g" }
];

export function HomePage() {
  const session = useAuthSession();

  if (session.status !== "authenticated") {
    return null;
  }

  const canUseCommissionerPortal = hasAnyPermission(
    session.user.permissions,
    COMMISSIONER_PORTAL_PERMISSIONS
  );
  const canUseAdminPortal = hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const commissionerPath = readStoredCommissionerPortalPath() ?? "/commissioner";
  const cards: HomeCard[] = [
    {
      description: "View your player identity, stats, and league standing.",
      manaIcon: "ms-w",
      manaClass: "mana-white",
      path: "/profile",
      title: "Profile"
    },
    {
      description: "Track rounds, pairings, standings, playoff bracket, and finals.",
      manaIcon: "ms-u",
      manaClass: "mana-blue",
      path: "/seasons/season-1",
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
      description: "Review past matches, seasons, and achievements.",
      manaIcon: "ms-g",
      manaClass: "mana-green",
      path: "/profile",
      title: "History"
    }
  ];

  if (canUseCommissionerPortal) {
    cards.push({
      description: "Commander-level tools for rules, seasons, players, and rulings.",
      manaIcon: "ms-c",
      manaClass: "mana-commander",
      path: commissionerPath,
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

  const topRowCards = cards.slice(0, 3);
  const bottomRowCards = cards.slice(3);

  return (
    <section className="section psl-page-section psl-home-page">
      <div className="psl-home-hero">
        <h1 className="title is-1 league-title">Progressive Sealed League</h1>
        <div className="psl-mana-row" aria-hidden="true">
          {HERO_MANA_ICONS.map((manaSymbol) => (
            <MagicSymbol
              className={`psl-page-mana-symbol ${manaSymbol.manaClass}`}
              key={manaSymbol.manaIcon}
              symbolClass={manaSymbol.manaIcon}
            />
          ))}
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
        <div className="psl-home-card-row psl-home-card-row-bottom">
          {bottomRowCards.map((card) => (
            <HomeFeatureCard card={card} key={card.title} />
          ))}
        </div>
      </div>
    </section>
  );
}

function HomeFeatureCard({ card }: { card: HomeCard }) {
  return (
    <Link className={`psl-home-card ${card.manaClass}`} to={card.path}>
      <span className="psl-home-card-heading">
        <MagicSymbol className={`psl-home-card-symbol ${card.manaClass}`} symbolClass={card.manaIcon} />
        <span className="psl-home-card-title">{card.title}</span>
      </span>
      <span className="psl-home-card-copy">{card.description}</span>
    </Link>
  );
}

function readStoredCommissionerPortalPath(): string | null {
  try {
    const storedPath = window.localStorage.getItem(LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY);
    return storedPath && COMMISSIONER_PORTAL_PATH_PATTERN.test(storedPath) ? storedPath : null;
  } catch {
    return null;
  }
}

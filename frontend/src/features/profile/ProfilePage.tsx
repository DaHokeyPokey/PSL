import { useState } from "react";
import { Link } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";

const PROFILE_SECTIONS = [
  {
    label: "Dashboard",
    summary: "Season record, next match, and quick status.",
    details: ["Current record: 0-0", "League points: 0", "Upcoming match: TBD"]
  },
  {
    label: "Vault",
    summary: "Current sealed pool status.",
    details: ["Total cards: 0", "Rares / mythics: 0", "Estimated value: Not tracked"]
  },
  {
    label: "Decks",
    summary: "Deck-building tools are planned after the current season lifecycle work.",
    details: ["Active decks: 0", "Submitted deck: Not available", "Last updated: Not available"]
  },
  {
    label: "Season History",
    summary: "Completed seasons and placements will appear here once archives are available.",
    details: ["Completed seasons: 0", "Best finish: Not available", "Playoff appearances: 0"]
  }
] as const;

type ProfileSectionLabel = (typeof PROFILE_SECTIONS)[number]["label"];

const PROFILE_MANA_ICONS = ["ms-w", "ms-u", "ms-b", "ms-r", "ms-g"] as const;

export function ProfilePage() {
  const session = useAuthSession();
  const [selectedSection, setSelectedSection] = useState<ProfileSectionLabel>("Dashboard");

  if (session.status !== "authenticated") {
    return null;
  }

  const { user } = session;
  const activeSection =
    PROFILE_SECTIONS.find((section) => section.label === selectedSection) ?? PROFILE_SECTIONS[0];
  const displayName = user.displayName ?? user.username;

  return (
    <section className="section psl-page-section psl-profile-page">
      <div className="psl-profile-heading has-text-centered">
        <div className="psl-mana-row" aria-hidden="true">
          {PROFILE_MANA_ICONS.map((manaIcon) => (
            <i
              aria-hidden="true"
              className={`ms ${manaIcon} ms-cost ms-shadow psl-mana-icon`}
              key={manaIcon}
            />
          ))}
        </div>
        <h1 className="title is-1 league-title">Profile</h1>
        <p className="subtitle league-subtitle">
          Your planeswalker record and vault summary for the Progressive Sealed League.
        </p>
      </div>
      <div className="psl-profile-workspace">
        <aside className="psl-profile-sidebar-panel">
          <div
            aria-label={`${user.username} profile picture`}
            className="psl-profile-picture"
            role="img"
          >
            <i className="ms ms-w ms-cost ms-shadow" aria-hidden="true" />
          </div>
          <h1>{user.username}</h1>
          <p className="psl-profile-display-name">{displayName}</p>
          <div className="psl-profile-stat-grid">
            <div>
              <span>0</span>
              <strong>Wins</strong>
            </div>
            <div>
              <span>0</span>
              <strong>Losses</strong>
            </div>
            <div>
              <span>0%</span>
              <strong>Win rate</strong>
            </div>
          </div>
          <Link className="button is-light psl-profile-home-link" to="/home">
            Return home
          </Link>
          <nav className="psl-profile-sidebar" aria-label="Profile sections">
            {PROFILE_SECTIONS.map((section) => (
              <button
                aria-pressed={activeSection.label === section.label}
                className="psl-profile-sidebar-item"
                key={section.label}
                onClick={() => setSelectedSection(section.label)}
                type="button"
              >
                {section.label}
              </button>
            ))}
          </nav>
        </aside>
        <section className="psl-profile-section-page" aria-labelledby="profile-section-heading">
          <p className="psl-eyebrow">Profile</p>
          <h2 id="profile-section-heading">{activeSection.label}</h2>
          <p>{activeSection.summary}</p>
          <div className="psl-profile-detail-grid">
            {activeSection.details.map((detail) => {
              const [label, value] = detail.split(": ");
              return (
                <article className="psl-profile-detail" key={detail}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </section>
  );
}

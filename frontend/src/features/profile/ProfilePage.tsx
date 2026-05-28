import { useState } from "react";

import { useAuthSession } from "../../app/AuthSessionContext";

const PROFILE_SECTIONS = [
  { label: "Dashboard", emptyMessage: "No dashboard data yet." },
  { label: "Vault", emptyMessage: "No vault data yet." },
  { label: "Decks", emptyMessage: "No decks yet." },
  { label: "Season History", emptyMessage: "No season history yet." }
] as const;

type ProfileSectionLabel = (typeof PROFILE_SECTIONS)[number]["label"];

export function ProfilePage() {
  const session = useAuthSession();
  const [selectedSection, setSelectedSection] = useState<ProfileSectionLabel>("Dashboard");

  if (session.status !== "authenticated") {
    return null;
  }

  const { user } = session;
  const activeSection =
    PROFILE_SECTIONS.find((section) => section.label === selectedSection) ?? PROFILE_SECTIONS[0];

  return (
    <section className="section psl-page-section">
      <div className="psl-profile-hero">
        <h1>{user.username}</h1>
        <div
          aria-label={`${user.username} profile picture`}
          className="psl-profile-picture"
          role="img"
        >
          <span aria-hidden="true">{profileInitials(user.displayName ?? user.username)}</span>
        </div>
        <div className="psl-profile-record">
          <p>
            <span>0-0</span>
            <span className="psl-profile-record-overall">(0-0 Overall)</span>
          </p>
          <div className="psl-profile-record-rule" aria-hidden="true" />
        </div>
      </div>
      <div className="psl-profile-workspace">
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
        <section className="psl-profile-section-page" aria-labelledby="profile-section-heading">
          <h2 id="profile-section-heading">{activeSection.label}</h2>
          <p>{activeSection.emptyMessage}</p>
        </section>
      </div>
    </section>
  );
}

function profileInitials(source: string): string {
  const words = source.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "?";
  }

  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

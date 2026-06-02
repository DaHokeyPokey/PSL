import {
  type CSSProperties,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useState
} from "react";

import { useAuthSession } from "../../app/AuthSessionContext";

const PROFILE_SECTIONS = [
  {
    label: "Dashboard",
    summary: "Your current or upcoming season snapshot.",
    details: []
  },
  {
    label: "Site Settings",
    summary: "Manage your profile preferences and account display options.",
    details: ["Theme: Not selected", "Notifications: Not configured", "Privacy: Not configured"]
  },
  {
    label: "Request a Feature",
    summary: "Share ideas for improving Progressive Sealed League tools and workflows.",
    details: ["Open requests: 0", "Last request: Not available", "Status: Not submitted"]
  },
  {
    label: "Report a Bug",
    summary: "Flag issues with league pages, data, or player-facing tools.",
    details: ["Open reports: 0", "Last report: Not available", "Status: Not submitted"]
  }
] as const;

type ProfileSectionLabel = (typeof PROFILE_SECTIONS)[number]["label"];
type DashboardSeasonSnapshot =
  | {
      status: "current";
      seasonName: string;
      seasonSet: string;
      currentWins: string;
      currentLosses: string;
      currentWinRate: string;
      currentWeek: string;
      nextOpponent: string;
      currentStanding: string;
      totalPoolCount: string;
    }
  | {
      status: "upcoming";
      seasonName: string;
      seasonSet: string;
      startDate: string;
      nextOpponent: string;
    }
  | { status: "none" };

const PROFILE_MANA_ICONS = ["ms-w", "ms-u", "ms-b", "ms-r", "ms-g"] as const;
const PROFILE_TITLE_PLACEHOLDER = "Title";
const DASHBOARD_SEASON_SNAPSHOT: DashboardSeasonSnapshot = {
  status: "current",
  seasonName: "Friday Night Sealed",
  seasonSet: "Foundations",
  currentWins: "0",
  currentLosses: "0",
  currentWinRate: "0%",
  currentWeek: "Week 3",
  nextOpponent: "embermage",
  currentStanding: "4th of 12",
  totalPoolCount: "84 cards"
};

export function ProfilePage() {
  const session = useAuthSession();
  const [selectedSection, setSelectedSection] = useState<ProfileSectionLabel>("Dashboard");
  const [isEditingProfileSummary, setIsEditingProfileSummary] = useState(false);
  const [profileUsername, setProfileUsername] = useState("");
  const [draftUsername, setDraftUsername] = useState("");
  const [selectedTitle, setSelectedTitle] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [isProfilePictureDialogOpen, setIsProfilePictureDialogOpen] = useState(false);
  const [isProfilePictureDragging, setIsProfilePictureDragging] = useState(false);
  const [profilePictureFileName, setProfilePictureFileName] = useState("");

  if (session.status !== "authenticated") {
    return null;
  }

  const { user } = session;
  const activeSection =
    PROFILE_SECTIONS.find((section) => section.label === selectedSection) ?? PROFILE_SECTIONS[0];
  const isDashboardSection = activeSection.label === "Dashboard";
  const currentUsername = profileUsername || user.username;
  const playerTitles = uniqueTitles(user.titles);
  const profileTitle = selectedTitle || PROFILE_TITLE_PLACEHOLDER;

  function handleProfileSummaryEditClick() {
    if (isEditingProfileSummary) {
      saveProfileSummary();
      return;
    }

    setDraftUsername(currentUsername);
    setDraftTitle(selectedTitle);
    setIsEditingProfileSummary(true);
  }

  function submitProfileSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    saveProfileSummary();
  }

  function saveProfileSummary() {
    const normalizedUsername = draftUsername.trim();

    if (normalizedUsername) {
      setProfileUsername(normalizedUsername);
    }

    setSelectedTitle(draftTitle);
    setIsEditingProfileSummary(false);
  }

  function handleProfilePictureFileSelect(event: ChangeEvent<HTMLInputElement>) {
    updateProfilePictureFile(event.target.files);
  }

  function handleProfilePictureDragOver(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsProfilePictureDragging(true);
  }

  function handleProfilePictureDragLeave() {
    setIsProfilePictureDragging(false);
  }

  function handleProfilePictureDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsProfilePictureDragging(false);
    updateProfilePictureFile(event.dataTransfer.files);
  }

  function updateProfilePictureFile(files: FileList | null) {
    const file = files?.[0];

    if (file) {
      setProfilePictureFileName(file.name);
    }
  }

  return (
    <section className="section psl-page-section psl-profile-page">
      <div className="psl-profile-heading has-text-centered">
        <h1 className="title is-1 league-title">Profile</h1>
        <div className="psl-mana-row" aria-hidden="true">
          {PROFILE_MANA_ICONS.map((manaIcon) => (
            <i
              aria-hidden="true"
              className={`ms ${manaIcon} ms-cost ms-shadow psl-mana-icon`}
              key={manaIcon}
            />
          ))}
        </div>
        <p className="subtitle league-subtitle">
          Your planeswalker record and vault summary for the Progressive Sealed League.
        </p>
      </div>
      <div className="psl-profile-workspace">
        <aside className="psl-profile-sidebar-panel">
          <button
            aria-expanded={isEditingProfileSummary}
            aria-label={isEditingProfileSummary ? "Save profile summary" : "Edit profile summary"}
            className="psl-profile-edit-button psl-profile-sidebar-edit-button"
            onClick={handleProfileSummaryEditClick}
            title={isEditingProfileSummary ? "Save profile summary" : "Edit profile summary"}
            type="button"
          >
            <i aria-hidden="true" className="ms ms-tap ms-shadow" />
          </button>
          {isEditingProfileSummary ? (
            <button
              aria-label="Edit Profile Picture"
              className="psl-profile-picture psl-profile-picture-edit-trigger"
              onClick={() => setIsProfilePictureDialogOpen(true)}
              type="button"
            >
              <i className="ms ms-w ms-cost ms-shadow" aria-hidden="true" />
              <span className="psl-profile-picture-edit-overlay">Edit Profile Picture</span>
            </button>
          ) : (
            <div
              aria-label={`${currentUsername} profile picture`}
              className="psl-profile-picture"
              role="img"
            >
              <i className="ms ms-w ms-cost ms-shadow" aria-hidden="true" />
            </div>
          )}
          {isEditingProfileSummary ? (
            <form className="psl-profile-summary-editor" onSubmit={submitProfileSummary}>
              <label className="psl-profile-field-label" htmlFor="profile-username">
                Username
              </label>
              <input
                className="input psl-profile-sidebar-input"
                id="profile-username"
                onChange={(event) => setDraftUsername(event.target.value)}
                required
                type="text"
                value={draftUsername}
              />
              <label className="psl-profile-field-label" htmlFor="profile-title">
                Title
              </label>
              <div className="select psl-profile-sidebar-select">
                <select
                  id="profile-title"
                  onChange={(event) => setDraftTitle(event.target.value)}
                  value={draftTitle}
                >
                  <option value="">{PROFILE_TITLE_PLACEHOLDER}</option>
                  {playerTitles.map((title) => (
                    <option key={title} value={title}>
                      {title}
                    </option>
                  ))}
                </select>
              </div>
            </form>
          ) : (
            <>
              <h1>{currentUsername}</h1>
              <p
                className={
                  selectedTitle ? "psl-profile-title" : "psl-profile-title psl-profile-title-empty"
                }
              >
                {profileTitle}
              </p>
            </>
          )}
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
        {isDashboardSection ? (
          <div className="psl-profile-dashboard-stack">
            <section
              className="psl-profile-section-page"
              aria-labelledby="profile-section-heading"
            >
              <DashboardSeasonPanel snapshot={DASHBOARD_SEASON_SNAPSHOT} />
            </section>
            <section className="psl-profile-section-page" aria-labelledby="dashboard-league-stats-heading">
              <DashboardLeagueStatsPanel />
            </section>
            <section className="psl-profile-section-page" aria-labelledby="dashboard-vault-heading">
              <DashboardVaultPanel />
            </section>
          </div>
        ) : (
          <section className="psl-profile-section-page" aria-labelledby="profile-section-heading">
            <div className="psl-profile-section-header">
              <div className="psl-profile-section-title-group">
                <p className="psl-eyebrow">Profile</p>
                <h2 id="profile-section-heading">{activeSection.label}</h2>
              </div>
              <button
                aria-label={`Edit ${activeSection.label} section`}
                className="psl-profile-edit-button psl-profile-section-edit-button"
                title={`Edit ${activeSection.label}`}
                type="button"
              >
                <i aria-hidden="true" className="ms ms-tap ms-shadow" />
              </button>
            </div>
            <p className="psl-profile-section-summary">{activeSection.summary}</p>
            <dl className="psl-profile-detail-list">
              {activeSection.details.map((detail) => {
                const [label, value] = detail.split(": ");
                return (
                  <div className="psl-profile-detail" key={detail}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                );
              })}
            </dl>
          </section>
        )}
      </div>
      {isProfilePictureDialogOpen ? (
        <div className="psl-profile-picture-modal-backdrop">
          <section
            aria-labelledby="profile-picture-dialog-heading"
            aria-modal="true"
            className="psl-profile-picture-modal"
            role="dialog"
          >
            <div className="psl-profile-picture-modal-header">
              <h2 id="profile-picture-dialog-heading">Edit Profile Picture</h2>
              <button
                aria-label="Close profile picture editor"
                className="psl-profile-picture-modal-close"
                onClick={() => setIsProfilePictureDialogOpen(false)}
                type="button"
              >
                X
              </button>
            </div>
            <label
              className={
                isProfilePictureDragging
                  ? "psl-profile-picture-dropzone is-dragging"
                  : "psl-profile-picture-dropzone"
              }
              htmlFor="profile-picture-upload"
              onDragLeave={handleProfilePictureDragLeave}
              onDragOver={handleProfilePictureDragOver}
              onDrop={handleProfilePictureDrop}
            >
              <input
                accept="image/*"
                aria-label="Profile picture upload"
                className="psl-profile-picture-file-input"
                id="profile-picture-upload"
                onChange={handleProfilePictureFileSelect}
                type="file"
              />
              <span className="psl-profile-picture-dropzone-title">
                Drag and drop profile picture
              </span>
              <span className="psl-profile-picture-dropzone-action">Click to browse</span>
            </label>
            {profilePictureFileName ? (
              <p className="psl-profile-picture-selected-file">
                Selected: {profilePictureFileName}
              </p>
            ) : null}
          </section>
        </div>
      ) : null}
    </section>
  );
}

function DashboardSeasonPanel({ snapshot }: { snapshot: DashboardSeasonSnapshot }) {
  if (snapshot.status === "none") {
    return (
      <article className="psl-profile-season-panel psl-profile-season-panel-empty">
        <p className="psl-profile-season-kicker">Season status</p>
        <h3>No active season</h3>
      </article>
    );
  }

  if (snapshot.status === "upcoming") {
    return (
      <article className="psl-profile-season-panel">
        <p className="psl-profile-season-kicker">Upcoming Season</p>
        <div className="psl-profile-season-title-row">
          <h3>
            {snapshot.seasonName} <span>{snapshot.seasonSet}</span>
          </h3>
        </div>
        <dl className="psl-profile-season-stat-list">
          <SeasonStat label="Start Date" value={snapshot.startDate} />
          <SeasonStat label="Next Opponent" value={snapshot.nextOpponent} />
        </dl>
      </article>
    );
  }

  return (
    <article className="psl-profile-dashboard-metric-layout psl-profile-current-season-panel">
      <div className="psl-profile-current-season-summary">
        <h2 id="profile-section-heading">Current Season</h2>
        <div
          aria-label={`Current season win rate ${snapshot.currentWinRate} with ${snapshot.currentWins} wins and ${snapshot.currentLosses} losses`}
          className="psl-profile-win-rate-ring"
          role="img"
          style={winRateRingStyle(snapshot.currentWinRate)}
        >
          <div className="psl-profile-win-rate-center">
            <strong>{snapshot.currentWinRate}</strong>
            <span>Win Rate</span>
          </div>
        </div>
      </div>
      <div className="psl-profile-current-season-details">
        <SeasonHeading snapshot={snapshot} />
        <dl className="psl-profile-league-stat-list psl-profile-current-season-stat-list">
          <LeagueStat label="Wins" value={snapshot.currentWins} />
          <LeagueStat label="Losses" value={snapshot.currentLosses} />
          <LeagueStat label="Current Week" value={snapshot.currentWeek} />
          <LeagueStat label="Next Opponent" value={snapshot.nextOpponent} />
          <LeagueStat label="Standing" value={snapshot.currentStanding} />
          <LeagueStat label="Pool Count" value={snapshot.totalPoolCount} />
        </dl>
      </div>
    </article>
  );
}

function SeasonHeading({ snapshot }: { snapshot: DashboardSeasonSnapshot }) {
  if (snapshot.status !== "current") {
    return null;
  }

  return (
    <div className="psl-profile-current-season-heading">
      <h3>{snapshot.seasonName}</h3>
      <span>{snapshot.seasonSet}</span>
    </div>
  );
}

function DashboardLeagueStatsPanel() {
  return (
    <>
      <div className="psl-profile-section-header">
        <div className="psl-profile-section-title-group">
          <h2 id="dashboard-league-stats-heading">League Stats</h2>
        </div>
      </div>
      <div className="psl-profile-dashboard-metric-layout psl-profile-league-stats">
        <div
          aria-label="Win rate 60 percent with 42 wins and 28 losses"
          className="psl-profile-win-rate-ring"
          role="img"
          style={winRateRingStyle("60%")}
        >
          <div className="psl-profile-win-rate-center">
            <strong>60%</strong>
            <span>Win Rate</span>
          </div>
        </div>
        <dl className="psl-profile-league-stat-list">
          <LeagueStat label="Career Record" value="42W - 28L" />
          <LeagueStat label="Most Wins In A Season" value="9" />
          <LeagueStat label="Best Finish" value="Champion" />
          <LeagueStat label="Longest Win Streak" value="5" />
        </dl>
      </div>
    </>
  );
}

function DashboardVaultPanel() {
  return (
    <>
      <div className="psl-profile-section-header">
        <div className="psl-profile-section-title-group">
          <h2 id="dashboard-vault-heading">Vault</h2>
        </div>
      </div>
      <dl className="psl-profile-vault-stat-list">
        <SeasonStat label="Cards Available" value="84 cards" />
        <SeasonStat label="Decks Created" value="0" />
        <SeasonStat label="Total Vault Value" value="Not available" />
      </dl>
    </>
  );
}

function LeagueStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="psl-profile-league-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function SeasonStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="psl-profile-season-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function winRateRingStyle(winRate: string): CSSProperties {
  return { "--psl-win-rate": winRate } as CSSProperties;
}

function uniqueTitles(titles: string[]): string[] {
  return titles
    .map((title) => title.trim())
    .filter((title, index, allTitles) => title && allTitles.indexOf(title) === index);
}

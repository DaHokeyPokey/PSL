import {
  type CSSProperties,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useEffect,
  useState
} from "react";

import { ApiClientError } from "../../api/client";
import {
  loadProfile,
  removeProfileAvatar,
  type ProfileCurrentSeason,
  type ProfileDetail,
  uploadProfileAvatar,
  updateProfile
} from "../../api/profile";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { MagicSymbol } from "../../components/MagicSymbol";

const PROFILE_TITLE_PLACEHOLDER = "Title";
const PROFILE_SIDEBAR_PLACEHOLDERS = ["Site Settings", "Request a Feature", "Report a Bug"] as const;
// Deferred until season settings exposes a real pack-limit contract.
const UPCOMING_PACK_LIMIT_PLACEHOLDER = "15";

export function ProfilePage() {
  const session = useAuthSession();
  const { setSession } = useAuthSessionActions();
  const sessionUserId = session.status === "authenticated" ? session.user.id : null;
  const [profile, setProfile] = useState<ProfileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isEditingProfileSummary, setIsEditingProfileSummary] = useState(false);
  const [draftUsername, setDraftUsername] = useState("");
  const [draftTitleId, setDraftTitleId] = useState("");
  const [isSavingProfileSummary, setIsSavingProfileSummary] = useState(false);
  const [isProfilePictureDialogOpen, setIsProfilePictureDialogOpen] = useState(false);
  const [isProfilePictureDragging, setIsProfilePictureDragging] = useState(false);
  const [profilePictureFile, setProfilePictureFile] = useState<File | null>(null);
  const [profilePictureFileName, setProfilePictureFileName] = useState("");
  const [isUploadingProfilePicture, setIsUploadingProfilePicture] = useState(false);
  const [isRemovingProfilePicture, setIsRemovingProfilePicture] = useState(false);

  useEffect(() => {
    if (session.status !== "authenticated") {
      setProfile(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    void loadProfile()
      .then((loadedProfile) => {
        if (!isMounted) {
          return;
        }
        setProfile(loadedProfile);
        setDraftUsername(loadedProfile.username);
        setDraftTitleId(loadedProfile.selectedTitle?.id ?? "");
        setError(null);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeProfileError(caught, "We could not load your profile."));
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
  }, [session.status, sessionUserId]);

  if (session.status !== "authenticated") {
    return null;
  }

  function syncSessionUser(updatedProfile: ProfileDetail) {
    if (session.status !== "authenticated") {
      return;
    }

    setSession({
      ...session,
      user: {
        ...session.user,
        username: updatedProfile.username,
        titles: updatedProfile.availableTitles.map((title) => title.name)
      }
    });
  }

  function beginProfileSummaryEdit() {
    if (!profile) {
      return;
    }

    setDraftUsername(profile.username);
    setDraftTitleId(profile.selectedTitle?.id ?? "");
    setIsEditingProfileSummary(true);
    setError(null);
  }

  function handleProfileSummaryEditClick() {
    if (isEditingProfileSummary) {
      void saveProfileSummary();
      return;
    }

    beginProfileSummaryEdit();
  }

  function submitProfileSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveProfileSummary();
  }

  async function saveProfileSummary() {
    if (!profile) {
      return;
    }

    const normalizedUsername = draftUsername.trim();
    if (normalizedUsername === "") {
      setError("Username is required.");
      return;
    }

    const payload: { selectedTitleId?: string | null; username?: string } = {};
    if (normalizedUsername !== profile.username) {
      payload.username = normalizedUsername;
    }

    const currentSelectedTitleId = profile.selectedTitle?.id ?? null;
    const nextSelectedTitleId = draftTitleId || null;
    if (nextSelectedTitleId !== currentSelectedTitleId) {
      payload.selectedTitleId = nextSelectedTitleId;
    }

    if (Object.keys(payload).length === 0) {
      setIsEditingProfileSummary(false);
      return;
    }

    setIsSavingProfileSummary(true);
    setError(null);
    try {
      const updatedProfile = await updateProfile(payload);
      setProfile(updatedProfile);
      setDraftUsername(updatedProfile.username);
      setDraftTitleId(updatedProfile.selectedTitle?.id ?? "");
      setIsEditingProfileSummary(false);
      syncSessionUser(updatedProfile);
    } catch (caught) {
      setError(safeProfileError(caught, "We could not save your profile."));
    } finally {
      setIsSavingProfileSummary(false);
    }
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
    const file = files?.[0] ?? null;
    setProfilePictureFile(file);
    setProfilePictureFileName(file?.name ?? "");
  }

  async function handleUploadProfilePicture() {
    if (!profilePictureFile) {
      return;
    }

    setIsUploadingProfilePicture(true);
    setError(null);
    try {
      const updatedProfile = await uploadProfileAvatar(profilePictureFile);
      setProfile(updatedProfile);
      setProfilePictureFile(null);
      setProfilePictureFileName("");
      setIsProfilePictureDialogOpen(false);
      syncSessionUser(updatedProfile);
    } catch (caught) {
      setError(safeProfileError(caught, "We could not update your profile picture."));
    } finally {
      setIsUploadingProfilePicture(false);
    }
  }

  async function handleRemoveProfilePicture() {
    if (!profile?.avatarUrl) {
      return;
    }

    setIsRemovingProfilePicture(true);
    setError(null);
    try {
      const updatedProfile = await removeProfileAvatar();
      setProfile(updatedProfile);
      setProfilePictureFile(null);
      setProfilePictureFileName("");
      setIsProfilePictureDialogOpen(false);
      syncSessionUser(updatedProfile);
    } catch (caught) {
      setError(safeProfileError(caught, "We could not remove your profile picture."));
    } finally {
      setIsRemovingProfilePicture(false);
    }
  }

  if (isLoading && profile === null) {
    return (
      <section className="section psl-page-section psl-profile-page">
        <div className="psl-profile-workspace">
          <section className="psl-profile-section-page">
            <p role="status">Loading your profile.</p>
          </section>
        </div>
      </section>
    );
  }

  if (profile === null) {
    return (
      <section className="section psl-page-section psl-profile-page">
        <div className="psl-profile-workspace">
          <section className="psl-profile-section-page">
            <p role="alert">{error ?? "We could not load your profile."}</p>
          </section>
        </div>
      </section>
    );
  }

  const profileTitle = profile.selectedTitle?.name ?? "";

  return (
    <section className="section psl-page-section psl-profile-page">
      <div className="psl-profile-workspace">
        <aside className="psl-profile-sidebar-panel">
          <button
            aria-expanded={isEditingProfileSummary}
            aria-label={isEditingProfileSummary ? "Save profile summary" : "Edit profile summary"}
            className="psl-profile-edit-button psl-profile-sidebar-edit-button"
            disabled={isSavingProfileSummary || isUploadingProfilePicture || isRemovingProfilePicture}
            onClick={handleProfileSummaryEditClick}
            title={isEditingProfileSummary ? "Save profile summary" : "Edit profile summary"}
            type="button"
          >
            <MagicSymbol
              className="psl-tap-action-symbol"
              symbolClass={isEditingProfileSummary ? "ms-untap" : "ms-tap"}
              variant="glyph"
            />
          </button>
          {isEditingProfileSummary ? (
            <button
              aria-label="Edit Profile Picture"
              className="psl-profile-picture psl-profile-picture-edit-trigger"
              onClick={() => setIsProfilePictureDialogOpen(true)}
              type="button"
            >
              <ProfilePictureContent avatarUrl={profile.avatarUrl} username={profile.username} />
              <span className="psl-profile-picture-edit-overlay">Edit Profile Picture</span>
            </button>
          ) : (
            <div
              aria-label={`${profile.username} profile picture`}
              className="psl-profile-picture"
              role="img"
            >
              <ProfilePictureContent avatarUrl={profile.avatarUrl} username={profile.username} />
            </div>
          )}
          {isEditingProfileSummary ? (
            <form className="psl-profile-summary-editor" onSubmit={submitProfileSummary}>
              <label className="psl-profile-field-label" htmlFor="profile-username">
                Username
              </label>
              <input
                className="input psl-profile-sidebar-input"
                disabled={isSavingProfileSummary}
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
                  disabled={isSavingProfileSummary}
                  id="profile-title"
                  onChange={(event) => setDraftTitleId(event.target.value)}
                  value={draftTitleId}
                >
                  <option value="">{PROFILE_TITLE_PLACEHOLDER}</option>
                  {profile.availableTitles.map((title) => (
                    <option key={title.id} value={title.id}>
                      {title.name}
                    </option>
                  ))}
                </select>
              </div>
            </form>
          ) : (
            <>
              <h1>{profile.username}</h1>
              <p
                className={
                  profile.selectedTitle
                    ? "psl-profile-title"
                    : "psl-profile-title psl-profile-title-empty"
                }
              >
                {profileTitle}
              </p>
              <nav aria-label="Profile actions" className="psl-profile-sidebar">
                {PROFILE_SIDEBAR_PLACEHOLDERS.map((label) => (
                  <button className="psl-profile-sidebar-item" disabled key={label} type="button">
                    {label}
                  </button>
                ))}
              </nav>
            </>
          )}
        </aside>
        <div className="psl-profile-dashboard-stack">
          {error ? <p role="alert">{error}</p> : null}
          <section className="psl-profile-section-page" aria-labelledby="profile-section-heading">
            <DashboardSeasonPanel summary={profile.currentSeason} />
          </section>
          <section className="psl-profile-section-page" aria-labelledby="dashboard-league-stats-heading">
            <DashboardLeagueStatsPanel
              leagueStats={profile.leagueStats}
              playoffStats={profile.playoffStats}
            />
          </section>
        </div>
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
                onClick={() => {
                  setProfilePictureFile(null);
                  setProfilePictureFileName("");
                  setIsProfilePictureDialogOpen(false);
                }}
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
                accept="image/png,image/jpeg,image/webp"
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
              <p className="psl-profile-picture-selected-file">Selected: {profilePictureFileName}</p>
            ) : null}
            <div>
              <button
                className="button theme-toggle"
                disabled={!profilePictureFile || isUploadingProfilePicture || isRemovingProfilePicture}
                onClick={() => void handleUploadProfilePicture()}
                type="button"
              >
                {isUploadingProfilePicture ? "Uploading profile picture" : "Upload profile picture"}
              </button>
            </div>
            {profile.avatarUrl ? (
              <div>
                <button
                  className="button logout-button"
                  disabled={isUploadingProfilePicture || isRemovingProfilePicture}
                  onClick={() => void handleRemoveProfilePicture()}
                  type="button"
                >
                  {isRemovingProfilePicture ? "Removing profile picture" : "Remove profile picture"}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </section>
  );
}

function ProfilePictureContent({
  avatarUrl,
  username
}: {
  avatarUrl: string | null;
  username: string;
}) {
  if (avatarUrl) {
    return (
      <img
        alt={`${username} profile picture`}
        src={avatarUrl}
        style={{ borderRadius: "999px", height: "100%", objectFit: "cover", width: "100%" }}
      />
    );
  }

  return <MagicSymbol className="psl-profile-picture-symbol mana-white" symbolClass="ms-w" />;
}

function DashboardSeasonPanel({ summary }: { summary: ProfileCurrentSeason }) {
  if (summary.state === "none" || summary.state === "not_participating") {
    return (
      <article className="psl-profile-season-panel psl-profile-season-panel-empty">
        <p className="psl-profile-season-kicker">Season status</p>
        <h2 id="profile-section-heading">
          {summary.state === "none" ? "No active season" : "Not participating"}
        </h2>
        <p>{summary.message ?? "No current season details are available."}</p>
      </article>
    );
  }

  if (summary.state === "upcoming") {
    return (
      <article className="psl-profile-season-panel psl-profile-upcoming-season-panel">
        <div className="psl-profile-current-season-summary">
          <h2 id="profile-section-heading">Upcoming Season</h2>
        </div>
        <div className="psl-profile-current-season-details">
          <div className="psl-profile-current-season-heading">
            <h3>{summary.seasonName ?? "Upcoming season"}</h3>
            <span>{summary.allowedSetDisplay ?? "Set not available"}</span>
          </div>
          <dl className="psl-profile-league-stat-list psl-profile-upcoming-season-stat-list">
            <LeagueStat label="Start Date" value={formatDate(summary.startDate)} />
            <LeagueStat label="Deck Size" value={formatInteger(summary.deckSize)} />
            <LeagueStat label="Player Limit" value={formatInteger(summary.participantLimit)} />
            <LeagueStat label="Pack Limit" value={UPCOMING_PACK_LIMIT_PLACEHOLDER} />
          </dl>
        </div>
      </article>
    );
  }

  const winRate = summary.currentWinRate ?? "0%";

  return (
    <article className="psl-profile-dashboard-metric-layout psl-profile-current-season-panel">
      <div className="psl-profile-current-season-summary">
        <h2 id="profile-section-heading">Current Season</h2>
        <div
          aria-label={`Current season win rate ${winRate} with record ${summary.currentRecord ?? "0-0"}`}
          className="psl-profile-win-rate-ring"
          role="img"
          style={winRateRingStyle(winRate)}
        >
          <div className="psl-profile-win-rate-center">
            <strong>{winRate}</strong>
            <span>Win Rate</span>
          </div>
        </div>
      </div>
      <div className="psl-profile-current-season-details">
        <div className="psl-profile-current-season-heading">
          <h3>{summary.seasonName ?? "Active season"}</h3>
          <span>{summary.allowedSetDisplay ?? "Set not available"}</span>
        </div>
        <dl className="psl-profile-league-stat-list psl-profile-current-season-stat-list">
          <LeagueStat label="Record" value={summary.currentRecord ?? "0-0"} />
          <LeagueStat label="Standing" value={summary.currentStanding ?? "Not available"} />
          <LeagueStat
            label="Next Opponent"
            value={summary.opponent ? playerName(summary.opponent) : "Not available"}
          />
          <LeagueStat label="Deck Size" value={formatInteger(summary.deckSize)} />
          <LeagueStat label="Player Limit" value={formatInteger(summary.participantLimit)} />
          <LeagueStat label="Packs Remaining" value={summary.packsRemaining ?? "Not available"} />
        </dl>
      </div>
    </article>
  );
}

function DashboardLeagueStatsPanel({
  leagueStats,
  playoffStats
}: {
  leagueStats: ProfileDetail["leagueStats"];
  playoffStats: ProfileDetail["playoffStats"];
}) {
  return (
    <>
      <div className="psl-profile-panel-section psl-profile-league-stats-section">
        <DashboardMetricSectionHeader
          id="dashboard-league-stats-heading"
          title="League Stats"
        />
        <div className="psl-profile-dashboard-metric-layout psl-profile-league-stats">
          <div
            aria-label={`Career win rate ${leagueStats.careerWinRate} with ${leagueStats.careerWins} wins and ${leagueStats.careerLosses} losses`}
            className="psl-profile-win-rate-ring"
            role="img"
            style={winRateRingStyle(leagueStats.careerWinRate)}
          >
            <div className="psl-profile-win-rate-center">
              <strong>{leagueStats.careerWinRate}</strong>
              <span>Win Rate</span>
            </div>
          </div>
          <dl className="psl-profile-league-stat-list">
            <LeagueStat
              label="Career Record"
              value={`${leagueStats.careerWins}W - ${leagueStats.careerLosses}L`}
            />
            <LeagueStat
              label="Most Wins In A Season"
              value={formatInteger(leagueStats.mostWinsInASeason)}
            />
            <LeagueStat
              label="Best Regular Season Finish"
              value={leagueStats.bestRegularSeasonFinish ?? "Not available"}
            />
            <LeagueStat
              label="Longest Win Streak"
              value={formatInteger(leagueStats.longestWinStreak)}
            />
          </dl>
        </div>
      </div>
      <div className="psl-profile-panel-section psl-profile-playoff-section">
        <DashboardMetricSectionHeader
          id="dashboard-playoff-stats-heading"
          title="Playoff Stats"
        />
        <div className="psl-profile-dashboard-metric-layout psl-profile-playoff-panel">
          <div
            aria-label={`Playoff win rate ${playoffStats.winRate} with record ${playoffStats.wins}-${playoffStats.losses}`}
            className="psl-profile-win-rate-ring"
            role="img"
            style={winRateRingStyle(playoffStats.winRate)}
          >
            <div className="psl-profile-win-rate-center">
              <strong>{playoffStats.winRate}</strong>
              <span>Win Rate</span>
            </div>
          </div>
          <dl className="psl-profile-league-stat-list">
            <LeagueStat
              label="Playoff Appearances"
              value={formatInteger(playoffStats.appearances)}
            />
            <LeagueStat
              label="Playoff Record"
              value={`${playoffStats.wins}W - ${playoffStats.losses}L`}
            />
            <LeagueStat label="Playoff Win Rate" value={playoffStats.winRate} />
            <LeagueStat label="Championships" value={formatInteger(playoffStats.championships)} />
          </dl>
        </div>
      </div>
      <div className="psl-profile-panel-section psl-profile-league-insights-section">
        <DashboardMetricSectionHeader
          id="dashboard-league-insights-heading"
          title="League Insights"
        />
        <div className="psl-profile-league-insights-panel">
          <p className="psl-profile-league-insights-empty">Insights coming soon.</p>
        </div>
      </div>
    </>
  );
}

function DashboardMetricSectionHeader({ id, title }: { id: string; title: string }) {
  return (
    <div className="psl-profile-section-header">
      <div className="psl-profile-section-title-group">
        <h2 id={id}>{title}</h2>
      </div>
    </div>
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

function winRateRingStyle(winRate: string): CSSProperties {
  return { "--psl-win-rate": winRate } as CSSProperties;
}

function playerName(player: { displayName: string | null; username: string }): string {
  return player.displayName ?? player.username;
}

function formatDate(value: string | null): string {
  if (!value) {
    return "Not available";
  }

  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return parsed.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function formatInteger(value: number | null): string {
  return value === null ? "Not available" : String(value);
}

function safeProfileError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}

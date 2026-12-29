import { Pencil, Save } from "lucide-react";
import {
  type CSSProperties,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { changePassword } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import {
  acceptSeasonInviteById,
  declineSeasonInviteById,
  listNotifications,
  markNotificationRead,
  type NotificationType,
  type SeasonInviteStatus,
  type SeasonNotification
} from "../../api/seasons";
import {
  loadProfile,
  removeProfileAvatar,
  type PriceCurrency,
  type ProfileCurrentSeason,
  type ProfileDetail,
  uploadProfileAvatar,
  updateProfile
} from "../../api/profile";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatLogTime, formatOptionalDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { openViewerWindow } from "../../app/viewerWindows";
import { MagicSymbol } from "../../components/MagicSymbol";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useDialogFocus } from "../../components/useDialogFocus";
import { leaveWarningMessage, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import {
  DashboardDeckSpotlightPanel,
  DashboardLeagueInsights,
  DashboardMetricSectionHeader,
  DashboardRecentMatchesPanel,
  DashboardSeasonHistoryPanel,
  DashboardSeasonProgress,
  DashboardStreakPanel,
  DashboardVaultSummaryPanel,
  DashboardWinRateTrend,
  LeagueStat,
  seasonMatchResult
} from "./ProfileDashboardPanels";

const PROFILE_TITLE_PLACEHOLDER = "Title";
const PRICE_CURRENCY_LABELS: Record<PriceCurrency, string> = { usd: "USD ($)", eur: "EUR (€)" };
type ProfileView = "dashboard" | "notifications" | "settings";
type InviteAction = "accept" | "decline";
type ResolvedInviteActionStatus = Extract<SeasonInviteStatus, "accepted" | "declined">;

// What follows the season's name in each notification's heading (#272).
const NOTIFICATION_HEADINGS: Record<NotificationType, string> = {
  invite_capacity_failed: "Season full",
  invite_declined: "Invite declined",
  match_cancelled: "Match cancelled",
  match_dispute: "Result disputed",
  match_result: "Match result",
  match_result_entered: "Result entered",
  match_result_reset: "Result reset",
  match_time_updated: "Match time",
  playoffs: "Playoffs",
  result_reminder: "Result reminder",
  season_finalized: "Season complete",
  season_invite: "Invite",
  season_rules_updated: "Rules updated",
  season_settings_updated: "Season settings",
  system: "PSL",
  weekly_add_reopened: "Weekly Add"
};

// US zones first, then every other zone this browser knows.
const US_TIME_ZONES = [
  ["Eastern", "America/New_York"],
  ["Central", "America/Chicago"],
  ["Mountain", "America/Denver"],
  ["Pacific", "America/Los_Angeles"],
  ["Alaska", "America/Anchorage"],
  ["Hawaii", "Pacific/Honolulu"]
] as const;
const US_TIME_ZONE_VALUES = new Set<string>(US_TIME_ZONES.map(([, zone]) => zone));
const TIME_ZONE_OPTIONS = [
  ...US_TIME_ZONES.map(([name, zone]) => ({ label: `${name} (${zone})`, value: zone })),
  ...Intl.supportedValuesOf("timeZone")
    .filter((zone) => !US_TIME_ZONE_VALUES.has(zone))
    .map((zone) => ({ label: zone, value: zone }))
];

export function ProfilePage() {
  const session = useAuthSession();
  const { refreshMenuProfile, setSession, syncMenuProfile } = useAuthSessionActions();
  const sessionUserId = session.status === "authenticated" ? session.user.id : null;
  const [profile, setProfile] = useState<ProfileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isEditingProfileSummary, setIsEditingProfileSummary] = useState(false);
  const [draftUsername, setDraftUsername] = useState("");
  const [draftTitleId, setDraftTitleId] = useState("");
  const [draftPriceCurrency, setDraftPriceCurrency] = useState<PriceCurrency>("usd");
  const [isSavingProfileSummary, setIsSavingProfileSummary] = useState(false);
  const [isProfilePictureDialogOpen, setIsProfilePictureDialogOpen] = useState(false);
  const [isProfilePictureDragging, setIsProfilePictureDragging] = useState(false);
  const [profilePictureFile, setProfilePictureFile] = useState<File | null>(null);
  const [profilePictureFileName, setProfilePictureFileName] = useState("");
  const [isUploadingProfilePicture, setIsUploadingProfilePicture] = useState(false);
  const [isRemovingProfilePicture, setIsRemovingProfilePicture] = useState(false);
  const pictureDialog = useDialogFocus({
    isOpen: isProfilePictureDialogOpen,
    isPending: isUploadingProfilePicture || isRemovingProfilePicture,
    onClose: closeProfilePictureDialog
  });
  const navigate = useNavigate();
  const [activeView, setActiveView] = useState<ProfileView>("dashboard");
  const [notifications, setNotifications] = useState<SeasonNotification[]>([]);
  const [selectedNotification, setSelectedNotification] = useState<SeasonNotification | null>(null);
  const [selectedInviteActionStatus, setSelectedInviteActionStatus] =
    useState<ResolvedInviteActionStatus | null>(null);
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction();
  const [isLoadingNotifications, setIsLoadingNotifications] = useState(false);
  const [hasMoreNotifications, setHasMoreNotifications] = useState(false);
  const [isLoadingMoreNotifications, setIsLoadingMoreNotifications] = useState(false);
  // Reads and Load more never overlap, so a page's offset (the rows still listed) is where the server's unread
  // list goes on (#641): Load more waits for reads, and a read waits for the Load more page in flight here.
  const loadMoreNotificationsRef = useRef<Promise<unknown> | null>(null);
  const [pendingNotificationReads, setPendingNotificationReads] = useState(0);
  // Each open of Notifications starts a new list; a page from an earlier one is dropped (#641).
  const notificationListRef = useRef(0);
  // A page the server worked out before a read reached it can land after the read; pages drop these (#641).
  const readNotificationIdsRef = useRef(new Set<string>());
  // Home's All notifications asks for the Notifications view (#742), the user menu's Settings for Settings (#690);
  // plain /profile starts on the dashboard.
  const location = useLocation();
  const opensViewRef = useRef(new URLSearchParams(location.search).get("view"));
  useEffect(() => {
    if (opensViewRef.current && session.status === "authenticated") {
      const view = opensViewRef.current;
      opensViewRef.current = null;
      if (view === "notifications") {
        void openNotifications();
      } else if (view === "settings") {
        showSettings();
      }
    }
  });
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [isSubmittingInviteAction, setIsSubmittingInviteAction] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordChangeError, setPasswordChangeError] = useState<string | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  // Set while the timezone form holds a zone that isn't saved.
  const [isTimezoneUnsaved, setIsTimezoneUnsaved] = useState(false);
  // An unsaved profile summary edit, a typed password or an unsaved timezone warns before leaving (#361).
  const isProfileSummaryDirty =
    isEditingProfileSummary &&
    profile !== null &&
    (draftUsername.trim() !== profile.username ||
      (draftTitleId || null) !== (profile.selectedTitle?.id ?? null) ||
      draftPriceCurrency !== profile.priceCurrency);
  const isPasswordTyped = currentPassword !== "" || newPassword !== "";
  const leaveWarning = useUnsavedChangesWarning(
    isProfileSummaryDirty || isPasswordTyped || isTimezoneUnsaved,
    isProfileSummaryDirty ? "your profile summary" : isPasswordTyped ? "your password change" : "your timezone"
  );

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

  // The signed-in user this page is open for; null once it closes.
  const liveUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    liveUserIdRef.current = sessionUserId;
    return () => {
      liveUserIdRef.current = null;
    };
  }, [sessionUserId]);

  if (session.status !== "authenticated") {
    return null;
  }

  // A save's handler keeps the user who started it (sessionUserId from that render). An answer that
  // comes after they signed out, or after the page closed, is dropped: it must not bring back their
  // session or picture.
  function isSaveStillCurrent() {
    return sessionUserId !== null && liveUserIdRef.current === sessionUserId;
  }

  function syncSessionUser(updatedProfile: ProfileDetail) {
    if (session.status !== "authenticated") {
      return;
    }

    setSession({
      ...session,
      user: {
        ...session.user,
        timezone: updatedProfile.timezone,
        username: updatedProfile.username,
        titles: updatedProfile.availableTitles.map((title) => title.name)
      }
    });
    // The user menu's button shows an uploaded or removed picture at once.
    syncMenuProfile(updatedProfile);
  }

  function beginProfileSummaryEdit() {
    if (!profile) {
      return;
    }

    setDraftUsername(profile.username);
    setDraftTitleId(profile.selectedTitle?.id ?? "");
    setDraftPriceCurrency(profile.priceCurrency);
    setIsEditingProfileSummary(true);
    setError(null);
  }

  // Leaving Settings drops the timezone form and its unsaved zone, so that asks first, like leaving the page (#361).
  // The password fields and the profile summary are kept by the page, so they survive the switch.
  function leaveSettings(next: () => void) {
    if (!isTimezoneUnsaved) {
      next();
      return;
    }
    confirmAction({
      cancelLabel: "Stay",
      confirmLabel: "Leave without saving",
      danger: true,
      message: leaveWarningMessage("your timezone"),
      run: () => {
        next();
        return null;
      },
      title: "Leave without saving?"
    });
  }

  async function openNotifications() {
    const list = ++notificationListRef.current;
    const isCurrentList = () => list === notificationListRef.current;
    setActiveView("notifications");
    setNotificationError(null);
    setIsLoadingNotifications(true);
    loadMoreNotificationsRef.current = null;
    setIsLoadingMoreNotifications(false);
    try {
      const response = await listNotifications({ status: "unread" });
      if (!isCurrentList()) {
        return;
      }
      setNotifications(response.items.filter((item) => !readNotificationIdsRef.current.has(item.id)));
      setHasMoreNotifications(response.pagination.hasMore);
      setSelectedNotification((current) => current);
    } catch (caught) {
      if (isCurrentList()) {
        setNotificationError(safeProfileError(caught, "We could not load your notifications."));
      }
    } finally {
      if (isCurrentList()) {
        setIsLoadingNotifications(false);
      }
    }
  }

  async function loadMoreNotifications() {
    if (pendingNotificationReads > 0 || loadMoreNotificationsRef.current) {
      return;
    }
    const list = notificationListRef.current;
    const isCurrentList = () => list === notificationListRef.current;
    setNotificationError(null);
    setIsLoadingMoreNotifications(true);
    try {
      // A read notification leaves the server's unread list as well as this one, so the next page starts
      // after the ones still listed, not after the last page's offset (#641).
      const request = listNotifications({ status: "unread", offset: notifications.length });
      loadMoreNotificationsRef.current = request;
      const response = await request;
      if (!isCurrentList()) {
        return;
      }
      setNotifications((current) => [
        ...current,
        // Skip what is already listed (one that arrived since shifts the list down a place) and what was read here.
        ...response.items.filter(
          (item) => !readNotificationIdsRef.current.has(item.id) && !current.some((listed) => listed.id === item.id)
        )
      ]);
      setHasMoreNotifications(response.pagination.hasMore);
    } catch (caught) {
      if (isCurrentList()) {
        setNotificationError(safeProfileError(caught, "We could not load more notifications."));
      }
    } finally {
      if (isCurrentList()) {
        loadMoreNotificationsRef.current = null;
        setIsLoadingMoreNotifications(false);
      }
    }
  }

  function showDashboard() {
    setActiveView("dashboard");
    setNotificationError(null);
  }

  function showSettings() {
    setActiveView("settings");
    setPasswordChangeError(null);
  }

  async function selectNotification(notification: SeasonNotification) {
    setSelectedNotification(notification);
    setSelectedInviteActionStatus(null);
    setNotificationError(null);

    // An invite still open to answer stays unread until it is answered (#630).
    if (notification.status === "unread" && !isAnswerableInvite(notification)) {
      if (!(await markRead(notification))) {
        return;
      }
      // Opening it is the confirmation, so it says so (#361).
      showSuccess("Notification marked as read.");
    }

    if (notification.type === "season_rules_updated" && notification.seasonId) {
      navigate(`/seasons/${encodeURIComponent(notification.seasonId)}?rules=open`);
    }
  }

  // Marks a notification read and drops it from the unread list; false when that fails.
  async function markRead(notification: SeasonNotification): Promise<boolean> {
    setPendingNotificationReads((count) => count + 1);
    try {
      // After the Load more page in flight, whatever it brings (#641). The rows are off while a page loads, but an
      // invite answered meanwhile gets here.
      await loadMoreNotificationsRef.current?.catch(() => undefined);
      const readNotification = await markNotificationRead(notification.id);
      readNotificationIdsRef.current.add(notification.id);
      setNotifications((current) => current.filter((item) => item.id !== notification.id));
      setSelectedNotification({
        ...notification,
        readAt: readNotification.readAt,
        status: readNotification.status
      });
      return true;
    } catch (caught) {
      setNotificationError(safeProfileError(caught, "We could not mark this notification read."));
      return false;
    } finally {
      setPendingNotificationReads((count) => count - 1);
    }
  }

  function handlePasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordChangeError(null);

    if (!currentPassword || !newPassword) {
      setPasswordChangeError("Enter your current password and a new password.");
      return;
    }

    confirmAction({
      confirmLabel: "Change password",
      message: "Change your password? You'll use the new password the next time you sign in.",
      run: async () => {
        setIsChangingPassword(true);
        try {
          await changePassword({ currentPassword, newPassword });
          setCurrentPassword("");
          setNewPassword("");
          // The server ended every session of this player, this one too: sign in again (#589).
          if (isSaveStillCurrent()) {
            setSession({ message: "Password changed. Sign in with your new password.", status: "unauthenticated" });
          }
          // The sign-in page says so instead of a toast here.
          return null;
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not change your password."));
        } finally {
          setIsChangingPassword(false);
        }
      },
      title: "Change password"
    });
  }

  function handleInviteAction(action: InviteAction) {
    const inviteId = selectedNotification?.resourceId;
    if (!inviteId) {
      setNotificationError("This invite notification is missing its invite reference.");
      return;
    }

    setNotificationError(null);
    const label = action === "accept" ? "Accept invite" : "Decline invite";
    // The answer confirms first and shows as a toast, not inline text (#361).
    confirmAction({
      confirmLabel: label,
      danger: action === "decline",
      message: `${action === "accept" ? "Accept" : "Decline"} the invite to ${notificationSubject(selectedNotification)}?`,
      run: () => answerInvite(selectedNotification, inviteId, action),
      title: label
    });
  }

  async function answerInvite(notification: SeasonNotification, inviteId: string, action: InviteAction) {
    setIsSubmittingInviteAction(true);
    try {
      const invite =
        action === "accept"
          ? await acceptSeasonInviteById(inviteId)
          : await declineSeasonInviteById(inviteId);
      const status = resolveInviteActionStatus(invite.status);
      setSelectedInviteActionStatus(status);
      if (action === "accept") {
        refreshMenuProfile();
      }
      // Answered, it is closed even if the read below fails, so a reselect retries the read, not the answer.
      const answered = { ...notification, inviteClosed: true };
      setNotifications((current) => current.map((item) => (item.id === answered.id ? answered : item)));
      setSelectedNotification(answered);
      // Answered, it leaves the unread list (#630). A failure here shows its own error, never a failed answer.
      await markRead(answered);
      return status ? inviteActionMessage(status) : "Invite updated.";
    } catch (caught) {
      throw new Error(
        safeProfileError(
          caught,
          action === "accept" ? "We could not accept this invite." : "We could not decline this invite."
        )
      );
    } finally {
      setIsSubmittingInviteAction(false);
    }
  }

  function handleProfileSummaryEditClick() {
    if (isEditingProfileSummary) {
      saveProfileSummary();
      return;
    }

    beginProfileSummaryEdit();
  }

  function submitProfileSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    saveProfileSummary();
  }

  function saveProfileSummary() {
    if (!profile) {
      return;
    }

    const normalizedUsername = draftUsername.trim();
    if (normalizedUsername === "") {
      setError("Username is required.");
      return;
    }

    const payload: { priceCurrency?: PriceCurrency; selectedTitleId?: string | null; username?: string } = {};
    if (normalizedUsername !== profile.username) {
      payload.username = normalizedUsername;
    }

    const currentSelectedTitleId = profile.selectedTitle?.id ?? null;
    const nextSelectedTitleId = draftTitleId || null;
    if (nextSelectedTitleId !== currentSelectedTitleId) {
      payload.selectedTitleId = nextSelectedTitleId;
    }

    if (draftPriceCurrency !== profile.priceCurrency) {
      payload.priceCurrency = draftPriceCurrency;
    }

    if (Object.keys(payload).length === 0) {
      setIsEditingProfileSummary(false);
      return;
    }

    setError(null);
    const titleName = profile.availableTitles.find((title) => title.id === nextSelectedTitleId)?.name;
    confirmAction({
      confirmLabel: "Save profile summary",
      message: `Save your profile summary? Username ${normalizedUsername}, ${titleName ? `title ${titleName}` : "no title"}${
        payload.priceCurrency ? `, prices in ${PRICE_CURRENCY_LABELS[payload.priceCurrency]}` : ""
      }.`,
      run: async () => {
        setIsSavingProfileSummary(true);
        try {
          const updatedProfile = await updateProfile(payload);
          if (!isSaveStillCurrent()) {
            return null;
          }
          setProfile(updatedProfile);
          setDraftUsername(updatedProfile.username);
          setDraftTitleId(updatedProfile.selectedTitle?.id ?? "");
          setDraftPriceCurrency(updatedProfile.priceCurrency);
          setIsEditingProfileSummary(false);
          syncSessionUser(updatedProfile);
          return undefined;
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not save your profile."));
        } finally {
          setIsSavingProfileSummary(false);
        }
      },
      success: "Profile summary saved.",
      title: "Save profile summary"
    });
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

  function closeProfilePictureDialog() {
    setProfilePictureFile(null);
    setProfilePictureFileName("");
    setIsProfilePictureDialogOpen(false);
  }

  function handleUploadProfilePicture() {
    const file = profilePictureFile;
    if (!file) {
      return;
    }

    setError(null);
    confirmAction({
      confirmLabel: "Upload picture",
      message: `Upload ${file.name} as your profile picture?`,
      run: async () => {
        setIsUploadingProfilePicture(true);
        try {
          const updatedProfile = await uploadProfileAvatar(file);
          return applyProfilePicture(updatedProfile);
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not update your profile picture."));
        } finally {
          setIsUploadingProfilePicture(false);
        }
      },
      success: "Profile picture saved.",
      title: "Upload profile picture"
    });
  }

  function handleRemoveProfilePicture() {
    if (!profile?.avatarUrl) {
      return;
    }

    setError(null);
    confirmAction({
      confirmLabel: "Remove picture",
      danger: true,
      message: `Remove your profile picture? ${CANNOT_UNDO}`,
      run: async () => {
        setIsRemovingProfilePicture(true);
        try {
          const updatedProfile = await removeProfileAvatar();
          return applyProfilePicture(updatedProfile);
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not remove your profile picture."));
        } finally {
          setIsRemovingProfilePicture(false);
        }
      },
      success: "Profile picture removed.",
      title: "Remove profile picture"
    });
  }

  // Null closes the confirm step silently when a newer profile load has replaced this one.
  function applyProfilePicture(updatedProfile: ProfileDetail): null | undefined {
    if (!isSaveStillCurrent()) {
      return null;
    }
    setProfile(updatedProfile);
    closeProfilePictureDialog();
    syncSessionUser(updatedProfile);
    return undefined;
  }

  if (profile === null && !error) {
    return <section aria-busy={isLoading} aria-label="Profile" />;
  }

  if (profile === null) {
    return (
      <section aria-label="Profile" className="section psl-page-section psl-profile-page">
        <div className="psl-profile-workspace">
          <section className="psl-profile-section-page">
            <h2>Profile unavailable</h2>
            <p role="alert">{error ?? "We could not load your profile."}</p>
          </section>
        </div>
      </section>
    );
  }

  const profileTitle = profile.selectedTitle?.name ?? "";

  return (
    <section aria-label="Profile" className="section psl-page-section psl-profile-page">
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
            {isEditingProfileSummary ? <Save aria-hidden="true" size={20} /> : <Pencil aria-hidden="true" size={20} />}
          </button>
          {isEditingProfileSummary ? (
            <button
              aria-label="Edit Profile Picture"
              className="psl-profile-picture psl-profile-picture-edit-trigger"
              onClick={(event) => {
                // Safari doesn't focus a clicked button, and the dialog returns focus to what had it on open.
                event.currentTarget.focus();
                setIsProfilePictureDialogOpen(true);
              }}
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
              <label className="psl-profile-field-label" htmlFor="profile-price-currency">
                Price currency
              </label>
              <div className="select psl-profile-sidebar-select">
                <select
                  disabled={isSavingProfileSummary}
                  id="profile-price-currency"
                  onChange={(event) => setDraftPriceCurrency(event.target.value === "eur" ? "eur" : "usd")}
                  value={draftPriceCurrency}
                >
                  <option value="usd">{PRICE_CURRENCY_LABELS.usd}</option>
                  <option value="eur">{PRICE_CURRENCY_LABELS.eur}</option>
                </select>
              </div>
            </form>
          ) : (
            <>
              <h2>{profile.username}</h2>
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
                <button
                  aria-pressed={activeView === "notifications"}
                  className={
                    activeView === "notifications"
                      ? "psl-profile-sidebar-item is-active"
                      : "psl-profile-sidebar-item"
                  }
                  onClick={() => leaveSettings(() => void openNotifications())}
                  type="button"
                >
                  Notifications
                </button>
                <button
                  aria-pressed={activeView === "settings"}
                  className={
                    activeView === "settings"
                      ? "psl-profile-sidebar-item is-active"
                      : "psl-profile-sidebar-item"
                  }
                  onClick={showSettings}
                  type="button"
                >
                  Settings
                </button>
              </nav>
            </>
          )}
        </aside>
        <div className="psl-profile-dashboard-stack">
          {error ? <p role="alert">{error}</p> : null}
          {activeView === "notifications" ? (
            <ProfileNotificationsPanel
              error={notificationError}
              hasMore={hasMoreNotifications}
              isLoading={isLoadingNotifications}
              isLoadingMore={isLoadingMoreNotifications}
              isReadPending={pendingNotificationReads > 0}
              isSubmittingInviteAction={isSubmittingInviteAction}
              notifications={notifications}
              onBack={showDashboard}
              onInviteAction={handleInviteAction}
              onLoadMore={() => void loadMoreNotifications()}
              onSelectNotification={(notification) => void selectNotification(notification)}
              selectedNotification={selectedNotification}
              selectedInviteActionStatus={selectedInviteActionStatus}
              viewerId={session.user.id}
            />
          ) : activeView === "settings" ? (
            <AccountSettingsPanel
              currentPassword={currentPassword}
              error={passwordChangeError}
              isSubmitting={isChangingPassword}
              newPassword={newPassword}
              onBack={() => leaveSettings(showDashboard)}
              onCurrentPasswordChange={setCurrentPassword}
              onNewPasswordChange={setNewPassword}
              onSubmit={handlePasswordChange}
            >
              <TimezoneSettingsForm
                onUnsavedChange={setIsTimezoneUnsaved}
                onSaved={(updatedProfile) => {
                  if (!isSaveStillCurrent()) {
                    return;
                  }
                  setProfile(updatedProfile);
                  syncSessionUser(updatedProfile);
                }}
                timezone={profile.timezone}
              />
            </AccountSettingsPanel>
          ) : (
            <>
              <section className="psl-profile-section-page" aria-labelledby="profile-section-heading">
                <DashboardSeasonPanel summary={profile.currentSeason} />
                {profile.currentSeason.seasonProgress && profile.currentSeason.seasonId ? (
                  <DashboardSeasonProgress
                    progress={profile.currentSeason.seasonProgress}
                    seasonId={profile.currentSeason.seasonId}
                  />
                ) : null}
              </section>
              <section className="psl-profile-section-page" aria-labelledby="dashboard-league-stats-heading">
                <DashboardLeagueStatsPanel
                  insights={profile.leagueInsights}
                  leagueStats={profile.leagueStats}
                  playoffStats={profile.playoffStats}
                  spotlight={profile.deckSpotlight}
                />
              </section>
              <section className="psl-profile-section-page" aria-labelledby="dashboard-streak-heading">
                <DashboardStreakPanel streak={profile.streak} />
                <DashboardRecentMatchesPanel matches={profile.recentMatches} />
              </section>
              <section
                className="psl-profile-section-page"
                aria-labelledby="dashboard-deck-spotlight-heading"
              >
                <DashboardDeckSpotlightPanel spotlight={profile.deckSpotlight} />
              </section>
              <section
                className="psl-profile-section-page"
                aria-labelledby="dashboard-win-rate-trend-heading"
              >
                <DashboardWinRateTrend history={profile.seasonHistory} />
                <DashboardSeasonHistoryPanel history={profile.seasonHistory} />
              </section>
              <section
                className="psl-profile-section-page"
                aria-labelledby="dashboard-vault-summary-heading"
              >
                <DashboardVaultSummaryPanel summary={profile.vaultSummary} />
              </section>
            </>
          )}
        </div>
      </div>
      {isProfilePictureDialogOpen ? (
        <div
          className="psl-profile-picture-modal-backdrop"
          // A stray click on the backdrop would drop focus to the page, out of reach of Escape and Tab.
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
            }
          }}
        >
          <section
            aria-labelledby="profile-picture-dialog-heading"
            aria-modal="true"
            className="psl-profile-picture-modal"
            onKeyDown={pictureDialog.handleKeyDown}
            ref={pictureDialog.dialogRef}
            role="dialog"
            tabIndex={-1}
          >
            <div className="psl-profile-picture-modal-header">
              <h2 id="profile-picture-dialog-heading">Edit Profile Picture</h2>
              <button
                aria-label="Close profile picture editor"
                className="psl-profile-picture-modal-close"
                onClick={closeProfilePictureDialog}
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
                onClick={handleUploadProfilePicture}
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
                  onClick={handleRemoveProfilePicture}
                  type="button"
                >
                  {isRemovingProfilePicture ? "Removing profile picture" : "Remove profile picture"}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
      {confirmElements}
      {leaveWarning}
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
      <PlayerAvatar
        alt={`${username} profile picture`}
        name={username}
        src={avatarUrl}
        style={{ borderRadius: "999px", height: "100%", objectFit: "cover", width: "100%" }}
      />
    );
  }

  return <MagicSymbol className="psl-profile-picture-symbol mana-white" symbolClass="ms-w" />;
}

function AccountSettingsPanel({
  children,
  currentPassword,
  error,
  isSubmitting,
  newPassword,
  onBack,
  onCurrentPasswordChange,
  onNewPasswordChange,
  onSubmit
}: {
  children: ReactNode;
  currentPassword: string;
  error: string | null;
  isSubmitting: boolean;
  newPassword: string;
  onBack: () => void;
  onCurrentPasswordChange: (value: string) => void;
  onNewPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <section aria-labelledby="account-settings-heading" className="psl-profile-section-page">
      <div className="psl-profile-notifications-header">
        <div className="psl-profile-notifications-title">
          <h2 id="account-settings-heading">Settings</h2>
        </div>
        <button className="button psl-vault-action-button" onClick={onBack} type="button">
          Dashboard
        </button>
      </div>
      <form className="box psl-auth-form" onSubmit={onSubmit}>
        <div className="field">
          <label className="label" htmlFor="profile-current-password">
            Current password
          </label>
          <div className="control">
            <input
              autoComplete="current-password"
              className="input"
              id="profile-current-password"
              onChange={(event) => onCurrentPasswordChange(event.target.value)}
              type="password"
              value={currentPassword}
            />
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor="profile-new-password">
            New password
          </label>
          <div className="control">
            <input
              autoComplete="new-password"
              className="input"
              id="profile-new-password"
              maxLength={128}
              minLength={8}
              onChange={(event) => onNewPasswordChange(event.target.value)}
              type="password"
              value={newPassword}
            />
          </div>
          <p className="help">
            Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.
          </p>
        </div>
        {error ? <p className="help is-danger">{error}</p> : null}
        <button className="button is-primary" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Changing password" : "Change password"}
        </button>
      </form>
      {children}
    </section>
  );
}

function TimezoneSettingsForm({
  onSaved,
  onUnsavedChange,
  timezone
}: {
  onSaved: (updatedProfile: ProfileDetail) => void;
  onUnsavedChange: (isUnsaved: boolean) => void;
  timezone: string | null;
}) {
  // "" is the browser's own zone, saved as null.
  const savedTimezone = timezone ?? "";
  const [draftTimezone, setDraftTimezone] = useState(savedTimezone);
  // The select follows the saved zone whenever the profile loads or saves a different one.
  const [followedTimezone, setFollowedTimezone] = useState(savedTimezone);
  if (followedTimezone !== savedTimezone) {
    setFollowedTimezone(savedTimezone);
    setDraftTimezone(savedTimezone);
  }
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const savedOption = TIME_ZONE_OPTIONS.find((option) => option.value === savedTimezone);
  // The server accepts any IANA name, so a zone saved in another browser may be missing from this list.
  const isSavedOptionMissing = savedTimezone !== "" && !savedOption;
  const isUnsaved = draftTimezone !== savedTimezone;
  useEffect(() => {
    onUnsavedChange(isUnsaved);
    // A closed form holds nothing unsaved.
    return () => onUnsavedChange(false);
  }, [isUnsaved, onUnsavedChange]);

  // Saving confirms first; an error stays in the confirm step (#361).
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draftLabel = draftTimezone
      ? (TIME_ZONE_OPTIONS.find((option) => option.value === draftTimezone)?.label ?? draftTimezone)
      : `your browser's time zone (${browserTimezone})`;
    confirmAction({
      confirmLabel: "Save timezone",
      message: `Save your timezone as ${draftLabel}?`,
      run: async () => {
        setIsSaving(true);
        try {
          const updatedProfile = await updateProfile({ timezone: draftTimezone || null });
          setDraftTimezone(updatedProfile.timezone ?? "");
          onSaved(updatedProfile);
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not save your timezone."));
        } finally {
          setIsSaving(false);
        }
      },
      success: "Timezone saved.",
      title: "Save timezone"
    });
  }

  return (
    <form className="box psl-auth-form" onSubmit={handleSubmit}>
      {confirmElements}
      <div className="field">
        <label className="label" htmlFor="profile-timezone">
          Timezone
        </label>
        <div className="control">
          <div className="select">
            <select
              aria-describedby="profile-timezone-saved"
              disabled={isSaving}
              id="profile-timezone"
              onChange={(event) => setDraftTimezone(event.target.value)}
              value={draftTimezone}
            >
              <option value="">Use my browser's time zone ({browserTimezone})</option>
              {isSavedOptionMissing ? <option value={savedTimezone}>{savedTimezone}</option> : null}
              {TIME_ZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="help" id="profile-timezone-saved">
          {savedTimezone
            ? `Saved: ${savedOption?.label ?? savedTimezone}`
            : `Saved: your browser's time zone (${browserTimezone} right now)`}
        </p>
        {isUnsaved ? <p className="help is-warning">Not saved yet</p> : null}
      </div>
      <button className="button is-primary" disabled={isSaving || !isUnsaved} type="submit">
        {isSaving ? "Saving timezone" : "Save timezone"}
      </button>
    </form>
  );
}

function ProfileNotificationsPanel({
  error,
  hasMore,
  isLoading,
  isLoadingMore,
  isReadPending,
  isSubmittingInviteAction,
  notifications,
  onBack,
  onInviteAction,
  onLoadMore,
  onSelectNotification,
  selectedNotification,
  selectedInviteActionStatus,
  viewerId
}: {
  error: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  isReadPending: boolean;
  isSubmittingInviteAction: boolean;
  notifications: SeasonNotification[];
  onBack: () => void;
  onInviteAction: (action: InviteAction) => void;
  onLoadMore: () => void;
  onSelectNotification: (notification: SeasonNotification) => void;
  selectedNotification: SeasonNotification | null;
  selectedInviteActionStatus: ResolvedInviteActionStatus | null;
  // The signed-in player, whose own actions read "You …".
  viewerId: string;
}) {
  return (
    <section
      aria-labelledby="profile-notifications-heading"
      className="psl-profile-section-page psl-profile-notifications"
    >
      <div className="psl-profile-notifications-header">
        <div className="psl-profile-notifications-title">
          <h2 id="profile-notifications-heading">Notifications</h2>
        </div>
        <button className="button psl-vault-action-button" onClick={onBack} type="button">
          Dashboard
        </button>
      </div>
      {error ? <p className="psl-profile-notifications-error" role="alert">{error}</p> : null}
      <div className="psl-profile-notifications-layout">
        <div className="psl-profile-notification-list" aria-label="Unread messages">
          {!isLoading && notifications.length > 0 ? (
            notifications.map((notification) => (
              <button
                className="psl-profile-notification-item"
                disabled={isLoadingMore}
                key={notification.id}
                onClick={() => onSelectNotification(notification)}
                type="button"
              >
                {/* The dot is for the eye; a screen reader hears "Unread" first (#697). */}
                {notification.status === "unread" ? (
                  <span className="psl-profile-notification-unread">
                    <span className="is-sr-only">Unread</span>
                  </span>
                ) : null}
                {/* Who did what, the server's own sentence in full (it names the match from the reader's side, at
                    its end), then the season and when (#697). */}
                <span className="psl-profile-notification-copy">
                  <h3>{notificationPhrase(notification, viewerId)}</h3>
                  {notification.body ? <p className="psl-profile-notification-preview">{notification.body}</p> : null}
                  <p>
                    {notification.seasonName}
                    {notification.seasonName && notification.createdAt ? " · " : null}
                    {notification.createdAt ? (
                      <time dateTime={notification.createdAt}>{formatLogTime(notification.createdAt)}</time>
                    ) : null}
                  </p>
                </span>
              </button>
            ))
          ) : (
            <p className="psl-profile-notifications-empty">
              {!isLoading && hasMore ? "No unread messages here. Load more to see older ones." : "No unread messages."}
            </p>
          )}
          {!isLoading && hasMore ? (
            <button
              className="button psl-vault-action-button"
              disabled={isLoadingMore || isReadPending}
              onClick={onLoadMore}
              type="button"
            >
              Load more
            </button>
          ) : null}
        </div>
        <article className="psl-profile-notification-detail" aria-live="polite">
          {selectedNotification ? (
            <>
              <div className="psl-profile-notification-copy">
                <p className="psl-profile-notification-from">
                  {`From ${notificationSender(selectedNotification)}`}
                </p>
                <h3>{notificationSubject(selectedNotification)}</h3>
                {selectedNotification.type === "season_invite" ? (
                  <p>
                    {selectedNotification.inviteClosed
                      ? "This invite is no longer available."
                      : "You have been invited to accept or decline this season invite."}
                  </p>
                ) : selectedNotification.body ? (
                  <p>{selectedNotification.body}</p>
                ) : null}
              </div>
              <NotificationActionLink notification={selectedNotification} />
              {isAnswerableInvite(selectedNotification) ? (
                selectedInviteActionStatus ? null : (
                  <div className="psl-profile-notification-actions">
                    <button
                      className="button psl-vault-action-button"
                      disabled={isSubmittingInviteAction}
                      onClick={() => onInviteAction("accept")}
                      type="button"
                    >
                      Accept invite
                    </button>
                    <button
                      className="button psl-vault-action-button is-danger is-outlined"
                      disabled={isSubmittingInviteAction}
                      onClick={() => onInviteAction("decline")}
                      type="button"
                    >
                      Decline invite
                    </button>
                  </div>
                )
              ) : null}
            </>
          ) : (
            <p className="psl-profile-notifications-empty">Select a message.</p>
          )}
        </article>
      </div>
    </section>
  );
}

function thisWeekText({ hasBye, opponent, seasonProgress }: ProfileCurrentSeason): string {
  if (!opponent) {
    return hasBye ? "Bye this week" : "Not available";
  }
  const versus = `vs ${playerName(opponent)}`;
  const match = seasonProgress?.matches.find((candidate) => candidate.matchId === opponent.matchId);
  return match ? `${versus} · ${seasonMatchResult(match)}` : versus;
}

export function DashboardSeasonPanel({ summary }: { summary: ProfileCurrentSeason }) {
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
            <LeagueStat label="Start Date" value={formatOptionalDate(summary.startDate, "Not available")} />
            <LeagueStat label="Deck Size" value={formatInteger(summary.deckSize)} />
            <LeagueStat label="Player Limit" value={formatInteger(summary.participantLimit)} />
          </dl>
        </div>
      </article>
    );
  }

  const winRate = summary.currentWinRate ?? "0%";
  const progress = summary.seasonProgress;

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
          {progress ? (
            <LeagueStat
              label="Game Record"
              value={`${progress.record.gameWins}-${progress.record.gameLosses}`}
            />
          ) : null}
          <LeagueStat label="Standing" value={summary.currentStanding ?? "Not available"} />
          <LeagueStat label="This week" value={thisWeekText(summary)} />
          <LeagueStat label="Deck Size" value={formatInteger(summary.deckSize)} />
          <LeagueStat label="Player Limit" value={formatInteger(summary.participantLimit)} />
          <LeagueStat label="Packs Remaining" value={summary.packsRemaining ?? "Not available"} />
        </dl>
      </div>
    </article>
  );
}

function DashboardLeagueStatsPanel({
  insights,
  leagueStats,
  playoffStats,
  spotlight
}: {
  insights: ProfileDetail["leagueInsights"];
  leagueStats: ProfileDetail["leagueStats"];
  playoffStats: ProfileDetail["playoffStats"];
  spotlight: ProfileDetail["deckSpotlight"];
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
            aria-label={`Career win rate ${leagueStats.careerWinRate} with ${countLabel(leagueStats.careerWins, "win")} and ${countLabel(leagueStats.careerLosses, "loss", "losses")}`}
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
        <DashboardLeagueInsights insights={insights} spotlight={spotlight} />
      </div>
    </>
  );
}

function winRateRingStyle(winRate: string): CSSProperties {
  return { "--psl-win-rate": winRate } as CSSProperties;
}

// An invite the player can still accept or decline (#272): it stays unread until answered (#630).
function isAnswerableInvite(notification: SeasonNotification): boolean {
  return (
    notification.type === "season_invite" &&
    notification.resourceType === "season_invite" &&
    notification.resourceId !== null &&
    !notification.inviteClosed
  );
}

// "Friday Sealed – Match time"; an app-wide notice is just "PSL".
function notificationSubject(notification: SeasonNotification): string {
  // A type newer than this page keeps its own title.
  const heading = NOTIFICATION_HEADINGS[notification.type] ?? notification.title;
  return notification.type === "system" ? heading : `${notification.seasonName ?? "PSL"} – ${heading}`;
}

// What happened, as [what the sender did, the words with no sender] (#697, AID-673). match_result_entered,
// match_result, playoffs and weekly_add_reopened carry several events, told apart only by their stored titles (the keys migration 0039
// matched on), so they have a phrase per title.
type NotificationPhrase = [action: string, withoutSender: string];
const NOTIFICATION_PHRASES: Partial<Record<NotificationType, NotificationPhrase | Record<string, NotificationPhrase>>> = {
  season_invite: ["invited you", "You were invited to a season"],
  invite_declined: ["declined an invite", "An invite was declined"],
  match_result_entered: {
    "Match result entered": ["entered a result", "A result was entered"],
    "Match result edited": ["edited a result", "A result was edited"],
    "Match result withdrawn": ["withdrew a result", "A result was withdrawn"]
  },
  match_result: {
    // Only the deadline's auto-confirm has no sender.
    "Match result confirmed": ["confirmed a result", "A result was confirmed automatically"],
    "Match result resolved": ["resolved a disputed result", "A disputed result was resolved"],
    "Match result updated": ["updated a result", "A result was updated"]
  },
  match_dispute: ["disputed a result", "A result was disputed"],
  match_result_reset: ["reset a result", "A result was reset"],
  match_cancelled: ["cancelled a match", "A match was cancelled"],
  playoffs: {
    "Playoff bracket generated": ["generated the playoff bracket", "The playoff bracket was generated"],
    "Playoff seeds adjusted": ["adjusted the playoff seeds", "The playoff seeds were adjusted"],
    "Playoffs approved": ["approved the playoffs", "The playoffs were approved"],
    "Playoff approval reopened": ["reopened playoff approval", "Playoff approval was reopened"]
  },
  season_finalized: ["finalized the season", "The season was finalized"],
  season_settings_updated: ["changed the pack totals", "The pack totals changed"],
  season_rules_updated: ["updated the rules", "The rules were updated"],
  weekly_add_reopened: {
    "Weekly Add reopened": ["reopened your Weekly Add", "Your Weekly Add was reopened"],
    "Weekly Add closed": ["closed your Weekly Add", "Your Weekly Add was closed"]
  }
};
const MATCH_TIME_SET: NotificationPhrase = ["set a match time", "A match time was set"];
const MATCH_TIME_CLEARED: NotificationPhrase = ["cleared a match time", "A match time was cleared"];

// The list's first line: "Bea entered a result", "You approved the playoffs", or plain words with no sender. A kind
// or title this page doesn't know, or a match time without its date field, keeps the server's title.
function notificationPhrase(notification: SeasonNotification, viewerId: string): string {
  const entry = NOTIFICATION_PHRASES[notification.type];
  // The list's metadata keys arrive camel-cased (normalizeMetadata): agreed_match_date is agreedMatchDate.
  const agreedDate = notification.metadata.agreedMatchDate;
  const phrase =
    notification.type === "match_time_updated"
      ? agreedDate === null
        ? MATCH_TIME_CLEARED
        : typeof agreedDate === "string"
          ? MATCH_TIME_SET
          : undefined
      : Array.isArray(entry)
        ? entry
        : entry && Object.hasOwn(entry, notification.title)
          ? entry[notification.title]
          : undefined;
  if (!phrase) {
    return notification.title;
  }
  const sender = notification.actorUserId !== null && notification.actorUserId === viewerId ? "You" : notification.actorName;
  return sender ? `${sender} ${phrase[0]}` : phrase[1];
}

// The sender's display name, else username, as the server names them; PSL when no one sent it.
function notificationSender(notification: SeasonNotification): string {
  return notification.actorName ?? "PSL";
}

// The page a notification is about: its match, its bracket, its season, or the player's Weekly Add.
function NotificationActionLink({ notification }: { notification: SeasonNotification }) {
  if (!notification.seasonId) {
    return null;
  }
  const season = `/seasons/${encodeURIComponent(notification.seasonId)}`;
  const resource = notification.resourceId ? encodeURIComponent(notification.resourceId) : null;
  let action: { label: string; onClick?: (event: MouseEvent) => void; to: string } | null = null;
  if (notification.resourceType === "season_match" && resource) {
    action = { label: "Open match", to: `${season}/matches/${resource}` };
  } else if (notification.type === "playoffs" && resource) {
    action = { label: "View bracket", to: `${season}/playoffs/${resource}` };
  } else if (notification.type === "season_rules_updated") {
    action = { label: "View season", to: `${season}?rules=open` };
  } else if (
    notification.type === "season_finalized" ||
    notification.type === "season_settings_updated"
  ) {
    action = { label: "View season", to: season };
  } else if (notification.type === "weekly_add_reopened") {
    const week = notification.metadata.weekNumber;
    // The week in the Weekly Add's own window; on a phone or with pop-ups blocked, the season page and its Weekly Add.
    action = {
      label: "Open Weekly Add",
      onClick: (event) => {
        const path = `/window${season}/weekly-add${typeof week === "number" ? `?week=${week}` : ""}`;
        if (openViewerWindow("weekly-add", path) === "window") {
          event.preventDefault();
        }
      },
      to: season
    };
  }
  return action ? (
    <div className="psl-profile-notification-actions">
      <Link className="button psl-vault-action-button" onClick={action.onClick} to={action.to}>
        {action.label}
      </Link>
    </div>
  ) : null;
}

function inviteActionMessage(status: SeasonInviteStatus): string {
  if (status === "accepted") {
    return "Invite accepted.";
  }
  if (status === "declined") {
    return "Invite declined.";
  }
  return "Invite updated.";
}

function resolveInviteActionStatus(status: SeasonInviteStatus): ResolvedInviteActionStatus | null {
  if (status === "accepted" || status === "declined") {
    return status;
  }
  return null;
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

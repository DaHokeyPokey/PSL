import { Pencil } from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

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
  type ProfileDetail,
  uploadProfileAvatar,
  updateProfile
} from "../../api/profile";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { formatMatchTime } from "../../app/formatTime";
import { appNow } from "../../app/sandboxClock";
import { openViewerWindow } from "../../app/viewerWindows";
import { hasPermission } from "../../auth/permissions";
import { NotificationItem } from "../../components/NotificationItem";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { SegmentedControl } from "../../components/SegmentedControl";
import { tabPanelId, Tabs } from "../../components/Tabs";
import { UnreadBadge, unreadBadgeCount } from "../../components/UnreadBadge";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useDialogFocus } from "../../components/useDialogFocus";
import { useIsPhone } from "../../components/useIsPhone";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { ProfileDecksTab } from "./ProfileDecksTab";
import {
  DashboardDeckSpotlightPanel,
  DashboardLeaguePanel,
  DashboardRecentFormPanel,
  DashboardSummaryRow,
  DashboardVaultSummaryPanel
} from "./ProfileDashboardPanels";
import { ProfileSeasonTab, profileSeasonOptions } from "./ProfileSeasonTab";
import { loadProfileUnreadBadge } from "./profileUnreadBadge";

const PRICE_CURRENCY_LABELS: Record<PriceCurrency, string> = { usd: "USD ($)", eur: "EUR (€)" };
// The hero's edit form, which its Save outside the form sends.
const PROFILE_EDIT_FORM_ID = "psl-profile-edit-form";
type InviteAction = "accept" | "decline";
type ResolvedInviteActionStatus = Extract<SeasonInviteStatus, "accepted" | "declined">;
type NotificationStatus = "all" | "unread";

// The page's tabs, in the address as ?tab= (#707, AID-912); Dashboard is the default.
type ProfileTab = "dashboard" | "decks" | "notifications" | "season" | "settings";
const PROFILE_TAB_IDS: readonly ProfileTab[] = ["dashboard", "season", "decks", "notifications", "settings"];
const PROFILE_TAB_LABELS: Record<ProfileTab, string> = {
  dashboard: "Dashboard",
  decks: "Decks",
  notifications: "Notifications",
  season: "Season",
  settings: "Settings"
};

// ?view= is the address's older name for it (#742, #690).
function profileTabOf(search: URLSearchParams): ProfileTab {
  const requested = search.get("tab") ?? search.get("view");
  return PROFILE_TAB_IDS.find((tab) => tab === requested) ?? "dashboard";
}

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
  const isPhone = useIsPhone();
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
  const pictureDialog = useDialogFocus({
    isOpen: isProfilePictureDialogOpen,
    isPending: isUploadingProfilePicture || isRemovingProfilePicture,
    onClose: closeProfilePictureDialog
  });
  const navigate = useNavigate();
  // The open tab and the Season tab's season live in the address, so a reload or a link keeps them and Back returns
  // to the previous tab (#707, AID-912). Home's All notifications and the user menu's Settings link to theirs.
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = profileTabOf(searchParams);
  const seasonParam = searchParams.get("season");
  const [notificationStatus, setNotificationStatus] = useState<NotificationStatus>("unread");
  const [notifications, setNotifications] = useState<SeasonNotification[]>([]);
  const [selectedNotification, setSelectedNotification] = useState<SeasonNotification | null>(null);
  // Where the picked message was listed, so a phone keeps it there once the Unread list drops it as read (#709).
  const [selectedNotificationIndex, setSelectedNotificationIndex] = useState(0);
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
  // Each open of Notifications, or of its Unread or All view, starts a new list; a page from an earlier one is
  // dropped (#641).
  const notificationListRef = useRef(0);
  // A page the server worked out before a read reached it can land after the read: Unread drops these (#641), and
  // All shows them as read here (#707).
  const readNotificationsRef = useRef(new Map<string, Pick<SeasonNotification, "readAt" | "status">>());
  // Invite messages answered here, closed in any page that lands later, even if their read failed (#630, #707).
  const answeredInviteIdsRef = useRef(new Set<string>());
  // The list now open, "notifications:unread"; null on another tab, so coming back opens a new one.
  const openNotificationListRef = useRef<string | null>(null);
  // The message picked now, so a read that answers after another pick leaves that one shown (#707).
  const selectedNotificationIdRef = useRef<string | null>(null);
  // Counts the player's visits to Notifications: leaving the tab ends one, so a rules link a read held back stays put.
  const notificationsVisitRef = useRef(0);
  useEffect(() => {
    const listKey =
      session.status === "authenticated" && activeTab === "notifications" ? `notifications:${notificationStatus}` : null;
    if (listKey === openNotificationListRef.current) {
      return;
    }
    openNotificationListRef.current = listKey;
    // Opening a list clears its last error, so one from before the player left the tab doesn't come back.
    if (listKey) {
      void openNotifications(notificationStatus);
    } else {
      notificationsVisitRef.current += 1;
    }
  });
  // The Notifications tab's count (#707): one load when the profile opens, then the Unread list's first page and a
  // reload after each read. A count that answers after the player signed out is dropped (D-222).
  const [unreadBadge, setUnreadBadgeState] = useState<{ count: string; userId: string | null }>({
    count: "",
    userId: null
  });
  const unreadCount = unreadBadge.userId === sessionUserId ? unreadBadge.count : "";
  // Counts are numbered as they are asked for, and one shows only if it was asked for after the one shown: an older
  // answer that lands last is dropped. A read drops every count asked for before it.
  const unreadCountRequestsRef = useRef({ shown: 0, started: 0 });
  useEffect(() => {
    if (!sessionUserId) {
      return undefined;
    }
    let isCurrent = true;
    const request = ++unreadCountRequestsRef.current.started;
    void loadProfileUnreadBadge()
      .then((count) => {
        if (isCurrent && request > unreadCountRequestsRef.current.shown) {
          unreadCountRequestsRef.current.shown = request;
          setUnreadBadgeState({ count, userId: sessionUserId });
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [sessionUserId]);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [isSubmittingInviteAction, setIsSubmittingInviteAction] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordChangeError, setPasswordChangeError] = useState<string | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  // Set while the timezone or price currency form holds a value that isn't saved.
  const [isTimezoneUnsaved, setIsTimezoneUnsaved] = useState(false);
  const [isCurrencyUnsaved, setIsCurrencyUnsaved] = useState(false);
  // Leaving the Settings tab drops what its forms hold, the typed password too (#707): the leave warning asked first.
  const [settingsTab, setSettingsTab] = useState(activeTab);
  if (settingsTab !== activeTab) {
    setSettingsTab(activeTab);
    if (settingsTab === "settings") {
      setCurrentPassword("");
      setNewPassword("");
      setPasswordChangeError(null);
    }
  }
  // Leaving warns exactly when it drops typed changes (#361, #707): leaving the page drops them all, and leaving the
  // Settings tab drops its forms. The profile edit sits in the band over every tab, so a tab switch keeps it.
  const isProfileSummaryDirty =
    isEditingProfileSummary &&
    profile !== null &&
    (draftUsername.trim() !== profile.username || (draftTitleId || null) !== (profile.selectedTitle?.id ?? null));
  const isPasswordTyped = currentPassword !== "" || newPassword !== "";
  const isSettingUnsaved = isPasswordTyped || isTimezoneUnsaved || isCurrencyUnsaved;
  const unsavedSettingLabel = isPasswordTyped
    ? "your password change"
    : isTimezoneUnsaved
      ? "your time zone"
      : "your price currency";
  const leaveWarning = useUnsavedChangesWarning(
    isProfileSummaryDirty || isSettingUnsaved,
    isSettingUnsaved ? unsavedSettingLabel : "your profile summary",
    undefined,
    (currentLocation, nextLocation) =>
      isSettingUnsaved &&
      profileTabOf(new URLSearchParams(currentLocation.search)) === "settings" &&
      profileTabOf(new URLSearchParams(nextLocation.search)) !== "settings"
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
  // Counts the profile writes that have landed (a save, a picture, a setting).
  const profileWritesRef = useRef(0);

  if (session.status !== "authenticated") {
    return null;
  }

  // A save's handler keeps the user who started it (sessionUserId from that render). An answer that
  // comes after they signed out, or after the page closed, is dropped: it must not bring back their
  // session or picture.
  function isSaveStillCurrent() {
    return sessionUserId !== null && liveUserIdRef.current === sessionUserId;
  }

  function showUnreadCount(request: number, count: string) {
    if (request > unreadCountRequestsRef.current.shown) {
      unreadCountRequestsRef.current.shown = request;
      setUnreadBadgeState({ count, userId: sessionUserId });
    }
  }

  function syncSessionUser(updatedProfile: ProfileDetail) {
    // A profile just saved is newer than an invite's profile reload still out, as syncMenuProfile does for the menu.
    profileWritesRef.current += 1;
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

  function selectTab(tab: ProfileTab) {
    setSearchParams({ tab });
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

  function cancelProfileSummaryEdit() {
    setIsEditingProfileSummary(false);
    setError(null);
  }

  async function openNotifications(status: NotificationStatus) {
    const list = ++notificationListRef.current;
    // A page that answers after the player signed out is dropped too (D-222).
    const isCurrentList = () => list === notificationListRef.current && isSaveStillCurrent();
    setNotificationError(null);
    setIsLoadingNotifications(true);
    loadMoreNotificationsRef.current = null;
    setIsLoadingMoreNotifications(false);
    const countRequest = status === "unread" ? ++unreadCountRequestsRef.current.started : 0;
    try {
      const response = await listNotifications({ status });
      if (!isCurrentList()) {
        return;
      }
      const items = withLocalAnswers(response.items, status);
      setNotifications(items);
      setHasMoreNotifications(response.pagination.hasMore);
      if (status === "unread") {
        showUnreadCount(countRequest, unreadBadgeCount(items, response.pagination.hasMore));
      }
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

  // A page's rows with what was confirmed here: Unread leaves out the reads and All keeps them, without the dot
  // (#697, #707); an invite answered here stays closed in both.
  function withLocalAnswers(items: SeasonNotification[], status: NotificationStatus) {
    return items
      .filter((item) => status === "all" || !readNotificationsRef.current.has(item.id))
      .map((item) => ({
        ...item,
        ...readNotificationsRef.current.get(item.id),
        ...(answeredInviteIdsRef.current.has(item.id) ? { inviteClosed: true } : null)
      }));
  }

  async function loadMoreNotifications() {
    if (pendingNotificationReads > 0 || loadMoreNotificationsRef.current) {
      return;
    }
    const list = notificationListRef.current;
    const isCurrentList = () => list === notificationListRef.current;
    const status = notificationStatus;
    setNotificationError(null);
    setIsLoadingMoreNotifications(true);
    try {
      // A read notification leaves the server's unread list as well as this one, so the next page starts
      // after the ones still listed, not after the last page's offset (#641). All keeps them, and so does this list.
      const request = listNotifications({ status, offset: notifications.length });
      loadMoreNotificationsRef.current = request;
      const response = await request;
      if (!isCurrentList()) {
        return;
      }
      setNotifications((current) => [
        ...current,
        // Skip what is already listed (one that arrived since shifts the list down a place).
        ...withLocalAnswers(response.items, status).filter((item) => !current.some((listed) => listed.id === item.id))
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

  async function selectNotification(notification: SeasonNotification) {
    const index = notifications.findIndex((item) => item.id === notification.id);
    if (index >= 0) {
      setSelectedNotificationIndex(index);
    }
    selectedNotificationIdRef.current = notification.id;
    const visit = notificationsVisitRef.current;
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

    // Not once another message is picked while its read was out, nor once the player left the tab or the page.
    if (
      notification.type === "season_rules_updated" &&
      notification.seasonId &&
      selectedNotificationIdRef.current === notification.id &&
      notificationsVisitRef.current === visit &&
      isSaveStillCurrent()
    ) {
      navigate(`/seasons/${encodeURIComponent(notification.seasonId)}?rules=open`);
    }
  }

  // Marks a notification read: it leaves the Unread list and loses its dot in All. False when that fails.
  async function markRead(notification: SeasonNotification): Promise<boolean> {
    setPendingNotificationReads((count) => count + 1);
    try {
      // After the Load more page in flight, whatever it brings (#641). The rows are off while a page loads, but an
      // invite answered meanwhile gets here.
      await loadMoreNotificationsRef.current?.catch(() => undefined);
      const readNotification = await markNotificationRead(notification.id);
      const readState = { readAt: readNotification.readAt, status: readNotification.status };
      readNotificationsRef.current.set(notification.id, readState);
      const read = { ...notification, ...readState };
      // The view open now, Unread or All, which may have changed while the read was out (#707).
      setNotifications((current) =>
        openNotificationListRef.current === "notifications:unread"
          ? current.filter((item) => item.id !== notification.id)
          : current.map((item) => (item.id === notification.id ? read : item))
      );
      if (selectedNotificationIdRef.current === notification.id) {
        setSelectedNotification(read);
      }
      // The tab's count follows, unless the player signed out meanwhile (D-222).
      unreadCountRequestsRef.current.shown = unreadCountRequestsRef.current.started;
      if (isSaveStillCurrent()) {
        const request = ++unreadCountRequestsRef.current.started;
        void loadProfileUnreadBadge()
          .then((count) => {
            if (isSaveStillCurrent()) {
              showUnreadCount(request, count);
            }
          })
          .catch(() => undefined);
      }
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
        // The Season tab and the Dashboard show the season joined too (#707). A profile edit keeps its draft, and a
        // write that lands first wins: its answer has the season too.
        const writes = profileWritesRef.current;
        void loadProfile()
          .then((loadedProfile) => {
            if (isSaveStillCurrent() && profileWritesRef.current === writes) {
              setProfile(loadedProfile);
            }
          })
          .catch(() => undefined);
      }
      // Answered, it is closed even if the read below fails, so a reselect retries the read, not the answer, and so is
      // any page of it that lands later.
      answeredInviteIdsRef.current.add(notification.id);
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

    setError(null);
    const titleName = profile.availableTitles.find((title) => title.id === nextSelectedTitleId)?.name;
    confirmAction({
      confirmLabel: "Save profile summary",
      message: `Save your profile summary? Username ${normalizedUsername}, ${titleName ? `title ${titleName}` : "no title"}.`,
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

  // A saved setting keeps the page's profile and the session in step, unless the player signed out meanwhile.
  function applySavedSetting(updatedProfile: ProfileDetail) {
    if (!isSaveStillCurrent()) {
      return;
    }
    setProfile(updatedProfile);
    syncSessionUser(updatedProfile);
  }

  if (profile === null && !error) {
    return <section aria-busy={isLoading} aria-label="Profile" />;
  }

  if (profile === null) {
    return (
      <section aria-label="Profile" className="section psl-page-section psl-profile-page">
        <div className="box psl-season-panel psl-profile-state">
          <h2 className="psl-season-panel-title">Profile unavailable</h2>
          <p role="alert">{error ?? "We could not load your profile."}</p>
        </div>
      </section>
    );
  }

  const currentSeason = profile.currentSeason;
  const seasonChip =
    currentSeason.state === "current" && currentSeason.seasonProgress && currentSeason.seasonName
      ? { className: "psl-season-stage", text: [currentSeason.seasonName, currentSeason.currentStanding].filter(Boolean).join(" · ") }
      : currentSeason.state === "upcoming" && currentSeason.seasonName
        ? { className: "psl-season-stage is-upcoming", text: `${currentSeason.seasonName} · Upcoming` }
        : null;
  const seasonOptions = profileSeasonOptions(currentSeason, profile.seasonHistory);
  const spotlightSetName = profile.deckSpotlight
    ? (profile.seasonHistory.find((row) => row.seasonId === profile.deckSpotlight?.seasonId)?.setName ??
      (currentSeason.seasonId === profile.deckSpotlight.seasonId ? currentSeason.allowedSet?.name : null) ??
      null)
    : null;
  const isPictureBusy = isUploadingProfilePicture || isRemovingProfilePicture;

  return (
    <section aria-label="Profile" className="section psl-page-section psl-profile-page">
      {/* Off the Dashboard the band keeps only the avatar, the name and Edit profile (mockup frames 2, 3). */}
      <div className={activeTab === "dashboard" ? "box psl-profile-band" : "box psl-profile-band is-compact"}>
        {isEditingProfileSummary ? (
          <div className="psl-profile-hero is-editing">
            <button
              aria-label="Edit Profile Picture"
              className="psl-profile-avatar-button"
              onClick={(event) => {
                // Safari doesn't focus a clicked button, and the dialog returns focus to what had it on open.
                event.currentTarget.focus();
                setIsProfilePictureDialogOpen(true);
              }}
              type="button"
            >
              <PlayerAvatar className="psl-profile-avatar" name={profile.username} src={profile.avatarUrl} />
              <span aria-hidden="true" className="psl-profile-avatar-overlay">
                Change picture
              </span>
            </button>
            <form className="psl-profile-edit-form" id={PROFILE_EDIT_FORM_ID} onSubmit={submitProfileSummary}>
              <label className="psl-profile-edit-field">
                <span>Username</span>
                <input
                  className="input"
                  disabled={isSavingProfileSummary}
                  onChange={(event) => setDraftUsername(event.target.value)}
                  required
                  type="text"
                  value={draftUsername}
                />
              </label>
              <label className="psl-profile-edit-field">
                <span>Title</span>
                <span className="select">
                  <select
                    disabled={isSavingProfileSummary}
                    onChange={(event) => setDraftTitleId(event.target.value)}
                    value={draftTitleId}
                  >
                    <option value="">No title</option>
                    {profile.availableTitles.map((title) => (
                      <option key={title.id} value={title.id}>
                        {title.name}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            </form>
            {/* At the hero's end, as the mockup's .editbar; Save still sends the form. */}
            <div className="psl-profile-editbar">
              <button
                className="button is-ghost"
                disabled={isSavingProfileSummary}
                onClick={cancelProfileSummaryEdit}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button is-primary"
                disabled={isSavingProfileSummary || isPictureBusy}
                form={PROFILE_EDIT_FORM_ID}
                type="submit"
              >
                Save
              </button>
            </div>
          </div>
        ) : (
          <div className="psl-profile-hero">
            <PlayerAvatar
              alt={`${profile.username} profile picture`}
              className="psl-profile-avatar"
              name={profile.username}
              src={profile.avatarUrl}
            />
            <div className="psl-profile-name">
              <h2>{profile.username}</h2>
              {activeTab === "dashboard" && (profile.selectedTitle || seasonChip) ? (
                <div className="psl-profile-chips">
                  {profile.selectedTitle ? <span className="psl-profile-chip">{profile.selectedTitle.name}</span> : null}
                  {seasonChip && !isPhone ? <span className={seasonChip.className}>{seasonChip.text}</span> : null}
                </div>
              ) : null}
            </div>
            <button
              aria-label={isPhone ? "Edit profile" : undefined}
              className={isPhone ? "button psl-button-icon" : "button"}
              disabled={isPictureBusy}
              onClick={beginProfileSummaryEdit}
              title={isPhone ? "Edit profile" : undefined}
              type="button"
            >
              <Pencil aria-hidden="true" size={15} />
              {isPhone ? null : "Edit profile"}
            </button>
          </div>
        )}
        {/* The tabs scroll inside a box that holds still, so the phone fade stays on the right edge. */}
        <div className="psl-profile-tabs-wrap psl-scroll-fade">
          <Tabs
            className="psl-profile-tabs"
            idPrefix="profile"
            label="Profile"
            onSelect={selectTab}
            selected={activeTab}
            tabs={PROFILE_TAB_IDS.map((id) => ({
              id,
              label:
                id === "notifications" ? (
                  <>
                    {PROFILE_TAB_LABELS[id]}
                    {unreadCount ? " " : null}
                    <UnreadBadge count={unreadCount} />
                  </>
                ) : (
                  PROFILE_TAB_LABELS[id]
                )
            }))}
          />
        </div>
      </div>
      {error ? (
        <p className="psl-profile-error" role="alert">
          {error}
        </p>
      ) : null}
      {/* Named by the tab's word alone, without the unread count. */}
      <div
        aria-label={PROFILE_TAB_LABELS[activeTab]}
        className="psl-profile-tab-panel"
        id={tabPanelId("profile")}
        role="tabpanel"
      >
        {activeTab === "season" ? (
          <ProfileSeasonTab
            currentSeason={currentSeason}
            history={profile.seasonHistory}
            isPhone={isPhone}
            onSelectSeason={(season) => setSearchParams({ tab: "season", season })}
            seasonParam={seasonParam}
          />
        ) : activeTab === "decks" ? (
          <ProfileDecksTab
            canReadSeasonDecks={hasPermission(session.user.permissions, "season_decks.read")}
            currentDeckId={currentSeason.seasonProgress?.currentDeck?.deckId ?? null}
            onSeasonFilter={(season) => setSearchParams(season ? { tab: "decks", season } : { tab: "decks" })}
            seasonFilter={seasonParam}
            seasons={seasonOptions
              .filter((option) => !option.isUpcoming)
              .map((option) => ({ id: option.id, name: option.title }))}
          />
        ) : activeTab === "notifications" ? (
          <ProfileNotificationsPanel
            error={notificationError}
            hasMore={hasMoreNotifications}
            isLoading={isLoadingNotifications}
            isLoadingMore={isLoadingMoreNotifications}
            isPhone={isPhone}
            isReadPending={pendingNotificationReads > 0}
            isSubmittingInviteAction={isSubmittingInviteAction}
            notifications={notifications}
            onInviteAction={handleInviteAction}
            onLoadMore={() => void loadMoreNotifications()}
            onSelectNotification={(notification) => void selectNotification(notification)}
            onStatusChange={setNotificationStatus}
            selectedIndex={selectedNotificationIndex}
            selectedInviteActionStatus={selectedInviteActionStatus}
            selectedNotification={selectedNotification}
            status={notificationStatus}
            unreadCount={unreadCount}
            viewerId={session.user.id}
          />
        ) : activeTab === "settings" ? (
          <div className="box psl-season-panel psl-profile-settings">
            <PasswordSettingsForm
              currentPassword={currentPassword}
              error={passwordChangeError}
              isSubmitting={isChangingPassword}
              newPassword={newPassword}
              onCurrentPasswordChange={setCurrentPassword}
              onNewPasswordChange={setNewPassword}
              onSubmit={handlePasswordChange}
            />
            <TimezoneSettingsForm
              onSaved={applySavedSetting}
              onUnsavedChange={setIsTimezoneUnsaved}
              timezone={profile.timezone}
            />
            <PriceCurrencySettingsForm
              onSaved={applySavedSetting}
              onUnsavedChange={setIsCurrencyUnsaved}
              priceCurrency={profile.priceCurrency}
            />
          </div>
        ) : (
          <>
            <DashboardSummaryRow summary={currentSeason} />
            <div className="psl-season-main psl-profile-main">
              <div className="psl-profile-column">
                <DashboardLeaguePanel
                  insights={profile.leagueInsights}
                  isPhone={isPhone}
                  leagueStats={profile.leagueStats}
                  playoffStats={profile.playoffStats}
                  spotlight={profile.deckSpotlight}
                />
              </div>
              <div className="psl-profile-column">
                <DashboardRecentFormPanel isPhone={isPhone} matches={profile.recentMatches} streak={profile.streak} />
                <DashboardDeckSpotlightPanel setName={spotlightSetName} spotlight={profile.deckSpotlight} />
              </div>
            </div>
            <DashboardVaultSummaryPanel summary={profile.vaultSummary} />
          </>
        )}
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
                disabled={!profilePictureFile || isPictureBusy}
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
                  disabled={isPictureBusy}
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

function PasswordSettingsForm({
  currentPassword,
  error,
  isSubmitting,
  newPassword,
  onCurrentPasswordChange,
  onNewPasswordChange,
  onSubmit
}: {
  currentPassword: string;
  error: string | null;
  isSubmitting: boolean;
  newPassword: string;
  onCurrentPasswordChange: (value: string) => void;
  onNewPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="psl-profile-form" onSubmit={onSubmit}>
      <h3 className="psl-season-panel-title">Password</h3>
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
      </div>
      {/* Its own line in the form's gap, as the mockup's .help. */}
      <p className="help">
        Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.
      </p>
      {error ? <p className="help is-danger">{error}</p> : null}
      <div>
        <button className="button is-primary" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Changing password" : "Change password"}
        </button>
      </div>
    </form>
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
      confirmLabel: "Save time zone",
      message: `Save your time zone as ${draftLabel}?`,
      run: async () => {
        setIsSaving(true);
        try {
          const updatedProfile = await updateProfile({ timezone: draftTimezone || null });
          setDraftTimezone(updatedProfile.timezone ?? "");
          onSaved(updatedProfile);
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not save your time zone."));
        } finally {
          setIsSaving(false);
        }
      },
      success: "Time zone saved.",
      title: "Save time zone"
    });
  }

  return (
    <form className="psl-profile-form" onSubmit={handleSubmit}>
      {confirmElements}
      <h3 className="psl-season-panel-title">Time zone</h3>
      <div className="field">
        <label className="label" htmlFor="profile-timezone">
          Time zone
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
      </div>
      <p className="help psl-profile-saved" id="profile-timezone-saved">
        {savedTimezone
          ? `Saved: ${savedOption?.label ?? savedTimezone}`
          : `Saved: your browser's time zone (${browserTimezone} right now)`}
      </p>
      {isUnsaved ? <p className="help is-warning">Not saved yet</p> : null}
      <div>
        <button className="button is-primary" disabled={isSaving || !isUnsaved} type="submit">
          {isSaving ? "Saving time zone" : "Save time zone"}
        </button>
      </div>
    </form>
  );
}

// Price currency, moved here from the profile edit form (#707): its own Save and confirm, like the time zone.
function PriceCurrencySettingsForm({
  onSaved,
  onUnsavedChange,
  priceCurrency
}: {
  onSaved: (updatedProfile: ProfileDetail) => void;
  onUnsavedChange: (isUnsaved: boolean) => void;
  priceCurrency: PriceCurrency;
}) {
  const [draftCurrency, setDraftCurrency] = useState(priceCurrency);
  // The select follows the saved currency whenever the profile loads or saves a different one.
  const [followedCurrency, setFollowedCurrency] = useState(priceCurrency);
  if (followedCurrency !== priceCurrency) {
    setFollowedCurrency(priceCurrency);
    setDraftCurrency(priceCurrency);
  }
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  const isUnsaved = draftCurrency !== priceCurrency;
  useEffect(() => {
    onUnsavedChange(isUnsaved);
    // A closed form holds nothing unsaved.
    return () => onUnsavedChange(false);
  }, [isUnsaved, onUnsavedChange]);

  // Saving confirms first; an error stays in the confirm step (#361).
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    confirmAction({
      confirmLabel: "Save currency",
      message: `Save your price currency as ${PRICE_CURRENCY_LABELS[draftCurrency]}?`,
      run: async () => {
        setIsSaving(true);
        try {
          const updatedProfile = await updateProfile({ priceCurrency: draftCurrency });
          setDraftCurrency(updatedProfile.priceCurrency);
          onSaved(updatedProfile);
        } catch (caught) {
          throw new Error(safeProfileError(caught, "We could not save your price currency."));
        } finally {
          setIsSaving(false);
        }
      },
      success: "Price currency saved.",
      title: "Save currency"
    });
  }

  return (
    <form className="psl-profile-form" onSubmit={handleSubmit}>
      {confirmElements}
      <h3 className="psl-season-panel-title">Prices</h3>
      <div className="field">
        <label className="label" htmlFor="profile-price-currency">
          Price currency
        </label>
        <div className="control">
          <div className="select psl-profile-currency">
            <select
              aria-describedby="profile-price-currency-help"
              disabled={isSaving}
              id="profile-price-currency"
              onChange={(event) => setDraftCurrency(event.target.value === "eur" ? "eur" : "usd")}
              value={draftCurrency}
            >
              <option value="usd">{PRICE_CURRENCY_LABELS.usd}</option>
              <option value="eur">{PRICE_CURRENCY_LABELS.eur}</option>
            </select>
          </div>
        </div>
      </div>
      <p className="help" id="profile-price-currency-help">
        Used for card and Vault values.
      </p>
      {isUnsaved ? <p className="help is-warning">Not saved yet</p> : null}
      <div>
        <button className="button is-primary" disabled={isSaving || !isUnsaved} type="submit">
          {isSaving ? "Saving currency" : "Save currency"}
        </button>
      </div>
    </form>
  );
}

const NOTIFICATION_STATUS_OPTIONS = (unreadCount: string): readonly { label: string; value: NotificationStatus }[] => [
  { label: unreadCount ? `Unread · ${unreadCount}` : "Unread", value: "unread" },
  { label: "All", value: "all" }
];

function ProfileNotificationsPanel({
  error,
  hasMore,
  isLoading,
  isLoadingMore,
  isPhone,
  isReadPending,
  isSubmittingInviteAction,
  notifications,
  onInviteAction,
  onLoadMore,
  onSelectNotification,
  onStatusChange,
  selectedIndex,
  selectedInviteActionStatus,
  selectedNotification,
  status,
  unreadCount,
  viewerId
}: {
  error: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  // On a phone the picked message opens under its row (#709).
  isPhone: boolean;
  isReadPending: boolean;
  isSubmittingInviteAction: boolean;
  notifications: SeasonNotification[];
  onInviteAction: (action: InviteAction) => void;
  onLoadMore: () => void;
  onSelectNotification: (notification: SeasonNotification) => void;
  onStatusChange: (status: NotificationStatus) => void;
  selectedIndex: number;
  selectedInviteActionStatus: ResolvedInviteActionStatus | null;
  selectedNotification: SeasonNotification | null;
  status: NotificationStatus;
  unreadCount: string;
  // The signed-in player, whose own actions read "You …".
  viewerId: string;
}) {
  const now = appNow();
  const detail = selectedNotification ? (
    <NotificationDetail
      inviteActionStatus={selectedInviteActionStatus}
      isSubmittingInviteAction={isSubmittingInviteAction}
      notification={selectedNotification}
      onInviteAction={onInviteAction}
    />
  ) : null;
  // The picked message's row stays where it was after the Unread list drops it as read, highlighted, as the mockup
  // keeps it; a phone opens the message under it. It is only drawn: the list, and Load more's offset, go without it
  // (#641, #707).
  const rows =
    selectedNotification && !notifications.some((item) => item.id === selectedNotification.id)
      ? [...notifications.slice(0, selectedIndex), selectedNotification, ...notifications.slice(selectedIndex)]
      : notifications;
  const emptyText =
    status === "all"
      ? "No messages."
      : !isLoading && hasMore
        ? "No unread messages here. Load more to see older ones."
        : "No unread messages.";
  return (
    <div className="box psl-season-panel psl-profile-notifications">
      <div className="psl-season-panel-head">
        <SegmentedControl
          label="Messages shown"
          onChange={onStatusChange}
          options={NOTIFICATION_STATUS_OPTIONS(unreadCount)}
          value={status}
        />
        <small className="psl-season-panel-note">Selecting a message marks it read</small>
      </div>
      {error ? <p className="psl-profile-notifications-error" role="alert">{error}</p> : null}
      <div className="psl-profile-notifications-layout">
        <div className="psl-profile-notification-column">
          {!isLoading && rows.length > 0 ? (
            <ul aria-label="Messages" className="psl-profile-notification-list">
              {rows.map((notification) => {
                const isSelected = notification.id === selectedNotification?.id;
                const row = notificationRow(notification, viewerId);
                return (
                  <li key={notification.id}>
                    <button
                      aria-current={isSelected ? "true" : undefined}
                      className={isSelected ? "psl-profile-notification-item is-selected" : "psl-profile-notification-item"}
                      disabled={isLoadingMore}
                      onClick={() => onSelectNotification(notification)}
                      type="button"
                    >
                      {/* Who did what, then the season and when, in the mockup's two lines (#697, #707); the server's
                          own sentence is in the message. */}
                      <NotificationItem
                        createdAt={notification.createdAt}
                        isUnread={notification.status === "unread"}
                        lines={row.lines}
                        now={now}
                        title={row.title}
                      />
                    </button>
                    {isPhone && isSelected ? detail : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {/* Said also under a picked row that is drawn after the list dropped it. */}
          {isLoading || notifications.length === 0 ? (
            <p className="psl-profile-notifications-empty">{emptyText}</p>
          ) : null}
          {!isLoading && hasMore ? (
            <div className="psl-profile-load-more">
              <button
                className="button"
                disabled={isLoadingMore || isReadPending}
                onClick={onLoadMore}
                type="button"
              >
                Load more
              </button>
            </div>
          ) : null}
        </div>
        {isPhone ? null : (
          <div aria-live="polite" className="psl-profile-notification-pane">
            {detail ?? <p className="psl-profile-notifications-empty">Select a message.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function NotificationDetail({
  inviteActionStatus,
  isSubmittingInviteAction,
  notification,
  onInviteAction
}: {
  inviteActionStatus: ResolvedInviteActionStatus | null;
  isSubmittingInviteAction: boolean;
  notification: SeasonNotification;
  onInviteAction: (action: InviteAction) => void;
}) {
  return (
    <article aria-label="Message" className="psl-profile-notification-detail">
      <small className="psl-profile-notification-from">
        <span>{`From ${notificationSender(notification)}`}</span>
        {notification.createdAt ? (
          <>
            {" · "}
            <time dateTime={notification.createdAt}>{formatMatchTime(notification.createdAt)}</time>
          </>
        ) : null}
      </small>
      <h3>{notificationSubject(notification)}</h3>
      {notification.type === "season_invite" ? (
        <p>
          {notification.inviteClosed
            ? "This invite is no longer available."
            : "You have been invited to accept or decline this season invite."}
        </p>
      ) : notification.body ? (
        <p>{notification.body}</p>
      ) : null}
      <NotificationActionLink notification={notification} />
      {isAnswerableInvite(notification) ? (
        inviteActionStatus ? null : (
          <div className="psl-profile-notification-actions">
            <button
              className="button"
              disabled={isSubmittingInviteAction}
              onClick={() => onInviteAction("accept")}
              type="button"
            >
              Accept invite
            </button>
            <button
              className="button is-danger is-outlined"
              disabled={isSubmittingInviteAction}
              onClick={() => onInviteAction("decline")}
              type="button"
            >
              Decline invite
            </button>
          </div>
        )
      ) : null}
    </article>
  );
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

// "Friday Sealed – Match time"; an app-wide notice is just "PSL". A kind that carries several events names its own
// ("Season 4 – Match result confirmed"), by the stored title the phrases know it by.
function notificationSubject(notification: SeasonNotification): string {
  const entry = NOTIFICATION_PHRASES[notification.type];
  const isTitledEvent = entry !== undefined && !Array.isArray(entry) && Object.hasOwn(entry, notification.title);
  // A type newer than this page keeps its own title.
  const heading = isTitledEvent ? notification.title : (NOTIFICATION_HEADINGS[notification.type] ?? notification.title);
  return notification.type === "system" ? heading : `${notification.seasonName ?? "PSL"} – ${heading}`;
}

// What happened, as [what the sender did, the words with no sender] (#697, AID-673). match_result_entered,
// match_result, playoffs and weekly_add_reopened carry several events, told apart only by their stored titles (the keys migration 0039
// matched on), so they have a phrase per title. {a}/{A} and {week} name the match where the list knows it (withMatch).
type NotificationPhrase = [action: string, withoutSender: string];
const NOTIFICATION_PHRASES: Partial<Record<NotificationType, NotificationPhrase | Record<string, NotificationPhrase>>> = {
  season_invite: ["invited you", "You were invited to a season"],
  invite_declined: ["declined an invite", "An invite was declined"],
  match_result_entered: {
    "Match result entered": ["entered {a} {week}result", "{A} {week}result was entered"],
    "Match result edited": ["edited {a} {week}result", "{A} {week}result was edited"],
    "Match result withdrawn": ["withdrew {a} {week}result", "{A} {week}result was withdrawn"]
  },
  match_result: {
    // Only the deadline's auto-confirm has no sender.
    "Match result confirmed": ["confirmed {a} {week}result", "{A} {week}result was confirmed automatically"],
    "Match result resolved": ["resolved {a} disputed {week}result", "{A} disputed {week}result was resolved"],
    "Match result updated": ["updated {a} {week}result", "{A} {week}result was updated"]
  },
  match_dispute: ["disputed {a} {week}result", "{A} {week}result was disputed"],
  match_result_reset: ["reset {a} {week}result", "{A} {week}result was reset"],
  match_cancelled: ["cancelled {a} {week}match", "{A} {week}match was cancelled"],
  playoffs: {
    "Playoff bracket generated": ["generated the playoff bracket", "The playoff bracket was generated"],
    "Playoff seeds adjusted": ["adjusted the playoff seeds", "The playoff seeds were adjusted"],
    "Playoffs approved": ["approved the playoffs", "The playoffs were approved"],
    "Playoff approval reopened": ["reopened playoff approval", "Playoff approval was reopened"]
  },
  season_finalized: ["finalized the season", "The season was finalized"],
  season_settings_updated: ["changed the pack totals", "The pack totals changed"],
  season_rules_updated: ["updated the rules", "Season rules were updated"],
  weekly_add_reopened: {
    "Weekly Add reopened": ["reopened your Weekly Add", "Your Weekly Add was reopened"],
    "Weekly Add closed": ["closed your Weekly Add", "Your Weekly Add was closed"]
  }
};
const MATCH_TIME_SET: NotificationPhrase = ["set {a} {week}match time", "{A} {week}match time was set"];
const MATCH_TIME_CLEARED: NotificationPhrase = ["cleared {a} {week}match time", "{A} {week}match time was cleared"];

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
  return withMatch(sender ? `${sender} ${phrase[0]}` : phrase[1], notification);
}

// "a result", or with the match's week or playoff round "your Week 1 result" for one of its players and "the Week 1
// result" for anyone else, as the notices themselves word it (D-272).
function withMatch(words: string, notification: SeasonNotification): string {
  const label = notification.matchLabel;
  const article = label === null ? "a" : notification.viewerInMatch ? "your" : "the";
  return words
    .replace("{a}", article)
    .replace("{A}", article[0].toUpperCase() + article.slice(1))
    .replace("{week}", label === null ? "" : `${label} `);
}

// A list row's two lines (#707): what happened, then its season. An invite reads as the mockup's "You're invited to
// Season 5", from whoever sent it.
function notificationRow(notification: SeasonNotification, viewerId: string): { lines: (string | null)[]; title: string } {
  if (notification.type === "season_invite") {
    return {
      lines: [`From ${notificationSender(notification)}`],
      title: `You're invited to ${notification.seasonName ?? "a season"}`
    };
  }
  return { lines: [notification.seasonName], title: notificationPhrase(notification, viewerId) };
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
      <Link className="button" onClick={action.onClick} to={action.to}>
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

function safeProfileError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}

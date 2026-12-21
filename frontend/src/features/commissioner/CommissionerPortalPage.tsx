import {
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Flag,
  LayoutDashboard,
  Pencil,
  Save,
  Settings,
  Trash2,
  X,
  type LucideIcon
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction
} from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  cancelSeason,
  editPublishedMatch,
  finishCatchUp,
  generateDraftSchedule,
  generatePlayoffBracket,
  loadCatchUpStatus,
  loadCommissionerDashboard,
  loadMatchResultState,
  loadPlayoffBracket,
  loadSeasonParticipants,
  loadSeasonSchedule,
  loadSeasonStandings,
  publishSeasonSchedule,
  setScheduleMainTable,
  validateDraftSchedule,
  type CommissionerDashboardResponse,
  type MatchResult,
  type PlayoffBracket,
  type ScheduleMatch,
  type SchedulePlayer,
  type SeasonCatchUpStatus,
  type SeasonDetail,
  type SeasonSchedule,
  type StandingRow
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { addDays, formatDate, formatMatchMoment, formatOptionalDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { GENERATE_PLAYOFFS_AGAIN_STEP } from "../playoffs/playoffFormat";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import { findCurrentWeek } from "../schedule/currentWeek";
import { formatScheduleMatch, formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import { todayDateString } from "../../app/sandboxClock";
import { ConfirmationDialog, focusOpenDialog } from "../../components/ConfirmationDialog";
import { LoadError } from "../../components/LoadError";
import { ToastNotification } from "../../components/ToastNotification";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { leaveWarningMessage, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { CatchUpBanner } from "../seasons/CatchUpBanner";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { CreateSeasonForm } from "./CreateSeasonForm";
import { SeasonInvitePanel, useSeasonInvites } from "./SeasonInvitePanel";
import { ManageSeasonSection } from "./ManageSeasonSection";
import { SeasonRulesSection } from "./SeasonRulesSection";
import { canWriteSeasonSchedule } from "./seasonPermissions";
import { UpcomingSeasonsPage } from "./UpcomingSeasonsPage";

const CATCH_UP_NOTHING_MISSING =
  "Every past match has a result and every player has a Weekly Add for each past week.";

type CancelSeasonDialogStep = "first" | "final";
interface CancelSeasonDialogState {
  // A failed cancel stays in its dialog (#361).
  error: string | null;
  isCanceling: boolean;
  seasonId: string;
  step: CancelSeasonDialogStep;
}
type CommissionerMessageQueue = "ask" | "disputes";
// Why the published schedule is missing, when the commissioner can fix it from the dashboard.
// "ready": a valid draft waits for the commissioner to publish it; loading the page never does (#586).
type DraftScheduleProblem = "missing" | "ready" | "roster_changed" | "exceeds_regular_season";

interface DisputedMatch {
  matchId: string;
  players: string;
  // "Week 2", or a playoff match's own label, "Quarterfinal 2".
  round: string;
}

interface DashboardMatchEditForm {
  roundNumber: string;
  playerOneUserId: string;
  playerTwoUserId: string;
}

type RequestDashboard = (options?: {
  // Asked for after a change, so nothing asked for before it counts.
  afterChange?: boolean;
  // The Dashboard's own load.
  isOwnLoad?: boolean;
}) => Promise<void>;

// Request numbers: the last answer and the last failure that counted, and the Dashboard's own last load (#724).
interface DashboardRequests {
  answered: number;
  failed: number;
  ownLoad: number;
}

// Kept by the portal, since Back or Forward can replace the Dashboard whose publish is still running (#724).
interface SchedulePublish {
  // One is running, so no Dashboard starts another.
  isRunning: boolean;
  // How many went through: the Dashboard shown loads the published schedule unless it shows it already.
  count: number;
}
type SchedulePublishState = [SchedulePublish, Dispatch<SetStateAction<SchedulePublish>>];

export function CommissionerPortalPage() {
  const location = useLocation();
  const { seasonId, section } = useParams();
  // The dashboard's last answer, shared so the sidebar can name its focus season on every page (#724). null until it
  // loads, and once a page changes something that can move the focus.
  const [dashboard, setDashboard] = useState<CommissionerDashboardResponse | null>(null);
  // Advanced when the answer is dropped, so the page shown asks for it again.
  const [dashboardLoadKey, setDashboardLoadKey] = useState(0);
  // Its requests are numbered. One asked for before the last answer, the last drop, a change or the last failure that
  // counted is out of date: it changes nothing, whoever asked and whether it answers or fails.
  const lastRequestRef = useRef(0);
  const outdatedRequestRef = useRef(0);
  const [requests, setRequests] = useState<DashboardRequests>({ answered: 0, failed: 0, ownLoad: 0 });
  // A failure that counted after the answer: the answer held is out of date, but stays, so no open edit goes with it.
  const isDashboardStale = requests.failed > requests.answered;
  const retireDashboardRequests = useCallback(() => {
    outdatedRequestRef.current = lastRequestRef.current;
  }, []);
  const requestDashboard = useCallback<RequestDashboard>(
    async ({ afterChange = false, isOwnLoad = false } = {}) => {
      if (afterChange) {
        retireDashboardRequests();
      }
      lastRequestRef.current += 1;
      const request = lastRequestRef.current;
      if (isOwnLoad) {
        setRequests((current) => ({ ...current, ownLoad: request }));
      }
      try {
        const response = await loadCommissionerDashboard();
        if (request > outdatedRequestRef.current) {
          outdatedRequestRef.current = request;
          setDashboard(response);
          setRequests((current) => ({ ...current, answered: request }));
        }
      } catch (caught) {
        if (request > outdatedRequestRef.current) {
          // The Dashboard's own load and a refresh after a change say what the Dashboard can show; the sidebar's
          // background request and a publish's refresh don't.
          if (afterChange || isOwnLoad) {
            outdatedRequestRef.current = request;
            setRequests((current) => ({ ...current, failed: request }));
          }
          throw caught;
        }
      }
    },
    [retireDashboardRequests]
  );
  const schedulePublish = useState<SchedulePublish>({ count: 0, isRunning: false });
  // The season whose Manage or Rules page is open, once it loads.
  const [openedSeason, setOpenedSeason] = useState<SeasonDetail | null>(null);
  const rulesSeasonId = section === "rules" ? seasonId : undefined;
  const manageSeasonId = section === "manage" ? seasonId : undefined;
  const activeSection =
    location.pathname === "/commissioner/create-season"
      ? "create-season"
      : location.pathname === "/commissioner/upcoming-seasons"
        ? "upcoming-seasons"
        : rulesSeasonId
          ? "rules"
          : manageSeasonId
            ? "manage"
            : "dashboard";
  const isDashboardActive = activeSection === "dashboard";
  const isCreateSeasonActive = activeSection === "create-season";
  const isUpcomingSeasonsActive = activeSection === "upcoming-seasons";
  // Read by a change that another page reports after Back or Forward took the viewer to the Dashboard, or replaced the
  // answer.
  const isDashboardActiveRef = useRef(isDashboardActive);
  const lastDashboardRef = useRef(dashboard);
  useEffect(() => {
    isDashboardActiveRef.current = isDashboardActive;
    lastDashboardRef.current = dashboard;
  });

  // These two pages don't load the dashboard themselves, so the sidebar asks for it when no page has, or it is stale.
  useEffect(() => {
    if (
      (dashboard === null || isDashboardStale) &&
      (activeSection === "create-season" || activeSection === "upcoming-seasons")
    ) {
      // The sidebar does without the season; the Dashboard itself says when it can't load.
      void requestDashboard().catch(() => undefined);
    }
  }, [activeSection, dashboard, dashboardLoadKey, isDashboardStale, requestDashboard]);

  // Kept between one season's two pages, and forgotten on leaving them: Back can return to a season that is gone.
  useEffect(() => () => setOpenedSeason(null), [seasonId]);

  if (seasonId !== undefined && isDashboardActive) {
    return <Navigate replace to="/commissioner" />;
  }

  const focusSeason = isDashboardStale ? null : (dashboard?.season ?? null);
  // On a season's own page its name comes from that page's load, or from the focus when it is the same season.
  const sidebarSeason =
    seasonId === undefined ? focusSeason : [openedSeason, focusSeason].find((season) => season?.id === seasonId);
  const sidebarSeasonPath = sidebarSeason ? `/commissioner/seasons/${encodeURIComponent(sidebarSeason.id)}` : "";
  const dropDashboard = () => {
    retireDashboardRequests();
    setDashboard(null);
    setDashboardLoadKey((key) => key + 1);
  };
  // From a page that isn't the Dashboard. Its report can come after Back or Forward put the Dashboard up, which then
  // asks again in place, so an open match edit stays.
  const noteSeasonsChange = () => {
    if (isDashboardActiveRef.current) {
      void requestDashboard({ afterChange: true }).catch(() => undefined);
    } else {
      dropDashboard();
    }
  };
  // From the Dashboard or Upcoming Seasons, perhaps after Back or Forward. An answer, shown or kept, that focuses on the
  // canceled season goes at once, so nothing of it is offered or saved; any other stays, with any open edit (#724).
  const noteSeasonCanceled = (canceledSeasonId: string) => {
    if (lastDashboardRef.current?.season?.id === canceledSeasonId) {
      dropDashboard();
    } else {
      noteSeasonsChange();
    }
  };

  return (
    <section className="section psl-page-section psl-commissioner-page">
      <div className="psl-commissioner-workspace">
        <nav aria-label="Commissioner portal sections" className="psl-commissioner-sidebar">
          <SidebarItem icon={LayoutDashboard} isActive={isDashboardActive} label="Dashboard" to="/commissioner" />
          {sidebarSeason ? (
            <div aria-labelledby="commissioner-sidebar-season" className="psl-commissioner-sidebar-group" role="group">
              <p className="psl-commissioner-sidebar-heading" id="commissioner-sidebar-season">
                {sidebarSeason.name}
              </p>
              <SidebarItem
                icon={Settings}
                isActive={activeSection === "manage"}
                isSub
                label="Manage season"
                to={`${sidebarSeasonPath}/manage`}
              />
              <SidebarItem
                icon={FileText}
                isActive={activeSection === "rules"}
                isSub
                label="Season rules"
                to={`${sidebarSeasonPath}/rules`}
              />
            </div>
          ) : null}
          <div aria-labelledby="commissioner-sidebar-seasons" className="psl-commissioner-sidebar-group" role="group">
            <p className="psl-commissioner-sidebar-heading" id="commissioner-sidebar-seasons">
              Seasons
            </p>
            <SidebarItem
              icon={CalendarPlus}
              isActive={isCreateSeasonActive}
              label="Create a Season"
              to="/commissioner/create-season"
            />
            <SidebarItem
              icon={CalendarDays}
              isActive={isUpcomingSeasonsActive}
              label="Upcoming Seasons"
              to="/commissioner/upcoming-seasons"
            />
            <button aria-pressed="false" className="psl-commissioner-sidebar-item" disabled type="button">
              <CalendarDays aria-hidden="true" size={18} />
              <span>Completed Seasons</span>{" "}
              <span className="psl-commissioner-sidebar-soon">Not built yet</span>
            </button>
          </div>
        </nav>

        <div className="psl-commissioner-content">
          {isUpcomingSeasonsActive ? (
            <UpcomingSeasonsPage onSeasonCanceled={noteSeasonCanceled} />
          ) : isCreateSeasonActive ? (
            <CreateSeasonForm onSeasonsChange={noteSeasonsChange} />
          ) : rulesSeasonId ? (
            <SeasonRulesSection key={rulesSeasonId} onSeasonLoaded={setOpenedSeason} seasonId={rulesSeasonId} />
          ) : manageSeasonId ? (
            <ManageSeasonSection
              key={manageSeasonId}
              onSeasonLoaded={setOpenedSeason}
              onSeasonsChange={noteSeasonsChange}
              seasonId={manageSeasonId}
            />
          ) : (
            <CommissionerDashboard
              lastDashboard={dashboard}
              loadKey={dashboardLoadKey}
              onForget={dropDashboard}
              onSeasonCanceled={noteSeasonCanceled}
              requestDashboard={requestDashboard}
              requests={requests}
              schedulePublish={schedulePublish}
              setDashboard={setDashboard}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function SidebarItem({
  icon: Icon,
  isActive,
  isSub = false,
  label,
  to
}: {
  icon: LucideIcon;
  isActive: boolean;
  // One of a season's own pages, under its name.
  isSub?: boolean;
  label: string;
  to: string;
}) {
  const navigate = useNavigate();
  return (
    <button
      aria-current={isActive ? "page" : undefined}
      aria-pressed={isActive}
      className={`psl-commissioner-sidebar-item${isSub ? " is-sub" : ""}${isActive ? " is-active" : ""}`}
      onClick={() => navigate(to)}
      type="button"
    >
      <Icon aria-hidden="true" size={18} />
      <span>{label}</span>
    </button>
  );
}

// Loads the answer and keeps what outlives it: the message and the page's section. The rest is DashboardContent's, which
// goes away when the answer is dropped, so no open step or late error of one season reaches the next (#724). A failed
// refresh drops nothing: the content stays, with any open edit, and offers nothing the old answer alone would.
function CommissionerDashboard({
  lastDashboard,
  loadKey,
  onForget,
  onSeasonCanceled,
  requestDashboard,
  requests,
  schedulePublish,
  setDashboard
}: {
  lastDashboard: CommissionerDashboardResponse | null;
  loadKey: number;
  // Drops the answer and loads it again.
  onForget: () => void;
  onSeasonCanceled: (seasonId: string) => void;
  requestDashboard: RequestDashboard;
  requests: DashboardRequests;
  schedulePublish: SchedulePublishState;
  setDashboard: Dispatch<SetStateAction<CommissionerDashboardResponse | null>>;
}) {
  const dashboardRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Each visit loads it again. Until then the last answer only names the sidebar's season: nothing of it loads or shows.
  const [askedKey, setAskedKey] = useState<number | null>(null);

  useEffect(() => {
    // How it ends shows through requests, which the portal keeps.
    void requestDashboard({ isOwnLoad: true }).catch(() => undefined);
    setAskedKey(loadKey);
  }, [loadKey, requestDashboard]);

  // After a failed load (#723). The last season is dropped first, so nothing of it loads or shows under the
  // next one. The button pressed goes away, so the focus moves to the page's section, the same element in every state.
  function reloadDashboard() {
    dashboardRef.current?.focus();
    onForget();
  }

  // After a failed refresh, in place: the content stays, with any open edit (#724).
  function refreshDashboard() {
    dashboardRef.current?.focus();
    void requestDashboard({ afterChange: true }).catch(() => undefined);
  }

  // Beside every state, so a cancel's message stays while the dashboard loads again and when that fails.
  const withNotice = (state: ReactNode) => (
    <>
      {notice ? (
        <ToastNotification onDismiss={() => setNotice(null)} tone="success">
          {notice}
        </ToastNotification>
      ) : null}
      {state}
    </>
  );

  // It waits for the answer or failure that counts, its own or a newer one, never for one that was retired.
  if (askedKey !== loadKey || Math.max(requests.answered, requests.failed) < requests.ownLoad) {
    return withNotice(
      <section
        aria-label="Commissioner Dashboard"
        aria-live="polite"
        className="psl-commissioner-panel psl-current-season-control-panel psl-current-season-state-panel"
        ref={dashboardRef}
        role="status"
        tabIndex={-1}
      >
        <p>Loading Commissioner dashboard…</p>
      </section>
    );
  }

  // No answer since this visit asked: the load failed.
  if (!lastDashboard || requests.answered < requests.ownLoad) {
    return withNotice(
      <section
        aria-label="Commissioner Dashboard"
        className="psl-commissioner-panel psl-current-season-control-panel psl-current-season-state-panel"
        ref={dashboardRef}
        tabIndex={-1}
      >
        <LoadError message="Commissioner Dashboard could not be loaded." onRetry={reloadDashboard} />
      </section>
    );
  }

  const focusedSeason = lastDashboard.focus === "none" ? null : lastDashboard.season;
  const isStale = requests.failed > requests.answered;
  return withNotice(
    <section
      aria-labelledby="commissioner-dashboard-heading"
      className={
        focusedSeason
          ? "psl-commissioner-dashboard"
          : "psl-commissioner-panel psl-current-season-control-panel psl-current-season-state-panel"
      }
      ref={dashboardRef}
      tabIndex={-1}
    >
      {isStale ? <LoadError message="Commissioner Dashboard could not be loaded." onRetry={refreshDashboard} /> : null}
      <DashboardContent
        dashboard={lastDashboard}
        dashboardRef={dashboardRef}
        focusedSeason={focusedSeason}
        isStale={isStale}
        onSeasonCanceled={onSeasonCanceled}
        requestDashboard={requestDashboard}
        schedulePublish={schedulePublish}
        setDashboard={setDashboard}
        setNotice={setNotice}
      />
    </section>
  );
}

function DashboardContent({
  dashboard,
  dashboardRef,
  focusedSeason,
  isStale,
  onSeasonCanceled,
  requestDashboard,
  schedulePublish,
  setDashboard,
  setNotice
}: {
  dashboard: CommissionerDashboardResponse;
  dashboardRef: RefObject<HTMLElement | null>;
  focusedSeason: SeasonDetail | null;
  // A refresh failed: the answer is out of date, so nothing it alone offers shows (#724).
  isStale: boolean;
  // Drops this content when it is the canceled season's (#723), which takes the focus to the page's section.
  onSeasonCanceled: (seasonId: string) => void;
  // Keeps the content in place.
  requestDashboard: RequestDashboard;
  schedulePublish: SchedulePublishState;
  setDashboard: Dispatch<SetStateAction<CommissionerDashboardResponse | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
}) {
  const navigate = useNavigate();
  const session = useAuthSession();
  const [actionError, setActionError] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [isScheduleLoading, setIsScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [draftProblem, setDraftProblem] = useState<DraftScheduleProblem | null>(null);
  const [{ count: publishCount, isRunning: isGeneratingSchedule }, setSchedulePublish] = schedulePublish;
  const setIsGeneratingSchedule = (isRunning: boolean) => setSchedulePublish((current) => ({ ...current, isRunning }));
  const [scheduleReloadKey, setScheduleReloadKey] = useState(0);
  // null until they load.
  const [standings, setStandings] = useState<StandingRow[] | null>(null);
  const [standingsError, setStandingsError] = useState<string | null>(null);
  const [standingsReloadKey, setStandingsReloadKey] = useState(0);
  const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<DashboardMatchEditForm>(() => emptyMatchEditForm());
  const [schedulePageIndex, setSchedulePageIndex] = useState(0);
  const [isSavingMatch, setIsSavingMatch] = useState(false);
  const [playoffBracket, setPlayoffBracket] = useState<PlayoffBracket | null>(null);
  const [isPlayoffLoading, setIsPlayoffLoading] = useState(false);
  const [playoffError, setPlayoffError] = useState<string | null>(null);
  const [playoffReloadKey, setPlayoffReloadKey] = useState(0);
  const [isGeneratingPlayoffBracket, setIsGeneratingPlayoffBracket] = useState(false);
  const [cancelDialog, setCancelDialog] = useState<CancelSeasonDialogState | null>(null);
  // The season the Finish catch-up dialog is open for: the focus or one from the list (#628).
  const [catchUpSeasonId, setCatchUpSeasonId] = useState<string | null>(null);
  // Counts dialog opens and closes, so a late status answer for an earlier one is dropped.
  const catchUpRequestRef = useRef(0);
  const [catchUpStatus, setCatchUpStatus] = useState<SeasonCatchUpStatus | null>(null);
  const [catchUpStatusError, setCatchUpStatusError] = useState<string | null>(null);
  const [isFinishingCatchUp, setIsFinishingCatchUp] = useState(false);
  const [canInviteUsers, setCanInviteUsers] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  const editingMatch = schedule?.matches.find((match) => match.id === editingMatchId) ?? null;
  // A changed but unsaved match edit warns before leaving (#361).
  const isMatchEditDirty =
    editingMatch !== null && JSON.stringify(editForm) !== JSON.stringify(matchEditFormFromMatch(editingMatch));
  const leaveWarning = useUnsavedChangesWarning(isMatchEditDirty, "this form");

  // A dropped answer takes the focused button or dialog with it, so the page's section gets the focus (#723).
  useLayoutEffect(
    () => () => {
      if (dashboardRef.current?.contains(document.activeElement)) {
        dashboardRef.current.focus();
      }
    },
    [dashboardRef]
  );

  // A publish went through, perhaps one this page's earlier copy started before Back or Forward: the schedule and
  // standings load again, unless the published schedule shows already, so an open match edit stays.
  const [seenPublishCount, setSeenPublishCount] = useState(publishCount);
  if (seenPublishCount !== publishCount) {
    setSeenPublishCount(publishCount);
    if (schedule === null) {
      setScheduleReloadKey((key) => key + 1);
      setStandingsReloadKey((key) => key + 1);
    }
  }

  // The league date playoff prep reads, again on focus so a tab left open past midnight moves on (#679).
  const [today, setToday] = useState(todayDateString);
  useEffect(() => {
    const refreshToday = () => setToday(todayDateString());
    window.addEventListener("focus", refreshToday);
    return () => window.removeEventListener("focus", refreshToday);
  }, []);

  const isCurrentSeason = dashboard.focus === "current";
  const currentSeasonId = isCurrentSeason && focusedSeason ? focusedSeason.id : "";
  // Every schedule change and the draft's validation as the server allows them (#728).
  const canWriteSchedule = focusedSeason !== null && canWriteSeasonSchedule(focusedSeason, session);
  const isUpcomingSeason = dashboard.focus === "upcoming";
  const isSeasonOver = dashboard.focus === "latest_completed";
  // A finished season still opens its playoff page (#724); one that hasn't started has none.
  const playoffSeasonId = isSeasonOver && focusedSeason ? focusedSeason.id : currentSeasonId;
  // The backend cancels both current and not-yet-started seasons.
  const cancelableSeasonId =
    (isCurrentSeason || isUpcomingSeason) && focusedSeason && !isStale ? focusedSeason.id : "";
  const seasonsNeedingAction = isStale ? [] : dashboard.seasonsNeedingAction;
  const cancelSeasonLabel = isUpcomingSeason ? "Upcoming" : "Current";
  // A refresh can put another season in focus; the confirmation doesn't move to it.
  if (cancelDialog && cancelDialog.seasonId !== cancelableSeasonId) {
    setCancelDialog(null);
  }
  const invites = useSeasonInvites(canInviteUsers ? focusedSeason : null, setNotice, setActionError);
  const { rememberInviteExpiries } = invites;

  useEffect(() => {
    let isMounted = true;
    setSchedule(null);
    setCanInviteUsers(false);
    setScheduleError(null);
    setDraftProblem(null);
    setEditingMatchId(null);
    setEditForm(emptyMatchEditForm());

    if (!currentSeasonId) {
      setIsScheduleLoading(false);
      return () => {
        isMounted = false;
      };
    }

    setIsScheduleLoading(true);
    void loadSeasonSchedule(currentSeasonId, "published")
      .then((response) => {
        if (isMounted) {
          const weeks = buildDashboardScheduleWeeks(response);
          const currentWeek = findCurrentWeek(weeks, todayDateString());
          setSchedule(response);
          setSchedulePageIndex(currentWeek ? weeks.indexOf(currentWeek) : 0);
        }
      })
      .catch(async (caught) => {
        // Publishing the regular schedule closes invites, so only ask about them before that.
        if (caught instanceof ApiClientError && caught.code === "schedule_not_found") {
          void loadSeasonParticipants(currentSeasonId)
            .then((participants) => {
              if (isMounted) {
                rememberInviteExpiries(participants.pendingInvites);
                setCanInviteUsers(participants.capabilities.canInviteUsers);
              }
            })
            // Without capabilities the invite panel stays hidden; the backend still decides every invite.
            .catch(() => undefined);
        }
        const problem = await findDraftScheduleProblem(currentSeasonId, caught, canWriteSchedule);
        if (!isMounted) {
          return;
        }
        if (problem) {
          setDraftProblem(problem);
        } else {
          setScheduleError(safeSeasonError(caught, "Schedule could not be loaded."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsScheduleLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [canWriteSchedule, currentSeasonId, rememberInviteExpiries, scheduleReloadKey]);

  useEffect(() => {
    let isMounted = true;
    setStandings(null);
    setStandingsError(null);

    if (currentSeasonId) {
      void loadSeasonStandings(currentSeasonId)
        .then((response) => {
          if (isMounted) {
            setStandings(response);
          }
        })
        .catch((caught) => {
          if (isMounted) {
            setStandingsError(safeSeasonError(caught, "Standings could not be loaded."));
          }
        });
    }

    return () => {
      isMounted = false;
    };
  }, [currentSeasonId, standingsReloadKey]);

  useEffect(() => {
    let isMounted = true;
    setPlayoffBracket(null);
    setPlayoffError(null);

    if (!playoffSeasonId) {
      setIsPlayoffLoading(false);
      return () => {
        isMounted = false;
      };
    }

    setIsPlayoffLoading(true);
    void loadOptionalPublishedPlayoffBracket(playoffSeasonId)
      .then((response) => {
        if (isMounted) {
          setPlayoffBracket(response);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setPlayoffError(safeSeasonError(caught, "Playoff status could not be loaded."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsPlayoffLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [playoffSeasonId, playoffReloadKey]);

  const scheduleWeeks = useMemo(() => buildDashboardScheduleWeeks(schedule), [schedule]);
  // With no schedule loaded, the schedule's error is its load's, not a match edit's.
  const scheduleLoadError = schedule === null ? scheduleError : null;
  const disputesError = scheduleLoadError ?? playoffError;

  // null while unknown. A season that hasn't started has none; a finished one's schedule isn't loaded here.
  function findDisputedMatches(): DisputedMatch[] | null {
    if (isUpcomingSeason) {
      return [];
    }
    if (!isCurrentSeason || disputesError || isPlayoffLoading || (schedule === null && draftProblem === null)) {
      return null;
    }
    return [
      ...scheduleWeeks
        .flatMap((week) => week.matches)
        .filter((match) => match.resultSummary?.status === "dispute")
        .map((match) => ({
          matchId: match.id,
          players: formatScheduleMatch(match),
          round: formatScheduleWeekLabel(match.roundLabel)
        })),
      ...(playoffBracket?.matches ?? []).flatMap((match) =>
        match.resultStatus === "dispute" && match.matchId && match.playerOneUserId && match.playerTwoUserId
          ? {
              matchId: match.matchId,
              players: `${scheduledPlayerName(match.playerOneUserId)} vs ${scheduledPlayerName(match.playerTwoUserId)}`,
              round: match.label
            }
          : []
      )
    ];
  }

  function retryDisputes() {
    if (scheduleLoadError) {
      setScheduleReloadKey((key) => key + 1);
    }
    if (playoffError) {
      setPlayoffReloadKey((key) => key + 1);
    }
  }

  function requestCancelSeason() {
    if (!cancelableSeasonId) {
      return;
    }
    setCancelDialog({ error: null, isCanceling: false, seasonId: cancelableSeasonId, step: "first" });
    setActionError(null);
    setNotice(null);
  }

  function handleGeneratePlayoffBracket(again: boolean) {
    const seasonId = currentSeasonId;
    if (!seasonId) {
      return;
    }
    setActionError(null);
    setNotice(null);
    confirmAction({
      ...(again
        ? GENERATE_PLAYOFFS_AGAIN_STEP
        : {
            confirmLabel: "Generate playoff bracket",
            message: "Generate the playoff bracket from the current standings?",
            title: "Generate playoff bracket"
          }),
      run: async () => {
        setIsGeneratingPlayoffBracket(true);
        try {
          const nextBracket = await generatePlayoffBracket(seasonId);
          setPlayoffBracket(nextBracket);
          navigate(`/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(nextBracket.id)}`, {
            state: { successMessage: "Playoff bracket generated." }
          });
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "Playoff bracket could not be generated."));
        } finally {
          setIsGeneratingPlayoffBracket(false);
        }
      }
    });
  }

  async function confirmCancelSeason() {
    if (!cancelDialog) {
      return;
    }
    const { seasonId } = cancelDialog;
    focusOpenDialog();
    setCancelDialog({ ...cancelDialog, isCanceling: true });
    setActionError(null);
    setNotice(null);
    try {
      await cancelSeason(seasonId);
      onSeasonCanceled(seasonId);
      setNotice(`${cancelSeasonLabel} season canceled.`);
    } catch (caught) {
      const error = safeSeasonError(caught, `${cancelSeasonLabel} season could not be canceled.`);
      setCancelDialog((current) =>
        current?.seasonId === seasonId ? { ...current, error, isCanceling: false } : current
      );
    }
  }

  async function requestFinishCatchUp(seasonId: string) {
    catchUpRequestRef.current += 1;
    const request = catchUpRequestRef.current;
    // From the dialog's own Try again, which goes while the check runs.
    focusOpenDialog();
    setCatchUpSeasonId(seasonId);
    setCatchUpStatus(null);
    setCatchUpStatusError(null);
    setActionError(null);
    setNotice(null);
    try {
      const status = await loadCatchUpStatus(seasonId);
      if (request === catchUpRequestRef.current) {
        setCatchUpStatus(status);
      }
    } catch (caught) {
      if (request === catchUpRequestRef.current) {
        setCatchUpStatusError(safeSeasonError(caught, "What catch-up is missing could not be loaded."));
      }
    }
  }

  function closeFinishCatchUp() {
    catchUpRequestRef.current += 1;
    setCatchUpSeasonId(null);
  }

  async function confirmFinishCatchUp() {
    const seasonId = catchUpSeasonId;
    if (seasonId === null) {
      return;
    }
    focusOpenDialog();
    setIsFinishingCatchUp(true);
    try {
      const finishedSeason = await finishCatchUp(seasonId);
      setCatchUpSeasonId(null);
      // The season's catch-up ends on screen at once, in focus or listed. Another season can be in focus by now.
      setDashboard((current) =>
        current
          ? {
              ...current,
              season: current.season?.id === seasonId ? finishedSeason : current.season,
              seasonsNeedingAction: current.seasonsNeedingAction.filter((listed) => listed.id !== seasonId)
            }
          : current
      );
      // The focus and the list recompute: the next season can take the focus, and a finished one may need Archive (#628).
      // The step doesn't wait: a failure shows on the Dashboard shown, also one that Back or Forward put here.
      void requestDashboard({ afterChange: true }).catch(() => undefined);
      setNotice("Catch-up finished.");
    } catch (caught) {
      // The dialog stays open with the error, so the commissioner can retry or keep catch-up (#361).
      setCatchUpStatusError(safeSeasonError(caught, "Catch-up could not be finished."));
    } finally {
      setIsFinishingCatchUp(false);
    }
  }

  function startEditingMatch(match: ScheduleMatch) {
    const start = () => {
      setEditingMatchId(match.id);
      setEditForm(matchEditFormFromMatch(match));
      setScheduleError(null);
    };
    if (!isMatchEditDirty) {
      start();
      return;
    }
    // Starting another edit drops the unsaved one, so it asks first, like leaving the page (#361).
    confirmAction({
      cancelLabel: "Stay",
      confirmLabel: "Leave without saving",
      danger: true,
      message: leaveWarningMessage("this form"),
      run: () => {
        start();
        return null;
      },
      title: "Leave without saving?"
    });
  }

  function cancelEditingMatch() {
    setEditingMatchId(null);
    setEditForm(emptyMatchEditForm());
    setScheduleError(null);
  }

  function updateEditField<K extends keyof DashboardMatchEditForm>(
    field: K,
    value: DashboardMatchEditForm[K]
  ) {
    setEditForm((current) => ({ ...current, [field]: value }));
  }

  // Runs once a publish went through: a failed refresh then ends the step with a warning, not a retry.
  async function reloadAfterPublish(success: string): Promise<string | undefined> {
    setSchedulePublish((current) => ({ ...current, count: current.count + 1 }));
    try {
      await requestDashboard();
      return undefined;
    } catch {
      return `${success} Reload the page to see the latest dashboard.`;
    }
  }

  function generateSchedule(replaceExisting: boolean) {
    const seasonId = currentSeasonId;
    const success = replaceExisting ? "Schedule regenerated." : "Schedule generated.";
    // Kept across retries of this step, so a retry after a refused publish only publishes again.
    let hasNewDraft = false;
    setScheduleError(null);
    confirmAction({
      confirmLabel: replaceExisting ? "Regenerate schedule" : "Generate schedule",
      danger: replaceExisting,
      message: replaceExisting
        ? "Regenerate and publish the schedule? This replaces the current draft schedule. Pending invites are cancelled and no one else can join."
        : "Generate and publish the schedule? Pending invites are cancelled and no one else can join.",
      run: async () => {
        setIsGeneratingSchedule(true);
        try {
          if (!hasNewDraft) {
            await generateDraftSchedule(seasonId, replaceExisting);
            hasNewDraft = true;
          }
          await publishSeasonSchedule(seasonId);
        } catch (caught) {
          if (hasNewDraft) {
            // A refused publish leaves the new draft, so the card rechecks what blocks it.
            setScheduleReloadKey((key) => key + 1);
          }
          throw new Error(
            safeSeasonError(caught, replaceExisting ? "Schedule could not be regenerated." : "Schedule could not be generated.")
          );
        } finally {
          setIsGeneratingSchedule(false);
        }
        return reloadAfterPublish(success);
      },
      success,
      title: replaceExisting ? "Regenerate schedule" : "Generate schedule"
    });
  }

  function publishSchedule() {
    const seasonId = currentSeasonId;
    setScheduleError(null);
    confirmAction({
      confirmLabel: "Publish schedule",
      message: "Publish the schedule? Pending invites are cancelled and no one else can join.",
      run: async () => {
        setIsGeneratingSchedule(true);
        try {
          await publishSeasonSchedule(seasonId);
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "Schedule could not be published."));
        } finally {
          setIsGeneratingSchedule(false);
        }
        return reloadAfterPublish("Schedule published.");
      },
      success: "Schedule published.",
      title: "Publish schedule"
    });
  }

  function setMainTableMatch(match: ScheduleMatch, isMainTable: boolean) {
    const seasonId = currentSeasonId;
    if (!seasonId) {
      return;
    }
    setScheduleError(null);
    const matchLabel = formatScheduleMatch(match);
    confirmAction({
      confirmLabel: isMainTable ? "Set main table" : "Clear main table",
      message: isMainTable ? `Make ${matchLabel} the main table match?` : `Clear the main table from ${matchLabel}?`,
      run: () => saveMainTableMatch(seasonId, match, isMainTable),
      success: isMainTable ? "Main table updated." : "Main table cleared.",
      title: isMainTable ? "Set main table" : "Clear main table"
    });
  }

  async function saveMainTableMatch(seasonId: string, match: ScheduleMatch, isMainTable: boolean) {
    setIsSavingMatch(true);
    try {
      const updatedMatch = await setScheduleMainTable(seasonId, match.id, isMainTable);
      setSchedule((current) =>
        current
          ? {
              ...current,
              matches: current.matches.map((currentMatch) => {
                if (currentMatch.id === updatedMatch.id) {
                  // The answer never carries the result summary, so the match keeps its own.
                  return { ...currentMatch, isMainTable: updatedMatch.isMainTable };
                }
                if (isMainTable && currentMatch.roundNumber === updatedMatch.roundNumber) {
                  return { ...currentMatch, isMainTable: false };
                }
                return currentMatch;
              })
            }
          : current
      );
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "Main table selection could not be updated."));
    } finally {
      setIsSavingMatch(false);
    }
  }

  function scheduledPlayerName(userId: string): string {
    const player = [
      ...dashboard.members.map((member) => member.user),
      ...(schedule?.participants ?? []),
      ...(schedule?.matches ?? []).flatMap((match) => [match.playerOne, match.playerTwo])
    ].find((candidate) => candidate?.id === userId);
    return player ? playerName(player) : "Unknown player";
  }

  function saveEditedMatch() {
    const seasonId = currentSeasonId;
    const matchId = editingMatchId;
    if (!seasonId || !matchId) {
      return;
    }
    const roundNumber = Number(editForm.roundNumber);
    if (!Number.isInteger(roundNumber) || !editForm.playerOneUserId || !editForm.playerTwoUserId) {
      setScheduleError("Select a week and both players.");
      return;
    }
    if (editForm.playerOneUserId === editForm.playerTwoUserId) {
      setScheduleError("Choose two different players for the match.");
      return;
    }

    setScheduleError(null);
    const payload = { playerOneUserId: editForm.playerOneUserId, playerTwoUserId: editForm.playerTwoUserId, roundNumber };
    confirmAction({
      confirmLabel: "Save match",
      message: `Save match: Week ${roundNumber}, ${scheduledPlayerName(payload.playerOneUserId)} vs ${scheduledPlayerName(payload.playerTwoUserId)}?`,
      run: () => saveMatch(seasonId, matchId, payload),
      success: "Match updated.",
      title: "Save match"
    });
  }

  async function saveMatch(seasonId: string, matchId: string, payload: Parameters<typeof editPublishedMatch>[2]) {
    setIsSavingMatch(true);
    try {
      const updatedMatch = await editPublishedMatch(seasonId, matchId, payload);
      setSchedule((current) =>
        current
          ? {
              ...current,
              matches: current.matches.map((match) =>
                match.id === updatedMatch.id ? updatedMatch : match
              )
            }
          : current
      );
      setEditingMatchId(null);
      setEditForm(emptyMatchEditForm());
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "Match could not be updated."));
    } finally {
      setIsSavingMatch(false);
    }
  }

  const finishCatchUpDialog = (
    <DashboardFinishCatchUpDialog
      error={catchUpStatusError}
      isFinishing={isFinishingCatchUp}
      isOpen={catchUpSeasonId !== null}
      onCancel={closeFinishCatchUp}
      onConfirm={() => void confirmFinishCatchUp()}
      onRetryCheck={() => catchUpSeasonId !== null && void requestFinishCatchUp(catchUpSeasonId)}
      status={catchUpStatus}
    />
  );

  if (!focusedSeason) {
    return (
      <>
        <div className="psl-commissioner-dashboard-header">
          <div>
            <p className="heading">Dashboard</p>
            <h2 className="title is-4" id="commissioner-dashboard-heading">
              No active season
            </h2>
          </div>
          <LayoutDashboard aria-hidden="true" size={24} />
        </div>
        <DashboardSeasonsNeedingAction
          onFinishCatchUp={(seasonId) => void requestFinishCatchUp(seasonId)}
          seasons={seasonsNeedingAction}
        />
        {finishCatchUpDialog}
      </>
    );
  }

  const activeSeason = focusedSeason;
  const isInCatchUp = activeSeason.inCatchUp && !isStale;
  const openMatch = (matchId: string) =>
    navigate(`/seasons/${encodeURIComponent(activeSeason.id)}/matches/${encodeURIComponent(matchId)}?from=commissioner`);
  const openPlayoff = (playoffId: string) =>
    navigate(`/seasons/${encodeURIComponent(activeSeason.id)}/playoffs/${encodeURIComponent(playoffId)}`);

  return (
    <>
      {confirmElements}
      {actionError ? (
        <p className="notification is-danger is-light" role="alert">
          {actionError}
        </p>
      ) : null}
      {isInCatchUp ? <CatchUpBanner /> : null}
      <div className="psl-commissioner-panel psl-current-season-control-panel">
        <div className="psl-current-season-brief-head">
          <div>
            <div className="psl-current-season-brief-kicker">
              <p className="heading">{isCurrentSeason ? "Current Season" : "Season focus"}</p>
            </div>
            <h2 className="title is-4" id="commissioner-dashboard-heading">
              {activeSeason.name}
            </h2>
            <p className="psl-current-season-brief-subtitle">
              {formatLifecyclePhase(activeSeason.lifecyclePhase)} / {formatLifecyclePhase(activeSeason.status)}
            </p>
          </div>
          <p className="psl-current-season-stage">
            <span>Stage</span>
            <strong>{formatScheduleWeekLabel(dashboard.currentWeekLabel ?? "Schedule pending")}</strong>
          </p>
        </div>

        <ol className="psl-current-season-timeline" aria-label="Season timeline">
          <TimelinePoint label="Season starts" value={formatOptionalDate(activeSeason.seasonStartDate)} />
          <TimelinePoint label="Season ends" value={formatOptionalDate(activeSeason.seasonEndDate)} />
          <TimelinePoint label="Playoffs start" value={formatOptionalDate(activeSeason.playoffStartDate)} />
          <TimelinePoint label="Playoffs end" value={formatOptionalDate(activeSeason.playoffEndDate)} />
        </ol>

        <DashboardMessageCenter
          disputes={findDisputedMatches()}
          error={disputesError}
          isSeasonOver={isSeasonOver}
          onOpenMatch={openMatch}
          onRetry={retryDisputes}
          playerNameOf={scheduledPlayerName}
          seasonId={activeSeason.id}
        />

        <div className="psl-commissioner-dashboard-actions">
          <button
            className="button psl-vault-action-button psl-commissioner-dashboard-open-button psl-commissioner-action-primary"
            onClick={() => navigate(`/seasons/${encodeURIComponent(activeSeason.id)}`)}
            type="button"
          >
            <ExternalLink aria-hidden="true" size={15} />
            <span>Open season</span>
          </button>
          {isSeasonOver && playoffBracket ? (
            <button
              className="button psl-vault-action-button psl-commissioner-dashboard-open-button"
              onClick={() => openPlayoff(playoffBracket.id)}
              type="button"
            >
              <ExternalLink aria-hidden="true" size={15} />
              <span>Open playoff page</span>
            </button>
          ) : null}
          <button
            className="button psl-vault-action-button psl-commissioner-dashboard-open-button"
            onClick={() => navigate(`/commissioner/seasons/${encodeURIComponent(activeSeason.id)}/rules`)}
            type="button"
          >
            <Pencil aria-hidden="true" size={15} />
            <span>Edit rules</span>
          </button>
          <button
            className="button psl-vault-action-button psl-commissioner-dashboard-open-button"
            onClick={() => navigate(`/commissioner/seasons/${encodeURIComponent(activeSeason.id)}/manage`)}
            type="button"
          >
            <Settings aria-hidden="true" size={15} />
            <span>Manage season</span>
          </button>
          {isInCatchUp ? (
            <button
              className="button psl-vault-action-button psl-commissioner-dashboard-open-button"
              onClick={() => void requestFinishCatchUp(activeSeason.id)}
              type="button"
            >
              <Flag aria-hidden="true" size={15} />
              <span>Finish catch-up</span>
            </button>
          ) : null}
          {cancelableSeasonId ? (
            <button
              className="button is-danger is-outlined psl-commissioner-dashboard-cancel-button"
              onClick={requestCancelSeason}
              type="button"
            >
              <Trash2 aria-hidden="true" size={16} />
              <span>Cancel season</span>
            </button>
          ) : null}
        </div>
      </div>

      <DashboardSeasonsNeedingAction
        onFinishCatchUp={(seasonId) => void requestFinishCatchUp(seasonId)}
        seasons={seasonsNeedingAction}
      />
      {canInviteUsers ? <SeasonInvitePanel invites={invites} seasonId={activeSeason.id} /> : null}
      {isCurrentSeason ? (
        <DashboardPlayoffPrepSection
          bracket={playoffBracket}
          isBracketUnknown={playoffError !== null}
          isGenerating={isGeneratingPlayoffBracket}
          isLoadingBracket={isPlayoffLoading}
          isScheduleLoading={isScheduleLoading}
          onGenerate={handleGeneratePlayoffBracket}
          onOpenMatch={openMatch}
          onOpenPlayoff={openPlayoff}
          onOpenRegularSeason={(playoffId) =>
            navigate(
              `/seasons/${encodeURIComponent(activeSeason.id)}/playoffs/${encodeURIComponent(playoffId)}/regular-season`
            )
          }
          schedule={schedule}
          scheduleError={scheduleError}
          standings={standings ?? []}
          members={dashboard.members}
          today={today}
        />
      ) : null}
      {isCurrentSeason ? (
        <DashboardStandingsSection
          error={standingsError}
          members={dashboard.members}
          onRetry={() => setStandingsReloadKey((key) => key + 1)}
          standings={standings}
        />
      ) : null}
      {isCurrentSeason ? (
        <DashboardScheduleSection
          canWriteSchedule={canWriteSchedule}
          draftProblem={draftProblem}
          editForm={editForm}
          editingMatchId={editingMatchId}
          error={scheduleError}
          inCatchUp={activeSeason.inCatchUp}
          isGenerating={isGeneratingSchedule}
          isLoading={isScheduleLoading}
          isSaving={isSavingMatch}
          members={dashboard.members}
          onCancelEdit={cancelEditingMatch}
          onEdit={startEditingMatch}
          onGenerate={() => generateSchedule(false)}
          onOpenMatch={openMatch}
          onMainTableChange={(match, isMainTable) => setMainTableMatch(match, isMainTable)}
          onPageChange={setSchedulePageIndex}
          onPublish={publishSchedule}
          onRegenerate={() => generateSchedule(true)}
          onRetry={() => setScheduleReloadKey((key) => key + 1)}
          onSave={saveEditedMatch}
          onUpdateEditField={updateEditField}
          pageIndex={schedulePageIndex}
          schedule={schedule}
          weeks={scheduleWeeks}
        />
      ) : null}
      <DashboardCancelSeasonDialog
        error={cancelDialog?.error ?? null}
        isCanceling={cancelDialog?.isCanceling ?? false}
        onBack={() => {
          focusOpenDialog();
          setCancelDialog((current) => current && { ...current, step: "first" });
        }}
        onCancel={() => setCancelDialog(null)}
        onConfirm={() => void confirmCancelSeason()}
        onContinue={() => {
          // So a held Enter doesn't press the final confirm, which takes Continue's place.
          focusOpenDialog();
          setCancelDialog((current) => current && { ...current, step: "final" });
        }}
        seasonLabel={cancelSeasonLabel}
        seasonName={activeSeason.name}
        step={cancelDialog?.step ?? null}
      />
      {finishCatchUpDialog}
      {/* Last, so Back or a link opens it over any dialog still open (#361). */}
      {leaveWarning}
    </>
  );
}

// The disputed matches of the schedule and the bracket, each with Open match (#723).
function DashboardMessageCenter({
  disputes,
  error,
  isSeasonOver,
  onOpenMatch,
  onRetry,
  playerNameOf,
  seasonId
}: {
  // null while unknown, so an unknown count never reads as 0.
  disputes: DisputedMatch[] | null;
  error: string | null;
  isSeasonOver: boolean;
  onOpenMatch: (matchId: string) => void;
  onRetry: () => void;
  playerNameOf: (userId: string) => string;
  seasonId: string;
}) {
  const [queue, setQueue] = useState<CommissionerMessageQueue>("disputes");

  return (
    <section
      aria-labelledby="current-season-message-center-heading"
      className="box psl-season-panel psl-commissioner-message-center"
    >
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title" id="current-season-message-center-heading">
          Message center
        </h3>
        <div aria-label="Message center view" className="psl-season-toggle psl-season-panel-action" role="group">
          <button
            aria-pressed={queue === "disputes"}
            className="psl-season-toggle-button"
            onClick={() => setQueue("disputes")}
            type="button"
          >
            {disputes ? `Disputes · ${disputes.length}` : "Disputes"}
          </button>
          <button
            aria-pressed={queue === "ask"}
            className="psl-season-toggle-button"
            onClick={() => setQueue("ask")}
            type="button"
          >
            Ask a commissioner · 0
          </button>
        </div>
      </div>
      {queue === "ask" ? <p className="psl-season-empty">Ask a commissioner isn&apos;t built yet.</p> : null}
      {/* Hidden rather than gone, so each dispute's result loads once. */}
      <div hidden={queue !== "disputes"}>
        {error ? (
          <LoadError message={error} onRetry={onRetry} />
        ) : isSeasonOver ? (
          <p className="psl-season-empty">This season is over. Open the season to see its matches.</p>
        ) : disputes === null ? (
          <p className="psl-season-empty" role="status">
            Loading disputed matches…
          </p>
        ) : disputes.length === 0 ? (
          <p className="psl-season-empty">No disputed matches.</p>
        ) : (
          <>
            <ul>
              {disputes.map((match) => (
                <DisputedMatchRow
                  key={match.matchId}
                  match={match}
                  onOpenMatch={onOpenMatch}
                  playerNameOf={playerNameOf}
                  seasonId={seasonId}
                />
              ))}
            </ul>
            <div className="psl-season-panel-foot">
              Resolve it on the match page: Resolve with a player&apos;s submission, Save corrected result, Record
              forfeit or Reset result.
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function DisputedMatchRow({
  match: { matchId, players, round },
  onOpenMatch,
  playerNameOf,
  seasonId
}: {
  match: DisputedMatch;
  onOpenMatch: (matchId: string) => void;
  playerNameOf: (userId: string) => string;
  seasonId: string;
}) {
  const [result, setResult] = useState<MatchResult | null>(null);
  useEffect(() => {
    let isMounted = true;
    void loadMatchResultState(seasonId, matchId).then(
      (state) => {
        if (isMounted) {
          setResult(state.result);
        }
      },
      // The row stands without its line; the match page says who disputed it.
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [matchId, seasonId]);
  // A dispute from before results were confirmed (#498) holds two entries and no dispute, so it has no line.
  const entry = result?.submissions.find((submission) => submission.kind === "entry");
  const dispute = result?.submissions.find((submission) => submission.kind === "dispute");

  return (
    <li className="psl-commissioner-dispute">
      <span className="psl-season-status is-bad">Disputed</span>
      <div>
        <b>{`${round} · ${players}`}</b>
        {entry && dispute ? (
          <small>
            {`${playerNameOf(dispute.userId)} disputed the result ${playerNameOf(entry.userId)} entered · ${formatMatchMoment(dispute.submittedAt, "day")}`}
          </small>
        ) : null}
      </div>
      <button
        aria-label={`Open match ${players}`}
        className="button is-small"
        onClick={() => onOpenMatch(matchId)}
        type="button"
      >
        Open match
      </button>
    </li>
  );
}

// The focus shows one season; every other season still waiting on the commissioner links to its
// Manage page, so none drops out of reach (#628).
function DashboardSeasonsNeedingAction({
  onFinishCatchUp,
  seasons
}: {
  onFinishCatchUp: (seasonId: string) => void;
  seasons: CommissionerDashboardResponse["seasonsNeedingAction"];
}) {
  const navigate = useNavigate();
  if (seasons.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="seasons-needing-action-heading" className="psl-commissioner-panel">
      <h3 className="title is-6" id="seasons-needing-action-heading">
        Other seasons that need you
      </h3>
      <ul>
        {seasons.map((season) => (
          <li key={season.id}>
            <Link to={`/commissioner/seasons/${encodeURIComponent(season.id)}/manage`}>{season.name}</Link>
            {": "}
            {season.action === "archive" ? (
              // The Manage page archives it, after its own confirm; this only takes the focus to its Archive button.
              <button
                aria-label={`Archive ${season.name}`}
                className="button is-small psl-vault-action-button"
                onClick={() =>
                  navigate(`/commissioner/seasons/${encodeURIComponent(season.id)}/manage`, {
                    state: { focusArchive: true }
                  })
                }
                type="button"
              >
                Archive
              </button>
            ) : (
              // The Manage page has no Finish catch-up, so the list offers it here.
              <button
                aria-label={`Finish catch-up for ${season.name}`}
                className="button is-small psl-vault-action-button"
                onClick={() => onFinishCatchUp(season.id)}
                type="button"
              >
                Finish catch-up
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DashboardStandingsSection({
  error,
  members,
  onRetry,
  standings
}: {
  error: string | null;
  members: CommissionerDashboardResponse["members"];
  onRetry: () => void;
  // null until they load.
  standings: StandingRow[] | null;
}) {
  const memberCompliance = new Map(
    members.map((member) => [
      member.user.id,
      {
        cardCount: member.totalCardPoolCount,
        isCompliant: member.totalCardPoolCount > 0
      }
    ])
  );

  return (
    <section className="psl-commissioner-panel psl-commissioner-standings-panel" aria-label="Current season standings">
      <div className="psl-commissioner-dashboard-schedule-header">
        <div>
          <p className="heading">Current season</p>
          <h3 className="title is-5">Standings</h3>
          <p className="psl-commissioner-empty-copy">Highlighted rows need card-pool follow-up.</p>
        </div>
      </div>

      {error ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : standings === null ? (
        <p className="psl-commissioner-empty-copy" role="status">
          Loading standings…
        </p>
      ) : standings.length === 0 ? (
        <p className="psl-commissioner-empty-copy">No standings yet.</p>
      ) : (
        <div className="psl-commissioner-table-wrap">
          <table className="table is-fullwidth psl-commissioner-standings-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Player</th>
                <th>Record</th>
                <th>Points</th>
                <th>Game wins</th>
                <th>Card pool</th>
                <th>Follow-up</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((row) => {
                const compliance = memberCompliance.get(row.member.id);
                const cardCount = compliance?.cardCount ?? null;
                const isCompliant = compliance?.isCompliant ?? true;
                return (
                  <tr
                    className={!isCompliant ? "is-out-of-compliance" : undefined}
                    key={row.member.id}
                    title={!isCompliant ? "Card pool compliance needs follow-up" : undefined}
                  >
                    <td>#{row.rank}</td>
                    <th scope="row">{playerName(row.member)}</th>
                    <td>{row.matchRecord}</td>
                    <td>{row.totalPoints}</td>
                    <td>{row.gameWins}</td>
                    <td>{cardCount === null ? "-" : cardCount}</td>
                    <td>
                      <span className={`psl-commissioner-compliance-pill${isCompliant ? " is-complete" : " is-pending"}`}>
                        {isCompliant ? "Submitted" : "Needs card pool"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DashboardScheduleSection({
  canWriteSchedule,
  draftProblem,
  editForm,
  editingMatchId,
  error,
  inCatchUp,
  isGenerating,
  isLoading,
  isSaving,
  members,
  onCancelEdit,
  onEdit,
  onGenerate,
  onOpenMatch,
  onMainTableChange,
  onPageChange,
  onPublish,
  onRegenerate,
  onRetry,
  onSave,
  onUpdateEditField,
  pageIndex,
  schedule,
  weeks
}: {
  // Generate, Publish, Regenerate, the main table toggle and Edit match show only to users the server lets use them (#728).
  canWriteSchedule: boolean;
  draftProblem: DraftScheduleProblem | null;
  editForm: DashboardMatchEditForm;
  editingMatchId: string | null;
  error: string | null;
  // Catch-up opens every round to editing, including the ones already played.
  inCatchUp: boolean;
  isGenerating: boolean;
  isLoading: boolean;
  isSaving: boolean;
  members: CommissionerDashboardResponse["members"];
  onCancelEdit: () => void;
  onEdit: (match: ScheduleMatch) => void;
  onGenerate: () => void;
  onOpenMatch: (matchId: string) => void;
  onMainTableChange: (match: ScheduleMatch, isMainTable: boolean) => void;
  onPageChange: (pageIndex: number) => void;
  onPublish: () => void;
  onRegenerate: () => void;
  onRetry: () => void;
  onSave: () => void;
  onUpdateEditField: <K extends keyof DashboardMatchEditForm>(
    field: K,
    value: DashboardMatchEditForm[K]
  ) => void;
  pageIndex: number;
  schedule: SeasonSchedule | null;
  weeks: DashboardScheduleWeek[];
}) {
  const today = todayDateString();
  const editableRounds = schedule
    ? schedule.rounds
        .filter((round) => inCatchUp || !round.roundStartDate || round.roundStartDate > today)
        .sort((first, second) => first.roundNumber - second.roundNumber)
    : [];
  const safePageIndex = weeks.length === 0 ? 0 : Math.min(Math.max(pageIndex, 0), weeks.length - 1);
  const visibleWeek = weeks[safePageIndex];
  const weekWarnings = scheduleWeekWarnings(visibleWeek?.matches ?? [], schedule?.participants ?? []);
  // The roster or a fixture can include someone the member list hides, such as an opted-out commissioner.
  const playerOptions = [
    ...new Map([
      ...members.map((member): [string, string] => [member.user.id, playerName(member.user)]),
      ...(schedule?.participants ?? []).map((player): [string, string] => [player.id, playerName(player)]),
      ...(schedule?.matches ?? [])
        .flatMap((match) => [match.playerOne, match.playerTwo])
        .flatMap((player): [string, string][] => (player ? [[player.id, playerName(player)]] : []))
    ])
  ];

  return (
    <section className="psl-commissioner-panel psl-commissioner-dashboard-schedule" aria-label="Current season schedule">
      <div className="psl-commissioner-dashboard-schedule-header">
        <div>
          <p className="heading">Current season</p>
          <h3 className="title is-5">Schedule</h3>
        </div>
        <CalendarDays aria-hidden="true" size={22} />
      </div>
      {/* A match edit's error is fixed in its form; without a schedule the load failed. */}
      {error && schedule ? (
        <p className="notification is-danger is-light" role="alert">
          {error}
        </p>
      ) : error ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : !schedule && !draftProblem ? (
        <p className="psl-commissioner-empty-copy" role="status">
          Loading schedule…
        </p>
      ) : null}
      {!isLoading && (draftProblem === "roster_changed" || draftProblem === "exceeds_regular_season") ? (
        <div className="psl-commissioner-empty-copy" role="status">
          <p>
            {draftProblem === "roster_changed"
              ? "The player list changed after this draft was made, so it can't be published."
              : "The schedule's last week starts after the regular season ends. Move the regular season end date or reduce the roster, then regenerate the schedule."}
          </p>
          {canWriteSchedule ? (
            <button
              className="button psl-vault-action-button"
              disabled={isGenerating}
              onClick={onRegenerate}
              type="button"
            >
              Regenerate schedule
            </button>
          ) : null}
        </div>
      ) : null}
      {!isLoading && draftProblem === "ready" ? (
        <div className="psl-commissioner-empty-copy" role="status">
          <p>The draft schedule is ready to publish.</p>
          {canWriteSchedule ? (
            <button
              className="button psl-vault-action-button"
              disabled={isGenerating}
              onClick={onPublish}
              type="button"
            >
              Publish schedule
            </button>
          ) : null}
        </div>
      ) : null}
      {!isLoading && draftProblem === "missing" ? (
        <div className="psl-commissioner-empty-copy" role="status">
          {/* Without Schedule write a draft may exist unseen, so this says only that nothing is published (#728). */}
          <p>{canWriteSchedule ? "This season has no schedule yet." : "No schedule has been published yet."}</p>
          {canWriteSchedule ? (
            <button
              className="button psl-vault-action-button"
              disabled={isGenerating}
              onClick={onGenerate}
              type="button"
            >
              Generate schedule
            </button>
          ) : null}
        </div>
      ) : null}
      {!isLoading && schedule && weeks.length === 0 ? (
        <p className="psl-commissioner-empty-copy">No weeks scheduled.</p>
      ) : null}
      {weeks.length > 0 ? (
        <div className="psl-upcoming-schedule-table-wrap psl-commissioner-schedule-table-wrap">
          <div className="psl-upcoming-schedule-pagination" aria-label="Schedule week pagination">
            <button
              className="button psl-vault-action-button"
              disabled={isSaving || safePageIndex === 0}
              onClick={() => onPageChange(safePageIndex - 1)}
              type="button"
            >
              <ChevronLeft aria-hidden="true" size={16} />
              <span>Previous week</span>
            </button>
            <span>{`Week ${safePageIndex + 1} of ${weeks.length}`}</span>
            <button
              className="button psl-vault-action-button"
              disabled={isSaving || safePageIndex === weeks.length - 1}
              onClick={() => onPageChange(safePageIndex + 1)}
              type="button"
            >
              <span>Next week</span>
              <ChevronRight aria-hidden="true" size={16} />
            </button>
          </div>
          {weekWarnings.missingNames.length > 0 ? (
            <p className="notification is-warning is-light">
              {`Missing this week: ${weekWarnings.missingNames.join(", ")}`}
            </p>
          ) : null}
          <table className="table is-fullwidth psl-upcoming-schedule-table psl-commissioner-schedule-table">
            <thead>
              <tr>
                <th>Week</th>
                <th>Match</th>
                <th>Date</th>
                <th>Main table</th>
                <th>Closeout</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleWeek.matches.length === 0 ? (
                <tr>
                  <td>{formatScheduleWeekLabel(visibleWeek.label)}</td>
                  <td colSpan={5}>No matches this week.</td>
                </tr>
              ) : null}
              {visibleWeek.matches.map((match) => {
            const matchLabel = formatScheduleMatch(match);
            const isEditing = editingMatchId === match.id;
            const canEdit = canWriteSchedule && isEditableDashboardMatch(match, today, inCatchUp);
            const closeout = dashboardMatchCloseout(match);

            return (
              <Fragment key={match.id}>
                <tr>
                  <td>{formatScheduleWeekLabel(match.roundLabel)}</td>
                  <th scope="row">
                    {matchLabel}
                    {[match.playerOne, match.playerTwo].map((player) =>
                      player && weekWarnings.doubleBookedIds.has(player.id) ? (
                        <span className="tag is-warning is-light ml-2" key={player.id}>
                          {`${playerName(player)} double-booked`}
                        </span>
                      ) : null
                    )}
                  </th>
                  <td>{formatOptionalDate(match.roundStartDate)}</td>
                  <td>
                    {match.isBye ? (
                      <span className="psl-commissioner-schedule-locked">Bye</span>
                    ) : !canWriteSchedule ? (
                      // Read-only for users who can't change it (#728).
                      match.isMainTable ? <span className="psl-commissioner-schedule-locked">Main table</span> : null
                    ) : (
                      <label className="checkbox psl-commissioner-main-table-checkbox">
                        <input
                          aria-label={`Main table ${matchLabel}`}
                          checked={Boolean(match.isMainTable)}
                          disabled={isSaving}
                          onChange={(event) => onMainTableChange(match, event.target.checked)}
                          type="checkbox"
                        />
                      </label>
                    )}
                  </td>
                  <td>
                    <span className={`tag ${closeout.tone}`}>{closeout.label}</span>
                  </td>
                  <td>
                    {match.isBye ? null : (
                      <div className="buttons are-small">
                        <button
                          aria-label={`Open match ${matchLabel}`}
                          className="button is-light"
                          onClick={() => onOpenMatch(match.id)}
                          type="button"
                        >
                          Open match
                        </button>
                        {canEdit ? (
                          <button
                            aria-label={`Edit match ${matchLabel}`}
                            className="button psl-vault-action-button psl-commissioner-dashboard-edit-match-button"
                            onClick={() => onEdit(match)}
                            type="button"
                          >
                            <Pencil aria-hidden="true" size={16} />
                            <span>Edit match</span>
                          </button>
                        ) : null}
                      </div>
                    )}
                  </td>
                </tr>
                {isEditing ? (
                  <tr className="psl-commissioner-schedule-edit-row">
                    <td colSpan={6}>
                      <form
                        className="psl-commissioner-dashboard-match-edit"
                        onSubmit={(event) => {
                          event.preventDefault();
                          onSave();
                        }}
                      >
                        <label htmlFor={`dashboard-match-week-${match.id}`}>
                          <span>Match week</span>
                          <select
                            id={`dashboard-match-week-${match.id}`}
                            onChange={(event) => onUpdateEditField("roundNumber", event.target.value)}
                            value={editForm.roundNumber}
                          >
                            {editableRounds.map((round) => (
                              <option key={round.id} value={round.roundNumber}>
                                {formatScheduleWeekLabel(round.label)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label htmlFor={`dashboard-match-player-one-${match.id}`}>
                          <span>Player one</span>
                          <select
                            id={`dashboard-match-player-one-${match.id}`}
                            onChange={(event) => onUpdateEditField("playerOneUserId", event.target.value)}
                            value={editForm.playerOneUserId}
                          >
                            {playerOptions.map(([playerId, username]) => (
                              <option key={playerId} value={playerId}>
                                {username}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label htmlFor={`dashboard-match-player-two-${match.id}`}>
                          <span>Player two</span>
                          <select
                            id={`dashboard-match-player-two-${match.id}`}
                            onChange={(event) => onUpdateEditField("playerTwoUserId", event.target.value)}
                            value={editForm.playerTwoUserId}
                          >
                            {playerOptions.map(([playerId, username]) => (
                              <option key={playerId} value={playerId}>
                                {username}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="psl-commissioner-dashboard-match-actions">
                          <button className="button" disabled={isSaving} onClick={onCancelEdit} type="button">
                            <X aria-hidden="true" size={16} />
                            <span>Cancel edit</span>
                          </button>
                          <button className="button is-primary" disabled={isSaving} type="submit">
                            <Save aria-hidden="true" size={16} />
                            <span>{isSaving ? "Saving" : "Save match"}</span>
                          </button>
                        </div>
                      </form>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function DashboardPlayoffPrepSection({
  bracket,
  isBracketUnknown,
  isGenerating,
  isLoadingBracket,
  isScheduleLoading,
  members,
  onGenerate,
  onOpenMatch,
  onOpenPlayoff,
  onOpenRegularSeason,
  schedule,
  scheduleError,
  standings,
  today
}: {
  bracket: PlayoffBracket | null;
  // Its load failed, so null doesn't mean there is none.
  isBracketUnknown: boolean;
  isGenerating: boolean;
  isLoadingBracket: boolean;
  isScheduleLoading: boolean;
  members: CommissionerDashboardResponse["members"];
  onGenerate: (again: boolean) => void;
  onOpenMatch: (matchId: string) => void;
  onOpenPlayoff: (playoffId: string) => void;
  onOpenRegularSeason: (playoffId: string) => void;
  schedule: SeasonSchedule | null;
  scheduleError: string | null;
  standings: StandingRow[];
  // The league date (YYYY-MM-DD) the weeks are read against.
  today: string;
}) {
  const matches = schedule?.matches ?? [];
  const unresolvedMatches = matches.filter((match) => dashboardMatchCloseout(match).needsAction);
  // Overdue: the match's week (start date to six days later) has closed without a result (#679).
  const overdueMatches = unresolvedMatches.filter(
    (match) => match.roundStartDate !== null && addDays(match.roundStartDate, 6) < today
  );
  const finalMatchCount = matches.length - unresolvedMatches.length;
  const submittedPoolCount = members.filter((member) => member.totalCardPoolCount > 0).length;
  // Every player makes the playoffs, seeded by the standings.
  const seedPreview = standings;
  const allScheduledMatchesClosed = schedule !== null && unresolvedMatches.length === 0;
  const canGeneratePlayoffBracket =
    allScheduledMatchesClosed && seedPreview.length > 0 && !isLoadingBracket && !isBracketUnknown;
  const generateTitle = canGeneratePlayoffBracket
    ? undefined
    : isBracketUnknown
      ? "Playoff status could not be loaded. Try again in the Message center."
      : "Complete match closeout and standings readiness before generating playoffs.";
  const lastRound = [...(schedule?.rounds ?? [])].sort((first, second) => first.roundNumber - second.roundNumber).at(-1);

  // Before the last week starts there is nothing to prepare, unless a bracket exists or could be generated.
  if (!bracket && !allScheduledMatchesClosed && lastRound?.roundStartDate && today < lastRound.roundStartDate) {
    return (
      <section className="psl-commissioner-panel" aria-label="Playoff closeout and prep">
        <div className="psl-section-header">
          <h3 className="title is-5">Closeout & playoff prep</h3>
          <p className="psl-commissioner-empty-copy">
            {`Opens in ${formatScheduleWeekLabel(lastRound.label)} (${formatDate(lastRound.roundStartDate)}). Nothing to do yet.`}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="psl-commissioner-panel" aria-label="Playoff closeout and prep">
      <div className="psl-section-header">
        <div>
          <p className="heading">Current season</p>
          <h3 className="title is-5">Closeout & playoff prep</h3>
          <p className="psl-commissioner-empty-copy">
            Review readiness now, then approve the season on the playoff page.
          </p>
        </div>
        {isLoadingBracket ? <span className="tag is-light">Checking bracket…</span> : null}
      </div>

      <div className="psl-commissioner-metrics">
        <article className="psl-commissioner-metric">
          <p>Readiness</p>
          <p>
            {/* No all-clear until the published schedule has loaded. */}
            {schedule === null
              ? scheduleError
                ? "Schedule unavailable"
                : isScheduleLoading
                  ? "Loading schedule…"
                  : "Published schedule pending"
              : allScheduledMatchesClosed
                ? "Ready for approval review"
                : overdueMatches.length > 0
                  ? "Needs match cleanup"
                  : "No overdue matches"}
          </p>
        </article>
        <article className="psl-commissioner-metric">
          <p>Schedule status</p>
          <p>{schedule ? `${finalMatchCount} final / ${matches.length} total` : "Published schedule pending"}</p>
        </article>
        <article className="psl-commissioner-metric">
          <p>Pool compliance</p>
          <p>{`${submittedPoolCount} of ${members.length} submitted`}</p>
        </article>
      </div>

      <article className="psl-commissioner-setting-group mt-3">
        <h4 className="title is-6">Checklist</h4>
        <div className="psl-commissioner-checklist">
          <div className={`psl-commissioner-check${schedule ? " is-complete" : " is-incomplete"}`}>
            <span>{schedule ? "✓" : "!"}</span>
            <span>{schedule ? "Published regular-season schedule loaded." : "Published schedule still missing."}</span>
          </div>
          {allScheduledMatchesClosed ? (
            <div className="psl-commissioner-check is-complete">
              <span>✓</span>
              <span>Every visible regular-season match is closed.</span>
            </div>
          ) : null}
          {overdueMatches.length > 0 ? (
            <div className="psl-commissioner-check is-incomplete">
              <span>!</span>
              <span>{`${overdueMatches.length} match${overdueMatches.length === 1 ? "" : "es"} still need attention.`}</span>
            </div>
          ) : null}
          {overdueMatches.map((match) => (
            <div className="psl-commissioner-check is-incomplete" key={match.id}>
              <span>!</span>
              <span>{`${formatScheduleWeekLabel(match.roundLabel)}: ${formatScheduleMatch(match)}`}</span>
              <button
                aria-label={`Open match ${formatScheduleMatch(match)}`}
                className="button is-light is-small"
                onClick={() => onOpenMatch(match.id)}
                type="button"
              >
                Open match
              </button>
            </div>
          ))}
          <div className="psl-commissioner-check is-incomplete">
            <span>i</span>
            <span>Card-pool compliance is informational only and will not block approval.</span>
          </div>
        </div>
      </article>

      <article className="psl-commissioner-setting-group mt-3">
        <h4 className="title is-6">Seed preview</h4>
        {seedPreview.length > 0 ? (
          <div className="psl-commissioner-table-wrap">
            <table aria-label="Seed preview" className="table is-fullwidth psl-commissioner-standings-table">
              <thead>
                <tr>
                  <th>Seed</th>
                  <th>Player</th>
                  <th>Record</th>
                  <th>Points</th>
                </tr>
              </thead>
              <tbody>
                {seedPreview.map((row) => (
                  <tr key={row.member.id}>
                    <td>{row.rank}</td>
                    <th scope="row">{playerName(row.member)}</th>
                    <td>{row.matchRecord}</td>
                    <td>{countLabel(row.totalPoints, "point")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="psl-commissioner-empty-copy">Seed preview will appear after standings populate.</p>
        )}
      </article>

      <p className="psl-commissioner-footnote">
        Resolve scheduled matches from the Schedule table. Approval on the playoff page still checks completed matches
        for disputes.
      </p>

      <div className="psl-commissioner-dashboard-actions">
        {bracket ? (
          <>
            <button
              className="button psl-commissioner-action-primary"
              onClick={() => onOpenPlayoff(bracket.id)}
              type="button"
            >
              <ExternalLink aria-hidden="true" size={16} />
              <span>Open playoff page</span>
            </button>
            {bracket.status === "draft" ? (
              <button
                className="button is-light"
                disabled={isGenerating || !canGeneratePlayoffBracket}
                onClick={() => onGenerate(true)}
                title={generateTitle}
                type="button"
              >
                <span>{isGenerating ? "Generating" : "Generate again"}</span>
              </button>
            ) : (
              <button className="button is-light" onClick={() => onOpenRegularSeason(bracket.id)} type="button">
                <span>Regular Season</span>
              </button>
            )}
          </>
        ) : (
          <button
            className="button psl-commissioner-action-primary"
            disabled={isGenerating || !canGeneratePlayoffBracket}
            onClick={() => onGenerate(false)}
            title={generateTitle}
            type="button"
          >
            <span>{isGenerating ? "Generating" : "Generate playoff bracket"}</span>
          </button>
        )}
      </div>
    </section>
  );
}

interface DashboardScheduleWeek {
  label: string;
  matches: ScheduleMatch[];
  roundNumber: number;
  roundStartDate: string | null;
}

function buildDashboardScheduleWeeks(schedule: SeasonSchedule | null): DashboardScheduleWeek[] {
  if (schedule === null) {
    return [];
  }
  const matchesByRound = new Map<number, ScheduleMatch[]>();
  for (const match of schedule.matches) {
    const matches = matchesByRound.get(match.roundNumber) ?? [];
    matches.push(match);
    matchesByRound.set(match.roundNumber, matches);
  }
  const weeks = schedule.rounds.map((round) => ({
    label: round.label,
    matches: matchesByRound.get(round.roundNumber) ?? [],
    roundNumber: round.roundNumber,
    roundStartDate: round.roundStartDate
  }));
  return weeks.sort((first, second) => first.roundNumber - second.roundNumber);
}

// A published-match edit can leave a player with two matches in a week, or with none.
function scheduleWeekWarnings(
  weekMatches: ScheduleMatch[],
  roster: SchedulePlayer[]
): { doubleBookedIds: Set<string>; missingNames: string[] } {
  const matchPlayerIds = weekMatches.flatMap((match) => [match.playerOne?.id, match.playerTwo?.id]);
  // A bye counts as scheduled.
  const weekPlayerIds = new Set([...matchPlayerIds, ...weekMatches.map((match) => match.byePlayer?.id)]);
  return {
    doubleBookedIds: new Set(
      matchPlayerIds.filter(
        (id, index): id is string => id !== undefined && matchPlayerIds.indexOf(id) !== index
      )
    ),
    missingNames: roster.filter((player) => !weekPlayerIds.has(player.id)).map(playerName)
  };
}

function DashboardFinishCatchUpDialog({
  error,
  isFinishing,
  isOpen,
  onCancel,
  onConfirm,
  onRetryCheck,
  status
}: {
  error: string | null;
  isFinishing: boolean;
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onRetryCheck: () => void;
  status: SeasonCatchUpStatus | null;
}) {
  const nothingMissing =
    status !== null && status.missingResults.length === 0 && status.missingWeeklyAdds.length === 0;
  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isFinishing} onClick={onCancel} type="button">
            Keep catch-up
          </button>
          <button
            className="button is-danger"
            disabled={isFinishing || status === null}
            onClick={onConfirm}
            type="button"
          >
            {isFinishing ? "Finishing" : "Finish catch-up"}
          </button>
        </>
      }
      headingId="finish-catch-up-dialog-heading"
      isOpen={isOpen}
      isPending={isFinishing}
      onClose={onCancel}
      title="Finish catch-up"
    >
      <p>
        This can't be undone. Afterwards, dates lock settings, started weeks can't be edited and past weeks close
        again.
      </p>
      {error ? <p className="help is-danger" role="alert">{error}</p> : null}
      {status === null && error !== null ? (
        <div>
          <button className="button psl-vault-action-button" onClick={onRetryCheck} type="button">
            Try again
          </button>
        </div>
      ) : null}
      {status === null && error === null ? <p role="status">Checking what is missing…</p> : null}
      {nothingMissing ? <p>{CATCH_UP_NOTHING_MISSING}</p> : null}
      {status && status.missingResults.length > 0 ? (
        <>
          <p>Past matches with no result:</p>
          <ul>
            {status.missingResults.map((item) => (
              <li key={item.matchId}>
                Week {item.roundNumber}: {item.playerOneName} vs {item.playerTwoName}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {status && status.missingWeeklyAdds.length > 0 ? (
        <>
          <p>Players missing a past week's Weekly Add:</p>
          <ul>
            {status.missingWeeklyAdds.map((item) => (
              <li key={item.userId}>
                {item.displayName}: {item.weekNumbers.map(weeklyAddWeekLabel).join(", ")}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </ConfirmationDialog>
  );
}

function DashboardCancelSeasonDialog({
  error,
  isCanceling,
  onBack,
  onCancel,
  onConfirm,
  onContinue,
  seasonLabel,
  seasonName,
  step
}: {
  error: string | null;
  isCanceling: boolean;
  onBack: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  onContinue: () => void;
  seasonLabel: "Current" | "Upcoming";
  seasonName: string;
  step: CancelSeasonDialogStep | null;
}) {
  if (step === null) {
    return null;
  }

  const displayName = seasonName || "this season";
  const isFinalStep = step === "final";
  const headingId = isFinalStep
    ? "cancel-current-season-final-dialog-heading"
    : "cancel-current-season-dialog-heading";

  return (
    <ConfirmationDialog
      actions={
        <>
          {isFinalStep ? (
            <button className="button" disabled={isCanceling} onClick={onBack} type="button">
              Back
            </button>
          ) : null}
          <button className="button" disabled={isCanceling} onClick={onCancel} type="button">
            Keep season
          </button>
          {isFinalStep ? (
            <button
              className="button is-danger"
              disabled={isCanceling}
              // The second click of a double-click on Continue lands here; it isn't a choice to delete the season.
              onClick={(event) => event.detail < 2 && onConfirm()}
              type="button"
            >
              <Trash2 aria-hidden="true" size={16} />
              <span>{isCanceling ? "Canceling" : "Cancel and delete season"}</span>
            </button>
          ) : (
            <button className="button psl-vault-action-button" onClick={onContinue} type="button">
              Continue
            </button>
          )}
        </>
      }
      headingId={headingId}
      isOpen={step !== null}
      isPending={isCanceling}
      onClose={onCancel}
      title={isFinalStep ? `Cancel ${seasonLabel} Season Permanently` : `Cancel ${seasonLabel} Season`}
    >
      {isFinalStep ? (
        <>
          <p>Canceling will delete {displayName}, release all members, and remove its schedule.</p>
          <p>{CANNOT_UNDO}</p>
          {error ? (
            <p className="help is-danger" role="alert">
              {error}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p>This will cancel and delete {displayName}. All members, matches, and season records will be removed.</p>
          <p>Continue only if this {seasonLabel.toLowerCase()} season should be permanently removed.</p>
        </>
      )}
    </ConfirmationDialog>
  );
}

function TimelinePoint({ label, value }: { label: string; value: string }) {
  return (
    <li>
      <span>{label}</span>
      <strong>{value}</strong>
    </li>
  );
}

function emptyMatchEditForm(): DashboardMatchEditForm {
  return {
    playerOneUserId: "",
    playerTwoUserId: "",
    roundNumber: ""
  };
}

function matchEditFormFromMatch(match: ScheduleMatch): DashboardMatchEditForm {
  return {
    playerOneUserId: match.playerOne?.id ?? "",
    playerTwoUserId: match.playerTwo?.id ?? "",
    roundNumber: String(match.roundNumber)
  };
}

function isEditableDashboardMatch(match: ScheduleMatch, today: string, inCatchUp: boolean): boolean {
  return (
    !match.isBye &&
    match.status === "scheduled" &&
    match.playerOne !== null &&
    match.playerTwo !== null &&
    (inCatchUp || !match.roundStartDate || match.roundStartDate > today)
  );
}

function dashboardMatchCloseout(match: ScheduleMatch): { label: string; needsAction: boolean; tone: string } {
  if (match.isBye) {
    return { label: "Bye", needsAction: false, tone: "is-light" };
  }
  if (match.status === "scheduled") {
    return { label: "Needs closeout", needsAction: true, tone: "is-warning is-light" };
  }
  return { label: "Final", needsAction: false, tone: "is-success is-light" };
}

async function findDraftScheduleProblem(
  seasonId: string,
  loadError: unknown,
  canWriteSchedule: boolean
): Promise<DraftScheduleProblem | null> {
  if (!(loadError instanceof ApiClientError) || loadError.code !== "schedule_not_found") {
    return null;
  }
  // The server refuses the draft's validation without Schedule write, so nothing is asked: only a published one is
  // known to be missing.
  if (!canWriteSchedule) {
    return "missing";
  }
  try {
    const validation = await validateDraftSchedule(seasonId);
    if (validation.isValid) {
      return "ready";
    }
    if (validation.blockers.includes("schedule_membership_changed")) {
      return "roster_changed";
    }
    return validation.blockers.includes("schedule_exceeds_regular_season") ? "exceeds_regular_season" : null;
  } catch (caught) {
    // Draft validation answers schedule_not_found when the season has no draft at all.
    return caught instanceof ApiClientError && caught.code === "schedule_not_found" ? "missing" : null;
  }
}

async function loadOptionalPublishedPlayoffBracket(seasonId: string): Promise<PlayoffBracket | null> {
  try {
    return await loadPlayoffBracket(seasonId);
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "playoff_not_found") {
      return null;
    }
    throw caught;
  }
}

import {
  Archive,
  CalendarDays,
  CalendarPlus,
  FileText,
  LayoutDashboard,
  MoreHorizontal,
  Pencil,
  Settings,
  type LucideIcon
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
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
  editPublishedMatch,
  finishCatchUp,
  generateDraftSchedule,
  generatePlayoffBracket,
  loadAllCommissionerDraftSeasons,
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
import { addDays, formatMatchDate, formatMatchMoment, formatNearbyDate, formatWeekDates } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { playerName, slotPlayerName } from "../../app/playerName";
import { GENERATE_PLAYOFFS_AGAIN_STEP, playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { formatLifecyclePhase, formatPhase } from "../seasons/seasonSettings";
import { findCurrentWeek } from "../schedule/currentWeek";
import {
  buildScheduleWeeks,
  formatScheduleMatch,
  formatScheduleWeekLabel,
  type ScheduleWeek
} from "../schedule/ScheduleWeekTable";
import { todayDateString } from "../../app/sandboxClock";
import { ConfirmationDialog, focusOpenDialog } from "../../components/ConfirmationDialog";
import { DisabledReason } from "../../components/DisabledReason";
import { LoadError } from "../../components/LoadError";
import { SeasonEmblem } from "../../components/SeasonBand";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { ToastNotification } from "../../components/ToastNotification";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useIsPhone } from "../../components/useIsPhone";
import { useRefreshOnReturn } from "../../components/useRefreshOnReturn";
import { leaveWarningMessage, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { WeekPicker } from "../../components/WeekPicker";
import { CatchUpBanner } from "../seasons/CatchUpBanner";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { CreateSeasonForm } from "./CreateSeasonForm";
import { SeasonInvitePanel, useSeasonInvites } from "./SeasonInvitePanel";
import { ManageSeasonSection } from "./ManageSeasonSection";
import { SeasonRulesSection } from "./SeasonRulesSection";
import { SelectField } from "./SeasonSettingsFields";
import { canCreateSeason, canWriteSeasonSchedule } from "./seasonPermissions";
import { loadAllUpcomingSeasons, UpcomingSeasonsPage } from "./UpcomingSeasonsPage";

const CATCH_UP_NOTHING_MISSING =
  "Every past match has a result and every player has a Weekly Add for each past week.";

type CommissionerMessageQueue = "ask" | "disputes";
// Why the published schedule is missing, when the commissioner can fix it from the dashboard.
// "ready": a valid draft waits for the commissioner to publish it; loading the page never does (#586).
type DraftScheduleProblem = "missing" | "ready" | "roster_changed" | "exceeds_regular_season";

interface DisputedMatch {
  matchId: string;
  players: string;
  // "Week 2", or a playoff match's own label, "Quarterfinal 2".
  round: string;
  // "Yar disputed the result Worf entered" and its day; null until they load, and when they can't (AID-870).
  details: { when: string; who: string } | null;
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
  // Advanced when a page changes the seasons, so the rail counts them again.
  const [countsKey, setCountsKey] = useState(0);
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
  const [draftCount, setDraftCount] = useSidebarCount(loadAllCommissionerDraftSeasons, isCreateSeasonActive, countsKey);
  const [upcomingCount, setUpcomingCount] = useSidebarCount(loadAllUpcomingSeasons, isUpcomingSeasonsActive, countsKey);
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
    setCountsKey((key) => key + 1);
    if (isDashboardActiveRef.current) {
      void requestDashboard({ afterChange: true }).catch(() => undefined);
    } else {
      dropDashboard();
    }
  };
  // From Manage season or Upcoming Seasons, perhaps after Back or Forward. An answer, shown or kept, that focuses on the
  // canceled season goes at once, so nothing of it is offered or saved; any other stays, with any open edit (#724).
  const noteSeasonCanceled = (canceledSeasonId: string) => {
    if (lastDashboardRef.current?.season?.id === canceledSeasonId) {
      setCountsKey((key) => key + 1);
      dropDashboard();
    } else {
      noteSeasonsChange();
    }
  };

  return (
    <section className="section psl-page-section psl-portal-page psl-commissioner-page">
      <div className="psl-portal-workspace">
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
                shortLabel="Manage"
                to={`${sidebarSeasonPath}/manage`}
              />
              <SidebarItem
                icon={FileText}
                isActive={activeSection === "rules"}
                isSub
                label="Season rules"
                shortLabel="Rules"
                to={`${sidebarSeasonPath}/rules`}
              />
            </div>
          ) : null}
          <div aria-labelledby="commissioner-sidebar-seasons" className="psl-commissioner-sidebar-group" role="group">
            <p className="psl-commissioner-sidebar-heading" id="commissioner-sidebar-seasons">
              Seasons
            </p>
            <SidebarItem
              count={draftCount ? countLabel(draftCount, "draft") : null}
              icon={CalendarPlus}
              isActive={isCreateSeasonActive}
              label="Create a Season"
              shortLabel="Create"
              to="/commissioner/create-season"
            />
            <SidebarItem
              count={upcomingCount ? String(upcomingCount) : null}
              icon={CalendarDays}
              isActive={isUpcomingSeasonsActive}
              label="Upcoming Seasons"
              shortLabel="Upcoming"
              to="/commissioner/upcoming-seasons"
            />
            <button aria-pressed="false" className="psl-rail-item psl-commissioner-sidebar-item" disabled type="button">
              <Archive aria-hidden="true" size={16} />
              <span>Completed Seasons</span>{" "}
              <span className="psl-commissioner-sidebar-soon">Not built yet</span>
            </button>
          </div>
        </nav>

        <div className="psl-commissioner-content">
          {isUpcomingSeasonsActive ? (
            <UpcomingSeasonsPage
              onCount={setUpcomingCount}
              onSeasonCanceled={noteSeasonCanceled}
              onSeasonsChange={noteSeasonsChange}
            />
          ) : isCreateSeasonActive ? (
            <CreateSeasonForm onDraftCount={setDraftCount} onSeasonsChange={noteSeasonsChange} />
          ) : rulesSeasonId ? (
            <SeasonRulesSection key={rulesSeasonId} onSeasonLoaded={setOpenedSeason} seasonId={rulesSeasonId} />
          ) : manageSeasonId ? (
            <ManageSeasonSection
              key={manageSeasonId}
              onSeasonCanceled={noteSeasonCanceled}
              onSeasonLoaded={setOpenedSeason}
              onSeasonsChange={noteSeasonsChange}
              seasonId={manageSeasonId}
            />
          ) : (
            <CommissionerDashboard
              lastDashboard={dashboard}
              loadKey={dashboardLoadKey}
              onForget={dropDashboard}
              requestDashboard={requestDashboard}
              requests={requests}
              schedulePublish={schedulePublish}
              setDashboard={setDashboard}
              upcomingCount={upcomingCount}
            />
          )}
        </div>
      </div>
    </section>
  );
}

// How many seasons a rail item leads to (#722). The page that loads the same list reports its own number; elsewhere the
// rail asks, and shows none until it answers or when it can't.
function useSidebarCount(load: () => Promise<unknown[]>, isOwnPage: boolean, changeKey: number) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (isOwnPage) {
      return undefined;
    }
    let isMounted = true;
    void load().then(
      (seasons) => {
        if (isMounted) {
          setCount(seasons.length);
        }
      },
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [changeKey, isOwnPage, load]);
  return [count, setCount] as const;
}

function SidebarItem({
  count = null,
  icon: Icon,
  isActive,
  isSub = false,
  label,
  shortLabel = null,
  to
}: {
  count?: string | null;
  icon: LucideIcon;
  isActive: boolean;
  // One of a season's own pages, under its name.
  isSub?: boolean;
  label: string;
  // On its phone chip.
  shortLabel?: string | null;
  to: string;
}) {
  const navigate = useNavigate();
  return (
    <button
      aria-current={isActive ? "page" : undefined}
      aria-pressed={isActive}
      className={`psl-rail-item psl-commissioner-sidebar-item${isSub ? " is-sub" : ""}${isActive ? " is-active" : ""}`}
      onClick={() => navigate(to)}
      type="button"
    >
      <Icon aria-hidden="true" size={16} />
      <span>
        <ShortOnPhones short={shortLabel}>{label}</ShortOnPhones>
      </span>{" "}
      {count ? <small>{count}</small> : null}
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
  requestDashboard,
  requests,
  schedulePublish,
  setDashboard,
  upcomingCount
}: {
  lastDashboard: CommissionerDashboardResponse | null;
  loadKey: number;
  // Drops the answer and loads it again.
  onForget: () => void;
  requestDashboard: RequestDashboard;
  requests: DashboardRequests;
  schedulePublish: SchedulePublishState;
  setDashboard: Dispatch<SetStateAction<CommissionerDashboardResponse | null>>;
  // null until the rail knows it.
  upcomingCount: number | null;
}) {
  const dashboardRef = useRef<HTMLElement>(null);
  // Set when another page's step ended here, such as Cancel season on Manage season.
  const arrivedFromStep = useRef(Boolean((useLocation().state as { successMessage?: string } | null)?.successMessage));
  const [notice, setNotice] = useState<string | null>(null);
  // Each visit loads it again. Until then the last answer only names the sidebar's season: nothing of it loads or shows.
  const [askedKey, setAskedKey] = useState<number | null>(null);

  useEffect(() => {
    // How it ends shows through requests, which the portal keeps.
    void requestDashboard({ isOwnLoad: true }).catch(() => undefined);
    setAskedKey(loadKey);
  }, [loadKey, requestDashboard]);

  // The button pressed there is gone, so the focus moves to the page's section.
  useEffect(() => {
    if (arrivedFromStep.current) {
      dashboardRef.current?.focus();
    }
  }, []);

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

  // Beside every state, so a step's message stays while the dashboard loads again and when that fails.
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
        className="psl-commissioner-dashboard"
        ref={dashboardRef}
        role="status"
        tabIndex={-1}
      >
        <div className="box psl-season-panel">
          <p className="psl-commissioner-state">Loading Commissioner dashboard…</p>
        </div>
      </section>
    );
  }

  // No answer since this visit asked: the load failed.
  if (!lastDashboard || requests.answered < requests.ownLoad) {
    return withNotice(
      <section
        aria-label="Commissioner Dashboard"
        className="psl-commissioner-dashboard"
        ref={dashboardRef}
        tabIndex={-1}
      >
        <div className="box psl-season-panel">
          <LoadError message="The Commissioner dashboard couldn't be loaded." onRetry={reloadDashboard} />
        </div>
      </section>
    );
  }

  const focusedSeason = lastDashboard.focus === "none" ? null : lastDashboard.season;
  const isStale = requests.failed > requests.answered;
  return withNotice(
    <section
      aria-label="Commissioner Dashboard"
      className="psl-commissioner-dashboard"
      ref={dashboardRef}
      tabIndex={-1}
    >
      {isStale ? <LoadError message="The Commissioner dashboard couldn't be loaded." onRetry={refreshDashboard} /> : null}
      <DashboardContent
        dashboard={lastDashboard}
        dashboardRef={dashboardRef}
        focusedSeason={focusedSeason}
        isStale={isStale}
        requestDashboard={requestDashboard}
        schedulePublish={schedulePublish}
        setDashboard={setDashboard}
        setNotice={setNotice}
        upcomingCount={upcomingCount}
      />
    </section>
  );
}

function DashboardContent({
  dashboard,
  dashboardRef,
  focusedSeason,
  isStale,
  requestDashboard,
  schedulePublish,
  setDashboard,
  setNotice,
  upcomingCount
}: {
  dashboard: CommissionerDashboardResponse;
  dashboardRef: RefObject<HTMLElement | null>;
  focusedSeason: SeasonDetail | null;
  // A refresh failed: the answer is out of date, so nothing it alone offers shows (#724).
  isStale: boolean;
  // Keeps the content in place.
  requestDashboard: RequestDashboard;
  schedulePublish: SchedulePublishState;
  setDashboard: Dispatch<SetStateAction<CommissionerDashboardResponse | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  upcomingCount: number | null;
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
  // The season the Finish catch-up dialog is open for: the focus or one from the list (#628).
  const [catchUpSeasonId, setCatchUpSeasonId] = useState<string | null>(null);
  // Counts dialog opens and closes, so a late status answer for an earlier one is dropped.
  const catchUpRequestRef = useRef(0);
  const [catchUpStatus, setCatchUpStatus] = useState<SeasonCatchUpStatus | null>(null);
  const [catchUpStatusError, setCatchUpStatusError] = useState<string | null>(null);
  const [isFinishingCatchUp, setIsFinishingCatchUp] = useState(false);
  const [canInviteUsers, setCanInviteUsers] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  const standingsRef = useRef<HTMLElement>(null);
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

  // The league date playoff prep reads, again on return so a tab left open past midnight moves on (#679).
  const [today, setToday] = useState(todayDateString);
  // The loads a return to the tab started in place (#943), each taken out by its own load.
  const quietLoadsRef = useRef(new Set<"playoff" | "schedule" | "standings">());
  // Counts the match edits opened and the schedule changes saved here: a return's schedule read sent before one is
  // older than the schedule shown, and is dropped (#943).
  const scheduleChangesRef = useRef(0);
  // On return the schedule, standings and bracket load again too, so a dispute or result entered since shows (#943).
  // An open match edit stays as it is, with nothing loaded under it.
  useRefreshOnReturn(() => {
    setToday(todayDateString());
    if (editingMatchId !== null) {
      return;
    }
    // What has loaded stays until its new answer is in, and when that fails; one still loading or failed loads as
    // at the start.
    const quietLoads = quietLoadsRef.current;
    quietLoads.clear();
    if (schedule !== null) {
      quietLoads.add("schedule");
    }
    if (standings !== null) {
      quietLoads.add("standings");
    }
    if (!isPlayoffLoading && playoffError === null) {
      quietLoads.add("playoff");
    }
    setScheduleReloadKey((key) => key + 1);
    setStandingsReloadKey((key) => key + 1);
    setPlayoffReloadKey((key) => key + 1);
  });

  const isCurrentSeason = dashboard.focus === "current";
  const currentSeasonId = isCurrentSeason && focusedSeason ? focusedSeason.id : "";
  // Every schedule change and the draft's validation as the server allows them (#728).
  const canWriteSchedule = focusedSeason !== null && canWriteSeasonSchedule(focusedSeason, session);
  const isUpcomingSeason = dashboard.focus === "upcoming";
  const isSeasonOver = dashboard.focus === "latest_completed";
  // A finished season still opens its playoff page (#724); one that hasn't started has none.
  const playoffSeasonId = isSeasonOver && focusedSeason ? focusedSeason.id : currentSeasonId;
  const seasonsNeedingAction = isStale ? [] : dashboard.seasonsNeedingAction;
  const invites = useSeasonInvites(canInviteUsers ? focusedSeason : null, setNotice, setActionError);
  const { rememberRoster } = invites;

  useEffect(() => {
    let isMounted = true;
    // A reload on return keeps the schedule shown and the week it is on (#943).
    const isQuiet = quietLoadsRef.current.delete("schedule");
    if (!isQuiet) {
      setSchedule(null);
      setCanInviteUsers(false);
      setScheduleError(null);
      setDraftProblem(null);
      setEditingMatchId(null);
      setEditForm(emptyMatchEditForm());
    }

    if (!currentSeasonId) {
      setIsScheduleLoading(false);
      return () => {
        isMounted = false;
      };
    }

    if (!isQuiet) {
      setIsScheduleLoading(true);
    }
    const changes = scheduleChangesRef.current;
    void loadSeasonSchedule(currentSeasonId, "published")
      .then((response) => {
        if (isMounted && (!isQuiet || changes === scheduleChangesRef.current)) {
          setSchedule(response);
          if (!isQuiet) {
            const weeks = buildScheduleWeeks(response);
            const currentWeek = findCurrentWeek(weeks, todayDateString());
            setSchedulePageIndex(currentWeek ? weeks.indexOf(currentWeek) : 0);
          }
        }
      })
      .catch(async (caught) => {
        if (isQuiet) {
          return;
        }
        // Publishing the regular schedule closes invites, so only ask about them before that.
        if (caught instanceof ApiClientError && caught.code === "schedule_not_found") {
          void loadSeasonParticipants(currentSeasonId)
            .then((participants) => {
              if (isMounted) {
                rememberRoster(participants);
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
          setScheduleError(safeSeasonError(caught, "The schedule couldn't be loaded."));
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
  }, [canWriteSchedule, currentSeasonId, rememberRoster, scheduleReloadKey]);

  useEffect(() => {
    let isMounted = true;
    // A reload on return keeps the standings shown (#943).
    const isQuiet = quietLoadsRef.current.delete("standings");
    if (!isQuiet) {
      setStandings(null);
      setStandingsError(null);
    }

    if (currentSeasonId) {
      void loadSeasonStandings(currentSeasonId)
        .then((response) => {
          if (isMounted) {
            setStandings(response);
          }
        })
        .catch((caught) => {
          if (isMounted && !isQuiet) {
            setStandingsError(safeSeasonError(caught, "The standings couldn't be loaded."));
          }
        });
    }

    return () => {
      isMounted = false;
    };
  }, [currentSeasonId, standingsReloadKey]);

  useEffect(() => {
    let isMounted = true;
    // A reload on return keeps the bracket shown, and the disputes worked out from it (#943).
    const isQuiet = quietLoadsRef.current.delete("playoff");
    if (!isQuiet) {
      setPlayoffBracket(null);
      setPlayoffError(null);
    }

    if (!playoffSeasonId) {
      setIsPlayoffLoading(false);
      return () => {
        isMounted = false;
      };
    }

    if (!isQuiet) {
      setIsPlayoffLoading(true);
    }
    void loadOptionalPublishedPlayoffBracket(playoffSeasonId)
      .then((response) => {
        if (isMounted) {
          setPlayoffBracket(response);
        }
      })
      .catch((caught) => {
        if (isMounted && !isQuiet) {
          setPlayoffError(safeSeasonError(caught, "The playoff status couldn't be loaded."));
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

  const scheduleWeeks = useMemo(() => buildScheduleWeeks(schedule), [schedule]);
  // With no schedule loaded, the schedule's error is its load's, not a match edit's.
  const scheduleLoadError = schedule === null ? scheduleError : null;
  const disputesError = scheduleLoadError ?? playoffError;

  // null while unknown. A season that hasn't started has none; a finished one's schedule isn't loaded here.
  function findDisputedMatches(): Omit<DisputedMatch, "details">[] | null {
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

  const disputedMatches = findDisputedMatches();
  // A return's reload bumps the schedule's key with the others, so who disputed reads again with it (#943).
  const disputeResults = useMatchResults(
    focusedSeason?.id ?? "",
    (disputedMatches ?? []).map((match) => match.matchId),
    scheduleReloadKey
  );
  const disputes: DisputedMatch[] | null =
    disputedMatches?.map((match) => ({ ...match, details: disputeDetails(disputeResults[match.matchId]) })) ?? null;

  function disputeDetails(result: MatchResult | undefined): DisputedMatch["details"] {
    // A dispute from before results were confirmed (#498) holds two entries and no dispute, so it has no details.
    const entry = result?.submissions.find((submission) => submission.kind === "entry");
    const dispute = result?.submissions.find((submission) => submission.kind === "dispute");
    return entry && dispute
      ? {
          when: formatMatchMoment(dispute.submittedAt, "day"),
          who: `${scheduledPlayerName(dispute.userId)} disputed the result ${scheduledPlayerName(entry.userId)} entered`
        }
      : null;
  }

  function retryDisputes() {
    if (scheduleLoadError) {
      setScheduleReloadKey((key) => key + 1);
    }
    if (playoffError) {
      setPlayoffReloadKey((key) => key + 1);
    }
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
        setCatchUpStatusError(safeSeasonError(caught, "What catch-up is missing couldn't be loaded."));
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
      scheduleChangesRef.current += 1;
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
      scheduleChangesRef.current += 1;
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
      scheduleChangesRef.current += 1;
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

  const otherSeasons = (
    <DashboardSeasonsNeedingAction
      onFinishCatchUp={(seasonId) => void requestFinishCatchUp(seasonId)}
      seasons={seasonsNeedingAction}
    />
  );

  if (!focusedSeason) {
    return (
      <>
        <div className="box psl-season-panel">
          <div className="psl-season-panel-head">
            <h2 className="psl-season-panel-title">Dashboard</h2>
            <p className="psl-season-panel-note">No active season</p>
            <div className="psl-season-panel-action psl-commissioner-head-actions">
              {canCreateSeason(session) ? (
                <button className="button is-small" onClick={() => navigate("/commissioner/create-season")} type="button">
                  Create a Season
                </button>
              ) : null}
              <button className="button is-small" onClick={() => navigate("/commissioner/upcoming-seasons")} type="button">
                {upcomingCount ? `Upcoming Seasons · ${upcomingCount}` : "Upcoming Seasons"}
              </button>
            </div>
          </div>
          {otherSeasons}
        </div>
        {finishCatchUpDialog}
      </>
    );
  }

  const activeSeason = focusedSeason;
  const openMatch = (matchId: string) =>
    navigate(`/seasons/${encodeURIComponent(activeSeason.id)}/matches/${encodeURIComponent(matchId)}?from=commissioner`);
  const openPlayoff = (playoffId: string) =>
    navigate(`/seasons/${encodeURIComponent(activeSeason.id)}/playoffs/${encodeURIComponent(playoffId)}`);
  const weekLabel = formatScheduleWeekLabel(dashboard.currentWeekLabel ?? "Schedule pending");
  const messageCenter = (
    <DashboardMessageCenter
      disputes={disputes}
      error={disputesError}
      isSeasonOver={isSeasonOver}
      onOpenMatch={openMatch}
      onRetry={retryDisputes}
    />
  );

  return (
    <>
      {confirmElements}
      {actionError ? (
        <p className="notification is-danger is-light" role="alert">
          {actionError}
        </p>
      ) : null}
      {activeSeason.inCatchUp && !isStale ? (
        <CatchUpBanner>
          <button className="button is-small" onClick={() => void requestFinishCatchUp(activeSeason.id)} type="button">
            Finish catch-up
          </button>
        </CatchUpBanner>
      ) : null}
      <DashboardSeasonBand
        isSeasonOver={isSeasonOver}
        onOpenPlayoff={playoffBracket ? () => openPlayoff(playoffBracket.id) : null}
        season={activeSeason}
        today={today}
        weekLabel={schedule && /^Week \d/.test(weekLabel) ? `${weekLabel} of ${schedule.rounds.length}` : weekLabel}
      />
      {isCurrentSeason ? (
        <DashboardNeeds
          bracket={playoffBracket}
          disputes={disputes}
          members={dashboard.members}
          onOpenMatch={openMatch}
          onOpenPlayoff={openPlayoff}
          onSeeStandings={() => standingsRef.current?.focus()}
          schedule={schedule}
          scheduleNote={
            disputesError
              ? "Unknown: the schedule or the bracket didn't load."
              : draftProblem
                ? "Counts start once a schedule is published."
                : "Loading…"
          }
          season={activeSeason}
          today={today}
        />
      ) : null}
      {seasonsNeedingAction.length > 0 ? <div className="box psl-season-panel">{otherSeasons}</div> : null}
      {isCurrentSeason ? (
        <div className="psl-commissioner-main">
          <div className="psl-commissioner-column">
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
              onMainTableChange={setMainTableMatch}
              onManage={() => navigate(`/commissioner/seasons/${encodeURIComponent(activeSeason.id)}/manage`)}
              onOpenMatch={openMatch}
              onPageChange={setSchedulePageIndex}
              onPublish={publishSchedule}
              onRegenerate={() => generateSchedule(true)}
              onRetry={() => setScheduleReloadKey((key) => key + 1)}
              onSave={saveEditedMatch}
              onUpdateEditField={updateEditField}
              pageIndex={schedulePageIndex}
              schedule={schedule}
              today={today}
              weeks={scheduleWeeks}
            />
            {canInviteUsers ? (
              <SeasonInvitePanel className="box psl-season-panel" invites={invites} season={activeSeason} />
            ) : null}
            <DashboardPlayoffPrepSection
              bracket={playoffBracket}
              isBracketUnknown={playoffError !== null}
              isGenerating={isGeneratingPlayoffBracket}
              isLoadingBracket={isPlayoffLoading}
              isScheduleLoading={isScheduleLoading}
              members={dashboard.members}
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
              today={today}
            />
          </div>
          <div className="psl-commissioner-column">
            <DashboardStandingsSection
              error={standingsError}
              members={dashboard.members}
              onRetry={() => setStandingsReloadKey((key) => key + 1)}
              schedule={schedule}
              seasonId={activeSeason.id}
              sectionRef={standingsRef}
              standings={standings}
              today={today}
            />
            {messageCenter}
          </div>
        </div>
      ) : (
        messageCenter
      )}
      {finishCatchUpDialog}
      {/* Last, so Back or a link opens it over any dialog still open (#361). */}
      {leaveWarning}
    </>
  );
}

// Each match's result, loaded while the match is listed and again each time reloadKey moves, as a reset result keeps
// its match (#943); only the newest read lands. One that can't load is left out.
function useMatchResults(seasonId: string, matchIds: string[], reloadKey: number): Record<string, MatchResult> {
  const [results, setResults] = useState<Record<string, MatchResult>>({});
  const idList = matchIds.join(",");
  useEffect(() => {
    let isMounted = true;
    for (const matchId of idList ? idList.split(",") : []) {
      void loadMatchResultState(seasonId, matchId).then(
        ({ result }) => {
          if (isMounted && result) {
            setResults((current) => ({ ...current, [matchId]: result }));
          }
        },
        () => undefined
      );
    }
    return () => {
      isMounted = false;
    };
  }, [idList, reloadKey, seasonId]);
  return results;
}

// The mockup's .link: a gold text button with its arrow.
function RowLink({ children, label, onClick }: { children: ReactNode; label?: string; onClick: () => void }) {
  return (
    <button aria-label={label} className="psl-match-link" onClick={onClick} type="button">
      {children} <span aria-hidden="true">›</span>
    </button>
  );
}

// The season in one row: what it is, where it stands, its dates and its routine actions (#722).
function DashboardSeasonBand({
  isSeasonOver,
  onOpenPlayoff,
  season,
  today,
  weekLabel
}: {
  isSeasonOver: boolean;
  // null without a playoff page to open from here.
  onOpenPlayoff: (() => void) | null;
  season: SeasonDetail;
  today: string;
  weekLabel: string;
}) {
  const navigate = useNavigate();
  const isPhone = useIsPhone();
  const menuRef = useRef<HTMLDetailsElement>(null);
  const seasonPath = `/seasons/${encodeURIComponent(season.id)}`;
  const status = formatLifecyclePhase(season.status);
  const facts = isSeasonOver
    ? [
        status,
        season.playoffEndDate && season.playoffEndDate < today
          ? `Playoffs ended ${formatNearbyDate(season.playoffEndDate, today)}`
          : null
      ]
        .filter(Boolean)
        .join(" · ")
    : `${formatPhase(season.lifecyclePhase)} · ${weekLabel}`;
  const range = (start: string | null, end: string | null) =>
    start || end
      ? [start, end].map((date) => (date ? formatNearbyDate(date, today) : "Not set")).join(" – ")
      : "Not set";
  const button = (label: string, to: string, shortLabel = label) => (
    <button
      aria-label={label}
      className={`button${isPhone ? "" : " is-small"}`}
      onClick={() => navigate(to)}
      type="button"
    >
      {isPhone ? shortLabel : label}
    </button>
  );
  const manage = button("Manage season", `/commissioner${seasonPath}/manage`, "Manage");

  return (
    <section aria-labelledby="commissioner-dashboard-heading" className="box psl-season-panel">
      <div className={`psl-season-band psl-commissioner-band${isSeasonOver ? " is-over" : ""}`}>
        <SeasonEmblem name={season.name} setCode={season.selectedSet?.code} />
        <div className="psl-season-band-title">
          <h2 className="psl-season-band-name" id="commissioner-dashboard-heading">
            {season.name}
          </h2>
          <p className="psl-season-band-facts">
            {isPhone && !isSeasonOver ? `${weekLabel} · ${status}` : facts}
          </p>
        </div>
        <span
          className={`psl-season-stage${isSeasonOver ? " is-finished" : season.status === "scheduled" ? " is-upcoming" : ""}`}
        >
          {status}
        </span>
        {isSeasonOver ? null : (
          <>
            <dl className="psl-commissioner-band-dates">
              <dt>Season</dt>
              <dd>{range(season.seasonStartDate, season.seasonEndDate)}</dd>
              <dt>Playoffs</dt>
              <dd>{range(season.playoffStartDate, season.playoffEndDate)}</dd>
            </dl>
            <div className="psl-season-band-actions">
              {button("Open season", seasonPath)}
              {isPhone ? (
                <>
                  {manage}
                  <details
                    className="psl-active-deck-menu"
                    // Escape closes the menu, and focus goes back to ⋯.
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && menuRef.current?.open) {
                        menuRef.current.open = false;
                        menuRef.current.querySelector("summary")?.focus();
                      }
                    }}
                    ref={menuRef}
                  >
                    <summary aria-label="More season actions" className="button psl-button-icon">
                      <MoreHorizontal aria-hidden="true" size={16} />
                    </summary>
                    <div className="psl-active-deck-menu-list">
                      <button
                        className="psl-active-deck-menu-item"
                        onClick={() => navigate(`/commissioner${seasonPath}/rules`)}
                        type="button"
                      >
                        <Pencil aria-hidden="true" size={15} />
                        <span>Edit rules</span>
                      </button>
                    </div>
                  </details>
                </>
              ) : (
                <>
                  {button("Edit rules", `/commissioner${seasonPath}/rules`)}
                  {manage}
                </>
              )}
            </div>
          </>
        )}
      </div>
      {isSeasonOver ? (
        <div className="psl-commissioner-state is-actions">
          {button("Open season", seasonPath)}
          {onOpenPlayoff ? (
            <button className={`button${isPhone ? "" : " is-small"}`} onClick={onOpenPlayoff} type="button">
              Open playoff page
            </button>
          ) : null}
          {manage}
        </div>
      ) : null}
    </section>
  );
}

// One of the four cards that say what needs the commissioner (#722). On phones only its name, number and match link show.
function NeedCard({
  children,
  label,
  link,
  shortLabel = null,
  tone,
  value
}: {
  children: ReactNode;
  label: string;
  link?: ReactNode;
  shortLabel?: string | null;
  tone?: "hot" | "ok" | "wait";
  value: ReactNode;
}) {
  const headingId = useId();
  return (
    <article aria-labelledby={headingId} className={`psl-commissioner-need${tone ? ` is-${tone}` : ""}`}>
      <h3 className="psl-season-kicker" id={headingId}>
        <ShortOnPhones short={shortLabel}>{label}</ShortOnPhones>
      </h3>
      <b>{value}</b>
      <p>{children}</p>
      {link}
    </article>
  );
}

function DashboardNeeds({
  bracket,
  disputes,
  members,
  onOpenMatch,
  onOpenPlayoff,
  onSeeStandings,
  schedule,
  scheduleNote,
  season,
  today
}: {
  bracket: PlayoffBracket | null;
  // null while unknown, so an unknown count never reads as 0.
  disputes: DisputedMatch[] | null;
  members: CommissionerDashboardResponse["members"];
  onOpenMatch: (matchId: string) => void;
  onOpenPlayoff: (playoffId: string) => void;
  onSeeStandings: () => void;
  schedule: SeasonSchedule | null;
  // Why there is no schedule to count from.
  scheduleNote: string;
  season: SeasonDetail;
  today: string;
}) {
  const overdue = schedule ? overdueMatches(schedule, today) : null;
  const firstOverdue = overdue?.[0];
  const firstDispute = disputes?.[0];
  const missingPools = members.filter((member) => member.totalCardPoolCount === 0).map((member) => playerName(member.user));
  const lastRound = lastScheduleRound(schedule);
  const isPrepOpen = Boolean(lastRound && (!lastRound.roundStartDate || lastRound.roundStartDate <= today));
  const andMore = (count: number) => (count > 1 ? ` and ${count - 1} more` : "");
  const openMatchLink = (matchId: string, players: string) => (
    <RowLink label={`Open match ${players}`} onClick={() => onOpenMatch(matchId)}>
      <ShortOnPhones short="Open">Open match</ShortOnPhones>
    </RowLink>
  );
  // The panel's sentence without its opening: "9 players: play-in 8 vs 9, then an 8-player bracket."
  const format = playoffFormatSummary(playoffPlayerCount(season)).replace(/^.* With /, "");

  return (
    <div className="psl-commissioner-needs">
      <NeedCard
        label="Overdue matches"
        link={firstOverdue ? openMatchLink(firstOverdue.id, formatScheduleMatch(firstOverdue)) : null}
        shortLabel="Overdue"
        tone={overdue ? (firstOverdue ? "hot" : "ok") : undefined}
        value={overdue ? overdue.length : "–"}
      >
        {firstOverdue
          ? `${formatScheduleWeekLabel(firstOverdue.roundLabel)}: ${formatScheduleMatch(firstOverdue)}${andMore(overdue.length)}`
          : overdue
            ? "Every match from a closed week has a result. Weeks still to come don't count."
            : scheduleNote}
      </NeedCard>
      <NeedCard
        label="Disputes"
        link={firstDispute ? openMatchLink(firstDispute.matchId, firstDispute.players) : null}
        tone={disputes ? (firstDispute ? "hot" : "ok") : undefined}
        value={disputes ? disputes.length : "–"}
      >
        {firstDispute
          ? `${firstDispute.round}: ${firstDispute.details?.who ?? `${firstDispute.players} is disputed`}${andMore(disputes.length)}`
          : disputes
            ? "No disputed matches."
            : scheduleNote}
      </NeedCard>
      <NeedCard
        label="Card pools"
        link={
          <span className="psl-commissioner-need-desktop">
            <RowLink onClick={onSeeStandings}>See standings</RowLink>
          </span>
        }
        tone={missingPools.length > 0 ? "wait" : members.length > 0 ? "ok" : undefined}
        value={members.length > 0 ? `${members.length - missingPools.length} of ${members.length}` : "–"}
      >
        {members.length === 0
          ? "No players yet"
          : missingPools.length === 0
            ? "Every player has submitted a card pool"
            : `${new Intl.ListFormat("en-GB").format(
                missingPools.length > 3
                  ? [...missingPools.slice(0, 2), `${missingPools.length - 2} more`]
                  : missingPools
              )} ${missingPools.length === 1 ? "hasn't" : "haven't"} submitted a card pool`}
      </NeedCard>
      <NeedCard
        label="Playoffs"
        link={bracket ? <RowLink onClick={() => onOpenPlayoff(bracket.id)}>Open playoffs</RowLink> : null}
        value={lastRound ? formatScheduleWeekLabel(lastRound.label) : "–"}
      >
        {bracket
          ? `The bracket is made. ${format}`
          : isPrepOpen
            ? `Prep is open. ${format}`
            : lastRound?.roundStartDate
              ? `Prep opens ${formatNearbyDate(lastRound.roundStartDate, today)}. ${format}`
              : format}
      </NeedCard>
    </div>
  );
}

// The disputed matches of the schedule and the bracket, each with Open match (#723).
function DashboardMessageCenter({
  disputes,
  error,
  isSeasonOver,
  onOpenMatch,
  onRetry
}: {
  // null while unknown, so an unknown count never reads as 0.
  disputes: DisputedMatch[] | null;
  error: string | null;
  isSeasonOver: boolean;
  onOpenMatch: (matchId: string) => void;
  onRetry: () => void;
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
      {queue === "ask" ? (
        <p className="psl-season-empty">Ask a commissioner isn&apos;t built yet.</p>
      ) : error ? (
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
            {disputes.map(({ details, matchId, players, round }) => (
              <li className="psl-commissioner-row" key={matchId}>
                <span className="psl-season-status is-bad">Disputed</span>
                <div>
                  <b>{`${round} · ${players}`}</b>
                  {details ? <small>{`${details.who} · ${details.when}`}</small> : null}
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
            ))}
          </ul>
          <div className="psl-season-panel-foot">
            Resolve it on the match page: Resolve with a player&apos;s submission, Save corrected result, Record forfeit
            or Reset result.
          </div>
        </>
      )}
    </section>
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
    <section aria-labelledby="seasons-needing-action-heading">
      <h3 className="psl-commissioner-subhead" id="seasons-needing-action-heading">
        Other seasons that need you
      </h3>
      <ul className="psl-commissioner-rows">
        {seasons.map((season) => {
          const managePath = `/commissioner/seasons/${encodeURIComponent(season.id)}/manage`;
          return (
            <li className="psl-commissioner-row" key={season.id}>
              <div>
                <Link to={managePath}>{season.name}</Link>
                <small>{season.action === "archive" ? "Ready to archive" : "In catch-up"}</small>
              </div>
              <RowLink label={`Manage season ${season.name}`} onClick={() => navigate(managePath)}>
                Manage season
              </RowLink>
              {season.action === "archive" ? (
                // The Manage page archives it, after its own confirm; this only takes the focus to its Archive button.
                <button
                  aria-label={`Archive ${season.name}`}
                  className="button is-small"
                  onClick={() => navigate(managePath, { state: { focusArchive: true } })}
                  type="button"
                >
                  Archive
                </button>
              ) : (
                // The Manage page has no Finish catch-up, so the list offers it here.
                <button
                  aria-label={`Finish catch-up for ${season.name}`}
                  className="button is-small"
                  onClick={() => onFinishCatchUp(season.id)}
                  type="button"
                >
                  Finish catch-up
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function DashboardStandingsSection({
  error,
  members,
  onRetry,
  schedule,
  seasonId,
  sectionRef,
  standings,
  today
}: {
  error: string | null;
  members: CommissionerDashboardResponse["members"];
  onRetry: () => void;
  // Counts the games lost, which the standings don't carry.
  schedule: SeasonSchedule | null;
  seasonId: string;
  // Takes the focus from the Card pools card.
  sectionRef: RefObject<HTMLElement | null>;
  // null until they load.
  standings: StandingRow[] | null;
  today: string;
}) {
  const poolCounts = new Map(members.map((member) => [member.user.id, member.totalCardPoolCount]));
  const gamesLost = countGamesLost(schedule);
  const startedWeek = buildScheduleWeeks(schedule)
    .filter((week) => week.roundStartDate !== null && week.roundStartDate <= today)
    .at(-1);

  return (
    <section
      aria-label="Current season standings"
      className="box psl-season-panel"
      ref={sectionRef}
      tabIndex={-1}
    >
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title">Standings</h3>
        {startedWeek ? <p className="psl-season-panel-note">{`After Week ${startedWeek.roundNumber}`}</p> : null}
        <Link className="psl-match-link psl-season-panel-action" to={`/seasons/${encodeURIComponent(seasonId)}`}>
          Season page <span aria-hidden="true">›</span>
        </Link>
      </div>

      {error ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : standings === null ? (
        <p className="psl-commissioner-state" role="status">
          Loading standings…
        </p>
      ) : standings.length === 0 ? (
        <p className="psl-season-empty">No standings yet.</p>
      ) : (
        // The outer box holds still while the table scrolls, so its fade stays on the right edge (#730).
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table className="table is-fullwidth psl-season-table is-tight">
              <thead>
                <tr>
                  <th className="psl-season-rank-cell" scope="col">
                    #
                  </th>
                  <th className="psl-season-player-cell" scope="col">
                    Player
                  </th>
                  {["Record", "Points", "Games"].map((label) => (
                    <th className="psl-season-number-cell" key={label} scope="col">
                      {label}
                    </th>
                  ))}
                  <th scope="col">Card pool</th>
                </tr>
              </thead>
              <tbody>
                {standings.map((row, index) => {
                  const poolCount = poolCounts.get(row.member.id);
                  const needsPool = poolCount === 0;
                  return (
                    <tr
                      className={needsPool ? "is-flagged" : undefined}
                      key={row.member.id}
                      title={needsPool ? "Card pool compliance needs follow-up" : undefined}
                    >
                      <td className={`psl-season-rank-cell${index === 0 ? " is-leader" : ""}`}>{row.rank}</td>
                      <th className="psl-season-player-cell" scope="row">
                        {playerName(row.member)}
                      </th>
                      <td className="psl-season-number-cell">{row.matchRecord.replaceAll("-", "–")}</td>
                      <td className="psl-season-number-cell is-key">{row.totalPoints}</td>
                      <td className="psl-season-number-cell">
                        {schedule ? `${row.gameWins}–${gamesLost.get(row.member.id) ?? 0}` : row.gameWins}
                      </td>
                      <td>
                        {poolCount === undefined ? (
                          "–"
                        ) : (
                          <span className={`psl-season-status is-row ${needsPool ? "is-bad" : "is-done"}`}>
                            {needsPool ? "Needs card pool" : `${poolCount} ✓`}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

// The published schedule is missing: what the commissioner can do about it from here (#586, #728).
function DraftScheduleState({
  canWriteSchedule,
  isGenerating,
  onGenerate,
  onManage,
  onPublish,
  onRegenerate,
  problem
}: {
  canWriteSchedule: boolean;
  isGenerating: boolean;
  onGenerate: () => void;
  onManage: () => void;
  onPublish: () => void;
  onRegenerate: () => void;
  problem: DraftScheduleProblem;
}) {
  const state = {
    exceeds_regular_season: {
      detail: "Move the regular season end date or reduce the roster, then regenerate.",
      text: "The schedule's last week starts after the regular season ends."
    },
    // Without Schedule write a draft may exist unseen, so this says only that nothing is published (#728).
    missing: canWriteSchedule
      ? { detail: "Generating also publishes it and closes invites.", text: "This season has no schedule yet." }
      : { detail: null, text: "No schedule has been published yet." },
    ready: {
      detail: canWriteSchedule ? "Publishing cancels pending invites; no one else can join." : null,
      text: "The draft schedule is ready to publish."
    },
    roster_changed: {
      detail: null,
      text: "The player list changed after this draft was made, so it can't be published."
    }
  }[problem];
  return (
    <div className="psl-commissioner-state" role="status">
      <p>
        {state.text}
        {state.detail ? <small>{state.detail}</small> : null}
      </p>
      {!canWriteSchedule ? null : problem === "missing" ? (
        <button className="button is-primary is-small" disabled={isGenerating} onClick={onGenerate} type="button">
          Generate schedule
        </button>
      ) : problem === "ready" ? (
        <button className="button is-primary is-small" disabled={isGenerating} onClick={onPublish} type="button">
          Publish schedule
        </button>
      ) : (
        <>
          {problem === "exceeds_regular_season" ? (
            <button className="button is-small" onClick={onManage} type="button">
              Manage season
            </button>
          ) : null}
          <button
            className="button is-danger is-outlined is-small"
            disabled={isGenerating}
            onClick={onRegenerate}
            type="button"
          >
            Regenerate schedule
          </button>
        </>
      )}
    </div>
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
  onMainTableChange,
  onManage,
  onOpenMatch,
  onPageChange,
  onPublish,
  onRegenerate,
  onRetry,
  onSave,
  onUpdateEditField,
  pageIndex,
  schedule,
  today,
  weeks
}: {
  // Generate, Publish, Regenerate, the main table switch and Edit match show only to users the server lets use them (#728).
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
  onMainTableChange: (match: ScheduleMatch, isMainTable: boolean) => void;
  onManage: () => void;
  onOpenMatch: (matchId: string) => void;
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
  today: string;
  weeks: ScheduleWeek[];
}) {
  const isPhone = useIsPhone();
  const editableRounds = schedule
    ? schedule.rounds
        .filter((round) => inCatchUp || !round.roundStartDate || round.roundStartDate > today)
        .sort((first, second) => first.roundNumber - second.roundNumber)
    : [];
  const visibleWeek = weeks.at(Math.min(Math.max(pageIndex, 0), weeks.length - 1));
  const { doubleBooked, missingNames } = scheduleWeekWarnings(visibleWeek?.matches ?? [], schedule?.participants ?? []);
  const hasWarnings = doubleBooked.size > 0 || missingNames.length > 0;
  // The roster or a fixture can include someone the member list hides, such as an opted-out commissioner.
  const playerOptions = [
    ...new Map([
      ...members.map((member): [string, string] => [member.user.id, playerName(member.user)]),
      ...(schedule?.participants ?? []).map((player): [string, string] => [player.id, playerName(player)]),
      ...(schedule?.matches ?? [])
        .flatMap((match) => [match.playerOne, match.playerTwo])
        .flatMap((player): [string, string][] => (player ? [[player.id, playerName(player)]] : []))
    ])
  ].map(([value, label]) => ({ label, value }));

  const editor = (
    <form
      className="psl-commissioner-fields"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <SelectField
        label="Match week"
        onChange={(value) => onUpdateEditField("roundNumber", value)}
        options={editableRounds.map((round) => ({
          label: formatScheduleWeekLabel(round.label),
          value: String(round.roundNumber)
        }))}
        value={editForm.roundNumber}
      />
      <SelectField
        label="Player one"
        onChange={(value) => onUpdateEditField("playerOneUserId", value)}
        options={playerOptions}
        value={editForm.playerOneUserId}
      />
      <SelectField
        label="Player two"
        onChange={(value) => onUpdateEditField("playerTwoUserId", value)}
        options={playerOptions}
        value={editForm.playerTwoUserId}
      />
      {error ? (
        <p className="help is-danger is-span-2" role="alert">
          {error}
        </p>
      ) : null}
      <div className="psl-commissioner-fields-actions">
        <button className="button is-ghost" disabled={isSaving} onClick={onCancelEdit} type="button">
          Cancel edit
        </button>
        <button className="button is-primary is-small" disabled={isSaving} type="submit">
          {isSaving ? "Saving" : "Save match"}
        </button>
      </div>
    </form>
  );

  // One match's cells, laid out as a table row or, on phones, as a card.
  function matchParts(match: ScheduleMatch) {
    const label = formatScheduleMatch(match);
    const closeout = dashboardMatchCloseout(match);
    return {
      actions: match.isBye ? null : (
        <>
          <RowLink label={`Open match ${label}`} onClick={() => onOpenMatch(match.id)}>
            {isPhone ? "Open" : "Open match"}
          </RowLink>
          {canWriteSchedule && isEditableDashboardMatch(match, today, inCatchUp) ? (
            <RowLink label={`Edit match ${label}`} onClick={() => onEdit(match)}>
              {isPhone ? "Edit" : "Edit match"}
            </RowLink>
          ) : null}
        </>
      ),
      closeout: <span className={`psl-season-status is-row ${closeout.tone}`}>{closeout.label}</span>,
      date: formatMatchDay(match),
      isEditing: editingMatchId === match.id,
      label,
      players: (
        <>
          <ScheduleMatchPlayers match={match} />
          {[match.playerOne, match.playerTwo].map((player) =>
            player && doubleBooked.has(player.id) ? (
              <span className="psl-season-status is-row is-wait" key={player.id}>
                {`${playerName(player)} double-booked`}
              </span>
            ) : null
          )}
        </>
      )
    };
  }

  function matchTableRows(match: ScheduleMatch) {
    const { actions, closeout, date, isEditing, label, players } = matchParts(match);
    return (
      <Fragment key={match.id}>
        <tr className={match.isBye ? "is-bye" : undefined}>
          <td>
            {match.isBye ? (
              "—"
            ) : canWriteSchedule ? (
              <input
                aria-label={`Main table ${label}`}
                checked={Boolean(match.isMainTable)}
                className="psl-commissioner-switch"
                disabled={isSaving}
                onChange={(event) => onMainTableChange(match, event.target.checked)}
                role="switch"
                type="checkbox"
              />
            ) : // Read-only for users who can't change it (#728).
            match.isMainTable ? (
              "Main table"
            ) : null}
          </td>
          <th className="psl-season-player-cell" scope="row">
            {players}
          </th>
          <td>{match.isBye ? "—" : date}</td>
          <td>{closeout}</td>
          <td className="psl-commissioner-actions-cell">{actions}</td>
        </tr>
        {isEditing ? (
          <tr className="psl-commissioner-edit-row">
            <td colSpan={5}>{editor}</td>
          </tr>
        ) : null}
      </Fragment>
    );
  }

  function matchCard(match: ScheduleMatch, index: number) {
    const { actions, closeout, date, isEditing, label, players } = matchParts(match);
    const seatClass = `psl-season-seat${match.isMainTable ? " is-main" : ""}`;
    const seat = match.isBye ? "—" : match.isMainTable ? "MAIN" : <b>{index + 1}</b>;
    return (
      <li key={match.id}>
        <div className={`psl-season-match-row${match.isBye ? " is-bye" : ""}`}>
          {canWriteSchedule && !match.isBye ? (
            <button
              aria-checked={Boolean(match.isMainTable)}
              aria-label={`Main table ${label}`}
              className={seatClass}
              disabled={isSaving}
              onClick={() => onMainTableChange(match, !match.isMainTable)}
              role="switch"
              type="button"
            >
              {seat}
            </button>
          ) : (
            <span className={seatClass}>{seat}</span>
          )}
          <div className="psl-season-match-players">
            <div className="psl-commissioner-match-line">{players}</div>
            {match.isBye ? null : <span className="psl-season-match-when">{date}</span>}
          </div>
          {match.isBye ? null : (
            <div className="psl-season-match-result">
              {closeout}
              {actions}
            </div>
          )}
        </div>
        {isEditing ? editor : null}
      </li>
    );
  }

  return (
    <section aria-label="Current season schedule" className="box psl-season-panel">
      <div className={`psl-season-panel-head${visibleWeek ? " psl-commissioner-schedule-head" : ""}`}>
        <h3 className="psl-season-panel-title">Schedule</h3>
        {schedule ? (
          <p className="psl-season-panel-note">{`Published · ${countLabel(schedule.rounds.length, "week")}`}</p>
        ) : null}
        {visibleWeek ? (
          <WeekPicker
            isCounted
            isDisabled={isSaving}
            onChange={(weekId) => onPageChange(weeks.findIndex((week) => week.id === weekId))}
            weekId={visibleWeek.id}
            weeks={weeks.map(({ id, roundNumber, roundStartDate }) => ({
              dates: formatWeekDates(roundStartDate),
              id,
              label: `Week ${roundNumber}`
            }))}
          />
        ) : null}
      </div>
      {/* With a schedule the error is a match edit's, which its form shows. */}
      {error && !schedule ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : !schedule && !draftProblem ? (
        <p className="psl-commissioner-state" role="status">
          Loading schedule…
        </p>
      ) : null}
      {!isLoading && draftProblem ? (
        <DraftScheduleState
          canWriteSchedule={canWriteSchedule}
          isGenerating={isGenerating}
          onGenerate={onGenerate}
          onManage={onManage}
          onPublish={onPublish}
          onRegenerate={onRegenerate}
          problem={draftProblem}
        />
      ) : null}
      {!isLoading && schedule && !visibleWeek ? <p className="psl-season-empty">No weeks scheduled.</p> : null}
      {!visibleWeek ? null : visibleWeek.matches.length === 0 ? (
        <p className="psl-season-empty">No matches this week.</p>
      ) : isPhone ? (
        <ul className="psl-season-match-list">{visibleWeek.matches.map(matchCard)}</ul>
      ) : (
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table className="table is-fullwidth psl-season-table">
              <thead>
                <tr>
                  <th scope="col">Main table</th>
                  <th className="psl-season-player-cell" scope="col">
                    Match
                  </th>
                  <th scope="col">Date</th>
                  <th scope="col">Closeout</th>
                  <th scope="col">
                    <span className="is-sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>{visibleWeek.matches.map(matchTableRows)}</tbody>
            </table>
          </div>
        </div>
      )}
      {visibleWeek ? (
        // The mockup's phone list ends with its last match, unless the week has a problem to name.
        <div className={`psl-season-panel-foot psl-commissioner-foot${hasWarnings ? " has-warnings" : ""}`}>
          <span>
            {`Missing this week: ${missingNames.join(", ") || "none"} · ${
              doubleBooked.size > 0 ? `Double-booked: ${[...doubleBooked.values()].join(", ")}` : "No one double-booked"
            }`}
          </span>
          {canWriteSchedule ? (
            <span>
              {inCatchUp ? "In catch-up, Edit match shows on every week" : "Edit match shows on weeks that haven't started"}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// Both players with the winner's name bold, or who has the bye.
function ScheduleMatchPlayers({ match }: { match: ScheduleMatch }) {
  if (match.isBye) {
    return formatScheduleMatch(match);
  }
  const winnerId = match.resultSummary?.status === "confirmed" ? match.resultSummary.winnerUserId : null;
  const name = (player: SchedulePlayer | null) =>
    player && player.id === winnerId ? <b>{playerName(player)}</b> : slotPlayerName(player);
  return (
    <span>
      {name(match.playerOne)} vs {name(match.playerTwo)}
    </span>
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
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const seedsId = useId();
  const reasonId = useId();
  const matches = schedule?.matches ?? [];
  const unresolvedMatches = matches.filter((match) => dashboardMatchCloseout(match).needsAction);
  const overdue = schedule ? overdueMatches(schedule, today) : [];
  const finalMatchCount = matches.length - unresolvedMatches.length;
  const submittedPoolCount = members.filter((member) => member.totalCardPoolCount > 0).length;
  const allScheduledMatchesClosed = schedule !== null && unresolvedMatches.length === 0;
  const lastRound = lastScheduleRound(schedule);
  // Why Generate is off, in text beside it (#722).
  const generateReason = isBracketUnknown
    ? "The playoff status couldn't be loaded. Try again in the Message center."
    : isLoadingBracket
      ? "Checking bracket…"
      : schedule === null
        ? "Generate needs the published schedule."
        : unresolvedMatches.length > 0
          ? unresolvedMatches.length === overdue.length
            ? `Generate needs a result for the ${countLabel(overdue.length, "match", "matches")} above.`
            : `Generate needs a result for every match: ${countLabel(unresolvedMatches.length, "match", "matches")} still open.`
          : standings.length === 0
            ? "Generate needs the standings."
            : null;

  // Every player makes the playoffs, seeded by the standings.
  const seeds =
    standings.length > 0 ? (
      <div className="psl-season-table-wrap" id={seedsId}>
        <div className="table-container">
          <table aria-label="Seed preview" className="table is-fullwidth psl-season-table is-tight">
            <thead>
              <tr>
                <th className="psl-season-rank-cell" scope="col">
                  Seed
                </th>
                <th className="psl-season-player-cell" scope="col">
                  Player
                </th>
                <th className="psl-season-number-cell" scope="col">
                  Record
                </th>
                <th className="psl-season-number-cell" scope="col">
                  Points
                </th>
                <th scope="col">Plays</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((row, index) => (
                <tr key={row.member.id}>
                  <td className={`psl-season-rank-cell${index === 0 ? " is-leader" : ""}`}>{index + 1}</td>
                  <th className="psl-season-player-cell" scope="row">
                    {playerName(row.member)}
                  </th>
                  <td className="psl-season-number-cell">{row.matchRecord.replaceAll("-", "–")}</td>
                  <td className="psl-season-number-cell is-key">{countLabel(row.totalPoints, "point")}</td>
                  <td className="psl-commissioner-muted">{firstPlayoffOpponent(index + 1, standings.length)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    ) : (
      <p className="psl-season-empty" id={seedsId}>
        Seed preview will appear after standings populate.
      </p>
    );

  // Before the last week starts there is nothing to prepare, unless a bracket exists or could be generated.
  if (!bracket && !allScheduledMatchesClosed && lastRound?.roundStartDate && today < lastRound.roundStartDate) {
    return (
      <section aria-label="Playoff closeout and prep" className="box psl-season-panel">
        <div className={`psl-commissioner-collapsed${isPreviewOpen ? " is-open" : ""}`}>
          <h3 className="psl-season-panel-title">Closeout &amp; playoff prep</h3>
          <p>
            {`Opens in ${formatScheduleWeekLabel(lastRound.label)} (${formatNearbyDate(lastRound.roundStartDate, today)}). Nothing to do yet.`}
          </p>
          <button
            aria-controls={isPreviewOpen ? seedsId : undefined}
            aria-expanded={isPreviewOpen}
            className="psl-match-link"
            onClick={() => setIsPreviewOpen((isOpen) => !isOpen)}
            type="button"
          >
            Preview seeds <span aria-hidden="true">{isPreviewOpen ? "▾" : "▸"}</span>
          </button>
        </div>
        {isPreviewOpen ? seeds : null}
      </section>
    );
  }

  return (
    <section aria-label="Playoff closeout and prep" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title">Closeout &amp; playoff prep</h3>
        {lastRound ? (
          <p className="psl-season-panel-note">
            {`${formatScheduleWeekLabel(lastRound.label)} · ${formatWeekDates(lastRound.roundStartDate)}`}
          </p>
        ) : null}
        {isLoadingBracket ? <span className="psl-season-status psl-season-panel-action">Checking bracket…</span> : null}
      </div>

      <dl className="psl-stat-strip">
        <div>
          <dt>Readiness</dt>
          {/* No all-clear until the published schedule has loaded. */}
          <dd className={overdue.length > 0 ? "is-warning" : undefined}>
            {schedule === null
              ? scheduleError
                ? "Schedule unavailable"
                : isScheduleLoading
                  ? "Loading schedule…"
                  : "Published schedule pending"
              : allScheduledMatchesClosed
                ? "Ready for approval review"
                : overdue.length > 0
                  ? `${countLabel(overdue.length, "match", "matches")} ${overdue.length === 1 ? "needs" : "need"} a result`
                  : "No overdue matches"}
          </dd>
        </div>
        <div>
          <dt>Schedule</dt>
          <dd>{schedule ? `${finalMatchCount} final / ${matches.length} total` : "Published schedule pending"}</dd>
        </div>
        <div>
          <dt>Card pools</dt>
          <dd>{`${submittedPoolCount} of ${members.length} submitted`}</dd>
        </div>
      </dl>

      <ul aria-label="Checklist" className="psl-commissioner-checks">
        <li className={schedule ? "is-done" : undefined}>
          <i aria-hidden="true">{schedule ? "✓" : "!"}</i>
          <span>{schedule ? "Published regular-season schedule loaded." : "Published schedule still missing."}</span>
        </li>
        {allScheduledMatchesClosed ? (
          <li className="is-done">
            <i aria-hidden="true">✓</i>
            <span>Every visible regular-season match is closed.</span>
          </li>
        ) : null}
        {overdue.map((match) => (
          <li key={match.id}>
            <i aria-hidden="true">!</i>
            <span>
              {`${formatScheduleWeekLabel(match.roundLabel)}: ${formatScheduleMatch(match)} ${
                match.resultSummary?.status === "dispute" ? "is disputed" : "has no result"
              }.`}
            </span>
            <RowLink label={`Open match ${formatScheduleMatch(match)}`} onClick={() => onOpenMatch(match.id)}>
              Open match
            </RowLink>
          </li>
        ))}
        <li className="is-info">
          <i aria-hidden="true">i</i>
          <span>Card pools are for information. They don&apos;t block the bracket.</span>
        </li>
      </ul>

      {seeds}

      <div className="psl-season-panel-foot psl-commissioner-foot is-actions">
        {generateReason && (!bracket || bracket.status === "draft") ? (
          <DisabledReason id={reasonId} reason={generateReason} />
        ) : null}
        <span className="psl-commissioner-foot-actions">
          {bracket ? (
            <>
              <button className="button is-primary" onClick={() => onOpenPlayoff(bracket.id)} type="button">
                Open playoff page
              </button>
              {bracket.status === "draft" ? (
                <button
                  aria-describedby={generateReason ? reasonId : undefined}
                  className="button"
                  disabled={isGenerating || generateReason !== null}
                  onClick={() => onGenerate(true)}
                  type="button"
                >
                  {isGenerating ? "Generating" : "Generate again"}
                </button>
              ) : (
                <button className="button" onClick={() => onOpenRegularSeason(bracket.id)} type="button">
                  Regular Season
                </button>
              )}
            </>
          ) : (
            <button
              aria-describedby={generateReason ? reasonId : undefined}
              className="button is-primary"
              disabled={isGenerating || generateReason !== null}
              onClick={() => onGenerate(false)}
              type="button"
            >
              {isGenerating ? "Generating" : "Generate playoff bracket"}
            </button>
          )}
        </span>
      </div>
    </section>
  );
}

// Whom a seed meets first when the first `count` places are seeded: 1 vs the last in a bracket of an even number, after a
// play-in for the last two of an odd one. A place with no opponent in the first round has a bye.
function firstPlayoffOpponent(seed: number, count: number): string {
  if (count < 2) {
    return "–";
  }
  const hasPlayIn = count % 2 === 1;
  if (hasPlayIn && seed >= count - 1) {
    return `Play-in vs seed ${seed === count ? count - 1 : count}`;
  }
  const bracketSize = count - (count % 2);
  const opponent = 2 ** Math.ceil(Math.log2(bracketSize)) + 1 - seed;
  if (opponent > bracketSize) {
    return "Bye";
  }
  return hasPlayIn && opponent === bracketSize ? `Seed ${count - 1} or ${count}` : `Seed ${opponent}`;
}

function lastScheduleRound(schedule: SeasonSchedule | null) {
  return [...(schedule?.rounds ?? [])].sort((first, second) => first.roundNumber - second.roundNumber).at(-1);
}

// Overdue: the match's week (start date to six days later) has closed without a result (#679).
function overdueMatches(schedule: SeasonSchedule, today: string): ScheduleMatch[] {
  return schedule.matches.filter(
    (match) =>
      dashboardMatchCloseout(match).needsAction &&
      match.roundStartDate !== null &&
      addDays(match.roundStartDate, 6) < today
  );
}

// The games each player lost in confirmed results: their opponents' wins.
function countGamesLost(schedule: SeasonSchedule | null): Map<string, number> {
  const lost = new Map<string, number>();
  for (const { playerOne, playerTwo, resultSummary } of schedule?.matches ?? []) {
    if (resultSummary?.status === "confirmed" && playerOne && playerTwo) {
      lost.set(playerOne.id, (lost.get(playerOne.id) ?? 0) + (resultSummary.playerTwoGameWins ?? 0));
      lost.set(playerTwo.id, (lost.get(playerTwo.id) ?? 0) + (resultSummary.playerOneGameWins ?? 0));
    }
  }
  return lost;
}

// The day the players agreed on; the time is on the match page.
function formatMatchDay(match: ScheduleMatch): string {
  if (match.agreedMatchTimeAt) {
    return formatMatchMoment(match.agreedMatchTimeAt, "day");
  }
  return match.agreedMatchDate ? formatMatchDate(match.agreedMatchDate) : "Not set";
}

// A published-match edit can leave a player with two matches in a week, or with none.
function scheduleWeekWarnings(
  weekMatches: ScheduleMatch[],
  roster: SchedulePlayer[]
): { doubleBooked: Map<string, string>; missingNames: string[] } {
  const matchPlayers = weekMatches.flatMap((match) => [match.playerOne, match.playerTwo]).filter((player) => player !== null);
  const matchPlayerIds = matchPlayers.map((player) => player.id);
  // A bye counts as scheduled.
  const weekPlayerIds = new Set([...matchPlayerIds, ...weekMatches.map((match) => match.byePlayer?.id)]);
  return {
    // Each one's id and name.
    doubleBooked: new Map(
      matchPlayers
        .filter((player, index) => matchPlayerIds.indexOf(player.id) !== index)
        .map((player) => [player.id, playerName(player)])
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
          <button className="button is-ghost" disabled={isFinishing} onClick={onCancel} type="button">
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
      {error === null ? null : status === null ? (
        <LoadError message={error} onRetry={onRetryCheck} />
      ) : (
        <p className="help is-danger" role="alert">
          {error}
        </p>
      )}
      {status === null && error === null ? <p role="status">Checking what is missing…</p> : null}
      {nothingMissing ? <p>{CATCH_UP_NOTHING_MISSING}</p> : null}
      {status && status.missingResults.length > 0 ? (
        <>
          <p className="psl-commissioner-list-name">Past matches with no result:</p>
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
          <p className="psl-commissioner-list-name">Players missing a past week's Weekly Add:</p>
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
    return { label: "Bye", needsAction: false, tone: "" };
  }
  const result = match.resultSummary;
  const needsAction = match.status === "scheduled";
  if (result?.status === "dispute") {
    return { label: "Disputed", needsAction, tone: "is-bad" };
  }
  if (needsAction) {
    return { label: "Needs closeout", needsAction, tone: "is-wait" };
  }
  const score =
    result?.status === "confirmed" && result.playerOneGameWins !== null && result.playerTwoGameWins !== null
      ? ` · ${winnerFirstScore(result.winnerUserId, match.playerTwo?.id, result.playerOneGameWins, result.playerTwoGameWins)}`
      : "";
  return { label: `Final${score}`, needsAction, tone: "is-done" };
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

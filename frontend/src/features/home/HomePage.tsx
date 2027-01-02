import { Bell, Flag, Layers, Trophy, type LucideIcon } from "lucide-react";
import { useEffect, useId, useReducer, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadProfile, type ProfileCurrentSeason } from "../../api/profile";
import {
  listNotifications,
  loadMatchResult,
  loadPlayoffBracket,
  loadSeason,
  loadSeasonSchedule,
  type MatchResult,
  type PlayoffBracket,
  type PlayoffMatch,
  type ScheduleMatch,
  type SchedulePlayer,
  type SeasonNotification,
  type SeasonSchedule
} from "../../api/seasons";
import { currentOrUpcomingSeason, useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import {
  addDays,
  agreedMatchStart,
  formatMatchDate,
  formatNearbyDate
} from "../../app/formatTime";
import { scoreText } from "../../app/matchScore";
import { slotPlayerName } from "../../app/playerName";
import { appNow, todayDateString } from "../../app/sandboxClock";
import { canAccessAdminPortal, canAccessCommissionerPortal } from "../../auth/permissions";
import { LoadError } from "../../components/LoadError";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";
import { NotificationItem } from "../../components/NotificationItem";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { UnreadBadge, unreadBadgeCount } from "../../components/UnreadBadge";
import { useRefreshOnReturn } from "../../components/useRefreshOnReturn";
import { useTimerAt } from "../../components/useTimerAt";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { useWeeklyAdd } from "../decks/useWeeklyAdd";
import { matchStep } from "../results/matchStep";
import { findCurrentWeek } from "../schedule/currentWeek";

interface HomeTile {
  description: string;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string;
  // The name phones show in its place (frame 4).
  shortTitle?: string;
  title: string;
  unreadBadge?: string;
}

type SeasonLoad = { status: "loading" } | { status: "error" } | { status: "loaded"; season: ProfileCurrentSeason };
// The current season's phase, published schedule and published bracket (null when it has none), by its id.
type SeasonPlay = { bracket: PlayoffBracket | null; phase: string; schedule: SeasonSchedule | null; seasonId: string };
// null when the viewer has no current season.
type PlayLoad = "loading" | "error" | SeasonPlay | null;
type HomeWeek = { count: number; roundNumber: number; roundStartDate: string | null };
type SeasonStage = "Playoffs" | "Regular season" | "Season over";
// The viewer's match this week, or a line saying why there is none.
type YourMatch =
  | { kind: "match"; label: string; match: ScheduleMatch }
  | { kind: "note"; label: string | null; text: string; detail: string | null };
type UnreadLoad = { items: SeasonNotification[]; hasMore: boolean } | "error" | null;

export function HomePage() {
  const session = useAuthSession();
  const { syncMenuProfile } = useAuthSessionActions();
  const [seasonLoad, setSeasonLoad] = useState<SeasonLoad>({ status: "loading" });
  // Bumped by Try again (#744), on each return to the tab and after each Weekly Add save (#943), so the profile and
  // notifications load again, in that one order: only the newest answer lands. Only Try again shows a loading state;
  // the others keep the page as it is until their answers are in.
  const [loadKey, setLoadKey] = useState(0);
  const [play, setPlay] = useState<PlayLoad>("loading");
  const [notifications, setNotifications] = useState<UnreadLoad>(null);
  useRefreshOnReturn(() => setLoadKey((key) => key + 1));

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;
    void loadProfile()
      .then(async (profile) => {
        if (!isMounted) {
          return;
        }
        const { currentSeason } = profile;
        setSeasonLoad({ status: "loaded", season: currentSeason });
        // A reload's season moves the top bar's Season link with Home's, as a Profile page save does (#943).
        if (loadKey > 0) {
          syncMenuProfile(profile);
        }
        const { seasonId } = currentSeason;
        if (currentSeason.state !== "current" || !seasonId) {
          setPlay(null);
          return;
        }
        // Your match and the band read this week from the schedule, not the profile's next opponent (#708), and
        // the playoffs from the season's phase and its published bracket, as the match page does.
        const loaded = await Promise.all([
          orNotFound(loadSeasonSchedule(seasonId), "schedule_not_found"),
          loadSeason(seasonId),
          orNotFound(loadPlayoffBracket(seasonId), "playoff_not_found")
        ]).then(
          ([schedule, season, bracket]): PlayLoad => ({ bracket, phase: season.lifecyclePhase, schedule, seasonId }),
          (): PlayLoad => "error"
        );
        if (isMounted) {
          setPlay(loaded);
        }
      })
      .catch(() => {
        if (isMounted) {
          // A failed reload on return keeps the season shown, and an open Weekly Add with its picks (#943).
          setSeasonLoad((shown) => (shown.status === "loaded" ? shown : { status: "error" }));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session.status, loadKey, syncMenuProfile]);

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;
    void listNotifications({ status: "unread" })
      .then(({ items, pagination }) => {
        if (isMounted) {
          setNotifications({ items, hasMore: pagination.hasMore });
        }
      })
      .catch(() => {
        if (isMounted) {
          setNotifications("error");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session.status, loadKey]);

  const season = seasonLoad.status === "loaded" ? seasonLoad.season : null;
  // Only a player in the season has a record; an admin viewing a season they aren't in has none ("Admin access.").
  const playingSeasonId =
    season?.state === "current" && season.currentRecord !== null ? (season.seasonId ?? undefined) : undefined;
  // The season workspace's Weekly Add: the same open rules, window and in-page fallback (#742). One open in the page
  // stays on its season until it closes, though a reload moved Home to another (#943): its week and unsaved picks
  // stay, and never save under the other season.
  const [weeklyAddSeasonId, setWeeklyAddSeasonId] = useState(playingSeasonId);
  const weeklyAdd = useWeeklyAdd(weeklyAddSeasonId, season?.seasonName ?? null);
  if (weeklyAddSeasonId !== playingSeasonId && !weeklyAdd.isOpen) {
    setWeeklyAddSeasonId(playingSeasonId);
  }
  const leaveWarning = useUnsavedChangesWarning(weeklyAdd.isDirty, "this Weekly Add");
  const { poolReloadKey } = weeklyAdd;

  // A Weekly Add saved here or in its window changes the packs left: Home loads again in place, in the same order as
  // a return's reload, so an older answer never brings back the count from before the save (#943).
  useEffect(() => {
    if (poolReloadKey > 0) {
      setLoadKey((key) => key + 1);
    }
  }, [poolReloadKey]);

  if (session.status !== "authenticated") {
    return null;
  }

  const userId = session.user.id;
  // Play loaded for another season than the one shown, as after a reload moved Home on, waits for its own (#943).
  const shownPlay: PlayLoad =
    play !== null && typeof play === "object" && play.seasonId !== season?.seasonId ? "loading" : play;
  const seasonPlay = shownPlay !== null && typeof shownPlay === "object" ? shownPlay : null;
  const stage = seasonPlay ? seasonStage(seasonPlay) : null;
  const week = seasonPlay?.schedule && stage === "Regular season" ? currentWeek(seasonPlay.schedule) : null;
  const yourMatch = seasonPlay && stage ? findYourMatch(seasonPlay, stage, userId, week) : null;
  const unread = notifications !== null && notifications !== "error" ? notifications : null;
  const unreadBadge = unread === null ? "" : unreadBadgeCount(unread.items, unread.hasMore);
  const canUseCommissionerPortal = canAccessCommissionerPortal(session.user);
  const canUseAdminPortal = canAccessAdminPortal(session.user);
  const tiles: HomeTile[] = [
    {
      description: "Your stats, decks, notifications and settings.",
      manaIcon: "ms-w",
      manaClass: "mana-white",
      path: "/profile",
      title: "Profile",
      unreadBadge
    },
    {
      description: "Your card pool and decks.",
      manaIcon: "ms-r",
      manaClass: "mana-red",
      path: "/vault",
      shortTitle: "Vault",
      title: "Vault / Deck Builder"
    }
  ];

  if (canUseCommissionerPortal) {
    tiles.push({
      description: "Seasons, schedules, rules and rulings.",
      manaIcon: "ms-c",
      manaClass: "mana-commander",
      path: "/commissioner",
      title: "Commissioner"
    });
  }

  if (canUseAdminPortal) {
    tiles.push({
      description: "Users, roles, settings and sync.",
      manaIcon: "ms-planeswalker",
      manaClass: "mana-planeswalker",
      path: "/admin",
      title: "Admin"
    });
  }

  return (
    // Not psl-page-section: its muted paragraph color would win over the band's and the cards' own colors.
    <section className="section psl-home-page">
      <header className="psl-home-hero">
        <img alt="PSL league symbol" className="psl-home-hero-logo" height="84" src="/psl-symbol.png" width="84" />
        <div>
          {/* Home's one h1, as the mockup's; the navbar's title is not a heading here (D-216, an exception to #684). */}
          <h1 className="psl-home-hero-name">Progressive Sealed League</h1>
          <p className="league-subtitle psl-home-hero-tagline">
            <ShortOnPhones short="Build your deck. Become a legend.">
              Build your deck. Battle each season. Become a legend.
            </ShortOnPhones>
          </p>
        </div>
      </header>

      {seasonLoad.status === "loading" ? (
        // Two bare placeholder lines, as the mockup's frame 3.
        <div className="psl-home-season" role="status">
          <span className="is-sr-only">Loading your season…</span>
          <span aria-hidden="true" className="psl-skeleton" />
          <span aria-hidden="true" className="psl-skeleton is-long" />
        </div>
      ) : seasonLoad.status === "error" ? (
        <LoadError
          message="We couldn't load your season."
          onRetry={() => {
            setSeasonLoad({ status: "loading" });
            setPlay("loading");
            setLoadKey((key) => key + 1);
          }}
        />
      ) : (
        <SeasonBand
          isPlaying={playingSeasonId !== undefined}
          playoffLabel={stage === "Playoffs" ? (yourMatch?.label ?? null) : null}
          season={seasonLoad.season}
          stage={stage}
          week={week}
        />
      )}

      {season && playingSeasonId ? (
        <YourWeek
          loadKey={loadKey}
          notifications={unread?.items ?? (notifications === "error" ? "error" : null)}
          season={season}
          seasonId={playingSeasonId}
          unreadBadge={unreadBadge}
          userId={userId}
          weeklyAddButton={weeklyAdd.renderButton(
            "psl-home-week-go",
            <>
              Open Weekly Add<span aria-hidden="true"> ›</span>
            </>
          )}
          yourMatch={shownPlay === "loading" || shownPlay === "error" ? shownPlay : yourMatch}
        />
      ) : null}

      <nav aria-label="League destinations" className="psl-home-destinations">
        <h2 className="psl-home-section-label">Go to</h2>
        <div className="psl-home-tiles">
          {tiles.map((tile) => (
            <Link className={`psl-home-tile ${tile.manaClass}`} key={tile.title} to={tile.path}>
              <MagicSymbol className={`psl-home-tile-symbol ${tile.manaClass}`} symbolClass={tile.manaIcon} />
              <span className="psl-home-tile-heading">
                <span className="psl-home-tile-title">
                  <ShortOnPhones short={tile.shortTitle ?? null}>{tile.title}</ShortOnPhones>
                </span>
                <UnreadBadge count={tile.unreadBadge ?? ""} />
              </span>
              <span className="psl-home-tile-copy">{tile.description}</span>
            </Link>
          ))}
        </div>
      </nav>
      {weeklyAdd.dialogs}
      {leaveWarning}
    </section>
  );
}

function SeasonBand({
  isPlaying,
  playoffLabel,
  season,
  stage,
  week
}: {
  isPlaying: boolean;
  playoffLabel: string | null;
  season: ProfileCurrentSeason;
  stage: SeasonStage | null;
  week: HomeWeek | null;
}) {
  const titleId = useId();
  // The top bar's helper, so the band and the Season link open the same season (#470).
  const link = currentOrUpcomingSeason(season);
  const linkState = { seasonName: season.seasonName };

  if (season.state !== "current" && season.state !== "upcoming") {
    return (
      <section aria-labelledby={titleId} className="psl-home-season">
        <div className="psl-home-band psl-home-band-none">
          <span aria-hidden="true" className="psl-home-band-emblem">
            PSL
          </span>
          <div className="psl-home-band-copy">
            <p className="psl-home-band-eyebrow">Seasons</p>
            <h2 className="psl-home-band-title" id={titleId}>
              You&apos;re not in a season right now
            </h2>
            <p className="psl-home-band-detail">
              When a commissioner invites you, the invite shows in your notifications.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const isUpcoming = season.state === "upcoming";
  // A player who joined only the next season while another runs follows it (#743): frame 3 names the running one, and
  // shows the facts only for the Upcoming season (#791, D-228).
  const runningSeasonName = isUpcoming ? season.runningSeasonName : null;
  const eyebrow = !isUpcoming ? "Current season" : runningSeasonName ? "Your next season" : "Upcoming season";
  // Only the regular season has a current week; the playoffs name the viewer's playoff match instead.
  const isRegularSeason = stage === "Regular season";
  const weekLabel = week && isRegularSeason ? `Week ${week.roundNumber} of ${week.count}` : null;
  const weekDates =
    week?.roundStartDate && isRegularSeason
      ? `${formatMatchDate(week.roundStartDate)} – ${formatMatchDate(addDays(week.roundStartDate, 6))}`
      : null;
  const detail = isUpcoming
    ? [
        season.startDate ? `Starts ${formatNearbyDate(season.startDate, todayDateString())}` : null,
        runningSeasonName ? `${runningSeasonName} is running now` : null
      ]
        .filter(Boolean)
        .join(" · ")
    : isPlaying
      ? [stage, playoffLabel, weekLabel, weekDates].filter(Boolean).join(" · ")
      : [isRegularSeason ? weekLabel : stage, "You're not playing; you can view it as an admin"].filter(Boolean).join(" · ");

  return (
    <section aria-labelledby={titleId} className="psl-home-season">
      <div className={`psl-home-band${isUpcoming ? " psl-home-band-upcoming" : ""}`}>
        <span aria-hidden="true" className="psl-home-band-emblem">
          {season.allowedSet?.code.toUpperCase() ?? "PSL"}
        </span>
        <div className="psl-home-band-copy">
          <p className="psl-home-band-eyebrow">{eyebrow}</p>
          <h2 className="psl-home-band-title" id={titleId}>
            {season.seasonName ?? (isUpcoming ? "Upcoming season" : "Current season")}
          </h2>
          {detail ? (
            <p className="psl-home-band-detail">
              {/* Phones show a player's week alone (frame 4). */}
              <ShortOnPhones short={isPlaying ? weekLabel : null}>{detail}</ShortOnPhones>
            </p>
          ) : null}
        </div>
        {/* The profile can still give a record once the playoff window is over; that season isn't Active. */}
        {isPlaying && stage !== "Season over" ? <span className="psl-home-band-chip">Active</span> : null}
        {link ? (
          <Link
            className="button is-primary is-medium psl-home-band-action"
            state={linkState}
            to={`/seasons/${link.seasonId}`}
          >
            {/* One flex item, so the arrow sits a plain space after the words, not the button's gap away (#791). */}
            <span>
              {isUpcoming ? "View season" : "Continue season"}
              <span aria-hidden="true"> ›</span>
            </span>
          </Link>
        ) : null}
      </div>
      {isUpcoming && !runningSeasonName ? (
        <dl className="psl-home-season-facts">
          <div>
            <dt>Set</dt>
            <dd>{season.allowedSetDisplay ?? season.allowedSet?.name ?? "Not set"}</dd>
          </div>
          <div>
            <dt>Deck size</dt>
            <dd>{season.deckSize ?? "Not set"}</dd>
          </div>
          <div>
            <dt>Player limit</dt>
            <dd>{season.participantLimit ?? "Not set"}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

function YourWeek({
  loadKey,
  notifications,
  season,
  seasonId,
  unreadBadge,
  userId,
  weeklyAddButton,
  yourMatch
}: {
  // Home's reload count, so Your match reads its result again with each reload.
  loadKey: number;
  notifications: SeasonNotification[] | "error" | null;
  season: ProfileCurrentSeason;
  seasonId: string;
  unreadBadge: string;
  userId: string;
  weeklyAddButton: ReactNode;
  yourMatch: YourMatch | "loading" | "error" | null;
}) {
  const headingId = useId();
  const linkState = { seasonName: season.seasonName };
  const [rank, field] = season.currentStanding?.split(" of ") ?? [];
  const score = season.currentRecord ? scoreText(season.currentRecord) : null;
  const record = [score, season.currentWinRate ? `${season.currentWinRate} win rate` : null]
    .filter(Boolean)
    .join(" · ");
  // The profile's Packs Remaining, "3 packs (42 cards) left of 16": the packs, as the mockup shows them.
  const packs = season.packsRemaining?.split(" (")[0] ?? null;

  return (
    <section aria-labelledby={headingId} className="psl-home-week-section">
      <h2 className="psl-home-section-label" id={headingId}>
        Your week
      </h2>
      <div className="psl-home-week">
        {yourMatch !== null && typeof yourMatch === "object" && yourMatch.kind === "match" ? (
          <MatchCard
            label={yourMatch.label}
            loadKey={loadKey}
            match={yourMatch.match}
            seasonId={seasonId}
            userId={userId}
          />
        ) : (
          <WeekCard className="psl-home-week-card-wide" icon={Flag} title="Your match">
            {yourMatch === "loading" || yourMatch === "error" || yourMatch === null ? (
              <p className="psl-home-week-sub">{yourMatch === "loading" ? "Loading…" : "Not available"}</p>
            ) : (
              <>
                <p className="psl-home-week-big">{yourMatch.text}</p>
                {yourMatch.detail ? <p className="psl-home-week-sub">{yourMatch.detail}</p> : null}
              </>
            )}
          </WeekCard>
        )}
        {/* Phones show Standing and Weekly Add compact, without their links (frame 4, D-216). */}
        <WeekCard className="psl-home-week-card-compact" icon={Trophy} title="Standing">
          <p className="psl-home-week-big">
            {rank ? (
              <>
                {rank} <small className="psl-text-long">{`of ${field}`}</small>
              </>
            ) : (
              "Not ranked yet"
            )}
          </p>
          {record ? (
            <p className="psl-home-week-sub">
              <ShortOnPhones short={score !== record ? score : null}>{record}</ShortOnPhones>
            </p>
          ) : null}
          <Link className="psl-home-week-go" state={linkState} to={`/seasons/${seasonId}`}>
            League table<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
        <WeekCard className="psl-home-week-card-compact" icon={Layers} title="Weekly Add">
          <p className="psl-home-week-big">
            {packs ? <ShortOnPhones short={packs}>{`${packs} left`}</ShortOnPhones> : "Not available"}
          </p>
          <p className="psl-home-week-sub">
            <ShortOnPhones short={packs ? "left" : null}>For this season</ShortOnPhones>
          </p>
          <div className="psl-home-week-weekly-add">{weeklyAddButton}</div>
        </WeekCard>
        <WeekCard
          badge={<UnreadBadge count={unreadBadge} />}
          className="psl-home-week-card-wide"
          icon={Bell}
          title="Notifications"
        >
          {notifications === null ? null : notifications === "error" ? (
            <p className="psl-home-week-sub">Not available</p>
          ) : notifications.length === 0 ? (
            <p className="psl-home-week-sub">No unread notifications.</p>
          ) : (
            <ul className="psl-home-notification-list">
              {notifications.slice(0, 3).map((notification) => (
                <li key={notification.id}>
                  {/* Short, as the mockup's "2h" and "Sat"; the full date and time in its title (AID-714). */}
                  <NotificationItem createdAt={notification.createdAt} now={appNow()} title={notification.title} />
                </li>
              ))}
            </ul>
          )}
          {/* Profile opens its Notifications tab for this link; plain /profile starts on the dashboard (#707). */}
          <Link className="psl-home-week-go" to="/profile?tab=notifications">
            All notifications<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
      </div>
    </section>
  );
}

function MatchCard({
  label,
  loadKey,
  match,
  seasonId,
  userId
}: {
  label: string;
  loadKey: number;
  match: ScheduleMatch;
  seasonId: string;
  userId: string;
}) {
  // Shows the card again when the match starts, so Enter the result shows without a reload, as on the match page.
  const [, showAgain] = useReducer((count: number) => count + 1, 0);
  const start = agreedMatchStart(match);
  useTimerAt(start?.getTime() ?? null, showAgain);
  const hasStarted = start !== null && start.getTime() <= appNow();

  // The schedule doesn't say who entered a result; the result the match page reads does (#741 frame 3). Each reload
  // reads it again, as an entry can be withdrawn and another made on the same match while Home is away (#943).
  const isEntered = match.resultSummary?.status === "entered";
  const [readResult, setReadResult] = useState<MatchResult | null>(null);
  useEffect(() => {
    if (!isEntered) {
      return;
    }
    let isCurrent = true;
    void loadMatchResult(seasonId, match.id).then(
      (result) => {
        // An answer for an earlier match, or one that lands after the card moved on, is dropped. No result (the
        // entry was withdrawn since the schedule loaded) keeps the neutral wording, as a failed read does (#740).
        if (isCurrent && (result === null || result.matchId === match.id)) {
          setReadResult(result);
        }
      },
      // The card says no more than the schedule does: never an earlier read's entry.
      () => {
        if (isCurrent) {
          setReadResult(null);
        }
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [isEntered, loadKey, match.id, seasonId]);
  const result = isEntered && readResult?.matchId === match.id ? readResult : null;

  const opponent = match.playerOne?.id === userId ? match.playerTwo : match.playerOne;
  const opponentName = slotPlayerName(opponent);
  const { isDue, status, step } = matchStep(match, result, userId, opponentName, hasStarted);

  return (
    <WeekCard
      className={`psl-home-week-card-wide${isDue ? " psl-home-week-card-hot" : ""}`}
      icon={Flag}
      title="Your match"
    >
      <p className="psl-home-week-big">
        <PlayerAvatar className="psl-home-week-avatar" name={opponentName} src={opponent?.avatarUrl ?? null} />
        <span>{`vs ${opponentName}`}</span>
      </p>
      <p className="psl-home-week-sub">
        {/* Phones show the chip alone (frame 4). */}
        <span className="psl-text-long">
          {label}
          <span aria-hidden="true"> · </span>
        </span>
        <span className="psl-home-week-chip">{status}</span>
      </p>
      <Link
        className="psl-home-week-go"
        to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.id)}`}
      >
        {step}
        <span aria-hidden="true"> ›</span>
      </Link>
    </WeekCard>
  );
}

function WeekCard({
  badge,
  children,
  className = "",
  icon: Icon,
  title
}: {
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  icon: LucideIcon;
  title: string;
}) {
  const headingId = useId();
  return (
    <article aria-labelledby={headingId} className={`psl-home-week-card ${className}`.trim()}>
      <div className="psl-home-week-key">
        <Icon aria-hidden="true" size={16} />
        <h3 id={headingId}>{title}</h3>
        {badge}
      </div>
      {children}
    </article>
  );
}

// The season's lifecycle phases after the regular season (_lifecycle_state, seasons/shared.py).
const PLAYOFF_PHASES = ["pre_playoffs", "playoffs"];
const ENDED_PHASES = ["archive_ready", "archive_overdue", "archived"];

// A published bracket, or the playoff phases, mean the playoffs. Past the playoff window with no published bracket,
// the season has no match left to show. Only in the regular season (or before it starts) is a regular week current.
function seasonStage(play: SeasonPlay): SeasonStage {
  if (play.bracket !== null || PLAYOFF_PHASES.includes(play.phase)) {
    return "Playoffs";
  }
  return ENDED_PHASES.includes(play.phase) ? "Season over" : "Regular season";
}

function findYourMatch(play: SeasonPlay, stage: SeasonStage, userId: string, week: HomeWeek | null): YourMatch {
  if (stage === "Season over") {
    return { detail: null, kind: "note", label: null, text: "No match to play" };
  }
  if (stage === "Playoffs") {
    if (play.bracket === null) {
      return { detail: null, kind: "note", label: null, text: "Waiting for the playoff bracket" };
    }
    // The viewer's earliest undecided bracket match; none once they are out, or never seeded.
    const next = play.bracket.matches
      .filter((match) => !match.winnerUserId && [match.playerOneUserId, match.playerTwoUserId].includes(userId))
      .sort((first, second) => first.roundNumber - second.roundNumber || first.matchNumber - second.matchNumber)[0];
    if (!next) {
      return { detail: null, kind: "note", label: null, text: "No playoff match" };
    }
    if (!next.matchId || !next.playerOneUserId || !next.playerTwoUserId) {
      return { detail: next.label, kind: "note", label: next.label, text: "Waiting for your opponent" };
    }
    return { kind: "match", label: next.label, match: scheduleMatchOf(next, next.matchId, play.schedule) };
  }

  const match =
    play.schedule && week
      ? play.schedule.matches.find(
          (candidate) =>
            candidate.roundNumber === week.roundNumber &&
            [candidate.playerOne?.id, candidate.playerTwo?.id, candidate.byePlayer?.id].includes(userId)
        )
      : undefined;
  if (!match || !week) {
    return { detail: null, kind: "note", label: null, text: "No match this week" };
  }
  if (match.isBye) {
    return { detail: `No match in Week ${week.roundNumber}`, kind: "note", label: null, text: "Bye this week" };
  }
  return { kind: "match", label: `Week ${week.roundNumber}`, match };
}

// A bracket match as a schedule match, its players named from the season's schedule roster.
function scheduleMatchOf(match: PlayoffMatch, matchId: string, schedule: SeasonSchedule | null): ScheduleMatch {
  const player = (id: string | null): SchedulePlayer | null =>
    id === null
      ? null
      : (schedule?.participants.find((participant) => participant.id === id) ?? {
          avatarUrl: null,
          displayName: null,
          id,
          username: "player"
        });
  return {
    agreedMatchDate: match.agreedMatchDate,
    agreedMatchTimeAt: match.agreedMatchTimeAt,
    agreedMatchTimeSetByUserId: match.agreedMatchTimeSetByUserId,
    byePlayer: null,
    id: matchId,
    isBye: false,
    playerOne: player(match.playerOneUserId),
    playerTwo: player(match.playerTwoUserId),
    resultSummary: match.resultStatus
      ? {
          displayText: "",
          playerOneGameWins: null,
          playerTwoGameWins: null,
          status: match.resultStatus,
          winnerUserId: match.winnerUserId
        }
      : null,
    roundLabel: match.label,
    roundNumber: match.roundNumber,
    roundStartDate: null,
    status: "scheduled"
  };
}

// An answer, or null when the server says it has none (this not-found code).
async function orNotFound<T>(load: Promise<T>, notFoundCode: string): Promise<T | null> {
  try {
    return await load;
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === notFoundCode) {
      return null;
    }
    throw caught;
  }
}

function currentWeek(schedule: SeasonSchedule): HomeWeek | null {
  const rounds = [...schedule.rounds].sort((first, second) => first.roundNumber - second.roundNumber);
  const round = findCurrentWeek(rounds, todayDateString());
  return round ? { count: rounds.length, roundNumber: round.roundNumber, roundStartDate: round.roundStartDate } : null;
}

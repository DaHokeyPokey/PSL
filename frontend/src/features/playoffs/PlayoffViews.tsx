import { Lock, Trophy } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  adjustDraftPlayoffSeeds,
  finalizePlayoffBracket,
  generatePlayoffBracket,
  loadPlayoffBracket,
  loadPlayoffBracketById,
  loadRegularSeasonSnapshotForPlayoff,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonStandings,
  type PlayoffBracket,
  type PlayoffMatch,
  publishPlayoffBracket,
  type RegularSeasonSnapshot,
  reopenPlayoffBracket,
  type SeasonDetail,
  type SeasonParticipant
} from "../../api/seasons";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatMatchMoment, formatShortDate, formatShortRange } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { todayDateString } from "../../app/sandboxClock";
import { BackLink } from "../../components/BackLink";
import { LoadError } from "../../components/LoadError";
import { SeasonBand, SeasonBandPlaceholder } from "../../components/SeasonBand";
import { CANNOT_UNDO, type ConfirmActionRequest, useConfirmAction } from "../../components/useConfirmAction";
import { useIsPhone } from "../../components/useIsPhone";
import { currentUnsavedChanges, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import {
  BracketGrid,
  BracketRounds,
  type BracketView,
  playerNames,
  type PlayoffPlayer,
  usePendingResults
} from "./PlayoffBracket";
import {
  NextMatchCard,
  PlacementsCard,
  PlayoffChampion,
  type RegularSeasonFinish,
  SeedsCard,
  sortedSeeds,
  ThisRoundCard,
  UnpublishedNotice,
  viewerMatch
} from "./PlayoffCards";
import {
  AfterPublishingPanel,
  ApprovePanel,
  PlayoffSteps,
  SeedOrderPanel,
  seedOrderFromBracket
} from "./PlayoffManagement";
import { PlayoffRegularSeason } from "./PlayoffRegularSeason";
import { currentRoundNumber, lastRoundNumber, PLAY_IN_STAGE, roundName } from "./playoffBracketLayout";
import { GENERATE_PLAYOFFS_AGAIN_STEP, playoffRoundName } from "./playoffFormat";

export type { PlayoffPlayer };

const LOAD_ERROR = "We couldn't load the playoffs.";

type PlayoffPageView = "bracket" | "regular-season";

interface LoadedPlayoffs {
  bracket: PlayoffBracket | null;
  participants: SeasonParticipant[];
  season: SeasonDetail;
}

// Both of a bracket's addresses show one page, so switching its tabs keeps the band and what it loaded (#746). Another
// bracket's address starts a new page: nothing the last one loaded, opened or still runs can act on this one's season.
// Only the success message stays, as generating again moves to the new bracket's address.
export function PlayoffPage({ view }: { view: PlayoffPageView }) {
  const { playoffId = "", seasonId = "" } = useParams();
  const { confirmElements: successMessage, showSuccess } = useConfirmAction();
  return (
    <>
      <BracketPage
        key={playoffPath(seasonId, playoffId)}
        onSuccess={showSuccess}
        playoffId={playoffId}
        seasonId={seasonId}
        view={view}
      />
      {successMessage}
    </>
  );
}

function BracketPage({
  onSuccess,
  playoffId,
  seasonId,
  view
}: {
  onSuccess: (message: string) => void;
  playoffId: string;
  seasonId: string;
  view: PlayoffPageView;
}) {
  const navigate = useNavigate();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const isPhone = useIsPhone();
  const [page, setPage] = useState<LoadedPlayoffs | null>(null);
  const [failure, setFailure] = useState<{ caught: unknown; season: SeasonDetail | null } | null>(null);
  const [movedToId, setMovedToId] = useState<string | null>(null);
  const [seedOrder, setSeedOrder] = useState<string[]>([]);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [regularSeasonAttempt, setRegularSeasonAttempt] = useState(0);
  const [isMutating, setIsMutating] = useState(false);
  const isMountedRef = useRef(false);
  const { confirmAction, confirmElements } = useConfirmAction();

  const season = page?.season ?? failure?.season ?? null;
  const viewerId = session.status === "authenticated" ? session.user.id : null;
  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const canManage = isAdmin || season?.currentUserRole === "commissioner";
  const bracket = page?.bracket && (canManage || page.bracket.status !== "draft") ? page.bracket : null;
  const isDraft = bracket?.status === "draft";
  // An unsaved draft seed order warns before leaving (#361) and holds Approve, which publishes the saved order (#629).
  const hasUnsavedSeedOrder = isDraft && seedOrder.join() !== seedOrderFromBracket(bracket).join();
  const leaveWarning = useUnsavedChangesWarning(hasUnsavedSeedOrder, "the seed order");
  const regularSeason = useRegularSeason(bracket, regularSeasonAttempt);
  const { pendingResults, superseded } = usePendingResults(isDraft ? null : bracket, viewerId, canManage);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const showBracket = useCallback((nextBracket: PlayoffBracket | null) => {
    setPage((current) => current && { ...current, bracket: nextBracket });
    setSeedOrder(seedOrderFromBracket(nextBracket));
  }, []);

  // A result moved on after the bracket was read, so the page reads the bracket again rather than work out who
  // advances. If that fails, it keeps what it shows.
  useEffect(() => {
    if (superseded.length === 0) {
      return;
    }
    let isCurrent = true;
    loadPlayoffBracketById(seasonId, playoffId).then(
      (nextBracket) => {
        if (isCurrent) {
          showBracket(nextBracket);
        }
      },
      () => undefined
    );
    return () => {
      isCurrent = false;
    };
  }, [playoffId, seasonId, showBracket, superseded]);

  useEffect(() => {
    let isMounted = true;
    setFailure(null);
    const seasonLoad = loadSeason(seasonId);
    void Promise.all([
      seasonLoad,
      loadSeasonParticipants(seasonId, { limit: 50, offset: 0 }),
      loadPlayoffBracketById(seasonId, playoffId).catch(nullIfNotPublished)
    ])
      .then(([loadedSeason, participants, loadedBracket]) => {
        if (isMounted) {
          setPage({ bracket: loadedBracket, participants: participants.items, season: loadedSeason });
          setSeedOrder(seedOrderFromBracket(loadedBracket));
        }
      })
      .catch(async (caught: unknown) => {
        try {
          const currentId = await currentPlayoffId(caught, seasonId, playoffId);
          if (isMounted) {
            setMovedToId(currentId);
          }
        } catch (failed) {
          // The season keeps its band over the reason when it loaded; someone outside it isn't told its name (AID-865).
          const loadedSeason = isOutsideSeason(failed) ? null : await seasonLoad.catch(() => null);
          if (isMounted) {
            setFailure({ caught: failed, season: loadedSeason });
          }
        }
      });

    return () => {
      isMounted = false;
    };
  }, [loadAttempt, playoffId, seasonId]);

  const seasonName = page?.season.name;
  useEffect(() => {
    if (!seasonName) {
      return;
    }

    setNavbarTitle(seasonName);
    return () => setNavbarTitle(null);
  }, [seasonName, setNavbarTitle]);

  const isRegularSeason = view === "regular-season";
  if (movedToId) {
    return <Navigate replace to={`${playoffPath(seasonId, movedToId)}${isRegularSeason ? "/regular-season" : ""}`} />;
  }
  // A draft has no frozen regular season.
  if (isDraft && isRegularSeason) {
    return <Navigate replace to={playoffPath(seasonId, playoffId)} />;
  }

  // Every playoff action confirms first; a refused one keeps the step open with the reason (#361).
  // An action that answers null has opened another step instead.
  function mutateBracket(
    step: Omit<ConfirmActionRequest, "run" | "success">,
    action: () => Promise<PlayoffBracket | null>,
    message: string
  ) {
    confirmAction({
      ...step,
      run: async () => {
        setIsMutating(true);
        try {
          const nextBracket = await action();
          // By now the commissioner may be on another page, which keeps its own address.
          if (!nextBracket || !isMountedRef.current) {
            return;
          }
          showBracket(nextBracket);
          navigate(playoffPath(seasonId, nextBracket.id), { replace: true });
          onSuccess(message);
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not update this playoff page."));
        } finally {
          setIsMutating(false);
        }
      }
    });
  }

  function handleSaveSeedOrder() {
    mutateBracket(
      { confirmLabel: "Save seed order", message: "Save the draft seed order?", title: "Save seed order" },
      () => adjustDraftPlayoffSeeds(seasonId, seedOrder),
      "Draft seed order saved."
    );
  }

  function handleApprove() {
    mutateBracket(
      {
        confirmLabel: "Approve Playoffs & Complete Regular Season",
        message:
          "This publishes the playoff bracket, freezes the regular-season snapshot, and moves members onto the dedicated playoff page. You can reopen playoff approval only before playoff results or submissions are recorded.",
        title: "Approve Playoffs & Complete Regular Season"
      },
      async () => {
        try {
          return await publishPlayoffBracket(seasonId);
        } catch (caught) {
          // The standings now order the same players differently (#594): let the commissioner choose.
          if (caught instanceof ApiClientError && caught.code === "playoff_seed_order_differs") {
            askToKeepSeedOrder(caught.userMessage);
            return null;
          }
          throw caught;
        }
      },
      "Playoffs approved and the regular season is complete."
    );
  }

  function askToKeepSeedOrder(message: string) {
    mutateBracket(
      {
        alternative: {
          label: "Regenerate bracket",
          run: () => {
            mutateBracket(
              GENERATE_PLAYOFFS_AGAIN_STEP,
              async () => {
                // This page's unsaved seed order, taken before the wait: by the end the commissioner may be on
                // another page whose unsaved changes it must not release (as Sign out does).
                const unsaved = currentUnsavedChanges();
                const nextBracket = await generatePlayoffBracket(seasonId);
                // The step said a hand-made order is replaced, so the move to the new draft doesn't ask again.
                if (unsaved !== null && currentUnsavedChanges() === unsaved) {
                  unsaved.allowLeaving();
                }
                return nextBracket;
              },
              "Playoff bracket generated."
            );
            return null;
          }
        },
        confirmLabel: "Publish with these seeds",
        message,
        title: "Approve Playoffs & Complete Regular Season"
      },
      () => publishPlayoffBracket(seasonId, true),
      "Playoffs approved and the regular season is complete."
    );
  }

  function handleFinalize() {
    mutateBracket(
      {
        confirmLabel: "Finalize season",
        danger: true,
        message: `Finalize ${seasonName}? ${CANNOT_UNDO}`,
        title: "Finalize season"
      },
      () => finalizePlayoffBracket(seasonId),
      "Season finalized."
    );
  }

  function handleReopen() {
    mutateBracket(
      {
        confirmLabel: "Reopen playoff approval",
        message: "Reopen playoff approval? The bracket goes back to draft review.",
        title: "Reopen playoff approval"
      },
      () => reopenPlayoffBracket(seasonId),
      "Playoff approval reopened."
    );
  }

  const today = todayDateString();
  const finishes = regularSeason.status === "ready" ? regularSeason.finishes : NO_FINISHES;

  function content() {
    if (failure) {
      return isOutsideSeason(failure.caught) ? (
        <OutsideSeason />
      ) : (
        <PlayoffLoadError
          caught={failure.caught}
          onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
          season={failure.season}
          seasonId={seasonId}
        />
      );
    }
    if (!page) {
      return <PlayoffSkeleton />;
    }
    if (!bracket) {
      return <UnpublishedNotice season={page.season} />;
    }
    if (isRegularSeason) {
      if (regularSeason.status === "failed") {
        return (
          <PlayoffLoadError
            caught={regularSeason.caught}
            onRetry={() => setRegularSeasonAttempt((attempt) => attempt + 1)}
            season={page.season}
            seasonId={seasonId}
          />
        );
      }
      return regularSeason.status === "ready" && regularSeason.snapshot ? (
        <PlayoffRegularSeason bracket={bracket} snapshot={regularSeason.snapshot} viewerId={viewerId} />
      ) : (
        <PlayoffSkeleton />
      );
    }
    const bracketView: BracketView = { bracket, nameOf: playerNames(page.participants), pendingResults, viewerId };
    const afterPublishing = (
      <AfterPublishingPanel
        bracket={bracket}
        isMutating={isMutating}
        onFinalize={handleFinalize}
        onReopen={handleReopen}
        season={page.season}
      />
    );
    return (
      <>
        {canManage ? <PlayoffSteps bracket={bracket} today={today} /> : null}
        {/* An archived season's draft is never published (#533): no seed order or approval for it (#914). */}
        {isDraft && page.season.status === "archived" ? null : isDraft ? (
          <div className="psl-playoff-manage">
            <SeedOrderPanel
              bracket={bracket}
              finishes={finishes}
              isMutating={isMutating}
              onChange={setSeedOrder}
              onSave={handleSaveSeedOrder}
              participants={page.participants}
              seedOrder={seedOrder}
            />
            <div className="psl-playoff-manage-side">
              <ApprovePanel hasUnsavedSeedOrder={hasUnsavedSeedOrder} isMutating={isMutating} onApprove={handleApprove} />
              {afterPublishing}
            </div>
          </div>
        ) : canManage ? (
          afterPublishing
        ) : null}
        <PlayoffBoard finishes={finishes} isPhone={isPhone} season={page.season} today={today} view={bracketView} />
      </>
    );
  }

  const band = season ? playoffBand(season, bracket, today) : null;
  return (
    <section aria-busy={!page && !failure ? true : undefined} className="section psl-page-section">
      <div className="psl-playoff-page">
        {/* The band and the tabs hold their place on every state, so nothing moves when the data comes (#687). */}
        {season && band ? (
          <SeasonBand facts={band.facts} season={season} shortFacts={band.shortFacts} stage={band.stage}>
            <BackLink
              className="button"
              link={{ label: "Season overview", to: `/seasons/${encodeURIComponent(season.id)}` }}
              season={season}
            />
          </SeasonBand>
        ) : (
          <SeasonBandPlaceholder />
        )}
        <nav aria-label="Playoffs" className="psl-playoff-tabs">
          <Link aria-current={isRegularSeason ? undefined : "page"} to={playoffPath(seasonId, playoffId)}>
            Bracket
          </Link>
          {isRegularSeason || (bracket && !isDraft) ? (
            <Link
              aria-current={isRegularSeason ? "page" : undefined}
              to={`${playoffPath(seasonId, playoffId)}/regular-season`}
            >
              Regular season
            </Link>
          ) : null}
        </nav>
        {content()}
      </div>

      {confirmElements}
      {leaveWarning}
    </section>
  );
}

// The bracket with the cards above it; a phone shows the viewer's match, then one round at a time, and a finished
// season's champion and places first.
function PlayoffBoard({
  finishes,
  isPhone,
  season,
  today,
  view
}: {
  finishes: Map<string, RegularSeasonFinish>;
  isPhone: boolean;
  season: SeasonDetail;
  today: string;
  view: BracketView;
}) {
  const { bracket } = view;
  const isFinalized = bracket.status === "finalized";
  const next = viewerMatch(view, today);
  const nextMatch =
    next &&
    (next.isThisRound ? (
      <ThisRoundCard match={next.match} view={view} />
    ) : (
      <NextMatchCard isPhone={isPhone} match={next.match} view={view} />
    ));
  const champion = isFinalized ? <PlayoffChampion season={season} view={view} /> : null;
  const placements = <PlacementsCard isPhone={isPhone} view={view} />;
  const seeds = <SeedsCard finishes={finishes} view={view} />;
  const byeSeeds = firstRoundByeSeeds(bracket);
  const byes = byeSeeds.length > 0 ? <p className="psl-playoff-byes">{byeNotice(byeSeeds)}</p> : null;
  // The seed order above a draft bracket already lists its seeds, and none of its places is decided.
  const isDraft = bracket.status === "draft";

  if (isPhone) {
    return (
      <>
        {champion}
        {isFinalized ? placements : nextMatch}
        <section aria-labelledby="playoff-bracket-heading" className="psl-playoff-rounds">
          <h2 className="is-sr-only" id="playoff-bracket-heading">
            Playoff bracket
          </h2>
          {byes}
          <BracketRounds view={view} />
        </section>
        {isFinalized || isDraft ? null : placements}
        {isDraft ? null : seeds}
      </>
    );
  }
  return (
    <>
      {champion}
      {isDraft ? null : (
        <div className={`psl-playoff-top${nextMatch ? "" : " is-two"}`}>
          {nextMatch}
          {placements}
          {seeds}
        </div>
      )}
      <section aria-labelledby="playoff-bracket-heading" className="box psl-season-panel">
        <div className="psl-season-panel-head">
          <h2 className="psl-season-panel-title" id="playoff-bracket-heading">
            Playoff bracket
          </h2>
          <p className="psl-season-panel-note">
            Every player finishes with a place. Seeds come from the regular-season standings.
          </p>
          <span className="psl-season-stage is-plain psl-season-panel-action">{formatLifecyclePhase(bracket.status)}</span>
        </div>
        {byes}
        <BracketGrid view={view} />
      </section>
    </>
  );
}

type RegularSeason =
  | { status: "loading" }
  | { caught: unknown; status: "failed" }
  | { finishes: Map<string, RegularSeasonFinish>; snapshot: RegularSeasonSnapshot | null; status: "ready" };

const NO_FINISHES: Map<string, RegularSeasonFinish> = new Map();

// The regular season behind the seeds' records and the Regular season tab: the snapshot frozen when the bracket was
// published, or on a draft the season's standings.
function useRegularSeason(bracket: PlayoffBracket | null, attempt: number): RegularSeason {
  const [loaded, setLoaded] = useState<{ key: string; regularSeason: RegularSeason } | null>(null);
  const seasonId = bracket?.seasonId;
  const playoffId = bracket?.id;
  const isDraft = bracket?.status === "draft";
  // Publishing again freezes the standings again.
  const key = `${playoffId} ${isDraft ? "draft" : bracket?.publishedAt} ${attempt}`;
  useEffect(() => {
    if (!seasonId || !playoffId) {
      return;
    }
    let isMounted = true;
    const load: Promise<RegularSeason> = isDraft
      ? loadSeasonStandings(seasonId).then((rows) => ({
          finishes: new Map(rows.map((row) => [row.member.id, row])),
          snapshot: null,
          status: "ready"
        }))
      : loadRegularSeasonSnapshotForPlayoff(seasonId, playoffId).then((snapshot) => ({
          finishes: new Map(snapshot.standings.map((row) => [row.userId, row])),
          snapshot,
          status: "ready"
        }));
    void load
      .catch((caught: unknown): RegularSeason => ({ caught, status: "failed" }))
      .then((regularSeason) => {
        if (isMounted) {
          setLoaded({ key, regularSeason });
        }
      });
    return () => {
      isMounted = false;
    };
  }, [isDraft, key, playoffId, seasonId]);
  return loaded?.key === key ? loaded.regularSeason : { status: "loading" };
}

// The band's line of facts, its phone form and its chip, for each stage of the playoffs.
function playoffBand(season: SeasonDetail, bracket: PlayoffBracket | null, today: string) {
  const players = countLabel(bracket ? bracket.seeds.length : season.activeParticipantCount, "player");
  const regularSeason = season.seasonEndDate
    ? `Regular season ${season.seasonEndDate < today ? "ended" : "ends"} ${formatShortDate(season.seasonEndDate)}`
    : null;
  const factsOf = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  if (!bracket) {
    const isOver = season.status === "completed" || season.status === "archived";
    return {
      facts: factsOf(regularSeason, players),
      shortFacts: null,
      stage: { label: formatLifecyclePhase(season.lifecyclePhase), tone: isOver ? "is-finished" : "" }
    };
  }
  if (bracket.status === "draft") {
    const label = "Draft · players can't see it yet";
    return {
      facts: factsOf("Ready for playoffs", regularSeason, players),
      shortFacts: label,
      stage: { label, tone: "is-draft" }
    };
  }
  if (bracket.status === "finalized") {
    const finalized = bracket.finalizedAt ? `Finalized ${formatMatchMoment(bracket.finalizedAt, "date")}` : null;
    return {
      facts: factsOf("Complete", finalized, players),
      shortFacts: factsOf("Complete", finalized),
      stage: { label: season.status === "archived" ? "Archived" : "Completed", tone: "is-finished" }
    };
  }
  const round = currentRoundNumber(bracket.matches, today) ?? 1;
  const match = bracket.matches.find((candidate) => candidate.roundNumber === round);
  const progress = `Round ${round} of ${lastRoundNumber(bracket.matches)}`;
  return {
    facts: factsOf(
      "Playoffs",
      `${progress}, ${roundName(bracket.matches, round)}`,
      match ? formatShortRange(match.roundStartDate, match.roundEndDate) : null,
      players
    ),
    shortFacts: factsOf("Playoffs", progress),
    stage: { label: "Playoffs", tone: "is-playoffs" }
  };
}

function playoffPath(seasonId: string, playoffId: string): string {
  return `/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}`;
}

// The season page's Playoffs panel (#705): the bracket that page already loads, and the playoff page's link.
export function MemberPlayoffPanel({ bracket, players }: { bracket: PlayoffBracket | null; players: PlayoffPlayer[] }) {
  return (
    <section aria-labelledby="season-playoffs-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <Trophy aria-hidden="true" size={20} />
        <h2 className="psl-season-panel-title" id="season-playoffs-heading">
          Playoffs
        </h2>
        {bracket ? (
          <Link className="button psl-season-panel-action" to={playoffPath(bracket.seasonId, bracket.id)}>
            Open playoff page
          </Link>
        ) : null}
      </div>
      {bracket ? (
        <SeasonBracket bracket={bracket} players={players} />
      ) : (
        <p className="psl-season-empty">No published playoff bracket yet.</p>
      )}
    </section>
  );
}

// The way to the championship, one column a round (#785). The placement matches are on the playoff page.
function SeasonBracket({ bracket, players }: { bracket: PlayoffBracket; players: PlayoffPlayer[] }) {
  const nameOf = playerNames(players);
  const rounds = groupMatchesByRound(bracket.matches.filter((match) => match.bracketStage !== "placement"));
  return (
    <div className="psl-season-bracket">
      {rounds.map(([roundNumber, matches]) => (
        <div className="psl-season-bracket-round" key={roundNumber}>
          <h3>{playoffRoundName(matches[0].label)}</h3>
          {matches.map((match) => (
            <SeasonBracketMatch bracket={bracket} key={match.id} match={match} nameOf={nameOf} />
          ))}
        </div>
      ))}
    </div>
  );
}

function SeasonBracketMatch({
  bracket,
  match,
  nameOf
}: {
  bracket: PlayoffBracket;
  match: PlayoffMatch;
  nameOf: (userId: string) => string;
}) {
  const slots = [
    { games: match.playerOneGameWins, userId: match.playerOneUserId },
    { games: match.playerTwoGameWins, userId: match.playerTwoUserId }
  ].map(({ games, userId }) => {
    const seed = bracket.seeds.find((item) => item.userId === userId)?.seedNumber;
    return {
      games,
      isWinner: userId !== null && userId === match.winnerUserId,
      name: userId === null ? "TBD" : nameOf(userId),
      seed: userId === null || seed === undefined ? "" : `#${seed} `
    };
  });
  const winner = slots.find((slot) => slot.isWinner);
  const score =
    match.playerOneGameWins !== null && match.playerTwoGameWins !== null
      ? ` ${winnerFirstScore(match.winnerUserId, match.playerTwoUserId, match.playerOneGameWins, match.playerTwoGameWins)}`
      : "";
  const content = slots.map((slot, index) => (
    <span className={slot.isWinner ? "is-winner" : undefined} key={index}>
      <span>
        {slot.seed}
        {slot.name}
        {slot.isWinner ? <span className="is-sr-only"> won</span> : null}
      </span>
      {slot.games === null ? null : <span>{slot.games}</span>}
    </span>
  ));
  return match.matchId ? (
    <Link
      aria-label={`Open playoff match ${slots[0].name} vs ${slots[1].name}${winner ? `, ${winner.name} won${score}` : ""}`}
      className="psl-season-bracket-match"
      to={`/seasons/${encodeURIComponent(bracket.seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
    >
      {content}
    </Link>
  ) : (
    <div className="psl-season-bracket-match">{content}</div>
  );
}

// A member's answer for a draft bracket (#748).
function nullIfNotPublished(caught: unknown): null {
  if (caught instanceof ApiClientError && caught.code === "playoff_not_published") {
    return null;
  }
  throw caught;
}

// A link whose bracket is gone follows the season's current one (#748); any other failure stays the failure.
async function currentPlayoffId(caught: unknown, seasonId: string, playoffId: string): Promise<string> {
  if (!(caught instanceof ApiClientError) || caught.code !== "playoff_not_found") {
    throw caught;
  }
  const current = await loadPlayoffBracket(seasonId);
  if (current.id === playoffId) {
    throw caught;
  }
  return current.id;
}

// The server's answers to someone who isn't in the season (AID-865).
function isOutsideSeason(caught: unknown): boolean {
  return (
    caught instanceof ApiClientError &&
    (caught.code === "season_not_found" || caught.code === "playoff_permission_denied")
  );
}

function OutsideSeason() {
  return (
    <div className="psl-match-inline is-plain" role="alert">
      <Lock aria-hidden="true" size={16} />
      <span>Only this season&apos;s players can see its playoffs.</span>
      <Link className="button is-small" to="/home">
        Home
      </Link>
    </div>
  );
}

function PlayoffLoadError({
  caught,
  onRetry,
  season,
  seasonId
}: {
  caught: unknown;
  onRetry: () => void;
  season: SeasonDetail | null;
  seasonId: string;
}) {
  // A malformed id's refusal is worded for a form ("Check the highlighted fields"), and this page has none.
  const message =
    caught instanceof ApiClientError && caught.code === "validation_error"
      ? LOAD_ERROR
      : safeSeasonError(caught, LOAD_ERROR);
  return (
    <LoadError message={message} onRetry={onRetry}>
      {/* An address with no season has no page to go back to (#748). */}
      {seasonId ? (
        <Link
          className="button is-small"
          state={season ? { seasonName: season.name } : undefined}
          to={`/seasons/${encodeURIComponent(seasonId)}`}
        >
          Back to season
        </Link>
      ) : null}
    </LoadError>
  );
}

function PlayoffSkeleton() {
  return (
    <>
      <div aria-hidden="true" className="psl-playoff-loading">
        {[1, 2, 3, 4].map((block) => (
          <span className="psl-skeleton" key={block} />
        ))}
      </div>
      <p className="is-sr-only" role="status">
        Loading the playoffs…
      </p>
    </>
  );
}

function groupMatchesByRound(matches: PlayoffMatch[]): Array<[number, PlayoffMatch[]]> {
  const grouped = new Map<number, PlayoffMatch[]>();
  for (const match of matches) {
    grouped.set(match.roundNumber, [...(grouped.get(match.roundNumber) ?? []), match]);
  }
  return [...grouped.entries()]
    .sort(([first], [second]) => first - second)
    .map(([roundNumber, roundMatches]) => [
      roundNumber,
      [...roundMatches].sort((first, second) => first.matchNumber - second.matchNumber)
    ] as [number, PlayoffMatch[]]);
}

// Seeds that play neither the play-in nor the bracket's first round, read from the generated matches.
function firstRoundByeSeeds(bracket: PlayoffBracket): number[] {
  const bracketMatches = bracket.matches.filter((match) => match.bracketStage !== PLAY_IN_STAGE);
  if (bracketMatches.length === 0) {
    return [];
  }
  const firstRound = Math.min(...bracketMatches.map((match) => match.roundNumber));
  const playingSeeds = new Set(
    bracket.matches
      .filter((match) => match.bracketStage === PLAY_IN_STAGE || match.roundNumber === firstRound)
      .flatMap((match) => [match.playerOneSeedNumber, match.playerTwoSeedNumber])
  );
  return sortedSeeds(bracket)
    .map((seed) => seed.seedNumber)
    .filter((seedNumber) => !playingSeeds.has(seedNumber));
}

function byeNotice(seedNumbers: number[]): string {
  if (seedNumbers.length === 1) {
    return `Seed ${seedNumbers[0]} has a first-round bye.`;
  }
  const leading = seedNumbers.slice(0, -1).join(", ");
  return `Seeds ${leading} and ${seedNumbers[seedNumbers.length - 1]} have first-round byes.`;
}

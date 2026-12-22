import {
  ArrowLeft,
  Crown,
  ExternalLink,
  RefreshCcw,
  Rocket,
  Save,
  Trophy
} from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  PlayoffBracket,
  PlayoffMatch,
  PlayoffSeed,
  RegularSeasonSnapshot,
  SeasonDetail,
  SeasonParticipant,
  adjustDraftPlayoffSeeds,
  finalizePlayoffBracket,
  generatePlayoffBracket,
  loadPlayoffBracket,
  loadPlayoffBracketById,
  loadRegularSeasonSnapshotForPlayoff,
  loadSeason,
  loadSeasonParticipants,
  publishPlayoffBracket,
  reopenPlayoffBracket
} from "../../api/seasons";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatDateRange, formatLogTime } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { playerName, slotPlayerName } from "../../app/playerName";
import { formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import { BackLink } from "../../components/BackLink";
import { LoadError } from "../../components/LoadError";
import { CANNOT_UNDO, useConfirmAction, type ConfirmActionRequest } from "../../components/useConfirmAction";
import { currentUnsavedChanges, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { safeSeasonError } from "../seasons/seasonErrors";
import {
  GENERATE_PLAYOFFS_AGAIN_STEP,
  playoffFormatSummary,
  playoffPlayerCount,
  playoffRoundName
} from "./playoffFormat";

const LOAD_ERROR = "We couldn't load the playoffs.";
const PLAY_IN_STAGE = "play_in";

// A bracket names its players from the season's people; the season page has only their standings (#705).
export type PlayoffPlayer = Pick<SeasonParticipant, "user">;

export function PlayoffBracketPage() {
  const navigate = useNavigate();
  const { playoffId, seasonId } = useParams();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const [bracket, setBracket] = useState<PlayoffBracket | null>(null);
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [participants, setParticipants] = useState<SeasonParticipant[]>([]);
  const [seedOrder, setSeedOrder] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isMutating, setIsMutating] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  // An unsaved draft seed order warns before leaving (#361) and holds Approve, which publishes the saved order (#629).
  const hasUnsavedSeedOrder =
    bracket?.status === "draft" && seedOrder.join() !== seedOrderFromBracket(bracket).join();
  const leaveWarning = useUnsavedChangesWarning(hasUnsavedSeedOrder, "this form");

  useEffect(() => {
    if (!seasonId || !playoffId) {
      setError(LOAD_ERROR);
      return;
    }

    let isMounted = true;
    setError(null);

    void Promise.all([
      loadSeason(seasonId),
      loadSeasonParticipants(seasonId, { limit: 50, offset: 0 }),
      loadPlayoffBracketById(seasonId, playoffId).catch(nullIfNotPublished)
    ])
      .then(([loadedSeason, loadedParticipants, loadedBracket]) => {
        if (!isMounted) {
          return;
        }
        setSeason(loadedSeason);
        setParticipants(loadedParticipants.items);
        setBracket(loadedBracket);
        setSeedOrder(seedOrderFromBracket(loadedBracket));
      })
      .catch(async (caught: unknown) => {
        try {
          const currentId = await currentPlayoffId(caught, seasonId, playoffId);
          if (isMounted) {
            navigate(`/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(currentId)}`, {
              replace: true
            });
          }
        } catch (failure) {
          if (isMounted) {
            // Try again starts from the loading page, not from what an earlier address showed.
            setSeason(null);
            setBracket(null);
            setError(playoffLoadError(failure));
          }
        }
      });

    return () => {
      isMounted = false;
    };
  }, [loadAttempt, navigate, playoffId, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  // Loading has the loaded layout's sidebar and heading, so neither moves when the data comes (#687).
  if (!season && !error) {
    return (
      <section aria-busy="true" className="section psl-page-section">
        <div className="psl-season-playoff-page">
          <PlayoffSidebar
            activeView="bracket"
            allowRegularSeason={false}
            playoffId={playoffId ?? ""}
            season={null}
            seasonId={seasonId ?? ""}
          />
          <div className="psl-playoff-main-column">
            {/* Keyed, so the heading stays the same element whatever comes before it once loaded. */}
            <section className="psl-commissioner-panel" aria-labelledby="playoff-page-heading" key="page-heading">
              <div className="psl-section-header">
                <div>
                  <h2 className="title is-4" id="playoff-page-heading">
                    Playoffs
                  </h2>
                </div>
              </div>
            </section>
            <PlayoffSkeleton />
          </div>
        </div>
      </section>
    );
  }

  if (!season || error) {
    return (
      <PlayoffLoadError
        message={error ?? LOAD_ERROR}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
        seasonId={seasonId}
      />
    );
  }

  const currentSeason = season;
  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const canManage = isAdmin || currentSeason.currentUserRole === "commissioner";
  if (!bracket || (!canManage && bracket.status === "draft")) {
    return (
      <section className="section psl-page-section">
        <div className="psl-season-playoff-page">
          <PlayoffSidebar
            activeView="bracket"
            allowRegularSeason={false}
            playoffId={playoffId ?? ""}
            season={season}
            seasonId={season.id}
          />

          <div className="psl-playoff-main-column">
            <section className="psl-commissioner-panel" aria-labelledby="playoff-page-heading" key="page-heading">
              <div className="psl-section-header">
                <div>
                  <h2 className="title is-4" id="playoff-page-heading">
                    Playoffs
                  </h2>
                </div>
              </div>
              <UnpublishedNotice season={season} />
            </section>
          </div>
        </div>
      </section>
    );
  }

  const canSaveSeedOrder = hasValidSeedOrder(seedOrder, bracket);
  const finalizeBlocker = finalizeBlockedReason(bracket);
  const hasResult = bracket.resultActivityStarted === true;

  // Every playoff action confirms first; a refused one keeps the step open with the reason (#361).
  // An action that answers null has opened another step instead.
  function mutateBracket(
    step: Omit<ConfirmActionRequest, "run" | "success">,
    action: () => Promise<PlayoffBracket | null>,
    message: string
  ) {
    setError(null);
    confirmAction({
      ...step,
      run: async () => {
        setIsMutating(true);
        try {
          const nextBracket = await action();
          if (!nextBracket) {
            return null;
          }
          setBracket(nextBracket);
          setSeedOrder(seedOrderFromBracket(nextBracket));
          navigate(`/seasons/${encodeURIComponent(currentSeason.id)}/playoffs/${encodeURIComponent(nextBracket.id)}`, {
            replace: true
          });
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not update this playoff page."));
        } finally {
          setIsMutating(false);
        }
      },
      success: message
    });
  }

  function handleSaveSeedOrder() {
    if (!hasValidSeedOrder(seedOrder, bracket)) {
      setError("Choose each playoff seed exactly once before saving.");
      return;
    }
    mutateBracket(
      { confirmLabel: "Save seed order", message: "Save the draft seed order?", title: "Save seed order" },
      () => adjustDraftPlayoffSeeds(currentSeason.id, seedOrder),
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
          return await publishPlayoffBracket(currentSeason.id);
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
                const nextBracket = await generatePlayoffBracket(currentSeason.id);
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
      () => publishPlayoffBracket(currentSeason.id, true),
      "Playoffs approved and the regular season is complete."
    );
  }

  function handleFinalize() {
    mutateBracket(
      {
        confirmLabel: "Finalize season",
        danger: true,
        message: `Finalize ${currentSeason.name}? ${CANNOT_UNDO}`,
        title: "Finalize season"
      },
      () => finalizePlayoffBracket(currentSeason.id),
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
      () => reopenPlayoffBracket(currentSeason.id),
      "Playoff approval reopened."
    );
  }

  const activeView = bracket.status === "draft" ? "bracket" : "bracket";

  return (
    <section className="section psl-page-section">
      <div className="psl-season-playoff-page">
        <PlayoffSidebar
          activeView={activeView}
          allowRegularSeason={bracket.status !== "draft"}
          playoffId={bracket.id}
          season={season}
          seasonId={season.id}
        />

        <div className="psl-playoff-main-column">
          {error ? <div className="notification is-warning is-light">{error}</div> : null}

          <section className="psl-commissioner-panel" aria-labelledby="playoff-page-heading" key="page-heading">
            <div className="psl-section-header">
              <div>
                <h2 className="title is-4" id="playoff-page-heading">
                  Playoffs
                </h2>
                <p className="subtitle is-6">
                  {canManage
                    ? "Review the bracket, lock seeds, and close the regular season when ready."
                    : "Published playoff bracket and final placements."}
                </p>
              </div>
              <PlayoffStatusTags bracket={bracket} />
            </div>

            {canManage ? (
              <div className="psl-playoff-manager-actions">
                {bracket.status === "draft" ? (
                  <button
                    aria-describedby={hasUnsavedSeedOrder ? "approve-playoffs-help" : undefined}
                    className="button is-primary"
                    disabled={isMutating || hasUnsavedSeedOrder}
                    onClick={handleApprove}
                    type="button"
                  >
                    <Rocket aria-hidden="true" size={18} />
                    <span>Approve Playoffs & Complete Regular Season</span>
                  </button>
                ) : null}
                {bracket.status === "published" ? (
                  <>
                    <button
                      className="button is-primary"
                      aria-describedby={finalizeBlocker ? "finalize-season-help" : undefined}
                      disabled={isMutating || finalizeBlocker !== null}
                      onClick={handleFinalize}
                      type="button"
                    >
                      <Crown aria-hidden="true" size={18} />
                      <span>Finalize season</span>
                    </button>
                    <button
                      aria-describedby={hasResult ? "reopen-playoffs-help" : undefined}
                      className="button is-light"
                      disabled={isMutating || hasResult}
                      onClick={handleReopen}
                      type="button"
                    >
                      <RefreshCcw aria-hidden="true" size={18} />
                      <span>Reopen playoff approval</span>
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            {hasUnsavedSeedOrder ? (
              <p className="help" id="approve-playoffs-help">
                Save seed order first.
              </p>
            ) : null}
            {canManage && bracket.status === "published" && finalizeBlocker ? (
              <p className="help" id="finalize-season-help">
                {finalizeBlocker}
              </p>
            ) : null}
            {canManage && bracket.status === "published" && hasResult ? (
              <p className="help" id="reopen-playoffs-help">
                A playoff result is recorded, so approval can&apos;t be reopened.
              </p>
            ) : null}
          </section>

          {canManage && bracket.status === "draft" ? (
            <section className="psl-commissioner-panel" aria-labelledby="playoff-draft-review-heading">
              <div className="psl-section-header">
                <div>
                  <h2 className="title is-5" id="playoff-draft-review-heading">
                    Draft review
                  </h2>
                  <p className="subtitle is-6">Seed adjustments stay draft-only until approval.</p>
                </div>
                <button
                  className="button is-primary"
                  disabled={isMutating || !canSaveSeedOrder}
                  onClick={handleSaveSeedOrder}
                  type="button"
                >
                  <Save aria-hidden="true" size={18} />
                  <span>Save seed order</span>
                </button>
              </div>
              <SeedOrderEditor
                bracket={bracket}
                onChange={setSeedOrder}
                participants={participants}
                seedOrder={seedOrder}
              />
            </section>
          ) : null}

          <PlayoffBracketSurface
            bracket={bracket}
            participants={participants}
            showArchiveStep={canManage && currentSeason.status !== "archived"}
            showMatchLinks
          />
        </div>
      </div>

      {confirmElements}
      {leaveWarning}
    </section>
  );
}

export function RegularSeasonSnapshotPage() {
  const navigate = useNavigate();
  const { playoffId, seasonId } = useParams();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [snapshot, setSnapshot] = useState<RegularSeasonSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (!seasonId || !playoffId) {
      setError(LOAD_ERROR);
      return;
    }

    let isMounted = true;
    setError(null);

    void Promise.all([
      loadSeason(seasonId),
      loadRegularSeasonSnapshotForPlayoff(seasonId, playoffId).catch(nullIfNotPublished)
    ])
      .then(([loadedSeason, loadedSnapshot]) => {
        if (!isMounted) {
          return;
        }
        setSeason(loadedSeason);
        setSnapshot(loadedSnapshot);
      })
      .catch(async (caught: unknown) => {
        try {
          const currentId = await currentPlayoffId(caught, seasonId, playoffId);
          if (isMounted) {
            navigate(`/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(currentId)}/regular-season`, {
              replace: true
            });
          }
        } catch (failure) {
          if (isMounted) {
            // Try again starts from the loading page, not from what an earlier address showed.
            setSeason(null);
            setSnapshot(null);
            setError(playoffLoadError(failure));
          }
        }
      });

    return () => {
      isMounted = false;
    };
  }, [loadAttempt, navigate, playoffId, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  // Loading has the loaded layout's sidebar and heading, so neither moves when the data comes (#687).
  if (!season && !error) {
    return (
      <section aria-busy="true" className="section psl-page-section">
        <div className="psl-season-playoff-page">
          <PlayoffSidebar
            activeView="regular-season"
            allowRegularSeason
            playoffId={playoffId ?? ""}
            season={null}
            seasonId={seasonId ?? ""}
          />
          <div className="psl-playoff-main-column">
            <section className="psl-commissioner-panel" aria-labelledby="regular-season-page-heading">
              <div className="psl-section-header">
                <div>
                  <h2 className="title is-4" id="regular-season-page-heading">
                    Regular Season
                  </h2>
                </div>
              </div>
            </section>
            <PlayoffSkeleton />
          </div>
        </div>
      </section>
    );
  }

  if (!season || error) {
    return (
      <PlayoffLoadError
        message={error ?? LOAD_ERROR}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
        seasonId={seasonId}
      />
    );
  }

  if (!snapshot) {
    return (
      <section className="section psl-page-section">
        <div className="psl-season-playoff-page">
          <PlayoffSidebar
            activeView="regular-season"
            allowRegularSeason
            playoffId={playoffId ?? ""}
            season={season}
            seasonId={season.id}
          />

          <div className="psl-playoff-main-column">
            <section className="psl-commissioner-panel" aria-labelledby="regular-season-page-heading">
              <div className="psl-section-header">
                <div>
                  <h2 className="title is-4" id="regular-season-page-heading">
                    Regular Season
                  </h2>
                </div>
              </div>
              <UnpublishedNotice season={season} />
            </section>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="psl-season-playoff-page">
        <PlayoffSidebar
          activeView="regular-season"
          allowRegularSeason
          playoffId={playoffId ?? ""}
          season={season}
          seasonId={season.id}
        />

        <div className="psl-playoff-main-column">
          <section className="psl-commissioner-panel" aria-labelledby="regular-season-page-heading">
            <div className="psl-section-header">
              <div>
                <h2 className="title is-4" id="regular-season-page-heading">
                  Regular Season
                </h2>
                <p className="subtitle is-6">Frozen snapshot captured {formatLogTime(snapshot.capturedAt)}</p>
              </div>
            </div>

            <div className="psl-commissioner-metrics">
              <article className="psl-commissioner-metric">
                <p>Finalized</p>
                <p>
                  {snapshot.season.regularSeasonFinalizedAt
                    ? formatLogTime(snapshot.season.regularSeasonFinalizedAt)
                    : "Not captured"}
                </p>
              </article>
              <article className="psl-commissioner-metric">
                <p>Window</p>
                <p>{formatDateRange(snapshot.season.seasonStartDate, snapshot.season.seasonEndDate)}</p>
              </article>
              <article className="psl-commissioner-metric">
                <p>Week start</p>
                <p>{formatLifecyclePhase(snapshot.season.weekStartDay)}</p>
              </article>
            </div>
          </section>

          <section className="psl-commissioner-panel" aria-labelledby="snapshot-seed-preview-heading">
            <div className="psl-section-header">
              <div>
                <h2 className="title is-5" id="snapshot-seed-preview-heading">
                  Seed preview
                </h2>
                <p className="subtitle is-6">Locked top seeds from the frozen regular-season finish.</p>
              </div>
            </div>
            <div className="psl-commissioner-person-list">
              {snapshot.leaderboard.map((seed) => (
                <article className="psl-commissioner-person" key={`${seed.seedNumber}-${seed.userId}`}>
                  <div>
                    <h3>{`Seed #${seed.seedNumber}`}</h3>
                    <p>{playerName(seed)}</p>
                  </div>
                  <div>
                    <h3>{seed.matchRecord}</h3>
                    <p>{countLabel(seed.totalPoints, "point")}</p>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section className="psl-commissioner-panel" aria-labelledby="snapshot-standings-heading">
            <div className="psl-section-header">
              <div>
                <h2 className="title is-5" id="snapshot-standings-heading">
                  Final standings
                </h2>
              </div>
            </div>
            <div className="psl-commissioner-table-wrap">
              <table className="table is-fullwidth psl-commissioner-standings-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Player</th>
                    <th>Record</th>
                    <th>Points</th>
                    <th>Game wins</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.standings.map((row) => (
                    <tr key={row.userId}>
                      <td>{`#${row.rank}`}</td>
                      <th scope="row">{playerName(row)}</th>
                      <td>{row.matchRecord}</td>
                      <td>{row.totalPoints}</td>
                      <td>{row.gameWins}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="psl-commissioner-panel" aria-labelledby="snapshot-match-history-heading">
            <div className="psl-section-header">
              <div>
                <h2 className="title is-5" id="snapshot-match-history-heading">
                  Frozen match results
                </h2>
              </div>
            </div>
            <div className="psl-commissioner-alert-list">
              {snapshot.matches.map((match) => (
                <article className="psl-commissioner-alert" key={match.id}>
                  <div>
                    <strong>{formatScheduleWeekLabel(match.roundLabel ?? `Week ${match.roundNumber ?? "-"}`)}</strong>
                    <p>{snapshotMatchSummary(match, snapshot.participants)}</p>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>
      </div>
    </section>
  );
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
          <Link
            className="button psl-season-panel-action"
            to={`/seasons/${encodeURIComponent(bracket.seasonId)}/playoffs/${encodeURIComponent(bracket.id)}`}
          >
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
  const rounds = groupMatchesByRound(bracket.matches.filter((match) => match.bracketStage !== "placement"));
  return (
    <div className="psl-season-bracket">
      {rounds.map(([roundNumber, matches]) => (
        <div className="psl-season-bracket-round" key={roundNumber}>
          <h3>{playoffRoundName(matches[0].label)}</h3>
          {matches.map((match) => (
            <SeasonBracketMatch bracket={bracket} key={match.id} match={match} players={players} />
          ))}
        </div>
      ))}
    </div>
  );
}

// shortcut: shows who won, not the games the mockup writes beside each name; add them when the bracket's matches carry their score.
function SeasonBracketMatch({
  bracket,
  match,
  players
}: {
  bracket: PlayoffBracket;
  match: PlayoffMatch;
  players: PlayoffPlayer[];
}) {
  const slots = [match.playerOneUserId, match.playerTwoUserId].map((userId) => {
    const seed = bracket.seeds.find((item) => item.userId === userId)?.seedNumber;
    return {
      isWinner: userId !== null && userId === match.winnerUserId,
      name: userId === null ? "TBD" : participantName(userId, players),
      seed: userId === null || seed === undefined ? "" : `#${seed} `
    };
  });
  const winner = slots.find((slot) => slot.isWinner);
  const content = slots.map((slot, index) => (
    <span className={slot.isWinner ? "is-winner" : undefined} key={index}>
      {slot.seed}
      {slot.name}
      {slot.isWinner ? <span className="is-sr-only"> won</span> : null}
    </span>
  ));
  return match.matchId ? (
    <Link
      aria-label={`Open playoff match ${slots[0].name} vs ${slots[1].name}${winner ? `, ${winner.name} won` : ""}`}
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

// A malformed id's refusal is worded for a form ("Check the highlighted fields"), and this page has none.
function playoffLoadError(failure: unknown): string {
  return failure instanceof ApiClientError && failure.code === "validation_error"
    ? LOAD_ERROR
    : safeSeasonError(failure, LOAD_ERROR);
}

function PlayoffLoadError({
  message,
  onRetry,
  seasonId
}: {
  message: string;
  onRetry: () => void;
  seasonId: string | undefined;
}) {
  return (
    <section className="section psl-page-section">
      <div className="box psl-match-panel is-message">
        <LoadError message={message} onRetry={onRetry} />
        {seasonId ? (
          <BackLink link={{ label: "Back to season", to: `/seasons/${encodeURIComponent(seasonId)}` }} season={null} />
        ) : null}
      </div>
    </section>
  );
}

function PlayoffSkeleton() {
  return (
    <>
      <div aria-hidden="true" className="psl-commissioner-panel psl-playoff-loading">
        <span className="psl-skeleton is-long" />
        <span className="psl-skeleton" />
        <span className="psl-skeleton is-long" />
      </div>
      <p className="is-sr-only" role="status">
        Loading the playoffs…
      </p>
    </>
  );
}

function UnpublishedNotice({ season }: { season: SeasonDetail }) {
  // An archived season's draft can never be published.
  if (season.status === "archived") {
    return (
      <>
        <h3 className="title is-6">The bracket was never published</h3>
        <p>The season was archived before its playoff bracket was published.</p>
      </>
    );
  }

  return (
    <>
      <h3 className="title is-6">The bracket isn&apos;t out yet</h3>
      <p>{playoffFormatSummary(playoffPlayerCount(season))}</p>
      <p>You&apos;ll get a notification when it&apos;s published.</p>
    </>
  );
}

// While the page loads (season null) each season line, and until the bracket allows it (loading or a draft) the
// Regular Season button, holds its place unseen, unheard and unreachable, so the sidebar's height never changes (#687).
function PlayoffSidebar({
  activeView,
  allowRegularSeason,
  playoffId,
  season,
  seasonId
}: {
  activeView: "bracket" | "regular-season";
  allowRegularSeason: boolean;
  playoffId: string;
  season: SeasonDetail | null;
  seasonId: string;
}) {
  const navigate = useNavigate();
  const lineHidden = season ? undefined : true;
  const lineClass = season ? "" : " psl-loading-placeholder";

  return (
    <aside className="box psl-playoff-leader-sidebar">
      <div className="psl-playoff-leader-copy">
        <h2 aria-hidden={lineHidden} className={`title is-4${lineClass}`}>
          {season?.name ?? "\u00a0"}
        </h2>
        <p aria-hidden={lineHidden} className={`psl-playoff-leader-title${lineClass}`}>
          {season ? formatLifecyclePhase(season.lifecyclePhase) : "\u00a0"}
        </p>
        <p aria-hidden={lineHidden} className={`psl-playoff-leader-record${lineClass}`}>
          {season ? formatLifecyclePhase(season.status) : "\u00a0"}
        </p>
      </div>
      <div className="psl-playoff-actions">
        <button
          className="button psl-profile-sidebar-item psl-playoff-action-button"
          onClick={() => navigate(`/seasons/${encodeURIComponent(seasonId)}`)}
          type="button"
        >
          <ArrowLeft aria-hidden="true" size={18} />
          <span>Season overview</span>
        </button>
        <button
          aria-pressed={activeView === "bracket"}
          className="button psl-profile-sidebar-item psl-playoff-action-button"
          onClick={() =>
            navigate(`/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}`)
          }
          type="button"
        >
          <Trophy aria-hidden="true" size={18} />
          <span>Playoffs</span>
        </button>
        <button
          aria-hidden={allowRegularSeason ? undefined : true}
          aria-pressed={activeView === "regular-season"}
          className={`button psl-profile-sidebar-item psl-playoff-action-button${
            allowRegularSeason ? "" : " psl-loading-placeholder"
          }`}
          disabled={!allowRegularSeason}
          onClick={() =>
            navigate(`/seasons/${encodeURIComponent(seasonId)}/playoffs/${encodeURIComponent(playoffId)}/regular-season`)
          }
          type="button"
        >
          <ExternalLink aria-hidden="true" size={18} />
          <span>Regular Season</span>
        </button>
      </div>
    </aside>
  );
}

function SeedOrderEditor({
  bracket,
  onChange,
  participants,
  seedOrder
}: {
  bracket: PlayoffBracket;
  onChange: (seedOrder: string[]) => void;
  participants: SeasonParticipant[];
  seedOrder: string[];
}) {
  const seeds = sortedSeeds(bracket);
  const options = seedOptions(bracket, participants);
  const duplicates = duplicateSeedUserIds(seedOrder);

  return (
    <div className="psl-playoff-seed-editor">
      {seeds.map((seed, index) => {
        const selectedUserId = seedOrder[index] ?? seed.userId;
        return (
          <label className="psl-playoff-seed-select" key={seed.id}>
            <span>Seed {seed.seedNumber}</span>
            <span className="select is-fullwidth">
              <select
                aria-label={`Seed ${seed.seedNumber} player`}
                onChange={(event) =>
                  onChange(
                    seedOrder.map((currentUserId, seedIndex) =>
                      seedIndex === index ? event.target.value : currentUserId
                    )
                  )
                }
                value={selectedUserId}
              >
                {options.map((option) => (
                  <option key={option.userId} value={option.userId}>
                    {option.name}
                  </option>
                ))}
              </select>
            </span>
            {duplicates.has(selectedUserId) ? (
              <span className="help is-danger">Duplicate seed selection</span>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}

function PlayoffBracketSurface({
  bracket,
  participants,
  showArchiveStep,
  showMatchLinks = false
}: {
  bracket: PlayoffBracket;
  participants: PlayoffPlayer[];
  showArchiveStep: boolean;
  showMatchLinks?: boolean;
}) {
  const groupedMatches = groupMatchesByRound(bracket.matches);
  const byeSeeds = firstRoundByeSeeds(bracket);
  // A play-in takes the first playoff week, so the bracket's own rounds count from the next one.
  const playInRounds = bracket.matches.some((match) => match.bracketStage === PLAY_IN_STAGE) ? 1 : 0;
  return (
    <section className="psl-commissioner-panel psl-playoff-surface" aria-labelledby="playoff-bracket-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="playoff-bracket-heading">
            Bracket
          </h2>
          <p className="subtitle is-6">{bracket.size}-player full-placement playoff.</p>
        </div>
        <PlayoffStatusTags bracket={bracket} />
      </div>

      {byeSeeds.length > 0 ? (
        <div className="notification is-info is-light">{byeNotice(byeSeeds)}</div>
      ) : null}

      <FinalPlacements bracket={bracket} participants={participants} />

      <div className="psl-playoff-seed-list" aria-label="Playoff seeds">
        {sortedSeeds(bracket).map((seed) => (
          <span className="tag is-light" key={seed.id}>
            Seed {seed.seedNumber}: {participantName(seed.userId, participants)}
          </span>
        ))}
      </div>

      <div className="psl-playoff-round-list">
        {groupedMatches.map(([roundNumber, matches]) => (
          <article className="psl-playoff-round" key={roundNumber}>
            <h3 className="title is-6">
              {roundNumber <= playInRounds ? "Play-in" : `Round ${roundNumber - playInRounds}`}
            </h3>
            <div className="psl-playoff-match-list">
              {matches.map((match) => (
                <PlayoffMatchCard
                  bracket={bracket}
                  key={match.id}
                  match={match}
                  participants={participants}
                  showMatchLinks={showMatchLinks}
                />
              ))}
            </div>
          </article>
        ))}
      </div>

      {bracket.status === "finalized" && showArchiveStep ? (
        <div className="notification is-success is-light">
          Next: archive the season in the Commissioner portal
        </div>
      ) : null}
    </section>
  );
}

function PlayoffMatchCard({
  bracket,
  match,
  participants,
  showMatchLinks
}: {
  bracket: PlayoffBracket;
  match: PlayoffMatch;
  participants: PlayoffPlayer[];
  showMatchLinks: boolean;
}) {
  const playerOne = match.playerOneUserId
    ? participantName(match.playerOneUserId, participants)
    : placeholderForSeed(match.playerOneSeedNumber);
  const playerTwo = match.playerTwoUserId
    ? participantName(match.playerTwoUserId, participants)
    : placeholderForSeed(match.playerTwoSeedNumber);
  const matchLabel = `${playerOne} vs ${playerTwo}`;
  const winnerName = match.winnerUserId ? participantName(match.winnerUserId, participants) : null;

  return (
    <article className="psl-playoff-match">
      <div>
        <h4>{match.label}</h4>
        <p className="psl-playoff-match-players">{matchLabel}</p>
        <p>
          {formatLifecyclePhase(match.bracketStage)}
          {winnerName
            ? ` - Winner: ${winnerName}`
            : match.resultStatus === "entered"
              ? " - Awaiting confirmation"
              : " - Result pending"}
        </p>
        {match.winnerPlace ? <p>{`Winner earns ${placementLabel(match.winnerPlace)}.`}</p> : null}
        {match.loserPlace ? <p>{`Loser earns ${placementLabel(match.loserPlace)}.`}</p> : null}
      </div>
      {showMatchLinks && match.matchId && bracket.status !== "draft" ? (
        <Link
          aria-label={`Open playoff match ${matchLabel}`}
          className="button is-small is-light"
          to={`/seasons/${encodeURIComponent(bracket.seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
        >
          Open match
        </Link>
      ) : null}
    </article>
  );
}

function FinalPlacements({
  bracket,
  participants
}: {
  bracket: PlayoffBracket;
  participants: PlayoffPlayer[];
}) {
  const placements = sortedSeeds(bracket).filter((seed) => seed.finalPlace !== null);
  if (placements.length === 0) {
    return (
      <div className="notification is-light">
        Placement slots are visible now and fill as playoff results resolve.
      </div>
    );
  }

  return (
    <section className="psl-playoff-placements" aria-labelledby="playoff-placements-heading">
      <h3 className="title is-6" id="playoff-placements-heading">
        Final placements
      </h3>
      <ol>
        {placements.map((seed) => (
          <li key={seed.id}>
            {placementLabel(seed.finalPlace ?? seed.seedNumber, seed.finalLabel)}: {" "}
            {participantName(seed.userId, participants)}
          </li>
        ))}
      </ol>
    </section>
  );
}

function PlayoffStatusTags({ bracket }: { bracket: PlayoffBracket }) {
  const statusClass =
    bracket.status === "finalized"
      ? "tag is-success is-light"
      : bracket.status === "published"
        ? "tag is-info is-light"
        : "tag is-warning is-light";
  return (
    <div className="tags">
      <span className={statusClass}>{formatLifecyclePhase(bracket.status)}</span>
      <span className="tag is-light">{bracket.size} players</span>
    </div>
  );
}

function seedOrderFromBracket(bracket: PlayoffBracket | null): string[] {
  return bracket ? sortedSeeds(bracket).map((seed) => seed.userId) : [];
}

function sortedSeeds(bracket: PlayoffBracket): PlayoffSeed[] {
  return [...bracket.seeds].sort((first, second) => first.seedNumber - second.seedNumber);
}

function seedOptions(
  bracket: PlayoffBracket,
  participants: SeasonParticipant[]
): Array<{ name: string; userId: string }> {
  const activeParticipants = participants
    .filter((participant) => participant.status === "active")
    .map((participant) => ({
      name: playerName(participant.user),
      userId: participant.user.id
    }));
  const knownUserIds = new Set(activeParticipants.map((participant) => participant.userId));
  const seedParticipants = sortedSeeds(bracket)
    .filter((seed) => !knownUserIds.has(seed.userId))
    .map((seed) => ({ name: `Seed ${seed.seedNumber} participant`, userId: seed.userId }));
  return [...activeParticipants, ...seedParticipants];
}

function hasValidSeedOrder(seedOrder: string[], bracket: PlayoffBracket | null): boolean {
  if (!bracket || bracket.status !== "draft" || seedOrder.length !== bracket.seeds.length) {
    return false;
  }
  return duplicateSeedUserIds(seedOrder).size === 0 && seedOrder.every(Boolean);
}

function duplicateSeedUserIds(seedOrder: string[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const userId of seedOrder) {
    if (seen.has(userId)) {
      duplicates.add(userId);
    }
    seen.add(userId);
  }
  return duplicates;
}

// Why the season can't be finalized yet, by the server's rule; null when it can.
function finalizeBlockedReason(bracket: PlayoffBracket): string | null {
  const placementMatches = bracket.matches.filter(
    (match) => match.winnerPlace !== null || match.loserPlace !== null
  );
  if (placementMatches.length === 0) {
    return "This bracket has no placement matches, so the season can't be finalized.";
  }
  const left = placementMatches.filter((match) => !match.winnerUserId).length;
  return left > 0
    ? `Opens when every place is decided: ${countLabel(left, "placement match", "placement matches")} left.`
    : null;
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

function participantName(userId: string, participants: PlayoffPlayer[]): string {
  const participant = participants.find((item) => item.user.id === userId);
  return slotPlayerName(participant?.user);
}

function snapshotMatchSummary(
  match: RegularSeasonSnapshot["matches"][number],
  participants: RegularSeasonSnapshot["participants"]
): string {
  // A player missing from the snapshot's participants keeps the stored username (#496).
  const nameOf = (userId: string | null, username: string | null, fallback: string) => {
    const participant = participants.find((candidate) => candidate.id === userId);
    return participant ? playerName(participant) : (username ?? fallback);
  };
  if (match.isBye) {
    return `${nameOf(match.byeUserId, match.byeUsername, "A player")} had a bye.`;
  }
  const playerOne = nameOf(match.playerOneUserId, match.playerOneUsername, "TBD");
  const playerTwo = nameOf(match.playerTwoUserId, match.playerTwoUsername, "TBD");
  const games =
    match.playerOneGameWins !== null && match.playerTwoGameWins !== null
      ? ` ${winnerFirstScore(
          match.winnerUserId,
          match.playerTwoUserId,
          match.playerOneGameWins,
          match.playerTwoGameWins
        )}`
      : "";
  if (match.winnerUsername) {
    // The loser is picked by user id: two players can share a display name.
    const loser = match.winnerUserId === match.playerOneUserId ? playerTwo : playerOne;
    return `${nameOf(match.winnerUserId, match.winnerUsername, "TBD")} defeated ${loser}${games}.`;
  }
  return `${playerOne} vs ${playerTwo} remained ${formatLifecyclePhase(match.status)}.`;
}

function placeholderForSeed(seedNumber: number | null): string {
  return seedNumber ? `Seed ${seedNumber}` : "TBD";
}

function placementLabel(place: number, backendLabel?: string | null): string {
  if (backendLabel) {
    return backendLabel;
  }
  if (place === 1) {
    return "Champion";
  }
  if (place === 2) {
    return "Runner-up";
  }
  if (place === 3) {
    return "3rd place";
  }
  if (place === 4) {
    return "4th place";
  }
  return `${place}th place`;
}

import {
  ArrowLeft,
  Crown,
  ExternalLink,
  RefreshCcw,
  Rocket,
  Save,
  Trophy,
  Wand2
} from "lucide-react";
import { useContext, useEffect, useMemo, useState } from "react";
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
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "../seasons/seasonErrors";

interface PlayoffPanelProps {
  participants: SeasonParticipant[];
  season: SeasonDetail;
}

export function CommissionerPlayoffSection({ participants, season }: PlayoffPanelProps) {
  const [bracket, setBracket] = useState<PlayoffBracket | null>(null);
  const [seedOrder, setSeedOrder] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isApproveDialogOpen, setIsApproveDialogOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadOptionalPlayoffBracket(season.id)
      .then((loadedBracket) => {
        if (isMounted) {
          setBracket(loadedBracket);
          setSeedOrder(seedOrderFromBracket(loadedBracket));
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load the playoff bracket."));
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
  }, [season.id]);

  async function mutateBracket(action: () => Promise<PlayoffBracket>, message: string) {
    setError(null);
    setSuccess(null);
    setIsMutating(true);
    try {
      const nextBracket = await action();
      setBracket(nextBracket);
      setSeedOrder(seedOrderFromBracket(nextBracket));
      setSuccess(message);
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not update the playoff bracket."));
    } finally {
      setIsMutating(false);
    }
  }

  async function handleGenerate() {
    await mutateBracket(() => generatePlayoffBracket(season.id), "Draft playoff bracket generated.");
  }

  async function handleSaveSeedOrder() {
    if (!hasValidSeedOrder(seedOrder, bracket)) {
      setError("Choose each playoff seed exactly once before saving.");
      setSuccess(null);
      return;
    }
    await mutateBracket(() => adjustDraftPlayoffSeeds(season.id, seedOrder), "Draft seed order saved.");
  }

  async function handleApprove() {
    setIsApproveDialogOpen(false);
    await mutateBracket(
      () => publishPlayoffBracket(season.id),
      "Playoffs approved and the regular season is complete."
    );
  }

  async function handleFinalize() {
    await mutateBracket(() => finalizePlayoffBracket(season.id), "Season finalized.");
  }

  async function handleReopen() {
    await mutateBracket(() => reopenPlayoffBracket(season.id), "Playoff approval reopened.");
  }

  const canSaveSeedOrder = hasValidSeedOrder(seedOrder, bracket);
  const canFinalize = bracket?.status === "published" && placementMatchesResolved(bracket);

  return (
    <div className="psl-commissioner-section-stack">
      <section className="psl-commissioner-panel" aria-labelledby="commissioner-playoffs-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="commissioner-playoffs-heading">
              Playoffs
            </h2>
            <p className="subtitle is-6">
              Generate, review, approve, finalize, and reopen the season bracket.
            </p>
          </div>
          {bracket ? <PlayoffStatusTags bracket={bracket} /> : null}
        </div>

        {error ? <div className="notification is-warning is-light">{error}</div> : null}
        {success ? (
          <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
            {success}
          </ToastNotification>
        ) : null}

        {!isLoading && !bracket ? (
          <div className="psl-playoff-empty">
            <div className="notification is-light">No playoff bracket yet.</div>
            <button
              className="button is-primary"
              disabled={isMutating}
              onClick={handleGenerate}
              type="button"
            >
              <Wand2 aria-hidden="true" size={18} />
              <span>Generate playoff bracket</span>
            </button>
          </div>
        ) : null}

        {bracket ? (
          <div className="psl-playoff-manager-actions">
            {bracket.status === "draft" ? (
              <button
                className="button is-primary"
                disabled={isMutating}
                onClick={() => setIsApproveDialogOpen(true)}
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
                  disabled={isMutating || !canFinalize}
                  onClick={handleFinalize}
                  type="button"
                >
                  <Crown aria-hidden="true" size={18} />
                  <span>Finalize season</span>
                </button>
                <button
                  className="button is-light"
                  disabled={isMutating}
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
      </section>

      {bracket?.status === "draft" ? (
        <section className="psl-commissioner-panel" aria-labelledby="playoff-seed-editor-heading">
          <div className="psl-section-header">
            <div>
              <h2 className="title is-5" id="playoff-seed-editor-heading">
                Draft bracket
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

      {bracket ? <PlayoffBracketSurface bracket={bracket} participants={participants} showMatchLinks /> : null}

      <ConfirmationDialog
        actions={
          <>
            <button className="button is-light" onClick={() => setIsApproveDialogOpen(false)} type="button">
              Keep reviewing
            </button>
            <button className="button is-primary" onClick={() => void handleApprove()} type="button">
              Approve Playoffs & Complete Regular Season
            </button>
          </>
        }
        closeAriaLabel="Close approval confirmation"
        headingId="commissioner-playoff-approval-heading"
        isOpen={isApproveDialogOpen}
        onClose={() => setIsApproveDialogOpen(false)}
        title="Approve Playoffs & Complete Regular Season"
      >
        <p>
          This publishes the bracket, freezes the regular-season snapshot, and opens the dedicated
          playoff route for this season.
        </p>
      </ConfirmationDialog>
    </div>
  );
}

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
  const [success, setSuccess] = useState<string | null>(null);
  const [isApproveDialogOpen, setIsApproveDialogOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);

  useEffect(() => {
    if (!seasonId || !playoffId) {
      setError("We could not determine which playoff to load.");
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);

    void Promise.all([
      loadSeason(seasonId),
      loadSeasonParticipants(seasonId, { limit: 50, offset: 0 }),
      loadPlayoffBracketById(seasonId, playoffId)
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
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this playoff page."));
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
  }, [playoffId, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  if (!season && !error) {
    return (
      <section aria-busy={isLoading} className="section psl-page-section">
        <div className="psl-playoff-page-shell">
          <section className="box psl-tool-panel" />
        </div>
      </section>
    );
  }

  if (!season || !bracket || error) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">{error ?? "We could not load playoffs."}</div>
      </section>
    );
  }

  const currentSeason = season;
  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const canManage = isAdmin || currentSeason.currentUserRole === "commissioner";
  const canSaveSeedOrder = hasValidSeedOrder(seedOrder, bracket);
  const canFinalize = bracket.status === "published" && placementMatchesResolved(bracket);

  if (!canManage && bracket.status === "draft") {
    return (
      <section className="section psl-page-section">
        <div className="psl-season-playoff-page">
          <PlayoffSidebar activeView="bracket" allowRegularSeason={false} playoffId={bracket.id} season={season} />

          <div className="psl-playoff-main-column">
            <section className="psl-commissioner-panel" aria-labelledby="playoff-page-heading">
              <div className="psl-section-header">
                <div>
                  <h1 className="title is-4" id="playoff-page-heading">
                    Playoffs
                  </h1>
                  <p className="subtitle is-6">Published playoff bracket and final placements.</p>
                </div>
              </div>
              <p>Playoff bracket is not published yet.</p>
            </section>
          </div>
        </div>
      </section>
    );
  }

  async function mutateBracket(action: () => Promise<PlayoffBracket>, message: string) {
    setError(null);
    setSuccess(null);
    setIsMutating(true);
    try {
      const nextBracket = await action();
      setBracket(nextBracket);
      setSeedOrder(seedOrderFromBracket(nextBracket));
      setSuccess(message);
      navigate(`/seasons/${encodeURIComponent(currentSeason.id)}/playoffs/${encodeURIComponent(nextBracket.id)}`, {
        replace: true
      });
    } catch (caught) {
      setError(safePlayoffMutationError(caught, "We could not update this playoff page."));
    } finally {
      setIsMutating(false);
    }
  }

  async function handleSaveSeedOrder() {
    if (!hasValidSeedOrder(seedOrder, bracket)) {
      setError("Choose each playoff seed exactly once before saving.");
      setSuccess(null);
      return;
    }
    await mutateBracket(() => adjustDraftPlayoffSeeds(currentSeason.id, seedOrder), "Draft seed order saved.");
  }

  async function handleApprove() {
    setIsApproveDialogOpen(false);
    await mutateBracket(
      () => publishPlayoffBracket(currentSeason.id),
      "Playoffs approved and the regular season is complete."
    );
  }

  async function handleFinalize() {
    await mutateBracket(() => finalizePlayoffBracket(currentSeason.id), "Season finalized.");
  }

  async function handleReopen() {
    await mutateBracket(() => reopenPlayoffBracket(currentSeason.id), "Playoff approval reopened.");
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
        />

        <div className="psl-playoff-main-column">
          {success ? (
            <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
              {success}
            </ToastNotification>
          ) : null}
          {error ? <div className="notification is-warning is-light">{error}</div> : null}

          <section className="psl-commissioner-panel" aria-labelledby="playoff-page-heading">
            <div className="psl-section-header">
              <div>
                <h1 className="title is-4" id="playoff-page-heading">
                  Playoffs
                </h1>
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
                    className="button is-primary"
                    disabled={isMutating}
                    onClick={() => setIsApproveDialogOpen(true)}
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
                      disabled={isMutating || !canFinalize}
                      onClick={() => void handleFinalize()}
                      type="button"
                    >
                      <Crown aria-hidden="true" size={18} />
                      <span>Finalize season</span>
                    </button>
                    <button
                      className="button is-light"
                      disabled={isMutating}
                      onClick={() => void handleReopen()}
                      type="button"
                    >
                      <RefreshCcw aria-hidden="true" size={18} />
                      <span>Reopen playoff approval</span>
                    </button>
                  </>
                ) : null}
              </div>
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
                  onClick={() => void handleSaveSeedOrder()}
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

          <PlayoffBracketSurface bracket={bracket} participants={participants} showMatchLinks />
        </div>
      </div>

      <ConfirmationDialog
        actions={
          <>
            <button className="button is-light" onClick={() => setIsApproveDialogOpen(false)} type="button">
              Keep reviewing
            </button>
            <button className="button is-primary" onClick={() => void handleApprove()} type="button">
              Approve Playoffs & Complete Regular Season
            </button>
          </>
        }
        closeAriaLabel="Close approval confirmation"
        headingId="playoff-approval-heading"
        isOpen={isApproveDialogOpen}
        onClose={() => setIsApproveDialogOpen(false)}
        title="Approve Playoffs & Complete Regular Season"
      >
        <p>
          This publishes the playoff bracket, freezes the regular-season snapshot, and moves
          members onto the dedicated playoff page. You can reopen playoff approval only before
          playoff results or submissions are recorded.
        </p>
      </ConfirmationDialog>
    </section>
  );
}

function safePlayoffMutationError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError && error.code === "playoff_result_activity_started") {
    return "Playoff approval cannot be reopened after playoff results or submissions are recorded.";
  }

  return safeSeasonError(error, fallback);
}

export function RegularSeasonSnapshotPage() {
  const { playoffId, seasonId } = useParams();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [snapshot, setSnapshot] = useState<RegularSeasonSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!seasonId || !playoffId) {
      setError("We could not determine which playoff snapshot to load.");
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);

    void Promise.all([loadSeason(seasonId), loadRegularSeasonSnapshotForPlayoff(seasonId, playoffId)])
      .then(([loadedSeason, loadedSnapshot]) => {
        if (!isMounted) {
          return;
        }
        setSeason(loadedSeason);
        setSnapshot(loadedSnapshot);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load the frozen regular-season summary."));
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
  }, [playoffId, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  if (!season && !error) {
    return (
      <section aria-busy={isLoading} className="section psl-page-section">
        <div className="box psl-tool-panel" />
      </section>
    );
  }

  if (!season || !snapshot || error) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          {error ?? "We could not load the frozen regular-season summary."}
        </div>
      </section>
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="psl-season-playoff-page">
        <PlayoffSidebar activeView="regular-season" allowRegularSeason playoffId={playoffId ?? ""} season={season} />

        <div className="psl-playoff-main-column">
          <section className="psl-commissioner-panel" aria-labelledby="regular-season-page-heading">
            <div className="psl-section-header">
              <div>
                <h1 className="title is-4" id="regular-season-page-heading">
                  Regular Season
                </h1>
                <p className="subtitle is-6">Frozen snapshot captured {snapshot.capturedAt}</p>
              </div>
            </div>

            <div className="psl-commissioner-metrics">
              <article className="psl-commissioner-metric">
                <p>Finalized</p>
                <p>{snapshot.season.regularSeasonFinalizedAt ?? "Not captured"}</p>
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
                    <h4>{`Seed #${seed.seedNumber}`}</h4>
                    <p>{snapshotDisplayName(seed.displayName, seed.username)}</p>
                  </div>
                  <div>
                    <h4>{seed.matchRecord}</h4>
                    <p>{`${seed.totalPoints} points`}</p>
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
                      <th scope="row">{snapshotDisplayName(row.displayName, row.username)}</th>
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
                    <strong>{match.roundLabel ?? `Round ${match.roundNumber ?? "-"}`}</strong>
                    <p>{snapshotMatchSummary(match)}</p>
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

export function MemberPlayoffPanel({ participants, season }: PlayoffPanelProps) {
  const [bracket, setBracket] = useState<PlayoffBracket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(season.status !== "draft" && season.userIsParticipant);

  useEffect(() => {
    if (season.status === "draft" || !season.userIsParticipant) {
      setBracket(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadOptionalPlayoffBracket(season.id)
      .then((loadedBracket) => {
        if (isMounted) {
          setBracket(loadedBracket);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load playoffs."));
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
  }, [season.id, season.status, season.userIsParticipant]);

  return (
    <article className="psl-season-module-card psl-season-playoff-card">
      <Trophy aria-hidden="true" size={22} />
      <div className="psl-season-playoff-content">
        <h3 className="title is-6">Playoffs</h3>
  
        {error ? <p>{error}</p> : null}
        {!isLoading && !error && !bracket ? <p>No published playoff bracket yet.</p> : null}
        {!isLoading && !error && bracket ? (
          <>
            <PlayoffBracketSurface bracket={bracket} compact participants={participants} showMatchLinks />
            <div className="buttons mt-3">
              <Link
                className="button is-light is-small"
                to={`/seasons/${encodeURIComponent(season.id)}/playoffs/${encodeURIComponent(bracket.id)}`}
              >
                Open playoff page
              </Link>
            </div>
          </>
        ) : null}
      </div>
    </article>
  );
}

function PlayoffSidebar({
  activeView,
  allowRegularSeason,
  playoffId,
  season
}: {
  activeView: "bracket" | "regular-season";
  allowRegularSeason: boolean;
  playoffId: string;
  season: SeasonDetail;
}) {
  const navigate = useNavigate();

  return (
    <aside className="box psl-playoff-leader-sidebar">
      <div className="psl-playoff-leader-copy">
        <h2 className="title is-4">{season.name}</h2>
        <p className="psl-playoff-leader-title">{formatLifecyclePhase(season.lifecyclePhase)}</p>
        <p className="psl-playoff-leader-record">{formatLifecyclePhase(season.status)}</p>
      </div>
      <div className="psl-playoff-actions">
        <button
          className="button psl-profile-sidebar-item psl-playoff-action-button"
          onClick={() => navigate(`/seasons/${encodeURIComponent(season.id)}`)}
          type="button"
        >
          <ArrowLeft aria-hidden="true" size={18} />
          <span>Season overview</span>
        </button>
        <button
          aria-pressed={activeView === "bracket"}
          className="button psl-profile-sidebar-item psl-playoff-action-button"
          onClick={() =>
            navigate(`/seasons/${encodeURIComponent(season.id)}/playoffs/${encodeURIComponent(playoffId)}`)
          }
          type="button"
        >
          <Trophy aria-hidden="true" size={18} />
          <span>Playoffs</span>
        </button>
        {allowRegularSeason ? (
          <button
            aria-pressed={activeView === "regular-season"}
            className="button psl-profile-sidebar-item psl-playoff-action-button"
            onClick={() =>
              navigate(
                `/seasons/${encodeURIComponent(season.id)}/playoffs/${encodeURIComponent(playoffId)}/regular-season`
              )
            }
            type="button"
          >
            <ExternalLink aria-hidden="true" size={18} />
            <span>Regular Season</span>
          </button>
        ) : null}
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
  compact = false,
  participants,
  showMatchLinks = false
}: {
  bracket: PlayoffBracket;
  compact?: boolean;
  participants: SeasonParticipant[];
  showMatchLinks?: boolean;
}) {
  const groupedMatches = groupMatchesByRound(bracket.matches);
  const hasSixPlayerByes = bracket.size === 6;
  return (
    <section
      className={compact ? "psl-playoff-surface is-compact" : "psl-commissioner-panel psl-playoff-surface"}
      aria-labelledby={compact ? undefined : "playoff-bracket-heading"}
    >
      {!compact ? (
        <div className="psl-section-header">
          <div>
            <h2 className="title is-5" id="playoff-bracket-heading">
              Bracket
            </h2>
            <p className="subtitle is-6">{bracket.size}-player full-placement playoff.</p>
          </div>
          <PlayoffStatusTags bracket={bracket} />
        </div>
      ) : null}

      {hasSixPlayerByes ? (
        <div className="notification is-info is-light">Seeds 1 and 2 have first-round byes.</div>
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
            <h4 className="title is-6">Round {roundNumber}</h4>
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

      {bracket.status === "finalized" ? (
        <div className="notification is-success is-light">
          Archive eligibility can now be reviewed from season lifecycle controls.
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
  participants: SeasonParticipant[];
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
        <h5>{match.label}</h5>
        <p className="psl-playoff-match-players">{matchLabel}</p>
        <p>
          {formatLifecyclePhase(match.bracketStage)}
          {winnerName ? ` - Winner: ${winnerName}` : " - Result pending"}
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
  participants: SeasonParticipant[];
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
      <h4 className="title is-6" id="playoff-placements-heading">
        Final placements
      </h4>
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

async function loadOptionalPlayoffBracket(seasonId: string): Promise<PlayoffBracket | null> {
  try {
    return await loadPlayoffBracket(seasonId);
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "playoff_not_found") {
      return null;
    }
    throw caught;
  }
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
      name: participant.user.displayName ?? participant.user.username,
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

function placementMatchesResolved(bracket: PlayoffBracket): boolean {
  const placementMatches = bracket.matches.filter(
    (match) => match.winnerPlace !== null || match.loserPlace !== null
  );
  return placementMatches.length > 0 && placementMatches.every((match) => match.winnerUserId);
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

function participantName(userId: string, participants: SeasonParticipant[]): string {
  const participant = participants.find((item) => item.user.id === userId);
  return participant?.user.displayName ?? participant?.user.username ?? "TBD";
}

function snapshotDisplayName(displayName: string | null, username: string): string {
  return displayName ?? username;
}

function snapshotMatchSummary(match: RegularSeasonSnapshot["matches"][number]): string {
  if (match.isBye) {
    return `${match.byeUsername ?? "A player"} had a bye.`;
  }
  const playerOne = match.playerOneUsername ?? "TBD";
  const playerTwo = match.playerTwoUsername ?? "TBD";
  const games =
    match.playerOneGameWins !== null && match.playerTwoGameWins !== null
      ? ` ${match.playerOneGameWins}-${match.playerTwoGameWins}`
      : "";
  if (match.winnerUsername) {
    return `${match.winnerUsername} defeated ${match.winnerUsername === playerOne ? playerTwo : playerOne}${games}.`;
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

function formatDateRange(start: string | null, end: string | null): string {
  return `${start ?? "TBD"} to ${end ?? "TBD"}`;
}

function formatLifecyclePhase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

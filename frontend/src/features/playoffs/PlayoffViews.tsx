import {
  Crown,
  RefreshCcw,
  Rocket,
  Save,
  Trophy,
  Wand2
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  PlayoffBracket,
  PlayoffMatch,
  PlayoffSeed,
  SeasonDetail,
  SeasonParticipant,
  adjustDraftPlayoffSeeds,
  finalizePlayoffBracket,
  generatePlayoffBracket,
  loadPlayoffBracket,
  publishPlayoffBracket,
  reopenPlayoffBracket
} from "../../api/seasons";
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
    await mutateBracket(
      () => adjustDraftPlayoffSeeds(season.id, seedOrder),
      "Draft seed order saved."
    );
  }

  async function handlePublish() {
    await mutateBracket(() => publishPlayoffBracket(season.id), "Playoff bracket published.");
  }

  async function handleFinalize() {
    await mutateBracket(() => finalizePlayoffBracket(season.id), "Season finalized.");
  }

  async function handleReopen() {
    await mutateBracket(() => reopenPlayoffBracket(season.id), "Season reopened before archive.");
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
              Generate, review, publish, finalize, and reopen the season bracket.
            </p>
          </div>
          {bracket ? <PlayoffStatusTags bracket={bracket} /> : null}
        </div>

        {isLoading ? (
          <div className="notification is-info is-light" role="status">
            Loading playoff bracket...
          </div>
        ) : null}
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
                onClick={handlePublish}
                type="button"
              >
                <Rocket aria-hidden="true" size={18} />
                <span>Publish bracket</span>
              </button>
            ) : null}
            {bracket.status === "published" ? (
              <button
                className="button is-primary"
                disabled={isMutating || !canFinalize}
                onClick={handleFinalize}
                type="button"
              >
                <Crown aria-hidden="true" size={18} />
                <span>Finalize season</span>
              </button>
            ) : null}
            {bracket.status === "finalized" ? (
              <button
                className="button is-light"
                disabled={isMutating}
                onClick={handleReopen}
                type="button"
              >
                <RefreshCcw aria-hidden="true" size={18} />
                <span>Reopen season before archive</span>
              </button>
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
              <p className="subtitle is-6">Seed adjustments stay draft-only until publish.</p>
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

      {bracket ? (
        <PlayoffBracketSurface bracket={bracket} participants={participants} showMatchLinks />
      ) : null}
    </div>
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
        {isLoading ? <p role="status">Loading playoffs...</p> : null}
        {error ? <p>{error}</p> : null}
        {!isLoading && !error && !bracket ? <p>No published playoff bracket yet.</p> : null}
        {!isLoading && !error && bracket ? (
          <PlayoffBracketSurface bracket={bracket} compact participants={participants} showMatchLinks />
        ) : null}
      </div>
    </article>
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
        {match.winnerPlace ? (
          <p>{`Winner earns ${placementLabel(match.winnerPlace)}.`}</p>
        ) : null}
        {match.loserPlace ? <p>{`Loser earns ${placementLabel(match.loserPlace)}.`}</p> : null}
      </div>
      {showMatchLinks && match.matchId && bracket.status !== "draft" ? (
        <Link
          aria-label={`Open playoff match ${matchLabel}`}
          className="button is-small is-light"
          to={`/seasons/${encodeURIComponent(bracket.seasonId)}/matches/${encodeURIComponent(
            match.matchId
          )}`}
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
            {placementLabel(seed.finalPlace ?? seed.seedNumber, seed.finalLabel)}:{" "}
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

function formatLifecyclePhase(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

import { Trophy } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import {
  loadMatchResult,
  type MatchResult,
  type PlayoffBracket,
  type PlayoffMatch,
  type SeasonParticipant
} from "../../api/seasons";
import { ordinal } from "../../app/formatCount";
import { formatMatchDate, formatMatchMoment, formatShortDate, formatShortRange } from "../../app/formatTime";
import { slotPlayerName } from "../../app/playerName";
import { todayDateString } from "../../app/sandboxClock";
import { pendingEntry } from "../results/matchStep";
import {
  type BracketCell,
  type BracketColumnHead,
  type BracketLayout,
  type BracketTier,
  bracketLayout,
  bracketRounds,
  currentRoundNumber,
  PLAY_IN_STAGE,
  slotSource
} from "./playoffBracketLayout";

// A bracket names its players from the season's people; the season page has only their standings (#705).
export type PlayoffPlayer = Pick<SeasonParticipant, "user">;

// What every part of the page reads: the bracket, its players' names and who is looking.
export interface BracketView {
  bracket: PlayoffBracket;
  nameOf: (userId: string) => string;
  // The results waiting for an answer that this viewer may know the entrant of, by match.
  pendingResults: Map<string, MatchResult>;
  viewerId: string | null;
}

export function playerNames(players: PlayoffPlayer[]): (userId: string) => string {
  const users = new Map(players.map(({ user }) => [user.id, user]));
  return (userId) => slotPlayerName(users.get(userId));
}

export function playsIn(match: PlayoffMatch, userId: string | null): boolean {
  return userId !== null && (match.playerOneUserId === userId || match.playerTwoUserId === userId);
}

export function playoffMatchPath(bracket: PlayoffBracket, matchId: string): string {
  return `/seasons/${encodeURIComponent(bracket.seasonId)}/matches/${encodeURIComponent(matchId)}`;
}

// A final's places: Champion, Runner-up, then 3rd, 4th.
export function placeName(place: number): string {
  return place === 1 ? "Champion" : place === 2 ? "Runner-up" : ordinal(place);
}

// The bracket doesn't say who entered a result: only its two players and the season's managers may know (#494, D-254).
// For their matches this reads it from the match, as the match page does. A result that waits for nobody any more moved
// on after the bracket was read: superseded lists each one once, for the page to read the bracket again.
export function usePendingResults(
  bracket: PlayoffBracket | null,
  viewerId: string | null,
  canManage: boolean
): { pendingResults: Map<string, MatchResult>; superseded: string[] } {
  const [pendingResults, setPendingResults] = useState<Map<string, MatchResult>>(new Map());
  const [superseded, setSuperseded] = useState<string[]>([]);
  const seasonId = bracket?.seasonId;
  const matchIds =
    bracket?.matches
      .filter((match) => match.resultStatus === "entered" && (canManage || playsIn(match, viewerId)))
      .flatMap((match) => match.matchId ?? [])
      .join() ?? "";
  useEffect(() => {
    if (!seasonId || !matchIds) {
      return;
    }
    let isCurrent = true;
    for (const matchId of matchIds.split(",")) {
      loadMatchResult(seasonId, matchId).then(
        (result) => {
          if (!isCurrent) {
            return;
          }
          if (result && pendingEntry(result)) {
            setPendingResults((current) => new Map(current).set(matchId, result));
            return;
          }
          // An entry read before may have been withdrawn since.
          setPendingResults((current) => new Map([...current].filter(([id]) => id !== matchId)));
          const key = [matchId, result?.id, result?.attemptNumber, result?.status].join(" ");
          setSuperseded((current) => (current.includes(key) ? current : [...current, key]));
        },
        // The match keeps the neutral wording.
        () => undefined
      );
    }
    return () => {
      isCurrent = false;
    };
  }, [matchIds, seasonId]);
  return { pendingResults, superseded };
}

// The Championship in the center with each round out to the sides, and the placement matches under it on the same
// columns (#746).
export function BracketGrid({ view }: { view: BracketView }) {
  const layout = bracketLayout(view.bracket.matches);
  const today = todayDateString();
  return (
    <div className="psl-playoff-tree-scroll">
      <div
        className={`psl-playoff-tree${layout.columns === 1 ? " is-one-column" : ""}${layout.columns > 5 ? " is-wide" : ""}`}
        style={{ "--psl-playoff-sides": (layout.columns - 1) / 2 } as CSSProperties}
      >
        {layout.tiers.map((tier) => (
          <div className="psl-playoff-tier" key={tier.key}>
            {tier.heads.length > 0 ? (
              <TierHeads columns={layout.columns} isPublished={view.bracket.status === "published"} tier={tier} today={today} />
            ) : null}
            <div className={tierClass(tier)} style={{ "--psl-playoff-rows": tier.rows } as CSSProperties}>
              {tier.cells.map((cell) => (
                <BracketCellView cell={cell} key={`${cell.kind}-${cell.match.id}`} view={view} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function tierClass(tier: BracketTier): string {
  const matches = tier.cells.flatMap((cell) => (cell.kind === "match" ? [cell] : []));
  const shape = matches.some((cell) => cell.companion) ? " has-pair" : matches.some((cell) => cell.side) ? " is-tree" : "";
  return `psl-playoff-tier-body${shape}`;
}

function TierHeads({
  columns,
  isPublished,
  tier,
  today
}: {
  columns: number;
  isPublished: boolean;
  tier: BracketTier;
  today: string;
}) {
  return (
    <div className="psl-playoff-tier-heads">
      {Array.from({ length: columns }, (_, index) => {
        const head = tier.heads.find((candidate) => candidate.column === index + 1);
        const isNow =
          isPublished &&
          !!head?.startDate &&
          !!head.endDate &&
          head.startDate <= today &&
          today <= head.endDate;
        return (
          <span className={isNow ? "is-now" : undefined} key={index}>
            {head ? (
              <>
                <b>{head.name}</b>
                <small>{`${headNote(head, tier)}${isNow ? " · now" : ""}`}</small>
              </>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

// A round's days; the play-in loser's place says once it's decided.
function headNote(head: BracketColumnHead, tier: BracketTier): string {
  const place = tier.cells.find((cell) => cell.kind === "place" && cell.column === head.column);
  if (place?.match.loserUserId) {
    return "Decided";
  }
  return (
    (place
      ? formatShortRange(place.match.roundStartDate, place.match.roundEndDate)
      : formatShortRange(head.startDate, head.endDate)) ?? ""
  );
}

function BracketCellView({ cell, view }: { cell: BracketCell; view: BracketView }) {
  const style = { gridColumn: cell.column, gridRow: `${cell.row} / span ${cell.rowSpan}` };
  if (cell.kind === "place") {
    const { label, loserUserId } = cell.match;
    return (
      <div className="psl-playoff-cell" style={style}>
        <div className="psl-playoff-place">
          <span className="psl-playoff-place-name">{`${ordinal(cell.place)} Place`}</span>
          <b className={loserUserId ? undefined : "is-open"}>{loserUserId ? view.nameOf(loserUserId) : `${label} loser`}</b>
          {loserUserId ? <span>Lost the play-in</span> : null}
        </div>
      </div>
    );
  }
  const classes = [
    "psl-playoff-cell",
    cell.side ? `is-${cell.side}` : "",
    cell.link ? `links-${cell.link}` : "",
    cell.hasFeeder ? "has-feeder" : "",
    cell.companion ? "is-pair" : ""
  ];
  return (
    <div className={classes.filter(Boolean).join(" ")} style={style}>
      <div className="psl-playoff-slot">
        {cell.match.winnerPlace === 1 ? (
          <div className="psl-playoff-center">
            <span aria-hidden="true" className="psl-playoff-crown">
              <Trophy size={16} /> Champion
            </span>
            <MatchBox match={cell.match} view={view} />
          </div>
        ) : (
          <MatchBox match={cell.match} view={view} />
        )}
      </div>
      {cell.companion ? (
        <div className="psl-playoff-slot">
          <MatchBox match={cell.companion} view={view} />
        </div>
      ) : null}
    </div>
  );
}

// The phone's bracket: a switcher over the rounds, opening on the current one, and that round's matches.
export function BracketRounds({ view }: { view: BracketView }) {
  const { matches } = view.bracket;
  const [chosen, setChosen] = useState<string | null>(null);
  const layout: BracketLayout = bracketLayout(matches);
  const rounds = bracketRounds(matches, layout);
  const current = currentRoundNumber(matches, todayDateString());
  const opening = rounds.find((round) => round.matches.some((match) => match.roundNumber === current)) ?? rounds[0];
  const shown = rounds.find((round) => round.key === chosen) ?? opening;
  return (
    <>
      <div aria-label="Rounds" className="psl-playoff-switch" role="group">
        {rounds.map((round) => (
          <button aria-pressed={round === shown} key={round.key} onClick={() => setChosen(round.key)} type="button">
            {round.name}
          </button>
        ))}
      </div>
      {shown?.matches.map((match) => <MatchBox isPhone key={match.id} match={match} view={view} />)}
    </>
  );
}

// One match: both players with their seeds and games won, the winner marked, an open slot named for the match that
// fills it, where the match stands, and its page behind the whole box once the bracket is out (#746).
function MatchBox({ isPhone = false, match, view }: { isPhone?: boolean; match: PlayoffMatch; view: BracketView }) {
  const headingId = `playoff-${match.id}`;
  const isMine = playsIn(match, view.viewerId);
  const slots = [matchSlot(match, "player_one", view), matchSlot(match, "player_two", view)];
  const chip = matchChip(match, view, isPhone);
  const note = matchNote(match, view);
  return (
    <article
      aria-labelledby={headingId}
      className={`psl-playoff-box${isMine ? " is-mine" : ""}${match.winnerPlace === 1 ? " is-championship" : ""}`}
    >
      <div className="psl-playoff-box-label">
        <h3 id={headingId}>{match.label}</h3>
        {isMine ? <span className="is-sr-only">Your match</span> : null}
      </div>
      {slots.map((slot, index) =>
        slot.userId ? (
          <div className={`psl-playoff-box-row${slot.tone}`} key={index}>
            <i>
              {slot.seed === null ? null : (
                <>
                  <span className="is-sr-only">Seed </span>
                  {slot.seed}
                </>
              )}
            </i>
            <b title={slot.name}>
              {slot.name}
              {slot.tone === " is-winner" ? <span className="is-sr-only"> won</span> : null}
            </b>
            <span className="psl-playoff-box-games">{slot.games}</span>
          </div>
        ) : (
          <div className="psl-playoff-box-row is-open" key={index}>
            <b title={slot.name}>{slot.name}</b>
          </div>
        )
      )}
      {chip || note ? (
        <div className="psl-playoff-box-foot">
          {chip ? <span className={`psl-season-status${chip[1]}`}>{chip[0]}</span> : null}
          {note ? <small>{note}</small> : null}
          {/* A match has its page, and its chip, once both players are known. */}
          {match.matchId && view.bracket.status !== "draft" ? (
            <Link
              aria-label={`Open playoff match ${slots[0].name} vs ${slots[1].name}`}
              className="psl-playoff-box-link"
              to={playoffMatchPath(view.bracket, match.matchId)}
            >
              <span>Open ›</span>
            </Link>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function matchSlot(match: PlayoffMatch, slot: "player_one" | "player_two", { bracket, nameOf }: BracketView) {
  const isOne = slot === "player_one";
  const seed = isOne ? match.playerOneSeedNumber : match.playerTwoSeedNumber;
  const userId = isOne ? match.playerOneUserId : match.playerTwoUserId;
  if (userId) {
    const tone = match.winnerUserId === null ? "" : match.winnerUserId === userId ? " is-winner" : " is-loser";
    return { games: isOne ? match.playerOneGameWins : match.playerTwoGameWins, name: nameOf(userId), seed, tone, userId };
  }
  const source = slotSource(bracket.matches, match, slot);
  const name = source
    ? `${source.outcome === "winner" ? "Winner" : "Loser"} of ${source.match.label}`
    : seed
      ? `Seed ${seed}`
      : "TBD";
  return { games: null, name, seed: null, tone: "", userId: null };
}

// The match page's words (#732), with its status chips' tones; none until both players are known.
function matchChip(match: PlayoffMatch, view: BracketView, isPhone: boolean): [string, string] | null {
  switch (match.resultStatus) {
    case "cancelled":
      return ["Cancelled", ""];
    case "forfeit":
      return ["Forfeit", " is-wait"];
    case "dispute":
      return ["Disputed", " is-bad"];
  }
  if (match.winnerUserId !== null || match.resultStatus === "confirmed") {
    return ["Final", " is-done"];
  }
  if (!match.playerOneUserId || !match.playerTwoUserId) {
    return null;
  }
  if (match.resultStatus === "entered") {
    const entrantId = pendingEntry(view.pendingResults.get(match.matchId ?? "") ?? null)?.userId;
    if (!entrantId) {
      return ["Awaiting confirmation", " is-wait"];
    }
    const answererId = entrantId === match.playerOneUserId ? match.playerTwoUserId : match.playerOneUserId;
    return [answererId === view.viewerId ? "Your answer" : `Waiting for ${view.nameOf(answererId)}`, " is-wait"];
  }
  return [agreedTime(match, isPhone) ?? "Time not set", ""];
}

// "Feb 10 · 8:00 PM"; a phone's wider box has room for the weekday. The date alone when no time is agreed (D-155).
function agreedTime({ agreedMatchDate, agreedMatchTimeAt }: PlayoffMatch, withWeekday: boolean): string | null {
  if (agreedMatchTimeAt) {
    const day = formatMatchMoment(agreedMatchTimeAt, withWeekday ? "day" : "date");
    return `${day} · ${formatMatchMoment(agreedMatchTimeAt, "time")}`;
  }
  return agreedMatchDate ? (withWeekday ? formatMatchDate : formatShortDate)(agreedMatchDate) : null;
}

// The places a final decides, or where the play-in's winner went.
function matchNote(match: PlayoffMatch, view: BracketView): string | null {
  if (match.winnerPlace !== null && match.loserPlace !== null) {
    return `Winner: ${placeName(match.winnerPlace)} · Loser: ${placeName(match.loserPlace)}`;
  }
  const next = view.bracket.matches.find((candidate) => candidate.id === match.winnerToMatchId);
  return match.bracketStage === PLAY_IN_STAGE && match.winnerUserId && next
    ? `${view.nameOf(match.winnerUserId)} to ${next.label}`
    : null;
}

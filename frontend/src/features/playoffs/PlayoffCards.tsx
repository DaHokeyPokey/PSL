import { Trophy } from "lucide-react";
import { type CSSProperties, useReducer } from "react";
import { Link } from "react-router-dom";

import type { PlayoffBracket, PlayoffMatch, PlayoffSeed, SeasonDetail } from "../../api/seasons";
import { ordinal } from "../../app/formatCount";
import { agreedMatchStart, formatMatchMoment, formatShortRange } from "../../app/formatTime";
import { scoreText, winnerFirstScore } from "../../app/matchScore";
import { appNow } from "../../app/sandboxClock";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { useTimerAt } from "../../components/useTimerAt";
import { matchStep, pendingEntry } from "../results/matchStep";
import { type BracketView, placeName, playoffMatchPath, playsIn } from "./PlayoffBracket";
import { currentRoundNumber, slotSource } from "./playoffBracketLayout";
import { playoffFormatSummary, playoffPlayerCount } from "./playoffFormat";

// A player's regular season: the frozen standings' once the bracket is published, the season's on a draft (#746).
export interface RegularSeasonFinish {
  matchRecord: string;
  rank: number;
  totalPoints: number;
}

export function sortedSeeds(bracket: PlayoffBracket): PlayoffSeed[] {
  return [...bracket.seeds].sort((first, second) => first.seedNumber - second.seedNumber);
}

// The viewer's earliest match still to decide. Once they have none, their last match while its round is on, for its
// score.
export function viewerMatch({ bracket, viewerId }: BracketView, today: string): { isThisRound: boolean; match: PlayoffMatch } | null {
  if (bracket.status !== "published") {
    return null;
  }
  const current = currentRoundNumber(bracket.matches, today) ?? 0;
  const own = bracket.matches
    .filter((match) => playsIn(match, viewerId))
    .sort((first, second) => first.roundNumber - second.roundNumber);
  const open = own.find((match) => match.winnerUserId === null);
  if (open) {
    return { isThisRound: open.matchId !== null && open.roundNumber <= current, match: open };
  }
  const last = own.at(-1);
  return last?.roundNumber === current ? { isThisRound: true, match: last } : null;
}

// What a win and a loss lead to, and who the opponent will be.
export function NextMatchCard({ isPhone, match, view }: { isPhone: boolean; match: PlayoffMatch; view: BracketView }) {
  const round = [
    `Round ${match.roundNumber}`,
    formatShortRange(match.roundStartDate, match.roundEndDate)
  ].filter(Boolean);
  const isTitleRace = match.bracketStage === "championship";
  const opponent = opponentText(match, view, isPhone);
  const outcomes = [
    ["Win", destination(view.bracket, match.winnerToMatchId, match.winnerPlace)],
    ["Lose", destination(view.bracket, match.loserToMatchId, match.loserPlace)]
  ];
  return (
    <section aria-labelledby="playoff-next-heading" className="psl-playoff-next">
      <h2 className="psl-season-kicker" id="playoff-next-heading">
        Your next match
      </h2>
      <p className="psl-playoff-next-title">{match.label}</p>
      {isTitleRace && !isPhone ? (
        <p className="psl-playoff-next-text">
          {round.join(" · ")}
          <br />
          {opponent}
        </p>
      ) : (
        <p className="psl-playoff-next-text">
          {[...round, isTitleRace ? opponent : `${view.nameOf(view.viewerId ?? "")} ${opponent}`].join(" · ")}
        </p>
      )}
      {isPhone ? null : (
        <dl className="psl-playoff-next-outcomes">
          {outcomes.map(([outcome, next]) =>
            next ? (
              <div key={outcome}>
                <dt>{outcome}</dt>
                <dd>{next}</dd>
              </div>
            ) : null
          )}
        </dl>
      )}
      {match.matchId ? (
        <Link className="button" to={playoffMatchPath(view.bracket, match.matchId)}>
          Open match<span aria-hidden="true"> ›</span>
        </Link>
      ) : null}
    </section>
  );
}

function opponentText(match: PlayoffMatch, { bracket, nameOf, viewerId }: BracketView, isPhone: boolean): string {
  const isOne = match.playerOneUserId === viewerId;
  const opponentId = isOne ? match.playerTwoUserId : match.playerOneUserId;
  if (opponentId) {
    return `vs ${nameOf(opponentId)}`;
  }
  const source = slotSource(bracket.matches, match, isOne ? "player_two" : "player_one");
  if (!source) {
    return "vs a player to be decided";
  }
  const { label, playerOneUserId, playerTwoUserId } = source.match;
  if (match.bracketStage !== "championship" || !playerOneUserId || !playerTwoUserId) {
    return `vs the ${source.outcome} of ${label}`;
  }
  const players = `vs the ${source.outcome} of ${nameOf(playerOneUserId)} and ${nameOf(playerTwoUserId)}`;
  return isPhone ? players : `${players} (${label})`;
}

// "Championship, Round 4", or the place itself: "Champion", "5th place".
function destination(bracket: PlayoffBracket, matchId: string | null, place: number | null): string | null {
  const next = bracket.matches.find((match) => match.id === matchId);
  if (next) {
    return `${next.label}, Round ${next.roundNumber}`;
  }
  return place === null ? null : place <= 2 ? placeName(place) : `${ordinal(place)} place`;
}

// This round's match with its next step, in the match page's and Home's words.
export function ThisRoundCard({ match, view }: { match: PlayoffMatch; view: BracketView }) {
  const { bracket, nameOf, viewerId } = view;
  // Shows the card again when the match starts, so Enter the result shows without a reload, as on Home.
  const [, showAgain] = useReducer((count: number) => count + 1, 0);
  const start = agreedMatchStart(match);
  useTimerAt(start?.getTime() ?? null, showAgain);
  const opponent = nameOf((match.playerOneUserId === viewerId ? match.playerTwoUserId : match.playerOneUserId) ?? "");
  // The bracket's own answer once the entry is settled, as in the match's box.
  const result = match.resultStatus === "entered" ? (view.pendingResults.get(match.matchId ?? "") ?? null) : null;
  const next = matchStep(
    {
      agreedMatchDate: match.agreedMatchDate,
      agreedMatchTimeAt: match.agreedMatchTimeAt,
      playerTwo: match.playerTwoUserId ? { id: match.playerTwoUserId } : null,
      resultSummary: match.resultStatus
        ? {
            displayText: "",
            playerOneGameWins: match.playerOneGameWins,
            playerTwoGameWins: match.playerTwoGameWins,
            status: match.resultStatus,
            winnerUserId: match.winnerUserId
          }
        : null,
      status: "scheduled"
    },
    result,
    viewerId ?? "",
    opponent,
    start !== null && start.getTime() <= appNow()
  );
  const entry = next.step === "Confirm or dispute" ? pendingEntry(result) : undefined;
  const entryText =
    entry &&
    `${opponent} entered ${winnerFirstScore(
      entry.winnerUserId,
      match.playerTwoUserId,
      entry.playerOneGameWins,
      entry.playerTwoGameWins
    )} ${entry.winnerUserId === viewerId ? "for you" : "for themselves"}`;
  const tone = match.resultStatus === "confirmed" ? " is-done" : next.status === "Disputed" ? " is-bad" : " is-wait";
  return (
    <section aria-labelledby="playoff-next-heading" className="psl-playoff-next">
      <h2 className="psl-season-kicker" id="playoff-next-heading">
        Your match this round
      </h2>
      <p className="psl-playoff-next-title">{`${match.label} · vs ${opponent}`}</p>
      <p className="psl-playoff-next-text">
        <span className={`psl-season-status${tone}`}>{entryText ?? next.status}</span>
        {entryText ? " · Confirm or dispute it on the match page" : null}
      </p>
      {match.matchId ? (
        <Link className={`button${next.isDue ? " is-primary" : ""}`} to={playoffMatchPath(bracket, match.matchId)}>
          {next.step}
          <span aria-hidden="true"> ›</span>
        </Link>
      ) : null}
    </section>
  );
}

// Every place from Champion down, filled as it's decided; a phone lists each place of a finished season on its own.
export function PlacementsCard({ isPhone, view }: { isPhone: boolean; view: BracketView }) {
  const isPhoneFinish = isPhone && view.bracket.status === "finalized";
  return (
    <section aria-labelledby="playoff-placements-heading" className="box psl-season-panel">
      <div className={isPhoneFinish ? "is-sr-only" : "psl-season-panel-head"}>
        <h2 className="psl-season-panel-title" id="playoff-placements-heading">
          Final placements
        </h2>
      </div>
      <ul className="psl-playoff-placements">
        {placementRows(view, isPhoneFinish).map((row) => (
          <li className={row.isDecided ? "is-decided" : undefined} key={row.label}>
            <span>{row.label}</span>
            <b>{row.name}</b>
            <small>{row.note}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Placement {
  decider: PlayoffMatch | null;
  place: number;
  seed: PlayoffSeed | null;
}

function placementRows({ bracket, nameOf }: BracketView, isPlain: boolean) {
  const seeds = sortedSeeds(bracket);
  const groups: Placement[][] = [];
  for (let place = 1; place <= seeds.length; place += 1) {
    const decider = bracket.matches.find((match) => match.winnerPlace === place || match.loserPlace === place) ?? null;
    const userId = decider?.winnerPlace === place ? decider.winnerUserId : decider?.loserUserId;
    const seed = seeds.find((candidate) => candidate.finalPlace === place || candidate.userId === userId) ?? null;
    const last = groups.at(-1);
    // From 4th down, neighbors share a line: the decided ones, and the open ones that one round decides.
    const joinsLast =
      !isPlain &&
      last !== undefined &&
      last[0].place >= 4 &&
      (last[0].seed ? seed !== null : seed === null && last[0].decider?.roundNumber === decider?.roundNumber);
    if (joinsLast) {
      last.push({ decider, place, seed });
    } else {
      groups.push([{ decider, place, seed }]);
    }
  }
  return groups.map((group) => {
    const [first] = group;
    const last = group[group.length - 1];
    const label = first === last ? placeName(first.place) : `${ordinal(first.place)} – ${ordinal(last.place)}`;
    if (!first.seed) {
      return { isDecided: false, label, name: deciderText(group), note: first.decider ? `Round ${first.decider.roundNumber}` : "" };
    }
    const names = group.map(({ seed }) => nameOf(seed?.userId ?? "")).join(", ");
    const seedNote = first === last && !isPlain ? `Seed ${first.seed.seedNumber}` : "";
    return { isDecided: true, label, name: names, note: bracket.status === "finalized" ? seedNote : "Decided" };
  });
}

// The match an open place waits for, "Championship winner", or the matches of a shared line, "3rd, 5th and 7th Place".
function deciderText(group: Placement[]): string {
  const [{ decider, place }] = group;
  if (!decider) {
    return "To be decided";
  }
  if (group.length === 1) {
    return `${decider.label} ${decider.winnerPlace === place ? "winner" : "loser"}`;
  }
  const labels = [...new Set(group.flatMap((placement) => placement.decider?.label ?? []))];
  // British English lists without a comma before "and", as the mockup writes it.
  return `${new Intl.ListFormat("en-GB").format(labels.map((label) => label.replace(/ Place$/, "")))} Place`;
}

export function SeedsCard({ finishes, view }: { finishes: Map<string, RegularSeasonFinish>; view: BracketView }) {
  const seeds = sortedSeeds(view.bracket);
  return (
    <section aria-labelledby="playoff-seeds-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="playoff-seeds-heading">
          Seeds
        </h2>
        <p className="psl-season-panel-note">Regular-season record</p>
      </div>
      <ol
        className="psl-playoff-seeds"
        style={{ "--psl-playoff-seed-rows": Math.ceil(seeds.length / 2) } as CSSProperties}
      >
        {seeds.map((seed) => (
          <li key={seed.id}>
            <i>{seed.seedNumber}</i>
            <span>{view.nameOf(seed.userId)}</span>
            <small>{scoreText(finishes.get(seed.userId)?.matchRecord ?? "")}</small>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function PlayoffChampion({ season, view }: { season: SeasonDetail; view: BracketView }) {
  const { bracket, nameOf } = view;
  if (!bracket.championUserId) {
    return null;
  }
  const name = nameOf(bracket.championUserId);
  const final = bracket.matches.find((match) => match.winnerPlace === 1);
  const score =
    final && final.playerOneGameWins !== null
      ? ` ${winnerFirstScore(final.winnerUserId, final.playerTwoUserId, final.playerOneGameWins, final.playerTwoGameWins)}`
      : "";
  const beat = final?.loserUserId ? `Beat ${nameOf(final.loserUserId)}${score}` : null;
  const finalized = bracket.finalizedAt ? `Season finalized ${formatMatchMoment(bracket.finalizedAt, "date")}` : null;
  return (
    <section aria-labelledby="playoff-champion-heading" className="psl-playoff-champion">
      <span aria-hidden="true" className="psl-playoff-cup">
        <Trophy size={28} strokeWidth={1.8} />
      </span>
      <div>
        <h2 id="playoff-champion-heading">
          <ShortOnPhones short={`${name} is the champion`}>{`${name} is the ${season.name} champion`}</ShortOnPhones>
        </h2>
        <p>
          <ShortOnPhones short={beat}>
            {[beat && `${beat} in the Championship`, finalized].filter(Boolean).join(" · ")}
          </ShortOnPhones>
        </p>
      </div>
    </section>
  );
}

export function UnpublishedNotice({ season }: { season: SeasonDetail }) {
  // An archived season's draft can never be published.
  const [title, message] =
    season.status === "archived"
      ? ["The bracket isn't published", "The season is archived, so its bracket won't be published."]
      : [
          "The bracket isn't out yet",
          `${playoffFormatSummary(playoffPlayerCount(season))} You'll get a notification when it's published.`
        ];
  return (
    <section aria-labelledby="playoff-unpublished-heading" className="psl-playoff-next is-unpublished">
      <p className="psl-season-kicker">Playoffs</p>
      <h2 className="psl-playoff-next-title" id="playoff-unpublished-heading">
        {title}
      </h2>
      <p className="psl-playoff-next-text">{message}</p>
    </section>
  );
}

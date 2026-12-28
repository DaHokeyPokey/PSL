import { useState } from "react";

import type { PlayoffBracket, RegularSeasonSnapshot, RegularSeasonSnapshotMatch } from "../../api/seasons";
import { formatMatchMoment, formatShortRange } from "../../app/formatTime";
import { scoreText, winnerFirstScore } from "../../app/matchScore";
import { playerName } from "../../app/playerName";
import { WeekPicker } from "../../components/WeekPicker";
import { formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import { formatLifecyclePhase } from "../seasons/seasonSettings";

// The frozen regular season: one table with each player's seed, and the results one week at a time (#746).
export function PlayoffRegularSeason({
  bracket,
  snapshot,
  viewerId
}: {
  bracket: PlayoffBracket;
  snapshot: RegularSeasonSnapshot;
  viewerId: string | null;
}) {
  const { season } = snapshot;
  const facts = [
    ["Regular season", formatShortRange(season.seasonStartDate, season.seasonEndDate) ?? "Not set"],
    ["Weeks start", formatLifecyclePhase(season.weekStartDay)],
    [
      "Finalized",
      season.regularSeasonFinalizedAt ? formatMatchMoment(season.regularSeasonFinalizedAt, "dateTime") : "Not captured"
    ]
  ];
  return (
    <div className="psl-playoff-regular">
      <section aria-labelledby="playoff-standings-heading" className="box psl-season-panel">
        <div className="psl-season-panel-head">
          <h2 className="psl-season-panel-title" id="playoff-standings-heading">
            Final standings
          </h2>
          <p className="psl-season-panel-note">
            {`Frozen ${formatMatchMoment(snapshot.capturedAt, "dateTime")}, when the playoffs were approved`}
          </p>
        </div>
        <table className="table is-fullwidth psl-season-table psl-playoff-table">
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Player</th>
              {["Record", "Points", "Game wins", "Seed"].map((name) => (
                <th className="psl-season-number-cell" key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {snapshot.standings.map((row) => (
              <tr key={row.userId}>
                <td>{row.rank}</td>
                <th scope="row">
                  {playerName(row)}
                  {row.userId === viewerId ? (
                    <>
                      {" "}
                      <small>You</small>
                    </>
                  ) : null}
                </th>
                <td className="psl-season-number-cell">{scoreText(row.matchRecord)}</td>
                <td className="psl-season-number-cell">{row.totalPoints}</td>
                <td className="psl-season-number-cell">{row.gameWins}</td>
                <td className="psl-season-number-cell">
                  {bracket.seeds.find((seed) => seed.userId === row.userId)?.seedNumber}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="psl-season-info-grid">
          {facts.map(([name, value]) => (
            <div className="psl-season-info-item" key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <WeekResults snapshot={snapshot} />
    </div>
  );
}

function WeekResults({ snapshot }: { snapshot: RegularSeasonSnapshot }) {
  const weeks = weeksOf(snapshot.matches);
  const [chosen, setChosen] = useState<string | null>(null);
  const week = weeks.find((candidate) => candidate.id === chosen) ?? weeks.at(-1);
  return (
    <section aria-labelledby="playoff-results-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="playoff-results-heading">
          Results by week
        </h2>
        {week ? (
          <WeekPicker isTall className=" psl-season-panel-action" onChange={setChosen} weekId={week.id} weeks={weeks} />
        ) : null}
      </div>
      {week ? (
        <ul className="psl-playoff-results">
          {week.matches.map((match) => (
            <ResultLine key={match.id} match={match} participants={snapshot.participants} />
          ))}
        </ul>
      ) : (
        <p className="psl-season-empty">No matches.</p>
      )}
    </section>
  );
}

function weeksOf(matches: RegularSeasonSnapshotMatch[]) {
  const weeks = new Map<string, { id: string; label: string; matches: RegularSeasonSnapshotMatch[]; number: number }>();
  for (const match of matches) {
    const label = formatScheduleWeekLabel(match.roundLabel ?? `Week ${match.roundNumber ?? "-"}`);
    const week = weeks.get(label);
    if (week) {
      week.matches.push(match);
    } else {
      weeks.set(label, { id: label, label, matches: [match], number: match.roundNumber ?? 0 });
    }
  }
  return [...weeks.values()].sort((first, second) => first.number - second.number);
}

function ResultLine({
  match,
  participants
}: {
  match: RegularSeasonSnapshotMatch;
  participants: RegularSeasonSnapshot["participants"];
}) {
  // A player missing from the snapshot's participants keeps the stored username (#496).
  const nameOf = (userId: string | null, username: string | null, fallback: string) => {
    const participant = participants.find((candidate) => candidate.id === userId);
    return participant ? playerName(participant) : (username ?? fallback);
  };
  if (match.isBye) {
    return (
      <li>
        <span>{`${nameOf(match.byeUserId, match.byeUsername, "A player")} had a bye`}</span>
      </li>
    );
  }
  const playerOne = nameOf(match.playerOneUserId, match.playerOneUsername, "TBD");
  const playerTwo = nameOf(match.playerTwoUserId, match.playerTwoUsername, "TBD");
  if (!match.winnerUsername) {
    return (
      <li>
        <span>{`${playerOne} vs ${playerTwo} remained ${formatLifecyclePhase(match.status)}`}</span>
      </li>
    );
  }
  const { playerOneGameWins, playerTwoGameWins, winnerUserId } = match;
  return (
    <li>
      <span>
        {/* The loser is picked by user id: two players can share a display name. */}
        <b>{nameOf(winnerUserId, match.winnerUsername, "TBD")}</b>
        {` def. ${winnerUserId === match.playerOneUserId ? playerTwo : playerOne}`}
      </span>
      {playerOneGameWins !== null && playerTwoGameWins !== null ? (
        <small>{winnerFirstScore(winnerUserId, match.playerTwoUserId, playerOneGameWins, playerTwoGameWins)}</small>
      ) : null}
    </li>
  );
}

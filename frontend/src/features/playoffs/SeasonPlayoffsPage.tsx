import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

interface PlayoffLeader {
  avatarUrl: string;
  name: string;
  title: string | null;
  seasonRecord: string;
}

interface PlayoffStandingRow {
  rank: number;
  username: string;
  wins: number;
  losses: number;
  games: number;
  packsOpened: number;
  poolCount: number;
  totalPoints: number;
}

interface PlayoffPoolRarityBreakdown {
  common: number;
  uncommon: number;
  rare: number;
  mythic: number;
  total: number;
}

interface PlayoffMatchup {
  id: string;
  label: string;
  players: [string, string];
}

interface PlayoffMatchWeek {
  id: string;
  label: string;
  matchups: PlayoffMatchup[];
}

function buildProfileAvatar(initial: string, startColor: string, endColor: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${startColor}"/>
          <stop offset="1" stop-color="${endColor}"/>
        </linearGradient>
      </defs>
      <rect width="160" height="160" rx="80" fill="url(#bg)"/>
      <text
        x="80"
        y="96"
        text-anchor="middle"
        font-family="Cinzel, Trajan Pro, Georgia, serif"
        font-size="72"
        fill="#1f1407"
      >
        ${initial}
      </text>
    </svg>`
  )}`;
}

const SEASON_RULES = [
  "Only members in top 2+ standings advance to the next phase.",
  "All results must be reported before deadlines.",
  "The commissioner will review disputes, pack logs, and final rankings."
];

const PLAYOFF_LEADER: PlayoffLeader = {
  avatarUrl: `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#f5d59a"/>
          <stop offset="1" stop-color="#c48f3a"/>
        </linearGradient>
      </defs>
      <rect width="160" height="160" rx="80" fill="url(#bg)"/>
      <text
        x="80"
        y="96"
        text-anchor="middle"
        font-family="Cinzel, Trajan Pro, Georgia, serif"
        font-size="72"
        fill="#2b1f10"
      >
        K
      </text>
    </svg>`
  )}`,
  name: "Knightmare",
  title: "Grand Champion",
  seasonRecord: "12-3"
};

const FULL_STANDINGS: PlayoffStandingRow[] = [
  {
    rank: 1,
    username: "Knightmare",
    wins: 12,
    losses: 3,
    games: 15,
    packsOpened: 4,
    poolCount: 248,
    totalPoints: 93
  },
  {
    rank: 2,
    username: "Aelwyn",
    wins: 10,
    losses: 3,
    games: 13,
    packsOpened: 3,
    poolCount: 225,
    totalPoints: 82
  },
  {
    rank: 3,
    username: "Miranda",
    wins: 8,
    losses: 5,
    games: 13,
    packsOpened: 3,
    poolCount: 218,
    totalPoints: 76
  },
  {
    rank: 4,
    username: "Rowan",
    wins: 7,
    losses: 6,
    games: 13,
    packsOpened: 4,
    poolCount: 201,
    totalPoints: 71
  },
  {
    rank: 5,
    username: "Tamsin",
    wins: 6,
    losses: 7,
    games: 13,
    packsOpened: 4,
    poolCount: 196,
    totalPoints: 66
  },
  {
    rank: 6,
    username: "Briar",
    wins: 5,
    losses: 8,
    games: 13,
    packsOpened: 4,
    poolCount: 188,
    totalPoints: 59
  },
  {
    rank: 7,
    username: "Selene",
    wins: 4,
    losses: 9,
    games: 13,
    packsOpened: 4,
    poolCount: 181,
    totalPoints: 53
  },
  {
    rank: 8,
    username: "Garrick",
    wins: 3,
    losses: 10,
    games: 13,
    packsOpened: 4,
    poolCount: 176,
    totalPoints: 47
  }
];

const PLAYOFF_MEMBER_AVATARS: Record<string, string> = {
  Knightmare: PLAYOFF_LEADER.avatarUrl,
  Aelwyn: buildProfileAvatar("A", "#c6e7ff", "#4c76c8"),
  Miranda: buildProfileAvatar("M", "#ffd7e5", "#b05383"),
  Rowan: buildProfileAvatar("R", "#d4e9bb", "#56783d"),
  Tamsin: buildProfileAvatar("T", "#f7d6b0", "#b46b2c"),
  Briar: buildProfileAvatar("B", "#d7d7ff", "#5d5ac6"),
  Selene: buildProfileAvatar("S", "#d9f0f1", "#4f8d96"),
  Garrick: buildProfileAvatar("G", "#efe0bf", "#86611f")
};

const PLAYOFF_MATCH_WEEKS: PlayoffMatchWeek[] = [
  {
    id: "week-3",
    label: "Week 3",
    matchups: [
      {
        id: "week-3-match-1",
        label: "Match 1",
        players: ["Knightmare", "Miranda"]
      },
      {
        id: "week-3-match-2",
        label: "Match 2",
        players: ["Rowan", "Briar"]
      },
      {
        id: "week-3-match-3",
        label: "Match 3",
        players: ["Aelwyn", "Garrick"]
      },
      {
        id: "week-3-match-4",
        label: "Match 4",
        players: ["Tamsin", "Selene"]
      }
    ]
  },
  {
    id: "week-2",
    label: "Week 2",
    matchups: [
      {
        id: "week-2-match-1",
        label: "Match 1",
        players: ["Knightmare", "Tamsin"]
      },
      {
        id: "week-2-match-2",
        label: "Match 2",
        players: ["Miranda", "Briar"]
      },
      {
        id: "week-2-match-3",
        label: "Match 3",
        players: ["Aelwyn", "Selene"]
      },
      {
        id: "week-2-match-4",
        label: "Match 4",
        players: ["Rowan", "Garrick"]
      }
    ]
  },
  {
    id: "week-1",
    label: "Week 1",
    matchups: [
      {
        id: "week-1-match-1",
        label: "Match 1",
        players: ["Knightmare", "Rowan"]
      },
      {
        id: "week-1-match-2",
        label: "Match 2",
        players: ["Aelwyn", "Briar"]
      },
      {
        id: "week-1-match-3",
        label: "Match 3",
        players: ["Miranda", "Tamsin"]
      },
      {
        id: "week-1-match-4",
        label: "Match 4",
        players: ["Selene", "Garrick"]
      }
    ]
  }
];

const STANDING_BY_USERNAME = new Map(FULL_STANDINGS.map((entry) => [entry.username, entry]));
const PLAYOFF_POOL_BREAKDOWN_BY_USERNAME = new Map<string, PlayoffPoolRarityBreakdown>([
  ["Knightmare", { common: 96, uncommon: 78, rare: 42, mythic: 32, total: 248 }],
  ["Aelwyn", { common: 88, uncommon: 69, rare: 39, mythic: 29, total: 225 }],
  ["Miranda", { common: 84, uncommon: 70, rare: 36, mythic: 28, total: 218 }],
  ["Rowan", { common: 79, uncommon: 65, rare: 33, mythic: 24, total: 201 }],
  ["Tamsin", { common: 75, uncommon: 61, rare: 34, mythic: 26, total: 196 }],
  ["Briar", { common: 71, uncommon: 59, rare: 33, mythic: 25, total: 188 }],
  ["Selene", { common: 69, uncommon: 58, rare: 31, mythic: 23, total: 181 }],
  ["Garrick", { common: 66, uncommon: 57, rare: 30, mythic: 23, total: 176 }]
]);

export function SeasonPlayoffsPage() {
  const navigate = useNavigate();
  const { seasonId } = useParams();
  const [isRulesOpen, setIsRulesOpen] = useState(false);
  const [selectedMatchWeekId, setSelectedMatchWeekId] = useState(PLAYOFF_MATCH_WEEKS[0]?.id ?? "");
  const selectedMatchWeek =
    PLAYOFF_MATCH_WEEKS.find((week) => week.id === selectedMatchWeekId) ?? PLAYOFF_MATCH_WEEKS[0];
  const selectedMatchPlayers = uniquePlayersForWeek(selectedMatchWeek);

  return (
    <section className="section psl-page-section">
      <div className="psl-season-playoff-page">
        <aside className="box psl-playoff-leader-sidebar">
          <div className="psl-playoff-leader-avatar" role="img" aria-label={`${PLAYOFF_LEADER.name} profile picture`}>
            <img alt="" src={PLAYOFF_LEADER.avatarUrl} />
          </div>
          <div className="psl-playoff-leader-copy">
            <h3 className="title is-4">{PLAYOFF_LEADER.name}</h3>
            <p className="psl-playoff-leader-title">
              {PLAYOFF_LEADER.title ?? "Title not set"}
            </p>
            <p className="psl-playoff-leader-record">W-L: {PLAYOFF_LEADER.seasonRecord}</p>
          </div>
          <div className="psl-playoff-actions">
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => {
                if (seasonId) {
                  navigate(`/seasons/${seasonId}/season-vault-deck-builder`);
                }
              }}
              type="button"
            >
              Season Vault / Decks
            </button>
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => setIsRulesOpen(true)}
              type="button"
            >
              Season rules
            </button>
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              type="button"
            >
              Ask the Commissioner
            </button>
          </div>
        </aside>
        <section className="box psl-tool-panel psl-playoff-standings-panel">
          <div className="psl-section-header">
            <div>
              <h1 className="title is-4">Current standings</h1>
            </div>
          </div>
          <div className="psl-playoff-standings-table-wrap">
            <StandingsTable ariaLabel="Current standings" entries={FULL_STANDINGS} />
          </div>
        </section>
        <div className="psl-playoff-side-column">
          <section
            aria-labelledby="season-matchups-heading"
            className="box psl-tool-panel psl-playoff-matchups-panel"
          >
            <div className="psl-section-header">
              <div>
                <h2 className="psl-playoff-week-heading" id="season-matchups-heading">
                  Match week
                </h2>
              </div>
              <label className="psl-inline-select-label psl-playoff-week-select" htmlFor="playoff-match-week">
                <span className="is-sr-only">Match week</span>
                <div className="select">
                  <select
                    id="playoff-match-week"
                    value={selectedMatchWeek?.id ?? ""}
                    onChange={(event) => setSelectedMatchWeekId(event.target.value)}
                  >
                    {PLAYOFF_MATCH_WEEKS.map((week) => (
                      <option key={week.id} value={week.id}>
                        {week.label}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            </div>
            <div className="psl-playoff-matchup-grid">
              {selectedMatchWeek.matchups.map((matchup) => (
                <article
                  aria-label={`${matchup.label}: ${matchup.players[0]} vs ${matchup.players[1]}`}
                  className="psl-playoff-matchup-card"
                  key={matchup.id}
                >
                  <p className="psl-playoff-matchup-label">{matchup.label}</p>
                  <div className="psl-playoff-matchup-player-grid">
                    <MatchupPlayerCard username={matchup.players[0]} />
                    <p className="psl-playoff-matchup-versus">VS</p>
                    <MatchupPlayerCard username={matchup.players[1]} />
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>
        <div className="psl-playoff-main-column">
          <section
            aria-labelledby="season-pool-breakdown-heading"
            className="box psl-tool-panel psl-playoff-pool-breakdown-panel"
          >
            <div className="psl-section-header">
              <div>
                <h2 className="title is-4" id="season-pool-breakdown-heading">
                  Pool breakdown
                </h2>
              </div>
            </div>
            <div className="table-container">
              <table
                aria-label="Pool rarity breakdown"
                className="table is-fullwidth is-striped psl-standings-table psl-playoff-pool-breakdown-table"
              >
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">Common</th>
                    <th scope="col">Uncommon</th>
                    <th scope="col">Rare</th>
                    <th scope="col">Mythic</th>
                    <th scope="col">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedMatchPlayers.map((username) => {
                    const breakdown = PLAYOFF_POOL_BREAKDOWN_BY_USERNAME.get(username);
                    if (!breakdown) {
                      return null;
                    }

                    return (
                      <tr key={username}>
                        <th scope="row">{username}</th>
                        <td>{breakdown.common}</td>
                        <td>{breakdown.uncommon}</td>
                        <td>{breakdown.rare}</td>
                        <td>{breakdown.mythic}</td>
                        <td>{breakdown.total}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <section
            aria-labelledby="season-playoff-bracket-heading"
            className="box psl-tool-panel psl-playoff-bracket-panel"
          >
            <div className="psl-section-header">
              <div>
                <h2 className="title is-4" id="season-playoff-bracket-heading">
                  Playoff bracket
                </h2>
              </div>
            </div>
            <div className="psl-playoff-bracket-placeholder">
              <p>Bracket preview coming soon.</p>
              <p>This section will show the season playoff bracket once that view is wired up.</p>
            </div>
          </section>
        </div>
      </div>

      {isRulesOpen ? (
        <div className="modal is-active">
          <button
            aria-label="Close season rules"
            className="modal-background psl-modal-background-button"
            onClick={() => setIsRulesOpen(false)}
            type="button"
          />
          <div
            aria-modal="true"
            className="modal-card psl-playoff-rules-modal"
            role="dialog"
          >
            <header className="modal-card-head psl-card-modal-head">
              <div className="psl-card-modal-title-row">
                <h2 className="modal-card-title">Season rules</h2>
              </div>
              <button
                aria-label="Close season rules"
                className="delete psl-card-modal-close"
                onClick={() => setIsRulesOpen(false)}
                type="button"
              />
            </header>
            <section className="modal-card-body psl-playoff-rules-content">
              <div className="content">
                <p>Use the following rules for this season&apos;s playoff phase:</p>
                <ul>
                  {SEASON_RULES.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </div>
            </section>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function MatchupPlayerCard({ username }: { username: string }) {
  const standing = STANDING_BY_USERNAME.get(username);
  const avatarUrl =
    PLAYOFF_MEMBER_AVATARS[username] ?? buildProfileAvatar(username.charAt(0).toUpperCase(), "#ced6e2", "#5a6878");
  const recordLabel = standing ? `${standing.wins}-${standing.losses}` : "0-0";

  return (
    <div className="psl-playoff-matchup-player">
      <div className="psl-playoff-matchup-avatar" role="img" aria-label={`${username} profile picture`}>
        {standing ? <span className="psl-playoff-matchup-standing-badge">#{standing.rank}</span> : null}
        <img alt="" src={avatarUrl} />
      </div>
      <div className="psl-playoff-matchup-player-copy">
        <p className="psl-playoff-matchup-player-name">
          {username} <span className="psl-playoff-matchup-player-record">({recordLabel})</span>
        </p>
      </div>
    </div>
  );
}

function uniquePlayersForWeek(week: PlayoffMatchWeek): string[] {
  const players = week.matchups.flatMap((matchup) => matchup.players);
  return Array.from(new Set(players));
}

function StandingsTable({
  ariaLabel,
  entries
}: {
  ariaLabel: string;
  entries: PlayoffStandingRow[];
}) {
  return (
    <div className="table-container">
      <table
        aria-label={ariaLabel}
        className="table is-fullwidth is-striped psl-standings-table psl-playoff-standings-table"
      >
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Username</th>
            <th scope="col">W-L</th>
            <th scope="col">Games</th>
            <th scope="col">Packs opened</th>
            <th scope="col">Pool count</th>
            <th scope="col">Total points</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.username}>
              <td>{entry.rank}</td>
              <td>{entry.username}</td>
              <td>{`${entry.wins}-${entry.losses}`}</td>
              <td>{entry.games}</td>
              <td>{entry.packsOpened}</td>
              <td>{entry.poolCount}</td>
              <td>{entry.totalPoints}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

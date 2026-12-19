import type { SeasonDetail } from "../../api/seasons";

// Matches the backend: a 16-player bracket plus a play-in.
const MAX_PLAYOFF_PLAYERS = 17;

// The Dashboard's Generate again step, also offered when approval finds the seed order changed (#594).
export const GENERATE_PLAYOFFS_AGAIN_STEP = {
  confirmLabel: "Generate again",
  message:
    "This replaces the draft bracket with new seeds from the current standings. A hand-made seed order is replaced. Agreed match times stay only where the same two players still meet in the same round.",
  title: "Generate the bracket again"
};
// The roster can still change while a season is in setup.
const SETUP_PHASES = new Set(["draft", "published_incomplete", "scheduled"]);

/** Every player makes the playoffs: the participant limit until the roster is final, then the active players. */
export function playoffPlayerCount(
  season: Pick<SeasonDetail, "activeParticipantCount" | "lifecyclePhase" | "participantLimit">,
  participantLimit: number = season.participantLimit
): number {
  return SETUP_PHASES.has(season.lifecyclePhase) ? participantLimit : season.activeParticipantCount;
}

export function playoffFormatSummary(playerCount: number): string {
  const allPlayers = "All players make the playoffs.";
  if (playerCount > MAX_PLAYOFF_PLAYERS) {
    return `${allPlayers} Playoffs support at most ${MAX_PLAYOFF_PLAYERS} players.`;
  }
  if (playerCount < 2) {
    return allPlayers;
  }
  const bracketSize = playerCount - (playerCount % 2);
  const bracket = `${bracketSize === 8 ? "an" : "a"} ${bracketSize}-player bracket`;
  return playerCount % 2 === 1
    ? `${allPlayers} With ${playerCount} players: play-in ${bracketSize} vs ${playerCount}, then ${bracket}.`
    : `${allPlayers} With ${playerCount} players: ${bracket}.`;
}

/** The same in a few words, as the Season page's facts write it (#785): "All players · play-in 8 vs 9". */
export function playoffFormatShort(playerCount: number): string {
  if (playerCount < 2 || playerCount > MAX_PLAYOFF_PLAYERS) {
    return playoffFormatSummary(playerCount);
  }
  return playerCount % 2 === 1
    ? `All players · play-in ${playerCount - 1} vs ${playerCount}`
    : `All players · ${playerCount}-player bracket`;
}

// The server labels each match, "Quarterfinal 2"; the Season page names the round its matches share.
const ROUND_NAMES: Partial<Record<string, string>> = {
  Championship: "Final",
  "First Round": "First round",
  Quarterfinal: "Quarterfinals",
  Semifinal: "Semifinals"
};

/** A match's round, from its label: "Quarterfinals" for "Quarterfinal 2"; a label without a round name stays as it is. */
export function playoffRoundName(label: string): string {
  const name = label.replace(/ \d+$/, "");
  return ROUND_NAMES[name] ?? label;
}

import type { SeasonDetail } from "../../api/seasons";

// Matches the backend: a 16-player bracket plus a play-in.
const MAX_PLAYOFF_PLAYERS = 17;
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

import type { SchedulePlayer } from "../../api/seasons";
import { playerName } from "../../app/playerName";
import { PlayerAvatar } from "../../components/PlayerAvatar";

// A player's picture beside their name; "?" for a seat nobody has yet.
export function PlayerPicture({ player }: { player: Pick<SchedulePlayer, "avatarUrl" | "displayName" | "username"> | null }) {
  if (!player) {
    return (
      <span aria-hidden="true" className="psl-season-player-avatar is-empty">
        ?
      </span>
    );
  }
  const name = playerName(player);
  return (
    <div aria-label={`${name} profile picture`} className="psl-season-player-avatar" role="img">
      <PlayerAvatar name={name} src={player.avatarUrl} />
    </div>
  );
}

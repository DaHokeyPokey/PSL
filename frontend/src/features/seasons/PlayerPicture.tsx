import type { SchedulePlayer } from "../../api/seasons";
import { playerName } from "../../app/playerName";
import { PlayerAvatar } from "../../components/PlayerAvatar";

// A player's picture beside their name; "?" for a seat nobody has yet. isHidden keeps it from screen readers where they
// already read the name beside it (Admin Members, #712).
export function PlayerPicture({
  isHidden = false,
  player
}: {
  isHidden?: boolean;
  player: Pick<SchedulePlayer, "avatarUrl" | "displayName" | "username"> | null;
}) {
  if (!player) {
    return (
      <span aria-hidden="true" className="psl-season-player-avatar is-empty">
        ?
      </span>
    );
  }
  const name = playerName(player);
  const label = isHidden ? { "aria-hidden": true } : { "aria-label": `${name} profile picture`, role: "img" };
  return (
    <div {...label} className="psl-season-player-avatar">
      <PlayerAvatar name={name} src={player.avatarUrl} />
    </div>
  );
}

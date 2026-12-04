type NamedPlayer = { displayName: string | null; username: string };

// The name every page shows for a player (#461): the display name, else the username.
export function playerName(player: NamedPlayer): string {
  return player.displayName ?? player.username;
}

// A match slot that has no player yet, such as a playoff match before its seeds are known.
export function slotPlayerName(player: NamedPlayer | null | undefined): string {
  return player ? playerName(player) : "TBD";
}

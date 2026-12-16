// A score beside the winner's name reads winner first: "2-0", never "0-2" (#676). No winner keeps seat order.
export function winnerFirstScore(
  winnerUserId: string | null,
  playerTwoUserId: string | null | undefined,
  playerOneGameWins: number | null,
  playerTwoGameWins: number | null
): string {
  return winnerUserId !== null && winnerUserId === playerTwoUserId
    ? `${playerTwoGameWins}-${playerOneGameWins}`
    : `${playerOneGameWins}-${playerTwoGameWins}`;
}

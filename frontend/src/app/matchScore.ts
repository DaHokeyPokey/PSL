// Scores and records read with an en dash, "2–0", as the mockups draw them (#790).
const SCORE_DASH = "–";

// A score beside the winner's name reads winner first: "2–0", never "0–2" (#676). No winner keeps seat order.
// A page whose mockup draws scores with a hyphen passes "-" (the Season page, AID-692).
export function winnerFirstScore(
  winnerUserId: string | null,
  playerTwoUserId: string | null | undefined,
  playerOneGameWins: number | null,
  playerTwoGameWins: number | null,
  dash = SCORE_DASH
): string {
  return winnerUserId !== null && winnerUserId === playerTwoUserId
    ? `${playerTwoGameWins}${dash}${playerOneGameWins}`
    : `${playerOneGameWins}${dash}${playerTwoGameWins}`;
}

// A score or record spelled with a hyphen, such as the server's "3-1" or the "2-0" choice, as it reads on the page.
export function scoreText(score: string): string {
  return score.replace(/(\d)-(?=\d)/g, `$1${SCORE_DASH}`);
}

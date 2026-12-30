import type { SeasonDeckStats } from "../../api/decks";

// Match win rate is the main number, with the record and game win rate next to it (#253). A deck's matches moved to the
// profile's Decks tab (#707, features/profile/DeckMatchesPanel.tsx).
export function MatchRecordLine({ stats }: { stats: SeasonDeckStats }) {
  return (
    <p className="psl-deck-matches-record">
      <strong className="psl-deck-matches-main-rate">{stats.matchWinRate}</strong>
      <span>match win rate</span>
      <span>
        {stats.matchWins}-{stats.matchLosses} record
      </span>
      <span>{stats.gameWinRate ?? "—"} game win rate</span>
    </p>
  );
}

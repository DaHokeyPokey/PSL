import { useEffect, useState } from "react";

import { loadSeasonStandings } from "../../api/seasons";
import { playerName } from "../../app/playerName";

// A season player's name for a window's title (#475), from the League Table; null until it loads or when missing.
export function useSeasonPlayerName(seasonId: string | undefined, userId: string | undefined): string | null {
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    if (!seasonId || !userId) {
      return;
    }
    let isMounted = true;
    loadSeasonStandings(seasonId).then(
      (standings) => {
        const member = standings.find((row) => row.member.id === userId)?.member;
        if (isMounted && member) {
          setName(playerName(member));
        }
      },
      // The title goes without the name.
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [seasonId, userId]);

  return name;
}

import { useState } from "react";

import { cardTypeTags } from "./VaultCardPresentation";

// One key for every Season Pool list (#469), so the choice follows the player between them.
const HIDE_LANDS_KEY = "psl.seasonPool.hideLands";

// The front face decides: a land creature is a land, a "Legendary Enchantment // Legendary Land" card is not.
export function isLandCard(typeLine: string | null): boolean {
  return cardTypeTags(typeLine?.split("//")[0] ?? null).includes("Land");
}

// Storage can be blocked; any failure falls back to showing lands.
function readStoredHideLands(): boolean {
  try {
    return window.localStorage.getItem(HIDE_LANDS_KEY) === "true";
  } catch {
    return false;
  }
}

// Remembered per browser, like the deck library density.
export function useHideLands() {
  const [hideLands, setHideLandsState] = useState(readStoredHideLands);
  const setHideLands = (next: boolean) => {
    setHideLandsState(next);
    try {
      window.localStorage.setItem(HIDE_LANDS_KEY, String(next));
    } catch {
      // Blocked storage keeps the in-memory choice for this visit.
    }
  };
  return [hideLands, setHideLands] as const;
}

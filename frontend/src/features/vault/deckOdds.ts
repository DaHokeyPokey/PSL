import { OPENING_HAND_SIZE } from "./sampleHand";

// Exact draw odds for the sample hand dialog (#662), from card counts alone.
// Every figure assumes the opening 7 is kept: no mulligans.

export const ODDS_TURNS = [1, 2, 3, 4, 5, 6] as const;

// Ways to choose k of n. Exact for any deck size PSL allows (C(100, 50) is about 1e29, well inside a double).
export function choose(n: number, k: number): number {
  if (k < 0 || k > n) {
    return 0;
  }
  const smaller = Math.min(k, n - k);
  let ways = 1;
  for (let index = 1; index <= smaller; index += 1) {
    ways = (ways * (n - smaller + index)) / index;
  }
  return ways;
}

// The chance that `draws` cards from a deck of `deckSize` holding `successes` matching cards
// include exactly `observed` of them.
export function hypergeometric(deckSize: number, successes: number, draws: number, observed: number): number {
  const seen = Math.min(draws, deckSize);
  const total = choose(deckSize, seen);
  if (total === 0) {
    return 0;
  }
  return (choose(successes, observed) * choose(deckSize - successes, seen - observed)) / total;
}

// The chance of at least `minimum` matching cards among `draws` cards.
export function atLeast(deckSize: number, successes: number, draws: number, minimum: number): number {
  if (minimum <= 0) {
    return 1;
  }
  const seen = Math.min(draws, deckSize);
  let chance = 0;
  for (let observed = minimum; observed <= Math.min(seen, successes); observed += 1) {
    chance += hypergeometric(deckSize, successes, seen, observed);
  }
  // Rounding can push a sum of terms a hair past 1.
  return Math.min(chance, 1);
}

// Cards seen by the given turn: the opening 7, plus one draw a turn, except turn 1 on the play.
export function cardsSeenByTurn(turn: number, onThePlay: boolean): number {
  return OPENING_HAND_SIZE + turn - (onThePlay ? 1 : 0);
}

export interface LandCountChance {
  chance: number;
  lands: number;
}

export function openingHandLandOdds(deckSize: number, lands: number): LandCountChance[] {
  const handSize = Math.min(OPENING_HAND_SIZE, deckSize);
  return Array.from({ length: handSize + 1 }, (_, count) => ({
    chance: hypergeometric(deckSize, lands, handSize, count),
    lands: count
  }));
}

export function averageOpeningHandLands(deckSize: number, lands: number): number {
  return deckSize === 0 ? 0 : (Math.min(OPENING_HAND_SIZE, deckSize) * lands) / deckSize;
}

export interface TurnChance {
  onTheDraw: number;
  onThePlay: number;
  turn: number;
}

// The chance of having played a land every turn so far: at least N lands seen by turn N.
export function landDropOdds(deckSize: number, lands: number): TurnChance[] {
  return ODDS_TURNS.map((turn) => ({
    onTheDraw: atLeast(deckSize, lands, cardsSeenByTurn(turn, false), turn),
    onThePlay: atLeast(deckSize, lands, cardsSeenByTurn(turn, true), turn),
    turn
  }));
}

// The chance of at least one of `copies` copies of a card by each turn.
export function cardByTurnOdds(deckSize: number, copies: number): TurnChance[] {
  return ODDS_TURNS.map((turn) => ({
    onTheDraw: atLeast(deckSize, copies, cardsSeenByTurn(turn, false), 1),
    onThePlay: atLeast(deckSize, copies, cardsSeenByTurn(turn, true), 1),
    turn
  }));
}

// Whole percents for most values; one decimal near the ends, where whole percents would mislead.
export function formatChance(chance: number): string {
  if (chance <= 0) {
    return "0%";
  }
  if (chance >= 1) {
    return "100%";
  }
  const percent = chance * 100;
  if (percent < 0.1) {
    return "<0.1%";
  }
  if (percent > 99.9) {
    return ">99.9%";
  }
  if (percent < 1 || percent > 99) {
    return `${percent.toFixed(1)}%`;
  }
  return `${Math.round(percent)}%`;
}

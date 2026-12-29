import type { PlayoffMatch } from "../../api/seasons";
import { ordinal } from "../../app/formatCount";

export const PLAY_IN_STAGE = "play_in";

// How a match's line reaches the match its winner goes to: from above or below that match's line, straight across
// to the center final, or to the center's stacked pair of finals (#746).
export type BracketLink = "center" | "lower" | "pair" | "upper";

export interface BracketMatchCell {
  kind: "match";
  column: number;
  row: number;
  rowSpan: number;
  side: "left" | "right" | null;
  link: BracketLink | null;
  // Whether a match on its outer side feeds it, so a line comes in.
  hasFeeder: boolean;
  match: PlayoffMatch;
  // A final for the losers of this final's own feeders, stacked under it: 7th Place under 5th Place.
  companion: PlayoffMatch | null;
}

// The place a play-in's loser takes, beside 3rd Place.
export interface BracketPlaceCell {
  kind: "place";
  column: number;
  row: number;
  rowSpan: number;
  match: PlayoffMatch;
  place: number;
}

export type BracketCell = BracketMatchCell | BracketPlaceCell;

export interface BracketColumnHead {
  column: number;
  name: string;
  startDate: string | null;
  endDate: string | null;
}

export interface BracketTier {
  key: string;
  heads: BracketColumnHead[];
  rows: number;
  cells: BracketCell[];
}

export interface BracketLayout {
  columns: number;
  tiers: BracketTier[];
}

export interface BracketRound {
  key: string;
  name: string;
  matches: PlayoffMatch[];
}

// The bracket from the Championship in the center out to each side, then under it on the same columns: the play-in,
// 3rd Place and the play-in loser's place, and each other placement bracket around its final (#746). A match feeding
// its final's player one slot sits above (or, for the center, left of) the one feeding player two.
export function bracketLayout(matches: PlayoffMatch[]): BracketLayout {
  const feeders = (final: PlayoffMatch) =>
    matches
      .filter((match) => match.winnerToMatchId === final.id && match.bracketStage !== PLAY_IN_STAGE)
      .sort((first, second) => slotOrder(first.winnerToSlot) - slotOrder(second.winnerToSlot));
  const height = (match: PlayoffMatch): number => {
    const below = feeders(match);
    return below.length === 0 ? 0 : 1 + Math.max(...below.map(height));
  };
  const finals = matches
    .filter((match) => match.winnerPlace !== null)
    .sort((first, second) => (first.winnerPlace ?? 0) - (second.winnerPlace ?? 0));
  const championship = finals.find((match) => match.winnerPlace === 1) ?? null;
  const thirdPlace = finals.find((match) => match.winnerPlace === 3) ?? null;
  const playIn = matches.find((match) => match.bracketStage === PLAY_IN_STAGE) ?? null;
  const companionOf = (final: PlayoffMatch) => {
    const ownFeeders = feeders(final);
    return (
      finals.find((other) => {
        const losers = matches.filter((match) => match.loserToMatchId === other.id);
        return (
          other !== final &&
          other !== thirdPlace &&
          feeders(other).length === 0 &&
          losers.length > 0 &&
          losers.every((match) => ownFeeders.includes(match))
        );
      }) ?? null
    );
  };
  const companions = new Set(
    finals.filter((final) => final !== championship).flatMap((final) => companionOf(final) ?? [])
  );
  const trees = [
    ...(championship ? [championship] : []),
    ...finals.filter((final) => final !== championship && final !== thirdPlace && !companions.has(final))
  ];
  const columns = Math.max(1, playIn ? 3 : 1, ...trees.map((tree) => 2 * height(tree) + 1));
  const center = (columns + 1) / 2;

  function treeTier(final: PlayoffMatch): BracketTier {
    const rows = Math.max(1, 2 ** (height(final) - 1));
    const companion = final === championship ? null : companionOf(final);
    const cells: BracketMatchCell[] = [];
    const place = (
      match: PlayoffMatch,
      side: "left" | "right",
      level: number,
      row: number,
      rowSpan: number,
      link: BracketLink
    ) => {
      const below = feeders(match);
      cells.push({
        column: side === "left" ? center - level : center + level,
        companion: null,
        hasFeeder: below.length > 0,
        kind: "match",
        link,
        match,
        row,
        rowSpan,
        side
      });
      for (const feeder of below) {
        const isUpper = feeder.winnerToSlot !== "player_two";
        const half = rowSpan / 2;
        place(feeder, side, level + 1, isUpper ? row : row + half, half, isUpper ? "upper" : "lower");
      }
    };
    const below = feeders(final);
    cells.push({
      column: center,
      companion,
      hasFeeder: below.length > 0,
      kind: "match",
      link: null,
      match: final,
      row: 1,
      rowSpan: rows,
      side: null
    });
    for (const feeder of below) {
      place(feeder, feeder.winnerToSlot === "player_two" ? "right" : "left", 1, 1, rows, companion ? "pair" : "center");
    }
    const heads = cells.map((cell) => ({
      column: cell.column,
      endDate: cell.match.roundEndDate,
      name:
        cell.column === center && companion
          ? `${final.label.replace(/ Place$/, "")} and ${companion.label}`
          : roundGroupName(cell.match.label),
      startDate: cell.match.roundStartDate
    }));
    return { cells, heads: uniqueHeads(heads), key: final.id, rows };
  }

  const tiers: BracketTier[] = [];
  if (championship) {
    tiers.push(treeTier(championship));
  }
  const firstPlaces: BracketCell[] = [];
  if (playIn) {
    firstPlaces.push(lineCell(playIn, center - 1));
    if (playIn.loserPlace !== null) {
      firstPlaces.push({ column: center + 1, kind: "place", match: playIn, place: playIn.loserPlace, row: 1, rowSpan: 1 });
    }
  }
  if (thirdPlace) {
    firstPlaces.push(lineCell(thirdPlace, center));
  }
  if (firstPlaces.length > 0) {
    tiers.push({
      cells: firstPlaces,
      heads: firstPlaces
        .map((cell) => ({
          column: cell.column,
          endDate: cell.kind === "place" ? null : cell.match.roundEndDate,
          name: cell.kind === "place" ? `${ordinal(cell.place)} Place` : roundGroupName(cell.match.label),
          startDate: cell.kind === "place" ? null : cell.match.roundStartDate
        }))
        .sort((first, second) => first.column - second.column),
      key: "first-places",
      rows: 1
    });
  }
  for (const final of trees.filter((tree) => tree !== championship)) {
    tiers.push(treeTier(final));
  }

  // Matches the routing doesn't reach, such as a bracket saved before it, still show: on their own lines.
  const placed = new Set(
    tiers.flatMap((tier) =>
      tier.cells.flatMap((cell) => [cell.match.id, ...(cell.kind === "match" && cell.companion ? [cell.companion.id] : [])])
    )
  );
  const rest = matches
    .filter((match) => !placed.has(match.id))
    .sort((first, second) => first.roundNumber - second.roundNumber || first.matchNumber - second.matchNumber);
  if (rest.length > 0) {
    tiers.push({
      cells: rest.map((match, index) => ({
        ...lineCell(match, (index % columns) + 1),
        row: Math.floor(index / columns) + 1
      })),
      heads: [],
      key: "other",
      rows: Math.ceil(rest.length / columns)
    });
  }
  return { columns, tiers };
}

// The match whose winner or loser fills a slot, read from where each match sends its players (#739, AID-863); null when
// none does.
export function slotSource(
  matches: PlayoffMatch[],
  target: PlayoffMatch,
  slot: "player_one" | "player_two"
): { match: PlayoffMatch; outcome: "loser" | "winner" } | null {
  for (const match of matches) {
    if (match.winnerToMatchId === target.id && match.winnerToSlot === slot) {
      return { match, outcome: "winner" };
    }
    if (match.loserToMatchId === target.id && match.loserToSlot === slot) {
      return { match, outcome: "loser" };
    }
  }
  return null;
}

// The phone's rounds (#746): the play-in, the championship bracket's rounds from the outside in, the Championship,
// then every placement match.
export function bracketRounds(matches: PlayoffMatch[], layout: BracketLayout): BracketRound[] {
  const [main] = layout.tiers;
  const center = (layout.columns + 1) / 2;
  const championship = matches.find((match) => match.winnerPlace === 1) ?? null;
  const mainCells = main && championship && main.key === championship.id ? main.cells : [];
  const levels = new Map<number, PlayoffMatch[]>();
  for (const cell of mainCells) {
    const level = Math.abs(cell.column - center);
    if (level > 0) {
      levels.set(level, [...(levels.get(level) ?? []), cell.match]);
    }
  }
  const onRound = new Set([...levels.values()].flat().map((match) => match.id));
  const byMatchNumber = (list: PlayoffMatch[]) =>
    [...list].sort((first, second) => first.roundNumber - second.roundNumber || first.matchNumber - second.matchNumber);
  const rounds: BracketRound[] = [];
  const playIns = matches.filter((match) => match.bracketStage === PLAY_IN_STAGE);
  if (playIns.length > 0) {
    rounds.push({ key: "play-in", matches: byMatchNumber(playIns), name: "Play-in" });
  }
  for (const level of [...levels.keys()].sort((first, second) => second - first)) {
    const roundMatches = byMatchNumber(levels.get(level) ?? []);
    rounds.push({ key: `level-${level}`, matches: roundMatches, name: shortRoundName(roundMatches[0].label) });
  }
  if (championship) {
    rounds.push({ key: "final", matches: [championship], name: "Final" });
  }
  const places = matches.filter(
    (match) => match.bracketStage !== PLAY_IN_STAGE && match !== championship && !onRound.has(match.id)
  );
  if (places.length > 0) {
    rounds.push({ key: "places", matches: byMatchNumber(places), name: "Places" });
  }
  return rounds;
}

// The playoffs' current round: the one this week falls in; outside the rounds' weeks the first round with a match
// to decide, else the last.
export function currentRoundNumber(matches: PlayoffMatch[], today: string): number | null {
  if (matches.length === 0) {
    return null;
  }
  const thisWeek = matches.find(
    (match) =>
      match.roundStartDate !== null &&
      match.roundEndDate !== null &&
      match.roundStartDate <= today &&
      today <= match.roundEndDate
  );
  if (thisWeek) {
    return thisWeek.roundNumber;
  }
  const open = matches.filter((match) => match.winnerUserId === null).map((match) => match.roundNumber);
  return open.length > 0 ? Math.min(...open) : Math.max(...matches.map((match) => match.roundNumber));
}

export function lastRoundNumber(matches: PlayoffMatch[]): number {
  return Math.max(1, ...matches.map((match) => match.roundNumber));
}

// A round by its championship bracket match: the Quarterfinals, the Championship; else the play-in or its placement games.
export function roundName(matches: PlayoffMatch[], roundNumber: number): string {
  const inRound = matches.filter((match) => match.roundNumber === roundNumber);
  if (inRound.some((match) => match.winnerPlace === 1)) {
    return "Championship";
  }
  const named = inRound.find((match) => match.bracketStage === "championship") ?? inRound[0];
  return named ? roundGroupName(named.label) : "";
}

// A round's name from one of its matches: "Quarterfinal 2" is in the Quarterfinals, "First Round 3" the First Round.
export function roundGroupName(label: string): string {
  const base = label.replace(/ \d+$/, "");
  return /final$/i.test(base) ? `${base}s` : base;
}

const SHORT_ROUND_NAMES: Record<string, string> = {
  "First Round": "First round",
  Quarterfinals: "Quarters",
  Semifinals: "Semis"
};

function shortRoundName(label: string): string {
  const name = roundGroupName(label);
  return SHORT_ROUND_NAMES[name] ?? name;
}

function lineCell(match: PlayoffMatch, column: number): BracketMatchCell {
  return {
    column,
    companion: null,
    hasFeeder: false,
    kind: "match",
    link: null,
    match,
    row: 1,
    rowSpan: 1,
    side: null
  };
}

function slotOrder(slot: string | null): number {
  return slot === "player_two" ? 1 : 0;
}

// One head per column, from the column's first match, in column order.
function uniqueHeads(heads: BracketColumnHead[]): BracketColumnHead[] {
  const byColumn = new Map<number, BracketColumnHead>();
  for (const head of heads) {
    if (!byColumn.has(head.column)) {
      byColumn.set(head.column, head);
    }
  }
  return [...byColumn.values()].sort((first, second) => first.column - second.column);
}

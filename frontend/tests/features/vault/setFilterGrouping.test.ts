import { describe, expect, it } from "vitest";

import {
  filterSetsForQuery,
  groupSetFilterItems,
  setsForCards
} from "../../../src/features/vault/VaultCardPresentation";
import type { VaultCardSummary, VaultSetSearchItem } from "../../../src/features/vault/vaultDeckBuilderTypes";

function set(code: string, name: string, groupCode: string | null, groupName: string | null): VaultSetSearchItem {
  return { code, groupCode, groupName, id: `set-${code.toLowerCase()}`, name };
}

const starTrek = set("TRE", "Star Trek", "tre", "Star Trek");
const stardates = set("SDS", "Stardates", "tre", "Star Trek");
const spiderMan = set("SPM", "Marvel's Spider-Man", "spm", "Marvel's Spider-Man");
const spiderManEternal = set("SPE", "Marvel's Spider-Man Eternal", "spm", "Marvel's Spider-Man");
const marvelUniverse = set("MAR", "Marvel Universe", "spm", "Marvel's Spider-Man");

describe("set filter grouping", () => {
  it("groups sets under their Scryfall parent set, where the group's first set is", () => {
    expect(groupSetFilterItems([starTrek, spiderMan, stardates, spiderManEternal, marvelUniverse])).toEqual([
      { groupKey: "tre", groupName: "Star Trek", kind: "group", sets: [starTrek, stardates] },
      {
        groupKey: "spm",
        groupName: "Marvel's Spider-Man",
        kind: "group",
        sets: [spiderMan, spiderManEternal, marvelUniverse]
      }
    ]);
  });

  it("keeps two groups with the same name apart by their parent set codes", () => {
    const firstMasters = [set("MA1", "Masters One", "mas", "Masters"), set("MA2", "Masters Two", "mas", "Masters")];
    const secondMasters = [set("MB1", "Masters Three", "mbs", "Masters"), set("MB2", "Masters Four", "mbs", "Masters")];

    expect(groupSetFilterItems([...firstMasters, ...secondMasters])).toEqual([
      { groupKey: "mas", groupName: "Masters", kind: "group", sets: firstMasters },
      { groupKey: "mbs", groupName: "Masters", kind: "group", sets: secondMasters }
    ]);
  });

  it("does not group sets by their names", () => {
    const elvesVsGoblins = set("EVG", "Duel Decks: Elves vs. Goblins", "evg", "Duel Decks: Elves vs. Goblins");
    const jaceVsChandra = set("DD2", "Duel Decks: Jace vs. Chandra", "dd2", "Duel Decks: Jace vs. Chandra");
    // Not synced yet: each set is its own group.
    const foundations = set("FDN", "Foundations", null, null);
    const foundationsCommander = set("FDC", "Foundations Commander", null, null);

    expect(groupSetFilterItems([elvesVsGoblins, jaceVsChandra, foundations, foundationsCommander])).toEqual([
      { kind: "set", set: elvesVsGoblins },
      { kind: "set", set: jaceVsChandra },
      { kind: "set", set: foundations },
      { kind: "set", set: foundationsCommander }
    ]);
  });

  it("shows the only set of a group in the list as a plain set", () => {
    expect(groupSetFilterItems([stardates, spiderMan])).toEqual([
      { kind: "set", set: stardates },
      { kind: "set", set: spiderMan }
    ]);
  });

  it("groups the sets of a card list, as the deck, owned-card and pool filters use", () => {
    const card = (setCode: string, setName: string) =>
      ({ setCode, setGroupCode: "tre", setGroupName: "Star Trek", setName }) as VaultCardSummary;

    expect(groupSetFilterItems(setsForCards([card("SDS", "Stardates"), card("TRE", "Star Trek")]))).toEqual([
      {
        groupKey: "tre",
        groupName: "Star Trek",
        kind: "group",
        sets: [
          { code: "TRE", groupCode: "tre", groupName: "Star Trek", id: "deck-set-tre", name: "Star Trek" },
          { code: "SDS", groupCode: "tre", groupName: "Star Trek", id: "deck-set-sds", name: "Stardates" }
        ]
      }
    ]);
  });

  it("matches the set search to set names, codes and group names", () => {
    const sets = [starTrek, stardates, spiderMan];

    expect(filterSetsForQuery(sets, "sds")).toEqual([stardates]);
    expect(filterSetsForQuery(sets, "spider")).toEqual([spiderMan]);
    expect(filterSetsForQuery(sets, "star trek")).toEqual([starTrek, stardates]);
  });
});

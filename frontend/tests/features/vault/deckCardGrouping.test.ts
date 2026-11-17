import { describe, expect, it } from "vitest";

import { deckCardGroupName, groupDeckCards } from "../../../src/features/vault/deckCardGrouping";

function stack(name: string, typeLine: string) {
  return { card: { typeLine }, name };
}

describe("deck card grouping", () => {
  it("orders groups Creatures through Other, drops empty groups, and keeps each group's input order", () => {
    const groups = groupDeckCards([
      stack("Forest", "Basic Land - Forest"),
      stack("Opt", "Instant"),
      stack("Dungeon", "Dungeon"),
      stack("Grizzly Bears", "Creature - Bear"),
      stack("Shock", "Instant"),
      stack("Jace", "Legendary Planeswalker - Jace"),
      stack("Invasion", "Battle - Siege"),
      stack("Duress", "Sorcery"),
      stack("Sol Ring", "Artifact"),
      stack("Pacifism", "Enchantment - Aura"),
      stack("Llanowar Elves", "Creature - Elf Druid")
    ]);

    expect(groups.map((group) => group.name)).toEqual([
      "Creatures",
      "Planeswalkers",
      "Battles",
      "Instants",
      "Sorceries",
      "Artifacts",
      "Enchantments",
      "Lands",
      "Other"
    ]);
    expect(groups[0]?.items.map((item) => item.name)).toEqual(["Grizzly Bears", "Llanowar Elves"]);
    expect(groups[3]?.items.map((item) => item.name)).toEqual(["Opt", "Shock"]);
    expect(groupDeckCards([stack("Opt", "Instant")]).map((group) => group.name)).toEqual(["Instants"]);
  });

  it.each([
    ["Artifact Creature — Golem", "Creatures"],
    ["Legendary Enchantment Creature — God", "Creatures"],
    ["Land Creature — Forest Dryad", "Creatures"],
    ["Legendary Creature - Human Avatar Ally", "Creatures"],
    ["Creature — Elf Knight // Sorcery — Adventure", "Creatures"],
    ["Sorcery // Land", "Sorceries"],
    ["Kindred Instant — Elf", "Instants"],
    ["Legendary Enchantment Artifact", "Artifacts"],
    ["Artifact Land", "Artifacts"],
    ["Basic Land — Forest", "Lands"],
    ["Conspiracy", "Other"],
    ["", "Other"]
  ])("puts %j in %s", (typeLine, group) => {
    expect(deckCardGroupName(typeLine)).toBe(group);
  });
});

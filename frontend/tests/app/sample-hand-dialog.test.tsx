import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SampleHandDialog } from "../../src/features/vault/SampleHandDialog";
import type { VaultCardSummary } from "../../src/features/vault/vaultDeckBuilderTypes";

function vaultCard(name: string, typeLine: string): VaultCardSummary {
  return {
    cardId: name.toLowerCase().replace(/\W+/g, "-"),
    collectorNumber: "1",
    colors: [],
    finishes: ["nonfoil"],
    imageUris: { normal: `https://cards.scryfall.io/normal/${encodeURIComponent(name)}.jpg` },
    keywords: [],
    layout: "normal",
    manaCost: "",
    manaValue: "1",
    name,
    oracleText: null,
    power: null,
    rarity: "common",
    setCode: "tst",
    setGroupCode: null,
    setGroupName: null,
    setIconSvgUri: null,
    setName: "Test",
    setReleasedAt: null,
    toughness: null,
    typeLine
  };
}

// 17 Mountains then 23 numbered spells: with keepOrder the hand is always the deck's first cards.
const MOUNTAIN = vaultCard("Mountain", "Basic Land - Mountain");
const DECK: VaultCardSummary[] = [
  ...Array.from({ length: 17 }, () => MOUNTAIN),
  ...Array.from({ length: 23 }, (_, index) => vaultCard(`Spell ${index + 1}`, "Instant"))
];
// Swaps every card with itself, so the library keeps the deck's order.
const keepOrder = (maxExclusive: number) => maxExclusive - 1;

function renderDialog(cards: VaultCardSummary[] = DECK, onClose = vi.fn()) {
  render(<SampleHandDialog cards={cards} deckName="Mono Red" onClose={onClose} randomInt={keepOrder} />);
  return { dialog: screen.getByRole("dialog", { name: "Sample hand: Mono Red" }), onClose };
}

function handStatus(dialog: HTMLElement): string[] {
  return within(within(dialog).getByRole("list", { name: "Hand status" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

function handCardNames(dialog: HTMLElement): string[] {
  return within(within(dialog).getByRole("list", { name: "Hand" }))
    .getAllByRole("img")
    .map((image) => image.getAttribute("alt") ?? "");
}

function button(dialog: HTMLElement, name: string): HTMLButtonElement {
  return within(dialog).getByRole("button", { name }) as HTMLButtonElement;
}

describe("Sample hand dialog (#662)", () => {
  it("opens on a 7-card hand from the top of the shuffled deck, with its counts", () => {
    const { dialog } = renderDialog();

    expect(handCardNames(dialog)).toEqual(Array.from({ length: 7 }, () => "Mountain"));
    expect(handStatus(dialog)).toEqual(["0 mulligans", "7 cards in hand, 7 lands", "33 cards in library"]);
    expect(within(dialog).getByText("Uses the deck as it is now, unsaved changes included. Nothing is saved.")).toBeTruthy();
    expect(button(dialog, "Sample hand").getAttribute("aria-pressed")).toBe("true");
  });

  it("draws the top card of the library and says what it drew", async () => {
    const user = userEvent.setup();
    const { dialog } = renderDialog([...DECK.slice(17, 24), MOUNTAIN]);

    await user.click(button(dialog, "Draw a card"));

    expect(handCardNames(dialog).at(-1)).toBe("Mountain");
    expect(handStatus(dialog)).toEqual(["0 mulligans", "8 cards in hand, 1 land", "1 card drawn", "0 cards in library"]);
    expect(within(dialog).getByText("Drew Mountain.")).toBeTruthy();
    expect(button(dialog, "Draw a card").disabled).toBe(true);
  });

  it("takes a London mulligan: choose the bottom cards before Draw comes back", async () => {
    const user = userEvent.setup();
    const { dialog } = renderDialog();

    await user.click(button(dialog, "Mulligan"));
    await user.click(button(dialog, "Mulligan"));

    expect(handStatus(dialog)[0]).toBe("2 mulligans");
    expect(within(dialog).getByText(/Mulligan to 5: choose 2 cards to put on the bottom \(0 of 2 chosen\)\./)).toBeTruthy();
    expect(button(dialog, "Draw a card").disabled).toBe(true);
    expect(button(dialog, "Put on bottom").disabled).toBe(true);

    const choices = within(dialog).getAllByRole("button", { name: "Put Mountain on the bottom" });
    expect(choices).toHaveLength(7);
    await user.click(choices[0]!);
    await user.click(choices[1]!);
    // A third choice is ignored: two cards go to the bottom.
    await user.click(choices[2]!);
    expect(choices.map((choice) => choice.getAttribute("aria-pressed"))).toEqual([
      "true",
      "true",
      "false",
      "false",
      "false",
      "false",
      "false"
    ]);

    await user.click(button(dialog, "Put on bottom"));

    expect(handStatus(dialog)).toEqual(["2 mulligans", "5 cards in hand, 5 lands", "35 cards in library"]);
    expect(within(dialog).queryByRole("button", { name: "Put on bottom" })).toBeNull();
    expect(button(dialog, "Draw a card").disabled).toBe(false);
  });

  it("starts over with New hand, and turns Mulligan off at a hand of one", async () => {
    const user = userEvent.setup();
    const { dialog } = renderDialog();

    for (let mulligan = 0; mulligan < 6; mulligan += 1) {
      await user.click(button(dialog, "Mulligan"));
    }
    expect(handStatus(dialog)[0]).toBe("6 mulligans");
    expect(button(dialog, "Mulligan").disabled).toBe(true);

    await user.click(button(dialog, "New hand"));
    expect(handStatus(dialog)).toEqual(["0 mulligans", "7 cards in hand, 7 lands", "33 cards in library"]);
    expect(button(dialog, "Mulligan").disabled).toBe(false);
  });

  it("shows the deck's odds and keeps the hand when switching back", async () => {
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(button(dialog, "Draw a card"));

    await user.click(button(dialog, "Odds"));

    expect(within(dialog).getByText(/40 cards, 17 lands\. The odds assume you keep your opening 7\./)).toBeTruthy();
    const opening = within(dialog).getByRole("table", { name: "Lands in the opening hand" });
    expect(within(opening).getByRole("row", { name: "3 32%" })).toBeTruthy();
    expect(within(opening).getByRole("row", { name: "Average 3.0" })).toBeTruthy();
    const landDrops = within(dialog).getByRole("table", { name: "Land drops: a land every turn so far" });
    expect(within(landDrops).getByRole("row", { name: "3 84% 90%" })).toBeTruthy();

    // Opens on the first spell by name; picking another card changes the table.
    const cardSelect = within(dialog).getByLabelText("Card") as HTMLSelectElement;
    expect(cardSelect.value).toBe("Spell 1");
    expect(within(dialog).getByRole("table", { name: "At least one Spell 1" })).toBeTruthy();
    await user.selectOptions(cardSelect, "Mountain");
    const mountains = within(dialog).getByRole("table", { name: "At least one Mountain" });
    expect(within(mountains).getByRole("row", { name: "1 99% 99.4%" })).toBeTruthy();

    await user.click(button(dialog, "Sample hand"));
    expect(handStatus(dialog)).toContain("1 card drawn");
  });

  it("closes from Close and from Escape", async () => {
    const user = userEvent.setup();
    const { dialog, onClose } = renderDialog();

    await user.click(button(dialog, "Close"));
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { VaultCardTable } from "../../src/features/vault/VaultCardTable";
import { VaultSearchCardTile } from "../../src/features/vault/VaultCardPresentation";
import type { OwnedVaultCard, VaultCardSummary } from "../../src/features/vault/vaultDeckBuilderTypes";

const SERRA_ANGEL: VaultCardSummary = {
  cardId: "serra-angel-m10-39",
  collectorNumber: "39",
  colors: ["W"],
  finishes: ["Nonfoil"],
  imageUris: { normal: "https://cards.example.test/serra-angel.jpg" },
  keywords: ["Flying", "Vigilance"],
  layout: "normal",
  manaCost: "{3}{W}{W}",
  manaValue: "5",
  name: "Serra Angel",
  oracleText: "Flying, vigilance",
  power: "4",
  rarity: "Uncommon",
  setCode: "M10",
  setGroupCode: null,
  setGroupName: null,
  setIconSvgUri: null,
  setName: "Magic 2010",
  setReleasedAt: null,
  toughness: "4",
  typeLine: "Creature - Angel"
};

const OWNED_SERRA_ANGEL: OwnedVaultCard = {
  ...SERRA_ANGEL,
  finish: "nonfoil",
  ownershipId: "owned-serra-angel",
  personalQuantity: 1,
  quantity: 1,
  seasonFloorQuantity: 0,
  seasonHolds: []
};

// A card image the browser could not load shows a framed card with the card's name and mana cost (#683).
function expectFramedCard(fallback: HTMLElement) {
  expect(fallback.className).toContain("psl-card-image-fallback");
  expect(fallback.textContent).toContain("Serra Angel");
  expect(within(fallback).getByLabelText("Mana cost 3 W W")).toBeTruthy();
}

describe("card images that fail to load (#683)", () => {
  it("shows a card tile's name and mana cost in a framed card, never a broken image", () => {
    render(
      <VaultSearchCardTile card={SERRA_ANGEL} isSelected={false} onSelect={vi.fn()} selectionMode={false} />
    );
    const tile = screen.getByRole("article", { name: "Serra Angel" });
    const image = within(tile).getByRole("img", { name: "Serra Angel" });
    expect(image.tagName).toBe("IMG");

    fireEvent.error(image);

    expect(tile.querySelector("img")).toBeNull();
    const fallback = within(tile).getByRole("img", { name: "Serra Angel" });
    expect(fallback.className).toContain("psl-vault-search-card-image");
    expectFramedCard(fallback);
  });

  it("shows the framed card in a Vault table row's art cell", () => {
    render(
      <VaultCardTable
        ariaLabel="Vault cards"
        cards={[OWNED_SERRA_ANGEL]}
        isSelected={() => false}
        onAdjustQuantity={vi.fn()}
        onDragEnd={vi.fn()}
        onDragStart={vi.fn()}
        onMouseDown={vi.fn()}
        onOrderChange={vi.fn()}
        onSelect={vi.fn()}
        onSelectionChange={vi.fn()}
        order="name_asc"
        selectedQuantity={() => 0}
      />
    );
    const table = screen.getByRole("table", { name: "Vault cards" });
    const art = table.querySelector("img.psl-vault-card-table-art") as HTMLElement;

    fireEvent.error(art);

    expect(table.querySelector("img.psl-vault-card-table-art")).toBeNull();
    expectFramedCard(table.querySelector(".psl-vault-card-table-art") as HTMLElement);
  });
});

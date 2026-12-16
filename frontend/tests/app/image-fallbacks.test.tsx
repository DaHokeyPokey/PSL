import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { PlayerAvatar } from "../../src/components/PlayerAvatar";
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
    // A tile with no checkbox keeps the plain frame.
    expect(tile.className).not.toContain("psl-vault-search-card-tile-selectable");
  });

  it("keeps a selectable tile's framed name below its checkbox and delete button, as on Weekly Add", () => {
    render(
      <VaultSearchCardTile
        card={SERRA_ANGEL}
        isSelected={true}
        onDelete={vi.fn()}
        onSelect={vi.fn()}
        onSelectionChange={vi.fn()}
        selectionMode={true}
      />
    );
    const tile = screen.getByRole("article", { name: "Serra Angel" });
    fireEvent.mouseEnter(tile);
    fireEvent.error(within(tile).getByRole("img", { name: "Serra Angel" }));

    expect(within(tile).getByRole("checkbox", { name: "Select Serra Angel" })).toBeTruthy();
    expect(within(tile).getByRole("button", { name: "Delete Serra Angel" })).toBeTruthy();
    expectFramedCard(within(tile).getByRole("img", { name: "Serra Angel" }));
    expect(tile.className).toContain("psl-vault-search-card-tile-selectable");
    // The delete button's bottom edge is 0.2rem + 2.1rem = 2.3rem down (the checkbox's is 1.81rem), and a hovered
    // card lifts 0.16rem, so the frame's top inset must be more than 2.46rem.
    const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");
    const insetRule = appStyles.match(
      /\n\.psl-vault-search-card-tile-selectable \.psl-card-image-fallback \{([^}]*)\}/
    )?.[1];
    const inset = Number.parseFloat(insetRule?.match(/padding-top: ([\d.]+)rem;/)?.[1] ?? "0");
    expect(inset).toBeGreaterThan(2.46);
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

describe("player avatars (#683)", () => {
  const INITIALS_PREFIX = "data:image/svg+xml;utf8,";

  it.each([
    ["A \u{1F600}", "A\u{1F600}"],
    ["A & B", "A&"]
  ])("shows %s's picture and, when it fails, a valid initials picture", (name, initials) => {
    render(<PlayerAvatar alt="Player picture" name={name} src="https://avatars.example.test/player.png" />);
    const picture = screen.getByRole("img", { name: "Player picture" });
    expect(picture.getAttribute("src")).toBe("https://avatars.example.test/player.png");

    fireEvent.error(picture);

    const source = screen.getByRole("img", { name: "Player picture" }).getAttribute("src") ?? "";
    expect(source.startsWith(INITIALS_PREFIX)).toBe(true);
    const svg = new DOMParser().parseFromString(
      decodeURIComponent(source.slice(INITIALS_PREFIX.length)),
      "image/svg+xml"
    );
    expect(svg.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(svg.querySelector("text")?.textContent?.trim()).toBe(initials);
  });
});

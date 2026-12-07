import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DeckBoxCard, type DeckBoxCardDeck } from "../../src/features/vault/DeckBoxCard";

type DeckCardSummary = NonNullable<DeckBoxCardDeck["representativeCard"]>;

function deckCard(id: string, name: string, imageUris: Record<string, unknown>): DeckCardSummary {
  return {
    id,
    name,
    set: {
      id: "set-1",
      code: "cns",
      name: "Conspiracy",
      releasedAt: null,
      iconSvgUri: null,
      groupCode: null,
      groupName: null
    },
    collectorNumber: "1",
    rarity: "common",
    manaCost: "{U}",
    cmc: 1,
    typeLine: "Instant",
    oracleText: "Draw three cards.",
    imageUris
  };
}

const representativeCard = deckCard("card-1", "Brainstorm", {
  art_crop: "https://cards.example/brainstorm-art.jpg",
  normal: "https://cards.example/brainstorm.jpg"
});

const profileDeck: DeckBoxCardDeck = {
  id: "deck-1",
  name: "Azorius Control",
  cardCount: 60,
  minimumLegalCardCount: 60,
  representativeCard,
  colorIdentity: ["W", "U"],
  keyCards: []
};

describe("DeckBoxCard", () => {
  it("renders the cover's art crop, metadata, context, and colored identity", () => {
    const { container } = render(
      <DeckBoxCard context="profile" deck={profileDeck} onOpen={vi.fn()} />
    );

    expect(
      screen.getByRole("button", {
        name: /Azorius Control.*60 \/ 60 cards.*White and Blue color identity/
      })
    ).toBeTruthy();
    expect(screen.getByText("60 / 60 cards")).toBeTruthy();
    expect(screen.getByText("Profile")).toBeTruthy();
    expect(screen.getByText("White and Blue color identity")).toBeTruthy();

    const image = container.querySelector(".psl-deck-box-card-art");
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.getAttribute("loading")).toBe("lazy");
    expect(image?.getAttribute("src")).toBe("https://cards.example/brainstorm-art.jpg");
    expect(container.querySelectorAll(".psl-deck-box-card-identity-pip")).toHaveLength(2);
  });

  it("falls back to the full card image when the cover has no art crop", () => {
    const deck: DeckBoxCardDeck = {
      ...profileDeck,
      representativeCard: deckCard("card-1", "Brainstorm", { normal: "https://cards.example/brainstorm.jpg" })
    };

    const { container } = render(<DeckBoxCard context="profile" deck={deck} onOpen={vi.fn()} />);

    expect(container.querySelector(".psl-deck-box-card-art")?.getAttribute("src")).toBe(
      "https://cards.example/brainstorm.jpg"
    );
  });

  it("draws an empty box tinted by color identity, or neutral, for a deck with no cover", () => {
    const deck: DeckBoxCardDeck = {
      ...profileDeck,
      cardCount: 40,
      minimumLegalCardCount: 60,
      name: "Colorless Draft",
      representativeCard: null,
      colorIdentity: []
    };

    const { container, rerender } = render(<DeckBoxCard context="season" deck={deck} onOpen={vi.fn()} />);

    expect(screen.getByText("Colorless Draft")).toBeTruthy();
    expect(screen.getByText("40 / 60 cards")).toBeTruthy();
    expect(screen.getByText("Season")).toBeTruthy();
    expect(screen.queryByText("No representative art")).toBeNull();
    expect(screen.getByText("Colorless identity")).toBeTruthy();
    expect(container.querySelectorAll(".psl-deck-box-card-identity-pip")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
    const emptyBox = container.querySelector<HTMLElement>(".psl-deck-box-card-empty-box");
    expect(emptyBox?.dataset.identity).toBe("C");
    const neutralTint = emptyBox?.style.getPropertyValue("--psl-deck-box-tint");
    expect(neutralTint).toBeTruthy();

    rerender(<DeckBoxCard context="season" deck={{ ...deck, colorIdentity: ["W", "U"] }} onOpen={vi.fn()} />);

    const tintedBox = container.querySelector<HTMLElement>(".psl-deck-box-card-empty-box");
    expect(tintedBox?.dataset.identity).toBe("WU");
    expect(tintedBox?.style.getPropertyValue("--psl-deck-box-tint")).not.toBe(neutralTint);
  });

  it("peeks up to three key cards out of the box, never the cover card", () => {
    const keyCard = (name: string) =>
      deckCard(`card-${name}`, name, { normal: `https://cards.example/${name}.jpg` });
    const deck: DeckBoxCardDeck = {
      ...profileDeck,
      // The default cover is the top key card; another printing of it is no peek card either.
      keyCards: [
        deckCard("card-2", "Brainstorm", { normal: "https://cards.example/brainstorm-2.jpg" }),
        keyCard("counterspell"),
        keyCard("opt"),
        keyCard("ponder"),
        keyCard("preordain")
      ]
    };

    const { container, rerender } = render(<DeckBoxCard context="profile" deck={deck} onOpen={vi.fn()} />);

    const peeks = [...container.querySelectorAll(".psl-deck-box-card-peek")];
    expect(peeks.map((peek) => peek.getAttribute("src"))).toEqual([
      "https://cards.example/counterspell.jpg",
      "https://cards.example/opt.jpg",
      "https://cards.example/ponder.jpg"
    ]);
    expect(peeks.every((peek) => peek.getAttribute("alt") === "")).toBe(true);

    rerender(<DeckBoxCard context="profile" deck={{ ...deck, keyCards: [] }} onOpen={vi.fn()} />);
    expect(container.querySelector(".psl-deck-box-card-peek")).toBeNull();
  });

  it("opens from click and keyboard activation", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<DeckBoxCard context="profile" deck={profileDeck} onOpen={onOpen} />);

    const button = screen.getByRole("button", { name: /Azorius Control/ });
    await user.click(button);
    expect(onOpen).toHaveBeenCalledWith("deck-1");

    onOpen.mockClear();
    button.focus();
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledWith("deck-1");
  });

  it("keeps visual lid layers decorative and exposes motion hooks", () => {
    const { container } = render(<DeckBoxCard context="profile" deck={profileDeck} onOpen={vi.fn()} />);

    const card = container.querySelector(".psl-deck-box-card");
    const visual = container.querySelector(".psl-deck-box-card-visual");
    const lid = container.querySelector(".psl-deck-box-card-lid");

    expect(card).toBeTruthy();
    expect(visual?.getAttribute("aria-hidden")).toBe("true");
    expect(lid?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector(".psl-deck-box-card-identity .is-sr-only")).toBeTruthy();
  });
});

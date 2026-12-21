import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { DeckBoxCard, type DeckBoxCardDeck } from "../../src/features/vault/DeckBoxCard";

const appStyles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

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
    colors: ["U"],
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
  colorIdentity: ["W", "U"]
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

  it("shows the cover card's name and mana cost in a framed card when its art fails to load (#683)", () => {
    const { container } = render(<DeckBoxCard context="profile" deck={profileDeck} onOpen={vi.fn()} />);

    fireEvent.error(container.querySelector("img.psl-deck-box-card-art") as HTMLElement);

    expect(container.querySelector("img")).toBeNull();
    const fallback = container.querySelector(".psl-deck-box-card-art.psl-card-image-fallback");
    expect(fallback?.textContent).toContain("Brainstorm");
    expect(fallback?.querySelector('[aria-label="Mana cost U"]')).toBeTruthy();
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

  it("shows only the cover art, with no key cards peeking out of the box", () => {
    const keyCard = (name: string) =>
      deckCard(`card-${name}`, name, { normal: `https://cards.example/${name}.jpg` });
    // Deck summaries still carry key cards for the table view (#578); the tile ignores them.
    const deck = {
      ...profileDeck,
      keyCards: ["counterspell", "opt", "ponder", "preordain", "fact-or-fiction"].map(keyCard)
    };

    const { container } = render(<DeckBoxCard context="profile" deck={deck} onOpen={vi.fn()} />);

    expect(container.querySelector(".psl-deck-box-card-peek")).toBeNull();
    expect([...container.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([
      "https://cards.example/brainstorm-art.jpg"
    ]);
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

  it("keeps the picture decorative, with no lid over the cover", () => {
    const { container } = render(<DeckBoxCard context="profile" deck={profileDeck} onOpen={vi.fn()} />);

    expect(container.querySelector(".psl-deck-box-card-visual")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector(".psl-deck-box-card-lid")).toBeNull();
    expect(container.querySelector(".psl-deck-box-card-identity .is-sr-only")?.textContent).toBe(
      "White and Blue color identity"
    );
  });

  it("styles the cover edge to edge across the picture, with no peek card or lid rules", () => {
    // No inset and no dark rim: the art, or the empty box, fills the picture under its gold border.
    expect(appStyles).toContain(
      ".psl-deck-box-card-interior {\n  position: absolute;\n  inset: 0;\n  display: grid;\n  place-items: center;\n  overflow: hidden;\n}"
    );
    expect(appStyles).toContain(".psl-deck-box-card-art {\n  object-fit: cover;\n}");
    expect(appStyles).not.toMatch(/\.psl-deck-box-card-(peek|lid)/);
    // The tile's own hover lift still stops for reduced motion.
    expect(appStyles).toContain(
      "@media (prefers-reduced-motion: reduce) {\n  .psl-deck-box-card {\n    transition: none;\n  }\n\n  .psl-deck-box-card:hover,\n  .psl-deck-box-card:focus-visible {\n    transform: none;\n  }\n}"
    );
  });
});

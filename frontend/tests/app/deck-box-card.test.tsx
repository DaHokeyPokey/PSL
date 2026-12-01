import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DeckBoxCard, type DeckBoxCardDeck } from "../../src/features/vault/DeckBoxCard";

const representativeCard = {
  id: "card-1",
  name: "Brainstorm",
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
  imageUris: {
    normal: "https://cards.example/brainstorm.jpg"
  }
} satisfies NonNullable<DeckBoxCardDeck["representativeCard"]>;

const profileDeck: DeckBoxCardDeck = {
  id: "deck-1",
  name: "Azorius Control",
  cardCount: 60,
  minimumLegalCardCount: 60,
  representativeCard,
  colorIdentity: ["W", "U"]
};

describe("DeckBoxCard", () => {
  it("renders art, metadata, context, and colored identity", () => {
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

    const image = container.querySelector("img");
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.getAttribute("loading")).toBe("lazy");
    expect(image?.getAttribute("src")).toBe("https://cards.example/brainstorm.jpg");
    expect(container.querySelectorAll(".psl-deck-box-card-identity-pip")).toHaveLength(2);
  });

  it("renders colorless and no-art fallbacks", () => {
    const deck: DeckBoxCardDeck = {
      ...profileDeck,
      cardCount: 40,
      minimumLegalCardCount: 60,
      name: "Colorless Draft",
      representativeCard: null,
      colorIdentity: []
    };

    const { container } = render(<DeckBoxCard context="season" deck={deck} onOpen={vi.fn()} />);

    expect(screen.getByText("Colorless Draft")).toBeTruthy();
    expect(screen.getByText("40 / 60 cards")).toBeTruthy();
    expect(screen.getByText("Season")).toBeTruthy();
    expect(screen.getByText("No representative art")).toBeTruthy();
    expect(screen.getByText("Colorless identity")).toBeTruthy();
    expect(container.querySelectorAll(".psl-deck-box-card-identity-pip")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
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

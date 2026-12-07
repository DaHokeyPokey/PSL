import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DeckCardSummary } from "../../src/api/decks";
import { DeckCoverDialog, type DeckCoverDialogDeck } from "../../src/features/vault/DeckCoverDialog";
import type { VaultCardSummary } from "../../src/features/vault/vaultDeckBuilderTypes";

function vaultCard(cardId: string, name: string, imageUris: Record<string, unknown>): VaultCardSummary {
  return {
    cardId,
    collectorNumber: cardId.replace(/\D/g, "") || "1",
    colors: [],
    finishes: ["nonfoil"],
    imageUris,
    keywords: [],
    layout: "normal",
    manaCost: "{R}",
    manaValue: "1",
    name,
    oracleText: null,
    power: null,
    rarity: "common",
    setCode: "zen",
    setGroupCode: null,
    setGroupName: null,
    setIconSvgUri: null,
    setName: "Zendikar",
    setReleasedAt: null,
    toughness: null,
    typeLine: "Instant"
  };
}

function keyCard(id: string, name: string): DeckCardSummary {
  return {
    id,
    name,
    set: {
      id: "set-zen",
      code: "zen",
      name: "Zendikar",
      releasedAt: null,
      iconSvgUri: null,
      groupCode: null,
      groupName: null
    },
    collectorNumber: "1",
    rarity: "rare",
    manaCost: "{R}",
    cmc: 1,
    typeLine: "Instant",
    oracleText: null,
    imageUris: {}
  };
}

const zap = vaultCard("card-3", "Zap", { art_crop: "https://cards.example/zap-art.jpg" });
const mesa = vaultCard("card-1", "Arid Mesa", {
  art_crop: "https://cards.example/mesa-art.jpg",
  normal: "https://cards.example/mesa.jpg"
});
const burst = vaultCard("card-2", "Burst Lightning", { normal: "https://cards.example/burst.jpg" });
const burstPromo = vaultCard("card-202", "Burst Lightning", { art_crop: "https://cards.example/burst-promo.jpg" });

const deck: DeckCoverDialogDeck = {
  coverCardPrintingId: null,
  isLoaded: true,
  keyCards: [keyCard("card-3", "Zap")],
  name: "Burn",
  representativeCard: keyCard("card-3", "Zap"),
  // Two copies of one printing show once; each printing shows, with its own art.
  savedCards: [burst, zap, mesa, burst, burstPromo].map((card, index) => ({
    card,
    selectedCardId: `selected-${index}`
  }))
};

function coverOptions(dialog: HTMLElement): HTMLElement[] {
  return within(dialog).getAllByRole("button", { name: / as the cover$/ });
}

describe("DeckCoverDialog", () => {
  it("lists the deck's cards' art crops, key cards first, then by name, and marks the cover", () => {
    render(<DeckCoverDialog deck={deck} loadError={null} onChoose={vi.fn()} onClose={vi.fn()} onRetry={vi.fn()} />);

    const dialog = screen.getByRole("dialog", { name: "Change cover" });
    const options = coverOptions(dialog);
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual([
      "Use Zap (ZEN 3) as the cover",
      "Use Arid Mesa (ZEN 1) as the cover",
      "Use Burst Lightning (ZEN 2) as the cover",
      "Use Burst Lightning (ZEN 202) as the cover"
    ]);
    expect(options.map((option) => option.querySelector("img")?.getAttribute("src"))).toEqual([
      "https://cards.example/zap-art.jpg",
      "https://cards.example/mesa-art.jpg",
      // No art crop: the full card image.
      "https://cards.example/burst.jpg",
      "https://cards.example/burst-promo.jpg"
    ]);
    // The cover showing now; with none chosen, Use default has nothing to clear.
    expect(options.map((option) => option.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect((within(dialog).getByRole("button", { name: "Use default" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("picks a card, or the default cover once one is chosen, and closes", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const onClose = vi.fn();
    render(
      <DeckCoverDialog
        deck={{ ...deck, coverCardPrintingId: "card-1", representativeCard: keyCard("card-1", "Arid Mesa") }}
        loadError={null}
        onChoose={onChoose}
        onClose={onClose}
        onRetry={vi.fn()}
      />
    );
    const dialog = screen.getByRole("dialog", { name: "Change cover" });

    expect(within(dialog).getByRole("button", { name: "Use Arid Mesa (ZEN 1) as the cover" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    await user.click(within(dialog).getByRole("button", { name: "Use Burst Lightning (ZEN 2) as the cover" }));
    await user.click(within(dialog).getByRole("button", { name: "Use default" }));
    await user.click(within(dialog).getByRole("button", { name: "Close cover chooser" }));
    await user.keyboard("{Escape}");

    expect(onChoose.mock.calls).toEqual([[burst], [null]]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("waits for the deck's cards, and says when the deck has none", () => {
    const { rerender } = render(
      <DeckCoverDialog deck={{ ...deck, isLoaded: false, savedCards: [] }} loadError={null} onChoose={vi.fn()} onClose={vi.fn()} onRetry={vi.fn()} />
    );

    expect(screen.getByRole("status").textContent).toBe("Loading the deck's cards.");
    expect(screen.queryAllByRole("button", { name: / as the cover$/ })).toEqual([]);

    rerender(
      <DeckCoverDialog
        deck={{ ...deck, keyCards: [], representativeCard: null, savedCards: [] }}
        loadError={null}
        onChoose={vi.fn()}
        onClose={vi.fn()}
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByRole("status").textContent).toBe("This deck has no cards to choose from.");
  });
});

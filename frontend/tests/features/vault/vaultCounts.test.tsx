import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ProfileDeckCollection } from "../../../src/api/decks";
import { CollectionSetsPanel } from "../../../src/features/vault/CollectionSetsPanel";
import {
  boldCounts,
  deckCardCountLabel,
  totalCardCountLabel,
  vaultCardTotalsLabel,
  vaultPagination,
  vaultRangeOfTotal,
  vaultSearchPagination
} from "../../../src/features/vault/VaultCardPresentation";
import type { OwnedVaultCard, VaultSearchResults } from "../../../src/features/vault/vaultDeckBuilderTypes";
import { switchLocale } from "../../locale";

// A Vault or Collection can hold thousands of cards: counts group thousands and agree in number (#686).
describe("Vault counts", () => {
  it("labels card counts in the viewer's locale", () => {
    switchLocale("en-US");
    expect(deckCardCountLabel(1)).toBe("1 card");
    expect(deckCardCountLabel(2500)).toBe("2,500 cards");
    expect(totalCardCountLabel(1)).toBe("1 total card");
    expect(totalCardCountLabel(1281)).toBe("1,281 total cards");
    expect(
      vaultCardTotalsLabel([{ cardId: "card-1", quantity: 1500 }] as OwnedVaultCard[], { owned: 1200, total: 1281 })
    ).toBe("1,200 / 1,281 owned · 1 printing · 1,500 copies");
  });

  it("groups thousands in the page ranges", () => {
    switchLocale("en-US");
    expect(vaultPagination(2500, 50, 21).rangeText).toBe("1,001-1,050 out of 2,500 cards");
    const results = {
      items: Array.from({ length: 50 }),
      pagination: { limit: 50, offset: 1000, totalCount: 31234 }
    } as unknown as VaultSearchResults;
    expect(vaultSearchPagination(results, 50, 21).rangeText).toBe("1,001-1,050 out of 31,234 cards");
  });

  it("writes the results bar's range as the mockup's \"1–100 of 237\" with its numbers bold (#788)", () => {
    switchLocale("en-US");
    expect(vaultRangeOfTotal({ endIndex: 1050, startIndex: 1000, totalCount: 31234 })).toBe("1,001–1,050 of 31,234");
    expect(vaultRangeOfTotal({ endIndex: 7, startIndex: 6, totalCount: 7 })).toBe("7 of 7");
    expect(vaultRangeOfTotal({ endIndex: 0, startIndex: 0, totalCount: 0 })).toBe("0 of 0");
    render(<p>{boldCounts("1–100 of 1,237 · lands hidden")}</p>);
    expect([...document.querySelectorAll("b")].map((bold) => bold.textContent)).toEqual(["1–100", "1,237"]);
    expect(document.querySelector("p")?.textContent).toBe("1–100 of 1,237 · lands hidden");
  });

  it("shows a Collection's set completion with grouped counts", () => {
    switchLocale("en-US");
    const collection = {
      priceCurrency: "usd",
      pricesSyncedAt: null,
      sets: [{ cardCount: 1249, ownedPrintingCount: 1001, set: { code: "plst", id: "set-1", name: "The List" } }],
      unpricedCardCount: 0,
      value: "0"
    } as unknown as ProfileDeckCollection;

    render(<CollectionSetsPanel collection={collection} />);

    expect(screen.getByRole("listitem").textContent).toBe("The List: 1,001 / 1,249");
  });
});

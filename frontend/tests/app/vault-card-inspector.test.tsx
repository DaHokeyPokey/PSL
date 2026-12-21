import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { VaultCardInspector } from "../../src/features/vault/VaultCardInspector";
import { CardTypeIcon, ManaSymbol } from "../../src/features/vault/VaultCardPresentation";
import type { OwnedVaultCard, VaultCardSummary } from "../../src/features/vault/vaultDeckBuilderTypes";
import {
  COUNTERSPELL_CARD,
  TRANSFORM_SEARCH_CARD,
  normalizedAppStyles,
  openSourceFromHome,
  renderVaultRoute,
  requestUrl,
  searchPaneCards,
  vaultRouteFetch
} from "./vault-test-support";

const STANDARD_CARD: VaultCardSummary = {
  cardId: "serra-angel-m10-39",
  collectorNumber: "39",
  colors: ["W"],
  finishes: ["Nonfoil", "Foil"],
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
  setIconSvgUri: "https://svgs.scryfall.io/sets/m10.svg",
  setName: "Magic 2010",
  setReleasedAt: null,
  toughness: "4",
  typeLine: "Creature - Angel"
};

const TRANSFORM_CARD: VaultCardSummary = {
  ...STANDARD_CARD,
  cardId: TRANSFORM_SEARCH_CARD.id,
  collectorNumber: "1",
  imageUris: TRANSFORM_SEARCH_CARD.image_uris,
  keywords: ["Flying", "Transform", "Earthbend"],
  layout: "transform",
  manaCost: "{2}{G}{W}{U}",
  name: TRANSFORM_SEARCH_CARD.name,
  oracleText: null,
  power: null,
  rarity: "Mythic",
  setCode: "TLA",
  setName: "Avatar: The Last Airbender",
  toughness: null,
  typeLine: ""
};

const SPARSE_CARD: VaultCardSummary = {
  cardId: "plains-m10-230",
  collectorNumber: "230",
  colors: [],
  finishes: [],
  imageUris: {},
  keywords: [],
  layout: null,
  manaCost: "",
  manaValue: "0",
  name: "Plains",
  oracleText: null,
  power: null,
  rarity: "",
  setCode: "M10",
  setGroupCode: null,
  setGroupName: null,
  setIconSvgUri: null,
  setName: "Magic 2010",
  setReleasedAt: null,
  toughness: null,
  typeLine: "Basic Land - Plains"
};

const HALVES_IMAGE = "https://cards.example.test/halves.jpg";

// As the sync saves a split, adventure or flip card (#838): one image, its halves under "parts", and the card's own
// text and stats its first half's.
function oneImageCard(name: string, layout: string, manaCost: string, parts: Record<string, string>[]): VaultCardSummary {
  return {
    ...STANDARD_CARD,
    cardId: `${layout}-card`,
    imageUris: { normal: HALVES_IMAGE, parts },
    keywords: [],
    layout,
    manaCost,
    name,
    oracleText: parts[0].oracle_text,
    power: parts[0].power ?? null,
    toughness: parts[0].toughness ?? null,
    typeLine: parts.map((part) => part.type_line).join(" // ")
  };
}

const SPLIT_CARD = oneImageCard("Alive // Well", "split", "{3}{G} // {W}", [
  { name: "Alive", mana_cost: "{3}{G}", type_line: "Sorcery", oracle_text: "Create a 3/3 green Centaur creature token." },
  { name: "Well", mana_cost: "{W}", type_line: "Sorcery", oracle_text: "You gain 2 life for each creature you control." }
]);

const ADVENTURE_CARD = oneImageCard("Animating Faerie // Bring to Life", "adventure", "{2}{U} // {2}{U}", [
  {
    name: "Animating Faerie",
    mana_cost: "{2}{U}",
    type_line: "Creature - Faerie",
    oracle_text: "Flying",
    power: "2",
    toughness: "2"
  },
  {
    name: "Bring to Life",
    mana_cost: "{2}{U}",
    type_line: "Sorcery - Adventure",
    oracle_text: "Target noncreature artifact you control becomes a 0/0 artifact creature."
  }
]);

const FLIP_CARD = oneImageCard("Akki Lavarunner // Tok-Tok, Volcano Born", "flip", "{3}{R}", [
  {
    name: "Akki Lavarunner",
    mana_cost: "{3}{R}",
    type_line: "Creature - Goblin Warrior",
    oracle_text: "Haste",
    power: "1",
    toughness: "1"
  },
  {
    name: "Tok-Tok, Volcano Born",
    type_line: "Legendary Creature - Goblin Shaman",
    oracle_text: "Protection from red",
    power: "2",
    toughness: "2"
  }
]);

// A half as the details panel shows it: name, mana cost label (none for a flipped side), type line, rules text, stats.
type CardHalf = [name: string, manaCost: string | null, typeLine: string, oracleText: string, stats: string | null];

function InspectorHarness({ card }: { card: VaultCardSummary }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button onClick={() => setIsOpen(true)} type="button">
        Open inspector
      </button>
      {isOpen ? <VaultCardInspector card={card} onClose={() => setIsOpen(false)} /> : null}
    </>
  );
}

function inspectorRegions(dialog: HTMLElement) {
  return {
    image: within(dialog).getByRole("group", { name: "Card image" }),
    printing: within(dialog).getByRole("group", { name: "Card printing" }),
    rules: within(dialog).getByRole("group", { name: "Card rules" })
  };
}

function cssMediaBlock(query: string): string {
  const start = normalizedAppStyles.indexOf(`@media ${query} {`);
  expect(start).toBeGreaterThan(-1);
  return normalizedAppStyles.slice(start, normalizedAppStyles.indexOf("\n}\n", start));
}

describe("Vault card inspector", () => {
  it("shows a standard card in image, rules, and printing regions", () => {
    render(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} />);

    const dialog = screen.getByRole("dialog", { name: "Serra Angel details" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const { image, printing, rules } = inspectorRegions(dialog);

    expect(within(image).getByRole("img", { name: "Serra Angel" }).getAttribute("src")).toBe(
      "https://cards.example.test/serra-angel.jpg"
    );
    expect(within(image).queryByRole("button", { name: /Show back/ })).toBeNull();

    expect(within(rules).getByRole("heading", { name: "Serra Angel" })).toBeTruthy();
    expect(within(rules).getByLabelText("Mana cost 3 W W")).toBeTruthy();
    expect(within(rules).getByRole("img", { name: "3 mana" }).className).toBe("ms ms-cost ms-3");
    expect(within(rules).getAllByRole("img", { name: "white mana" }).map((symbol) => symbol.className)).toEqual([
      "ms ms-cost ms-w",
      "ms ms-cost ms-w"
    ]);
    const typeLine = within(rules).getByText("Creature - Angel");
    expect(typeLine.firstElementChild?.className).toBe("ms ms-creature psl-card-type-icon");
    expect(typeLine.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(within(rules).getByText("Flying, vigilance")).toBeTruthy();
    expect(within(rules).getByText("4 / 4")).toBeTruthy();

    // Scryfall's set image sits before the set text; it is decorative because the set name stays as text.
    const setSymbol = within(printing).getByText("Magic 2010 (M10) #39").firstElementChild;
    expect(setSymbol?.tagName).toBe("IMG");
    expect(setSymbol?.getAttribute("src")).toBe("https://svgs.scryfall.io/sets/m10.svg");
    expect(setSymbol?.getAttribute("alt")).toBe("");
    expect(setSymbol?.getAttribute("aria-hidden")).toBe("true");
    expect(setSymbol?.className).toBe("psl-set-symbol-image");
    expect(within(printing).getByText("Uncommon")).toBeTruthy();
    for (const tag of ["Nonfoil", "Foil", "Creature", "Angel", "Flying", "Vigilance"]) {
      expect(within(printing).getByText(tag)).toBeTruthy();
    }
  });

  it("switches a transform card between faces with a pressed-state control", async () => {
    const user = userEvent.setup();
    render(<VaultCardInspector card={TRANSFORM_CARD} onClose={() => undefined} />);

    const dialog = screen.getByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" });
    const { image, rules } = inspectorRegions(dialog);
    const showBack = within(image).getByRole("button", { name: `Show back of ${TRANSFORM_CARD.name}` });
    expect(showBack.getAttribute("aria-pressed")).toBe("false");
    // One face at a time, not every half at once (#838).
    expect(within(rules).queryByRole("heading", { level: 3 })).toBeNull();
    expect(within(rules).getByText("Legendary Creature - Human Avatar Ally")).toBeTruthy();
    expect(within(rules).getByText("4 / 4")).toBeTruthy();

    await user.click(showBack);

    const showFront = within(image).getByRole("button", { name: `Show front of ${TRANSFORM_CARD.name}` });
    expect(showFront.getAttribute("aria-pressed")).toBe("true");
    expect(within(image).getByRole("img").getAttribute("src")).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    expect(within(rules).getByText("Legendary Creature - Avatar")).toBeTruthy();
    expect(within(rules).getByText("5 / 5")).toBeTruthy();
    expect(within(rules).queryByText("Legendary Creature - Human Avatar Ally")).toBeNull();
  });

  it.each<{ card: VaultCardSummary; halves: CardHalf[]; title: string }>([
    {
      card: SPLIT_CARD,
      title: "Alive/Well",
      halves: [
        ["Alive", "Mana cost 3 G", "Sorcery", "Create a 3/3 green Centaur creature token.", null],
        ["Well", "Mana cost W", "Sorcery", "You gain 2 life for each creature you control.", null]
      ]
    },
    {
      card: ADVENTURE_CARD,
      title: "Animating Faerie/Bring to Life",
      halves: [
        ["Animating Faerie", "Mana cost 2 U", "Creature - Faerie", "Flying", "2 / 2"],
        [
          "Bring to Life",
          "Mana cost 2 U",
          "Sorcery - Adventure",
          "Target noncreature artifact you control becomes a 0/0 artifact creature.",
          null
        ]
      ]
    },
    {
      card: FLIP_CARD,
      title: "Akki Lavarunner/Tok-Tok, Volcano Born",
      halves: [
        ["Akki Lavarunner", "Mana cost 3 R", "Creature - Goblin Warrior", "Haste", "1 / 1"],
        ["Tok-Tok, Volcano Born", null, "Legendary Creature - Goblin Shaman", "Protection from red", "2 / 2"]
      ]
    }
  ])("shows every half of a $card.layout card on its one image, with no flip button (#838)", ({ card, halves, title }) => {
    render(<VaultCardInspector card={card} onClose={() => undefined} />);

    const { image, rules } = inspectorRegions(screen.getByRole("dialog", { name: `${title} details` }));
    expect(within(image).queryByRole("button", { name: /Show (back|front)/ })).toBeNull();
    expect(within(image).getAllByRole("img").map((img) => img.getAttribute("src"))).toEqual([HALVES_IMAGE]);
    expect(within(rules).getByRole("heading", { level: 2, name: title })).toBeTruthy();

    for (const [name, manaCost, typeLine, oracleText, stats] of halves) {
      const half = within(rules).getByRole("group", { name });
      expect(within(half).getByRole("heading", { level: 3, name })).toBeTruthy();
      if (manaCost) {
        expect(within(half).getByLabelText(manaCost)).toBeTruthy();
      } else {
        expect(within(half).queryByLabelText(/^Mana cost/)).toBeNull();
      }
      expect(within(half).getByText(typeLine)).toBeTruthy();
      // Once: the card's own first-half text is not shown again beside the halves.
      expect(within(rules).getAllByText(oracleText)).toHaveLength(1);
      expect(within(half).getByText(oracleText)).toBeTruthy();
      if (stats) {
        expect(within(half).getByText(stats)).toBeTruthy();
      } else {
        expect(half.querySelector(".psl-card-modal-power")).toBeNull();
      }
    }
  });

  it("shows the card's own rules when its halves carry no text (#838)", () => {
    const card = { ...STANDARD_CARD, imageUris: { ...STANDARD_CARD.imageUris, parts: [{}, {}] } };
    render(<VaultCardInspector card={card} onClose={() => undefined} />);

    const { rules } = inspectorRegions(screen.getByRole("dialog", { name: "Serra Angel details" }));
    expect(within(rules).queryByRole("heading", { level: 3 })).toBeNull();
    expect(within(rules).getByLabelText("Mana cost 3 W W")).toBeTruthy();
    expect(within(rules).getByText("Creature - Angel")).toBeTruthy();
    expect(within(rules).getByText("Flying, vigilance")).toBeTruthy();
    expect(within(rules).getByText("4 / 4")).toBeTruthy();
  });

  it("shows a framed card with the card's name and mana cost when its image fails to load (#683)", () => {
    render(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} />);

    const { image } = inspectorRegions(screen.getByRole("dialog", { name: "Serra Angel details" }));
    fireEvent.error(within(image).getByRole("img", { name: "Serra Angel" }));

    expect(image.querySelector("img")).toBeNull();
    const fallback = within(image).getByRole("img", { name: "Serra Angel" });
    expect(fallback.className).toContain("psl-card-modal-image psl-card-image-fallback");
    expect(fallback.textContent).toContain("Serra Angel");
    expect(within(fallback).getByLabelText("Mana cost 3 W W")).toBeTruthy();
  });

  it("leaves out missing metadata instead of inventing it", () => {
    render(<VaultCardInspector card={SPARSE_CARD} onClose={() => undefined} />);

    const dialog = screen.getByRole("dialog", { name: "Plains details" });
    const { printing, rules } = inspectorRegions(dialog);
    expect(within(rules).getByRole("heading", { name: "Plains" })).toBeTruthy();
    expect(within(rules).getByText("Basic Land - Plains").querySelector(".ms-land")).toBeTruthy();
    expect(within(rules).queryByLabelText(/^Mana cost/)).toBeNull();
    expect(within(rules).queryByText(/\//)).toBeNull();
    // No set image leaves the set text alone.
    expect(within(printing).getByText("Magic 2010 (M10) #230").firstElementChild).toBeNull();
    expect(dialog.querySelector(".psl-card-keyword-tag")).toBeNull();
    expect(dialog.querySelector(".psl-card-inspector-oracle")).toBeNull();
  });

  it("draws mana symbols in rules text with the Mana font", () => {
    render(
      <VaultCardInspector card={{ ...STANDARD_CARD, oracleText: "{T}: Add {W}. {HW}: Untap it." }} onClose={() => undefined} />
    );

    const oracle = screen.getByRole("dialog").querySelector(".psl-card-inspector-oracle") as HTMLElement;
    expect(oracle.textContent).toBe(": Add . HW: Untap it.");
    expect(oracle.querySelector(".ms.ms-cost.ms-tap")).toBeTruthy();
    expect(within(oracle).getByRole("img", { name: "white mana" }).className).toBe("ms ms-cost ms-w");
    expect(within(oracle).getByLabelText("HW mana").className).toBe("psl-mana-symbol psl-mana-symbol-HW");
  });

  it("moves focus in, keeps Tab inside, and closes with Escape, the close button, or the background", async () => {
    const user = userEvent.setup();
    render(<InspectorHarness card={TRANSFORM_CARD} />);
    const opener = screen.getByRole("button", { name: "Open inspector" });
    const dialogName = "Aang, at the Crossroads/Aang, Destined Savior details";

    await user.click(opener);
    let dialog = screen.getByRole("dialog", { name: dialogName });
    const closeButton = within(dialog).getByRole("button", { name: "Close card details" });
    const showBack = within(dialog).getByRole("button", { name: /Show back/ });
    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(dialog.querySelector(".psl-card-inspector-body"));
    await user.tab();
    expect(document.activeElement).toBe(showBack);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(showBack);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
    expect(document.activeElement).toBe(opener);

    await user.click(opener);
    dialog = screen.getByRole("dialog", { name: dialogName });
    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
    expect(document.activeElement).toBe(opener);

    await user.click(opener);
    dialog = screen.getByRole("dialog", { name: dialogName });
    const background = screen
      .getAllByRole("button", { name: "Close card details" })
      .find((button) => !dialog.contains(button));
    await user.click(background as HTMLElement);
    expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
  });

  it("keeps the scrollable body in the Tab cycle when Close is the only button", async () => {
    const user = userEvent.setup();
    render(<InspectorHarness card={STANDARD_CARD} />);

    await user.click(screen.getByRole("button", { name: "Open inspector" }));
    const dialog = screen.getByRole("dialog", { name: "Serra Angel details" });
    const closeButton = within(dialog).getByRole("button", { name: "Close card details" });
    const body = dialog.querySelector(".psl-card-inspector-body");
    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(body);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(body);
    expect(normalizedAppStyles).toMatch(
      /\.psl-card-inspector-body:focus-visible \{\n {2}outline: 2px solid var\(--focus-ring\);/
    );
  });

  it("opens from Card Search on the loaded card and returns focus to the card on Escape", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    const detailsButton = await within(searchPanel).findByRole("button", {
      name: `View details for ${COUNTERSPELL_CARD.name}`
    });
    const requestCount = fetchMock.mock.calls.length;

    // fireEvent.click leaves focus where it was, like Safari's button click.
    fireEvent.click(detailsButton);
    const dialog = screen.getByRole("dialog", { name: `${COUNTERSPELL_CARD.name} details` });
    expect(within(inspectorRegions(dialog).rules).getByRole("heading", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    // The card itself is not fetched again; the pop-up only reads which decks hold it (#258).
    expect(fetchMock.mock.calls.slice(requestCount).map(([input]) => requestUrl(input).pathname)).toEqual([
      "/api/v1/profile/me/decks/card-usage",
      "/api/v1/profile/me/decks"
    ]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: `${COUNTERSPELL_CARD.name} details` })).toBeNull();
    expect(document.activeElement).toBe(detailsButton);
  });

  it("lays the regions out in three columns and stacks them on narrow screens", () => {
    expect(normalizedAppStyles).toMatch(
      /\.psl-card-inspector-body \{\n {2}display: grid;\n {2}grid-template-columns: minmax\(12rem, 18rem\) minmax\(0, 1\.4fr\) minmax\(0, 1fr\);/
    );
    expect(cssMediaBlock("(max-width: 768px)")).toMatch(
      /\n {2}\.psl-card-inspector-body \{\n {4}grid-template-columns: 1fr;/
    );
  });
});

function ownedCopy(overrides: Partial<OwnedVaultCard> = {}): OwnedVaultCard {
  return {
    ...STANDARD_CARD,
    finish: "nonfoil",
    finishes: [],
    ownershipId: `owned-${overrides.cardId ?? STANDARD_CARD.cardId}-${overrides.finishes?.[0] ?? "any"}`,
    personalQuantity: overrides.quantity ?? 1,
    quantity: 1,
    seasonFloorQuantity: 0,
    seasonHolds: [],
    ...overrides
  };
}

// A Season Pool: entries are per finish, and only owned copies of the same card are printings.
const SERRA_POOL: OwnedVaultCard[] = [
  ownedCopy({ finishes: ["Nonfoil"], quantity: 1 }),
  ownedCopy({ finishes: ["Foil"], quantity: 2 }),
  ownedCopy({
    cardId: "serra-angel-m11-40",
    collectorNumber: "40",
    finishes: ["Nonfoil"],
    imageUris: { normal: "https://cards.example.test/serra-angel-m11.jpg" },
    quantity: 1,
    rarity: "Rare",
    setCode: "M11",
    setIconSvgUri: null,
    setName: "Magic 2011"
  }),
  ownedCopy({ cardId: "serra-angel-m12-41", collectorNumber: "41", quantity: 0, setCode: "M12", setName: "Magic 2012" }),
  ownedCopy({ ...SPARSE_CARD, quantity: 5 })
];

const PLAYED_RECORD = {
  matches_played: 2,
  match_wins: 1,
  match_losses: 1,
  game_wins: 2,
  game_losses: 3,
  match_win_rate: "50%",
  game_win_rate: "40%",
  last_played_at: "2026-07-11T20:00:00Z"
};

function usageFetch(body: unknown, init?: ResponseInit) {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, ...init })
  );
}

describe("Vault card inspector usage", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("counts the shown printing's owned copies across finishes and switches between owned printings", async () => {
    globalThis.fetch = usageFetch({ decks: [], record: PLAYED_RECORD }) as unknown as typeof fetch;
    const user = userEvent.setup();
    render(
      <VaultCardInspector
        card={STANDARD_CARD}
        onClose={() => undefined}
        usage={{ ownedCards: SERRA_POOL, seasonId: "season-1" }}
      />
    );

    const dialog = screen.getByRole("dialog", { name: "Serra Angel details" });
    const { image, printing } = inspectorRegions(dialog);
    expect(within(printing).getByText("You own 3")).toBeTruthy();
    const printings = within(printing).getByRole("group", { name: "Printings you own" });
    // The unowned M12 copy and other cards are not printings you own.
    expect(within(printings).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Show Magic 2010 (M10) #39",
      "Show Magic 2011 (M11) #40"
    ]);
    expect(within(printings).getByRole("button", { name: "Show Magic 2010 (M10) #39" }).getAttribute("aria-pressed")).toBe(
      "true"
    );

    await user.click(within(printings).getByRole("button", { name: "Show Magic 2011 (M11) #40" }));

    expect(within(image).getByRole("img", { name: "Serra Angel" }).getAttribute("src")).toBe(
      "https://cards.example.test/serra-angel-m11.jpg"
    );
    expect(within(printing).getByText("Magic 2011 (M11) #40")).toBeTruthy();
    expect(within(printing).queryByText("Magic 2010 (M10) #39")).toBeNull();
    expect(within(printing).getByText("Rare")).toBeTruthy();
    expect(within(printing).getByText("You own 1")).toBeTruthy();
    expect(within(printings).getByRole("button", { name: "Show Magic 2011 (M11) #40" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    await screen.findByRole("heading", { name: "Card record" });
  });

  it("shows no printing switcher for one owned printing and a loading line, never 0, before the list loads", async () => {
    globalThis.fetch = usageFetch({ decks: [] }) as unknown as typeof fetch;
    const { rerender } = render(
      <VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [ownedCopy()] }} />
    );

    let printing = inspectorRegions(screen.getByRole("dialog")).printing;
    expect(within(printing).getByText("You own 1")).toBeTruthy();
    expect(within(printing).queryByRole("group", { name: "Printings you own" })).toBeNull();

    rerender(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: null }} />);
    printing = inspectorRegions(screen.getByRole("dialog")).printing;
    expect(within(printing).getByText("Loading your Vault…")).toBeTruthy();
    expect(within(printing).queryByText(/You own/)).toBeNull();

    rerender(
      <VaultCardInspector
        card={STANDARD_CARD}
        onClose={() => undefined}
        usage={{ ownedCards: null, seasonId: "season-1" }}
      />
    );
    expect(within(inspectorRegions(screen.getByRole("dialog")).printing).getByText("Loading your Season Pool…")).toBeTruthy();

    // A load that failed shows its error, not loading and never 0.
    rerender(
      <VaultCardInspector
        card={STANDARD_CARD}
        onClose={() => undefined}
        usage={{ ownedCards: null, ownedCardsError: "We could not load this Season Pool.", seasonId: "season-1" }}
      />
    );
    printing = inspectorRegions(screen.getByRole("dialog")).printing;
    expect(within(printing).getByText("We could not load this Season Pool.")).toBeTruthy();
    expect(within(printing).queryByText(/Loading your|You own/)).toBeNull();
    await screen.findByText("Not in any of your decks.");
  });

  it("offers the only owned printing when the shown printing is not owned", async () => {
    globalThis.fetch = usageFetch({ decks: [] }) as unknown as typeof fetch;
    const user = userEvent.setup();
    const ownedReprint = SERRA_POOL[2] as OwnedVaultCard;
    render(
      <VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [ownedReprint] }} />
    );

    const { image, printing } = inspectorRegions(screen.getByRole("dialog", { name: "Serra Angel details" }));
    expect(within(printing).getByText("You own 0")).toBeTruthy();
    const printings = within(printing).getByRole("group", { name: "Printings you own" });
    // Owned printings only, so the shown M10 printing is not listed.
    expect(within(printings).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Show Magic 2011 (M11) #40"
    ]);
    const reprintButton = within(printings).getByRole("button", { name: "Show Magic 2011 (M11) #40" });
    expect(reprintButton.getAttribute("aria-pressed")).toBe("false");

    await user.click(reprintButton);

    expect(within(image).getByRole("img", { name: "Serra Angel" }).getAttribute("src")).toBe(
      "https://cards.example.test/serra-angel-m11.jpg"
    );
    expect(within(printing).getByText("Magic 2011 (M11) #40")).toBeTruthy();
    expect(within(printing).getByText("You own 1")).toBeTruthy();
    expect(reprintButton.getAttribute("aria-pressed")).toBe("true");
    await screen.findByText("Not in any of your decks.");
  });

  it("tags each profile deck holding the card with its copies and opens the deck from its tag", async () => {
    const fetchMock = usageFetch({
      decks: [
        { id: "deck-1", name: "Main", copy_count: 2 },
        { id: "deck-2", name: "Sideboard Tech", copy_count: 1 }
      ]
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const onOpenDeck = vi.fn();
    const user = userEvent.setup();
    render(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [], onOpenDeck }} />);

    const cardUse = screen.getByRole("group", { name: "Card use" });
    expect(within(cardUse).getByText("Loading your decks…")).toBeTruthy();
    const mainTag = await within(cardUse).findByRole("button", { name: "Open Main, 2 copies" });
    expect(mainTag.textContent).toBe("Main ×2");
    expect(within(cardUse).getByRole("button", { name: "Open Sideboard Tech, 1 copy" }).textContent).toBe(
      "Sideboard Tech ×1"
    );
    // The Vault has no card record; that is the season workspace's.
    expect(within(cardUse).queryByRole("heading", { name: "Card record" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/decks/card-usage?name=Serra+Angel",
      expect.objectContaining({ credentials: "include" })
    );

    await user.click(mainTag);
    expect(onOpenDeck).toHaveBeenCalledWith("deck-1");
  });

  it("keeps deck tags closed until the page can open the deck", async () => {
    globalThis.fetch = usageFetch({ decks: [{ id: "deck-1", name: "Main", copy_count: 2 }] }) as unknown as typeof fetch;
    render(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [] }} />);

    const tag = await screen.findByRole("button", { name: "Open Main, 2 copies" });
    expect((tag as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the season card record with match win rate first and game win rate next to it", async () => {
    const fetchMock = usageFetch({ decks: [{ id: "season-deck-1", name: "Season Burn", copy_count: 1 }], record: PLAYED_RECORD });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(
      <VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [], seasonId: "season-1" }} />
    );

    const cardUse = screen.getByRole("group", { name: "Card use" });
    await within(cardUse).findByRole("heading", { name: "Card record" });
    const record = cardUse.querySelector(".psl-deck-matches-record") as HTMLElement;
    expect(record.firstElementChild?.tagName).toBe("STRONG");
    expect(record.firstElementChild?.textContent).toBe("50%");
    expect(within(record).getByText("match win rate")).toBeTruthy();
    expect(within(record).getByText("1-1 record")).toBeTruthy();
    expect(within(record).getByText("40% game win rate")).toBeTruthy();
    expect(within(cardUse).getByRole("button", { name: "Open Season Burn, 1 copy" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-usage?name=Serra+Angel",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("says so when no counted match used the card", async () => {
    globalThis.fetch = usageFetch({
      decks: [],
      record: { ...PLAYED_RECORD, matches_played: 0, match_wins: 0, match_losses: 0, game_wins: 0, game_losses: 0, match_win_rate: null, game_win_rate: null, last_played_at: null }
    }) as unknown as typeof fetch;
    render(
      <VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [], seasonId: "season-1" }} />
    );

    const cardUse = screen.getByRole("group", { name: "Card use" });
    expect(await within(cardUse).findByText("No counted matches with this card yet.")).toBeTruthy();
    expect(within(cardUse).getByText("Not in any of your decks.")).toBeTruthy();
    expect(cardUse.querySelector(".psl-deck-matches-record")).toBeNull();
  });

  it("says when the card's decks could not load", async () => {
    globalThis.fetch = usageFetch(
      { error: { code: "server_error", message: "Something went wrong." } },
      { status: 500 }
    ) as unknown as typeof fetch;
    render(<VaultCardInspector card={STANDARD_CARD} onClose={() => undefined} usage={{ ownedCards: [] }} />);

    expect(await screen.findByText("We could not load your decks for this card.")).toBeTruthy();
  });
});

describe("Vault card symbols", () => {
  it.each([
    ["W", "ms-w", "white mana"],
    ["2", "ms-2", "2 mana"],
    ["W/U", "ms-wu", "W/U mana"],
    ["2/W", "ms-2w", "2/W mana"],
    ["W/P", "ms-wp", "W/P mana"],
    ["X", "ms-x", "X mana"],
    ["T", "ms-tap", "T mana"],
    ["Q", "ms-untap", "Q mana"]
  ])("draws {%s} with the Mana font and keeps its label", (symbol, fontClass, label) => {
    render(<ManaSymbol symbol={symbol} />);

    const glyph = screen.getByRole("img", { name: label });
    expect(glyph.className).toBe(`ms ms-cost ${fontClass}`);
    expect(glyph.getAttribute("title")).toBe(label);
    expect(glyph.textContent).toBe("");
  });

  it("falls back to the text circle for a symbol the font subset does not cover", () => {
    render(<ManaSymbol symbol="HW" />);

    const symbol = screen.getByLabelText("HW mana");
    expect(symbol.className).toBe("psl-mana-symbol psl-mana-symbol-HW");
    expect(symbol.textContent).toBe("HW");
  });

  it.each([
    ["Legendary Creature - Human Wizard", "creature"],
    ["Artifact Creature - Thopter", "creature"],
    ["Basic Land - Plains", "land"],
    ["Instant", "instant"],
    ["Enchantment - Aura", "enchantment"]
  ])("shows one decorative type icon for %s", (typeLine, type) => {
    const { container } = render(<CardTypeIcon typeLine={typeLine} />);

    const icons = container.querySelectorAll("i");
    expect(icons).toHaveLength(1);
    expect(icons[0]?.className).toBe(`ms ms-${type} psl-card-type-icon`);
    expect(icons[0]?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps Scryfall set images visible on both themes and ships no Keyrune", () => {
    expect(normalizedAppStyles).toMatch(
      /\.psl-set-symbol-image \{\n {2}height: 1em;\n {2}margin-right: 0\.35em;\n {2}vertical-align: middle;\n {2}filter: invert\(1\);\n\}/
    );
    expect(normalizedAppStyles).toContain(':root[data-psl-theme="light"] .psl-set-symbol-image {\n  filter: none;\n}');
    // Keyrune's icons and CSS are GPL-3.0-only (D-047), so set symbols use Scryfall's images only.
    expect(normalizedAppStyles.toLowerCase()).not.toContain("keyrune");
  });

  it("shows no type icon for an unknown or missing type", () => {
    expect(render(<CardTypeIcon typeLine="Conspiracy" />).container.innerHTML).toBe("");
    expect(render(<CardTypeIcon typeLine={null} />).container.innerHTML).toBe("");
  });
});

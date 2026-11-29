import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { VaultCardInspector } from "../../src/features/vault/VaultCardInspector";
import { CardTypeIcon, ManaSymbol } from "../../src/features/vault/VaultCardPresentation";
import type { VaultCardSummary } from "../../src/features/vault/vaultDeckBuilderTypes";
import {
  COUNTERSPELL_CARD,
  TRANSFORM_SEARCH_CARD,
  normalizedAppStyles,
  openSourceFromHome,
  renderVaultRoute,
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
  setIconSvgUri: "https://svgs.scryfall.io/sets/m10.svg",
  setName: "Magic 2010",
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
  setIconSvgUri: null,
  setName: "Magic 2010",
  toughness: null,
  typeLine: "Basic Land - Plains"
};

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

  it("opens from Card Search without another request and returns focus to the card on Escape", async () => {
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
    expect(fetchMock.mock.calls.length).toBe(requestCount);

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

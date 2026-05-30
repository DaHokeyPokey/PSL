import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";

import { AppRoutes } from "../../src/routes/AppRoutes";

const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");
const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(
  roles: string[] = ["member"],
  permissions: string[] = []
): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      roles,
      permissions
    }
  });
}

function cardSearchResponse({
  hasMore = false,
  limit = 25,
  offset = 0,
  totalCount = 332
}: {
  hasMore?: boolean;
  limit?: number;
  offset?: number;
  totalCount?: number;
} = {}): Response {
  return jsonResponse({
    items: [
      {
        id: "card-1",
        name: "Lightning Bolt",
        set: {
          id: "set-1",
          code: "m11",
          name: "Magic 2011",
          released_at: "2010-07-16"
        },
        collector_number: "149",
        rarity: "common",
        mana_cost: "{R}",
        cmc: "1",
        type_line: "Instant",
        oracle_text: "Lightning Bolt deals 3 damage to any target.",
        power: null,
        toughness: null,
        colors: ["R"],
        color_identity: ["R"],
        keywords: [],
        layout: "normal",
        image_uris: { normal: "https://cards.scryfall.io/normal/front/test.jpg" },
        finishes: ["nonfoil"]
      }
    ],
    pagination: { limit, offset, has_more: hasMore, total_count: totalCount }
  });
}

function transformCardSearchResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "card-transform-1",
        name: "Aang, at the Crossroads // Aang, Destined Savior",
        set: {
          id: "set-2",
          code: "tla",
          name: "Avatar: The Last Airbender",
          released_at: "2025-11-21"
        },
        collector_number: "1",
        rarity: "mythic",
        mana_cost: "{2}{G}{W}{U}",
        cmc: "5",
        type_line: "Legendary Creature \u2014 Human Avatar Ally",
        oracle_text: "Flying\nHarmony — Front face text. (Front reminder.)\nWaterbend {8}: Transform Aang.",
        power: "4",
        toughness: "4",
        colors: ["G", "W", "U"],
        color_identity: ["G", "W", "U"],
        keywords: ["Flying", "Transform", "Earthbend"],
        layout: "transform",
        image_uris: {
          normal: "https://cards.scryfall.io/normal/front/aang.jpg",
          faces: [
            {
              normal: "https://cards.scryfall.io/normal/front/aang.jpg",
              name: "Aang, at the Crossroads",
              mana_cost: "{2}{G}{W}{U}",
              type_line: "Legendary Creature \u2014 Human Avatar Ally",
              oracle_text: "Flying\nHarmony — Front face text. (Front reminder.)\nWaterbend {8}: Transform Aang.",
              power: "4",
              toughness: "4",
              colors: ["G", "W", "U"],
              color_identity: ["G", "W", "U"],
              keywords: ["Flying", "Transform", "Earthbend"]
            },
            {
              normal: "https://cards.scryfall.io/normal/back/aang.jpg",
              name: "Aang, Destined Savior",
              mana_cost: "",
              type_line: "Legendary Creature - Avatar",
              oracle_text: "Flying\nRenew — Back face text. (Back reminder.)",
              power: "5",
              toughness: "5",
              colors: ["W", "U"],
              color_identity: ["G", "W", "U"],
              keywords: ["Flying"]
            }
          ]
        },
        finishes: ["nonfoil"]
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false, total_count: 1 }
  });
}

function setSearchResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "set-2",
        code: "fdn",
        name: "Foundations",
        set_type: "core",
        released_at: "2024-11-15",
        card_count: 291,
        icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg"
      },
      {
        id: "set-1",
        code: "m11",
        name: "Magic 2011",
        set_type: "core",
        released_at: "2010-07-16",
        card_count: 249,
        icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg"
      }
    ],
    pagination: { limit: 100, offset: 0, has_more: false }
  });
}

function setSearchFirstPageResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "set-2",
        code: "fdn",
        name: "Foundations",
        set_type: "core",
        released_at: "2024-11-15",
        card_count: 291,
        icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg"
      }
    ],
    pagination: { limit: 100, offset: 0, has_more: true }
  });
}

function setSearchSecondPageResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "set-4",
        code: "trk",
        name: "Star Trek",
        set_type: "expansion",
        released_at: "2025-11-21",
        card_count: 281,
        icon_svg_uri: "https://svgs.scryfall.io/sets/trk.svg"
      },
      {
        id: "set-3",
        code: "trc",
        name: "Star Trek Commander",
        set_type: "commander",
        released_at: "2025-11-21",
        card_count: 99,
        icon_svg_uri: "https://svgs.scryfall.io/sets/trc.svg"
      },
      {
        id: "set-1",
        code: "m11",
        name: "Magic 2011",
        set_type: "core",
        released_at: "2010-07-16",
        card_count: 249,
        icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg"
      }
    ],
    pagination: { limit: 100, offset: 100, has_more: false }
  });
}

function syncStatusResponse(status = "succeeded"): Response {
  return jsonResponse({
    is_running: false,
    latest_run: {
      id: "run-1",
      status,
      started_at: "2026-05-25T12:00:00Z",
      finished_at: "2026-05-25T12:02:00Z",
      sets_seen_count: 2,
      sets_upserted_count: 2,
      sets_failed_count: 0,
      cards_seen_count: 5,
      cards_upserted_count: 5,
      cards_failed_count: 0,
      safe_error_summary: null
    }
  });
}

function syncRunResponse(): Response {
  return jsonResponse({
    run: {
      id: "run-2",
      status: "succeeded",
      started_at: "2026-05-25T13:00:00Z",
      finished_at: "2026-05-25T13:03:00Z",
      sets_seen_count: 3,
      sets_upserted_count: 3,
      sets_failed_count: 0,
      cards_seen_count: 8,
      cards_upserted_count: 8,
      cards_failed_count: 0,
      safe_error_summary: null
    }
  });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Admin sync and card search routes", () => {
  it("lets authenticated users search global cards", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchFirstPageResponse())
      .mockResolvedValueOnce(setSearchSecondPageResponse())
      .mockResolvedValueOnce(cardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    const mainContent = await screen.findByRole("main");
    expect(within(mainContent).queryByText("Cards")).toBeNull();
    expect(within(mainContent).queryByRole("heading", { name: "Card search" })).toBeNull();
    expect(
      within(mainContent).queryByText("Search locally stored cards by name, set, or collector number.")
    ).toBeNull();
    expect(within(mainContent).getByRole("heading", { name: "Find cards" })).toBeTruthy();
    expect(within(mainContent).getByText("Search the local card database.")).toBeTruthy();
    const cardNameInput = within(mainContent).getByLabelText("Card name") as HTMLInputElement;
    expect(cardNameInput.getAttribute("placeholder")).toBe("Enter card name here");
    await user.click(cardNameInput);
    expect(cardNameInput.getAttribute("placeholder")).toBe("");
    await user.tab();
    expect(cardNameInput.getAttribute("placeholder")).toBe("Enter card name here");

    await user.type(cardNameInput, "Lightning Bolt");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Set" }));
    const setSearchInput = (await screen.findByPlaceholderText("Search sets")) as HTMLInputElement;
    await user.type(setSearchInput, "Magic");
    expect(screen.queryByRole("checkbox", { name: "Star Trek" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Magic 2011 (M11)" })).toBeTruthy();
    await user.clear(setSearchInput);
    const clearSetButton = (await screen.findByRole("button", {
      name: "Clear selected"
    })) as HTMLButtonElement;
    const starTrekGroup = (await screen.findByRole("checkbox", {
      name: "Star Trek"
    })) as HTMLInputElement;
    expect(clearSetButton.disabled).toBe(true);
    expect(clearSetButton.compareDocumentPosition(starTrekGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    await user.click(starTrekGroup);
    expect(starTrekGroup.checked).toBe(true);
    expect(clearSetButton.disabled).toBe(false);
    await user.click(clearSetButton);
    expect(starTrekGroup.checked).toBe(false);
    await user.click(starTrekGroup);
    await user.click(screen.getByRole("button", { name: "Expand Star Trek sets" }));
    const selectedStarTrekChild = screen.getByRole("checkbox", {
      name: "Star Trek (TRK)"
    }) as HTMLInputElement;
    expect(selectedStarTrekChild.checked).toBe(true);
    await user.click(selectedStarTrekChild);
    expect(selectedStarTrekChild.checked).toBe(false);
    await user.click(screen.getByRole("checkbox", { name: "Magic 2011 (M11)" }));
    await user.unhover(screen.getByRole("checkbox", { name: "Magic 2011 (M11)" }));
    await waitFor(() => {
      expect(screen.queryByRole("checkbox", { name: "Magic 2011 (M11)" })).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    const clearRarityButton = screen.getByRole("button", { name: "Clear selected" });
    const commonRarity = screen.getByRole("checkbox", { name: "Common" });
    expect(clearRarityButton.compareDocumentPosition(commonRarity) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    await user.click(commonRarity);
    await user.click(screen.getByRole("checkbox", { name: "Rare" }));
    await user.click(screen.getByRole("button", { name: "Color" }));
    const clearColorButton = screen.getByRole("button", { name: "Clear selected" });
    const redColor = screen.getByRole("checkbox", { name: "Red (R)" });
    expect(clearColorButton.compareDocumentPosition(redColor) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    await user.click(redColor);
    await user.click(screen.getByRole("button", { name: "Total mana" }));
    const clearManaButton = screen.getByRole("button", { name: "Clear selected" });
    const oneMana = screen.getByRole("checkbox", { name: "1" });
    expect(clearManaButton.compareDocumentPosition(oneMana) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
    await user.click(oneMana);
    await user.click(screen.getByRole("checkbox", { name: "10+" }));
    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    });
    expect(screen.getAllByText("1 out of 332 cards")).toHaveLength(2);
    expect((screen.getAllByLabelText("Cards per page")[0] as HTMLSelectElement).value).toBe("25");
    expect(screen.getAllByLabelText("Cards per page")[0].className).toContain("psl-page-size-select");
    expect(screen.getAllByLabelText("Cards per page")[0].getAttribute("style")).toContain(
      "width: 4.2rem"
    );
    const orderSelect = screen.getByLabelText("Order cards") as HTMLSelectElement;
    expect(orderSelect.value).toBe("name_asc");
    expect(Array.from(orderSelect.options).map((option) => option.textContent)).toEqual([
      "Name ↑",
      "Name ↓",
      "Card # ↑",
      "Card # ↓",
      "Mana ↑",
      "Mana ↓",
      "Rarity ↑",
      "Rarity ↓"
    ]);
    expect(screen.getAllByRole("navigation", { name: "Card result pages" })).toHaveLength(1);
    expect(
      screen.getByRole("navigation", { name: "Card result pages" }).closest(".psl-card-result-toolbar")
        ?.className
    ).toContain("psl-card-result-toolbar-bottom");
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "Page" }).textContent).toContain("1");
    });
    expect(screen.getByRole("combobox", { name: "Page" }).getAttribute("style")).toContain(
      "width: 4.2rem"
    );
    expect(screen.getAllByText("out of 14")).toHaveLength(1);
    const cardResult = screen.getByRole("button", { name: "View details for Lightning Bolt" });
    expect(within(cardResult).queryByText("Lightning Bolt")).toBeNull();
    expect(within(cardResult).queryByText("M11 #149")).toBeNull();
    expect(within(cardResult).queryByText("{R}")).toBeNull();
    expect(within(cardResult).queryByText("Common")).toBeNull();
    expect(screen.queryByText("Lightning Bolt deals 3 damage to any target.")).toBeNull();
    await user.click(cardResult);
    expect(screen.getByRole("dialog", { name: "Lightning Bolt details" })).toBeTruthy();
    expect(screen.getByText("Lightning Bolt deals 3 damage to any target.")).toBeTruthy();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/cards/sets/search?limit=100&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/cards/sets/search?limit=100&offset=100",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?q=Lightning+Bolt&sets=trc%2Cm11&colors=R&rarity=common%2Crare&mana_value=1%2C10%2B&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("lets authenticated users page through global card results", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse());
      }
      if (url.includes("/cards/sets/search")) {
        return Promise.resolve(setSearchResponse());
      }
      if (url.includes("limit=50&offset=300")) {
        return Promise.resolve(cardSearchResponse({ limit: 50, offset: 300, hasMore: false }));
      }
      if (url.includes("limit=50&offset=50")) {
        return Promise.resolve(cardSearchResponse({ limit: 50, offset: 50 }));
      }
      if (url.includes("limit=50&offset=0")) {
        return Promise.resolve(cardSearchResponse({ limit: 50, offset: 0 }));
      }
      return Promise.resolve(cardSearchResponse({ limit: 25, offset: 0 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const originalScrollTo = window.scrollTo;
    const scrollToMock = vi.fn();
    const user = userEvent.setup();

    window.scrollTo = scrollToMock as typeof window.scrollTo;

    try {
      renderAt("/cards");

      await screen.findByLabelText("Card name");
      await screen.findByRole("button", { name: "Set" });
      await user.click(screen.getByRole("button", { name: "Search" }));
      await screen.findByRole("img", { name: "Lightning Bolt" });

      await user.selectOptions(screen.getAllByLabelText("Cards per page")[0], "50");
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/v1/cards/search?limit=50&offset=0",
          expect.objectContaining({ credentials: "include" })
        );
      });
      await waitFor(() => {
        expect(screen.getByRole("combobox", { name: "Page" }).textContent).toContain("1");
      });
      expect(screen.getAllByText("out of 7")).toHaveLength(1);

      const pageSelect = screen.getByRole("combobox", { name: "Page" });
      await user.click(pageSelect);
      await user.click(
        within(screen.getByRole("listbox", { name: "Page" })).getByRole("option", { name: "2" })
      );
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/v1/cards/search?limit=50&offset=50",
          expect.objectContaining({ credentials: "include" })
        );
      });
      await waitFor(() => {
        expect(scrollToMock).toHaveBeenCalledWith({ top: 0 });
      });

      await user.click(screen.getByRole("button", { name: "Last page" }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/v1/cards/search?limit=50&offset=300",
          expect.objectContaining({ credentials: "include" })
        );
      });
    } finally {
      window.scrollTo = originalScrollTo;
    }
  });

  it("lets authenticated users jump to deep global card result pages", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse());
      }
      if (url.includes("/cards/sets/search")) {
        return Promise.resolve(setSearchResponse());
      }
      if (url.includes("limit=25&offset=77275")) {
        return Promise.resolve(
          cardSearchResponse({ limit: 25, offset: 77275, hasMore: false, totalCount: 77300 })
        );
      }
      return Promise.resolve(cardSearchResponse({ limit: 25, offset: 0, totalCount: 77300 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("img", { name: "Lightning Bolt" });
    expect(screen.getByText("out of 3092")).toBeTruthy();

    const pageSelect = screen.getByRole("combobox", { name: "Page" });
    expect(pageSelect.getAttribute("aria-expanded")).toBe("false");
    expect(pageSelect.getAttribute("style")).toContain("width: 4.85rem");
    await user.click(pageSelect);
    const pageList = screen.getByRole("listbox", { name: "Page" });
    expect(pageSelect.getAttribute("aria-expanded")).toBe("true");
    expect(pageList.className).toContain("psl-page-option-list");
    expect(normalizedAppStyles).toContain("max-height: calc(15 * 2rem);");
    expect(normalizedAppStyles).toContain("overflow-y: auto;");
    expect(pageList.children[0]?.textContent).toBe("1");
    expect(pageList.children[14]?.textContent).toBe("15");
    const lastPageOption = pageList.children[pageList.children.length - 1] as HTMLElement;
    expect(lastPageOption.textContent).toBe("3092");
    await user.click(lastPageOption);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/cards/search?limit=25&offset=77275",
        expect.objectContaining({ credentials: "include" })
      );
    });
    await waitFor(() => {
      expect(pageSelect.textContent).toContain("3092");
    });
    expect(screen.queryByRole("listbox", { name: "Page" })).toBeNull();
  });

  it("lets authenticated users order global card results", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(cardSearchResponse())
      .mockResolvedValueOnce(cardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByLabelText("Card name");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("img", { name: "Lightning Bolt" });

    await user.selectOptions(screen.getByLabelText("Order cards"), "name_desc");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/cards/search?order=name_desc&limit=25&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  it("lets authenticated users flip transform card result images without opening details", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(transformCardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByLabelText("Card name");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));
    const frontImage = await screen.findByRole("img", {
      name: "Aang, at the Crossroads // Aang, Destined Savior"
    });
    expect(frontImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");

    const flipButton = screen.getByRole("button", {
      name: "Show back of Aang, at the Crossroads // Aang, Destined Savior"
    });
    expect(flipButton.className).toContain("psl-card-flip-button");
    expect(flipButton.closest(".psl-card-image-result")?.className).toContain(
      "psl-card-image-result-flippable"
    );
    await user.click(flipButton);

    expect(
      screen.getByRole("img", {
        name: "Aang, at the Crossroads // Aang, Destined Savior"
      }).getAttribute("src")
    ).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    expect(screen.queryByRole("dialog", { name: "Aang, at the Crossroads // Aang, Destined Savior details" })).toBeNull();
    expect(screen.getByRole("button", {
      name: "Show front of Aang, at the Crossroads // Aang, Destined Savior"
    })).toBeTruthy();
  });

  it("formats transform card detail headers with a pinned close control", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(transformCardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByLabelText("Card name");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(
      await screen.findByRole("button", {
        name: "View details for Aang, at the Crossroads // Aang, Destined Savior"
      })
    );

    const dialog = screen.getByRole("dialog", {
      name: "Aang, at the Crossroads/Aang, Destined Savior details"
    });
    expect(
      within(dialog).getByRole("heading", {
        name: "Aang, at the Crossroads/Aang, Destined Savior"
      })
    ).toBeTruthy();
    expect(within(dialog).getByText("Avatar: The Last Airbender (TLA) #1")).toBeTruthy();
    const closeButton = within(dialog).getByRole("button", { name: "Close card details" });
    expect(closeButton.className).toContain("psl-card-modal-close");
    expect(closeButton.closest(".modal-card-head")).toBeNull();
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal {\n  position: relative;\n  overflow: visible;\n  width: min(58rem, calc(100vw - 2rem));\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-close {\n  position: absolute;\n  top: -0.75rem;\n  right: -0.75rem;\n  width: 2rem;\n  height: 2rem;"
    );
  });

  it("lets authenticated users flip transform card images in the detail popup", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(transformCardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByLabelText("Card name");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(
      await screen.findByRole("button", {
        name: "View details for Aang, at the Crossroads // Aang, Destined Savior"
      })
    );

    const dialog = screen.getByRole("dialog", {
      name: "Aang, at the Crossroads/Aang, Destined Savior details"
    });
    const modalImage = within(dialog).getByRole("img", {
      name: "Aang, at the Crossroads // Aang, Destined Savior"
    });
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");
    const frontOracle = dialog.querySelector(".psl-card-modal-oracle");
    expect(
      Array.from(frontOracle?.querySelectorAll(".psl-card-modal-oracle-paragraph") ?? []).map(
        (node) => node.textContent
      )
    ).toEqual(["Flying", "Harmony — Front face text. (Front reminder.)", "Waterbend 8: Transform Aang."]);
    expect(Array.from(frontOracle?.querySelectorAll("em") ?? []).map((node) => node.textContent)).toEqual([
      "Harmony",
      "(Front reminder.)"
    ]);
    const oracleManaSymbol = frontOracle?.querySelector(".psl-mana-symbol");
    expect(oracleManaSymbol?.textContent).toBe("8");
    expect(oracleManaSymbol?.className).toContain("psl-mana-symbol-8");
    expect(frontOracle?.textContent).not.toContain("{8}");
    expect(frontOracle?.querySelector("em")?.className).toContain("psl-card-modal-oracle-emphasis");
    const frontPowerToughness = within(dialog).getByText("4 / 4");
    expect(frontPowerToughness.className).toContain("psl-card-modal-power");
    const frontManaCost = dialog.querySelector(".psl-card-modal-mana-cost");
    expect(frontManaCost?.textContent).toBe("2GWU");
    expect(within(dialog).queryByText("{2}{G}{W}{U}")).toBeNull();
    expect(Array.from(frontManaCost?.querySelectorAll(".psl-mana-symbol") ?? []).map((node) => node.textContent)).toEqual([
      "2",
      "G",
      "W",
      "U"
    ]);
    expect(
      Array.from(dialog.querySelectorAll(".psl-card-modal-metadata .tag")).map((node) => node.textContent)
    ).toEqual(["Mythic", "nonfoil"]);
    const frontTagStack = dialog.querySelector(".psl-card-modal-tag-stack");
    expect(
      Array.from(frontTagStack?.children ?? []).map((node) =>
        Array.from(node.classList).find((className) => className.startsWith("psl-card-modal-"))
      )
    ).toEqual(["psl-card-modal-metadata", "psl-card-modal-type-tags", "psl-card-modal-keyword-tags"]);
    const frontTypeTags = dialog.querySelector(".psl-card-modal-type-tags");
    expect(
      Array.from(frontTypeTags?.querySelectorAll(".psl-card-type-tag") ?? []).map((node) => node.textContent)
    ).toEqual(["Legendary", "Creature", "Human", "Avatar", "Ally"]);
    expect(frontTypeTags?.previousElementSibling?.className).toContain("psl-card-modal-metadata");
    const frontKeywordTags = dialog.querySelector(".psl-card-modal-keyword-tags");
    expect(
      Array.from(frontKeywordTags?.querySelectorAll(".psl-card-keyword-tag") ?? []).map((node) => node.textContent)
    ).toEqual(["Flying", "Transform", "Earthbend"]);
    expect(frontKeywordTags?.previousElementSibling?.className).toContain("psl-card-modal-type-tags");
    expect(within(dialog).getByText("Mythic").className).toContain("psl-rarity-tag-mythic");
    expect(within(dialog).queryByText(/Keywords:/)).toBeNull();
    expect(frontOracle?.textContent).not.toContain("Back face text.");
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-oracle {\n  display: grid;\n  gap: 0.65rem;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-oracle-paragraph {\n  margin: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-oracle-emphasis {\n  font-style: italic;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-details {\n  display: grid;\n  align-content: start;\n  gap: 0.85rem;\n  min-width: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-details > * {\n  margin-top: 0;\n  margin-bottom: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-power {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  box-sizing: border-box;\n  width: fit-content;\n  min-width: 3.35rem;\n  min-height: 1.75rem;\n  margin: 0;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-metadata {\n  align-items: center;\n  margin-bottom: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-tag-stack {\n  display: grid;\n  gap: 0.22rem;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-tag-stack .tags {\n  margin-bottom: 0;\n  row-gap: 0.22rem;\n  column-gap: 0.5rem;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-tag-stack .tag {\n  margin-bottom: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-keyword-tag {\n  background: rgba(33, 138, 66, 0.28);"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-mana-cost {\n  display: inline-flex;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-mana-symbol {\n  display: inline-grid;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-modal-oracle .psl-mana-symbol {\n  width: 1.12em;\n  height: 1.12em;\n  margin: 0 0.08em;\n  font-size: 0.8em;\n  vertical-align: middle;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-flip-button[aria-pressed=\"true\"] {\n  border-color: var(--psl-red);"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-rarity-tag-mythic {\n  background: #d96f32;"
    );

    const flipButton = within(dialog).getByRole("button", {
      name: "Show back of Aang, at the Crossroads // Aang, Destined Savior"
    });
    expect(flipButton.className).toContain("psl-card-modal-flip-button");
    await user.click(flipButton);
    expect(flipButton.getAttribute("aria-pressed")).toBe("true");

    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    const backOracle = dialog.querySelector(".psl-card-modal-oracle");
    expect(
      Array.from(backOracle?.querySelectorAll(".psl-card-modal-oracle-paragraph") ?? []).map(
        (node) => node.textContent
      )
    ).toEqual(["Flying", "Renew — Back face text. (Back reminder.)"]);
    expect(Array.from(backOracle?.querySelectorAll("em") ?? []).map((node) => node.textContent)).toEqual([
      "Renew",
      "(Back reminder.)"
    ]);
    expect(backOracle?.textContent).not.toContain("Front face text.");
    const backPowerToughness = within(dialog).getByText("5 / 5");
    expect(backPowerToughness.className).toContain("psl-card-modal-power");
    expect(within(dialog).queryByText("4 / 4")).toBeNull();
    expect(dialog.querySelector(".psl-card-modal-mana-cost")).toBeNull();
    expect(
      Array.from(dialog.querySelectorAll(".psl-card-modal-metadata .tag")).map((node) => node.textContent)
    ).toEqual(["Mythic", "nonfoil"]);
    expect(within(dialog).queryByText("G")).toBeNull();
    const backTypeTags = dialog.querySelector(".psl-card-modal-type-tags");
    expect(
      Array.from(backTypeTags?.querySelectorAll(".psl-card-type-tag") ?? []).map((node) => node.textContent)
    ).toEqual(["Legendary", "Creature", "Avatar"]);
    const backKeywordTags = dialog.querySelector(".psl-card-modal-keyword-tags");
    expect(
      Array.from(backKeywordTags?.querySelectorAll(".psl-card-keyword-tag") ?? []).map((node) => node.textContent)
    ).toEqual(["Flying"]);
    expect(within(dialog).queryByText(/Keywords:/)).toBeNull();
    expect(
      within(dialog).getByRole("button", {
        name: "Show front of Aang, at the Crossroads // Aang, Destined Savior"
      })
    ).toBeTruthy();
    expect(within(dialog).queryByText("Human")).toBeNull();
    expect(within(dialog).queryByText("Ally")).toBeNull();
  });

  it("shows scroll shortcuts for long card result pages", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(cardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const originalScrollTo = window.scrollTo;
    const user = userEvent.setup();

    Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0, writable: true });
    Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 2000 });
    const scrollToMock = vi.fn((options?: ScrollToOptions | number, y?: number) => {
      const nextTop = typeof options === "object" ? Number(options.top ?? 0) : Number(y ?? 0);
      Object.defineProperty(window, "scrollY", { configurable: true, value: nextTop, writable: true });
      window.dispatchEvent(new Event("scroll"));
    });
    window.scrollTo = scrollToMock as typeof window.scrollTo;

    try {
      renderAt("/cards");

      await screen.findByLabelText("Card name");
      await screen.findByRole("button", { name: "Set" });
      await user.click(screen.getByRole("button", { name: "Search" }));
      await screen.findByRole("img", { name: "Lightning Bolt" });
      expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "To bottom" }).className).toContain(
          "psl-card-result-scroll-button"
        );
      });
      expect(
        screen.getByRole("button", { name: "To bottom" }).closest(".psl-card-result-scroll-lane")
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "To bottom" }).closest(".psl-card-result-toolbar-bottom")
      ).toBeNull();

      act(() => {
        Object.defineProperty(window, "scrollY", { configurable: true, value: 600, writable: true });
        window.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Back to top" })).toBeTruthy();
      });
      expect(screen.getByRole("button", { name: "To bottom" })).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "To bottom" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Back to top" }).className).toContain("psl-scroll-shortcut");
      });
      expect(screen.getByRole("button", { name: "Back to top" }).className).toContain(
        "psl-card-result-scroll-button"
      );
      expect(
        screen.getByRole("button", { name: "Back to top" }).closest(".psl-card-result-scroll-lane")
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Back to top" }).closest(".psl-card-pagination-cluster")
      ).toBeNull();
      expect(scrollToMock).toHaveBeenLastCalledWith({ top: 2000 });
      expect(screen.queryByRole("button", { name: "To bottom" })).toBeNull();

      await user.click(screen.getByRole("button", { name: "Back to top" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "To bottom" })).toBeTruthy();
      });
      expect(scrollToMock).toHaveBeenLastCalledWith({ top: 0 });
      expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
    } finally {
      window.scrollTo = originalScrollTo;
    }
  });

  it("uses light theme colors for open card filter dropdowns", () => {
    expect(normalizedAppStyles).toContain(
      ':root[data-psl-theme="light"] .psl-filter-dropdown-menu {\n  border-color: #d4bea0;\n  background: #fffdf8;\n  color: #151515;\n}'
    );
    expect(normalizedAppStyles).toContain(
      ".psl-filter-dropdown-trigger {\n  justify-content: space-between;\n  width: 100%;\n  border-color: var(--psl-border);\n  background: var(--psl-surface-raised);\n  color: var(--psl-text);\n}"
    );
    expect(normalizedAppStyles).toContain(
      ':root[data-psl-theme="light"] .psl-filter-dropdown-trigger {\n  border-color: #d4bea0;\n  background: #fffdf8;\n  color: #151515;\n}'
    );
    expect(normalizedAppStyles).toContain(
      ".psl-set-filter-expand:hover {\n  border-color: transparent;\n  background: transparent;\n  color: var(--psl-text);\n}"
    );
    expect(normalizedAppStyles).not.toContain(
      ".psl-set-filter-expand:hover,\n.psl-set-filter-expand:focus-visible {\n  border-color: var(--psl-border);\n  background: var(--psl-surface-soft);"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-pagination {\n  justify-content: flex-end;\n  gap: 0.15rem;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-pagination-cluster {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 0.45rem;\n  margin-left: auto;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-result-toolbar-bottom {\n  position: relative;\n  padding-right: 3.75rem;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-result-scroll-lane {\n  position: fixed;\n  right: 1rem;\n  bottom: var(--psl-card-scroll-bottom, 1rem);\n  z-index: 30;\n  display: grid;\n  gap: 0.5rem;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-pagination-button {\n  min-width: 1.45rem;\n  min-height: 2rem;\n  justify-content: center;\n  padding: 0.2rem 0.2rem;\n  border: 0;\n  background: transparent;\n  color: var(--psl-text-muted);\n  cursor: pointer;\n  font: inherit;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-card-result-count .psl-inline-select-label {\n  gap: 0.35rem;\n  white-space: nowrap;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-page-select {\n  width: auto;\n  min-width: 4.2rem;\n  padding-right: 1.35rem;\n  text-align: center;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-page-size-select {\n  width: auto;\n  min-width: 4.2rem;\n  padding-right: 1.35rem;\n  text-align: center;"
    );
    expect(normalizedAppStyles).toContain(".psl-order-select {\n  min-width: 5.75rem;\n}");
    expect(normalizedAppStyles).toContain(
      ':root[data-psl-theme="light"] .psl-card-search-actions .psl-login-button {\n  border-color: #0e62bd;\n  background: #0e62bd;\n  color: #fffdf8;\n}'
    );
    expect(normalizedAppStyles).toContain(
      ':root[data-psl-theme="light"] .psl-card-search-actions .psl-login-button:hover,\n:root[data-psl-theme="light"] .psl-card-search-actions .psl-login-button:focus-visible {\n  border-color: #151515;\n  background: #1256a0;\n  color: #fffdf8;\n}'
    );
    expect(normalizedAppStyles).toContain(
      ':root[data-psl-theme="light"] .psl-card-tile:hover,\n:root[data-psl-theme="light"] .psl-card-tile:focus-visible {\n  border-color: #0e62bd;\n  box-shadow: 0 0 0 3px rgba(14, 98, 189, 0.42);\n}'
    );
    expect(normalizedAppStyles).not.toContain(".psl-pagination-top-slot");
    expect(normalizedAppStyles).not.toContain(".psl-pagination-top-button");
    expect(normalizedAppStyles).not.toContain(".psl-card-result-top-shortcut");
    expect(normalizedAppStyles).not.toContain(".psl-card-result-inline-top-button");
    expect(normalizedAppStyles).not.toContain(".psl-scroll-shortcuts");
    expect(normalizedAppStyles).not.toContain(".psl-card-result-scroll-placeholder");
    expect(normalizedAppStyles).toContain(
      ".psl-scroll-shortcut {\n  width: 2.75rem;\n  height: 2.75rem;\n  justify-content: center;"
    );
  });

  it("lets authenticated users browse all global cards with a blank search", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(cardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await screen.findByLabelText("Card name");
    await screen.findByRole("button", { name: "Set" });
    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("shows Admin sync status and triggers manual sync for users with Scryfall write permission", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.write"]))
      .mockResolvedValueOnce(syncStatusResponse())
      .mockResolvedValueOnce(syncRunResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findByText("succeeded")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Run sync" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/admin/scryfall-sync",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("8 cards seen")).toBeTruthy();
  });

  it("loads Scryfall status but disables manual sync for users with read-only permission", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.read"]))
      .mockResolvedValueOnce(syncStatusResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findByText("succeeded")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not load Admin sync data for users without Scryfall sync permission", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["member"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByText("You do not have permission to view this page.")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run sync" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

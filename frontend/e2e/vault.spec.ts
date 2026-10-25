import { expect, test } from "@playwright/test";

import { expectComputedDisplay, expectGridLayout, loginAs, users } from "./helpers";

const deckName = "Issue 11 E2E Deck";

test("navigates into Vault and creates, reloads, and removes a persisted profile deck", async ({ page }) => {
  await loginAs(page, users.member);

  const mainNavigation = page.getByRole("navigation", { name: "main navigation" });
  await mainNavigation.getByRole("link", { name: "Go to Vault / Deck Builder" }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expectGridLayout(page, ".psl-vault-deck-workspace");
  await expectComputedDisplay(page, ".psl-vault-mobile-pane-switcher", "none");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/vault");
  await expectGridLayout(page, ".psl-vault-mobile-pane-switcher");
  await expectGridLayout(page, ".psl-vault-deck-workspace");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/vault");
  await expect(page.getByRole("region", { name: "Left pane" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();

  await page.getByRole("button", { name: "Open right decks" }).click();
  await page.getByRole("button", { name: "Create deck" }).click();

  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel("Deck name").fill(deckName);
  await createDialog.getByLabel("Deck size").selectOption("40");
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();

  const deck = page.getByRole("region", { name: deckName });
  await expect(deck).toBeVisible();
  await expect(deck.getByText("Empty deck")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save Deck" })).toBeDisabled();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();
  await page.getByRole("button", { name: "Open right decks" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toBeVisible();

  // Reuse this login for the Deck Library layout check (#86) for the same rate-limit reason.
  await test.step("keeps the Deck Library grid as the flexing scroll area beside the search/sort toolbar", async () => {
    const assertDeckLibraryLayout = async () => {
      const library = page.getByRole("region", { name: "Decks", exact: true });
      await expect(library).toBeVisible();
      await expect(library).toHaveCSS("display", "flex");
      await expect(library).toHaveCSS("flex-direction", "column");

      const toolbar = library.getByRole("toolbar", { name: "Deck library toolbar" });
      const grid = library.locator(".psl-deck-home-grid");
      await expect(toolbar).toBeVisible();
      await expect(grid.getByRole("button", { name: "Create deck" })).toBeVisible();

      const libraryBox = await library.boundingBox();
      const toolbarBox = await toolbar.boundingBox();
      const gridBox = await grid.boundingBox();
      if (!libraryBox || !toolbarBox || !gridBox) {
        throw new Error("Deck Library layout boxes were not measurable.");
      }

      // The toolbar must stay an intrinsic row: never stretched into the flexible track.
      expect(toolbarBox.height, "toolbar height").toBeLessThan(120);
      // The deck grid sits below the toolbar and fills the remaining surface without escaping it.
      expect(gridBox.y, "grid top below toolbar").toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height - 1);
      expect(gridBox.y + gridBox.height, "grid bottom inside library").toBeLessThanOrEqual(libraryBox.y + libraryBox.height + 1);
      expect(gridBox.height, "grid is the dominant region").toBeGreaterThan(toolbarBox.height);
    };

    await assertDeckLibraryLayout();

    await page.getByRole("searchbox", { name: "Search decks" }).fill("no-deck-matches-this-query");
    await expect(page.getByText("No decks match your search.")).toBeVisible();
    await assertDeckLibraryLayout();
    await page.getByRole("button", { name: "Clear deck search" }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/vault");
    await page.getByRole("button", { name: "Deck Builder workspace" }).click();
    await page.getByRole("button", { name: "Open right decks" }).click();
    await assertDeckLibraryLayout();

    // Restore the wide layout and the open Deck Library so the deletion below still applies.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/vault");
    await page.getByRole("button", { name: "Open right decks" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toBeVisible();
  });

  await page.getByRole("button", { name: `Delete ${deckName}` }).click();
  const deleteDialog = page.getByRole("dialog", { name: `Delete ${deckName}` });
  await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toHaveCount(0);

  // Reuse this login so density coverage does not consume another auth-rate-limit slot.
  await test.step("changes rendered card density in a half-width pane without changing API pagination", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const imageUri = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="196"><rect width="140" height="196" fill="white"/></svg>'
    );
    const cards = Array.from({ length: 75 }, (_, index) => ({
      id: `density-card-${index + 1}`,
      name: `Density Card ${index + 1}`,
      set: { id: "density-set", code: "tst", name: "Density Test", released_at: null },
      collector_number: String(index + 1),
      rarity: "common",
      mana_cost: "{1}",
      cmc: "1",
      type_line: "Artifact",
      oracle_text: null,
      power: null,
      toughness: null,
      colors: [],
      color_identity: [],
      keywords: [],
      layout: "normal",
      image_uris: { normal: imageUri, small: imageUri },
      finishes: ["nonfoil"]
    }));
    const searchRequests: Array<{ limit: string | null; offset: string | null }> = [];
    await page.route("**/api/v1/cards/search?**", async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const limit = params.get("limit");
      const offset = params.get("offset");
      searchRequests.push({ limit, offset });
      const pageSize = Number(limit ?? "25");
      const start = Number(offset ?? "0");
      await route.fulfill({
        json: {
          items: cards.slice(start, start + pageSize),
          pagination: {
            limit: pageSize,
            offset: start,
            has_more: start + pageSize < cards.length,
            total_count: cards.length
          }
        }
      });
    });

    await page.goto("/vault");
    const leftPane = page.getByRole("region", { name: "Left pane", exact: true });
    const rightPane = page.getByRole("region", { name: "Right pane", exact: true });
    await expect(leftPane).toBeVisible();
    await expect(rightPane).toBeVisible();
    const leftWidth = await leftPane.evaluate((element) => element.getBoundingClientRect().width);
    const rightWidth = await rightPane.evaluate((element) => element.getBoundingClientRect().width);
    const workspaceWidth = await page.locator(".psl-vault-deck-workspace")
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(leftWidth / workspaceWidth).toBeGreaterThan(0.4);
    expect(leftWidth / workspaceWidth).toBeLessThan(0.6);
    expect(rightWidth / workspaceWidth).toBeGreaterThan(0.4);
    expect(rightWidth / workspaceWidth).toBeLessThan(0.6);

    await leftPane.getByRole("button", { name: "Open left Card Search", exact: true }).click();
    const searchPanel = leftPane.getByRole("region", { name: "Card Search", exact: true });
    await leftPane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(searchPanel.getByRole("img", { name: "Density Card 1", exact: true })).toBeVisible();
    await expect(searchPanel.locator(".psl-vault-search-card-tile")).toHaveCount(25);
    expect(searchRequests.at(-1)).toEqual({ limit: "25", offset: "0" });

    const grid = searchPanel.locator(".psl-vault-search-card-grid");
    const firstRowColumns = () => grid.evaluate((element) => {
      const tops = Array.from(element.querySelectorAll(".psl-vault-search-card-tile"))
        .map((card) => card.getBoundingClientRect().top);
      return tops.filter((top) => Math.abs(top - tops[0]) < 1).length;
    });
    const largeButton = searchPanel.getByRole("button", { name: "Large density", exact: true });
    const smallButton = searchPanel.getByRole("button", { name: "Small density", exact: true });
    await expect(largeButton).toHaveAttribute("aria-pressed", "true");
    const largeColumns = await firstRowColumns();
    expect(largeColumns).toBeGreaterThan(0);

    await smallButton.click();
    await expect(smallButton).toHaveAttribute("aria-pressed", "true");
    await expect.poll(firstRowColumns).toBeGreaterThan(largeColumns);
    await leftPane.getByRole("button", { name: "Next source page", exact: true }).click();
    await expect(searchPanel.getByRole("img", { name: "Density Card 26", exact: true })).toBeVisible();
    expect(searchRequests.at(-1)).toEqual({ limit: "25", offset: "25" });

    await largeButton.click();
    await expect(largeButton).toHaveAttribute("aria-pressed", "true");
    await expect.poll(firstRowColumns).toBe(largeColumns);
    await leftPane.getByRole("button", { name: "Next source page", exact: true }).click();
    await expect(searchPanel.getByRole("img", { name: "Density Card 51", exact: true })).toBeVisible();
    expect(searchRequests.at(-1)).toEqual({ limit: "25", offset: "50" });
    expect(searchRequests.every((request) => request.limit === "25")).toBe(true);
  });
});

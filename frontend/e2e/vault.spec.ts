import { expect, test, type Locator } from "@playwright/test";

import { expectComputedDisplay, expectGridLayout, loginAs, users } from "./helpers";

// Counts group thousands in the viewer's locale (#686), so the browser's locale is pinned.
test.use({ locale: "en-US" });

const deckName = "Issue 11 E2E Deck";
// A stand-in Collection the deck list answers with, beside the E2E deck (#788 review).
const collectionName = "E2E Collection";

test("navigates into Vault and creates, reloads, and removes a persisted profile deck", async ({ page }) => {
  // Every step below reuses this one login (the auth rate limit), so the journey needs more than the 30 s default.
  test.setTimeout(60_000);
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
  // An empty pane is named for its home (#682).
  await expect(page.getByRole("region", { name: "Left home" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();

  await page.getByRole("button", { name: "Open right decks" }).click();
  await page.getByRole("button", { name: "New deck", exact: true }).click();

  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel("Deck name").fill(deckName);
  await createDialog.getByLabel("Deck size").selectOption("40");
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();
  // Creating the deck confirms first (#361).
  await page.getByRole("dialog", { name: "Create deck", exact: true }).getByRole("button", { name: "Create deck" }).click();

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
      // The pane is named Decks (#682); the library surface inside it holds the rows and the grid.
      const library = page.getByRole("region", { name: "Decks", exact: true }).locator(".psl-deck-home-surface");
      await expect(library).toBeVisible();
      await expect(library).toHaveCSS("display", "flex");
      await expect(library).toHaveCSS("flex-direction", "column");

      const toolbar = library.getByRole("toolbar", { name: "Deck library toolbar" });
      const resultsBar = library.locator(".psl-vault-results-bar");
      const grid = library.locator(".psl-deck-home-grid");
      await expect(toolbar).toBeVisible();
      await expect(grid.getByRole("button", { name: "New deck", exact: true })).toBeVisible();

      const libraryBox = await library.boundingBox();
      const toolbarBox = await toolbar.boundingBox();
      const resultsBox = await resultsBar.boundingBox();
      const gridBox = await grid.boundingBox();
      if (!libraryBox || !toolbarBox || !resultsBox || !gridBox) {
        throw new Error("Deck Library layout boxes were not measurable.");
      }

      // The toolbar and the results bar are intrinsic rows (#674): only the surface gap (0.85rem) separates each from
      // the next, so no stretched band can open up between the controls and the decks.
      expect(resultsBox.y - (toolbarBox.y + toolbarBox.height), "toolbar-to-results gap").toBeLessThanOrEqual(24);
      const toolbarToGridGap = gridBox.y - (resultsBox.y + resultsBox.height);
      expect(toolbarToGridGap, "toolbar-to-grid gap").toBeGreaterThanOrEqual(-1);
      expect(toolbarToGridGap, "toolbar-to-grid gap").toBeLessThanOrEqual(24);
      // The deck grid is the flexing region: it reaches the bottom of the surface, leaving only padding and border.
      const gridToSurfaceBottom = libraryBox.y + libraryBox.height - (gridBox.y + gridBox.height);
      expect(gridToSurfaceBottom, "grid fills the surface").toBeGreaterThanOrEqual(-1);
      expect(gridToSurfaceBottom, "grid fills the surface").toBeLessThanOrEqual(24);
      expect(gridBox.height, "grid is the dominant region").toBeGreaterThan(toolbarBox.height);

      // Toolbar buttons keep their intrinsic width, so the direction toggle stays beside the sort select.
      const sortBox = await library.getByRole("combobox", { name: "Sort decks" }).boundingBox();
      const directionBox = await library.getByRole("button", { name: /^Sort direction/ }).boundingBox();
      if (!sortBox || !directionBox) {
        throw new Error("Deck Library sort controls were not measurable.");
      }
      expect(directionBox.width, "direction button width").toBeLessThan(toolbarBox.width / 2);
      expect(
        Math.abs(directionBox.y + directionBox.height / 2 - (sortBox.y + sortBox.height / 2)),
        "direction button shares the sort select row"
      ).toBeLessThanOrEqual(4);
    };

    await assertDeckLibraryLayout();

    await page.getByRole("searchbox", { name: "Search decks" }).fill("no-deck-matches-this-query");
    await expect(page.getByText("No decks match your search.")).toBeVisible();
    await assertDeckLibraryLayout();
    await page.getByRole("button", { name: "Clear deck search" }).click();

    // #87 table mode keeps the same contract: intrinsic toolbar, flexing region, and openable rows,
    // with the table scrolling inside its own container instead of squeezing or dropping columns.
    const assertDeckTableLayout = async ({ expectHorizontalScroll }: { expectHorizontalScroll: boolean }) => {
      const library = page.getByRole("region", { name: "Decks", exact: true }).locator(".psl-deck-home-surface");
      await library.getByRole("group", { name: "Deck library view" }).getByRole("button", { name: "Table view" }).click();
      await expect(library.getByRole("table", { name: "Decks table" })).toBeVisible();
      await expect(library.getByRole("button", { name: `Open ${deckName}` })).toBeVisible();

      // The rows above the table end with the results bar (#674).
      const toolbarBox = await library.locator(".psl-vault-results-bar").boundingBox();
      const regionBox = await library.locator(".psl-deck-library-table-region").boundingBox();
      const libraryBox = await library.boundingBox();
      if (!toolbarBox || !regionBox || !libraryBox) {
        throw new Error("Deck Library table layout boxes were not measurable.");
      }
      expect(regionBox.y - (toolbarBox.y + toolbarBox.height), "results-bar-to-table gap").toBeLessThanOrEqual(24);
      expect(libraryBox.y + libraryBox.height - (regionBox.y + regionBox.height), "table fills the surface").toBeLessThanOrEqual(24);
      expect(regionBox.x + regionBox.width, "table region stays inside the surface").toBeLessThanOrEqual(libraryBox.x + libraryBox.width + 1);

      const scroll = library.locator(".psl-deck-library-table-scroll");
      await expect(scroll).toHaveCSS("overflow-x", "auto");
      const overflow = await scroll.evaluate((element) => element.scrollWidth - element.clientWidth);
      if (expectHorizontalScroll) {
        expect(overflow, "narrow table scrolls horizontally").toBeGreaterThan(0);
      }

      await library.getByRole("group", { name: "Deck library view" }).getByRole("button", { name: "Grid view" }).click();
      await expect(library.getByRole("table", { name: "Decks table" })).toHaveCount(0);
    };

    await assertDeckTableLayout({ expectHorizontalScroll: false });

    // #96 Small density fits narrower deck boxes in the half-width pane without horizontal scrolling.
    const assertDeckDensityLayout = async () => {
      const library = page.getByRole("region", { name: "Decks", exact: true });
      // The density buttons sit in the tab row, beside the view toggle (#674).
      const density = library.getByRole("group", { name: "Deck library density" });
      const grid = library.locator(".psl-deck-home-grid");
      const deckBox = library.getByRole("button", { name: new RegExp(`^${deckName}.*cards`) });
      const collectionBox = library.getByRole("button", { name: new RegExp(`^${collectionName}.*cards`) });

      // overflow: hidden clips at the box's padding edge, so every part must sit inside its border.
      const assertInside = async (parts: Locator, container: Locator, label: string) => {
        const box = await container.boundingBox();
        for (const part of await parts.all()) {
          const partBox = await part.boundingBox();
          if (!box || !partBox) {
            throw new Error(`${label} was not measurable.`);
          }
          expect(partBox.x, `${label} left edge`).toBeGreaterThanOrEqual(box.x + 1);
          expect(partBox.x + partBox.width, `${label} right edge`).toBeLessThanOrEqual(box.x + box.width - 1);
          expect(partBox.y, `${label} top edge`).toBeGreaterThanOrEqual(box.y + 1);
          expect(partBox.y + partBox.height, `${label} bottom edge`).toBeLessThanOrEqual(box.y + box.height - 1);
        }
      };
      const assertDeckBoxesFit = async (densityName: "Large" | "Small") => {
        await expect(deckBox.locator(".psl-deck-box-card-identity-pip")).toHaveCount(5);
        await assertInside(deckBox.locator(".psl-deck-box-card-identity-pip"), deckBox, `${densityName} pip`);
        // Each part is counted before it's measured, so a missing one can't pass unmeasured (AID-720). A Collection
        // keeps the default cover, so it has no Change cover action: four to the deck's five.
        for (const [box, name, count, tag, actionCount] of [
          [deckBox, deckName, "38 / 40 cards", "Profile", 5],
          [collectionBox, collectionName, "75 cards", "Collection", 4]
        ] as const) {
          const article = library.getByRole("article", { name: `${name} deck` });
          const actions = article.locator(".psl-deck-home-card-actions button");
          await expect(actions).toHaveCount(actionCount);
          await assertInside(actions, article, `${densityName} ${name} action`);
          // "38 / 40 cards" with PROFILE, and a Collection's count with COLLECTION, the longest tag: Small stacks them
          // (#788 review R6), Large keeps one row where it fits and drops the tag under the count where it doesn't (AID-719).
          const countText = box.locator(".psl-deck-box-card-count");
          await expect(countText).toHaveCount(1);
          await expect(countText).toHaveText(count);
          await assertInside(countText, box, `${densityName} ${name} count`);
          const tagText = box.locator(".psl-deck-box-card-context");
          await expect(tagText).toHaveCount(1);
          await expect(tagText).toHaveText(tag);
          await assertInside(tagText, box, `${densityName} ${name} tag`);
        }
      };

      await density.getByRole("button", { name: "Large density" }).click();
      await assertDeckBoxesFit("Large");
      const largeBox = await deckBox.boundingBox();
      await density.getByRole("button", { name: "Small density" }).click();
      await expect(grid).toHaveClass(/psl-deck-home-grid-density-small/);
      await assertDeckBoxesFit("Small");
      const smallBox = await deckBox.boundingBox();
      if (!largeBox || !smallBox) {
        throw new Error("Deck box was not measurable.");
      }
      expect(smallBox.width, "Small deck box is narrower than Large").toBeLessThan(largeBox.width);
      await expect(library.getByRole("button", { name: `Copy ${deckName}` })).toBeVisible();
      await expect(library.getByRole("button", { name: `Delete ${deckName}` })).toBeVisible();
      const overflow = await grid.evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(overflow, "Small grid does not scroll horizontally").toBeLessThanOrEqual(0);
      await assertDeckLibraryLayout();

      // Restore Large: the choice persists in localStorage across the reloads below.
      await density.getByRole("button", { name: "Large density" }).click();
    };

    // Give the E2E deck the widest identity (all five colors) and a two-digit count, and add a Collection beside it,
    // so pips, actions, counts and tags are measured in both densities.
    await page.route("**/api/v1/profile/me/decks", async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as { decks: Array<Record<string, unknown> & { name: string }> };
      await route.fulfill({
        response,
        json: {
          ...body,
          decks: body.decks.flatMap((deck) =>
            deck.name === deckName
              ? [
                  { ...deck, card_count: 38, color_identity: ["W", "U", "B", "R", "G"] },
                  {
                    ...deck,
                    card_count: 75,
                    id: "e2e-collection-deck",
                    is_collection: true,
                    minimum_legal_card_count: null,
                    name: collectionName
                  }
                ]
              : [deck]
          )
        }
      });
    });
    await page.goto("/vault");
    await page.getByRole("button", { name: "Open right decks" }).click();
    await assertDeckDensityLayout();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/vault");
    // The phone switcher names an empty pane for its home (#682).
    await page.getByRole("button", { name: "Right home workspace" }).click();
    await page.getByRole("button", { name: "Open right decks" }).click();
    await assertDeckLibraryLayout();
    await assertDeckTableLayout({ expectHorizontalScroll: true });
    await assertDeckDensityLayout();
    await page.unroute("**/api/v1/profile/me/decks");

    // Restore the wide layout and the open Deck Library so the deletion below still applies.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/vault");
    await page.getByRole("button", { name: "Open right decks" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toBeVisible();
  });

  // Reuse this login: the deck renames through its confirm step, and the name holds after a reload (#466).
  const renamedDeckName = `${deckName} Renamed`;
  await test.step("renames the deck from the library and keeps the new name after a reload", async () => {
    await page.getByRole("button", { name: `Rename ${deckName}` }).click();
    const renameDialog = page.getByRole("dialog", { name: "Rename Deck", exact: true });
    await renameDialog.getByLabel("Deck name").fill(renamedDeckName);
    await renameDialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("dialog", { name: "Rename deck", exact: true }).getByRole("button", { name: "Rename deck" }).click();
    await expect(page.getByText(`Deck renamed to ${renamedDeckName}.`)).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: "Open right decks" }).click();
    await expect(page.getByRole("button", { name: `Rename ${renamedDeckName}` })).toBeVisible();
  });

  await page.getByRole("button", { name: `Delete ${renamedDeckName}` }).click();
  const deleteDialog = page.getByRole("dialog", { name: `Delete ${renamedDeckName}` });
  await deleteDialog.getByRole("button", { name: "Delete deck", exact: true }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${renamedDeckName}`) })).toHaveCount(0);

  // Reuse this login so density coverage does not consume another auth-rate-limit slot.
  await test.step("changes rendered card density in a half-width pane without changing API pagination", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const imageUri = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="196"><rect width="140" height="196" fill="white"/></svg>'
    );
    // Three pages at the 100-card default: 100, 100 and 50.
    const cards = Array.from({ length: 250 }, (_, index) => ({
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
    // The panes are named for the module they show (#682), so their ids find them whatever they show.
    const leftPane = page.locator("#vault-workspace-pane");
    const rightPane = page.locator("#deck-builder-workspace-pane");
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

    await leftPane.getByRole("button", { name: "Open left Card search", exact: true }).click();
    const searchPanel = page.getByRole("region", { name: "Card search", exact: true });
    await leftPane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(searchPanel.getByRole("img", { name: "Density Card 1", exact: true })).toBeVisible();
    await expect(searchPanel.locator(".psl-vault-search-card-tile")).toHaveCount(100);
    expect(searchRequests.at(-1)).toEqual({ limit: "100", offset: "0" });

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
    await expect(searchPanel.getByRole("img", { name: "Density Card 101", exact: true })).toBeVisible();
    expect(searchRequests.at(-1)).toEqual({ limit: "100", offset: "100" });

    await largeButton.click();
    await expect(largeButton).toHaveAttribute("aria-pressed", "true");
    await expect.poll(firstRowColumns).toBe(largeColumns);
    await leftPane.getByRole("button", { name: "Next source page", exact: true }).click();
    await expect(searchPanel.getByRole("img", { name: "Density Card 201", exact: true })).toBeVisible();
    expect(searchRequests.at(-1)).toEqual({ limit: "100", offset: "200" });
    expect(searchRequests.every((request) => request.limit === "100")).toBe(true);
  });

  // Same login again; covers #89 Vault table view in a real browser.
  await test.step("switches Vault cards to a table and back without a new request or page change", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const imageUri = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="196"><rect width="140" height="196" fill="white"/></svg>'
    );
    let vaultRequests = 0;
    await page.route("**/api/v1/profile/me/vault", async (route) => {
      vaultRequests += 1;
      await route.fulfill({
        json: {
          vault: {
            owner: { id: "user-1", username: "member", display_name: "Member" },
            items: Array.from({ length: 30 }, (_, index) => ({
              id: `table-entry-${index + 1}`,
              owner_user_id: "user-1",
              card: {
                id: `table-card-${index + 1}`,
                name: `Table Card ${String(index + 1).padStart(2, "0")}`,
                set: { id: "table-set", code: "tst", name: "Table Test", released_at: null },
                collector_number: String(index + 1),
                rarity: "common",
                mana_cost: "{1}",
                cmc: "1",
                type_line: "Artifact",
                oracle_text: null,
                image_uris: { normal: imageUri, small: imageUri },
                finishes: ["nonfoil"]
              },
              // One Vault entry per printing and finish (#577).
              finish: "nonfoil",
              personal_quantity: 2,
              season_floor_quantity: 0,
              total_quantity: 2,
              updated_at: "2026-10-26T12:00:00Z"
            }))
          }
        }
      });
    });

    await page.goto("/vault");
    const leftPane = page.locator("#vault-workspace-pane");
    await expect(leftPane).toBeVisible();
    const paneWidth = () => leftPane.evaluate((element) => element.getBoundingClientRect().width);
    const gridPaneWidth = await paneWidth();

    await leftPane.getByRole("button", { name: "Open left Vault", exact: true }).click();
    const vaultPanel = page.getByRole("region", { name: "Vault", exact: true });
    await leftPane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(vaultPanel.getByRole("img", { name: "Table Card 01", exact: true })).toBeVisible();
    // 30 cards fit one 100-card page, so 25 per page puts Table Card 26 on page 2.
    await leftPane.getByLabel("Cards per page", { exact: true }).selectOption("25");
    await leftPane.getByRole("button", { name: "Next source page", exact: true }).click();
    await expect(vaultPanel.getByRole("img", { name: "Table Card 26", exact: true })).toBeVisible();
    const rangeText = await leftPane.locator(".psl-vault-source-range").textContent();
    const requestsBeforeSwitch = vaultRequests;

    const viewGroup = vaultPanel.getByRole("group", { name: "Vault card view" });
    await viewGroup.getByRole("button", { name: "Table view" }).click();
    const table = vaultPanel.getByRole("table", { name: "Vault cards" });
    await expect(table).toBeVisible();
    // The mockup's columns (#788): the art sits in the Card cell, and Mana value, Type and Release date wait in the
    // Columns chooser.
    const optionalHeaders = ["Mana value", "Type", "Release date"];
    for (const header of ["Select", "Card", "Cost", "Set", "Rarity", "Finish", "Qty", "Selected", "Actions"]) {
      await expect(table.getByRole("columnheader", { name: header, exact: true })).toBeAttached();
    }
    for (const header of optionalHeaders) {
      await expect(table.getByRole("columnheader", { name: header, exact: true })).toHaveCount(0);
    }
    await expect(table.locator(".psl-vault-card-table-art").first()).toBeAttached();
    await expect(table.getByRole("button", { name: "View details for Table Card 26" })).toBeVisible();
    await expect(table.getByRole("button", { name: "View details for Table Card 01" })).toHaveCount(0);
    await expect(leftPane.locator(".psl-vault-source-range")).toHaveText(rangeText ?? "");
    expect(vaultRequests).toBe(requestsBeforeSwitch);
    // Wide tables scroll inside the pane instead of widening it.
    expect(Math.abs((await paneWidth()) - gridPaneWidth)).toBeLessThan(1);

    // In table view Columns takes the size toggle's place (AID-705) and shows the optional columns, then hides them
    // again, so the saved choice is the default for the steps below.
    await expect(vaultPanel.getByRole("button", { name: "Large density" })).toHaveCount(0);
    const columnsButton = vaultPanel.locator("summary[aria-label='Columns']");
    await columnsButton.click();
    const columnChooser = vaultPanel.getByRole("group", { name: "Show columns" });
    for (const header of optionalHeaders) {
      await columnChooser.getByRole("checkbox", { name: header, exact: true }).check();
      await expect(table.getByRole("columnheader", { name: header, exact: true })).toBeAttached();
    }
    expect(Math.abs((await paneWidth()) - gridPaneWidth), "more columns scroll inside the pane").toBeLessThan(1);
    for (const header of optionalHeaders) {
      await columnChooser.getByRole("checkbox", { name: header, exact: true }).uncheck();
      await expect(table.getByRole("columnheader", { name: header, exact: true })).toHaveCount(0);
    }
    await columnsButton.click();
    await expect(columnChooser).toBeHidden();
    expect(vaultRequests).toBe(requestsBeforeSwitch);

    // #93: on a short screen the inspector body overflows; Tab must reach it when Close is the only button.
    await page.setViewportSize({ width: 1440, height: 420 });
    const detailsButton = table.getByRole("button", { name: "View details for Table Card 26" });
    await detailsButton.click();
    const inspector = page.getByRole("dialog", { name: "Table Card 26 details" });
    const inspectorBody = inspector.locator(".psl-card-inspector-body");
    await expect(inspector.getByRole("button", { name: "Close card details" })).toBeFocused();
    expect(await inspectorBody.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await page.keyboard.press("Tab");
    await expect(inspectorBody).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(detailsButton).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });

    await viewGroup.getByRole("button", { name: "Grid view" }).click();
    await expect(vaultPanel.getByRole("img", { name: "Table Card 26", exact: true })).toBeVisible();
    await expect(table).toHaveCount(0);
    expect(vaultRequests).toBe(requestsBeforeSwitch);
  });

  // Same login again; covers #91 List view rows in a real browser, which jsdom cannot lay out.
  await test.step("lists the open deck by type with readable rows in two columns and one", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const imageUri = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="196"><rect width="140" height="196" fill="white"/></svg>'
    );
    const listDeckName = "List View Deck";
    // A long name and a five-symbol cost are the widest rows the list has to fit.
    const listCards = [
      { name: "Lightning Test", typeLine: "Instant", manaCost: "{R}" },
      { name: "Sprawling Construct With A Long Name", typeLine: "Artifact Creature — Golem", manaCost: "{1}{W}{U}{B}{R}" },
      { name: "Forest Test", typeLine: "Basic Land — Forest", manaCost: "" }
    ].map((card, index) => ({
      id: `list-card-${index + 1}`,
      name: card.name,
      set: { id: "list-set", code: "tst", name: "List Test", released_at: null },
      collector_number: String(index + 1),
      rarity: "common",
      mana_cost: card.manaCost,
      cmc: 1,
      type_line: card.typeLine,
      oracle_text: null,
      image_uris: { normal: imageUri, small: imageUri }
    }));
    const deckSummary = {
      id: "list-deck",
      name: listDeckName,
      minimum_legal_card_count: 60,
      card_count: listCards.length * 2,
      position: 0,
      created_at: "2026-11-17T12:00:00Z",
      updated_at: "2026-11-17T12:00:00Z",
      color_identity: [],
      representative_card: null
    };
    await page.route("**/api/v1/profile/me/decks", (route) => route.fulfill({ json: { decks: [deckSummary] } }));
    await page.route("**/api/v1/profile/me/decks/list-deck", (route) =>
      route.fulfill({
        json: {
          deck: {
            ...deckSummary,
            has_ownership_warnings: false,
            version: "list-version",
            groups: listCards.map((card) => ({
              name: card.name,
              representative_card: card,
              total_quantity: 2,
              owned_quantity: 2,
              uncovered_quantity: 0,
              has_ownership_warning: false,
              selected_cards: [1, 2].map((copy) => ({
                selected_card_id: `${card.id}-selected-${copy}`,
                is_owned: true,
                has_ownership_warning: false,
                card
              }))
            }))
          }
        }
      })
    );

    await page.goto("/vault");
    await page.getByRole("button", { name: "Open right decks" }).click();
    await page.getByRole("button", { name: new RegExp(`^${listDeckName}.*cards`) }).click();
    const deckPanel = page.getByRole("region", { name: listDeckName, exact: true });
    await deckPanel.getByRole("group", { name: "Deck card view" }).getByRole("button", { name: "List view" }).click();
    const list = deckPanel.getByRole("region", { name: "Deck list" });
    // Each heading counts its copies, "Creatures · 2" (#788).
    await expect(list.getByRole("heading")).toHaveText(["Creatures · 2", "Instants · 2", "Lands · 2"]);

    const columnCount = () => list.locator(".psl-active-deck-list-group").evaluateAll((groups) =>
      new Set(groups.map((group) => Math.round(group.getBoundingClientRect().left))).size
    );
    const assertRowsReadable = async () => {
      for (const card of listCards) {
        const nameButton = list.getByRole("button", { name: `View details for ${card.name}` });
        // `has` resolves inside each item, so it must start from the page, not from `list`.
        const row = list.locator("li").filter({
          has: page.getByRole("button", { name: `View details for ${card.name}` })
        });
        const rowBox = await row.boundingBox();
        const nameBox = await nameButton.boundingBox();
        const deleteBox = await row.getByRole("button", { name: `Delete ${card.name}` }).boundingBox();
        if (!rowBox || !nameBox || !deleteBox) {
          throw new Error(`List row for ${card.name} is not laid out.`);
        }
        expect(nameBox.width).toBeGreaterThan(80);
        expect(deleteBox.width).toBeLessThan(rowBox.width / 2);
        expect(deleteBox.x + deleteBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
      }
    };

    // The half-width pane sits between the 34rem and 54rem container breakpoints.
    await expect.poll(columnCount).toBe(2);
    await assertRowsReadable();

    await page.setViewportSize({ width: 390, height: 844 });
    // The phone switcher names the pane for the module it shows (#682).
    await page.getByRole("button", { name: "Decks workspace" }).click();
    await expect.poll(columnCount).toBe(1);
    await assertRowsReadable();
  });

  // Same login again; #525: each card list's controls row (Display, range, pages, Order by) fits its half-width pane.
  await test.step("keeps the card list controls row inside its pane with nothing overlapping", async () => {
    const imageUri = "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="196"><rect width="140" height="196" fill="white"/></svg>'
    );
    const rowCard = (id: string, name: string) => ({
      id,
      name,
      set: { id: "row-set", code: "tst", name: "Row Test", released_at: null },
      collector_number: "1",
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
    });
    // A five-digit total, as a full card database gives Card Search: 313 pages at the 100-card default.
    await page.route("**/api/v1/cards/search?**", async (route) => {
      const limit = Number(new URL(route.request().url()).searchParams.get("limit") ?? "25");
      await route.fulfill({
        json: {
          items: Array.from({ length: limit }, (_, index) => rowCard(`row-search-${index + 1}`, `Row Search ${index + 1}`)),
          pagination: { limit, offset: 0, has_more: true, total_count: 31245 }
        }
      });
    });
    await page.route("**/api/v1/profile/me/vault", async (route) => {
      await route.fulfill({
        json: {
          vault: {
            owner: { id: "user-1", username: "member", display_name: "Member" },
            items: Array.from({ length: 30 }, (_, index) => ({
              id: `row-entry-${index + 1}`,
              owner_user_id: "user-1",
              card: rowCard(`row-vault-${index + 1}`, `Row Vault ${index + 1}`),
              finish: "nonfoil",
              personal_quantity: 2,
              season_floor_quantity: 0,
              total_quantity: 2,
              updated_at: "2026-12-07T12:00:00Z"
            }))
          }
        }
      });
    });

    await page.setViewportSize({ width: 1249, height: 1000 });
    await page.goto("/vault");
    const leftPane = page.locator("#vault-workspace-pane");
    const rightPane = page.locator("#deck-builder-workspace-pane");
    await leftPane.getByRole("button", { name: "Open left Card search", exact: true }).click();
    await leftPane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(leftPane.getByRole("img", { name: "Row Search 1", exact: true })).toBeVisible();
    // The mockup's counts (#788): Card search its range, the Vault its printings and copies.
    await expect(leftPane.locator(".psl-vault-source-range")).toHaveText("1–100 of 31,245");
    await rightPane.getByRole("button", { name: "Open right Vault", exact: true }).click();
    await rightPane.getByRole("button", { name: "Search", exact: true }).click();
    await expect(rightPane.getByRole("img", { name: "Row Vault 1", exact: true })).toBeVisible();
    await expect(rightPane.locator(".psl-vault-source-range")).toHaveText("30 printings · 60 copies");

    // Only the window width changes: the rows follow their panes without a reload, which keeps this long test short.
    for (const width of [1249, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      // Each pane has one results bar (#674): the count, then Sort, Show and the pager.
      const rows = page.locator(".psl-vault-results-bar:visible");
      await expect(rows).toHaveCount(2);
      const layouts = await rows.evaluateAll((elements) =>
        elements.map((row) => {
          type Box = { left: number; right: number; top: number; bottom: number };
          // A squeezed item's content runs past its box, so each box reaches as far as its content does.
          const childBoxes = (selector: string): Box[] =>
            Array.from(row.querySelector(selector)?.children ?? [], (child) => {
              const { left, right, top, bottom } = child.getBoundingClientRect();
              return { left, right: Math.max(right, left + child.scrollWidth), top, bottom };
            });
          const overlaps = (a: Box, b: Box) =>
            a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
          const range = row.querySelector(".psl-vault-source-range");
          const orderBox = row.querySelector(".psl-vault-order-select")?.getBoundingClientRect();
          const panelBox = row.closest(".psl-vault-search-panel")?.getBoundingClientRect();
          const pageButtons = childBoxes(".psl-vault-source-pagination");
          return {
            rowOverflow: row.scrollWidth - row.clientWidth,
            rangeOverflow: range ? range.scrollWidth - range.clientWidth : Number.NaN,
            leftOverPageButtons: childBoxes(".psl-vault-results-count").some((item) =>
              pageButtons.some((button) => overlaps(item, button))
            ),
            orderPastPanel: orderBox && panelBox ? orderBox.right - panelBox.right : Number.NaN
          };
        })
      );
      for (const [index, layout] of layouts.entries()) {
        const label = `${width}px, row ${index + 1}`;
        expect(layout.rowOverflow, `${label}: the row fits its width`).toBeLessThanOrEqual(0);
        expect(layout.rangeOverflow, `${label}: the range shows in full`).toBeLessThanOrEqual(0);
        expect(layout.leftOverPageButtons, `${label}: the count ends before the page buttons`).toBe(false);
        expect(layout.orderPastPanel, `${label}: Sort ends inside the panel`).toBeLessThanOrEqual(0);
      }
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useNavigate } from "react-router-dom";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { MemoryDataRouter } from "../dataRouter";
import { holdAnswers } from "../heldAnswers";
import { knownFailure } from "../knownFailure";
import { AppRoutes } from "../../src/routes/AppRoutes";
import { ToastNotification } from "../../src/components/ToastNotification";

import {
  normalizedAppStyles,
  profileDeckListEnvelope,
  vaultRouteFetch,
  renderVaultRoute,
  renderSeasonVaultRoute,
  jsonResponse,
  requestUrl,
  BASE_LIGHTNING_BOLT_CARD,
  COUNTERSPELL_CARD,
  openPaneModule,
  openSourceFromHome,
  queryPaneHeading,
  workspacePane,
  searchPaneCards,
  addSearchCardToVault,
  addSearchCardToDeck,
  createDeckFromHome,
  openDeckFromHome,
  deckCount,
  resultsCount
} from "./vault-test-support";

describe("Vault navigation and home", () => {
  it("switches mobile vault workspace panes", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const paneSwitcher = screen.getByRole("group", { name: "Workspace panes" });
    // Each pane, and its button, is named for what it shows: an empty one for its home (#682).
    const vaultButton = within(paneSwitcher).getByRole("button", { name: "Left home workspace" });
    const deckButton = within(paneSwitcher).getByRole("button", { name: "Right home workspace" });
    const vaultPane = screen.getByRole("region", { name: "Left home" });
    const deckPane = screen.getByRole("region", { name: "Right home" });

    expect(vaultButton.getAttribute("aria-pressed")).toBe("true");
    expect(deckButton.getAttribute("aria-pressed")).toBe("false");
    expect(vaultPane.className).toContain("psl-vault-mobile-pane-active");
    expect(deckPane.className).not.toContain("psl-vault-mobile-pane-active");

    await user.click(deckButton);

    expect(vaultButton.getAttribute("aria-pressed")).toBe("false");
    expect(deckButton.getAttribute("aria-pressed")).toBe("true");
    expect(vaultPane.className).not.toContain("psl-vault-mobile-pane-active");
    expect(deckPane.className).toContain("psl-vault-mobile-pane-active");

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(vaultButton);
    await user.keyboard("{Enter}");
    expect(vaultButton.getAttribute("aria-pressed")).toBe("true");
    expect(vaultPane.className).toContain("psl-vault-mobile-pane-active");
    expect(normalizedAppStyles).toContain(".psl-vault-mobile-pane-switcher {\n  display: none;");
    expect(normalizedAppStyles).toContain(".psl-vault-mobile-pane-switcher {\n    display: grid;");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-source-pane:not(.psl-vault-mobile-pane-active),\n  .psl-deck-builder-pane:not(.psl-vault-mobile-pane-active) {\n    display: none;"
    );
  });

  it("restores mobile vault scrolling", () => {
    expect(normalizedAppStyles).toContain(
      "@media screen and (max-width: 480px), screen and (max-height: 480px) {\n  html.psl-document-vault {\n    --bulma-body-overflow-y: auto;\n    overflow-y: auto;\n  }\n\n  .psl-app.psl-app-vault,\n  .psl-main.psl-main-vault,\n  .psl-main.psl-main-vault > .container,\n  .psl-main-vault .psl-vault-page {\n    height: auto;\n    overflow: visible;\n  }"
    );
  });

  it("auto-dismisses toast notifications after five seconds", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();

    render(
      <ToastNotification onDismiss={onDismiss} tone="success">
        Saved.
      </ToastNotification>
    );

    expect(screen.getByText("Saved.").closest(".psl-toast-notification")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText("Saved.")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("renders symmetric module homes and starts Vault and Decks empty before local user actions", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(
      within(mainNavigation).getByRole("link", { name: "Home" }).querySelector('img[src="/psl-symbol.png"]')
    ).toBeTruthy();
    expect(within(mainNavigation).getByRole("heading", { name: "Vault / Deck Builder" }).className).toContain(
      "psl-navbar-page-title"
    );
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    // The top bar's links are not in the user menu (#690).
    expect(screen.queryByRole("menuitem", { name: "Vault / Deck Builder" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Profile" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Settings" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(document.documentElement.classList.contains("psl-document-vault")).toBe(true);
    expect(normalizedAppStyles).toContain(
      "html.psl-document-vault {\n  --bulma-body-overflow-y: hidden;\n  overflow-y: hidden;\n}"
    );
    expect(document.querySelector(".psl-app.psl-app-vault")).toBeTruthy();
    expect(document.querySelector("main.psl-main-vault")).toBeTruthy();
    expect(normalizedAppStyles).toContain(
      ".psl-app.psl-app-vault {\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr);\n  height: 100dvh;\n  min-height: 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main.psl-main-vault {\n  height: auto;\n  min-height: 0;\n  padding: 0 1rem 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main-vault .psl-vault-page {\n  height: 100%;\n  min-height: 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main-vault .psl-vault-deck-workspace {\n  height: 100%;\n  min-height: 0;\n}"
    );
    expect(normalizedAppStyles).toContain("width: calc(100vw - 2rem);");
    expect(normalizedAppStyles).toContain("margin-right: calc(50% - 50vw + 1rem);");
    expect(normalizedAppStyles).toContain("margin-left: calc(50% - 50vw + 1rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-deck-workspace {\n  box-sizing: border-box;\n  display: grid;");
    expect(normalizedAppStyles).toContain("height: calc(100dvh - 4.3125rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-deck-workspace {\n    grid-template-columns: 1fr;\n    height: auto;");
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel {\n  position: relative;\n  z-index: 30;");
    expect(normalizedAppStyles).toContain("overflow: visible;");
    expect(normalizedAppStyles).toContain(".psl-vault-module-panel {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-vault-source-panel-header {\n  grid-column: 1 / -1;");
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel .psl-vault-set-filter .psl-filter-dropdown-menu {\n  width: max(100%, 20rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-card-list {\n  grid-template-rows: minmax(0, 1fr);");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-module-panel > .psl-vault-card-list,\n.psl-vault-module-panel > .psl-deck-builder-surface {\n  margin-top: -1px;",
    );
    expect(normalizedAppStyles).toContain(".psl-vault-card-scroll-area {\n  --psl-vault-search-card-gap: 1rem;\n  --psl-vault-search-card-min: 13.5rem;");
    expect(normalizedAppStyles).toContain("align-content: start;");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-card-list > .psl-vault-card-scroll-area,\n.psl-deck-builder-surface > .psl-vault-card-scroll-area {\n  height: 100%;\n  max-height: none;\n  margin-inline: -0.875rem;\n  padding: 0.875rem;\n  overflow-y: auto;",
    );
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel > .psl-vault-source-result-controls {\n  grid-column: 1 / -1;");
    expect(document.querySelector(".psl-vault-page .psl-mana-row")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Search" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Vault" })).toBeNull();
    expect(screen.getByRole("button", { name: /open left card search/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left vault/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left decks/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left decks/i }).querySelector(".lucide-wallet-cards")).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right card search/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open right vault/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open right decks/i }).className).toContain("psl-source-home-card");
    // An empty pane is named for its home, with no "Left pane" / "Right pane" label (#682).
    expect(screen.getByRole("region", { name: "Left home" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Right home" })).toBeTruthy();
    expect(screen.queryByText("Left pane")).toBeNull();
    expect(screen.queryByText("Right pane")).toBeNull();
    expect(normalizedAppStyles).toContain(".psl-source-home-grid {\n  --psl-source-home-columns: 3;");
    expect(normalizedAppStyles).toContain("--psl-source-home-columns: 3;");
    // The mockup's 154px tiles, centered in the pane (#788).
    expect(normalizedAppStyles).toContain("grid-template-columns: repeat(var(--psl-source-home-columns), minmax(0, 1fr));");
    expect(normalizedAppStyles).toContain("align-content: center;");
    expect(normalizedAppStyles).toContain("align-items: center;");
    expect(normalizedAppStyles).toContain("justify-content: center;");
    expect(normalizedAppStyles).toContain("scrollbar-gutter: auto;");
    expect(screen.queryByLabelText("Card search", { selector: "input" })).toBeNull();
    expect(screen.queryByLabelText("Deck search")).toBeNull();

    const searchPanel = await openSourceFromHome(user, "Card Search", "left");
    // The pane takes its module's name and opens on its tab row (#674, #682).
    expect(searchPanel).toBe(workspacePane("left"));
    expect(within(searchPanel).getByRole("tab", { name: "Card search" }).getAttribute("aria-selected")).toBe("true");
    expect(within(searchPanel).getByLabelText("Card search", { selector: "input" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open right card search/i })).toBeNull();
    expect(screen.getByRole("button", { name: /open right vault/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right decks/i })).toBeTruthy();
    expect(within(searchPanel).getByRole("button", { name: "Set" })).toBeTruthy();
    expect(within(searchPanel).getByRole("button", { name: "Colors" })).toBeTruthy();
    expect(within(searchPanel).getByRole("button", { name: "Rarity" })).toBeTruthy();
    expect(within(searchPanel).getByRole("button", { name: "Mana value" })).toBeTruthy();
    expect(within(searchPanel).getByRole("button", { name: "Search" })).toBeTruthy();
    // Clear all comes with the filter chips, only while a filter is on (#674).
    expect(within(searchPanel).queryByRole("button", { name: "Clear all" })).toBeNull();
    expect(screen.getByLabelText("Cards per page")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Vault source pages" })).toBeTruthy();
    expect(screen.getByLabelText("Order source cards")).toBeTruthy();
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(searchPanel).queryByText("Results", { selector: ".psl-vault-result-heading" })).toBeNull();
    // The tabs replace the pane's home button and the module heading.
    expect(within(searchPanel).queryByRole("button", { name: "Left home" })).toBeNull();
    expect(queryPaneHeading(searchPanel, "Card Search")).toBeNull();
    const tabs = within(searchPanel).getByRole("tablist", { name: "Modules" });
    expect(tabs.closest(".psl-vault-search-panel")).toBeTruthy();
    expect(tabs.closest(".psl-vault-card-scroll-area")).toBeNull();
    expect(within(searchPanel).queryByRole("heading", { name: "Search" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Deck 1" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New deck" })).toBeNull();

    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    expect(vaultPanel).toBe(workspacePane("right"));
    expect(vaultPanel.querySelector(".psl-vault-search-panel")?.className).toContain("psl-deck-search-panel");
    expect(searchPanel.getAttribute("aria-label")).toBe("Card search");
    // The Vault lists on open, with no search, so an empty one says so straight away.
    expect(await within(vaultPanel).findByText("Your Vault is empty.")).toBeTruthy();

    // The other pane's module stays in the tab row, dimmed (#674).
    const dimmedSearchTab = within(vaultPanel).getByRole("tab", { name: "Card search" }) as HTMLButtonElement;
    expect(dimmedSearchTab.disabled).toBe(true);
    expect(dimmedSearchTab.className).toContain("is-dimmed");
    await user.click(within(vaultPanel).getByRole("tab", { name: "Decks" }));
    expect(vaultPanel.getAttribute("aria-label")).toBe("Decks");
    expect(searchPanel.getAttribute("aria-label")).toBe("Card search");
    expect(screen.queryByRole("button", { name: /open left decks/i })).toBeNull();
    expect(screen.getByRole("button", { name: "New deck" }).className).toContain("psl-deck-home-create-card");
    expect(screen.queryByText("Deck 1", { selector: ".psl-deck-box-card-name" })).toBeNull();
    expect(screen.queryByLabelText("Deck search")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Deck pages" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Deck 1" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Profile sections" })).toBeNull();
    expect(normalizedAppStyles).toContain(
      ".psl-vault-module-panel > .psl-vault-card-list,\n.psl-vault-module-panel > .psl-deck-builder-surface {\n  margin-top: -1px;",
    );
    expect(normalizedAppStyles).toContain(".psl-deck-builder-title-block {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-deck-box-card {");
    expect(normalizedAppStyles).toContain(
      ".psl-deck-home-grid {\n  --psl-deck-home-card-min: 9.25rem;\n\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--psl-deck-home-card-min)), var(--psl-deck-home-card-min)));\n  gap: 1rem;\n  align-content: start;\n  align-items: start;\n  justify-content: center;"
    );
    expect(normalizedAppStyles).toContain(".psl-deck-home-card-actions {\n  display: flex;");
    expect(normalizedAppStyles).toContain(".psl-toast-notification {\n  position: fixed;");
    expect(normalizedAppStyles).toContain("top: 1rem;\n  right: 1rem;");
  });

  it("uses unique search field and source region ids when Search and Vault are open together", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    await openSourceFromHome(user, "Card Search", "left");
    await openSourceFromHome(user, "Vault", "right");

    const cardSearchFields = screen.getAllByLabelText("Card search", { selector: "input" }) as HTMLInputElement[];
    expect(cardSearchFields).toHaveLength(2);
    expect(new Set(cardSearchFields.map((input) => input.id)).size).toBe(cardSearchFields.length);

    const sourceRegions = [
      screen.getByRole("region", { name: "Card search" }),
      screen.getByRole("region", { name: "Vault" })
    ];
    expect(new Set(sourceRegions.map((region) => region.id)).size).toBe(sourceRegions.length);
  });

  it("opens Decks on the left pane and removes the right-side deck chooser", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const leftDeckPanel = await createDeckFromHome(user, "Left Deck", "left");
    expect(leftDeckPanel.closest(".psl-vault-source-content")).toBeTruthy();
    expect(within(leftDeckPanel).getByText("Empty deck")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open right decks/i })).toBeNull();
    expect(screen.getByRole("button", { name: /open right card search/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right vault/i })).toBeTruthy();
  });

  it("keeps deck count neutral while deck list loads", async () => {
    const fallbackFetch = vaultRouteFetch();
    const pendingDeckList = new Promise<Response>(() => {});
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return pendingDeckList;
      }
      return fallbackFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    await screen.findByText("Loading decks.");

    expect(screen.queryByText(resultsCount("0 decks"))).toBeNull();
  });

  it("renders season deck home with deck-box cards and count", async () => {
    const fallbackFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1")) {
        return jsonResponse({
          decks: [
            {
              id: "season-deck-1",
              season_id: "season-1",
              owner_user_id: "user-1",
              name: "Season Deck",
              minimum_legal_card_count: 40,
              max_copies_per_card: 4,
              card_count: 12,
              position: 0,
              representative_card: null,
              color_identity: ["R"],
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        });
      }
      return fallbackFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");

    expect(screen.getByText(resultsCount("1 deck"))).toBeTruthy();
    const deckName = screen.getByText("Season Deck", { selector: ".psl-deck-box-card-name" });
    expect(deckName.closest(".psl-deck-box-card")?.className).toContain("psl-deck-box-card-season");
    expect(screen.getByText("12 / 40 cards")).toBeTruthy();
  });

  it("keeps deck copy and delete on each deck box, and in the open deck's ⋯ menu (#674)", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const deckPanel = await createDeckFromHome(user, "Deck 1");
    // ‹ Decks goes back to the library (#674).
    const deckHomeButton = screen.getByRole("button", { name: "Back to Decks" });
    expect(deckHomeButton.textContent).toBe("Decks");
    expect(deckHomeButton.querySelector(".lucide-chevron-left")).toBeTruthy();
    expect(deckHomeButton.querySelector(".lucide-home")).toBeNull();
    const deckMenu = deckPanel.querySelector(".psl-active-deck-menu") as HTMLElement;
    expect(within(deckMenu).getByRole("button", { name: "Copy deck" })).toBeTruthy();
    expect(within(deckMenu).getByRole("button", { name: "Delete deck" }).className).toContain("is-danger");
    expect(within(deckPanel).queryByRole("button", { name: "Move Earlier" })).toBeNull();
    expect(within(deckPanel).queryByRole("button", { name: "Move Later" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    expect(screen.getByText(resultsCount("1 deck"))).toBeTruthy();
    expect(screen.getByText("Deck 1", { selector: ".psl-deck-box-card-name" })).toBeTruthy();
    const deckOneCard = screen.getByText("Deck 1", { selector: ".psl-deck-box-card-name" }).closest(".psl-deck-home-card");
    expect(deckOneCard).toBeTruthy();
    expect(within(deckOneCard as HTMLElement).getByRole("button", { name: "Copy Deck 1" })).toBeTruthy();
    expect(within(deckOneCard as HTMLElement).getByRole("button", { name: "Delete Deck 1" })).toBeTruthy();

    await user.click(within(deckOneCard as HTMLElement).getByRole("button", { name: "Copy Deck 1" }));
    const copyDialog = await findStepDialog("Copy Deck");
    expect(within(copyDialog).getByText("Copy Deck 1 into a new deck?")).toBeTruthy();
    await user.click(within(copyDialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/copy"))).toBe(false);
    await user.click(within(deckOneCard as HTMLElement).getByRole("button", { name: "Copy Deck 1" }));
    await confirmStep(user, "Copy Deck");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1/copy",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("Deck copied.").closest(".psl-toast-notification")).toBeTruthy();
    expect(screen.getByText("Deck 1 Copy", { selector: ".psl-deck-box-card-name" })).toBeTruthy();

    const deckOneCardAfterCopy = screen.getByText("Deck 1", { selector: ".psl-deck-box-card-name" }).closest(".psl-deck-home-card");
    expect(deckOneCardAfterCopy).toBeTruthy();
    await user.click(within(deckOneCardAfterCopy as HTMLElement).getByRole("button", { name: "Delete Deck 1" }));
    const deleteDeckDialog = screen.getByRole("dialog", { name: "Delete Deck 1" });
    expect(
      within(deleteDeckDialog).getByText(
        "Delete Deck 1? This removes the full deck and its current draft cards. This can't be undone in the app."
      )
    ).toBeTruthy();
    expect(within(deleteDeckDialog).getByRole("button", { name: "Delete deck" }).className).toContain("is-danger");
    await user.click(within(deleteDeckDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Deck 1" })).toBeNull();
    expect(screen.getByText("Deck 1", { selector: ".psl-deck-box-card-name" })).toBeTruthy();

    await user.click(within(deckOneCardAfterCopy as HTMLElement).getByRole("button", { name: "Delete Deck 1" }));
    const confirmedDeleteDeckDialog = screen.getByRole("dialog", { name: "Delete Deck 1" });
    await user.click(within(confirmedDeleteDeckDialog).getByRole("button", { name: "Delete deck" }));
    expect(await screen.findByText("Deck deleted.")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("Deck 1", { selector: ".psl-deck-box-card-name" })).toBeNull();
    });
    expect(screen.getByText("Deck 1 Copy", { selector: ".psl-deck-box-card-name" })).toBeTruthy();
  });

  it("defaults profile deck size to 40", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));

    const deckSizeSelect = screen.getByLabelText("Deck size") as HTMLSelectElement;
    expect(deckSizeSelect.value).toBe("40");
    // Collection (#283) is the create dialog's own option; the import wizard keeps the three deck sizes.
    expect([...deckSizeSelect.options].map((option) => option.value)).toEqual(["40", "60", "100", "collection"]);

    await user.type(screen.getByLabelText("Deck name"), "Forty Deck");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks",
        expect.objectContaining({
          body: JSON.stringify({ minimum_legal_card_count: 40, name: "Forty Deck" }),
          method: "POST"
        })
      );
    });
  });

  it("confirms a new deck over its name and size, keeps them on Cancel, and warns before leaving them unsaved", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const leaveWarns = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // The browser's Back button, from the Vault to the Profile page before it.
    let goBack = () => undefined as void;
    function BackButton() {
      const navigate = useNavigate();
      goBack = () => void navigate(-1);
      return null;
    }
    render(
      <MemoryDataRouter initialEntries={["/profile", "/vault"]}>
        <BackButton />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    expect(leaveWarns()).toBe(false);
    await user.type(screen.getByLabelText("Deck name"), "Sixty Deck");
    await user.selectOptions(screen.getByLabelText("Deck size"), "60");

    // A typed new deck warns on Back, over its still-open form; Stay keeps the name and size (#361).
    expect(leaveWarns()).toBe(true);
    act(() => goBack());
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to the new deck. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Deck name") as HTMLInputElement).value).toBe("Sixty Deck");
    expect((screen.getByLabelText("Deck size") as HTMLSelectElement).value).toBe("60");

    // The confirm step opens over the name and size, and its Cancel keeps them (#361).
    await user.click(screen.getByRole("button", { name: "Save" }));
    const createStep = await findStepDialog("Create deck");
    expect(within(createStep).getByText("Create deck Sixty Deck?")).toBeTruthy();
    await user.click(within(createStep).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Deck name") as HTMLInputElement).value).toBe("Sixty Deck");
    expect((screen.getByLabelText("Deck size") as HTMLSelectElement).value).toBe("60");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    // Back again, then Leave without saving, goes back to the Profile page.
    act(() => goBack());
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Workspace panes" })).toBeNull());
    expect(screen.queryByLabelText("Deck name")).toBeNull();
    expect(leaveWarns()).toBe(false);
  });

  it("drops a typed new deck with the form's own Cancel, and leaving no longer asks", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    await user.type(screen.getByLabelText("Deck name"), "Sixty Deck");
    await user.click(within(screen.getByRole("dialog", { name: "Create Deck" })).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("group", { name: "Workspace panes" })).toBeNull());
  });

  it("renders Vault result tiles and creates decks from the deck home", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    // The pane switches modules by its tabs (#674).
    expect(within(searchPanel).getByRole("tab", { name: "Card search" }).getAttribute("aria-selected")).toBe("true");
    await user.click(within(searchPanel).getByRole("tab", { name: "Vault" }));
    expect(searchPanel.getAttribute("aria-label")).toBe("Vault");
    expect(within(searchPanel).getByRole("tab", { name: "Vault" }).getAttribute("aria-selected")).toBe("true");

    await user.click(within(searchPanel).getByRole("tab", { name: "Card search" }));
    expect(searchPanel.getAttribute("aria-label")).toBe("Card search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    const counterspellImage = await within(searchPanel).findByRole("img", { name: COUNTERSPELL_CARD.name });
    expect(counterspellImage.getAttribute("src")).toContain("counterspell");
    await user.click(
      within(searchPanel).getByRole("button", {
        name: `View details for ${COUNTERSPELL_CARD.name}`
      })
    );
    const searchDialog = screen.getByRole("dialog", { name: `${COUNTERSPELL_CARD.name} details` });
    expect(searchDialog).toBeTruthy();
    await user.click(within(searchDialog).getByRole("button", { name: "Close card details" }));

    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    const lightningCard = within(vaultPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(lightningCard.className).toContain("psl-vault-search-card-tile");
    expect(within(lightningCard).getByRole("img", { name: "Lightning Bolt" }).getAttribute("src")).toContain(
      BASE_LIGHTNING_BOLT_CARD.imageSrcIncludes ?? ""
    );
    const lightningButton = within(lightningCard).getByRole("button", {
      name: "View details for Lightning Bolt"
    });
    expect(lightningButton.className).toContain("psl-vault-search-card-button");
    await user.click(lightningButton);
    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(dialog).getByText("Magic 2010 (M10) #146")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));

    await user.click(within(vaultPanel).getByRole("tab", { name: "Decks" }));
    const deckOnePanel = await createDeckFromHome(user, "Deck 1");
    const deckPane = workspacePane("right");
    expect(deckOnePanel.querySelector(".psl-vault-search-panel")?.className).toContain("psl-deck-search-panel");
    // Clear all deck filters shows with the filter chips, only while a deck filter is on (#674).
    expect(screen.queryByRole("button", { name: "Clear all deck filters" })).toBeNull();
    expect(deckPane.getAttribute("aria-label")).toBe("Decks");
    expect(within(deckOnePanel).getByRole("tab", { name: "Decks" }).getAttribute("aria-selected")).toBe("true");
    expect(within(deckOnePanel).queryByText("Deck", { selector: ".psl-deck-builder-heading-label" })).toBeNull();
    expect(within(deckOnePanel).getByRole("heading", { name: "Deck 1" })).toBeTruthy();
    expect(within(within(deckOnePanel).getByRole("list", { name: "Deck status" })).getByText(deckCount("0 of 60 cards"))).toBeTruthy();
    // The deck's bar counts cards and copies (#788).
    expect(within(deckOnePanel).getByText(resultsCount("0 cards · 0 copies"))).toBeTruthy();
    expect(
      within(deckOnePanel).getByRole("button", { name: "Back to Decks" }).closest(".psl-vault-context-row")
    ).toBeTruthy();
    expect(within(deckOnePanel).getByRole("navigation", { name: "Deck pages" }).closest(".psl-vault-results-bar")).toBeTruthy();
    await addSearchCardToDeck(user, searchPanel, deckOnePanel, COUNTERSPELL_CARD);
    expect(within(deckOnePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    expect(within(deckOnePanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(deckOnePanel).getByText(resultsCount("1 card · 1 copy"))).toBeTruthy();
    await user.click(within(deckOnePanel).getByRole("button", { name: `View details for ${COUNTERSPELL_CARD.name}` }));
    const deckDialog = screen.getByRole("dialog", { name: "Counterspell details" });
    expect(deckDialog).toBeTruthy();
    await user.click(within(deckDialog).getByRole("button", { name: "Close card details" }));

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const deckTwoPanel = await createDeckFromHome(user, "Deck 2");
    await addSearchCardToDeck(user, searchPanel, deckTwoPanel, COUNTERSPELL_CARD);
    expect(within(deckTwoPanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    expect(screen.getByRole("button", { name: "New deck" }).querySelector(".lucide-plus")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    expect(screen.getByRole("dialog", { name: "Create Deck" })).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Deck size")).toBeTruthy();
    await user.type(screen.getByLabelText("Deck name"), "League Practice");
    await user.selectOptions(screen.getByLabelText("Deck size"), "40");
    await user.click(saveButton);
    await confirmStep(user, "Create deck");
    const createdDeckPanel = screen.getByRole("region", { name: "League Practice" });
    expect(createdDeckPanel.textContent).toContain("League Practice");
    expect(createdDeckPanel.textContent).toContain("0 cards");
    expect(screen.getByText("Empty deck")).toBeTruthy();
  }, 20000);

  // #951: a Create deck whose answer is lost still made the deck, so the retry must find it, not make a second one.
  // #972: the retry makes a second deck of that name.
  it("finds the deck a first Create deck made when its answer was lost (#972: the retry makes a second deck)", async () => {
    const server = vaultRouteFetch();
    // What the server holds: each create that reached it, listed back.
    const made: unknown[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const isDeckList = requestUrl(input).pathname.endsWith("/profile/me/decks");
      if (isDeckList && init?.method === "POST") {
        const answer = await server(input, init);
        made.push(((await answer.clone().json()) as { deck: unknown }).deck);
        return answer;
      }
      return isDeckList && (init?.method ?? "GET") === "GET"
        ? jsonResponse(profileDeckListEnvelope(made))
        : server(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    // Only the first create is held: the retry reaches the server and its answer lands.
    const lost = holdAnswers((url, init) => url.endsWith("/profile/me/decks") && init?.method === "POST" && lost.length === 0);

    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    await user.type(screen.getByLabelText("Deck name"), "Week Two Aggro");
    await user.selectOptions(screen.getByLabelText("Deck size"), "60");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");
    await waitFor(() => expect(lost).toHaveLength(1));
    await lost[0].lose();
    expect(made).toHaveLength(1);
    expect(await within(await findStepDialog("Create deck")).findByRole("alert")).toBeTruthy();

    await confirmStep(user, "Create deck");
    expect(await screen.findByRole("region", { name: "Week Two Aggro" })).toBeTruthy();
    await knownFailure(
      "#972",
      () => {
        if (made.length === 2) {
          throw new Error("#972: the retry made a second deck");
        }
        expect(made.length, "deck creations").toBe(1);
      },
      /#972: the retry made a second deck/
    );
  });
});

describe("Leaving the Vault with unsaved changes (#361)", () => {
  it("asks before a navbar link drops an unsaved Vault: Stay keeps the edits, Leave without saving goes", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);

    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to your Vault. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("button", { name: "Save Vault" })).toHaveProperty("disabled", false);

    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Workspace panes" })).toBeNull());
  });

  it("asks for a deck with unsaved changes that is not the open deck, and not after it is discarded", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));

    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to Deck 1. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));

    await openDeckFromHome(user, "Deck 1");
    await user.click(screen.getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(await screen.findByText("Deck changes discarded.")).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("group", { name: "Workspace panes" })).toBeNull());
  });
});

// jsdom lays nothing out, so these read the app.css rules; e2e/vault.spec.ts measures the row in a browser.
describe("Card list controls row (#525)", () => {
  const row = ".psl-vault-source-result-controls";
  const rowWithTotals = `${row}:has(.psl-vault-source-total)`;
  // Vault, Card Search, Season Pool and deck modules; the Weekly Add picker; the match deck and player pool pop-ups.
  const rowContainers = [".psl-vault-module-panel", ".psl-weekly-add-cards", ".psl-season-player-pool-body"];
  const styles = normalizedAppStyles.replace(/\/\*[\s\S]*?\*\//g, "");

  // The declarations of every rule, @container blocks included, whose selector list names the selector.
  function declarationsFor(selector: string): string[] {
    return [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selectors]) => (selectors ?? "").split(",").some((candidate) => candidate.trim() === selector))
      .map(([, , declarations]) => declarations ?? "");
  }

  // The widest container, in rem, below which an @container rule stacks the row and centres its groups.
  function stackingWidth(selector: string): number {
    const widths = [...styles.matchAll(/^@container \(max-width: ([\d.]+)rem\) \{\n([\s\S]*?)\n\}$/gm)]
      .filter(([, , block]) =>
        (block ?? "").includes(`  ${selector} {\n    grid-template-columns: minmax(0, 1fr);`) &&
        (block ?? "").includes(`  ${selector} > * {\n    flex-wrap: wrap;\n    justify-content: center;`)
      )
      .map(([, width]) => Number(width));
    return Math.max(0, ...widths);
  }

  it("makes every place that holds the row an inline-size container, so it follows its pane, not the window", async () => {
    for (const container of rowContainers) {
      expect(
        declarationsFor(container).some((declarations) => declarations.includes("container-type: inline-size;")),
        container
      ).toBe(true);
    }

    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");

    // In the panes the row is the results bar (#674); it follows its module panel, as the row did.
    for (const panel of [searchPanel, deckPanel]) {
      const modulePanel = panel.matches(".psl-vault-module-panel") ? panel : panel.querySelector(".psl-vault-module-panel");
      const controls = panel.querySelector(".psl-vault-results-bar");
      expect(controls?.closest(rowContainers.join(", "))).toBe(modulePanel);
    }
  });

  it("stacks the row in a narrow pane, rows with totals in a wider one, and keeps one line from running groups together", () => {
    const plainWidth = stackingWidth(row);
    expect(plainWidth).toBeGreaterThan(0);
    expect(stackingWidth(rowWithTotals)).toBeGreaterThan(plainWidth);

    // On one line, a group wider than its half keeps its width; the left group wraps inside it.
    expect(declarationsFor(row).join("")).toContain(
      "grid-template-columns: minmax(min-content, 1fr) auto minmax(min-content, 1fr);"
    );
    expect(declarationsFor(".psl-vault-source-control-left").join("")).toContain("flex-wrap: wrap;");
  });
});

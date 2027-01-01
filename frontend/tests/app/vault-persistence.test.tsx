import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useNavigate } from "react-router-dom";
import { MemoryDataRouter } from "../dataRouter";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { holdAnswers } from "../heldAnswers";
import { knownFailure } from "../knownFailure";

import {
  SearchCardFixture,
  BASE_SEARCH_CARDS,
  jsonResponse,
  verifiedUserResponse,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  profileVaultEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileDeckDetailEnvelope,
  vaultRouteFetch,
  requestUrl,
  setSearchResponse,
  cardSearchResponse,
  renderVaultRoute,
  renderSeasonVaultRoute,
  BASE_LIGHTNING_BOLT_CARD,
  createDeckFromHome,
  openDeckFromHome,
  openPaneModule,
  openSourceFromHome,
  addSearchCardToVault,
  addSearchCardToDeck,
  dragSelectedTileToTarget,
  holdSave,
  normalizedAppStyles,
  ownershipCheckBody,
  ownershipCheckDraft,
  ownershipCheckGroup,
  paneContent,
  submitPaneSearch,
  searchPaneCards,
  findNamedCardTile,
  type TestCardTarget,
  paneShowing,
  workspacePane,
  deckCount,
  resultsCount,
  SAVE_WEEKLY_ADD,
  weeklyAddStat,
  importPrinting,
  previewRow,
  weeklyAddPreviewEnvelope
} from "./vault-test-support";
import { loadSignInProfile, type ProfileDetail } from "../../src/api/profile";
import { AppRoutes } from "../../src/routes/AppRoutes";
import { switchTimeZone } from "../timeZone";

describe("Vault and season persistence", () => {
  it("loads the saved profile vault and saves each change against the version it last saw", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          profileVaultEnvelope({ personalQuantity: 3, seasonFloorQuantity: 1, version: "vault-v2" })
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();

    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    const saveVaultButton = screen.getByRole("button", { name: "Save Vault" });
    await user.click(saveVaultButton);

    // Save Vault asks first and sends nothing until confirmed; Cancel keeps the unsaved card (#361).
    const saveDialog = await findStepDialog("Save Vault");
    expect(within(saveDialog).getByText("Save your Vault? 1 card added.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    await user.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    expect((saveVaultButton as HTMLButtonElement).disabled).toBe(false);

    await user.click(saveVaultButton);
    await confirmStep(user, "Save Vault");
    expect((await screen.findByRole("status")).textContent).toBe("Vault saved.");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                finish: "nonfoil",
                personal_quantity: 3
              }
            ],
            vault_version: "vault-v1"
          }),
          method: "PUT"
        })
      );
    });

    // The next save is made against the version the first save returned.
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                finish: "nonfoil",
                personal_quantity: 4
              }
            ],
            vault_version: "vault-v2"
          }),
          method: "PUT"
        })
      );
    });
  });

  it("keeps the Save Vault dialog open with the error and no success message when the save fails", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse({ error: { code: "server_error", message: "The Vault could not be saved." } }, { status: 500 });
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    const dialog = await findStepDialog("Save Vault");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("The request could not be completed.");
    expect(screen.queryByRole("status")).toBeNull();
  });

  // A save from a Vault that never loaded would set every copy it doesn't list to 0 (#627).
  it("takes no card and keeps Save Vault off after the Vault fails to load", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(profileVaultEnvelope({ items: [] }));
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse({ error: { code: "server_error", message: "The Vault could not be loaded." } }, { status: 500 });
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    expect(await within(vaultPanel).findByText("The request could not be completed. Please try again.")).toBeTruthy();

    const tile = await selectSearchCard(user, searchPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(tile, vaultPanel);
    expectNoCardInVaultPane(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    expectNoCardInVaultPane(vaultPanel, BASE_LIGHTNING_BOLT_CARD);

    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("takes cards and turns Save Vault on only once the Vault's first load answers", async () => {
    let answerVaultLoad: (response: Response) => void = () => undefined;
    const heldVaultLoad = new Promise<Response>((resolve) => {
      answerVaultLoad = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return heldVaultLoad;
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    expect(await within(vaultPanel).findByText("Loading Vault.")).toBeTruthy();
    const saveVaultButton = within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement;

    const tile = await selectSearchCard(user, searchPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(tile, vaultPanel);
    expectNoCardInVaultPane(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    expectNoCardInVaultPane(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(saveVaultButton.disabled).toBe(true);

    await act(async () => {
      answerVaultLoad(jsonResponse(profileVaultEnvelope({ items: [] })));
    });
    expect(await within(vaultPanel).findByText("Your Vault is empty.")).toBeTruthy();
    expect(saveVaultButton.disabled).toBe(true);

    // The card still selected in Card Search goes in now.
    dragSelectedTileToTarget(await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD), vaultPanel);
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(saveVaultButton.disabled).toBe(false);
  });

  it("points an empty profile Vault to Import (#701)", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    expect(await within(vaultPanel).findByText("Your Vault is empty.")).toBeTruthy();

    await user.click(within(vaultPanel).getByRole("button", { name: "Import cards" }));

    expect(screen.getByRole("dialog", { name: "Import cards" })).toBeTruthy();
  });

  it("bulk deletes selected profile Vault cards and keeps season floor copies", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 0, seasonFloorQuantity: 1 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 1 },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    expect(within(vaultPanel).queryByRole("button", { name: "Discard Vault" })).toBeNull();
    // Delete selected sits in the selection bar, which shows only while cards are selected (#674).
    expect(within(vaultPanel).queryByRole("button", { name: "Bulk delete selected Vault cards" })).toBeNull();
    const lightningTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    const serraTile = within(vaultPanel).getByRole("article", { name: "Serra Angel" });
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));

    const bulkDeleteButton = within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" });
    expect((bulkDeleteButton as HTMLButtonElement).disabled).toBe(false);
    expect(bulkDeleteButton.closest(".psl-vault-selection-bar")).toBeTruthy();
    await user.click(bulkDeleteButton);

    // Bulk Delete asks first; Cancel changes nothing (#361).
    const deleteDialog = await findStepDialog("Delete 2 cards");
    expect(within(deleteDialog).getByText("Delete 2 selected cards from your Vault?")).toBeTruthy();
    expect(within(deleteDialog).getByRole("button", { name: "Delete 2 cards" }).className).toContain("is-danger");
    await user.click(within(deleteDialog).getByRole("button", { name: "Cancel" }));
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    await user.click(bulkDeleteButton);
    await confirmStep(user, "Delete 2 cards");

    await waitFor(() => {
      expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    expect(within(vaultPanel).getByRole("status").textContent).toBe(
      "1 nonfoil copy is held by a season pool and was not removed."
    );
    // The message counts only the copies removed: 2 Lightning Bolt and 1 Serra Angel, not the held copy.
    expect(screen.getByText("3 cards removed. Save Vault to keep this.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                finish: "nonfoil",
                personal_quantity: 0
              }
            ],
            vault_version: "vault-v1"
          }),
          method: "PUT"
        })
      );
    });
  });

  it("names the seasons that still hold copies when Delete cannot remove them", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              {
                card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
                personalQuantity: 0,
                seasonFloorQuantity: 3,
                seasonHolds: [
                  { quantity: 2, seasonId: "season-alpha", seasonName: "Season Alpha" },
                  { quantity: 1, seasonId: "season-beta", seasonName: "Season Beta" }
                ]
              },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    const serraTile = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    expect(within(await findStepDialog("Delete card")).getByText("Remove Serra Angel from your Vault?")).toBeTruthy();
    await confirmStep(user, "Delete card");

    await waitFor(() => {
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    expect(within(vaultPanel).queryByRole("status")).toBeNull();

    const lightningTile = within(vaultPanel).getByRole("article", { name: "Lightning Bolt" });
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    await confirmStep(user, "Delete card");

    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).getByRole("status").textContent).toBe(
      "3 nonfoil copies are held by Season Alpha and Season Beta and were not removed."
    );
  });

  it("reloads the Vault and says so when it changed after this page loaded it", async () => {
    const heldByAlpha = [{ quantity: 2, seasonId: "season-alpha", seasonName: "Season Alpha" }];
    let vaultLoads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          {
            error: {
              code: "profile_vault_stale",
              message: "Your Vault changed since this page loaded it. Reload it and make your change again."
            }
          },
          { status: 409 }
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        vaultLoads += 1;
        // Season Alpha ended after the first load, so its 2 copies became the player's own.
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              vaultLoads === 1
                ? {
                    card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
                    personalQuantity: 0,
                    seasonFloorQuantity: 2,
                    seasonHolds: heldByAlpha
                  }
                : { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 0 },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ],
            version: vaultLoads === 1 ? "vault-before-season-end" : "vault-after-season-end"
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    const serraTile = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    await confirmStep(user, "Delete card");
    await waitFor(() => {
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    await waitFor(() => {
      expect(within(vaultPanel).getByRole("status").textContent).toBe(
        "Your Vault changed since this page loaded it. It has been reloaded; please make your change again."
      );
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/vault",
      expect.objectContaining({
        body: JSON.stringify({
          items: [
            {
              card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
              finish: "nonfoil",
              personal_quantity: 0
            }
          ],
          vault_version: "vault-before-season-end"
        }),
        method: "PUT"
      })
    );
    // The reloaded Vault replaces the draft: the refused delete is gone, nothing is left to save.
    expect(vaultLoads).toBe(2);
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).queryByRole("button", { name: "Discard Vault" })).toBeNull();
  });

  it("keeps Save Vault's step open with the error and the edits when a stale Vault cannot be reloaded", async () => {
    let vaultLoads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          { error: { code: "profile_vault_stale", message: "Your Vault changed since this page loaded it." } },
          { status: 409 }
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        vaultLoads += 1;
        // The reload after the refused save fails.
        return vaultLoads === 1
          ? jsonResponse(
              profileVaultEnvelope({
                items: [{ card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }],
                version: "vault-1"
              })
            )
          : new Response("Server error", { status: 500 });
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    const serraTile = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    await confirmStep(user, "Delete card");
    await waitFor(() => {
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    // Nothing was saved or reloaded: the step stays open and says so, and the delete is still there to save (#361).
    const step = await findStepDialog("Save Vault");
    expect((await within(step).findByRole("alert")).textContent).toBe(
      "Your Vault changed since this page loaded it, and we could not reload it. Try again."
    );
    expect(vaultLoads).toBe(2);
    await user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows Loading Vault. while the Vault loads, then lists its cards without a search", async () => {
    const heldVault: { release?: (response: Response) => void } = {};
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault")
        ? new Promise<Response>((resolve) => {
            heldVault.release = resolve;
          })
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");

    expect(within(vaultPanel).getByText("Loading Vault.")).toBeTruthy();
    await waitFor(() => expect(heldVault.release).toBeDefined());
    await act(async () => heldVault.release?.(jsonResponse(profileVaultEnvelope())));

    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
  });

  it("narrows the listed Vault only on Search, and an emptied search lists every card again", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault")
        ? jsonResponse(
            profileVaultEnvelope({
              items: [
                { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 1, seasonFloorQuantity: 0 },
                { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
              ]
            })
          )
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const searchInput = within(paneContent(vaultPanel)).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement;
    // Clear all (today's Reset) shows with the filter chips, only while a filter is on (#674).
    const clearAll = () => within(vaultPanel).queryByRole("button", { name: "Clear all" }) as HTMLButtonElement | null;

    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    // Nothing to clear yet: the opening list is the unfiltered one.
    expect(clearAll()).toBeNull();

    await user.type(searchInput, "Serra");
    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    await submitPaneSearch(user, vaultPanel);
    expect(within(vaultPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    // A search is no filter chip, so Clear all waits for one (#788); an emptied search lists every card again.
    expect(clearAll()).toBeNull();

    await searchPaneCards(user, vaultPanel);
    expect(searchInput.value).toBe("");
    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(clearAll()).toBeNull();
  });

  it("loads saved profile decks and explicitly saves deck changes", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(profileDeckListEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
        return jsonResponse(profileDeckEnvelope(), { status: 201 });
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(profileDeckDetailEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1/cards") && init?.method === "PUT") {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: BASE_LIGHTNING_BOLT_CARD.imageSrcIncludes ?? "lightning-bolt-m10-146",
                collectorNumber: PROFILE_VAULT_LIGHTNING_BOLT_CARD.collectorNumber,
                manaCost: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaCost,
                manaValue: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaValue,
                name: PROFILE_VAULT_LIGHTNING_BOLT_CARD.name,
                rarity: PROFILE_VAULT_LIGHTNING_BOLT_CARD.rarity,
                selectedCardId: "selected-1",
                setCode: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setCode,
                setName: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setName,
                typeLine: PROFILE_VAULT_LIGHTNING_BOLT_CARD.typeLine
              }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    // Create deck asks after the name dialog, then names the new deck (#361).
    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    await user.type(screen.getByLabelText("Deck name"), "Deck 1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const createDialog = await findStepDialog("Create deck");
    expect(within(createDialog).getByText("Create deck Deck 1?")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await user.click(within(createDialog).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Deck name") as HTMLInputElement).value).toBe("Deck 1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");
    expect(await screen.findByText("Deck Deck 1 created.")).toBeTruthy();
    const deckPanel = screen.getByRole("region", { name: "Deck 1" });
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(screen.getByRole("button", { name: "Save Deck" }));
    const saveDialog = await findStepDialog("Save Deck");
    expect(within(saveDialog).getByText("Save Deck 1? 1 card added.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    await user.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    expect(await screen.findByText("Deck saved.")).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1/cards",
        expect.objectContaining({
          body: JSON.stringify({
            cards: [{ card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id }],
            version: "profile-version-0"
          }),
          method: "PUT"
        })
      );
    });
  });

  it("hides ownership and minimum-size notification banners in the active deck workspace", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[2];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(
          profileDeckListEnvelope([
            {
              id: "deck-1",
              name: "Deck 1",
              minimum_legal_card_count: 40,
              card_count: 1,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ])
        );
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: savedDeckCard?.id ?? "serra-angel-dmu-32",
                collectorNumber: savedDeckCard?.collector_number ?? "32",
                manaCost: savedDeckCard?.mana_cost ?? "{3}{W}{W}",
                manaValue: savedDeckCard?.cmc ?? "5",
                name: savedDeckCard?.name ?? "Serra Angel",
                rarity: savedDeckCard?.rarity ?? "uncommon",
                selectedCardId: "selected-serra-1",
                setCode: savedDeckCard?.set.code ?? "dmu",
                setName: savedDeckCard?.set.name ?? "Dominaria United",
                typeLine: savedDeckCard?.type_line ?? "Creature - Angel"
              }
            ],
            minimumLegalCardCount: 40
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(within(deckPanel).getByText(resultsCount("1 card · 1 copy"))).toBeTruthy();
    expect(screen.queryByText("Ownership warnings match your last saved Vault state.")).toBeNull();
    expect(screen.queryByText("39 more cards needed to reach 40.")).toBeNull();
  });

  it("defaults Weekly Add to the newest open week and names every open week", async () => {
    // The season starts 2026-06-02, so the date alone points at stored week 2.
    vi.useFakeTimers({ now: new Date("2026-06-09T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    // The round 1 result opened Week 1 (stored week 2) and, with a round 2 bye, Week 2 (stored week 3).
    // Both stay open until the round 3 match starts, agreed for 7:30 PM on Jun 22 (#527); Pre-Week 1
    // locked when round 1 ended.
    const openWeeks = [2, 3].map((openWeek) => ({
      week_number: openWeek,
      closes_at: "2026-06-22T23:30:00Z",
      closes_with: "agreed_time",
      eligible: true,
      submitted_cards: 0
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse();
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const isSave = init?.method === "PUT";
        const week = isSave
          ? (JSON.parse(String(init.body)) as { week_number: number }).week_number
          : Number(url.searchParams.get("week_number"));
        const saved = isSave ? 1 : 0;
        return jsonResponse(
          weeklySubmissionEnvelope(isSave ? [{ card: selectedCard, finish: "nonfoil", quantity: 1 }] : [], {
            week_number: week,
            allowance_cards: 14,
            submitted_cards: saved,
            remaining_cards: 14 - saved,
            season_submitted_cards: saved,
            season_remaining_cards: 84 - saved,
            open_weeks: openWeeks,
            locked_weeks: [{ week_number: 1, submitted_cards: 84 }]
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=3",
        expect.anything()
      );
    });
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 14 used"))).toBeTruthy();
    expect(within(dialog).getByText("Open until your next match: Mon, Jun 22, 7:30 PM EDT")).toBeTruthy();
    const weekSelect = within(dialog).getByLabelText("Week") as HTMLSelectElement;
    expect(within(weekSelect).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Pre-Week 1 (locked)",
      "Week 1 · Jun 2 – Jun 8",
      "Week 2 · Jun 9 – Jun 15"
    ]);
    expect(weekSelect.value).toBe("3");

    await user.selectOptions(weekSelect, "2");
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 14 used"))).toBeTruthy();
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(await screen.findByText("Weekly Add saved: 1 of 14 cards for Week 1")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission",
      expect.objectContaining({
        body: JSON.stringify({
          week_number: 2,
          items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 1 }],
          version: picksVersion([])
        }),
        method: "PUT"
      })
    );
  });

  it.each([
    {
      state: "the older week has cards left and the newer week is full",
      weeks: {
        2: { submitted: 0, seasonLeft: 70, eligible: true },
        3: { submitted: 14, seasonLeft: 70, eligible: false }
      },
      newerWeek: "This week 14 of 14 used",
      olderWeek: "This week 0 of 14 used"
    },
    {
      // Only the older week's saved picks open Weekly Add: they can still be swapped.
      state: "the season limit leaves only the older week's saved picks",
      weeks: {
        2: { submitted: 14, seasonLeft: 0, eligible: false },
        3: { submitted: 0, seasonLeft: 0, eligible: false }
      },
      newerWeek: "This week 0 of 14 used",
      olderWeek: "This week 14 of 14 used"
    }
  ])("opens Weekly Add on the newest open week when $state", async ({ weeks, newerWeek, olderWeek }) => {
    vi.useFakeTimers({ now: new Date("2026-06-09T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const openWeeks = ([2, 3] as const).map((openWeek) => ({
      week_number: openWeek,
      closes_at: "2026-06-23T04:00:00Z",
      closes_with: "agreed_date",
      eligible: weeks[openWeek].eligible,
      submitted_cards: weeks[openWeek].submitted
    }));
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse();
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const week = Number(url.searchParams.get("week_number")) as 2 | 3;
        const { submitted, seasonLeft, eligible } = weeks[week];
        return jsonResponse(
          weeklySubmissionEnvelope(submitted > 0 ? [{ card: selectedCard, finish: "nonfoil", quantity: submitted }] : [], {
            week_number: week,
            eligible,
            allowance_cards: 14,
            submitted_cards: submitted,
            remaining_cards: 14 - submitted,
            season_submitted_cards: 84 - seasonLeft,
            season_remaining_cards: seasonLeft,
            open_weeks: openWeeks
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText(weeklyAddStat(newerWeek))).toBeTruthy();
    const weekSelect = within(dialog).getByLabelText("Week") as HTMLSelectElement;
    expect(within(weekSelect).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Week 1 · Jun 2 – Jun 8",
      "Week 2 · Jun 9 – Jun 15"
    ]);
    expect(weekSelect.value).toBe("3");

    await user.selectOptions(weekSelect, "2");
    expect(await within(dialog).findByText(weeklyAddStat(olderWeek))).toBeTruthy();
    expect(weekSelect.value).toBe("2");
  });

  it("keeps Weekly Add shut before the league starts and says when the initial pool opens", async () => {
    // The season starts Tue, Jun 2, 2026.
    vi.useFakeTimers({ now: new Date("2026-06-01T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let weeklyLoads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ weeklyAddCurrentWeek: 1 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        weeklyLoads += 1;
        // Pre-Week 1's packs are waiting, but no week is open yet.
        return jsonResponse(weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, open_weeks: [] }));
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderSeasonVaultRoute();

    expect(await screen.findByText("Initial pool opens Tue, Jun 2, 2026")).toBeTruthy();
    await waitFor(() => {
      expect(weeklyLoads).toBeGreaterThan(0);
    });
    const weeklyAddButton = screen.getByRole("button", { name: "Weekly Add" });
    // Let the loaded allowance render before checking the button stays shut.
    await act(async () => {
      await Promise.resolve();
    });
    expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("true");
  });

  // Only an active member saves a Weekly Add (#632, D-189): an admin outside the season gets no button.
  it("shows no Weekly Add button to an admin who is not in the season", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ userIsParticipant: false });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        // An admin may still read the Weekly Add, and its week is open.
        return jsonResponse(weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE));
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderSeasonVaultRoute();

    await screen.findByText("Week Two Season");
    await settleWeeklyStatus(fetchMock);
    expect(screen.queryByRole("button", { name: "Weekly Add" })).toBeNull();
  });

  // A Weekly Add button with no week to show, open or locked, looks disabled and says why (#522, #527), on both
  // pages that show it.
  // The button's row: on the Season Vault page its own area above the workspace; on /vault the Season pool's
  // context row (#674).
  describe.each([
    {
      buttonRow: "psl-season-vault-weekly-add",
      disabledButtonSelector: ".button:disabled",
      label: "the Season Vault page",
      place: "season" as const
    },
    {
      buttonRow: "psl-vault-context-row",
      // One disabled rule covers every button (#685).
      disabledButtonSelector: ".button:disabled",
      label: "/vault's Season Pool",
      place: "vault" as const
    }
  ])("the Weekly Add button on $label", ({ buttonRow, disabledButtonSelector, place }) => {
    it("looks disabled, says why and opens nothing when there is no week to see", async () => {
      // A season with no start date: no week has opened, so none is open or locked.
      const { user, weeklyAddButton } = await mountWeeklyAddButton(place, {
        weeklyStatus: () =>
          jsonResponse(weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, open_weeks: [], locked_weeks: [] }))
      });

      const note = await screen.findByText(NO_WEEKLY_ADD_OPEN_NOTE);
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("true");
      expect(describedBy(weeklyAddButton)).toBe(note);
      expectLineInButtonRow(weeklyAddButton, note, buttonRow);
      expect(appCssLook(weeklyAddButton, disabledButtonSelector)).toEqual({ defaultCursor: true, disabledLook: true });

      await user.click(weeklyAddButton);
      expect(window.open).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens Weekly Add, with no note, when a week is open", async () => {
      const { user, weeklyAddButton } = await mountWeeklyAddButton(place, {
        weeklyStatus: () => jsonResponse(weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE))
      });

      await waitFor(() => {
        expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
      });
      expect(screen.queryByText(NO_WEEKLY_ADD_OPEN_NOTE)).toBeNull();
      expect(describedBy(weeklyAddButton)).toBeNull();
      expect(appCssLook(weeklyAddButton, disabledButtonSelector)).toEqual({ defaultCursor: false, disabledLook: false });
      // The season workspaces keep their Weekly Add button; only Home's card link reads Open Weekly Add (#783).
      expect(weeklyAddButton.textContent).toBe("Weekly Add");
      expect(weeklyAddButton.classList.contains("button")).toBe(true);

      await user.click(weeklyAddButton);
      expect(window.open).toHaveBeenCalledWith(
        "/window/seasons/season-1/weekly-add?week=1",
        "psl-weekly-add",
        "popup,width=1440,height=900"
      );
    });

    // A locked week opens read-only (#527), so the button opens with no note.
    it("opens Weekly Add, with no note, when only locked weeks exist", async () => {
      const { user, weeklyAddButton } = await mountWeeklyAddButton(place, {
        weeklyStatus: () =>
          jsonResponse(
            weeklySubmissionEnvelope([], {
              ...EMPTY_WEEK_ALLOWANCE,
              open_weeks: [],
              locked_weeks: [{ week_number: 1, submitted_cards: 0 }]
            })
          )
      });

      await waitFor(() => {
        expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
      });
      expect(screen.queryByText(NO_WEEKLY_ADD_OPEN_NOTE)).toBeNull();
      expect(describedBy(weeklyAddButton)).toBeNull();
      expect(appCssLook(weeklyAddButton, disabledButtonSelector)).toEqual({ defaultCursor: false, disabledLook: false });

      await user.click(weeklyAddButton);
      expect(window.open).toHaveBeenCalledWith(
        "/window/seasons/season-1/weekly-add?week=1",
        "psl-weekly-add",
        "popup,width=1440,height=900"
      );
    });

    it("says only when the initial pool opens before the league starts", async () => {
      // The season starts Tue, Jun 2, 2026.
      vi.useFakeTimers({ now: new Date("2026-06-01T16:00:00Z"), toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { fetchMock, weeklyAddButton } = await mountWeeklyAddButton(place, {
        season: { seasonStartDate: "2026-06-02", weeklyAddCurrentWeek: 1 },
        weeklyStatus: () => jsonResponse(weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, open_weeks: [] }))
      });

      const startNote = await screen.findByText("Initial pool opens Tue, Jun 2, 2026");
      await settleWeeklyStatus(fetchMock);
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("true");
      expect(describedBy(weeklyAddButton)).toBe(startNote);
      expectLineInButtonRow(weeklyAddButton, startNote, buttonRow);
      expect(screen.queryByText(NO_WEEKLY_ADD_OPEN_NOTE)).toBeNull();
    });

    it("shows no note while the Weekly Add status loads", async () => {
      const { fetchMock, weeklyAddButton } = await mountWeeklyAddButton(place, {
        weeklyStatus: () => new Promise<Response>(() => undefined)
      });

      await settleWeeklyStatus(fetchMock);
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByText(NO_WEEKLY_ADD_OPEN_NOTE)).toBeNull();
    });

    it("shows only the status error when the Weekly Add status fails to load", async () => {
      const { weeklyAddButton } = await mountWeeklyAddButton(place, {
        weeklyStatus: () => jsonResponse({ detail: "Unavailable." }, { status: 503 })
      });

      const error = await screen.findByText("Weekly Add status is unavailable.");
      expectLineInButtonRow(weeklyAddButton, error, buttonRow);
      expect(screen.queryByText(NO_WEEKLY_ADD_OPEN_NOTE)).toBeNull();
    });
  });

  // The server works out the week (AID-369), on its own clock: New York dates and the sandbox clock.
  it.each([1, 2])("opens Weekly Add on week %i when the server says so, whatever the browser's date", async (weekNumber) => {
    // The browser's date is in week 1 of a season that starts 2026-06-02.
    vi.useFakeTimers({ now: new Date("2026-06-03T12:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ weeklyAddCurrentWeek: weekNumber });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderSeasonVaultRoute();

    // The page asks for week 1 before the season loads, so check the request made once it has.
    await screen.findByText("Week Two Season");
    await waitFor(() => {
      const weeklyRequests = fetchMock.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url.includes("/card-pool/weekly-submission?"));
      expect(weeklyRequests.at(-1)).toBe(
        `/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=${weekNumber}`
      );
    });
  });

  it("lets a season in catch-up pick any week up to the current one for its Weekly Add", async () => {
    // The season starts 2026-06-02, so Jun 20 is in week 3.
    vi.useFakeTimers({ now: new Date("2026-06-20T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    // Week 2's allowance waits on the round 1 result, so the allowance follows the chosen week.
    const allowedCards: Record<string, number> = { "1": 2, "2": 0, "3": 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ inCatchUp: true, weeklyAddCurrentWeek: 3 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const week = init?.method === "PUT"
          ? String((JSON.parse(String(init.body)) as { week_number: number }).week_number)
          : (url.searchParams.get("week_number") ?? "1");
        const allowed = allowedCards[week] ?? 0;
        return jsonResponse({
          submission: {
            week_number: Number(week),
            items: [],
            version: picksVersion([]),
            allowance: {
              week_number: Number(week),
              allowance_cards: allowed,
              submitted_cards: 0,
              remaining_cards: allowed,
              season_card_cap: 84,
              season_submitted_cards: 0,
              season_remaining_cards: 84,
              eligible: true,
              bye_cards: 0,
              open_weeks: [1, 2, 3].map((openWeek) => ({
                week_number: openWeek,
                closes_at: null,
                closes_with: "catch_up",
                eligible: true,
                submitted_cards: 0
              }))
            }
          }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByText("Week Two Season");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=3",
        expect.anything()
      );
    });
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    const weekSelect = within(dialog).getByLabelText("Week") as HTMLSelectElement;
    expect(within(weekSelect).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Pre-Week 1",
      "Week 1 · Jun 2 – Jun 8",
      "Week 2 · Jun 9 – Jun 15"
    ]);
    expect(weekSelect.value).toBe("3");
    expect(within(dialog).getByText(weeklyAddStat("This week 0 of 2 used"))).toBeTruthy();

    await user.selectOptions(weekSelect, "2");
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 0 used"))).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText("Week"), "1");
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 2 used"))).toBeTruthy();
    // Pre-Week 1's own window has closed; catch-up keeps it open.
    expect(within(dialog).getByText("Open until catch-up is finished")).toBeTruthy();
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 1,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 1 }],
            version: picksVersion([])
          }),
          method: "PUT"
        })
      );
    });
  });

  it("opens Weekly Add in catch-up when only a past week has cards to add", async () => {
    // The season starts 2026-06-02, so Jun 20 is in week 3.
    vi.useFakeTimers({ now: new Date("2026-06-20T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    // Week 3 waits on results that are not in yet; week 1 still has its pack.
    const allowedCards: Record<string, number> = { "1": 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ inCatchUp: true, weeklyAddCurrentWeek: 3 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const week = init?.method === "PUT"
          ? String((JSON.parse(String(init.body)) as { week_number: number }).week_number)
          : (url.searchParams.get("week_number") ?? "1");
        const allowed = allowedCards[week] ?? 0;
        return jsonResponse({
          submission: {
            week_number: Number(week),
            items: [],
            version: picksVersion([]),
            allowance: {
              week_number: Number(week),
              allowance_cards: allowed,
              submitted_cards: 0,
              remaining_cards: allowed,
              season_card_cap: 84,
              season_submitted_cards: 0,
              season_remaining_cards: 84,
              eligible: allowed > 0,
              bye_cards: 0,
              open_weeks: [1, 2, 3].map((openWeek) => ({
                week_number: openWeek,
                closes_at: null,
                closes_with: "catch_up",
                eligible: (allowedCards[String(openWeek)] ?? 0) > 0,
                submitted_cards: 0
              }))
            }
          }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByText("Week Two Season");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=3",
        expect.anything()
      );
    });
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(within(dialog).getByText(weeklyAddStat("This week 0 of 0 used"))).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement).disabled).toBe(true);

    await user.selectOptions(within(dialog).getByLabelText("Week"), "1");
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 2 used"))).toBeTruthy();
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 1,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 1 }],
            version: picksVersion([])
          }),
          method: "PUT"
        })
      );
    });
  });

  // Pre-Week 1 of a season starting Sat, Oct 31, 2026 closes at New York midnight after Fri, Nov 6,
  // and daylight saving ends during it, on Sun, Nov 1.
  it.each([
    ["America/New_York", "Open until Fri, Nov 6, 11:59 PM EST"],
    ["America/Los_Angeles", "Open until Fri, Nov 6, 8:59 PM PST"]
  ])("shows when the Weekly Add closes, in the viewer's zone, in %s", async (zone, openUntil) => {
    switchTimeZone(zone);
    vi.useFakeTimers({ now: new Date("2026-11-02T17:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: "2026-10-31", weeklyAddCurrentWeek: 1 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        // Pre-Week 1 closes at the end of round 1, New York midnight on Sat, Nov 7.
        const openWeeks = [
          { week_number: 1, closes_at: "2026-11-07T05:00:00Z", closes_with: "round_end", eligible: true, submitted_cards: 0 }
        ];
        return jsonResponse(weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, open_weeks: openWeeks }));
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByText("Week Two Season");
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(within(dialog).getByText(openUntil)).toBeTruthy();
  });

  // What the server locks an open week at (#527): the next match's agreed time, the end of the day before
  // its agreed date, or its start when it has neither; the last regular-season week, the first playoff match.
  it.each([
    ["agreed_time", "2026-06-16T23:30:00Z", "Open until your next match: Tue, Jun 16, 7:30 PM EDT"],
    ["agreed_date", "2026-06-16T04:00:00Z", "Open until the end of Mon, Jun 15"],
    ["next_match", null, "Open until your next match starts"],
    ["first_playoff_match", null, "Open until your first playoff match"]
  ])("says what locks the Weekly Add week: %s", async (closesWith, closesAt, openUntil) => {
    vi.useFakeTimers({ now: new Date("2026-06-09T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse();
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const openWeeks = [
          { week_number: 2, closes_at: closesAt, closes_with: closesWith, eligible: true, submitted_cards: 0 }
        ];
        return jsonResponse(
          weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, week_number: 2, open_weeks: openWeeks })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText(openUntil)).toBeTruthy();
  });

  it("opens a locked Weekly Add week read-only with its entries and no edit controls", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-17T16:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    // Week 1 (stored week 2) locked when the round 2 match started; Week 2 is open.
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ weeklyAddCurrentWeek: 3 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        const week = Number(url.searchParams.get("week_number"));
        const saved = week === 2 ? 3 : 0;
        return jsonResponse(
          weeklySubmissionEnvelope(week === 2 ? [{ card: selectedCard, finish: "nonfoil", quantity: 3 }] : [], {
            week_number: week,
            allowance_cards: 14,
            submitted_cards: saved,
            remaining_cards: 14 - saved,
            season_submitted_cards: 3,
            season_remaining_cards: 81,
            open_weeks: [
              { week_number: 3, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 0 }
            ],
            locked_weeks: [{ week_number: 2, submitted_cards: 3 }]
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    const weekSelect = (await within(dialog).findByLabelText("Week")) as HTMLSelectElement;
    expect(within(weekSelect).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Week 1 (locked)",
      "Week 2 · Jun 9 – Jun 15"
    ]);

    await user.selectOptions(weekSelect, "2");

    expect(await within(dialog).findByText("Locked: your next match has started")).toBeTruthy();
    expect(within(dialog).getByRole("listitem").textContent).toBe("3 × Lightning Bolt (Nonfoil)");
    expect(within(dialog).queryByText(/^Open until/)).toBeNull();
    expect(within(dialog).queryByRole("checkbox", { name: "Select Lightning Bolt" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: SAVE_WEEKLY_ADD })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Import" })).toBeNull();
  });

  // A corrected winner can leave a week with more cards than its new allowance; they stay (#527, D-146).
  it("says how far over its allowance a week is", async () => {
    const { dialog } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity: 16 }], {
        allowance_cards: 14,
        submitted_cards: 16,
        remaining_cards: 0,
        season_submitted_cards: 16,
        season_remaining_cards: 68
      })
    });

    expect(await within(dialog).findByText(weeklyAddStat("This week 16 of 14 · 2 over"))).toBeTruthy();
  });

  it("opens Weekly Add as a mini Vault of every season set and pages through the whole set", async () => {
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      additionalSets: [{ id: "set-eoe", code: "eoe", name: "Edge of Eternities" }],
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 18,
        submitted_cards: 0,
        remaining_cards: 18,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });

    // The primary set has 2 fixture cards and the additional set 75; no other set is listed.
    expect(await within(dialog).findByText(resultsCount("1–77 of 77"))).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "EOE Fixture Card 001" })).toBeTruthy();
    const searchRequest = fetchMock.mock.calls
      .map(([input]) => requestUrl(input))
      .find((url) => url.pathname.endsWith("/cards/search"));
    expect(searchRequest?.searchParams.get("sets")).toBe("m10,eoe");
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).pathname.endsWith("/selected-set/cards"))).toBe(
      false
    );

    await user.click(within(dialog).getByRole("button", { name: "Set" }));
    const setFilter = within(dialog).getByRole("button", { name: "Set" }).parentElement as HTMLElement;
    expect(
      within(setFilter)
        .getAllByRole("checkbox")
        .map((checkbox) => checkbox.parentElement?.textContent)
    ).toEqual(["Magic 2010 (M10)", "Edge of Eternities (EOE)"]);

    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    expect(await within(dialog).findByText(resultsCount("1–25 of 77"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Last source page" }));
    expect(await within(dialog).findByText(resultsCount("76–77 of 77"))).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Ornithopter" })).toBeTruthy();
  });

  it("keeps every search inside the season sets after a filter and Clear all", async () => {
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      additionalSets: [{ id: "set-eoe", code: "eoe", name: "Edge of Eternities" }],
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 18,
        submitted_cards: 0,
        remaining_cards: 18,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });
    const searchSets = () =>
      fetchMock.mock.calls
        .map(([input]) => requestUrl(input))
        .filter((url) => url.pathname.endsWith("/cards/search"))
        .map((url) => url.searchParams.get("sets"));

    expect(await within(dialog).findByText(resultsCount("1–77 of 77"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Set" }));
    await user.click(within(dialog).getByLabelText("Magic 2010 (M10)"));
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(await within(dialog).findByText(resultsCount("1–2 of 2"))).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Clear all" }));
    expect(await within(dialog).findByText(resultsCount("1–77 of 77"))).toBeTruthy();
    // Clear all puts the Set filter back to every season set, never the whole card catalogue.
    expect(searchSets()).toEqual(["m10,eoe", "m10", "m10,eoe"]);
  });

  it("runs the search and goes back to page 1 when Enter is pressed in the card search box", async () => {
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      additionalSets: [{ id: "set-eoe", code: "eoe", name: "Edge of Eternities" }],
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 18,
        submitted_cards: 0,
        remaining_cards: 18,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });
    const searchQueries = () =>
      fetchMock.mock.calls
        .map(([input]) => requestUrl(input))
        .filter((url) => url.pathname.endsWith("/cards/search"))
        .map((url) => url.searchParams.get("q"));

    expect(await within(dialog).findByText(resultsCount("1–77 of 77"))).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    expect(await within(dialog).findByText(resultsCount("1–25 of 77"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Next source page" }));
    expect(await within(dialog).findByText(resultsCount("26–50 of 77"))).toBeTruthy();
    const searchInput = within(dialog).getByLabelText("Card search", { selector: "input" });
    await user.type(searchInput, "EOE Fixture");

    // Enter's default is prevented, so it never submits a form or closes the dialog.
    expect(fireEvent.keyDown(searchInput, { key: "Enter" })).toBe(false);

    expect(await within(dialog).findByText(resultsCount("1–25 of 75"))).toBeTruthy();
    expect(searchQueries().at(-1)).toBe("EOE Fixture");
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
  });

  it("saves picks from different pages together in one submission", async () => {
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      additionalSets: [{ id: "set-eoe", code: "eoe", name: "Edge of Eternities" }],
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 18,
        submitted_cards: 0,
        remaining_cards: 18,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });

    expect(await within(dialog).findByText(resultsCount("1–77 of 77"))).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select EOE Fixture Card 001" }));
    await user.click(within(dialog).getByRole("button", { name: "Last source page" }));
    expect(await within(dialog).findByText(resultsCount("76–77 of 77"))).toBeTruthy();
    await user.click(within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(within(dialog).getByText(/^2 cards · /)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    });
    expect(fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body).toBe(
      JSON.stringify({
        week_number: 1,
        items: [
          { card_printing_id: "eoe-fixture-001", finish: "nonfoil", quantity: 1 },
          { card_printing_id: "lightning-bolt-m10-146", finish: "nonfoil", quantity: 1 }
        ],
        version: picksVersion([])
      })
    );
  });

  it("shows the server allowance and saves multiselected cards with their quantities in one submission", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const ornithopterCard = BASE_SEARCH_CARDS[4] as SearchCardFixture;
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      putResponse: (body) =>
        jsonResponse(
          weeklySubmissionEnvelope(
            body.items.map((item) => ({
              card: item.card_printing_id === boltCard.id ? boltCard : ornithopterCard,
              finish: item.finish,
              quantity: item.quantity
            })),
            {
              allowance_cards: 6,
              submitted_cards: 4,
              remaining_cards: 2,
              season_submitted_cards: 13,
              season_remaining_cards: 71
            }
          )
        ),
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
        allowance_cards: 6,
        submitted_cards: 1,
        remaining_cards: 5,
        season_submitted_cards: 10,
        season_remaining_cards: 74
      })
    });

    expect(within(dialog).getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(within(dialog).getByText(weeklyAddStat("Season 10 of 84 used"))).toBeTruthy();
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
    const boltCheckbox = await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" });
    expect((boltCheckbox as HTMLInputElement).checked).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Clear all picks" }));
    expect(within(dialog).getByText(/^0 cards · /)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add 1 of each on this page" }));
    expect((within(dialog).getByRole("checkbox", { name: "Select Ornithopter" }) as HTMLInputElement).checked).toBe(
      true
    );
    expect(within(dialog).getByText(/^2 cards · /)).toBeTruthy();

    stepPick(dialog, "Lightning Bolt", 1);
    // The card's own stepper changes the same pick.
    fireEvent.click(
      within(within(dialog).getByRole("article", { name: "Ornithopter" })).getByRole("button", { name: "Add one Ornithopter" })
    );
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    const reopened = await reopenWeeklyAdd(user);
    expect(within(reopened).getByText(weeklyAddStat("This week 4 of 6 used"))).toBeTruthy();
    expect(within(reopened).getByText(weeklyAddStat("Season 13 of 84 used"))).toBeTruthy();
    expect(weeklyAddPickRows(reopened)).toEqual([
      ["2", "Lightning Bolt", "M10", "nonfoil"],
      ["2", "Ornithopter", "M10", "nonfoil"]
    ]);
    const putCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]?.[1]?.body).toBe(
      JSON.stringify({
        week_number: 1,
        items: [
          { card_printing_id: boltCard.id, finish: "nonfoil", quantity: 2 },
          { card_printing_id: ornithopterCard.id, finish: "nonfoil", quantity: 2 }
        ],
        version: picksVersion([{ card: boltCard, finish: "nonfoil", quantity: 1 }])
      })
    );
  });

  it("blocks saving more cards than are left this week and keeps the picker for saved picks", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      putResponse: () =>
        jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
            allowance_cards: 2,
            submitted_cards: 2,
            remaining_cards: 0,
            season_submitted_cards: 2,
            season_remaining_cards: 82,
            eligible: false
          })
        ),
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 2,
        submitted_cards: 0,
        remaining_cards: 2,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    stepPick(dialog, "Lightning Bolt", 2);

    expect(within(dialog).getByText("Too many cards selected: 2 left this week. Remove 1 card to save.")).toBeTruthy();
    const saveButton = within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    await user.click(saveButton);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);

    stepPick(dialog, "Lightning Bolt", -1);
    expect(within(dialog).queryByText(/^Too many cards selected/)).toBeNull();
    await user.click(saveButton);
    await confirmStep(user, "Save Weekly Add");

    // Nothing is left to add, but Weekly Add reopens so the saved picks can still be changed.
    const reopened = await reopenWeeklyAdd(user);
    expect(within(reopened).getByText(weeklyAddStat("This week 2 of 2 used"))).toBeTruthy();
    expect(within(reopened).queryByText("Nothing to add this week.")).toBeNull();
    expect(within(reopened).getByRole("checkbox", { name: "Select Lightning Bolt" })).toBeTruthy();
  });

  it("blocks saving more cards than are left in the season total", async () => {
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 6,
        submitted_cards: 0,
        remaining_cards: 6,
        season_submitted_cards: 83,
        season_remaining_cards: 1
      })
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Select Ornithopter" }));

    expect(within(dialog).getByText("Too many cards selected: 1 left this season. Remove 1 card to save.")).toBeTruthy();
    const saveButton = within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    await user.click(saveButton);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it.each([
    {
      cap: "week",
      before: { allowance_cards: 2, submitted_cards: 0, remaining_cards: 2, season_submitted_cards: 0, season_remaining_cards: 84 },
      after: { allowance_cards: 2, submitted_cards: 2, remaining_cards: 0, season_submitted_cards: 2, season_remaining_cards: 82 }
    },
    {
      cap: "season",
      before: { allowance_cards: 6, submitted_cards: 0, remaining_cards: 6, season_submitted_cards: 82, season_remaining_cards: 2 },
      after: { allowance_cards: 6, submitted_cards: 2, remaining_cards: 4, season_submitted_cards: 84, season_remaining_cards: 0 }
    }
  ])(
    "with 0 left this $cap, saves a same-total swap without zero quantities and blocks one more card",
    async ({ after, before, cap }) => {
      const { dialog, fetchMock, user } = await openWeeklyAddVault({
        putResponse: (body) =>
          jsonResponse(
            weeklySubmissionEnvelope(
              body.items.map((item) => ({
                card: BASE_SEARCH_CARDS.find((card) => card.id === item.card_printing_id),
                finish: item.finish,
                quantity: item.quantity
              })),
              { ...after, eligible: false }
            )
          ),
        submission: weeklySubmissionEnvelope([], before)
      });
      const putBodies = () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => init?.body);

      // Use up the cap with two saved picks.
      await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
      await user.click(within(dialog).getByRole("checkbox", { name: "Select Ornithopter" }));
      await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
      await confirmStep(user, "Save Weekly Add");
      await waitFor(() => {
        expect(putBodies()).toHaveLength(1);
      });
      // The save closes Weekly Add; the saved picks reopen it with nothing left.
      const swapDialog = await reopenWeeklyAdd(user);
      expect(within(swapDialog).getByText(/^2 cards · /)).toBeTruthy();

      // One card over the saved total is blocked.
      stepPick(swapDialog, "Lightning Bolt", 1);
      expect(
        within(swapDialog).getByText(`Too many cards selected: 0 left this ${cap}. Remove 1 card to save.`)
      ).toBeTruthy();
      const saveButton = within(swapDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement;
      expect(saveButton.disabled).toBe(true);

      // Swapping Ornithopter for a second Lightning Bolt keeps the total, so it saves.
      stepPick(swapDialog, "Ornithopter", -1);
      expect(within(swapDialog).queryByText(/^Too many cards selected/)).toBeNull();
      expect(saveButton.disabled).toBe(false);
      await user.click(saveButton);
      await confirmStep(user, "Save Weekly Add");

      await waitFor(() => {
        expect(putBodies()).toHaveLength(2);
      });
      // The zero-quantity Ornithopter is left out of the replacement week.
      expect(putBodies()[1]).toBe(
        JSON.stringify({
          week_number: 1,
          items: [{ card_printing_id: "lightning-bolt-m10-146", finish: "nonfoil", quantity: 2 }],
          // Built on the picks the first save stored (#809).
          version: picksVersion(
            [BASE_SEARCH_CARDS[0], BASE_SEARCH_CARDS[4]].map((card) => ({ card, finish: "nonfoil", quantity: 1 }))
          )
        })
      );
    }
  );

  it("opens card details over the in-page Weekly Add, and Escape closes only them", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 2,
        submitted_cards: 0,
        remaining_cards: 2,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });

    await user.click(await within(dialog).findByRole("button", { name: "View details for Lightning Bolt" }));
    const details = await screen.findByRole("dialog", { name: /Lightning Bolt/ });
    expect(dialog.contains(details)).toBe(false);
    await user.keyboard("{Escape}");
    expect(details.isConnected).toBe(false);
    expect(dialog.isConnected).toBe(true);

    const select = within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement;
    expect(select.checked).toBe(false);
    await user.click(select);
    expect(select.checked).toBe(true);
    await user.click(select);
    expect(within(await findStepDialog("Remove pick")).getByText("Remove Lightning Bolt from this Weekly Add?")).toBeTruthy();
    await confirmStep(user, "Remove pick");
    expect(await screen.findByText("Pick removed from Weekly Add. Save Weekly Add to keep this.")).toBeTruthy();
    expect(select.checked).toBe(false);
  });

  it("lists the picks in the order picked, and counts a pick's new copies", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "foil", quantity: 1 }], WEEKLY_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Ornithopter" }));
    expect(weeklyAddPickRows(dialog)).toEqual([
      ["1", "Lightning Bolt", "M10", "foil"],
      ["1", "Ornithopter", "M10", "nonfoil"]
    ]);
    expect(within(dialog).getByText("1–2 of 2 picks")).toBeTruthy();

    stepPick(dialog, "Ornithopter", 2);
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();
  });

  // The Vault search, Vault, Season Pool, deck view and pool pop-up open the same way (#461).
  it("opens the picker sorted by card number at 100 cards per page, like every other card window", async () => {
    const { dialog, fetchMock } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    expect(await within(dialog).findByText(resultsCount("1–2 of 2"))).toBeTruthy();
    expect((within(dialog).getByLabelText("Order source cards") as HTMLSelectElement).value).toBe(
      "collector_number_asc"
    );
    expect((within(dialog).getByLabelText("Cards per page") as HTMLSelectElement).value).toBe("100");
    const searchUrl = fetchMock.mock.calls
      .map(([input]) => requestUrl(input))
      .find((url) => url.pathname.endsWith("/cards/search"));
    expect(searchUrl?.searchParams.get("order")).toBe("collector_number_asc");
    expect(searchUrl?.searchParams.get("limit")).toBe("100");
  });

  it("takes a pick out with Remove and unticks its card", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(await within(dialog).findByText("No cards picked yet.")).toBeTruthy();
    expect(within(dialog).queryByRole("list", { name: "Weekly Add picks" })).toBeNull();

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(within(dialog).queryByText("No cards picked yet.")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" }));
    // Remove asks first; Cancel keeps the pick (#361).
    const removeDialog = await findStepDialog("Remove pick");
    expect(within(removeDialog).getByText("Remove Lightning Bolt from this Weekly Add?")).toBeTruthy();
    expect(within(removeDialog).getByRole("button", { name: "Remove pick" }).className).toContain("is-danger");
    await user.click(within(removeDialog).getByRole("button", { name: "Cancel" }));
    expect((within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(await screen.findByText("Pick removed from Weekly Add. Save Weekly Add to keep this.")).toBeTruthy();

    expect((within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(
      false
    );
    expect(within(dialog).getByText(/^0 cards · /)).toBeTruthy();
    expect(within(dialog).getByText("No cards picked yet.")).toBeTruthy();
    // The final pick's row is gone, so focus moves to the list's own area, which stays.
    expect(document.activeElement).toBe(within(dialog).getByRole("complementary", { name: "Your picks" }));
  });

  it("moves focus after Remove to the next row's Remove, or the previous row's after the last row", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope(numberedPicks(3), {
        ...EMPTY_WEEK_ALLOWANCE,
        submitted_cards: 3,
        remaining_cards: 3
      })
    });

    await user.click(await within(dialog).findByRole("button", { name: "Remove Pick 2 from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Remove Pick 3 from Weekly Add" }));

    await user.click(within(dialog).getByRole("button", { name: "Remove Pick 3 from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Remove Pick 1 from Weekly Add" }));
  });

  it("goes back to page 1 and focuses Your picks when Remove empties the last page", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope(numberedPicks(101), {
        ...EMPTY_WEEK_ALLOWANCE,
        allowance_cards: 120,
        submitted_cards: 101
      })
    });
    await user.click(await within(dialog).findByRole("button", { name: "Next picks" }));
    expect(within(dialog).getByText(/^101 cards · /)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Remove Pick 101 from Weekly Add" }));
    await confirmStep(user, "Remove pick");

    expect(document.activeElement).toBe(within(dialog).getByRole("complementary", { name: "Your picks" }));
    expect(within(dialog).getByText("1–100 of 100 picks")).toBeTruthy();
    expect(weeklyAddPickRows(dialog)).toHaveLength(100);
    expect(within(dialog).getByRole("button", { name: "Next picks" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).getByText(/^100 cards · /)).toBeTruthy();
  });

  it("keeps a zero-quantity pick listed until Remove, with its card unticked and out of the total", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Select Ornithopter" }));
    expect(within(dialog).getByText(/^2 cards · /)).toBeTruthy();

    stepPick(dialog, "Ornithopter", -1);

    expect(weeklyAddPickRows(dialog).map(([quantity, card]) => [quantity, card])).toEqual([
      ["1", "Lightning Bolt"],
      ["0", "Ornithopter"]
    ]);
    expect((within(dialog).getByRole("checkbox", { name: "Select Ornithopter" }) as HTMLInputElement).checked).toBe(
      false
    );
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Remove Ornithopter from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(weeklyAddPickRows(dialog)).toEqual([["1", "Lightning Bolt", "M10", "nonfoil"]]);
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
  });

  it("picks one card in two finishes with each pick's Finish select and reopens them as saved", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      putResponse: (body) =>
        jsonResponse(
          weeklySubmissionEnvelope(
            body.items.map((item) => ({ card: boltCard, finish: item.finish, quantity: item.quantity })),
            { ...EMPTY_WEEK_ALLOWANCE, submitted_cards: 3, remaining_cards: 3 }
          )
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    const finishSelect = within(dialog).getByRole("combobox", { name: "Lightning Bolt finish" }) as HTMLSelectElement;
    // Only the printing's own finishes, starting at the preferred one.
    expect(Array.from(finishSelect.options).map((option) => option.value)).toEqual(["nonfoil", "foil"]);
    expect(finishSelect.value).toBe("nonfoil");
    const allowanceLine = (weeklyAdd: HTMLElement) =>
      [...weeklyAdd.querySelectorAll(".psl-weekly-add-stat")].map((stat) => stat.textContent);
    expect(allowanceLine(dialog)).toEqual(["This week 1 of 6 used", "Season 1 of 84 used"]);

    await user.selectOptions(finishSelect, "foil");
    // A finish change is the same card, so the meters and the count stay.
    expect(allowanceLine(dialog)).toEqual(["This week 1 of 6 used", "Season 1 of 84 used"]);
    expect(weeklyAddPickRows(dialog)).toEqual([["1", "Lightning Bolt", "M10", "foil"]]);
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("combobox", { name: "Lightning Bolt finish" }));

    // The card tile adds copies in its preferred finish, so the card is now picked in both.
    const boltTile = within(dialog).getByRole("article", { name: "Lightning Bolt" });
    fireEvent.click(within(boltTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    expect(weeklyAddPickRows(dialog)).toEqual([
      ["1", "Lightning Bolt", "M10", "foil"],
      ["1", "Lightning Bolt", "M10", "nonfoil"]
    ]);
    stepPick(dialog, "Lightning Bolt (foil)", 1);
    expect(within(dialog).getByText(/^3 cards · /)).toBeTruthy();
    // The tile counts the card in every finish.
    expect(within(boltTile).getByLabelText("3 selected Lightning Bolt cards")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    const reopened = await reopenWeeklyAdd(user);
    expect(fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body).toBe(
      JSON.stringify({
        week_number: 1,
        items: [
          { card_printing_id: boltCard.id, finish: "foil", quantity: 2 },
          { card_printing_id: boltCard.id, finish: "nonfoil", quantity: 1 }
        ],
        version: picksVersion([])
      })
    );
    expect(weeklyAddPickRows(reopened)).toEqual([
      ["2", "Lightning Bolt", "M10", "foil"],
      ["1", "Lightning Bolt", "M10", "nonfoil"]
    ]);
    const reopenedSelect = within(reopened).getByRole("combobox", { name: "Lightning Bolt (nonfoil) finish" });
    expect(Array.from((reopenedSelect as HTMLSelectElement).options).map((option) => option.value)).toEqual([
      "nonfoil",
      "foil"
    ]);

    // Moving a pick to a finish already picked joins the two picks; the meters stay.
    const allowanceBeforeMerge = allowanceLine(reopened);
    expect(allowanceBeforeMerge).toHaveLength(2);
    await user.selectOptions(reopenedSelect, "foil");
    expect(allowanceLine(reopened)).toEqual(allowanceBeforeMerge);
    expect(weeklyAddPickRows(reopened)).toEqual([["3", "Lightning Bolt", "M10", "foil"]]);
    expect(within(reopened).getByText(/^3 cards · /)).toBeTruthy();
  });

  it("keeps an imported row's finish hint as its own pick beside the card's other finish", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, user } = await openWeeklyAddVault({
      importPreview: () =>
        jsonResponse(
          weeklyAddPreviewEnvelope([
            previewRow(1, 1, importPrinting("lightning-bolt-m10-146", "Lightning Bolt", ["nonfoil", "foil"]), "foil"),
            previewRow(2, 2, importPrinting("lightning-bolt-m10-146", "Lightning Bolt", ["nonfoil", "foil"]))
          ])
        ),
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], WEEKLY_ALLOWANCE)
    });

    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const wizard = await screen.findByRole("dialog", { name: "Import cards" });
    await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "1 Lightning Bolt *F*");
    await user.click(within(wizard).getByRole("button", { name: "Preview import" }));
    await user.click(await within(wizard).findByRole("button", { name: "Continue" }));
    await user.click(within(wizard).getByRole("button", { name: "Add to Weekly Add" }));

    // The foil row is its own pick; the row with no finish joins the pick already there.
    expect(weeklyAddPickRows(dialog)).toEqual([
      ["3", "Lightning Bolt", "M10", "nonfoil"],
      ["1", "Lightning Bolt", "M10", "foil"]
    ]);
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();
  });

  it("keeps a pick and its copies through a search, a filter and a new order, and saves it", async () => {
    const ornithopterCard = BASE_SEARCH_CARDS[4] as SearchCardFixture;
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      putResponse: (body) =>
        jsonResponse(
          weeklySubmissionEnvelope(
            body.items.map((item) => ({ card: ornithopterCard, finish: item.finish, quantity: item.quantity })),
            { ...EMPTY_WEEK_ALLOWANCE, submitted_cards: 2, remaining_cards: 4, season_submitted_cards: 2, season_remaining_cards: 82 }
          )
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    const searchUrls = () =>
      fetchMock.mock.calls.map(([input]) => requestUrl(input)).filter((url) => url.pathname.endsWith("/cards/search"));

    expect(await within(dialog).findByText(resultsCount("1–2 of 2"))).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Card search", { selector: "input" }), "Ornithopter");
    await user.click(within(dialog).getByRole("button", { name: "Set" }));
    await user.click(within(dialog).getByLabelText("Magic 2010 (M10)"));
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(await within(dialog).findByText(resultsCount("1 of 1"))).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText("Order source cards"), "name_desc");
    await waitFor(() => {
      expect(searchUrls().at(-1)?.searchParams.get("order")).toBe("name_desc");
    });
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Ornithopter" }));
    stepPick(dialog, "Ornithopter", 1);
    await user.selectOptions(within(dialog).getByLabelText("Order source cards"), "name_asc");
    await user.click(within(dialog).getByRole("button", { name: "Clear all" }));
    expect(await within(dialog).findByText(resultsCount("1–2 of 2"))).toBeTruthy();
    expect(weeklyAddPickRows(dialog)).toEqual([["2", "Ornithopter", "M10", "nonfoil"]]);

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(await screen.findByText("Weekly Add saved: 2 of 6 cards for Pre-Week 1")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
    const putBodies = fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => init?.body);
    expect(putBodies).toEqual([
      JSON.stringify({
        week_number: 1,
        items: [{ card_printing_id: ornithopterCard.id, finish: "nonfoil", quantity: 2 }],
        version: picksVersion([])
      })
    ]);
    const reopened = await reopenWeeklyAdd(user);
    expect(weeklyAddPickRows(reopened)).toEqual([["2", "Ornithopter", "M10", "nonfoil"]]);
  });

  it("pages more than 100 picks, 100 at a time like the import review", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope(numberedPicks(101), {
        ...EMPTY_WEEK_ALLOWANCE,
        allowance_cards: 120,
        submitted_cards: 101
      })
    });

    expect(await within(dialog).findByText("1–100 of 101 picks")).toBeTruthy();
    expect(weeklyAddPickRows(dialog)).toHaveLength(100);
    expect(within(dialog).getByRole("button", { name: "Previous picks" }).getAttribute("aria-disabled")).toBe("true");
    await user.click(within(dialog).getByRole("button", { name: "Next picks" }));

    expect(within(dialog).getByText("101 of 101 picks")).toBeTruthy();
    expect(weeklyAddPickRows(dialog)).toEqual([["1", "Pick 101", "M10", "nonfoil"]]);
    expect(within(dialog).getByRole("button", { name: "Next picks" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("names the bye pack in the week's allowance for a player on bye", async () => {
    const { dialog } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], {
        ...EMPTY_WEEK_ALLOWANCE,
        week_number: 2,
        allowance_cards: 20,
        remaining_cards: 20,
        bye_cards: 14
      })
    });

    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 20 used"))).toBeTruthy();
    expect(within(dialog).getByText("The allowance includes 1 bye pack.")).toBeTruthy();
  });

  it("says the season pack limit cut the bye pack when fewer cards are allowed than the pack", async () => {
    const { dialog } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], {
        week_number: 2,
        allowance_cards: 7,
        submitted_cards: 0,
        remaining_cards: 7,
        season_submitted_cards: 77,
        season_remaining_cards: 7,
        eligible: true,
        bye_cards: 14
      })
    });

    expect(
      await within(dialog).findByText("The allowance includes the bye pack, cut by the season pack limit.")
    ).toBeTruthy();
    expect(within(dialog).queryByText(/includes 1 bye pack/)).toBeNull();
  });

  it("shows Saving… on a disabled save button and blocks the dialog until the save finishes", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let finishSave: (response: Response) => void = () => {};
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      putResponse: () =>
        new Promise<Response>((resolve) => {
          finishSave = resolve;
        }),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    const putCount = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").length;

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    const savingButton = (await within(dialog).findByRole("button", { name: "Saving…" })) as HTMLButtonElement;
    expect(savingButton.disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    // Escape waits for the save too.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    await user.click(savingButton);
    expect(putCount()).toBe(1);

    finishSave(
      jsonResponse(
        weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
          ...EMPTY_WEEK_ALLOWANCE,
          submitted_cards: 1,
          remaining_cards: 5
        })
      )
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
    });
    expect(putCount()).toBe(1);
  });

  it("closes Weekly Add and confirms the saved count from the allowance the server returns", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, user } = await openWeeklyAddVault({
      // The server's allowance, not the page's own week or counts, drives the message.
      putResponse: () =>
        jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 14 }], {
            week_number: 2,
            allowance_cards: 28,
            submitted_cards: 14,
            remaining_cards: 14,
            season_submitted_cards: 14,
            season_remaining_cards: 70
          })
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    // Save Weekly Add asks first; Cancel keeps Weekly Add open with its picks (#361).
    const saveDialog = await findStepDialog("Save Weekly Add");
    expect(saveDialog).not.toBe(dialog);
    expect(within(saveDialog).getByText(/^Save Weekly Add for Pre-Week 1\? 1 of \d+ cards\.$/)).toBeTruthy();
    await user.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    expect((within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    const toast = await screen.findByText("Weekly Add saved: 14 of 28 cards for Week 1");
    expect(toast.closest(".psl-toast-notification-success")?.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
  });

  it("keeps Weekly Add open with the picks and shows the server's reason when the save is rejected", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      putResponse: () =>
        jsonResponse(
          { error: { code: "weekly_intake_window_closed", message: "This week's Weekly Add is closed." } },
          { status: 422 }
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    // The confirm step stays open with the server's reason, over Weekly Add and its picks (#361).
    const confirmDialog = await findStepDialog("Save Weekly Add");
    expect(confirmDialog).not.toBe(dialog);
    const alert = await within(confirmDialog).findByRole("alert");
    expect(alert.textContent).toBe("This week's Weekly Add is closed.");
    expect(screen.queryByText("Weekly Add saved", { exact: false })).toBeNull();
    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    expect((within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(
      true
    );
    expect((within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the server's reason when the week's Weekly Add is not open yet", async () => {
    const { dialog, user } = await openWeeklyAddVault({
      putResponse: () =>
        jsonResponse(
          { error: { code: "weekly_intake_not_open", message: "This week's Weekly Add is not open yet." } },
          { status: 422 }
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect((await within(await findStepDialog("Save Weekly Add")).findByRole("alert")).textContent).toBe("This week's Weekly Add is not open yet.");
  });

  it.each([
    {
      failure: "request validation",
      message: "Check the highlighted fields and try again.",
      putResponse: () =>
        jsonResponse({ error: { code: "validation_error", message: "Request validation failed." } }, { status: 422 })
    },
    {
      failure: "a network failure",
      message: "Weekly Add could not be saved.",
      putResponse: (): Response => {
        throw new TypeError("Failed to fetch");
      }
    }
  ])("keeps the server's text out of the Weekly Add error for $failure", async ({ message, putResponse }) => {
    const { dialog, user } = await openWeeklyAddVault({
      putResponse,
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect((await within(await findStepDialog("Save Weekly Add")).findByRole("alert")).textContent).toBe(message);
    expect((within(dialog).getByRole("checkbox", { name: "Select Lightning Bolt" }) as HTMLInputElement).checked).toBe(
      true
    );
  });

  it("shows the cards a Weekly Add saves in the open Season Pool and keeps the Decks pane", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool = { quantity: 0 };
    const { decksPanel, dialog, poolPanel, user } = await openWeeklyAddVault({
      pool,
      putResponse: () => {
        pool.quantity = 1;
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          })
        );
      },
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(await within(poolPanel).findByText("Your Season Pool is empty.")).toBeTruthy();
    // Import fills the profile Vault only, so the empty Season Pool doesn't offer it (#701).
    expect(within(poolPanel).queryByRole("button", { name: "Import cards" })).toBeNull();

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(await within(poolPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    // Only the pool data refreshes: the same Decks pane stays open beside it.
    expect(screen.getByRole("region", { name: "Season decks" })).toBe(decksPanel);
  });

  it("rechecks season ownership after a pool change when the pool list is unavailable", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let isBoltOwned = false;
    const checks: Array<Map<string, number>> = [];
    const { dialog, user } = await openWeeklyAddVault({
      deck: { copies: 1 },
      ownershipCheck: (init) => {
        checks.push(ownershipCheckDraft(init));
        return jsonResponse(
          ownershipCheckBody([
            ownershipCheckGroup(boltCard.id, boltCard.name, { total: 1, uncovered: isBoltOwned ? 0 : 1 })
          ])
        );
      },
      // The Season Pool list fails to load; the server's ownership check still answers.
      pool: {
        quantity: 0,
        hold: async () => jsonResponse({ error: { code: "server_error", message: "Pool unavailable." } }, { status: 500 })
      },
      putResponse: () => {
        isBoltOwned = true;
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          })
        );
      },
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(await screen.findByText("Ownership warning")).toBeTruthy();
    const checksBeforeSave = checks.length;

    // The save changes the pool but not the draft, and moves no deck copies.
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    expect(await screen.findByText(/^Weekly Add saved/)).toBeTruthy();

    await waitFor(() => {
      expect(screen.queryByText("Ownership warning")).toBeNull();
    });
    expect(checks.length).toBeGreaterThan(checksBeforeSave);
    expect(checks.at(-1)).toEqual(checks[0]);
  });

  it.each([
    {
      change: "lowers",
      poolAfterSave: 2,
      poolBeforeSave: 3,
      poolShows: (panel: HTMLElement) => within(panel).findByLabelText("2 cards in Lightning Bolt stack")
    },
    {
      change: "removes",
      poolAfterSave: 0,
      poolBeforeSave: 1,
      poolShows: (panel: HTMLElement) => within(panel).findByText("Your Season Pool is empty.")
    }
  ])("$change the card in the open Season Pool when a Weekly Add pick is taken out", async ({
    poolAfterSave,
    poolBeforeSave,
    poolShows
  }) => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool = { quantity: poolBeforeSave };
    const { dialog, poolPanel, user } = await openWeeklyAddVault({
      pool,
      putResponse: () => {
        pool.quantity = poolAfterSave;
        return jsonResponse(weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE));
      },
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], WEEKLY_ALLOWANCE)
    });
    expect(await within(poolPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(await poolShows(poolPanel)).toBeTruthy();
  });

  it("does not reload or change the Season Pool when a Weekly Add save fails", async () => {
    const pool = { quantity: 1 };
    const { dialog, fetchMock, poolPanel, user } = await openWeeklyAddVault({
      pool,
      putResponse: () =>
        jsonResponse(
          { error: { code: "weekly_intake_window_closed", message: "This week's Weekly Add is closed." } },
          { status: 422 }
        ),
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(await within(poolPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    const poolLoads = () =>
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/card-pools/user-1")).length;
    const poolLoadsBeforeSave = poolLoads();

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await within(await findStepDialog("Save Weekly Add")).findByRole("alert");

    expect(poolLoads()).toBe(poolLoadsBeforeSave);
    expect(within(poolPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  });

  it.each([
    { outcome: "loads", settle: (load: HeldPoolLoad) => load.release() },
    { outcome: "fails", settle: (load: HeldPoolLoad) => load.fail() }
  ])("keeps the newer Season Pool when an older Weekly Add reload $outcome after it", async ({ settle }) => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool: SeasonPoolFixture = { quantity: 1 };
    const poolAfterEachSave = [2, 3];
    const { dialog, poolPanel, user } = await openWeeklyAddVault({
      pool,
      putResponse: () => {
        pool.quantity = poolAfterEachSave.shift() ?? 0;
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          })
        );
      },
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(await within(poolPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    const heldLoads = holdPoolLoads(pool);

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => expect(heldLoads).toHaveLength(1));
    // A second save of the same week starts a second reload while the first is still out.
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    const reopenedDialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(reopenedDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => expect(heldLoads).toHaveLength(2));

    await settlePoolLoads(() => heldLoads[1]!.release());
    expect(await within(poolPanel).findByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();
    await settlePoolLoads(() => settle(heldLoads[0]!));

    expect(within(poolPanel).getByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();
    expect(within(poolPanel).queryByText("We could not load this Season Pool.")).toBeNull();
  });

  it("shows the saved Weekly Add in a Season Pool whose first load was still out when the save landed", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool: SeasonPoolFixture = { quantity: 1 };
    const heldLoads = holdPoolLoads(pool);
    const { dialog, poolPanel, user } = await openWeeklyAddVault({
      pool,
      putResponse: () => {
        pool.quantity = 2;
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          })
        );
      },
      submission: weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
    });
    expect(heldLoads).toHaveLength(1);
    expect(within(poolPanel).getByText("Loading Season Pool.")).toBeTruthy();

    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText("Weekly Add saved: 1 of 6 cards for Pre-Week 1");
    // The first load answers with the pre-save pool, then whatever the save started answers.
    await settlePoolLoads(() => heldLoads[0]!.release());
    await settlePoolLoads(() => heldLoads.slice(1).forEach((load) => load.release()));

    expect(await within(poolPanel).findByLabelText("2 cards in Lightning Bolt stack")).toBeTruthy();
  });

  it("names the deck copies a save replaced or removed, and reloads the Season Pool and the open deck", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { dialog, fetchMock, poolPanel, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: () => {
        // The save took one Lightning Bolt out of the pool, and so out of the deck.
        pool.quantity = 1;
        deck.copies = 1;
        return jsonResponse({
          ...weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          }),
          deck_changes: [
            seasonDeckChange("replaced", "Serra Angel", "serra-angel-new"),
            seasonDeckChange("removed", "Lightning Bolt", null)
          ]
        });
      },
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
        ...EMPTY_WEEK_ALLOWANCE,
        submitted_cards: 2,
        remaining_cards: 4
      })
    });
    const deckLoads = () =>
      fetchMock.mock.calls.filter(([input]) =>
        requestUrl(input).pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")
      ).length;
    expect(deckLoads()).toBe(1);

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(
      await screen.findByText(
        "Weekly Add saved: 1 of 6 cards for Pre-Week 1. Replaced 1 Serra Angel with its new version in Deck X. " +
          "Removed 1 Lightning Bolt from Deck X: it's no longer in your pool."
      )
    ).toBeTruthy();
    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    expect(await within(within(deckPanel).getByRole("list", { name: "Deck status" })).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(deckLoads()).toBe(2);
    await waitFor(() => {
      expect(within(poolPanel).queryByLabelText("2 cards in Lightning Bolt stack")).toBeNull();
    });
    expect(within(poolPanel).getAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(1);
  });

  it("opens Weekly Add in its own window, and reloads the Season Pool, its decks and the allowance when it saves", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);
    const { fetchMock, user, weeklyAddButton } = await mountWeeklyAddVault({
      deck,
      pool,
      submission: TWO_BOLTS_SUBMISSION
    });
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const submissionLoads = () =>
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          requestUrl(input).pathname.endsWith("/card-pool/weekly-submission") && init?.method !== "PUT"
      ).length;

    await user.click(weeklyAddButton);
    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=1",
      "psl-weekly-add",
      "popup,width=1440,height=900"
    );
    expect(opened.focus).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // The window saves, which takes a Lightning Bolt out of the pool and out of Deck X, and says so.
    pool.quantity = 1;
    deck.copies = 1;
    const loadsBefore = submissionLoads();
    const weeklyAddWindow = new BroadcastChannel("psl");
    weeklyAddWindow.postMessage({ deckIds: ["season-deck-1"], from: "weekly-add-window", seasonId: "season-2", type: "season-pool-changed" });
    weeklyAddWindow.postMessage({ deckIds: ["season-deck-1"], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });

    const deckStatus = within(screen.getByRole("region", { name: "Deck X" })).getByRole("list", { name: "Deck status" });
    expect(await within(deckStatus).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    await waitFor(() => {
      expect(within(poolPanel).queryByLabelText("2 cards in Lightning Bolt stack")).toBeNull();
    });
    await waitFor(() => expect(submissionLoads()).toBe(loadsBefore + 1));
    weeklyAddWindow.close();
  });

  it("shows the in-page Weekly Add with a note when the browser blocks its window", async () => {
    const { dialog } = await openWeeklyAddVault({ submission: TWO_BOLTS_SUBMISSION });

    expect(within(dialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();
  });

  // Pre-Week 1 locks when round 1 ends, not when a next match starts (#527).
  it("opens a locked Pre-Week 1 read-only in its window, saying Week 1 is over", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "foil", quantity: 2 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 2,
            remaining_cards: 4,
            open_weeks: [],
            locked_weeks: [{ week_number: 1, submitted_cards: 2 }]
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );

    expect(await screen.findByText("Locked: Week 1 is over")).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toBe("2 × Lightning Bolt (Foil)");
    expect(screen.queryByText(/your next match has started/)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Select Lightning Bolt" })).toBeNull();
    expect(screen.queryByRole("button", { name: SAVE_WEEKLY_ADD })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  });

  it("shows Weekly Add alone in its window, which warns about unsaved picks and tells other pages about a save", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(
          init?.method === "PUT"
            ? {
                ...weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
                  ...EMPTY_WEEK_ALLOWANCE,
                  submitted_cards: 1,
                  remaining_cards: 5
                }),
                deck_changes: [seasonDeckChange("removed", "Lightning Bolt", null)]
              }
            : weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const otherPage = new BroadcastChannel("psl");
    const heard = vi.fn();
    otherPage.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => otherPage.close());
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();
    const closeWithWarning = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    render(
      <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );

    expect(await screen.findByRole("heading", { level: 1, name: "Weekly Add" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Weekly Add · Pre-Week 1 · PSL"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(await screen.findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();
    expect(closeWithWarning()).toBe(false);
    // The window hosts its own Import.
    await user.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByRole("dialog", { name: "Import cards" })).toBeTruthy();
    expect(window.open).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close import" }));

    await user.click(await screen.findByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(closeWithWarning()).toBe(true);
    await user.click(screen.getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(await screen.findByText(/^Weekly Add saved: 1 of 6 cards for Pre-Week 1\./)).toBeTruthy();
    await waitFor(() => {
      expect(heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckIds: ["season-deck-1"], seasonId: "season-1", type: "season-pool-changed" })
      );
    });
    // The window stays open on the saved picks, which close without a warning; Cancel closes it.
    expect(screen.getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(closeWithWarning()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalled();
  });

  it("keeps a Weekly Add window on saves made elsewhere: clean picks follow them, unsaved picks stay", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let served = weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(served);
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const submissionLoads = () =>
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/card-pool/weekly-submission")).length;
    const otherPage = new BroadcastChannel("psl");
    onTestFinished(() => otherPage.close());
    const user = userEvent.setup();

    render(
      <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );
    expect(await screen.findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();
    expect(screen.getByText(/^0 cards · /)).toBeTruthy();

    // Another page saved a Lightning Bolt for this week; another season's save changes nothing here.
    served = weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
      ...EMPTY_WEEK_ALLOWANCE,
      submitted_cards: 1,
      remaining_cards: 5
    });
    const loadsBefore = submissionLoads();
    otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-2", type: "season-pool-changed" });
    otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    expect(await screen.findByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(screen.getByText(/^1 card · /)).toBeTruthy();
    expect(submissionLoads()).toBe(loadsBefore + 1);

    // Unsaved picks (the Lightning Bolt taken out) stay through the next save elsewhere; its allowance shows.
    await user.click(await screen.findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await confirmStep(user, "Remove pick");
    expect(screen.getByText(/^0 cards · /)).toBeTruthy();
    served = weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
      ...EMPTY_WEEK_ALLOWANCE,
      allowance_cards: 8,
      submitted_cards: 2,
      remaining_cards: 6
    });
    otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    expect(await screen.findByText(weeklyAddStat("This week 0 of 8 used"))).toBeTruthy();
    expect(screen.getByText(/^0 cards · /)).toBeTruthy();
  });

  it("keeps a Weekly Add window's own save when a refresh sent before it answers after it", async () => {
    const window = mountHeldWeeklyAddWindow();
    expect(await screen.findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();

    // Another page's save starts a refresh, which answers with the picks as they stood: none.
    window.holdLoads();
    window.otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    await waitFor(() => expect(window.heldLoads).toHaveLength(1));
    await window.user.click(await screen.findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await window.user.click(screen.getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(window.user, "Save Weekly Add");
    expect(await screen.findByText(/^Weekly Add saved: 1 of 6 cards/)).toBeTruthy();
    expect(screen.getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();

    await act(async () => {
      window.heldLoads[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(screen.getByText(/^1 card · /)).toBeTruthy();
  });

  it("keeps the newer of two Weekly Add refreshes when the older one answers last", async () => {
    const window = mountHeldWeeklyAddWindow();
    expect(await screen.findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();

    window.holdLoads();
    window.serve(1);
    window.otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    await waitFor(() => expect(window.heldLoads).toHaveLength(1));
    window.serve(2);
    window.otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    await waitFor(() => expect(window.heldLoads).toHaveLength(2));

    window.heldLoads[1]?.();
    expect(await screen.findByText(weeklyAddStat("This week 2 of 6 used"))).toBeTruthy();
    await act(async () => {
      window.heldLoads[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText(weeklyAddStat("This week 2 of 6 used"))).toBeTruthy();
    expect(screen.getByText(/^2 cards · /)).toBeTruthy();
  });

  it("keeps a Weekly Add window's own save when its first load answers after a refresh and the save", async () => {
    const window = mountHeldWeeklyAddWindow({ holdFirstLoad: true });
    await waitFor(() => expect(window.heldLoads).toHaveLength(1));

    // Another page's save starts a refresh, which answers first; the player then picks and saves.
    window.otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    await waitFor(() => expect(window.heldLoads).toHaveLength(2));
    window.heldLoads[1]?.();
    expect(await screen.findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();
    await window.user.click(await screen.findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await window.user.click(screen.getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(window.user, "Save Weekly Add");
    expect(await screen.findByText(/^Weekly Add saved: 1 of 6 cards/)).toBeTruthy();

    await act(async () => {
      window.heldLoads[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(screen.getByText(/^1 card · /)).toBeTruthy();
  });

  it("shows no load error in the open in-page Weekly Add when a week's first load fails after a refresh", async () => {
    const openWeeks = [1, 2].map((week_number) => ({
      week_number,
      closes_at: "2026-06-09T04:00:00Z",
      closes_with: week_number === 1 ? "round_end" : "agreed_date",
      eligible: true,
      submitted_cards: 0
    }));
    let failNextLoad = false;
    const failHeldLoads: Array<() => void> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: null, weeklyAddCurrentWeek: 2 });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        if (failNextLoad) {
          failNextLoad = false;
          return new Promise<Response>((_resolve, reject) => {
            failHeldLoads.push(() => reject(new TypeError("Failed to fetch")));
          });
        }
        const week = Number(url.searchParams.get("week_number"));
        return jsonResponse(weeklySubmissionEnvelope([], { ...EMPTY_WEEK_ALLOWANCE, open_weeks: openWeeks, week_number: week }));
      }
      return vaultRouteFetch()(input, init);
    }) as unknown as typeof fetch;
    const otherPage = new BroadcastChannel("psl");
    onTestFinished(() => otherPage.close());
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false"));
    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();

    // Pre-Week 1's first load is held, to fail; another page's save meanwhile starts a refresh, which answers.
    failNextLoad = true;
    await user.selectOptions(within(dialog).getByLabelText("Week"), "1");
    await waitFor(() => expect(failHeldLoads).toHaveLength(1));
    expect(within(dialog).queryByText(weeklyAddStat("This week 0 of 6 used"))).toBeNull();
    otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();

    await act(async () => {
      failHeldLoads[0]?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryByText("Weekly Add status is unavailable.")).toBeNull();
    expect(within(dialog).getByText(weeklyAddStat("This week 0 of 6 used"))).toBeTruthy();
  });

  it("keeps unsaved picks in the open in-page Weekly Add when a save elsewhere changes its allowance", async () => {
    const served = { ...TWO_BOLTS_SUBMISSION };
    const { dialog, user } = await openWeeklyAddVault({ submission: served });
    expect(await within(dialog).findByText(weeklyAddStat("This week 2 of 6 used"))).toBeTruthy();
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await confirmStep(user, "Remove pick");
    expect(within(dialog).getByText(/^0 cards · /)).toBeTruthy();

    served.submission = weeklySubmissionEnvelope([{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity: 3 }], {
      ...EMPTY_WEEK_ALLOWANCE,
      allowance_cards: 8,
      submitted_cards: 3,
      remaining_cards: 5
    }).submission;
    const weeklyAddWindow = new BroadcastChannel("psl");
    onTestFinished(() => weeklyAddWindow.close());
    weeklyAddWindow.postMessage({ deckIds: [], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });

    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 8 used"))).toBeTruthy();
    expect(within(dialog).getByText(/^0 cards · /)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
  });

  it("keeps the picks when a save is refused as stale, until the player loads the saved ones (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    // Another device saves the week, which this page hears nothing about.
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    await page.save();

    const step = await findStepDialog("Save Weekly Add");
    expect((await within(step).findByRole("alert")).textContent).toBe("The picks changed.");
    const note = await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE);
    expect(note.getAttribute("role")).toBe("status");
    await page.user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
    expect(page.savedNames()).toEqual(["Lightning Bolt", "Counterspell"]);

    await page.user.click(within(page.weeklyAdd).getByRole("button", { name: "Load saved picks" }));
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
    expect(within(page.weeklyAdd).queryByText(STALE_PICKS_NOTE)).toBeNull();
    expect(document.activeElement).toBe(page.weeklyAdd);

    // Each save sends the version its picks were built on: the loaded ones, then the last save's own.
    await page.select("Ornithopter");
    await page.save();
    expect(await screen.findByText(/^Weekly Add saved: 3 of 6 cards/)).toBeTruthy();
    stepPick(page.weeklyAdd, "Ornithopter", 1);
    await page.save();
    expect(await screen.findByText(/^Weekly Add saved: 4 of 6 cards/)).toBeTruthy();
    expect(page.savedNames()).toEqual(["Lightning Bolt", "Counterspell", "Ornithopter"]);
  });

  it("does not let a refresh make unsaved picks built on older ones look current (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.announce();

    expect(await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE)).toBeTruthy();
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
    await page.save();

    expect(await within(await findStepDialog("Save Weekly Add")).findByRole("alert")).toBeTruthy();
    expect(page.sentVersions).toEqual(["lightning-bolt-m10-146 nonfoil 1"]);
    expect(page.savedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
  });

  it("follows a save elsewhere with no unsaved picks, and builds the next save on it (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow();
    page.saveElsewhere("Counterspell");
    page.announce();
    await within(page.weeklyAdd).findByText(/^1 card · /);
    expect(within(page.weeklyAdd).queryByRole("button", { name: "Load saved picks" })).toBeNull();

    await page.select("Ornithopter");
    await page.save();

    expect(await screen.findByText(/^Weekly Add saved: 2 of 6 cards/)).toBeTruthy();
    expect(page.savedNames()).toEqual(["Counterspell", "Ornithopter"]);
  });

  it("refuses the picks an open save step was asked about once a refresh replaced them (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.user.click(within(page.weeklyAdd).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await findStepDialog("Save Weekly Add");
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.announce();
    await within(page.weeklyAdd).findByText(/^2 cards · /);

    await confirmStep(page.user, "Save Weekly Add");

    expect(await within(await findStepDialog("Save Weekly Add")).findByRole("alert")).toBeTruthy();
    expect(page.savedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
  });

  it("drops the offer to load the saved picks when the week locks, and keeps the focus in the Weekly Add (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.announce();
    (await within(page.weeklyAdd).findByRole("button", { name: "Load saved picks" })).focus();

    page.lockWeek();
    page.announce();

    expect(await within(page.weeklyAdd).findByText(/^Your changes to these picks aren't saved/)).toBeTruthy();
    expect(within(page.weeklyAdd).queryByRole("button", { name: "Load saved picks" })).toBeNull();
    expect(document.activeElement).toBe(page.weeklyAdd);
  });

  it("removes nothing when a refresh changed the pick its Remove step is about, until the player asks again (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    const remove = within(page.weeklyAdd).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" });
    await page.user.click(remove);
    const step = await findStepDialog("Remove pick");
    page.saveElsewhere(["Lightning Bolt", 2]);
    page.announce();
    await within(page.weeklyAdd).findByText(/^2 cards · /);

    await confirmStep(page.user, "Remove pick");

    expect((await within(step).findByRole("alert")).textContent).toBe(PICK_CHANGED_ERROR);
    expect(weeklyAddPickRows(page.weeklyAdd)).toEqual([["2", "Lightning Bolt", "M10", "nonfoil"]]);
    await page.user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(remove);

    await page.user.click(remove);
    await confirmStep(page.user, "Remove pick");
    expect(await within(page.weeklyAdd).findByText("No cards picked yet.")).toBeTruthy();
  });

  it("removes nothing when a refresh added a finish of the card its tile's Remove step is about (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Lightning Bolt");
    const step = await findStepDialog("Remove pick");
    page.saveElsewhere("Lightning Bolt", ["Lightning Bolt", 1, "foil"]);
    page.announce();
    await within(page.weeklyAdd).findByText(/^2 cards · /);

    await confirmStep(page.user, "Remove pick");

    expect((await within(step).findByRole("alert")).textContent).toBe(PICK_CHANGED_ERROR);
    expect(weeklyAddPickRows(page.weeklyAdd)).toEqual([
      ["1", "Lightning Bolt", "M10", "nonfoil"],
      ["1", "Lightning Bolt", "M10", "foil"]
    ]);
    await page.user.click(within(step).getByRole("button", { name: "Cancel" }));

    await page.select("Lightning Bolt");
    await confirmStep(page.user, "Remove pick");
    expect(await within(page.weeklyAdd).findByText("No cards picked yet.")).toBeTruthy();
  });

  it("says so when a refresh took out the pick its Remove step is about, and keeps the focus in the Weekly Add (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.user.click(within(page.weeklyAdd).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" }));
    const step = await findStepDialog("Remove pick");
    page.saveElsewhere("Counterspell");
    page.announce();
    await waitFor(() => expect(page.pickedNames()).toEqual(["Counterspell"]));

    await confirmStep(page.user, "Remove pick");

    expect((await within(step).findByRole("alert")).textContent).toBe(PICK_CHANGED_ERROR);
    await page.user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(page.pickedNames()).toEqual(["Counterspell"]);
    expect(document.activeElement).toBe(page.weeklyAdd);
  });

  it("removes the pick its Remove step is about when a refresh changed only other picks (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.user.click(within(page.weeklyAdd).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" }));
    await findStepDialog("Remove pick");
    page.saveElsewhere(["Lightning Bolt", 1, "foil"], "Lightning Bolt", "Counterspell");
    page.announce();
    await within(page.weeklyAdd).findByText(/^3 cards · /);

    await confirmStep(page.user, "Remove pick");
    expect(await screen.findByText("Pick removed from Weekly Add. Save Weekly Add to keep this.")).toBeTruthy();

    expect(weeklyAddPickRows(page.weeklyAdd).map(([copies, name, , finish]) => [copies, name, finish])).toEqual([
      ["1", "Lightning Bolt", "foil"],
      ["1", "Counterspell", "nonfoil"]
    ]);
    await page.save();
    expect(await screen.findByText(/^Weekly Add saved: 2 of 6 cards/)).toBeTruthy();
  });

  it("takes a pick with no copies as removed when a refresh dropped its row first (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    stepPick(page.weeklyAdd, "Ornithopter", -1);
    await page.user.click(within(page.weeklyAdd).getByRole("button", { name: "Remove Ornithopter from Weekly Add" }));
    await findStepDialog("Remove pick");
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.announce();
    await waitFor(() => expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]));

    await confirmStep(page.user, "Remove pick");

    expect(await screen.findByText("Pick removed from Weekly Add. Save Weekly Add to keep this.")).toBeTruthy();
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
  });

  it("builds on the saved picks once another window saved the same ones as these (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.saveElsewhere("Lightning Bolt", "Ornithopter");
    page.announce();
    // Both picks are saved now, so none of them counts on top of the season's saved cards.
    await within(page.weeklyAdd).findByText(weeklyAddStat("Season 0 of 84 used"));

    stepPick(page.weeklyAdd, "Ornithopter", 1);
    expect(within(page.weeklyAdd).queryByText(STALE_PICKS_NOTE)).toBeNull();
    await page.save();

    expect(await screen.findByText(/^Weekly Add saved: 3 of 6 cards/)).toBeTruthy();
    expect(page.sentVersions).toEqual(["lightning-bolt-m10-146 nonfoil 1, ornithopter-m10-221 nonfoil 1"]);
  });

  it("builds on the saved picks once the player's changes match them (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.saveElsewhere("Lightning Bolt", ["Ornithopter", 2]);
    page.announce();
    await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE);

    stepPick(page.weeklyAdd, "Ornithopter", 1);
    expect(within(page.weeklyAdd).queryByText(STALE_PICKS_NOTE)).toBeNull();
    stepPick(page.weeklyAdd, "Ornithopter", 1);
    expect(within(page.weeklyAdd).queryByText(STALE_PICKS_NOTE)).toBeNull();
    await page.save();

    expect(await screen.findByText(/^Weekly Add saved: 4 of 6 cards/)).toBeTruthy();
    expect(page.sentVersions).toEqual(["lightning-bolt-m10-146 nonfoil 1, ornithopter-m10-221 nonfoil 2"]);
  });

  it("reads the saved picks again after a refused save could not, and keeps the player's until they load them (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.beforeReads(failRead);
    await page.save();

    const note = await within(page.weeklyAdd).findByText(FAILED_READ_NOTE);
    expect(note.getAttribute("role")).toBe("status");
    await page.user.click(within(await findStepDialog("Save Weekly Add")).getByRole("button", { name: "Cancel" }));
    const button = within(page.weeklyAdd).getByRole("button", { name: "Try again" });
    const readsBefore = page.reads();
    await page.user.click(button);
    await waitFor(() => expect(page.reads()).toBe(readsBefore + 1));
    expect(note.textContent).toBe(FAILED_READ_NOTE);

    page.beforeReads(() => undefined);
    await page.user.click(button);
    expect(await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE)).toBe(note);
    expect(button.textContent).toBe("Load saved picks");
    expect(document.activeElement).toBe(button);
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
    expect(page.sentVersions).toHaveLength(1);

    await page.user.click(button);
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
    expect(within(page.weeklyAdd).queryByRole("status")).toBeNull();
    expect(page.sentVersions).toHaveLength(1);
  });

  it("does not load the saved picks on the second click of a double-click on Try again (#809)", async () => {
    const { button, page } = await openWeeklyAddWithFailedRead();
    fireEvent.click(button, { detail: 1 });
    await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE);
    fireEvent.click(button, { detail: 2 });
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
    expect(button.textContent).toBe("Load saved picks");

    fireEvent.click(button, { detail: 1 });
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
  });

  it("does not load the saved picks while Enter is still held from Try again (#809)", async () => {
    const { button, page } = await openWeeklyAddWithFailedRead();
    button.focus();
    await page.user.keyboard("{Enter>}");
    await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE);
    // As a browser does: each repeated Enter clicks the focused button, unless its keydown is prevented.
    if (fireEvent.keyDown(button, { code: "Enter", key: "Enter", repeat: true })) {
      fireEvent.click(button, { detail: 0 });
    }
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
    expect(button.textContent).toBe("Load saved picks");
    expect(document.activeElement).toBe(button);

    await page.user.keyboard("{/Enter}{Enter}");
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Counterspell"]);
    expect(page.sentVersions).toHaveLength(1);
  });

  it("keeps the failed-read note through a refresh sent before the save was refused, but not a later one (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    let answerRefresh = () => undefined as void;
    page.beforeReads(() => new Promise<void>((resolve) => (answerRefresh = resolve)));
    const readsBefore = page.reads();
    page.announce();
    await waitFor(() => expect(page.reads()).toBe(readsBefore + 1));
    page.saveElsewhere("Lightning Bolt", "Counterspell");
    page.beforeReads(failRead);
    await page.save();
    await within(page.weeklyAdd).findByText(FAILED_READ_NOTE);

    await act(async () => answerRefresh());
    expect(within(page.weeklyAdd).getByText(FAILED_READ_NOTE)).toBeTruthy();

    page.beforeReads(() => undefined);
    page.announce();
    expect(await within(page.weeklyAdd).findByText(STALE_PICKS_NOTE)).toBeTruthy();
  });

  it("drops the failed-read note once a save goes through or the week changes (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    page.openWeeks(1, 2);
    page.announce();
    await within(page.weeklyAdd).findByRole("option", { name: /^Week 1/ });
    const refuse = async () => {
      page.saveElsewhere("Counterspell");
      await page.save();
      await within(page.weeklyAdd).findByText(FAILED_READ_NOTE);
    };
    page.beforeReads(failRead);
    await page.select("Ornithopter");
    await refuse();
    // The other device put back the picks these were built on.
    page.saveElsewhere("Lightning Bolt");
    await confirmStep(page.user, "Save Weekly Add");
    expect(await screen.findByText(/^Weekly Add saved: 2 of 6 cards/)).toBeTruthy();
    expect(within(page.weeklyAdd).queryByText(FAILED_READ_NOTE)).toBeNull();

    stepPick(page.weeklyAdd, "Ornithopter", 1);
    await refuse();
    await page.user.click(within(await findStepDialog("Save Weekly Add")).getByRole("button", { name: "Cancel" }));
    page.beforeReads(() => undefined);
    await page.user.selectOptions(within(page.weeklyAdd).getByRole("combobox", { name: "Week" }), "2");
    await confirmStep(page.user, "Switch without saving");
    await waitFor(() => expect(page.pickedNames()).toEqual(["Counterspell"]));
    expect(within(page.weeklyAdd).queryByText(FAILED_READ_NOTE)).toBeNull();
  });

  it("says nothing when a refresh with unsaved picks fails and no save was refused (#809)", async () => {
    const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
    await page.select("Ornithopter");
    page.beforeReads(failRead);
    const readsBefore = page.reads();
    page.announce();
    await waitFor(() => expect(page.reads()).toBe(readsBefore + 1));
    await act(async () => undefined);

    expect(within(page.weeklyAdd).queryByText(FAILED_READ_NOTE)).toBeNull();
    expect(page.pickedNames()).toEqual(["Lightning Bolt", "Ornithopter"]);
  });

  it("shows a Weekly Add save as saved when other windows cannot be told, with a note that they may not update", async () => {
    // No BroadcastChannel, and storage refuses the message, as a full or denied localStorage does.
    vi.stubGlobal("BroadcastChannel", undefined);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const setItem = Storage.prototype.setItem;
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === "psl") {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        setItem.call(this, key, value);
      });
    onTestFinished(() => refuse.mockRestore());
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(
          init?.method === "PUT"
            ? {
                ...weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
                  ...EMPTY_WEEK_ALLOWANCE,
                  submitted_cards: 1,
                  remaining_cards: 5
                }),
                deck_changes: []
              }
            : weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE)
        );
      }
      return vaultRouteFetch()(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    render(
      <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );
    await user.click(await screen.findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(screen.getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(
      await screen.findByText(
        "Weekly Add saved: 1 of 6 cards for Pre-Week 1. Other open PSL windows may not show this change until you reload them."
      )
    ).toBeTruthy();
    expect(screen.getByText(weeklyAddStat("This week 1 of 6 used"))).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the reloaded deck when the deck load sent before a Weekly Add save answers after it", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION
    });
    expect(heldLoads).toHaveLength(1);

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => expect(heldLoads).toHaveLength(2));
    await settlePoolLoads(() => heldLoads[1]!.release());
    const status = within(screen.getByRole("region", { name: "Deck X" })).getByRole("list", { name: "Deck status" });
    expect(await within(status).findByText(deckCount("1 of 40 cards"))).toBeTruthy();

    // The older load answers last, with the deck as it was before the save: the reloaded deck stays.
    await settlePoolLoads(() => heldLoads[0]!.release());
    expect(within(status).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
  });

  it("keeps a deck a Weekly Add save changes while the deck's own save is out, and loads it again once that save answers", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { dialog, fetchMock, poolPanel, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    const deckStatus = () => within(deckPanel).getByRole("list", { name: "Deck status" });

    // Deck X gets a third pooled Lightning Bolt and saves it; the save waits.
    await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckStatus()).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    const deckSave = holdSave(fetchMock, "/seasons/season-1/decks/season-deck-1/cards");
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(deckSave.answer).toBeDefined());

    // A Weekly Add save takes a Lightning Bolt out of Deck X, which keeps its draft and is marked.
    const heldLoads = holdDeckLoads(deck);
    const reopened = await reopenWeeklyAdd(user);
    await user.click(within(reopened).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    expect(await within(deckPanel).findByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
    expect(within(deckStatus()).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus()).getByText("Unsaved changes")).toBeTruthy();
    expect(heldLoads).toHaveLength(0);

    // The deck save answers with the deck from before the Weekly Add, so the deck loads again.
    await settlePoolLoads(() => deckSave.answer?.(jsonResponse(seasonDeckDetailEnvelope(3))));
    expect(await screen.findByText("Deck saved.")).toBeTruthy();
    expect(within(deckStatus()).queryByText("Unsaved changes")).toBeNull();
    await waitFor(() => expect(heldLoads).toHaveLength(1));

    await settlePoolLoads(() => heldLoads[0]!.release());
    expect(await within(deckStatus()).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus()).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
  });

  it("sends no load for a closed deck a Weekly Add save changes, until the deck's own save answers", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { dialog, fetchMock, poolPanel, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    const deckXLoads = () =>
      fetchMock.mock.calls.filter(([input]) =>
        requestUrl(input).pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")
      ).length;
    const openDeckFromDeckHome = async (name: string) => {
      await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
      await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}.*cards`) }));
      return screen.findByRole("region", { name });
    };

    // Deck X gets a third pooled Lightning Bolt and saves it; the save waits.
    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckPanel).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    const deckSave = holdSave(fetchMock, "/seasons/season-1/decks/season-deck-1/cards");
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(deckSave.answer).toBeDefined());

    // With Deck Y open, a Weekly Add save takes a Lightning Bolt out of Deck X, which keeps its draft.
    await openDeckFromDeckHome("Deck Y");
    const reopened = await reopenWeeklyAdd(user);
    await user.click(within(reopened).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);
    const loadsBeforeReopen = deckXLoads();

    // Reopened while its own save is out, Deck X shows the draft that save sent.
    const draftPanel = await openDeckFromDeckHome("Deck X");
    expect(within(draftPanel).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(deckXLoads()).toBe(loadsBeforeReopen);
    await settlePoolLoads(() => deckSave.answer?.(jsonResponse(seasonDeckDetailEnvelope(3))));
    expect(await screen.findByText("Deck saved.")).toBeTruthy();

    // Once the save answered, Deck X loaded again, once, as the server now holds it.
    const reloadedPanel = await openDeckFromDeckHome("Deck X");
    expect(await within(reloadedPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(deckXLoads()).toBe(loadsBeforeReopen + 1);
  });

  it("keeps the deck reload loading, with no error, when the deck load sent before the save fails late", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION
    });
    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    const deckLoadError = () => screen.queryByText("The request could not be completed. Please try again.");

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => expect(heldLoads).toHaveLength(2));
    await settlePoolLoads(() => heldLoads[0]!.fail());

    expect(within(deckPanel).getByText("Loading deck.")).toBeTruthy();
    expect(deckLoadError()).toBeNull();
    await settlePoolLoads(() => heldLoads[1]!.release());
    const status = within(deckPanel).getByRole("list", { name: "Deck status" });
    expect(await within(status).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(deckLoadError()).toBeNull();
  });

  it("loads a deck again on reopen when its load sent before a Weekly Add save answers while another deck is open", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });
    expect(heldLoads).toHaveLength(1);

    // Deck X is still loading when Deck Y opens and the save changes Deck X.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck Y.*cards/ }));
    await screen.findByRole("region", { name: "Deck Y" });
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    const reopenedDialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(reopenedDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);

    // The older load answers with Deck X as it was before the save; reopening Deck X loads it again.
    await settlePoolLoads(() => heldLoads[0]!.release());
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    await waitFor(() => expect(heldLoads).toHaveLength(2));
    await settlePoolLoads(() => heldLoads[1]!.release());

    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    const status = within(deckPanel).getByRole("list", { name: "Deck status" });
    expect(await within(status).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(status).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText("Loading deck.")).toBeNull();
  });

  it("stops showing an already loaded deck as loading when a Weekly Add save makes another deck's load stale", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });

    // Deck Y loads, then Deck X loads again while the already loaded Deck Y is open.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck Y.*cards/ }));
    await screen.findByText("Empty deck");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    await waitFor(() => expect(heldLoads).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck Y.*cards/ }));
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    const reopenedDialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(reopenedDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);
    // Deck X's loads answer after the save made them stale.
    await settlePoolLoads(() => heldLoads.forEach((load) => load.release()));

    const deckPanel = screen.getByRole("region", { name: "Deck Y" });
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByText("Loading deck.")).toBeNull();
  });

  it("stops showing a newly created deck as loading when a Weekly Add save makes another deck's load stale", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION
    });

    // Deck X is still loading when Deck C is created and the save changes Deck X.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await createEmptySeasonDeck(user, "Deck C");
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    const reopenedDialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(reopenedDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);
    await settlePoolLoads(() => heldLoads[0]!.release());

    const deckPanel = screen.getByRole("region", { name: "Deck C" });
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByText("Loading deck.")).toBeNull();
    expect(screen.queryByText("The request could not be completed. Please try again.")).toBeNull();
  });

  it("keeps the open deck loading after a Weekly Add save that changes another deck, until its own load answers", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: () =>
        jsonResponse({
          ...TWO_BOLTS_SUBMISSION,
          deck_changes: [
            { ...seasonDeckChange("replaced", "Serra Angel", "serra-angel-new"), deck_id: "season-deck-2", deck_name: "Deck Y" }
          ]
        }),
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });
    const deckPanel = screen.getByRole("region", { name: "Deck X" });

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);

    expect(within(deckPanel).getByText("Loading deck.")).toBeTruthy();
    await settlePoolLoads(() => heldLoads[0]!.release());
    expect(await within(within(deckPanel).getByRole("list", { name: "Deck status" })).findByText(deckCount("2 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText("Loading deck.")).toBeNull();
    expect(heldLoads).toHaveLength(1);
  });

  it("stops showing a deck as loading when a Weekly Add save makes the only deck load stale while no deck is open", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const heldLoads = holdDeckLoads(deck);
    const { dialog, user } = await openWeeklyAddVault({
      deck,
      pool,
      putResponse: saveRemovingABolt(pool, deck),
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });

    // Deck Y loads, then Deck X loads again; deleting the open Deck C leaves no deck open.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck Y.*cards/ }));
    await screen.findByText("Empty deck");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    await waitFor(() => expect(heldLoads).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await createEmptySeasonDeck(user, "Deck C");
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(screen.getByRole("button", { name: "Delete Deck C" }));
    await user.click(within(screen.getByRole("dialog", { name: "Delete Deck C" })).getByRole("button", { name: "Delete deck" }));
    await screen.findByText("Deck deleted.");
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    const reopenedDialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(reopenedDialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);
    await settlePoolLoads(() => heldLoads.forEach((load) => load.release()));
    await user.click(await screen.findByRole("button", { name: /^Deck Y.*cards/ }));

    const deckPanel = screen.getByRole("region", { name: "Deck Y" });
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByText("Loading deck.")).toBeNull();
  });

  it("keeps a deck's unsaved edits when a Weekly Add save changes it, says so, and reloads it on Reload (#534)", async () => {
    const pool: SeasonPoolFixture = { quantity: 2 };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { dialog, fetchMock, poolPanel, user } = await openWeeklyAddVault({
      deck,
      pool,
      // The save takes a Lightning Bolt out of the pool and Deck X, and changes Deck Y.
      putResponse: () => {
        pool.quantity -= 1;
        deck.copies -= 1;
        return jsonResponse({
          ...weeklySubmissionEnvelope([{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          }),
          deck_changes: [
            seasonDeckChange("removed", "Lightning Bolt", null),
            { ...seasonDeckChange("replaced", "Serra Angel", "serra-angel-new"), deck_id: "season-deck-2", deck_name: "Deck Y" }
          ]
        });
      },
      submission: TWO_BOLTS_SUBMISSION,
      withDeckY: true
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    const loadsOf = (deckId: string) =>
      fetchMock.mock.calls.filter(([input]) =>
        requestUrl(input).pathname.endsWith(`/seasons/season-1/decks/user-1/${deckId}`)
      ).length;
    const openDeckFromDeckHome = async (name: string) => {
      await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
      await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}.*cards`) }));
      return screen.findByRole("region", { name });
    };

    // Deck X gets a third Lightning Bolt, unsaved; Deck Y loads with no edits.
    let deckX = screen.getByRole("region", { name: "Deck X" });
    await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }), deckX);
    expect(await within(deckX).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    await openDeckFromDeckHome("Deck Y");
    await waitFor(() => expect(loadsOf("season-deck-2")).toBe(1));
    deckX = await openDeckFromDeckHome("Deck X");

    const reopened = await reopenWeeklyAdd(user);
    await user.click(within(reopened).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await screen.findByText(/^Weekly Add saved/);
    const deckXLoads = loadsOf("season-deck-1");

    // Deck X keeps its edits and says the Weekly Add changed it.
    expect(await within(deckX).findByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
    expect(within(deckX).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(deckX).getByText("Unsaved changes")).toBeTruthy();

    // Leaving still warns about them.
    await user.click(screen.getByRole("link", { name: "Back to season page" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to Deck X. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));

    // Deck Y, with no edits, loads what the Weekly Add saved when it opens, as before (#385); Deck X does not load.
    await openDeckFromDeckHome("Deck Y");
    await waitFor(() => expect(loadsOf("season-deck-2")).toBe(2));
    deckX = await openDeckFromDeckHome("Deck X");
    expect(within(deckX).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(loadsOf("season-deck-1")).toBe(deckXLoads);

    // Reload drops the edits for the deck the Weekly Add saved.
    await user.click(within(deckX).getByRole("button", { name: "Reload" }));
    expect(await within(deckX).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(loadsOf("season-deck-1")).toBe(deckXLoads + 1);
    expect(within(deckX).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckX).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
  });

  it("opens Weekly Add for this week's saved picks when nothing is left to add", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    // As loaded after a reload: the week is used up, so the server marks it ineligible.
    const { dialog } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
        allowance_cards: 2,
        submitted_cards: 2,
        remaining_cards: 0,
        season_submitted_cards: 2,
        season_remaining_cards: 82,
        eligible: false
      })
    });

    expect(within(dialog).getByText(weeklyAddStat("This week 2 of 2 used"))).toBeTruthy();
    expect(weeklyAddPickRows(dialog)).toEqual([["2", "Lightning Bolt", "M10", "nonfoil"]]);
  });

  it("says there is nothing to add instead of showing an empty picker", async () => {
    // eligible stays true so the dialog opens; the server itself marks a zero allowance ineligible.
    const { dialog, fetchMock } = await openWeeklyAddVault({
      submission: weeklySubmissionEnvelope([], {
        allowance_cards: 0,
        submitted_cards: 0,
        remaining_cards: 0,
        season_submitted_cards: 0,
        season_remaining_cards: 84
      })
    });

    expect(within(dialog).getByText("Nothing to add this week.")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Add 1 of each on this page" })).toBeNull();
    expect((within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).pathname.endsWith("/cards/search"))).toBe(false);
  });

  it("imports a card list into the Weekly Add selection, adding to picks already there", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const { dialog, fetchMock, user } = await openWeeklyAddVault({
      importPreview: () =>
        jsonResponse(
          weeklyAddPreviewEnvelope([
            previewRow(1, 2, importPrinting("lightning-bolt-m10-146", "Lightning Bolt", ["nonfoil", "foil"])),
            previewRow(2, 1, importPrinting("ornithopter-m10-221", "Ornithopter", ["nonfoil", "foil"]), "foil"),
            {
              ...previewRow(3, 1, null),
              card_name: "Pyroblast",
              status: "unresolved",
              issue: { code: "import_printing_not_in_season", message: "Not in this season's sets." }
            }
          ])
        ),
      putResponse: (body) =>
        jsonResponse(
          weeklySubmissionEnvelope(
            body.items.map((item) => ({
              card: BASE_SEARCH_CARDS.find((card) => card.id === item.card_printing_id),
              finish: item.finish,
              quantity: item.quantity
            })),
            { ...WEEKLY_ALLOWANCE, submitted_cards: 4, remaining_cards: 2 }
          )
        ),
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], WEEKLY_ALLOWANCE)
    });

    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const wizard = await screen.findByRole("dialog", { name: "Import cards" });
    // The destination is fixed to this season's Weekly Add.
    expect(within(wizard).queryByRole("radiogroup", { name: "Destination" })).toBeNull();
    await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "2 Lightning Bolt");
    await user.click(within(wizard).getByRole("button", { name: "Preview import" }));

    expect(await within(wizard).findByText("Not in this season's sets.")).toBeTruthy();
    const previewCall = fetchMock.mock.calls.find(([input]) => requestUrl(input).pathname.endsWith("/imports/preview"));
    expect(JSON.parse(String(previewCall?.[1]?.body))).toEqual({
      destination: "season_weekly_add",
      text: "2 Lightning Bolt",
      season_id: "season-1"
    });
    expect(within(wizard).getByText("Import total: 3 cards. 5 left this week, 74 left this season.")).toBeTruthy();
    const continueButton = within(wizard).getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    await user.click(within(wizard).getByRole("button", { name: "Import resolved rows only" }));
    await user.click(continueButton);
    await user.click(within(wizard).getByRole("button", { name: "Add to Weekly Add" }));

    expect(screen.queryByRole("dialog", { name: "Import cards" })).toBeNull();
    expect(weeklyAddPickRows(dialog)).toEqual([
      ["3", "Lightning Bolt", "M10", "nonfoil"],
      ["1", "Ornithopter", "M10", "foil"]
    ]);
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("3 cards added to Weekly Add. Save Weekly Add to keep this.");
    // Nothing is saved until the player saves Weekly Add as usual.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);

    // Leaving with the imported picks unsaved asks first (#361).
    await user.click(screen.getByRole("link", { name: "Back to season page" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to this Weekly Add. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true);
    });
    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(putCall?.[1]?.body).toBe(
      JSON.stringify({
        week_number: 1,
        items: [
          { card_printing_id: "lightning-bolt-m10-146", finish: "nonfoil", quantity: 3 },
          { card_printing_id: "ornithopter-m10-221", finish: "foil", quantity: 1 }
        ],
        version: picksVersion([{ card: boltCard, finish: "nonfoil", quantity: 1 }])
      })
    );
  });

  it.each([
    {
      cap: "week",
      allowance: { allowance_cards: 2, submitted_cards: 0, remaining_cards: 2, season_submitted_cards: 0, season_remaining_cards: 84 }
    },
    {
      cap: "season",
      allowance: { allowance_cards: 6, submitted_cards: 0, remaining_cards: 6, season_submitted_cards: 82, season_remaining_cards: 2 }
    }
  ])("blocks importing more cards than are left this $cap", async ({ allowance, cap }) => {
    const { dialog, user } = await openWeeklyAddVault({
      importPreview: () =>
        jsonResponse(
          weeklyAddPreviewEnvelope([previewRow(1, 3, importPrinting("ornithopter-m10-221", "Ornithopter", ["nonfoil"]))])
        ),
      submission: weeklySubmissionEnvelope([], allowance)
    });

    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const wizard = await screen.findByRole("dialog", { name: "Import cards" });
    await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "3 Ornithopter");
    await user.click(within(wizard).getByRole("button", { name: "Preview import" }));

    expect(await within(wizard).findByText(`Too many cards to import: 2 left this ${cap}.`)).toBeTruthy();
    expect((within(wizard).getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    {
      cap: "week",
      allowance: { allowance_cards: 5, submitted_cards: 0, remaining_cards: 5, season_submitted_cards: 0, season_remaining_cards: 84 },
      totals: "Import total: 2 cards. 1 left this week, 80 left this season."
    },
    {
      cap: "season",
      allowance: { allowance_cards: 6, submitted_cards: 0, remaining_cards: 6, season_submitted_cards: 79, season_remaining_cards: 5 },
      totals: "Import total: 2 cards. 2 left this week, 1 left this season."
    }
  ])("counts unsaved Weekly Add picks against what an import may add this $cap", async ({ allowance, cap, totals }) => {
    const { dialog, user } = await openWeeklyAddVault({
      importPreview: () =>
        jsonResponse(
          weeklyAddPreviewEnvelope([previewRow(1, 2, importPrinting("ornithopter-m10-221", "Ornithopter", ["nonfoil"]))])
        ),
      submission: weeklySubmissionEnvelope([], allowance)
    });
    // Four picks not saved yet leave 1 card to import.
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    stepPick(dialog, "Lightning Bolt", 3);
    expect(within(dialog).getByText(/^4 cards · /)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const wizard = await screen.findByRole("dialog", { name: "Import cards" });
    await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "2 Ornithopter");
    await user.click(within(wizard).getByRole("button", { name: "Preview import" }));

    expect(await within(wizard).findByText(totals)).toBeTruthy();
    expect(within(wizard).getByText(`Too many cards to import: 1 left this ${cap}.`)).toBeTruthy();
    expect((within(wizard).getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("never searches the previous season's sets after switching seasons on the same page", async () => {
    let releaseSeasonB: () => void = () => {};
    const seasonBLoad = new Promise<void>((resolve) => {
      releaseSeasonB = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-a")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-b")) {
        await seasonBLoad;
        return weekTwoSeasonResponse({
          seasonStartDate: null,
          selectedSet: { id: "set-dmu", code: "dmu", name: "Dominaria United" }
        });
      }
      if (url.pathname.endsWith("/card-pool/weekly-submission")) {
        const allowanceCards = url.pathname.includes("/season-b/") ? 4 : 6;
        return jsonResponse(
          weeklySubmissionEnvelope([], {
            allowance_cards: allowanceCards,
            submitted_cards: 0,
            remaining_cards: allowanceCards,
            season_submitted_cards: 0,
            season_remaining_cards: 84
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const searchSetsSince = (callIndex: number) =>
      fetchMock.mock.calls
        .slice(callIndex)
        .map(([input]) => requestUrl(input))
        .filter((url) => url.pathname.endsWith("/cards/search"))
        .map((url) => url.searchParams.get("sets"));

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-a/season-vault-deck-builder"]}>
        <AppRoutes />
        <SwitchSeasonButton to="/seasons/season-b/season-vault-deck-builder" />
      </MemoryDataRouter>
    );

    // Season A's picker searches season A's set.
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(weeklyAddButton);
    let dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    // Season B's submission arrives while its season (and so its sets) is still loading.
    const callsBeforeSwitch = fetchMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Switch season" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-b/card-pool/weekly-submission?week_number=1",
        expect.anything()
      );
    });
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText(weeklyAddStat("This week 0 of 4 used"))).toBeTruthy();
    expect(searchSetsSince(callsBeforeSwitch)).toEqual([]);
    expect(within(dialog).getByText("Loading cards.")).toBeTruthy();
    expect(within(dialog).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    releaseSeasonB();
    expect(await within(dialog).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(searchSetsSince(callsBeforeSwitch)).toEqual(["dmu"]);

    await user.click(within(dialog).getByRole("checkbox", { name: "Select Serra Angel" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-b/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 1,
            items: [{ card_printing_id: "serra-angel-dmu-32", finish: "nonfoil", quantity: 1 }],
            version: picksVersion([])
          }),
          method: "PUT"
        })
      );
    });
  });

  it("keeps Weekly Add shut after switching seasons until the new season's submission loads", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let releaseSeasonBSubmission: () => void = () => {};
    const seasonBSubmissionLoad = new Promise<void>((resolve) => {
      releaseSeasonBSubmission = resolve;
    });
    let seasonBLoaded = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-a")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/seasons/season-b")) {
        seasonBLoaded = true;
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/season-a/card-pool/weekly-submission")) {
        // Season A's week is used up, so only its saved picks open Weekly Add.
        return jsonResponse(
          weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
            allowance_cards: 2,
            submitted_cards: 2,
            remaining_cards: 0,
            season_submitted_cards: 2,
            season_remaining_cards: 82,
            eligible: false
          })
        );
      }
      if (url.pathname.endsWith("/season-b/card-pool/weekly-submission")) {
        if (init?.method === "PUT") {
          return jsonResponse(
            weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
              allowance_cards: 4,
              submitted_cards: 1,
              remaining_cards: 3,
              season_submitted_cards: 1,
              season_remaining_cards: 83
            })
          );
        }
        await seasonBSubmissionLoad;
        return jsonResponse(
          weeklySubmissionEnvelope([], {
            allowance_cards: 4,
            submitted_cards: 0,
            remaining_cards: 4,
            season_submitted_cards: 0,
            season_remaining_cards: 84
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const putCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-a/season-vault-deck-builder"]}>
        <AppRoutes />
        <SwitchSeasonButton to="/seasons/season-b/season-vault-deck-builder" />
      </MemoryDataRouter>
    );
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });

    // Season B's details load, but its submission is held back.
    await user.click(screen.getByRole("button", { name: "Switch season" }));
    await waitFor(() => {
      expect(seasonBLoaded).toBe(true);
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-b/card-pool/weekly-submission?week_number=1",
        expect.anything()
      );
    });
    // Season B's workspace is a new one (#881), with its own Weekly Add button.
    const seasonBButton = screen.getByRole("button", { name: "Weekly Add" });
    await user.click(seasonBButton);
    expect(seasonBButton.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
    expect(putCalls()).toHaveLength(0);

    // Once season B's own submission arrives, Weekly Add works for season B only.
    releaseSeasonBSubmission();
    await waitFor(() => {
      expect(seasonBButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(seasonBButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(within(dialog).getByText(weeklyAddStat("This week 0 of 4 used"))).toBeTruthy();
    expect(within(dialog).getByText(/^0 cards · /)).toBeTruthy();
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => {
      expect(putCalls()).toHaveLength(1);
    });
    expect(putCalls()[0]?.[0]).toBe("/api/v1/seasons/season-b/card-pool/weekly-submission");
    expect(putCalls()[0]?.[1]?.body).toBe(
      JSON.stringify({
        week_number: 1,
        items: [{ card_printing_id: "lightning-bolt-m10-146", finish: "nonfoil", quantity: 1 }],
        // Season B's version, not the one season A's picks came with (#809).
        version: picksVersion([])
      })
    );
  });

  it("ignores a Weekly Add save that finishes after switching seasons", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let finishSeasonASave: (response: Response) => void = () => {};
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-a") || url.pathname.endsWith("/seasons/season-b")) {
        return weekTwoSeasonResponse({ seasonStartDate: null });
      }
      if (url.pathname.endsWith("/season-a/card-pool/weekly-submission")) {
        if (init?.method === "PUT") {
          return new Promise<Response>((resolve) => {
            finishSeasonASave = resolve;
          });
        }
        return jsonResponse(weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE));
      }
      if (url.pathname.endsWith("/season-b/card-pool/weekly-submission")) {
        if (init?.method === "PUT") {
          return jsonResponse(
            weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
              allowance_cards: 4,
              submitted_cards: 1,
              remaining_cards: 3,
              season_submitted_cards: 1,
              season_remaining_cards: 83
            })
          );
        }
        return jsonResponse(
          weeklySubmissionEnvelope([], {
            allowance_cards: 4,
            submitted_cards: 0,
            remaining_cards: 4,
            season_submitted_cards: 0,
            season_remaining_cards: 84
          })
        );
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-a/season-vault-deck-builder"]}>
        <AppRoutes />
        <SwitchSeasonButton to="/seasons/season-b/season-vault-deck-builder" />
      </MemoryDataRouter>
    );
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });

    // Season A's save is still on the way when the player switches to season B.
    await user.click(weeklyAddButton);
    const seasonADialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(await within(seasonADialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(seasonADialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    expect(await within(seasonADialog).findByRole("button", { name: "Saving…" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Switch season" }));
    // Weekly Add still holds unsaved picks while its save runs, so leaving asks first (#361).
    await user.click(
      within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" })
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-b/card-pool/weekly-submission?week_number=1",
        expect.anything()
      );
    });
    // Season B's workspace is a new one (#881), with its own Weekly Add button.
    const seasonBButton = screen.getByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(seasonBButton.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(seasonBButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(within(dialog).getByText(weeklyAddStat("This week 0 of 4 used"))).toBeTruthy();

    finishSeasonASave(
      jsonResponse(
        weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
          ...EMPTY_WEEK_ALLOWANCE,
          submitted_cards: 1,
          remaining_cards: 5
        })
      )
    );
    await user.click(await within(dialog).findByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    // Only season B's own save closes its Weekly Add and confirms it.
    expect(await screen.findByText("Weekly Add saved: 1 of 4 cards for Pre-Week 1")).toBeTruthy();
    expect(screen.queryByText("Weekly Add saved: 1 of 6 cards for Pre-Week 1")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
    // Built on season B's picks, not on the ones season A's late answer brought (#809).
    const seasonBSave = fetchMock.mock.calls.find(
      ([input, init]) => init?.method === "PUT" && requestUrl(input).pathname.includes("/season-b/")
    );
    expect((JSON.parse(String(seasonBSave?.[1]?.body)) as WeeklyPutBody).version).toBe(picksVersion([]));
  });

  it("keeps Season Pool read-only across densities and table view and preserves deck copy-limit feedback", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[0];
    const cardSummary = {
      id: savedDeckCard?.id ?? "lightning-bolt-m10-146",
      name: savedDeckCard?.name ?? "Lightning Bolt",
      set: {
        id: `set-${savedDeckCard?.set.code ?? "m10"}`,
        code: savedDeckCard?.set.code ?? "m10",
        name: savedDeckCard?.set.name ?? "Magic 2010",
        released_at: null
      },
      collector_number: savedDeckCard?.collector_number ?? "146",
      rarity: savedDeckCard?.rarity ?? "common",
      mana_cost: savedDeckCard?.mana_cost ?? "{R}",
      cmc: savedDeckCard?.cmc ?? "1",
      type_line: savedDeckCard?.type_line ?? "Instant",
      oracle_text: null,
      image_uris: {
        normal: "https://cards.example.test/lightning-bolt-m10-146.jpg",
        small: "https://cards.example.test/lightning-bolt-m10-146-small.jpg"
      }
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1") && !url.pathname.includes("/decks") && !url.pathname.includes("/card-pools")) {
        return jsonResponse({
          season: {
            id: "season-1",
            name: "Copy Limit Season",
            status: "active",
            selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
            selected_set_id: "set-1",
            secondary_selected_set: null,
            secondary_selected_set_id: null,
            season_start_date: "2026-06-06",
            week_start_day: "saturday",
            business_timezone: "America/New_York",
            season_end_date: "2026-08-29",
            playoff_start_date: "2026-09-05",
            playoff_end_date: "2026-09-12",
            playoff_slots: 4,
            participant_limit: 8,
            deck_minimum_size: 40,
            initial_pack_count: 6,
            season_pack_count: 15,
            secondary_season_pack_count: 0,
            include_commissioner_as_member: true,
            max_copies_per_card: 2,
            active_participant_count: 2,
            pending_invite_count: 0,
            current_user_role: "member",
            user_is_participant: true,
            user_has_pending_invite: false,
            lifecycle_phase: "regular_season",
            can_publish: false,
            publish_blockers: [],
            can_archive: false,
            auto_archive_due_at: null
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
        // Mirror the backend route: limit is Query(ge=1, le=100).
        const requestedLimit = Number(url.searchParams.get("limit"));
        if (requestedLimit > 100) {
          return jsonResponse(
            { error: { code: "validation_error", message: "Request validation failed." } },
            { status: 422 }
          );
        }
        return jsonResponse({
          pool: {
            season_id: "season-1",
            owner: {
              id: "user-1",
              username: "planeswalker",
              display_name: "Planeswalker"
            },
            items: [
              {
                id: "season-entry-lightning-bolt",
                season_id: "season-1",
                owner_user_id: "user-1",
                card: cardSummary,
                finish: "nonfoil",
                quantity: 3,
                updated_at: "2026-06-05T12:00:00Z"
              }
            ],
            pagination: {
              limit: requestedLimit,
              offset: 0,
              has_more: false
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1") && !init?.method) {
        return jsonResponse({
          decks: [
            {
              id: "season-deck-1",
              season_id: "season-1",
              owner_user_id: "user-1",
              name: "Copy Limit Deck",
              minimum_legal_card_count: 1,
              max_copies_per_card: 2,
              card_count: 3,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
        return jsonResponse({
          deck: {
            id: "season-deck-1",
            season_id: "season-1",
            owner_user_id: "user-1",
            name: "Copy Limit Deck",
            minimum_legal_card_count: 1,
            max_copies_per_card: 2,
            card_count: 3,
            position: 0,
            created_at: "2026-06-05T12:00:00Z",
            updated_at: "2026-06-05T12:00:00Z",
            has_minimum_size_warning: false,
            minimum_size_shortfall: 0,
            has_ownership_warnings: false,
            has_copy_limit_warnings: true,
            version: "season-version",
            groups: [
              {
                name: "Lightning Bolt",
                representative_card: cardSummary,
                total_quantity: 3,
                owned_quantity: 3,
                uncovered_quantity: 0,
                has_ownership_warning: false,
                allowed_quantity: 2,
                excess_quantity: 1,
                has_copy_limit_warning: true,
                selected_cards: ["selected-bolt-1", "selected-bolt-2", "selected-bolt-3"].map(
                  (selectedCardId) => ({
                    selected_card_id: selectedCardId,
                    is_owned: true,
                    has_ownership_warning: false,
                    card: cardSummary
                  })
                )
              }
            ]
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/ownership-check")) {
        // The server's answer for 3 Lightning Bolt against a copy limit of 2 (#495).
        return jsonResponse(
          ownershipCheckBody([
            ownershipCheckGroup(cardSummary.id, cardSummary.name, { allowed: 2, excess: 1, total: 3 })
          ])
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    expect(screen.getByRole("button", { name: "Weekly Add" })).toBeTruthy();
    expect(screen.queryByText("Build season decks from your saved season card pool and export snapshots to your profile decks.")).toBeNull();
    // An empty pane is named for its home until a module opens (#682).
    expect(screen.getByRole("button", { name: "Left home workspace" })).toBeTruthy();
    const seasonPoolHomeButton = screen.getByRole("button", { name: "Open left Season pool" });
    expect(seasonPoolHomeButton).toBeTruthy();

    await user.click(seasonPoolHomeButton);
    expect(screen.getByRole("button", { name: "Season pool workspace" })).toBeTruthy();
    const seasonPoolPanel = screen.getByRole("region", { name: "Season pool" });
    expect(screen.getByRole("navigation", { name: "Season Pool source pages" })).toBeTruthy();

    // The pool lists its cards on open, with no search.
    const poolCard = await within(seasonPoolPanel).findByRole("article", { name: cardSummary.name });
    await user.click(within(poolCard).getByRole("checkbox", { name: `Select ${cardSummary.name}` }));

    for (const density of ["Small", "Large"]) {
      const densityGroup = within(seasonPoolPanel).getByRole("group", { name: "Library density" });
      const densityButton = within(densityGroup).getByRole("button", { name: `${density} density` });
      await user.click(densityButton);
      expect(densityButton.getAttribute("aria-pressed")).toBe("true");
      expect(seasonPoolPanel.querySelector(".psl-vault-card-scroll-area-vault")?.className)
        .toContain(`psl-vault-card-density-${density.toLowerCase()}`);
      const currentCard = within(seasonPoolPanel).getByRole("article", { name: cardSummary.name });
      expect(within(currentCard).getByRole("img", { name: cardSummary.name })).toBeTruthy();
      expect(within(currentCard).getByRole("checkbox", { name: `Select ${cardSummary.name}` }))
        .toHaveProperty("checked", true);

      await user.hover(currentCard);
      expect(within(seasonPoolPanel).queryByRole("button", { name: "Save Vault" })).toBeNull();
      expect(within(seasonPoolPanel).queryByRole("button", { name: "Bulk delete selected Vault cards" })).toBeNull();
      expect(within(currentCard).queryByRole("button", { name: `Delete ${cardSummary.name}` })).toBeNull();
    }

    const seasonViewGroup = within(seasonPoolPanel).getByRole("group", { name: "Season Pool card view" });
    await user.click(within(seasonViewGroup).getByRole("button", { name: "Table view" }));
    const poolTable = within(seasonPoolPanel).getByRole("table", { name: "Season Pool cards" });
    expect(within(poolTable).getByRole("checkbox", { name: `Select ${cardSummary.name}` }))
      .toHaveProperty("checked", true);
    expect(within(poolTable).queryByRole("columnheader", { name: "Actions" })).toBeNull();
    expect(within(poolTable).queryByRole("button", { name: `Delete ${cardSummary.name}` })).toBeNull();
    expect(within(seasonPoolPanel).queryByRole("button", { name: "Save Vault" })).toBeNull();
    await user.click(within(seasonViewGroup).getByRole("button", { name: "Grid view" }));

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(
      await within(deckPanel).findByText("This deck exceeds the configured copy limit for at least one card.")
    ).toBeTruthy();
  });

  // The season-pool-changed announcements this page sends to other open PSL pages and windows (#475).
  function spyOnPoolAnnouncements() {
    const posts = vi.spyOn(BroadcastChannel.prototype, "postMessage");
    onTestFinished(() => posts.mockRestore());
    return () =>
      posts.mock.calls
        .map(([message]) => message as { type?: string })
        .filter((message) => message.type === "season-pool-changed");
  }

  it("changes a Season Pool card's finish from its pop-up and updates the pool without a reload", async () => {
    const poolAnnouncements = spyOnPoolAnnouncements();
    const { fetchMock, poolPanel, user } = await openSeasonPool({
      finishChange: () =>
        jsonResponse({
          from_entry: seasonPoolEntry({ quantity: 1 }),
          to_entry: seasonPoolEntry({ id: "season-entry-lightning-bolt-foil", finish: "foil", quantity: 2 })
        }),
      items: [seasonPoolEntry({ quantity: 3 })]
    });
    const poolLoads = () =>
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/card-pools/user-1")).length;
    await user.click(await within(poolPanel).findByRole("button", { name: "View details for Lightning Bolt" }));
    const form = within(await screen.findByRole("dialog", { name: "Lightning Bolt details" })).getByRole("form", {
      name: "Change finish"
    });
    const copies = within(form).getByLabelText("Copies") as HTMLInputElement;
    expect([copies.value, copies.min, copies.max]).toEqual(["1", "1", "3"]);
    // Only the printing's other finishes.
    const newFinish = within(form).getByLabelText("New finish") as HTMLSelectElement;
    expect(Array.from(newFinish.options).map((option) => option.value)).toEqual(["foil"]);
    const loadsBeforeChange = poolLoads();

    await user.clear(copies);
    await user.type(copies, "2");
    await user.click(within(form).getByRole("button", { name: "Change finish" }));

    // Change finish asks first, and sends nothing until it's confirmed (#361).
    const changeStep = await screen.findByRole("dialog", { name: "Change finish" });
    expect(within(changeStep).getByText("Move 2 copies of Lightning Bolt from nonfoil to foil?")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await confirmStep(user, "Change finish");

    expect((await screen.findByText("Moved 2 copies to foil.")).closest(".psl-toast-notification-success")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Change finish" })).toBeNull();
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(requestUrl(postCall?.[0] as RequestInfo).pathname).toBe("/api/v1/seasons/season-1/card-pool/finish-changes");
    expect(postCall?.[1]?.body).toBe(
      JSON.stringify({
        card_printing_id: "lightning-bolt-m10-146",
        from_finish: "nonfoil",
        to_finish: "foil",
        quantity: 2
      })
    );
    // The two rows the change returns replace and join the loaded pool: no reload.
    expect(within(poolPanel).getAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(2);
    expect(within(poolPanel).getByLabelText("2 cards in Lightning Bolt stack")).toBeTruthy();
    expect(within(poolPanel).queryByLabelText("3 cards in Lightning Bolt stack")).toBeNull();
    expect(poolLoads()).toBe(loadsBeforeChange);
    expect((within(form).getByLabelText("Copies") as HTMLInputElement).max).toBe("1");
    // Other open pages and windows of the season load its pool again, as after a Weekly Add save (#523).
    expect(poolAnnouncements()).toEqual([
      expect.objectContaining({ deckIds: [], seasonId: "season-1", type: "season-pool-changed" })
    ]);
  });

  it("shows why a Season Pool finish change was refused and leaves the pool as it was", async () => {
    const poolAnnouncements = spyOnPoolAnnouncements();
    const { poolPanel, user } = await openSeasonPool({
      finishChange: () =>
        jsonResponse(
          {
            error: {
              code: "card_pool_finish_in_open_weekly_add",
              message: "Change this card's finish in this week's Weekly Add."
            }
          },
          { status: 422 }
        ),
      items: [seasonPoolEntry({ quantity: 3 })]
    });
    await user.click(await within(poolPanel).findByRole("button", { name: "View details for Lightning Bolt" }));
    const form = within(await screen.findByRole("dialog", { name: "Lightning Bolt details" })).getByRole("form", {
      name: "Change finish"
    });

    await user.click(within(form).getByRole("button", { name: "Change finish" }));
    await confirmStep(user, "Change finish");

    // The reason shows in the confirm step, which stays open with no success message (#361).
    const changeStep = screen.getByRole("dialog", { name: "Change finish" });
    expect((await within(changeStep).findByRole("alert")).textContent).toBe(
      "Change this card's finish in this week's Weekly Add."
    );
    expect(screen.queryByText(/^Moved /)).toBeNull();
    expect(within(poolPanel).getAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(1);
    expect(within(poolPanel).getByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();
    // Nothing changed, so other pages and windows hear nothing.
    expect(poolAnnouncements()).toEqual([]);
  });

  it("keeps a Season Pool finish change when a pool load sent before it answers after it", async () => {
    const pool: SeasonPoolRowsFixture = {
      finishChange: () => {
        pool.items = [
          seasonPoolEntry({ quantity: 1 }),
          seasonPoolEntry({ id: "season-entry-lightning-bolt-foil", finish: "foil", quantity: 1 })
        ];
        return jsonResponse({ from_entry: pool.items[0], to_entry: pool.items[1] });
      },
      items: [seasonPoolEntry({ quantity: 2 })]
    };
    const { poolPanel, user } = await openSeasonPool(pool);
    const boltStacks = () => within(poolPanel).queryAllByRole("article", { name: "Lightning Bolt" });
    await waitFor(() => expect(boltStacks()).toHaveLength(1));
    const heldLoads = holdPoolLoads(pool);
    // A Weekly Add save reloads the pool, and that load reads it before the finish change.
    const weeklyAddButton = screen.getByRole("button", { name: "Weekly Add" });
    await waitFor(() => expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false"));
    await user.click(weeklyAddButton);
    const weeklyAdd = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(weeklyAdd).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => expect(heldLoads).toHaveLength(1));

    await user.click(within(poolPanel).getByRole("button", { name: "View details for Lightning Bolt" }));
    const form = within(await screen.findByRole("dialog", { name: "Lightning Bolt details" })).getByRole("form", {
      name: "Change finish"
    });
    await user.click(within(form).getByRole("button", { name: "Change finish" }));
    await confirmStep(user, "Change finish");
    expect(await screen.findByText("Moved 1 copy to foil.")).toBeTruthy();
    expect(boltStacks()).toHaveLength(2);

    // The older load answers with the pool as it was before the change: the change stays.
    await settlePoolLoads(() => heldLoads[0]!.release());
    expect(boltStacks()).toHaveLength(2);
    expect(within(poolPanel).queryByLabelText("2 cards in Lightning Bolt stack")).toBeNull();
    await settlePoolLoads(() => heldLoads.slice(1).forEach((load) => load.release()));
    expect(boltStacks()).toHaveLength(2);
  });

  it("keeps Change finish off while a change is still out, even in a closed and reopened pop-up", async () => {
    let answerChange: (response: Response) => void = () => {};
    const { fetchMock, poolPanel, user } = await openSeasonPool({
      finishChange: () =>
        new Promise<Response>((resolve) => {
          answerChange = resolve;
        }),
      items: [seasonPoolEntry({ quantity: 3 })]
    });
    const changes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;
    const openChangeFinish = async () => {
      await user.click(await within(poolPanel).findByRole("button", { name: "View details for Lightning Bolt" }));
      const dialog = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
      const form = within(dialog).getByRole("form", { name: "Change finish" });
      return { dialog, button: within(form).getByRole("button", { name: "Change finish" }) as HTMLButtonElement };
    };

    const first = await openChangeFinish();
    await user.click(first.button);
    await confirmStep(user, "Change finish");
    await user.click(within(first.dialog).getAllByRole("button", { name: "Close card details" })[0]!);
    const reopened = await openChangeFinish();

    // A second change could answer before the first and leave the pool on the older rows.
    expect(reopened.button.disabled).toBe(true);
    await user.click(reopened.button);
    expect(changes()).toBe(1);

    await act(async () => {
      answerChange(
        jsonResponse({
          from_entry: seasonPoolEntry({ quantity: 2 }),
          to_entry: seasonPoolEntry({ id: "season-entry-lightning-bolt-foil", finish: "foil", quantity: 1 })
        })
      );
    });
    await waitFor(() => expect(reopened.button.disabled).toBe(false));
    expect(within(poolPanel).getAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(2);
  });

  it("offers Change finish only for a stored Season Pool card whose printing has another finish", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const ornithopterCard = BASE_SEARCH_CARDS[4] as SearchCardFixture;
    const { poolPanel, user } = await openSeasonPool({
      items: [
        seasonPoolEntry({
          card: { ...boltCard, id: "plains-m10-230", name: "Plains" },
          id: "included-plains",
          included_basic_land: true,
          quantity: 1
        }),
        seasonPoolEntry({ card: { ...ornithopterCard, finishes: ["nonfoil"] }, id: "ornithopter", quantity: 2 })
      ]
    });

    for (const name of ["Plains", "Ornithopter"]) {
      await user.click(await within(poolPanel).findByRole("button", { name: `View details for ${name}` }));
      const dialog = await screen.findByRole("dialog", { name: `${name} details` });
      expect(within(dialog).queryByRole("form", { name: "Change finish" })).toBeNull();
      await user.click(within(dialog).getAllByRole("button", { name: "Close card details" })[0]!);
    }
  });
});

// A request that finds the session ended keeps the unsaved work on the page, under the sign-in step (#939).
describe("a session that ends with Vault edits unsaved (#939)", () => {
  function sessionEndedResponse(): Response {
    return jsonResponse({ error: { code: "unauthenticated", message: "Authentication required." } }, { status: 401 });
  }

  it("keeps the workspace and its unsaved card when Save Vault finds the session ended", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return sessionEndedResponse();
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    await confirmStep(user, "Save Vault");

    expect(await screen.findByRole("dialog", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Workspace panes" })).not.toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Save Vault" }).filter((button) => !button.closest('[role="dialog"]'))
    ).toHaveLength(1);
    expect(vaultPanel.isConnected).toBe(true);
    expect(within(vaultPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
  });

  it("keeps an unsaved deck edit when its ownership check finds the session ended", async () => {
    const baseFetch = vaultRouteFetch();
    // Only the check of the edited deck (one with cards) goes out after the session ended.
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/ownership-check") && ownershipCheckDraft(init).size > 0
        ? sessionEndedResponse()
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
    await user.type(screen.getByLabelText("Deck name"), "Deck 1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");
    const deckPanel = await screen.findByRole("region", { name: "Deck 1" });

    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    // The background check, 300 ms after the edit, is the request that finds the session ended.
    expect(await screen.findByRole("dialog", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
    expect(deckPanel.isConnected).toBe(true);
    expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
  });
});

// A deck created after the deck list failed to load leaves the list unloaded, so the next Decks open asks for it
// again and shows every deck, the new one once (#936, fe-collection-3).
describe("a deck created after the deck list failed to load (#936)", () => {
  // What the Decks pane says for a server error.
  const LIST_FAILED = "The request could not be completed. Please try again.";

  function unavailable(): Response {
    return jsonResponse({ error: { code: "service_unavailable", message: "Unavailable." } }, { status: 503 });
  }

  // Lists Old Deck and each deck created since, after a first list request that fails when failFirstList is set.
  function serveDeckList(
    serve: typeof fetch,
    { createPath, failFirstList, listPath, oldDeck }: { createPath: string; failFirstList: boolean; listPath: string; oldDeck: unknown }
  ) {
    const made: unknown[] = [];
    let listLoads = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestUrl(input).pathname;
      const method = init?.method ?? "GET";
      if (path.endsWith(listPath) && method === "GET") {
        listLoads += 1;
        return failFirstList && listLoads === 1 ? unavailable() : jsonResponse({ decks: [oldDeck, ...made] });
      }
      const answer = await serve(input, init);
      if (path.endsWith(createPath) && method === "POST") {
        made.push(((await answer.clone().json()) as { deck: unknown }).deck);
      }
      return answer;
    }) as typeof fetch;
    return () => listLoads;
  }

  function renderProfileDecks(failFirstList: boolean) {
    const listLoads = serveDeckList(vaultRouteFetch() as unknown as typeof fetch, {
      createPath: "/profile/me/decks",
      failFirstList,
      listPath: "/profile/me/decks",
      oldDeck: (profileDeckEnvelope({ deckId: "deck-old", name: "Old Deck" }) as { deck: unknown }).deck
    });
    const user = userEvent.setup();
    renderVaultRoute();
    return { listLoads, user };
  }

  function renderSeasonDecks(failFirstList: boolean) {
    const { user } = renderVaultWithSeason();
    const listLoads = serveDeckList(globalThis.fetch, {
      createPath: "/seasons/season-1/decks",
      failFirstList,
      listPath: "/seasons/season-1/decks/user-1",
      oldDeck: { ...seasonDeckSummary(0), name: "Old Deck" }
    });
    return { listLoads, user };
  }

  // Shows the pane's Vault, then its decks module again.
  async function reopenDecks(user: ReturnType<typeof userEvent.setup>, decksTab: string) {
    const rightPane = workspacePane("right");
    await user.click(within(rightPane).getByRole("tab", { name: "Vault" }));
    await paneShowing(rightPane, "Vault");
    await user.click(within(rightPane).getByRole("tab", { name: decksTab }));
    return rightPane;
  }

  async function expectEveryDeckOnce(pane: HTMLElement) {
    expect(await within(pane).findByRole("button", { name: /^Old Deck.*cards/ })).toBeTruthy();
    expect(within(pane).getAllByRole("button", { name: /^New Deck.*cards/ })).toHaveLength(1);
  }

  it("loads the profile deck list again, with every deck, after New Deck is created", async () => {
    const { listLoads, user } = renderProfileDecks(true);
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    expect(await screen.findByText(LIST_FAILED)).toBeTruthy();

    await createDeckFromHome(user, "New Deck");
    await user.click(screen.getByRole("button", { name: /^Back to decks$/i }));
    // Only the failed request so far.
    expect(listLoads()).toBe(1);
    const rightPane = await reopenDecks(user, "Decks");

    await waitFor(() => expect(listLoads()).toBe(2));
    await expectEveryDeckOnce(rightPane);
    expect(listLoads()).toBe(2);
  });

  it("loads the season deck list again, with every deck, after New Deck is created", async () => {
    const { listLoads, user } = renderSeasonDecks(true);
    await openVaultSeasonModule(user, "right", "Season Decks");
    expect(await screen.findByText(LIST_FAILED)).toBeTruthy();

    await createEmptySeasonDeck(user, "New Deck");
    await user.click(screen.getByRole("button", { name: /^Back to season decks$/i }));
    // Only the failed request so far.
    expect(listLoads()).toBe(1);
    const rightPane = await reopenDecks(user, "Season decks");

    await waitFor(() => expect(listLoads()).toBe(2));
    await expectEveryDeckOnce(rightPane);
    expect(listLoads()).toBe(2);
  });

  it("loads a list that failed again when Decks reopens, with no deck created", async () => {
    const { listLoads, user } = renderProfileDecks(true);
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    expect(await screen.findByText(LIST_FAILED)).toBeTruthy();

    const rightPane = await reopenDecks(user, "Decks");

    await waitFor(() => expect(listLoads()).toBe(2));
    expect(await within(rightPane).findByRole("button", { name: /^Old Deck.*cards/ })).toBeTruthy();
  });

  it.each([
    ["profile", () => renderProfileDecks(false), "Decks"],
    ["season", () => renderSeasonDecks(false), "Season decks"]
  ] as const)("asks for a %s deck list that loaded only once, after New Deck is created", async (kind, renderDecks, decksTab) => {
    const { listLoads, user } = renderDecks();
    if (kind === "profile") {
      await screen.findByRole("group", { name: "Workspace panes" });
      await openPaneModule(user, "right", "Decks");
    } else {
      await openVaultSeasonModule(user, "right", "Season Decks");
    }
    await within(workspacePane("right")).findByRole("button", { name: /^Old Deck.*cards/ });

    await createEmptySeasonDeck(user, "New Deck");
    await user.click(screen.getByRole("button", { name: /^Back to (season )?decks$/i }));
    const rightPane = await reopenDecks(user, decksTab);

    await expectEveryDeckOnce(rightPane);
    expect(listLoads()).toBe(1);
  });
});

describe("Season Pool and Season Decks on /vault (#471)", () => {
  it("shows Season Pool and Season Decks cards named for the current season, and none without one", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const noSeason = renderVaultRoute();
    expect(homeCardNames(await screen.findByRole("region", { name: "left module home" }))).toEqual([
      "Open left Card search",
      "Open left Vault",
      "Open left Decks"
    ]);
    noSeason.unmount();

    const { fetchMock } = renderVaultWithSeason();
    const home = await screen.findByRole("region", { name: "left module home" });
    const poolCard = await within(home).findByRole("button", { name: "Open left Season pool: Week Two Season" });
    expect(homeCardNames(home)).toEqual([
      "Open left Card search",
      "Open left Vault",
      "Open left Decks",
      "Open left Season pool: Week Two Season",
      "Open left Season decks: Week Two Season"
    ]);
    // The season's name sits under the module name.
    expect(within(poolCard).getByText("Week Two Season").className).toBe("psl-source-home-card-detail");
    expect(normalizedAppStyles).toMatch(/\.psl-source-home-card-text \{\n {2}display: grid;/);
    // Only the season itself loads, to check the viewer is in it (#680); its pool and decks wait for a module to open.
    await waitFor(() => {
      expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
    });
  });

  it("shows the season's Season Pool and Season Decks cards only to its members (#680)", async () => {
    // An admin outside the season: the profile still names it as the current season.
    const { fetchMock } = renderVaultWithSeason({ season: { userIsParticipant: false } });
    const home = await screen.findByRole("region", { name: "left module home" });

    // The season says the viewer isn't in it, so its cards go; none of its pool or decks loads.
    await waitFor(() => {
      expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
    });
    await waitFor(() => {
      expect(homeCardNames(home)).toEqual(["Open left Card search", "Open left Vault", "Open left Decks"]);
    });
    expect(screen.queryByRole("button", { name: /Season Pool|Season Decks/i })).toBeNull();
  });

  it.each([
    ["says the viewer is not in it", () => Promise.resolve(weekTwoSeasonResponse({ seasonStartDate: null, userIsParticipant: false }))],
    ["cannot load", () => Promise.reject(new TypeError("Failed to fetch"))]
  ] as const)(
    "offers the season's cards in neither pane until it says the viewer is in it, nor when it %s (#680)",
    async (_outcome, answer) => {
      let release: () => void = () => undefined;
      const { fetchMock, user } = renderVaultWithSeason({
        seasonDetail: () =>
          new Promise<Response>((resolve, reject) => {
            release = () => void answer().then(resolve, reject);
          })
      });
      const leftHome = await screen.findByRole("region", { name: "left module home" });
      const rightHome = screen.getByRole("region", { name: "right module home" });
      const profileCards = (pane: string) => [`Open ${pane} Card search`, `Open ${pane} Vault`, `Open ${pane} Decks`];
      await waitFor(() => {
        expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
      });

      // Unanswered: neither pane offers the season's modules.
      expect(homeCardNames(leftHome)).toEqual(profileCards("left"));
      expect(homeCardNames(rightHome)).toEqual(profileCards("right"));

      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(homeCardNames(leftHome)).toEqual(profileCards("left"));
      expect(homeCardNames(rightHome)).toEqual(profileCards("right"));
      // Nor does an open module offer them as a tab (#674).
      await user.click(within(leftHome).getByRole("button", { name: "Open left Vault" }));
      await screen.findByRole("tab", { name: "Card search" });
      expect(screen.queryByRole("tab", { name: /Season pool|Season decks/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /Season Pool|Season Decks/i })).toBeNull();
      // None of its pool or decks loads.
      expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
    }
  );

  it("offers the season's cards once it says the viewer is in it (#680)", async () => {
    let release: () => void = () => undefined;
    const { fetchMock } = renderVaultWithSeason({
      seasonDetail: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(weekTwoSeasonResponse({ seasonStartDate: null }));
        })
    });
    const leftHome = await screen.findByRole("region", { name: "left module home" });
    const rightHome = screen.getByRole("region", { name: "right module home" });
    await waitFor(() => {
      expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
    });
    expect(screen.queryByRole("button", { name: /Season Pool|Season Decks/i })).toBeNull();

    await act(async () => {
      release();
    });

    expect(await within(leftHome).findByRole("button", { name: "Open left Season pool: Week Two Season" })).toBeTruthy();
    expect(within(rightHome).getByRole("button", { name: "Open right Season decks: Week Two Season" })).toBeTruthy();
    expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1"]);
  });

  it("follows the shell's current season until a season module opens", async () => {
    const menuSeason = { value: WEEK_THREE_SEASON as Record<string, unknown> };
    const { fetchMock, user } = renderVaultWithSeason({ menuSeason });
    const home = await screen.findByRole("region", { name: "left module home" });
    await within(home).findByRole("button", { name: "Open left Season pool: Week Two Season" });

    await reloadShellSeason(user, "Week Three Season");
    expect(homeCardNames(home)).toEqual([
      "Open left Card search",
      "Open left Vault",
      "Open left Decks",
      "Open left Season pool: Week Three Season",
      "Open left Season decks: Week Three Season"
    ]);

    menuSeason.value = NO_SEASON;
    await reloadShellSeason(user, null);
    expect(homeCardNames(home)).toEqual(["Open left Card search", "Open left Vault", "Open left Decks"]);
    // Each season loads only to check the viewer is in it (#680); no pool or decks load.
    expect(seasonRequests(fetchMock)).toEqual(["/api/v1/seasons/season-1", "/api/v1/seasons/season-2"]);
  });

  it("keeps the season a module opened with when the shell's current season changes", async () => {
    const menuSeason = { value: WEEK_THREE_SEASON as Record<string, unknown> };
    const { fetchMock, user } = renderVaultWithSeason({ deck: { copies: 1 }, menuSeason });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" });

    await reloadShellSeason(user, "Week Three Season");
    const rightHome = screen.getByRole("region", { name: "right module home" });
    expect(within(rightHome).getByRole("button", { name: "Open right Season decks: Week Two Season" })).toBeTruthy();
    expect(within(rightHome).queryByRole("button", { name: /Week Three Season/ })).toBeNull();

    menuSeason.value = NO_SEASON;
    await reloadShellSeason(user, null);
    expect(within(rightHome).getByRole("button", { name: "Open right Season decks: Week Two Season" })).toBeTruthy();
    const library = await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await within(library).findByRole("button", { name: /^Deck X.*cards/ }));
    await within(workspacePane("right")).findByText(deckCount("1 of 40 cards"));
    expect(within(poolPanel).getAllByRole("article", { name: "Lightning Bolt" }).length).toBeGreaterThan(0);

    const requests = seasonRequests(fetchMock);
    expect(requests.some((path) => path.includes("/seasons/season-1/decks/user-1"))).toBe(true);
    expect(requests.filter((path) => !path.includes("/seasons/season-1"))).toEqual([]);
  });

  it("shows the same Season Pool cards and counts as the season workspace", async () => {
    const items = [
      seasonPoolEntry({ quantity: 2 }),
      seasonPoolEntry({
        card: { ...BASE_SEARCH_CARDS[0], id: "plains-m10-230", name: "Plains" },
        id: "included-plains",
        included_basic_land: true,
        quantity: 1
      }),
      seasonPoolEntry({ card: BASE_SEARCH_CARDS[4], id: "ornithopter", quantity: 3 })
    ];
    const workspace = await openSeasonPool({ items });
    await within(workspace.poolPanel).findAllByRole("article", { name: "Lightning Bolt" });
    const workspacePool = poolSummary(workspace.poolPanel);
    cleanup();

    const { user } = renderVaultWithSeason({ pool: { items } });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" });

    expect(poolSummary(poolPanel)).toEqual(workspacePool);
  });

  it("saves a Weekly Add from the Season Pool and reloads the pool and the open season deck", async () => {
    const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const pool = { items: [seasonPoolEntry({ quantity: 2 })] };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { fetchMock, user } = renderVaultWithSeason({
      deck,
      pool,
      putResponse: () => {
        // The save took one Lightning Bolt out of the pool, and so out of the deck.
        pool.items = [seasonPoolEntry({ quantity: 1 })];
        deck.copies = 1;
        return jsonResponse({
          ...weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
            ...EMPTY_WEEK_ALLOWANCE,
            submitted_cards: 1,
            remaining_cards: 5
          }),
          deck_changes: [seasonDeckChange("removed", "Lightning Bolt", null)]
        });
      },
      submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
        ...EMPTY_WEEK_ALLOWANCE,
        submitted_cards: 2,
        remaining_cards: 4
      })
    });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    await screen.findByText(deckCount("2 of 40 cards"));
    const weeklyAddButton = within(poolPanel).getByRole("button", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
    });

    await user.click(weeklyAddButton);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
    await confirmStep(user, "Save Weekly Add");

    expect(
      await screen.findByText(
        "Weekly Add saved: 1 of 6 cards for Pre-Week 1. Removed 1 Lightning Bolt from Deck X: it's no longer in your pool."
      )
    ).toBeTruthy();
    const deckPanel = screen.getByRole("region", { name: "Deck X" });
    expect(await within(within(deckPanel).getByRole("list", { name: "Deck status" })).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    await waitFor(() => {
      expect(within(poolPanel).queryByLabelText("2 cards in Lightning Bolt stack")).toBeNull();
    });
    expect(
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/seasons/season-1/card-pools/user-1"))
    ).toHaveLength(2);
  });

  it("copies, deletes and creates season decks from the Season Decks module", async () => {
    const { fetchMock, user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const library = await openVaultSeasonModule(user, "right", "Season Decks");
    await within(library).findByRole("button", { name: /^Deck X.*cards/ });

    await user.click(within(library).getByRole("button", { name: "Copy Deck X" }));
    await confirmStep(user, "Copy Deck");
    expect(await screen.findByText("Deck copied.")).toBeTruthy();
    await user.click(await within(library).findByRole("button", { name: "Delete Deck X Copy" }));
    await user.click(within(screen.getByRole("dialog", { name: "Delete Deck X Copy" })).getByRole("button", { name: "Delete deck" }));
    expect(await screen.findByText("Deck deleted.")).toBeTruthy();
    expect(within(library).queryByRole("button", { name: /^Deck X Copy.*cards/ })).toBeNull();

    await user.click(within(library).getByRole("button", { name: /^New (season )?deck$/i }));
    const createDialog = screen.getByRole("dialog", { name: "Create Deck" });
    expect(within(createDialog).getByText("Season decks use the current season minimum-size rule.")).toBeTruthy();
    await user.type(within(createDialog).getByLabelText("Deck name"), "Deck Z");
    await user.click(within(createDialog).getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");
    expect(await screen.findByRole("region", { name: "Deck Z" })).toBeTruthy();

    expect(seasonDeckWrites(fetchMock)).toEqual([
      "POST /api/v1/seasons/season-1/decks/season-deck-1/copy",
      "DELETE /api/v1/seasons/season-1/decks/season-deck-copy",
      "POST /api/v1/seasons/season-1/decks"
    ]);
  });

  // #951: a season deck's Create deck whose answer is lost still made the deck, so the retry must find it, not make a
  // second one. #972: the retry makes a second season deck of that name.
  it("finds the season deck a first Create deck made when its answer was lost (#972: the retry makes a second deck)", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    // What the server holds: deck X and each create that reached it, listed back.
    const made: unknown[] = [];
    const seasonFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestUrl(input).pathname;
      if (path.endsWith("/seasons/season-1/decks") && init?.method === "POST") {
        const answer = await seasonFetch(input, init);
        made.push(((await answer.clone().json()) as { deck: unknown }).deck);
        return answer;
      }
      return path.endsWith("/seasons/season-1/decks/user-1") && (init?.method ?? "GET") === "GET"
        ? jsonResponse({ decks: [seasonDeckSummary(1), ...made] })
        : seasonFetch(input, init);
    }) as typeof fetch;
    const library = await openVaultSeasonModule(user, "right", "Season Decks");
    await within(library).findByRole("button", { name: /^Deck X.*cards/ });
    // Only the first create is held: the retry reaches the server and its answer lands.
    const lost = holdAnswers(
      (url, init) => url.endsWith("/seasons/season-1/decks") && init?.method === "POST" && lost.length === 0
    );

    await user.click(within(library).getByRole("button", { name: /^New (season )?deck$/i }));
    const createDialog = screen.getByRole("dialog", { name: "Create Deck" });
    await user.type(within(createDialog).getByLabelText("Deck name"), "Deck Z");
    await user.click(within(createDialog).getByRole("button", { name: "Save" }));
    await confirmStep(user, "Create deck");
    await waitFor(() => expect(lost).toHaveLength(1));
    await lost[0].lose();
    expect(made).toHaveLength(1);
    expect(await within(await findStepDialog("Create deck")).findByRole("alert")).toBeTruthy();

    await confirmStep(user, "Create deck");
    expect(await screen.findByRole("region", { name: "Deck Z" })).toBeTruthy();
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

  // The modules keep the season they opened with (#471), which may be archived since: its own read says (#914).
  it("only opens and exports a current season's decks once its read finds it archived, and keeps profile decks editable (#914)", async () => {
    let seasonReads = 0;
    const { user } = renderVaultWithSeason({
      deck: { copies: 1 },
      seasonDetail: () => weekTwoSeasonResponse({ seasonStartDate: null, status: seasonReads++ === 0 ? "active" : "archived" })
    });
    const shows = (scope: HTMLElement, name: string | RegExp) => within(scope).queryByRole("button", { name }) !== null;
    const seasonLibrary = await openVaultSeasonModule(user, "left", "Season Decks");
    await within(seasonLibrary).findByRole("button", { name: /^Deck X.*cards/ });
    await waitFor(() => expect(seasonReads).toBeGreaterThan(1));

    await waitFor(() => expect(shows(seasonLibrary, "Copy Deck X")).toBe(false));
    expect(
      [/^New (season )?deck$/i, "Rename Deck X", "Delete Deck X", "Export Deck X"].map((name) => shows(seasonLibrary, name))
    ).toEqual([false, false, false, true]);
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    const profileLibrary = await paneShowing(workspacePane("right"), "Decks");
    await within(profileLibrary).findByRole("button", { name: /^Profile Deck.*cards/ });
    expect(
      [/^New deck$/i, "Rename Profile Deck", "Copy Profile Deck", "Delete Profile Deck"].map((name) =>
        shows(profileLibrary, name)
      )
    ).toEqual([true, true, true, true]);
  });

  it("saves and exports a season deck built from the Season Pool, checking ownership against the season", async () => {
    const { fetchMock, user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));

    dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckPanel).findByText(deckCount("2 of 40 cards"))).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    expect(await screen.findByText("Deck saved.")).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Export to Profile" }));
    expect(within(await findStepDialog("Export to Profile")).getByText("Export Deck X to your profile decks?")).toBeTruthy();
    await confirmStep(user, "Export to Profile");
    expect(await screen.findByText("Exported to profile deck Deck X.")).toBeTruthy();

    expect(seasonDeckWrites(fetchMock)).toEqual([
      "PUT /api/v1/seasons/season-1/decks/season-deck-1/cards",
      "POST /api/v1/seasons/season-1/decks/season-deck-1/export"
    ]);
    const ownershipChecks = () =>
      fetchMock.mock.calls
        .map(([input]) => requestUrl(input).pathname)
        .filter((path) => path.endsWith("/ownership-check"));
    await waitFor(() => {
      expect(ownershipChecks()).toContain("/api/v1/seasons/season-1/decks/ownership-check");
    });
    expect(ownershipChecks()).not.toContain("/api/v1/profile/me/decks/ownership-check");
  });

  it("adds an exported season deck to the loaded profile Decks, keeping an unsaved profile draft", async () => {
    const { fetchMock, user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await user.click(await screen.findByRole("button", { name: "Open left Vault" }));
    const leftPane = workspacePane("left");
    const rightPane = workspacePane("right");
    const vaultPanel = await paneShowing(leftPane, "Vault");
    // The profile Decks are loaded first, with Profile Deck edited but not saved.
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await within(rightPane).findByRole("button", { name: /^Profile Deck.*cards/ }));
    const profileDeckPanel = await within(rightPane).findByRole("region", { name: "Profile Deck" });
    dragSelectedTileToTarget(await findNamedCardTile(vaultPanel, { name: "Serra Angel" }), profileDeckPanel);
    expect(await within(profileDeckPanel).findByText("Unsaved changes")).toBeTruthy();

    await user.click(within(leftPane).getByRole("tab", { name: "Season pool" }));
    await paneShowing(leftPane, "Season pool");
    await user.click(within(rightPane).getByRole("tab", { name: "Season decks" }));
    await user.click(await within(rightPane).findByRole("button", { name: /^Deck X.*cards/ }));
    const seasonDeckPanel = await within(rightPane).findByRole("region", { name: "Deck X" });
    await within(seasonDeckPanel).findByText(deckCount("1 of 40 cards"));
    await user.click(within(seasonDeckPanel).getByRole("button", { name: "Export to Profile" }));
    await confirmStep(user, "Export to Profile");
    expect(await screen.findByText("Exported to profile deck Deck X.")).toBeTruthy();

    // The exported deck joins the loaded profile Decks at once, and the unsaved draft keeps its change.
    await user.click(within(rightPane).getByRole("tab", { name: "Decks" }));
    const profileLibrary = await paneShowing(rightPane, "Decks");
    await user.click(within(profileLibrary).getByRole("button", { name: /^Profile Deck.*cards/ }));
    const reopenedDraft = await within(rightPane).findByRole("region", { name: "Profile Deck" });
    expect(within(reopenedDraft).getByText("Unsaved changes")).toBeTruthy();
    expect(within(reopenedDraft).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    await user.click(within(reopenedDraft).getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await within(rightPane).findByRole("button", { name: /^Deck X.*cards/ }));
    expect(await within(rightPane).findByRole("region", { name: "Deck X" })).toBeTruthy();
    expect(
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname === "/api/v1/profile/me/decks")
    ).toHaveLength(1);
  });

  it("refuses a Season Pool card on a profile deck with a message, while the Vault still fills it", async () => {
    const { user } = renderVaultWithSeason();
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await screen.findByRole("button", { name: /^Profile Deck.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Profile Deck" });
    await within(deckPanel).findByText("Empty deck");

    const boltTile = await findNamedCardTile(poolPanel, { name: "Lightning Bolt" });
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    // The profile deck is not offered as a place for Season Pool cards.
    expect(deckPanel.className).not.toContain("psl-deck-drop-target");
    dragSelectedTileToTarget(boltTile, deckPanel);

    expect(await screen.findByText("Profile decks can only use cards from Card Search and your Vault.")).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();

    await user.click(within(poolPanel).getByRole("tab", { name: "Vault" }));
    const vaultPanel = await screen.findByRole("region", { name: "Vault" });
    dragSelectedTileToTarget(await findNamedCardTile(vaultPanel, { name: "Serra Angel" }), deckPanel);
    expect(await within(deckPanel).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
  });

  it("refuses a Vault card on a season deck with a message and leaves the Vault and the deck as they were", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await user.click(await screen.findByRole("button", { name: "Open left Vault" }));
    const vaultPanel = await screen.findByRole("region", { name: "Vault" });
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));

    const serraTile = await findNamedCardTile(vaultPanel, { name: "Serra Angel" });
    dragSelectedTileToTarget(serraTile, deckPanel);
    expect(await screen.findByText("Season decks can only use cards from your Season Pool.")).toBeTruthy();
    // A pointer drag is refused the same way.
    fireEvent.mouseDown(serraTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(deckPanel, { clientX: 80, clientY: 80 });

    expect(within(deckPanel).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    // A Vault card dragged out and dropped elsewhere leaves the Vault; a refused one stays.
    expect(within(vaultPanel).getByLabelText("2 cards in Serra Angel stack")).toBeTruthy();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // The selection bar's Add button takes what a drop takes, and refuses what a drop refuses (#935).
  it("adds a selected Season Pool card to the open season deck with Add to <deck>, checking ownership against the season", async () => {
    const { fetchMock, user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));
    const seasonChecks = () =>
      fetchMock.mock.calls.filter(
        ([input]) => requestUrl(input).pathname === "/api/v1/seasons/season-1/decks/ownership-check"
      ).length;
    const checksBeforeAdd = seasonChecks();

    await user.click(
      within(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" })).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    const selection = within(poolPanel).getByRole("group", { name: "Selection" });
    expect(within(selection).queryByRole("button", { name: "Add to Vault" })).toBeNull();
    await user.click(within(selection).getByRole("button", { name: "Add to Deck X" }));

    expect(await within(deckPanel).findByText(deckCount("2 of 40 cards"))).toBeTruthy();
    expect((within(deckPanel).getByRole("button", { name: "Save Deck" }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(poolPanel).queryByRole("group", { name: "Selection" })).toBeNull();
    await waitFor(() => expect(seasonChecks()).toBeGreaterThan(checksBeforeAdd));
  });

  it("refuses a Season Pool card's Add to a profile deck with the drop's message", async () => {
    const { user } = renderVaultWithSeason();
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await screen.findByRole("button", { name: /^Profile Deck.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Profile Deck" });
    await within(deckPanel).findByText("Empty deck");

    await user.click(
      within(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" })).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    await user.click(
      within(within(poolPanel).getByRole("group", { name: "Selection" })).getByRole("button", {
        name: "Add to Profile Deck"
      })
    );

    expect(await screen.findByText("Profile decks can only use cards from Card Search and your Vault.")).toBeTruthy();
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    // A refused Add keeps the selection.
    expect(within(poolPanel).getByRole("group", { name: "Selection" })).toBeTruthy();
  });

  it("refuses a Season Pool card's Add to an archived season's deck with the lock reason, in the page toast", async () => {
    let seasonReads = 0;
    const { user } = renderVaultWithSeason({
      deck: { copies: 1 },
      seasonDetail: () => weekTwoSeasonResponse({ seasonStartDate: null, status: seasonReads++ === 0 ? "active" : "archived" })
    });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));
    await waitFor(() => expect(seasonReads).toBeGreaterThan(1));

    await user.click(
      within(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" })).getByRole("checkbox", {
        name: "Select Lightning Bolt"
      })
    );
    await user.click(
      within(within(poolPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Deck X" })
    );

    const refusal = await screen.findByText("Decks can't change once the season is archived.");
    expect(refusal.closest('[role="status"]')).toBeTruthy();
    expect(deckPanel.contains(refusal)).toBe(false);
    expect(within(deckPanel).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(poolPanel).getByRole("group", { name: "Selection" })).toBeTruthy();
  });

  it("refuses a Vault card's Add to a season deck with the drop's message", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await user.click(await screen.findByRole("button", { name: "Open left Vault" }));
    const vaultPanel = await screen.findByRole("region", { name: "Vault" });
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));

    await user.click(
      within(await findNamedCardTile(vaultPanel, { name: "Serra Angel" })).getByRole("checkbox", {
        name: "Select Serra Angel"
      })
    );
    await user.click(
      within(within(vaultPanel).getByRole("group", { name: "Selection" })).getByRole("button", { name: "Add to Deck X" })
    );

    expect(await screen.findByText("Season decks can only use cards from your Season Pool.")).toBeTruthy();
    expect(within(deckPanel).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a season deck's card on a profile deck and keeps it in the season deck", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await openVaultSeasonModule(user, "left", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const seasonDeckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(seasonDeckPanel).findByText(deckCount("1 of 40 cards"));
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await screen.findByRole("button", { name: /^Profile Deck.*cards/ }));
    const profileDeckPanel = await screen.findByRole("region", { name: "Profile Deck" });
    await within(profileDeckPanel).findByText("Empty deck");

    const boltTile = await findNamedCardTile(seasonDeckPanel, { name: "Lightning Bolt" });
    dragSelectedTileToTarget(boltTile, profileDeckPanel);
    expect(await screen.findByText("Profile decks can only use cards from Card Search and your Vault.")).toBeTruthy();
    fireEvent.mouseDown(boltTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(profileDeckPanel, { clientX: 80, clientY: 80 });

    expect(within(seasonDeckPanel).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(seasonDeckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(profileDeckPanel).getByText("Empty deck")).toBeTruthy();
  });

  it("switches a season deck and a profile deck between Grid and List together, as one remembered choice (AID-717)", async () => {
    window.localStorage.removeItem("psl.deckCards.view");
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await openVaultSeasonModule(user, "left", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const seasonDeckPanel = await screen.findByRole("region", { name: "Deck X" });
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await screen.findByRole("button", { name: /^Profile Deck.*cards/ }));
    const profileDeckPanel = await screen.findByRole("region", { name: "Profile Deck" });
    const seasonView = within(within(seasonDeckPanel).getByRole("group", { name: "Deck card view" }));
    const profileView = within(within(profileDeckPanel).getByRole("group", { name: "Deck card view" }));

    await user.click(profileView.getByRole("button", { name: "List view" }));
    expect(seasonView.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");

    await user.click(seasonView.getByRole("button", { name: "Grid view" }));
    expect(profileView.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe("true");
    window.localStorage.removeItem("psl.deckCards.view");
  });

  it("switches the season and profile deck libraries between Large and Small together, as one remembered choice (AID-719)", async () => {
    window.localStorage.removeItem("psl.deckLibrary.density");
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const seasonLibrary = await openVaultSeasonModule(user, "left", "Season Decks");
    await within(seasonLibrary).findByRole("button", { name: /^Deck X.*cards/ });
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    const profileLibrary = await paneShowing(workspacePane("right"), "Decks");
    await within(profileLibrary).findByRole("button", { name: /^Profile Deck.*cards/ });
    const seasonDensity = within(within(seasonLibrary).getByRole("group", { name: "Deck library density" }));
    const profileDensity = within(within(profileLibrary).getByRole("group", { name: "Deck library density" }));

    await user.click(profileDensity.getByRole("button", { name: "Small density" }));
    expect(seasonDensity.getByRole("button", { name: "Small density" }).getAttribute("aria-pressed")).toBe("true");

    await user.click(seasonDensity.getByRole("button", { name: "Large density" }));
    expect(profileDensity.getByRole("button", { name: "Large density" }).getAttribute("aria-pressed")).toBe("true");
    window.localStorage.removeItem("psl.deckLibrary.density");
  });

  it("refuses a season deck's card dropped on the profile Vault, while its own Season Pool still takes it out", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    await openVaultSeasonModule(user, "left", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));
    await user.click(screen.getByRole("button", { name: "Open right Vault" }));
    const vaultPanel = await screen.findByRole("region", { name: "Vault" });
    await within(vaultPanel).findByLabelText("2 cards in Serra Angel stack");
    const page = document.querySelector(".psl-vault-page") as HTMLElement;

    const boltTile = await findNamedCardTile(deckPanel, { name: "Lightning Bolt" });
    fireEvent.mouseDown(boltTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    expect(await screen.findByText("Cards can't move between your season and your Vault.")).toBeTruthy();
    // No later missed-drop cleanup takes the card out either.
    fireEvent.mouseUp(page, { clientX: 90, clientY: 90 });
    dragSelectedTileToTarget(boltTile, vaultPanel);

    expect(within(deckPanel).getByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(vaultPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(vaultPanel).getByLabelText("2 cards in Serra Angel stack")).toBeTruthy();
    expect((within(vaultPanel).getByRole("button", { name: "Save Vault" }) as HTMLButtonElement).disabled).toBe(true);

    // Dragged out to its own world's Season Pool, the card still leaves the deck.
    const rightPane = workspacePane("right");
    await user.click(within(rightPane).getByRole("tab", { name: "Season pool" }));
    const poolPanel = await paneShowing(rightPane, "Season pool");
    fireEvent.mouseDown(await findNamedCardTile(deckPanel, { name: "Lightning Bolt" }), { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(poolPanel, { clientX: 80, clientY: 80 });
    await confirmStep(user, "Remove card");
    await waitFor(() => {
      expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    });
    expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
  });

  it("refuses a profile deck's card dropped on the Season Pool and keeps it in the deck", async () => {
    const { user } = renderVaultWithSeason({ profileDeckHasSerra: true });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" });
    const poolBefore = poolSummary(poolPanel);
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
    await user.click(await screen.findByRole("button", { name: /^Profile Deck.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Profile Deck" });
    const serraTile = await findNamedCardTile(deckPanel, { name: "Serra Angel" });
    const deckCount = within(within(deckPanel).getByRole("list", { name: "Deck status" })).getByText(/ cards$/)
      .textContent;
    const page = document.querySelector(".psl-vault-page") as HTMLElement;

    fireEvent.mouseDown(serraTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(poolPanel, { clientX: 80, clientY: 80 });
    expect(await screen.findByText("Cards can't move between your season and your Vault.")).toBeTruthy();
    fireEvent.mouseUp(page, { clientX: 90, clientY: 90 });
    dragSelectedTileToTarget(serraTile, poolPanel);

    expect(within(deckPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(
      within(within(deckPanel).getByRole("list", { name: "Deck status" })).getByText(/ cards$/).textContent
    ).toBe(deckCount);
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(poolSummary(poolPanel)).toEqual(poolBefore);
  });

  it("keeps an unsaved season deck marked Unsaved changes when its pane switches away and back", async () => {
    // The leave-page warning from #361 is not built yet; this is the unsaved-deck warning the season workspace has.
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));
    dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckPanel).findByText("Unsaved changes")).toBeTruthy();

    const rightPane = workspacePane("right");
    await user.click(within(rightPane).getByRole("tab", { name: "Vault" }));
    await paneShowing(rightPane, "Vault");
    await user.click(within(rightPane).getByRole("tab", { name: "Season decks" }));
    await user.click(await within(rightPane).findByRole("button", { name: /^Deck X.*cards/ }));

    const reopenedDeck = await screen.findByRole("region", { name: "Deck X" });
    expect(within(reopenedDeck).getByText("Unsaved changes")).toBeTruthy();
    expect(within(reopenedDeck).getByText(deckCount("2 of 40 cards"))).toBeTruthy();
  });

  it("says Copy Deck and Export to Profile leave out a deck's unsaved changes, only while it has some (#548)", async () => {
    const { user } = renderVaultWithSeason({ deck: { copies: 1 } });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    const openDeckX = async () => {
      await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
      return screen.findByRole("region", { name: "Deck X" });
    };
    // Opens each step from Deck X, checks its whole message and cancels it.
    const expectStepMessages = async (deckPanel: HTMLElement, exportMessage: string, copyMessage: string) => {
      await user.click(within(deckPanel).getByRole("button", { name: "Export to Profile" }));
      const exportStep = await findStepDialog("Export to Profile");
      expect(within(exportStep).getByText(exportMessage)).toBeTruthy();
      await user.click(within(exportStep).getByRole("button", { name: "Cancel" }));
      await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
      await user.click(screen.getByRole("button", { name: "Copy Deck X" }));
      const copyStep = await findStepDialog("Copy Deck");
      expect(within(copyStep).getByText(copyMessage)).toBeTruthy();
      await user.click(within(copyStep).getByRole("button", { name: "Cancel" }));
    };

    let deckPanel = await openDeckX();
    await within(deckPanel).findByText(deckCount("1 of 40 cards"));
    await expectStepMessages(deckPanel, "Export Deck X to your profile decks?", "Copy Deck X into a new deck?");

    deckPanel = await openDeckX();
    dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckPanel).findByText("Unsaved changes")).toBeTruthy();
    await expectStepMessages(
      deckPanel,
      "Export Deck X to your profile decks? Your unsaved changes to Deck X are not included. Save first to include them.",
      "Copy Deck X into a new deck? Your unsaved changes to Deck X are not included. Save first to include them."
    );
  });

  it("copies and saves a deck a Weekly Add save changed while it had unsaved edits (#534)", async () => {
    const { fetchMock, user } = await openDeckXChangedByWeeklyAdd();
    // Deck X's save answers with the cards it sent, as the server stores them.
    const sentDeckCards: unknown[] = [];
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "PUT" && requestUrl(input).pathname.endsWith("/seasons/season-1/decks/season-deck-1/cards")) {
        const { cards } = JSON.parse(String(init.body)) as { cards: unknown[] };
        sentDeckCards.push(cards);
        return jsonResponse(seasonDeckDetailEnvelope(cards.length));
      }
      return baseFetch(input, init);
    });

    // The copy is of the deck the server holds, so it loads instead of taking the cards from before the Weekly Add.
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(screen.getByRole("button", { name: "Copy Deck X" }));
    await confirmStep(user, "Copy Deck");
    expect(await screen.findByText("Deck copied.")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: /^Deck X Copy.*cards/ }));
    const copyPanel = await screen.findByRole("region", { name: "Deck X Copy" });
    expect(await within(copyPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();

    // Saving Deck X names the Weekly Add change; once saved, the note goes.
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(await screen.findByRole("button", { name: /^Deck X(?! Copy).*cards/ }));
    const deckPanel = await screen.findByRole("region", { name: "Deck X" });
    expect(within(deckPanel).getByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    expect(
      within(await findStepDialog("Save Deck")).getByText(
        "Save Deck X? 1 card added. Your Weekly Add changed this deck, so this save may be refused. Reload on the deck shows the change."
      )
    ).toBeTruthy();
    await confirmStep(user, "Save Deck");
    expect(await screen.findByText("Deck saved.")).toBeTruthy();
    // It saves the player's three Lightning Bolts, not the deck the Weekly Add left.
    const boltPrintingId = BASE_SEARCH_CARDS[0].id;
    expect(sentDeckCards).toEqual([
      [
        { card_printing_id: boltPrintingId, selected_card_id: "selected-bolt-1" },
        { card_printing_id: boltPrintingId, selected_card_id: "selected-bolt-2" },
        { card_printing_id: boltPrintingId }
      ]
    ]);
    expect(within(deckPanel).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
  });

  it("discards the edits of a deck a Weekly Add save changed by loading the deck it saved (#534)", async () => {
    const { user } = await openDeckXChangedByWeeklyAdd();
    const deckPanel = screen.getByRole("region", { name: "Deck X" });

    await user.click(within(deckPanel).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
  });

  it("discards to the server's current deck when a Weekly Add changes it while the Discard step is open (#534)", async () => {
    const { deck, deckPanel, fetchMock, pool, user } = await openDeckXWithUnsavedBolt();
    const deckXLoads = () =>
      fetchMock.mock.calls.filter(([input]) =>
        requestUrl(input).pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")
      ).length;

    await user.click(within(deckPanel).getByRole("button", { name: "Discard Deck" }));
    await findStepDialog("Discard Deck");
    await announceWeeklyAddChangedDeckX({ deck, fetchMock, pool });
    expect(await within(deckPanel).findByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
    const loadsBefore = deckXLoads();

    // The step opened before the Weekly Add, but discarding loads the deck the server holds now.
    await confirmStep(user, "Discard Deck");
    expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(deckXLoads()).toBe(loadsBefore + 1);
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
  });

  it("copies the server's current deck when a Weekly Add changes it while the Copy step is open (#534)", async () => {
    const { deck, fetchMock, pool, user } = await openDeckXWithUnsavedBolt();

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(screen.getByRole("button", { name: "Copy Deck X" }));
    await findStepDialog("Copy Deck");
    await announceWeeklyAddChangedDeckX({ deck, fetchMock, pool });

    // The step opened before the Weekly Add, but the copy loads instead of taking the cards from before it.
    await confirmStep(user, "Copy Deck");
    expect(await screen.findByText("Deck copied.")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: /^Deck X Copy.*cards/ }));
    const copyPanel = await screen.findByRole("region", { name: "Deck X Copy" });
    expect(await within(copyPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
  });

  it("copies the server's current deck when a Weekly Add changes a deck without unsaved edits while the Copy step is open (#534)", async () => {
    const pool = { items: [seasonPoolEntry({ quantity: 2 })] };
    const deck: SeasonDeckFixture = { copies: 2 };
    const { fetchMock, user } = renderVaultWithSeason({ deck, pool });
    await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    await within(await screen.findByRole("region", { name: "Deck X" })).findByText(deckCount("2 of 40 cards"));

    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(screen.getByRole("button", { name: "Copy Deck X" }));
    await findStepDialog("Copy Deck");
    await announceWeeklyAddChangedDeckX({ deck, fetchMock, pool });

    // The step opened on the two cards Deck X held then, but the copy is of the one it holds now.
    await confirmStep(user, "Copy Deck");
    expect(await screen.findByText("Deck copied.")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: /^Deck X Copy.*cards/ }));
    const copyPanel = await screen.findByRole("region", { name: "Deck X Copy" });
    expect(await within(copyPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
  });
});

const STALE_DECK_MESSAGE = "This deck changed since you opened it. Reload it, then make your changes again.";
const WEEKLY_ADD_CHANGED_DECK_NOTE =
  "Your Weekly Add changed this deck. Reload it to see the change; reloading drops your unsaved edits.";
const REFUSED_SAVE_DECK_NOTE =
  "This deck changed since you opened it. Reload it to see the change; reloading drops your unsaved edits.";

function staleDeckResponse(kind: "profile" | "season") {
  return jsonResponse({ error: { code: `${kind}_deck_stale`, message: STALE_DECK_MESSAGE } }, { status: 409 });
}

// /vault with a deck of one saved card open and a second one unsaved. The server refuses a save sent with another
// version than its deck's; another tab's save is a new server.copies (#810).
async function openDeckOnAVersionedServer(kind: "profile" | "season") {
  const isSeason = kind === "season";
  const server = { copies: 1 };
  const { fetchMock, user } = renderVaultWithSeason({ deck: server, profileDeckHasSerra: true });
  const deckDetail = () =>
    isSeason
      ? seasonDeckDetailEnvelope(server.copies)
      : profileDeckDetailEnvelope({ cards: savedSerras(server.copies), name: "Profile Deck" });
  const sentVersions: unknown[] = [];
  const baseFetch = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    const { pathname } = requestUrl(input);
    if (pathname.endsWith("/profile/me/decks/deck-1") && !isSeason && !init?.method) {
      return jsonResponse(deckDetail());
    }
    if (!/\/decks\/[^/]+\/cards$/.test(pathname) || init?.method !== "PUT") {
      return baseFetch(input, init);
    }
    const { cards, version } = JSON.parse(String(init.body)) as { cards: unknown[]; version?: string };
    sentVersions.push(version);
    if (version !== `${kind}-version-${server.copies}`) {
      return staleDeckResponse(kind);
    }
    server.copies = cards.length;
    return jsonResponse(deckDetail());
  });

  const deckName = isSeason ? "Deck X" : "Profile Deck";
  if (isSeason) {
    await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
  } else {
    await user.click(await screen.findByRole("button", { name: "Open left Vault" }));
    await user.click(screen.getByRole("button", { name: "Open right Decks" }));
  }
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${deckName}.*cards`) }));
  const deckPanel = await screen.findByRole("region", { name: deckName });
  const findCount = (copies: number) =>
    within(deckPanel).findByText(deckCount(`${copies} of ${isSeason ? 40 : 60} cards`));
  const addCard = async () => {
    const card = { name: isSeason ? "Lightning Bolt" : "Serra Angel" };
    dragSelectedTileToTarget(await findNamedCardTile(workspacePane("left"), card), deckPanel);
  };
  await findCount(1);
  await addCard();
  expect(await findCount(2)).toBeTruthy();

  // Saves the open deck, which another tab saved with three cards meanwhile; the refused step closes.
  const saveAfterAnotherTab = async () => {
    server.copies = 3;
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    const step = await findStepDialog("Save Deck");
    expect(await within(step).findByText(STALE_DECK_MESSAGE)).toBeTruthy();
    await user.click(within(step).getByRole("button", { name: "Cancel" }));
  };
  return { addCard, deckName, deckPanel, findCount, saveAfterAnotherTab, sentVersions, user };
}

describe("a deck another tab changed (#810)", () => {
  it.each(["profile", "season"] as const)(
    "keeps the draft of a refused %s deck save, says why, and saves again after Reload",
    async (kind) => {
      const { addCard, deckName, deckPanel, findCount, saveAfterAnotherTab, sentVersions, user } =
        await openDeckOnAVersionedServer(kind);
      await saveAfterAnotherTab();

      // The edits stay, and the deck says what happened once the step is closed.
      expect(await findCount(2)).toBeTruthy();
      expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
      expect(within(deckPanel).getByText(REFUSED_SAVE_DECK_NOTE)).toBeTruthy();
      await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
      const step = await findStepDialog("Save Deck");
      expect(
        within(step).getByText(
          `Save ${deckName}? 1 card added. This deck changed since you opened it, so this save may be refused. Reload on the deck shows the change.`
        )
      ).toBeTruthy();
      await user.click(within(step).getByRole("button", { name: "Cancel" }));

      await user.click(within(deckPanel).getByRole("button", { name: "Reload" }));
      expect(await findCount(3)).toBeTruthy();
      expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
      expect(within(deckPanel).queryByText(REFUSED_SAVE_DECK_NOTE)).toBeNull();

      await addCard();
      expect(await findCount(4)).toBeTruthy();
      await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
      await confirmStep(user, "Save Deck");
      expect(await screen.findByText("Deck saved.")).toBeTruthy();
      expect(sentVersions).toEqual([`${kind}-version-1`, `${kind}-version-3`]);
    }
  );

  it("discards the edits of a refused deck save by loading the deck the server holds", async () => {
    const { deckPanel, findCount, saveAfterAnotherTab, user } = await openDeckOnAVersionedServer("profile");
    await saveAfterAnotherTab();

    await user.click(within(deckPanel).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(await findCount(3)).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText(REFUSED_SAVE_DECK_NOTE)).toBeNull();
  });

  it.each([
    { answer: () => staleDeckResponse("season"), failure: "a stale 409", note: REFUSED_SAVE_DECK_NOTE },
    { answer: () => new Response("<html>Conflict</html>", { status: 409 }), failure: "an unreadable 409" },
    { answer: () => Promise.reject(new TypeError("Failed to fetch")), failure: "a network error" },
    {
      answer: () => jsonResponse({ error: { code: "server_error", message: "Down." } }, { status: 500 }),
      failure: "a 500"
    }
  ])(
    "keeps the draft when a Weekly Add changes the deck during a save that ends in $failure",
    async ({ answer, note = WEEKLY_ADD_CHANGED_DECK_NOTE }) => {
      const { deckPanel, deckSave, heldLoads, user } = await weeklyAddDuringDeckXSave();
      const expectDraft = () => {
        expect(within(deckPanel).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
        expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
        expect(leavingWarns()).toBe(true);
        // No load is sent that could land over the draft, before the save fails or after.
        expect(heldLoads).toHaveLength(0);
      };
      expectDraft();
      // Reload would drop the draft the save may still need, so it waits, as Save and Discard do.
      expect(within(deckPanel).getByRole("button", { name: "Reload" })).toHaveProperty("disabled", true);

      await settlePoolLoads(() => deckSave.answer?.(answer()));
      const step = await findStepDialog("Save Deck");
      expect(within(step).getByRole("alert")).toBeTruthy();
      await user.click(within(step).getByRole("button", { name: "Cancel" }));
      await settlePoolLoads(() => undefined);
      expectDraft();
      expect(within(deckPanel).getByText(note)).toBeTruthy();

      await user.click(within(deckPanel).getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(heldLoads).toHaveLength(1));
      await settlePoolLoads(() => heldLoads[0]!.release());
      expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
      expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    }
  );

  it("loads the deck again when its save succeeds after a Weekly Add changed it, and saves next on that version", async () => {
    const { deckPanel, deckSave, heldLoads, poolPanel, sentVersions, user } = await weeklyAddDuringDeckXSave();

    // The save went in before the Weekly Add, so its answer still has the card that was taken out.
    await settlePoolLoads(() => deckSave.answer?.(jsonResponse(seasonDeckDetailEnvelope(3))));
    expect(await screen.findByText("Deck saved.")).toBeTruthy();
    await waitFor(() => expect(heldLoads).toHaveLength(1));
    await settlePoolLoads(() => heldLoads[0]!.release());
    expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(within(deckPanel).queryByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeNull();
    expect(leavingWarns()).toBe(false);

    dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(sentVersions()).toEqual(["season-version-2", "season-version-1"]));
  });

  it.each([
    { copies: 4, edit: "adds a card", saved: 2 },
    // The deck then matches its old saved cards, but not the ones the save stored.
    { copies: 0, edit: "takes back the sent card", saved: 0 }
  ])(
    "keeps an edit that $edit during a save a Weekly Add overtakes, marked",
    async ({ copies, saved }) => {
      const { deckPanel, deckSave, heldLoads, user } = await weeklyAddDuringDeckXSave(saved, async ({ deckPanel, poolPanel, user }) => {
        if (copies > saved) {
          dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
        } else {
          fireEvent.mouseDown(await findNamedCardTile(deckPanel, { name: "Lightning Bolt" }), { clientX: 10, clientY: 10 });
          fireEvent.mouseUp(poolPanel, { clientX: 80, clientY: 80 });
          await confirmStep(user, "Remove card");
        }
        expect(await within(deckPanel).findByText(deckCount(`${copies} of 40 cards`))).toBeTruthy();
      });

      await settlePoolLoads(() => deckSave.answer?.(jsonResponse(seasonDeckDetailEnvelope(saved + 1))));
      expect(await screen.findByText("Deck saved.")).toBeTruthy();
      expect(within(deckPanel).getByText(deckCount(`${copies} of 40 cards`))).toBeTruthy();
      expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
      expect(within(deckPanel).getByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
      expect(heldLoads).toHaveLength(0);

      await user.click(within(deckPanel).getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(heldLoads).toHaveLength(1));
      await settlePoolLoads(() => heldLoads[0]!.release());
      expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    }
  );

  it("loads a new deck whose first detail load failed once a card is added to it", async () => {
    const { fetchMock, user } = renderVaultWithSeason();
    const baseFetch = fetchMock.getMockImplementation()!;
    let failLoads = true;
    fetchMock.mockImplementation(async (input, init) =>
      failLoads && requestUrl(input).pathname.endsWith("/season-deck-3")
        ? jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 })
        : baseFetch(input, init)
    );
    await openVaultSeasonModule(user, "left", "Season Pool");
    await openVaultSeasonModule(user, "right", "Season Decks");
    const deckPanel = await createEmptySeasonDeck(user, "Deck Z");

    failLoads = false;
    dragSelectedTileToTarget(await findNamedCardTile(workspacePane("left"), { name: "Lightning Bolt" }), deckPanel);
    expect(await within(deckPanel).findByText(deckCount("1 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
  });
});

// /vault with Deck X open: its saved Lightning Bolts, two unless given, and one more unsaved. A Weekly Add save, this
// page's or another window's, takes one out of the Season Pool and leaves the deck with one (#534).
async function openDeckXWithUnsavedBolt(saved = 2) {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  const pool = { items: [seasonPoolEntry({ quantity: 2 })] };
  const deck: SeasonDeckFixture = { copies: saved };
  const { fetchMock, user } = renderVaultWithSeason({
    deck,
    pool,
    putResponse: () => {
      pool.items = [seasonPoolEntry({ quantity: 1 })];
      deck.copies = 1;
      return jsonResponse({
        ...weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 1 }], {
          ...EMPTY_WEEK_ALLOWANCE,
          submitted_cards: 1,
          remaining_cards: 5
        }),
        deck_changes: [seasonDeckChange("removed", "Lightning Bolt", null)]
      });
    },
    submission: weeklySubmissionEnvelope([{ card: boltCard, finish: "nonfoil", quantity: 2 }], {
      ...EMPTY_WEEK_ALLOWANCE,
      submitted_cards: 2,
      remaining_cards: 4
    })
  });
  const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
  await openVaultSeasonModule(user, "right", "Season Decks");
  await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
  const deckPanel = await screen.findByRole("region", { name: "Deck X" });
  await within(deckPanel).findByText(deckCount(`${saved} of 40 cards`));
  dragSelectedTileToTarget(await findNamedCardTile(poolPanel, { name: "Lightning Bolt" }), deckPanel);
  expect(await within(deckPanel).findByText(deckCount(`${saved + 1} of 40 cards`))).toBeTruthy();
  return { deck, deckPanel, fetchMock, pool, poolPanel, user };
}

// The same, with Deck X's save out when another window's Weekly Add takes a Lightning Bolt out of the deck (#810).
// editDuringSave runs between the two; heldLoads are the deck loads sent since.
async function weeklyAddDuringDeckXSave(
  saved?: number,
  editDuringSave?: (opened: Awaited<ReturnType<typeof openDeckXWithUnsavedBolt>>) => Promise<void>
) {
  const opened = await openDeckXWithUnsavedBolt(saved);
  const { deck, deckPanel, fetchMock, pool, user } = opened;
  const savePath = "/seasons/season-1/decks/season-deck-1/cards";
  const deckSave = holdSave(fetchMock, savePath);
  const sentVersions = () =>
    vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([input, init]) => init?.method === "PUT" && requestUrl(input).pathname.endsWith(savePath))
      .map(([, init]) => (JSON.parse(String(init?.body)) as { version: unknown }).version);
  await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
  await confirmStep(user, "Save Deck");
  await waitFor(() => expect(deckSave.answer).toBeDefined());
  await editDuringSave?.(opened);
  const heldLoads = holdDeckLoads(deck);
  await announceWeeklyAddChangedDeckX({ deck, fetchMock, pool });
  await settlePoolLoads(() => undefined);
  return { ...opened, deckSave, heldLoads, sentVersions };
}

// Whether closing or reloading the page now asks first.
function leavingWarns() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

// The same, after this page's Weekly Add save took a Lightning Bolt out of the Season Pool and the deck (#534).
async function openDeckXChangedByWeeklyAdd() {
  const { deckPanel, fetchMock, poolPanel, user } = await openDeckXWithUnsavedBolt();
  const weeklyAddButton = within(poolPanel).getByRole("button", { name: "Weekly Add" });
  await waitFor(() => {
    expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
  });
  await user.click(weeklyAddButton);
  const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
  await user.click(within(dialog).getByRole("button", { name: SAVE_WEEKLY_ADD }));
  await confirmStep(user, "Save Weekly Add");
  expect(await within(deckPanel).findByText(WEEKLY_ADD_CHANGED_DECK_NOTE)).toBeTruthy();
  expect(within(deckPanel).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
  return { fetchMock, user };
}

// Another window's Weekly Add save takes a Lightning Bolt out of the Season Pool and Deck X, and says so (#534).
// The page loads the pool again in the step that marks or reloads the changed decks, so that load shows it is done.
async function announceWeeklyAddChangedDeckX({
  deck,
  fetchMock,
  pool
}: Pick<Awaited<ReturnType<typeof openDeckXWithUnsavedBolt>>, "deck" | "fetchMock" | "pool">) {
  const poolLoads = () =>
    fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/seasons/season-1/card-pools/user-1"))
      .length;
  const loadsBefore = poolLoads();
  pool.items = [seasonPoolEntry({ quantity: 1 })];
  deck.copies = 1;
  const weeklyAddWindow = new BroadcastChannel("psl");
  weeklyAddWindow.postMessage({ deckIds: ["season-deck-1"], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });
  await waitFor(() => expect(poolLoads()).toBe(loadsBefore + 1));
  weeklyAddWindow.close();
}

// The server's copies of a profile deck's Serra Angels.
function savedSerras(copies: number) {
  return Array.from({ length: copies }, (_, index) => ({
    ...PROFILE_VAULT_SERRA_ANGEL_CARD,
    cardId: PROFILE_VAULT_SERRA_ANGEL_CARD.id,
    selectedCardId: `selected-serra-${index + 1}`
  }));
}

// The /vault page for a player whose current season is season-1 ("Week Two Season"): a profile Vault of two
// Serra Angels and "Profile Deck" (empty, or one Serra Angel), plus the season's pool, deck X and Weekly Add (#471).
// Opening the user menu loads the profile again, with menuSeason's current season.
function renderVaultWithSeason({
  deck,
  menuSeason = { value: WEEK_TWO_SEASON },
  pool = { items: [seasonPoolEntry({ quantity: 2 })] },
  profileDeckHasSerra = false,
  putResponse,
  season,
  seasonDetail,
  submission = weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE),
  weeklyStatus
}: {
  deck?: SeasonDeckFixture;
  menuSeason?: { value: Record<string, unknown> };
  pool?: SeasonPoolRowsFixture;
  profileDeckHasSerra?: boolean;
  putResponse?: () => Response;
  // The season the modules open with; it has no start date unless this gives one.
  season?: Parameters<typeof weekTwoSeasonResponse>[0];
  // Answers the season's own request in place of `season`, such as one held or refused.
  seasonDetail?: () => Response | Promise<Response>;
  submission?: unknown;
  // Answers each Weekly Add status load in place of `submission`.
  weeklyStatus?: () => Response | Promise<Response>;
} = {}) {
  vi.mocked(loadSignInProfile).mockResolvedValueOnce({
    avatarUrl: null,
    currentSeason: { seasonId: "season-1", seasonName: "Week Two Season", state: "current" }
  } as unknown as ProfileDetail);
  const profileDeckCards = savedSerras(profileDeckHasSerra ? 1 : 0);
  const profileDeck = (
    profileDeckEnvelope({ cardCount: profileDeckCards.length, name: "Profile Deck" }) as { deck: unknown }
  ).deck;
  const createdSeasonDecks = createdSeasonDecksFetch();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (path.endsWith("/profile/me") && method === "GET") {
      return menuProfileResponse(menuSeason.value);
    }
    if (path.endsWith("/seasons/season-1/card-pools/user-1")) {
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: pool.items,
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      });
    }
    if (path.endsWith("/seasons/season-1/decks/user-1")) {
      return jsonResponse({ decks: deck ? [seasonDeckSummary(deck.copies)] : [] });
    }
    if (deck && path.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
      const response = jsonResponse(seasonDeckDetailEnvelope(deck.copies));
      return deck.hold ? deck.hold(response) : response;
    }
    if (deck && path.endsWith("/seasons/season-1/decks/user-1/season-deck-copy")) {
      const { deck: copied } = seasonDeckDetailEnvelope(deck.copies);
      return jsonResponse({ deck: { ...copied, id: "season-deck-copy", name: "Deck X Copy", position: 1 } });
    }
    const createdSeasonDeck = createdSeasonDecks(url, init);
    if (createdSeasonDeck) {
      return createdSeasonDeck;
    }
    if (deck && path.endsWith("/seasons/season-1/decks/season-deck-1/copy")) {
      return jsonResponse({ deck: { ...seasonDeckSummary(deck.copies), id: "season-deck-copy", name: "Deck X Copy", position: 1 } });
    }
    if (deck && path.endsWith("/seasons/season-1/decks/season-deck-1/cards") && method === "PUT") {
      // The tests that save add one Lightning Bolt to the deck's one.
      return jsonResponse(seasonDeckDetailEnvelope(2));
    }
    if (deck && path.endsWith("/seasons/season-1/decks/season-deck-1/export")) {
      return jsonResponse(profileDeckEnvelope({ deckId: "deck-exported", name: "Deck X" }), { status: 201 });
    }
    if (path.includes("/seasons/season-1/decks/") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/seasons/season-1/card-usage")) {
      return jsonResponse({ decks: [], record: null });
    }
    if (path.endsWith("/seasons/season-1")) {
      return seasonDetail ? seasonDetail() : weekTwoSeasonResponse({ seasonStartDate: null, ...season });
    }
    // The shell's next season, which the viewer is in too.
    if (path.endsWith("/seasons/season-2")) {
      return weekTwoSeasonResponse({ seasonStartDate: null });
    }
    if (path.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      if (method === "PUT" && putResponse) {
        return putResponse();
      }
      return weeklyStatus ? weeklyStatus() : jsonResponse(submission);
    }
    if (path.endsWith("/profile/me/vault")) {
      return jsonResponse(
        profileVaultEnvelope({ card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 2, seasonFloorQuantity: 0 })
      );
    }
    if (path.endsWith("/profile/me/decks") && method === "GET") {
      return jsonResponse(profileDeckListEnvelope([profileDeck]));
    }
    if (path.endsWith("/profile/me/decks/deck-1") && method === "GET") {
      return jsonResponse(profileDeckDetailEnvelope({ cards: profileDeckCards, name: "Profile Deck" }));
    }
    if (path.endsWith("/profile/me/decks/deck-exported") && method === "GET") {
      return jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-exported", name: "Deck X" }));
    }
    return vaultRouteFetch()(input, init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();

  renderVaultRoute();
  return { fetchMock, user };
}

const NO_WEEKLY_ADD_OPEN_NOTE =
  "No Weekly Add is open. Your next one opens when a result for your next match is entered, or when your bye week starts.";

// Serves the season and this Weekly Add status, and returns the Weekly Add button on the Season Vault page,
// or in /vault's Season Pool module for the current season.
async function mountWeeklyAddButton(
  place: "season" | "vault",
  {
    season,
    weeklyStatus
  }: { season?: Parameters<typeof weekTwoSeasonResponse>[0]; weeklyStatus: () => Response | Promise<Response> }
) {
  if (place === "vault") {
    const { fetchMock, user } = renderVaultWithSeason({ season, weeklyStatus });
    const poolPanel = await openVaultSeasonModule(user, "left", "Season Pool");
    return { fetchMock, user, weeklyAddButton: within(poolPanel).getByRole("button", { name: "Weekly Add" }) };
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = requestUrl(input).pathname;
    if (path.endsWith("/seasons/season-1")) {
      return weekTwoSeasonResponse({ seasonStartDate: null, ...season });
    }
    if (path.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      return weeklyStatus();
    }
    return vaultRouteFetch()(input, init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();

  renderSeasonVaultRoute();
  return { fetchMock, user, weeklyAddButton: await screen.findByRole("button", { name: "Weekly Add" }) };
}

// Waits for the Weekly Add status request, then lets the answers already given, like the season's, land.
async function settleWeeklyStatus(fetchMock: ReturnType<typeof vi.fn>) {
  await waitFor(() => {
    expect(
      fetchMock.mock.calls.some(([input]) =>
        requestUrl(input as RequestInfo | URL).pathname.endsWith("/card-pool/weekly-submission")
      )
    ).toBe(true);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

function describedBy(element: Element) {
  const id = element.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id);
}

// The button's line (note or error) is in the button's own row, and nothing there is pinned out of the page flow,
// so the line shows under the button and the space it takes is kept clear of what follows.
function expectLineInButtonRow(weeklyAddButton: HTMLElement, line: HTMLElement, buttonRow: string) {
  const row = weeklyAddButton.parentElement as HTMLElement;
  expect(row.classList.contains(buttonRow)).toBe(true);
  expect(line.parentElement).toBe(row);
  const pinned = [row, weeklyAddButton, line].filter((element) =>
    appCssRulesFor(element).some(({ declarations }) => /position:\s*(absolute|fixed)/.test(declarations))
  );
  expect(pinned).toEqual([]);
}

// The app.css rules whose selectors match the element; jsdom applies no CSS. Rules in @media blocks count too.
function appCssRulesFor(element: Element) {
  return [...normalizedAppStyles.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selectors = "", declarations = ""]) => ({
      declarations,
      selectors: selectors.split(",").map((selector) => selector.trim())
    }))
    .filter(({ selectors }) => selectors.some((selector) => matchesSelector(element, selector)));
}

// What app.css gives the element: the rule of the native disabled buttons beside it (`disabledButtonSelector`),
// and a default cursor.
function appCssLook(element: Element, disabledButtonSelector: string) {
  const rules = appCssRulesFor(element);
  return {
    defaultCursor: rules.some(({ declarations }) => /cursor: default;/.test(declarations)),
    disabledLook: rules.some(({ selectors }) => selectors.includes(disabledButtonSelector))
  };
}

function matchesSelector(element: Element, selector: string) {
  try {
    return element.matches(selector);
  } catch {
    // Not a selector: an at-rule's prelude or a keyframe step.
    return false;
  }
}

const WEEK_TWO_SEASON = { state: "current", season_id: "season-1", season_name: "Week Two Season" };
const WEEK_THREE_SEASON = { state: "current", season_id: "season-2", season_name: "Week Three Season" };
const NO_SEASON = { state: "none", season_id: null, season_name: null };

function menuProfileResponse(currentSeason: Record<string, unknown>): Response {
  return jsonResponse({
    profile: {
      id: "user-1",
      username: "planeswalker",
      display_name: "Planeswalker",
      avatar_url: null,
      selected_title: null,
      available_titles: [],
      current_season: {
        allowed_set: null,
        allowed_set_display: null,
        start_date: null,
        deck_size: null,
        participant_limit: null,
        current_record: null,
        current_standing: null,
        current_win_rate: null,
        packs_remaining: null,
        opponent: null,
        message: null,
        ...currentSeason
      },
      league_stats: {
        career_wins: 0,
        career_losses: 0,
        career_win_rate: "0%",
        most_wins_in_a_season: 0,
        best_regular_season_finish: null,
        longest_win_streak: 0
      },
      playoff_stats: {
        appearances: 0,
        wins: 0,
        losses: 0,
        win_rate: "0%",
        championships: 0,
        best_playoff_finish: null
      },
      vault_summary: {
        cards_available: 0,
        unique_printings: 0,
        cards_available_display: "0 (0)",
        decks_created: 0,
        total_vault_value_display: "Not available"
      }
    }
  });
}

// Opens and closes the user menu, which loads the profile again, and waits for the top bar's Season link to follow.
async function reloadShellSeason(user: ReturnType<typeof userEvent.setup>, seasonName: string | null) {
  const menuButton = screen.getByRole("button", { name: "Open user menu" });
  await user.click(menuButton);
  await user.click(menuButton);
  await waitFor(() => {
    expect(screen.queryByRole("link", { name: /^Season: / })?.getAttribute("title") ?? null).toBe(
      seasonName === null ? null : `Season: ${seasonName}`
    );
  });
}

// Searches for the card in Card Search and selects its tile, ready to drag.
async function selectSearchCard(user: ReturnType<typeof userEvent.setup>, searchPanel: HTMLElement, card: TestCardTarget) {
  await searchPaneCards(user, searchPanel, card.query ?? "");
  const tile = await findNamedCardTile(searchPanel, card);
  await user.click(within(tile).getByRole("checkbox", { name: `Select ${card.name}` }));
  return tile;
}

// A Vault pane whose load failed or is still out hides its card list behind that message, so its count shows
// whether a refused drop added the card anyway (#627).
function expectNoCardInVaultPane(vaultPanel: HTMLElement, card: TestCardTarget) {
  expect(within(vaultPanel).queryByRole("article", { name: card.name })).toBeNull();
  expect(within(vaultPanel).getByText(resultsCount("0 printings · 0 copies"))).toBeTruthy();
}

// Opens a season module from the pane's home card; returns the pane, named for it (#682).
async function openVaultSeasonModule(
  user: ReturnType<typeof userEvent.setup>,
  pane: "left" | "right",
  module: "Season Pool" | "Season Decks"
) {
  const label = module === "Season Pool" ? "Season pool" : "Season decks";
  await user.click(await screen.findByRole("button", { name: `Open ${pane} ${label}: Week Two Season` }));
  return paneShowing(workspacePane(pane), label);
}

function homeCardNames(home: HTMLElement) {
  return within(home)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
}

function seasonRequests(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .map(([input]) => requestUrl(input as RequestInfo | URL).pathname)
    // The user menu's unread count loads with each open (#690); it is no season's load.
    .filter((path) => path.includes("/seasons/") && path !== "/api/v1/seasons/notifications");
}

// Season deck changes sent to the server, as "METHOD path"; ownership checks only read.
function seasonDeckWrites(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .map(([input, init]) => ({ method: (init as RequestInit | undefined)?.method ?? "GET", path: requestUrl(input as RequestInfo | URL).pathname }))
    .filter(({ method, path }) => method !== "GET" && path.includes("/seasons/season-1/decks") && !path.endsWith("/ownership-check"))
    .map(({ method, path }) => `${method} ${path}`);
}

// The pool's card list and its results count, as a player reads them.
function poolSummary(poolPanel: HTMLElement) {
  return {
    cards: poolPanel.querySelector(".psl-vault-card-list")?.textContent,
    total: poolPanel.querySelector(".psl-vault-results-count")?.textContent
  };
}

type SeasonSetFixture = { id: string; code: string; name: string };

// Changes the season in the URL while the season page stays mounted, as in-app navigation does.
function SwitchSeasonButton({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button onClick={() => navigate(to)} type="button">
      Switch season
    </button>
  );
}

type WeeklyAllowanceFixture = {
  allowance_cards: number;
  submitted_cards: number;
  remaining_cards: number;
  season_submitted_cards: number;
  season_remaining_cards: number;
  eligible?: boolean;
  bye_cards?: number;
  week_number?: number;
  open_weeks?: unknown[];
  locked_weeks?: unknown[];
};

type WeeklyPutBody = {
  items: { card_printing_id: string; finish: string; quantity: number }[];
  version: string | null;
};

type SavedPick = { card: { id: string }; finish: string; quantity: number };

// One nonfoil copy of the named card, or a pick with its copies and finish.
type PickFixture = string | [name: string, copies: number, finish?: string];

// Stands in for the server's digest of a week's saved picks (#809): the same picks, in any order, give the same version.
function picksVersion(items: unknown[]): string {
  return (
    (items as SavedPick[])
      .map(({ card, finish, quantity }) => `${card.id} ${finish} ${quantity}`)
      .sort()
      .join(", ") || "no picks"
  );
}

function weeklySubmissionEnvelope(items: unknown[], allowance: WeeklyAllowanceFixture) {
  // Unless a test says otherwise, only the allowance's own week is open, until New York midnight on 2026-06-09.
  const openWeeks = allowance.open_weeks ?? [
    {
      week_number: allowance.week_number ?? 1,
      closes_at: "2026-06-09T04:00:00Z",
      closes_with: "round_end",
      eligible: allowance.eligible ?? true,
      submitted_cards: allowance.submitted_cards
    }
  ];
  return {
    submission: {
      week_number: 1,
      items,
      version: picksVersion(items),
      allowance: {
        week_number: 1,
        season_card_cap: 84,
        eligible: true,
        bye_cards: 0,
        locked_weeks: [],
        ...allowance,
        open_weeks: openWeeks
      }
    }
  };
}

const EMPTY_WEEK_ALLOWANCE: WeeklyAllowanceFixture = {
  allowance_cards: 6,
  submitted_cards: 0,
  remaining_cards: 6,
  season_submitted_cards: 0,
  season_remaining_cards: 84
};

const WEEKLY_ALLOWANCE: WeeklyAllowanceFixture = {
  allowance_cards: 6,
  submitted_cards: 1,
  remaining_cards: 5,
  season_submitted_cards: 10,
  season_remaining_cards: 74
};

async function openWeeklyAddVault(options: Parameters<typeof mountWeeklyAddVault>[0]) {
  const { fetchMock, user, weeklyAddButton } = await mountWeeklyAddVault(options);
  await user.click(weeklyAddButton);
  const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
  return {
    decksPanel: screen.queryByRole("region", { name: "Season decks" }) as HTMLElement,
    dialog,
    fetchMock,
    poolPanel: screen.queryByRole("region", { name: "Season pool" }) as HTMLElement,
    user
  };
}

// A Weekly Add window for Pre-Week 1 whose loads answer with this many saved Lightning Bolts, as served when asked.
// After holdLoads, or from the window's first load with holdFirstLoad, each load waits in heldLoads until the test
// lets it answer; a save stores one Lightning Bolt.
function mountHeldWeeklyAddWindow({ holdFirstLoad = false } = {}) {
  const bolts = (quantity: number) =>
    weeklySubmissionEnvelope(quantity > 0 ? [{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity }] : [], {
      ...EMPTY_WEEK_ALLOWANCE,
      submitted_cards: quantity,
      remaining_cards: 6 - quantity
    });
  let served = bolts(0);
  let isHolding = holdFirstLoad;
  const heldLoads: Array<() => void> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/seasons/season-1")) {
      return weekTwoSeasonResponse({ seasonStartDate: null });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      if (init?.method === "PUT") {
        return jsonResponse({ ...bolts(1), deck_changes: [] });
      }
      const response = jsonResponse(served);
      if (isHolding) {
        await new Promise<void>((resolve) => heldLoads.push(resolve));
      }
      return response;
    }
    return vaultRouteFetch()(input, init);
  }) as unknown as typeof fetch;
  const otherPage = new BroadcastChannel("psl");
  onTestFinished(() => otherPage.close());
  const user = userEvent.setup();
  render(
    <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
  return {
    heldLoads,
    holdLoads: () => {
      isHolding = true;
    },
    otherPage,
    serve: (quantity: number) => {
      served = bolts(quantity);
    },
    user
  };
}

// A Weekly Add window for Pre-Week 1 on a server that, as upsert_weekly_submission does (#809), refuses a list that
// differs from the saved picks unless it was built on them. `saveElsewhere` saves these picks from another device, and
// `announce` tells this page about it as another window of this browser would. `beforeReads` runs before each read of
// the week answers, so a test can fail or hold it.
async function openCheckedWeeklyAddWindow(...picks: PickFixture[]) {
  const pickOf = (pick: PickFixture) => {
    const [name, quantity = 1, finish = "nonfoil"] = typeof pick === "string" ? [pick] : pick;
    return { card: BASE_SEARCH_CARDS.find((card) => card.name === name) as SearchCardFixture, finish, quantity };
  };
  let saved = picks.map(pickOf);
  let weeks: Partial<WeeklyAllowanceFixture> = {};
  let beforeRead: () => Promise<void> | void = () => undefined;
  let reads = 0;
  const sentVersions: unknown[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/seasons/season-1")) {
      return weekTwoSeasonResponse({ seasonStartDate: null });
    }
    if (!url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      return vaultRouteFetch()(input, init);
    }
    if (init?.method === "PUT") {
      const { items, version } = JSON.parse(String(init.body)) as WeeklyPutBody;
      sentVersions.push(version);
      const sent = items.map(({ card_printing_id, finish, quantity }) => ({
        card: BASE_SEARCH_CARDS.find(({ id }) => id === card_printing_id) as SearchCardFixture,
        finish,
        quantity
      }));
      if (picksVersion(sent) !== picksVersion(saved) && version !== picksVersion(saved)) {
        return jsonResponse({ error: { code: "weekly_submission_stale", message: "The picks changed." } }, { status: 409 });
      }
      saved = sent;
    }
    const copies = saved.reduce((total, { quantity }) => total + quantity, 0);
    const response = jsonResponse({
      ...weeklySubmissionEnvelope(saved, {
        ...EMPTY_WEEK_ALLOWANCE,
        submitted_cards: copies,
        remaining_cards: 6 - copies,
        ...weeks
      }),
      deck_changes: []
    });
    if (init?.method !== "PUT") {
      reads += 1;
      await beforeRead();
    }
    return response;
  }) as unknown as typeof fetch;
  const otherPage = new BroadcastChannel("psl");
  onTestFinished(() => otherPage.close());
  const user = userEvent.setup();
  render(
    <MemoryDataRouter initialEntries={["/window/seasons/season-1/weekly-add?week=1"]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
  const weeklyAdd = await screen.findByRole("region", { name: "Weekly Add" });
  await within(weeklyAdd).findByRole("checkbox", { name: "Select Ornithopter" });
  return {
    announce: () =>
      otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" }),
    beforeReads: (run: typeof beforeRead) => {
      beforeRead = run;
    },
    lockWeek: () => {
      weeks = { locked_weeks: [{ week_number: 1, submitted_cards: saved.length }], open_weeks: [] };
    },
    openWeeks: (...weekNumbers: number[]) => {
      weeks = {
        open_weeks: weekNumbers.map((week_number) => ({
          week_number,
          closes_at: "2026-06-09T04:00:00Z",
          closes_with: "round_end",
          eligible: true,
          submitted_cards: saved.length
        }))
      };
    },
    pickedNames: () => weeklyAddPickRows(weeklyAdd).map(([, name]) => name),
    reads: () => reads,
    save: async () => {
      await user.click(within(weeklyAdd).getByRole("button", { name: SAVE_WEEKLY_ADD }));
      await confirmStep(user, "Save Weekly Add");
    },
    saveElsewhere: (...nextPicks: PickFixture[]) => {
      saved = nextPicks.map(pickOf);
    },
    savedNames: () => saved.map(({ card }) => card.name),
    select: (name: string) => user.click(within(weeklyAdd).getByRole("checkbox", { name: `Select ${name}` })),
    sentVersions,
    user,
    weeklyAdd
  };
}

// That window after a refused save whose read of the saved picks failed, with its Try again button; reads work again.
async function openWeeklyAddWithFailedRead() {
  const page = await openCheckedWeeklyAddWindow("Lightning Bolt");
  await page.select("Ornithopter");
  page.saveElsewhere("Lightning Bolt", "Counterspell");
  page.beforeReads(failRead);
  await page.save();
  await within(page.weeklyAdd).findByText(FAILED_READ_NOTE);
  await page.user.click(within(await findStepDialog("Save Weekly Add")).getByRole("button", { name: "Cancel" }));
  page.beforeReads(() => undefined);
  return { button: within(page.weeklyAdd).getByRole("button", { name: "Try again" }), page };
}

const STALE_PICKS_NOTE =
  "This week's picks changed since the page loaded them, so your changes aren't saved. " +
  "Loading the saved picks drops your changes.";
const FAILED_READ_NOTE =
  "This week's picks changed since the page loaded them, so your changes aren't saved. " +
  "The saved picks could not be loaded.";
const PICK_CHANGED_ERROR =
  "This pick changed while you were deciding, so nothing was removed. Cancel and check your picks.";

function failRead() {
  throw new TypeError("Failed to fetch");
}

// The season workspace with its Weekly Add ready to open, and the Season Pool and Decks open when asked for.
async function mountWeeklyAddVault({
  additionalSets = [],
  deck,
  importPreview,
  ownershipCheck,
  pool,
  putResponse,
  submission,
  withDeckY = false
}: {
  additionalSets?: SeasonSetFixture[];
  // With pool: serves season deck "Deck X" holding this many Lightning Bolts and opens it in the Decks pane.
  deck?: SeasonDeckFixture;
  importPreview?: () => Response;
  // Answers the deck builder's ownership checks (#495); without it every check answers no warnings.
  ownershipCheck?: (init?: RequestInit) => Response;
  // Serves this many Lightning Bolts as the Season Pool and opens it beside Decks behind Weekly Add.
  pool?: SeasonPoolFixture;
  putResponse?: (body: WeeklyPutBody) => Response | Promise<Response>;
  submission: unknown;
  // With deck: also serves an empty season deck "Deck Y" after Deck X.
  withDeckY?: boolean;
}) {
  const deckY = { ...seasonDeckSummary(0), id: "season-deck-2", name: "Deck Y", position: 1 };
  const createdSeasonDecks = createdSeasonDecksFetch();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/imports/preview") && importPreview) {
      return importPreview();
    }
    if (url.pathname.endsWith("/seasons/season-1/decks/ownership-check") && ownershipCheck) {
      return ownershipCheck(init);
    }
    if (pool && url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
      const response = jsonResponse(seasonPoolEnvelope(pool.quantity));
      return pool.hold ? pool.hold(response) : response;
    }
    if (pool && url.pathname.endsWith("/seasons/season-1/decks/user-1")) {
      return jsonResponse({ decks: deck ? [seasonDeckSummary(deck.copies), ...(withDeckY ? [deckY] : [])] : [] });
    }
    if (withDeckY && url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-2")) {
      return jsonResponse({ deck: { ...seasonDeckDetailEnvelope(0).deck, ...deckY, groups: [] } });
    }
    const createdSeasonDeck = pool && createdSeasonDecks(url, init);
    if (createdSeasonDeck) {
      return createdSeasonDeck;
    }
    // Deleting any season deck succeeds.
    if (pool && url.pathname.includes("/seasons/season-1/decks/") && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (deck && url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
      const response = jsonResponse(seasonDeckDetailEnvelope(deck.copies));
      return deck.hold ? deck.hold(response) : response;
    }
    if (url.pathname.endsWith("/seasons/season-1")) {
      // No start date keeps the current week at 1 whatever the clock says.
      return weekTwoSeasonResponse({ additionalSets, seasonStartDate: null });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      if (init?.method === "PUT" && putResponse) {
        return putResponse(JSON.parse(String(init.body)) as WeeklyPutBody);
      }
      return jsonResponse(submission);
    }
    return vaultRouteFetch()(input, init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();

  renderSeasonVaultRoute();

  const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
  await waitFor(() => {
    expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("false");
  });
  await waitFor(() => {
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).pathname.endsWith("/seasons/season-1"))).toBe(
      true
    );
  });
  if (pool) {
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    await user.click(screen.getByRole("button", { name: "Open right Season decks" }));
  }
  if (pool && deck) {
    await user.click(await screen.findByRole("button", { name: /^Deck X.*cards/ }));
    if (!deck.hold) {
      await screen.findByText(deckCount(`${deck.copies} of 40 cards`));
    }
  }
  return { fetchMock, user, weeklyAddButton };
}

// From Deck home: creates an empty season deck, which opens.
async function createEmptySeasonDeck(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
  const createDialog = screen.getByRole("dialog", { name: "Create Deck" });
  await user.type(within(createDialog).getByLabelText("Deck name"), name);
  await user.click(within(createDialog).getByRole("button", { name: "Save" }));
  await confirmStep(user, "Create deck");
  return screen.findByRole("region", { name });
}

type SeasonPoolFixture = {
  quantity: number;
  hold?: (response: Response) => Promise<Response>;
};

type SeasonDeckFixture = {
  copies: number;
  hold?: (response: Response) => Promise<Response>;
};

// Holds every later deck detail load until the test settles it; each answers with the deck as it stood when
// asked, and fail answers with a server error.
function holdDeckLoads(deck: SeasonDeckFixture): HeldPoolLoad[] {
  const heldLoads: HeldPoolLoad[] = [];
  deck.hold = (response) =>
    new Promise((resolve) => {
      heldLoads.push({
        fail: () => resolve(jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 })),
        release: () => resolve(response)
      });
    });
  return heldLoads;
}

const TWO_BOLTS_SUBMISSION = weeklySubmissionEnvelope(
  [{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity: 2 }],
  { ...EMPTY_WEEK_ALLOWANCE, submitted_cards: 2, remaining_cards: 4 }
);

// A save that takes one Lightning Bolt out of the pool, and so out of Deck X.
function saveRemovingABolt(pool: SeasonPoolFixture, deck: SeasonDeckFixture) {
  return () => {
    pool.quantity -= 1;
    deck.copies -= 1;
    return jsonResponse({
      ...weeklySubmissionEnvelope([{ card: BASE_SEARCH_CARDS[0], finish: "nonfoil", quantity: 1 }], {
        ...EMPTY_WEEK_ALLOWANCE,
        submitted_cards: 1,
        remaining_cards: 5
      }),
      deck_changes: [seasonDeckChange("removed", "Lightning Bolt", null)]
    });
  };
}

function seasonDeckSummary(copies: number) {
  return {
    id: "season-deck-1",
    season_id: "season-1",
    owner_user_id: "user-1",
    name: "Deck X",
    minimum_legal_card_count: 40,
    max_copies_per_card: null,
    card_count: copies,
    position: 0,
    created_at: "2026-06-05T12:00:00Z",
    updated_at: "2026-06-05T12:00:00Z"
  };
}

// Creating a season deck answers with an empty "season-deck-3", whose detail has the name it was made with.
function createdSeasonDecksFetch() {
  let created: ReturnType<typeof seasonDeckSummary> | null = null;
  return (url: URL, init?: RequestInit): Response | undefined => {
    if (url.pathname.endsWith("/seasons/season-1/decks") && init?.method === "POST") {
      const { name } = JSON.parse(String(init.body)) as { name: string };
      created = { ...seasonDeckSummary(0), id: "season-deck-3", name, position: 2 };
      return jsonResponse({ deck: created });
    }
    if (created && url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-3")) {
      return jsonResponse({ deck: { ...seasonDeckDetailEnvelope(0).deck, ...created, groups: [] } });
    }
    return undefined;
  };
}

function seasonDeckDetailEnvelope(copies: number) {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  return {
    deck: {
      ...seasonDeckSummary(copies),
      has_minimum_size_warning: true,
      minimum_size_shortfall: 40 - copies,
      has_ownership_warnings: false,
      has_copy_limit_warnings: false,
      version: `season-version-${copies}`,
      groups: [
        {
          name: boltCard.name,
          representative_card: boltCard,
          total_quantity: copies,
          owned_quantity: copies,
          uncovered_quantity: 0,
          has_ownership_warning: false,
          allowed_quantity: null,
          excess_quantity: 0,
          has_copy_limit_warning: false,
          selected_cards: Array.from({ length: copies }, (_, index) => ({
            selected_card_id: `selected-bolt-${index + 1}`,
            is_owned: true,
            has_ownership_warning: false,
            card: boltCard
          }))
        }
      ]
    }
  };
}

function seasonDeckChange(kind: "replaced" | "removed", cardName: string, toCardPrintingId: string | null) {
  return {
    deck_id: "season-deck-1",
    deck_name: "Deck X",
    kind,
    card_name: cardName,
    from_card_printing_id: `${cardName.toLowerCase().replace(/ /g, "-")}-old`,
    to_card_printing_id: toCardPrintingId,
    count: 1
  };
}

type HeldPoolLoad = { fail: () => void; release: () => void };

// Holds every later Season Pool load until the test settles it; each answers with the pool as it stood when asked.
function holdPoolLoads(pool: Pick<SeasonPoolFixture, "hold">): HeldPoolLoad[] {
  const heldLoads: HeldPoolLoad[] = [];
  pool.hold = (response) =>
    new Promise((resolve, reject) => {
      heldLoads.push({ fail: () => reject(new TypeError("Failed to fetch")), release: () => resolve(response) });
    });
  return heldLoads;
}

// Settles held loads inside act and lets their results reach the page.
async function settlePoolLoads(settle: () => void) {
  await act(async () => {
    settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function seasonPoolEnvelope(quantity: number) {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  return {
    pool: {
      season_id: "season-1",
      owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
      items:
        quantity > 0
          ? [
              {
                id: "season-entry-lightning-bolt",
                season_id: "season-1",
                owner_user_id: "user-1",
                card: boltCard,
                finish: "nonfoil",
                quantity,
                updated_at: "2026-06-05T12:00:00Z"
              }
            ]
          : [],
      pagination: { limit: 100, offset: 0, has_more: false }
    }
  };
}

async function reopenWeeklyAdd(user: ReturnType<typeof userEvent.setup>) {
  // A successful save closes Weekly Add.
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
  });
  await user.click(screen.getByRole("button", { name: "Weekly Add" }));
  return screen.findByRole("dialog", { name: "Weekly Add" });
}

// Each of Your picks as its copies, card, set and finish (#702).
function weeklyAddPickRows(dialog: HTMLElement) {
  return within(within(dialog).getByRole("list", { name: "Weekly Add picks" }))
    .getAllByRole("listitem")
    .map((row) => {
      const set = within(row).getByText(/^[A-Z0-9]{3}$/);
      return [
        within(row).getByLabelText(/^\d+ selected /).textContent,
        set.previousElementSibling?.textContent,
        set.textContent,
        (within(row).getByRole("combobox") as HTMLSelectElement).value
      ];
    });
}

// Presses + or − on a pick's row once per copy. fireEvent, because the stepper's mousedown guard, for dragging cards,
// swallows user-event's pointer sequence.
function stepPick(dialog: HTMLElement, name: string, copies: number) {
  const list = within(dialog).getByRole("list", { name: "Weekly Add picks" });
  for (let step = 0; step < Math.abs(copies); step += 1) {
    fireEvent.click(within(list).getByRole("button", { name: `${copies > 0 ? "Add" : "Remove"} one ${name}` }));
  }
}

// A stored Season Pool row of the M10 Lightning Bolt, whose printing is non-foil and foil.
function seasonPoolEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "season-entry-lightning-bolt",
    season_id: "season-1",
    owner_user_id: "user-1",
    card: BASE_SEARCH_CARDS[0],
    finish: "nonfoil",
    quantity: 1,
    updated_at: "2026-06-05T12:00:00Z",
    ...overrides
  };
}

type SeasonPoolRowsFixture = {
  finishChange?: (body: unknown) => Response | Promise<Response>;
  // Read on each load, so a test can change the pool between loads.
  items: unknown[];
  hold?: SeasonPoolFixture["hold"];
};

// Opens the Season Pool in the left pane with these rows; finishChange answers its finish changes.
async function openSeasonPool(pool: SeasonPoolRowsFixture) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/seasons/season-1/card-pool/finish-changes") && pool.finishChange) {
      return pool.finishChange(JSON.parse(String(init?.body)));
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
      const response = jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: pool.items,
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      });
      return pool.hold ? pool.hold(response) : response;
    }
    if (url.pathname.endsWith("/seasons/season-1/decks/user-1")) {
      return jsonResponse({ decks: [] });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-usage")) {
      return jsonResponse({ decks: [], record: null });
    }
    if (url.pathname.endsWith("/seasons/season-1")) {
      return weekTwoSeasonResponse({ seasonStartDate: null });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      return jsonResponse(weeklySubmissionEnvelope([], EMPTY_WEEK_ALLOWANCE));
    }
    return vaultRouteFetch()(input, init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();

  renderSeasonVaultRoute();
  await user.click(await screen.findByRole("button", { name: "Open left Season pool" }));
  const poolPanel = await screen.findByRole("region", { name: "Season pool" });
  return { fetchMock, poolPanel, user };
}

// Saved picks named Pick 1, Pick 2, … on copies of the M10 Lightning Bolt fixture.
function numberedPicks(count: number) {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  return Array.from({ length: count }, (_, index) => ({
    card: { ...boltCard, id: `pick-${index + 1}`, name: `Pick ${index + 1}` },
    finish: "nonfoil",
    quantity: 1
  }));
}

function weekTwoSeasonResponse({
  additionalSets,
  inCatchUp = false,
  seasonStartDate = "2026-06-02",
  selectedSet = { id: "set-1", code: "m10", name: "Magic 2010" },
  status = "active",
  // Whether the viewer is an active member; an admin outside the season is not.
  userIsParticipant = true,
  // The server's week for today; the season starts with no start date on week 1.
  weeklyAddCurrentWeek = seasonStartDate === null ? 1 : 2
}: {
  additionalSets?: SeasonSetFixture[];
  inCatchUp?: boolean;
  seasonStartDate?: string | null;
  selectedSet?: SeasonSetFixture;
  status?: string;
  userIsParticipant?: boolean;
  weeklyAddCurrentWeek?: number;
} = {}): Response {
  return jsonResponse({
    season: {
      id: "season-1",
      name: "Week Two Season",
      status,
      catch_up: inCatchUp,
      catch_up_finished_at: null,
      in_catch_up: inCatchUp,
      weekly_add_current_week: weeklyAddCurrentWeek,
      selected_set: selectedSet,
      selected_set_id: selectedSet.id,
      secondary_selected_set: null,
      secondary_selected_set_id: null,
      ...(additionalSets
        ? { additional_selected_sets: additionalSets, additional_selected_set_ids: additionalSets.map((set) => set.id) }
        : {}),
      season_start_date: seasonStartDate,
      week_start_day: "tuesday",
      business_timezone: "UTC",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-09-12",
      playoff_slots: 4,
      participant_limit: 8,
      deck_minimum_size: 40,
      initial_pack_count: 6,
      season_pack_count: 15,
      secondary_season_pack_count: 0,
      include_commissioner_as_member: true,
      max_copies_per_card: 2,
      active_participant_count: 2,
      pending_invite_count: 0,
      current_user_role: userIsParticipant ? "member" : null,
      user_is_participant: userIsParticipant,
      user_has_pending_invite: false,
      lifecycle_phase: "regular_season",
      can_publish: false,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  });
}

describe("Vault finishes (#577)", () => {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  type VaultRow = NonNullable<Parameters<typeof profileVaultEnvelope>[0]>["items"];

  // The Vault holds `rows`, one per printing and finish. A save sets each row's own copies as the
  // server does: season floors and holds stay, and a row left with no copies goes. `boltFinishes`
  // replaces the search Lightning Bolt's finishes.
  function finishVaultFetch(rows: NonNullable<VaultRow>, boltFinishes?: string[]) {
    let stored = rows;
    let version = "vault-v1";
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          items: Array<{ card_printing_id: string; finish: "etched" | "foil" | "nonfoil"; personal_quantity: number }>;
        };
        const isRow = (row: (typeof stored)[number], item: (typeof body.items)[number]) =>
          row.card.id === item.card_printing_id && (row.finish ?? "nonfoil") === item.finish;
        stored = [
          ...stored.map((row) => ({
            ...row,
            personalQuantity: body.items.find((item) => isRow(row, item))?.personal_quantity ?? 0
          })),
          ...body.items
            .filter((item) => !stored.some((row) => isRow(row, item)))
            .map((item) => ({
              card: stored.find((row) => row.card.id === item.card_printing_id)?.card ?? PROFILE_VAULT_LIGHTNING_BOLT_CARD,
              finish: item.finish,
              personalQuantity: item.personal_quantity,
              seasonFloorQuantity: 0
            }))
        ].filter((row) => row.personalQuantity + row.seasonFloorQuantity > 0);
        version = "vault-v2";
        return jsonResponse(profileVaultEnvelope({ items: stored, version }));
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope({ items: stored, version }));
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        const found = (await cardSearchResponse(url).json()) as { items: SearchCardFixture[] };
        return jsonResponse({
          ...found,
          items: found.items.map((item) =>
            item.id === boltCard.id && boltFinishes ? { ...item, finishes: boltFinishes } : item
          )
        });
      }
      return verifiedUserResponse();
    });
  }

  async function openFinishVault(user: ReturnType<typeof userEvent.setup>, pane: "left" | "right" = "left") {
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault", pane);
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    await within(vaultPanel).findAllByRole("article", { name: "Lightning Bolt" });
    return vaultPanel;
  }

  function tileFinishes(vaultPanel: HTMLElement): string[] {
    return within(vaultPanel)
      .getAllByRole("article", { name: "Lightning Bolt" })
      .map(tileFinish)
      .sort();
  }

  // A tile shows only a finish other than Nonfoil (AID-707); its rarity · finish title names every finish.
  function tileFinish(tile: HTMLElement): string {
    return tile.querySelector(".psl-vault-card-meta > span")?.getAttribute("title")?.split(" · ")[1] ?? "";
  }

  function finishTile(vaultPanel: HTMLElement, finish: string): HTMLElement {
    const tile = within(vaultPanel)
      .getAllByRole("article", { name: "Lightning Bolt" })
      .find((article) => tileFinish(article) === finish);
    expect(tile).toBeTruthy();
    return tile as HTMLElement;
  }

  function sentVaults(fetchMock: ReturnType<typeof finishVaultFetch>): unknown[] {
    return fetchMock.mock.calls
      .filter(([, init]) => init?.method === "PUT")
      .map(([, init]) => JSON.parse(String(init?.body)));
  }

  it("shows one card per printing and finish, with its finish, in the grid and the card pop-up", async () => {
    globalThis.fetch = finishVaultFetch([
      { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 0 },
      {
        card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
        finish: "foil",
        personalQuantity: 1,
        seasonFloorQuantity: 1,
        seasonHolds: [{ quantity: 1, seasonId: "season-alpha", seasonName: "Season Alpha" }]
      }
    ]) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openFinishVault(user);

    expect(tileFinishes(vaultPanel)).toEqual(["Foil", "Nonfoil"]);
    // Counts of different cards still count printings.
    expect(within(vaultPanel).getByText(resultsCount("1 printing · 4 copies"))).toBeTruthy();

    await user.click(
      within(finishTile(vaultPanel, "Foil")).getByRole("button", { name: "View details for Lightning Bolt" })
    );
    const dialog = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    const printing = within(dialog).getByRole("group", { name: "Card printing" });
    expect(within(printing).getByText("Foil")).toBeTruthy();
    expect(within(printing).queryByText("Nonfoil")).toBeNull();
    expect(within(printing).getByText("You own 4")).toBeTruthy();
  });

  it("adds a card from search in its printing's preferred finish and saves that finish", async () => {
    const fetchMock = finishVaultFetch(
      [
        {
          card: { ...PROFILE_VAULT_LIGHTNING_BOLT_CARD, finishes: ["etched", "foil"] },
          finish: "etched",
          personalQuantity: 1,
          seasonFloorQuantity: 0
        }
      ],
      ["etched", "foil"]
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openFinishVault(user, "right");
    await searchPaneCards(user, searchPanel, "Lightning");
    const searchTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(searchTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(searchTile, vaultPanel);

    // The printing comes in etched and foil: the new copy is foil, beside the etched one.
    await waitFor(() => expect(tileFinishes(vaultPanel)).toEqual(["Etched", "Foil"]));
    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    expect(within(await findStepDialog("Save Vault")).getByText("Save your Vault? 1 card added.")).toBeTruthy();
    await confirmStep(user, "Save Vault");

    expect(await screen.findByText("Vault saved.")).toBeTruthy();
    expect(sentVaults(fetchMock)).toEqual([
      {
        items: [
          { card_printing_id: boltCard.id, finish: "etched", personal_quantity: 1 },
          { card_printing_id: boltCard.id, finish: "foil", personal_quantity: 1 }
        ],
        vault_version: "vault-v1"
      }
    ]);
  });

  it("moves the player's own copies to another finish with Change finish, never the season-held ones", async () => {
    const fetchMock = finishVaultFetch([
      {
        card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
        personalQuantity: 2,
        seasonFloorQuantity: 1,
        seasonHolds: [{ quantity: 1, seasonId: "season-alpha", seasonName: "Season Alpha" }]
      }
    ]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openFinishVault(user);
    await user.click(within(vaultPanel).getByRole("button", { name: "View details for Lightning Bolt" }));
    const dialog = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    const form = within(dialog).getByRole("form", { name: "Change finish" });
    // Only the player's own copies move, and only to the printing's other finishes.
    const copies = within(form).getByLabelText("Copies") as HTMLInputElement;
    expect([copies.value, copies.min, copies.max]).toEqual(["1", "1", "2"]);
    const newFinish = within(form).getByLabelText("New finish") as HTMLSelectElement;
    expect(Array.from(newFinish.options).map((option) => option.value)).toEqual(["foil"]);

    await user.clear(copies);
    await user.type(copies, "2");
    await user.click(within(form).getByRole("button", { name: "Change finish" }));
    expect(
      within(await findStepDialog("Change finish")).getByText("Move 2 copies of Lightning Bolt from nonfoil to foil?")
    ).toBeTruthy();
    await confirmStep(user, "Change finish");

    // A draft change, like every Vault edit: nothing is sent until Save Vault.
    expect(await screen.findByText("Moved 2 copies to foil. Save Vault to keep this.")).toBeTruthy();
    expect(sentVaults(fetchMock)).toEqual([]);
    expect(tileFinishes(vaultPanel)).toEqual(["Foil", "Nonfoil"]);
    // The nonfoil card keeps only the copy a season holds, whose finish follows the Season Pool.
    expect(within(dialog).queryByRole("form", { name: "Change finish" })).toBeNull();
    await user.click(within(dialog).getAllByRole("button", { name: "Close card details" })[0]!);

    await user.click(
      within(finishTile(vaultPanel, "Foil")).getByRole("button", { name: "View details for Lightning Bolt" })
    );
    const foilDialog = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    const foilForm = within(foilDialog).getByRole("form", { name: "Change finish" });
    expect((within(foilForm).getByLabelText("Copies") as HTMLInputElement).max).toBe("2");
    expect(
      Array.from((within(foilForm).getByLabelText("New finish") as HTMLSelectElement).options).map(
        (option) => option.value
      )
    ).toEqual(["nonfoil"]);
    await user.click(within(foilDialog).getAllByRole("button", { name: "Close card details" })[0]!);

    await user.click(screen.getByRole("button", { name: "Save Vault" }));
    expect(within(await findStepDialog("Save Vault")).getByText("Save your Vault? 2 cards changed finish.")).toBeTruthy();
    await confirmStep(user, "Save Vault");

    expect(await screen.findByText("Vault saved.")).toBeTruthy();
    expect(sentVaults(fetchMock)).toEqual([
      {
        items: [
          { card_printing_id: boltCard.id, finish: "nonfoil", personal_quantity: 0 },
          { card_printing_id: boltCard.id, finish: "foil", personal_quantity: 2 }
        ],
        vault_version: "vault-v1"
      }
    ]);

    // The nonfoil row keeps the copy its season holds, so it survives the save as a held-only row.
    expect(tileFinishes(vaultPanel)).toEqual(["Foil", "Nonfoil"]);
    await user.click(
      within(finishTile(vaultPanel, "Nonfoil")).getByRole("button", { name: "View details for Lightning Bolt" })
    );
    const heldDialog = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    const heldPrinting = within(heldDialog).getByRole("group", { name: "Card printing" });
    expect(within(heldPrinting).getByText("Nonfoil")).toBeTruthy();
    expect(within(heldPrinting).getByText("You own 3")).toBeTruthy();
    expect(within(heldDialog).queryByRole("form", { name: "Change finish" })).toBeNull();
    await user.click(within(heldDialog).getAllByRole("button", { name: "Close card details" })[0]!);

    // Reopened, the Vault reads both rows back: 2 own foil copies and the held nonfoil one.
    cleanup();
    renderVaultRoute();
    const reopenedPanel = await openFinishVault(user);
    expect(tileFinishes(reopenedPanel)).toEqual(["Foil", "Nonfoil"]);
    expect(within(reopenedPanel).getByText(resultsCount("1 printing · 3 copies"))).toBeTruthy();
  });

  it("names each held copy's finish when Delete cannot remove it", async () => {
    globalThis.fetch = finishVaultFetch([
      {
        card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
        personalQuantity: 1,
        seasonFloorQuantity: 1,
        seasonHolds: [{ quantity: 1, seasonId: "season-alpha", seasonName: "Season Alpha" }]
      },
      {
        card: PROFILE_VAULT_LIGHTNING_BOLT_CARD,
        finish: "foil",
        personalQuantity: 0,
        seasonFloorQuantity: 2,
        seasonHolds: [{ quantity: 2, seasonId: "season-alpha", seasonName: "Season Alpha" }]
      }
    ]) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openFinishVault(user);
    for (const finish of ["Nonfoil", "Foil"]) {
      await user.click(within(finishTile(vaultPanel, finish)).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    }
    await user.click(within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" }));
    await confirmStep(user, "Delete 2 cards");

    // Season-held copies keep their Season Pool finish, so the notice names it.
    expect(within(vaultPanel).getByRole("status").textContent).toBe(
      "1 nonfoil copy and 2 foil copies are held by Season Alpha and were not removed."
    );
    expect(tileFinishes(vaultPanel)).toEqual(["Foil", "Nonfoil"]);
  });
});

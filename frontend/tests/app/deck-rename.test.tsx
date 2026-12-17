import { describe, expect, it, onTestFinished, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import {
  BASE_LIGHTNING_BOLT_CARD,
  addSearchCardToDeck,
  cardSearchResponse,
  jsonResponse,
  openDeckFromHome,
  openPaneModule,
  openSourceFromHome,
  ownershipCheckBody,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  setSearchResponse,
  verifiedUserResponse
} from "./vault-test-support";

function deckListItem(id: string, name: string, position: number) {
  return {
    id,
    name,
    minimum_legal_card_count: 60,
    card_count: 0,
    position,
    created_at: "2026-06-01T12:00:00Z",
    updated_at: "2026-06-01T12:00:00Z"
  };
}

// Two profile decks; a rename to the other deck's name is refused as the server does (#466).
// `names` is the server's list; `beforeRenameAnswer` runs after a rename commits, before it answers.
function renameFetch({ beforeRenameAnswer }: { beforeRenameAnswer?: () => void } = {}) {
  const names = new Map([
    ["deck-burn", "Burn"],
    ["deck-angels", "Angels"]
  ]);
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/ownership-check")) {
      return jsonResponse(ownershipCheckBody([]));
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
    if (url.pathname.endsWith("/profile/me/decks") && method === "GET") {
      return jsonResponse(
        profileDeckListEnvelope([...names].map(([id, name], position) => deckListItem(id, name, position)))
      );
    }
    const deckMatch = url.pathname.match(/\/profile\/me\/decks\/([^/]+)$/);
    if (deckMatch && method === "PATCH") {
      const name = (JSON.parse(String(init?.body)) as { name: string }).name.trim();
      if ([...names].some(([id, taken]) => taken === name && id !== deckMatch[1])) {
        return jsonResponse(
          { error: { code: "profile_deck_name_exists", message: "Deck name already exists." } },
          { status: 422 }
        );
      }
      names.set(deckMatch[1], name);
      beforeRenameAnswer?.();
      return jsonResponse(profileDeckEnvelope({ deckId: deckMatch[1], name }));
    }
    if (deckMatch && method === "GET") {
      return jsonResponse(profileDeckDetailEnvelope({ deckId: deckMatch[1], name: names.get(deckMatch[1]) }));
    }
    return verifiedUserResponse();
  });
  return Object.assign(fetchMock, { names });
}

function deckListRequests(fetchMock: ReturnType<typeof renameFetch>): number {
  return fetchMock.mock.calls.filter(
    ([input, init]) => (init?.method ?? "GET") === "GET" && requestUrl(input).pathname.endsWith("/profile/me/decks")
  ).length;
}

function renameRequests(fetchMock: ReturnType<typeof renameFetch>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([input, init]) => `${requestUrl(input).pathname} ${String(init?.body)}`);
}

async function openDeckLibrary(fetchMock: ReturnType<typeof renameFetch>) {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  await within(library).findByRole("button", { name: /^Burn.*cards/ });
  return { library, user };
}

// Another PSL page or window on the "psl" channel, recording what it hears.
function listenAsAnotherPage() {
  const channel = new BroadcastChannel("psl");
  const heard = vi.fn();
  channel.onmessage = (event: MessageEvent) => heard(event.data);
  onTestFinished(() => channel.close());
  return { channel, heard };
}

function leaveWarns(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("Renaming decks (#466)", () => {
  it("renames a deck from the grid through its name field and the confirm step, and tells other windows", async () => {
    const fetchMock = renameFetch();
    const otherPage = listenAsAnotherPage();
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Rename Burn" }));
    const dialog = screen.getByRole("dialog", { name: "Rename Deck" });
    const field = within(dialog).getByLabelText("Deck name") as HTMLInputElement;
    expect(field.value).toBe("Burn");
    await user.clear(field);
    await user.type(field, " Big Burn ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    const step = await findStepDialog("Rename deck");
    expect(within(step).getByText("Rename Burn to Big Burn?")).toBeTruthy();
    await confirmStep(user, "Rename deck");

    expect(await screen.findByText("Deck renamed to Big Burn.")).toBeTruthy();
    expect(renameRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-burn {"name":"Big Burn"}']);
    expect(screen.queryByRole("dialog", { name: "Rename Deck" })).toBeNull();
    expect(within(library).getByRole("button", { name: "Rename Big Burn" })).toBeTruthy();
    expect(within(library).queryByRole("button", { name: "Rename Burn" })).toBeNull();
    await waitFor(() =>
      expect(otherPage.heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckId: "deck-burn", name: "Big Burn", type: "deck-renamed" })
      )
    );
    expect(otherPage.heard.mock.calls.at(-1)?.[0]).not.toHaveProperty("seasonId", expect.anything());

    // The open deck carries the new name too.
    const deckPanel = await openDeckFromHome(user, "Big Burn");
    expect(within(deckPanel).getByRole("heading", { name: "Big Burn" })).toBeTruthy();
  });

  it("renames a deck from the table view", async () => {
    const fetchMock = renameFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    await user.click(within(library).getByRole("button", { name: "Table view" }));

    const row = within(library).getByRole("button", { name: "Open Angels" }).closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Rename Angels" }));
    const field = within(screen.getByRole("dialog", { name: "Rename Deck" })).getByLabelText("Deck name");
    await user.clear(field);
    await user.type(field, "Angel Wings{Enter}");
    await confirmStep(user, "Rename deck");

    expect(await screen.findByText("Deck renamed to Angel Wings.")).toBeTruthy();
    expect(renameRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-angels {"name":"Angel Wings"}']);
    expect(within(library).getByRole("button", { name: "Open Angel Wings" })).toBeTruthy();
    // Renaming opened no deck.
    expect(screen.getByRole("region", { name: "Decks" })).toBe(library);
  });

  it("shows a taken name's error by the field and in the step, keeps the typed name, and Cancel changes nothing", async () => {
    const fetchMock = renameFetch();
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Rename Burn" }));
    const dialog = screen.getByRole("dialog", { name: "Rename Deck" });
    const field = within(dialog).getByLabelText("Deck name") as HTMLInputElement;
    await user.clear(field);
    await user.type(field, "Angels");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await confirmStep(user, "Rename deck");

    // The step stays open with the server's message (#361), and the field shows it too.
    const step = await findStepDialog("Rename deck");
    expect((await within(step).findByRole("alert")).textContent).toBe("Deck name already exists.");
    expect(within(dialog).getByText("Deck name already exists.")).toBeTruthy();
    await user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(field.value).toBe("Angels");

    // Cancel drops the typed name: the deck keeps its name and nothing more is sent.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Rename Deck" })).toBeNull();
    expect(within(library).getByRole("button", { name: "Rename Burn" })).toBeTruthy();
    expect(renameRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-burn {"name":"Angels"}']);
    expect(leaveWarns()).toBe(false);
  });

  it("renames the open deck in place from its header: Escape drops the edit, and an unsaved name warns before leaving", async () => {
    const fetchMock = renameFetch();
    const { user } = await openDeckLibrary(fetchMock);
    const deckPanel = await openDeckFromHome(user, "Burn");
    const startRename = () =>
      user.click(within(deckPanel).getByRole("button", { name: "Rename deck" }));

    // Escape drops the typed name.
    await startRename();
    const field = within(deckPanel).getByLabelText("Deck name") as HTMLInputElement;
    expect(field.value).toBe("Burn");
    await user.clear(field);
    await user.type(field, "Red Burn{Escape}");
    expect(within(deckPanel).queryByLabelText("Deck name")).toBeNull();
    expect(within(deckPanel).getByRole("heading", { name: "Burn" })).toBeTruthy();
    expect(leaveWarns()).toBe(false);

    // A changed, unsaved name counts as unsaved; Stay keeps it (#361).
    await startRename();
    await user.clear(within(deckPanel).getByLabelText("Deck name"));
    await user.type(within(deckPanel).getByLabelText("Deck name"), "Red Burn");
    expect(leaveWarns()).toBe(true);
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(
      within(leaveDialog).getByText("You have unsaved changes to the name of Burn. Leave without saving?")
    ).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((within(deckPanel).getByLabelText("Deck name") as HTMLInputElement).value).toBe("Red Burn");

    await user.click(within(deckPanel).getByRole("button", { name: "Save name" }));
    expect(within(await findStepDialog("Rename deck")).getByText("Rename Burn to Red Burn?")).toBeTruthy();
    await confirmStep(user, "Rename deck");

    expect(await screen.findByText("Deck renamed to Red Burn.")).toBeTruthy();
    const renamedPanel = screen.getByRole("region", { name: "Red Burn" });
    expect(within(renamedPanel).getByRole("heading", { name: "Red Burn" })).toBeTruthy();
    expect(within(renamedPanel).queryByLabelText("Deck name")).toBeNull();
    expect(renameRequests(fetchMock)).toEqual(['/api/v1/profile/me/decks/deck-burn {"name":"Red Burn"}']);
    expect(leaveWarns()).toBe(false);
  });

  it("keeps a typed name when Rename starts again for its deck, and asks before another deck's Rename drops it", async () => {
    const fetchMock = renameFetch();
    const { user } = await openDeckLibrary(fetchMock);
    const typeHeaderName = async () => {
      const deckPanel = await openDeckFromHome(user, "Burn");
      await user.click(within(deckPanel).getByRole("button", { name: "Rename deck" }));
      await user.clear(within(deckPanel).getByLabelText("Deck name"));
      await user.type(within(deckPanel).getByLabelText("Deck name"), "Red Burn");
      // Deck home only switches the view: the typed name is held.
      await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
      return screen.getByRole("region", { name: "Decks" });
    };

    // Another deck's Rename asks first; Stay keeps the typed name exactly (#361).
    let library = await typeHeaderName();
    await user.click(within(library).getByRole("button", { name: "Rename Angels" }));
    const stayStep = await findLeaveDialog();
    expect(within(stayStep).getByText("You have unsaved changes to the name of Burn. Leave without saving?")).toBeTruthy();
    await user.click(within(stayStep).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("dialog", { name: "Rename Deck" })).toBeNull();
    expect(leaveWarns()).toBe(true);

    // Rename on the same deck, here from the library, takes the typed name with it.
    await user.click(within(library).getByRole("button", { name: "Rename Burn" }));
    const sameDeck = screen.getByRole("dialog", { name: "Rename Deck" });
    expect((within(sameDeck).getByLabelText("Deck name") as HTMLInputElement).value).toBe("Red Burn");
    await user.click(within(sameDeck).getByRole("button", { name: "Cancel" }));
    expect(leaveWarns()).toBe(false);

    // Leave without saving drops it and starts the other deck's name.
    library = await typeHeaderName();
    await user.click(within(library).getByRole("button", { name: "Rename Angels" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    const otherDeck = await screen.findByRole("dialog", { name: "Rename Deck" });
    expect((within(otherDeck).getByLabelText("Deck name") as HTMLInputElement).value).toBe("Angels");
    expect(leaveWarns()).toBe(false);
    await user.click(within(otherDeck).getByRole("button", { name: "Cancel" }));
    const burnPanel = await openDeckFromHome(user, "Burn");
    expect(within(burnPanel).getByRole("heading", { name: "Burn" })).toBeTruthy();

    // Nothing was renamed and no rename message showed.
    expect(renameRequests(fetchMock)).toEqual([]);
    expect(screen.queryByText(/^Deck renamed to/)).toBeNull();
  });

  it("settles on the server's name when an older rename's answer arrives late (AID-414)", async () => {
    // A rename in another window commits after this one, before this one answers.
    const fetchMock = renameFetch({
      beforeRenameAnswer: () => {
        fetchMock.names.set("deck-angels", "Charlie");
      }
    });
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.click(within(library).getByRole("button", { name: "Rename Angels" }));
    const field = within(screen.getByRole("dialog", { name: "Rename Deck" })).getByLabelText("Deck name");
    await user.clear(field);
    await user.type(field, "Bravo{Enter}");
    await confirmStep(user, "Rename deck");

    expect(await within(library).findByRole("button", { name: "Rename Charlie" })).toBeTruthy();
    expect(within(library).queryByRole("button", { name: "Rename Bravo" })).toBeNull();
  });

  it("settles on the server's name when an older rename is announced after a newer one, keeping drafts (AID-414)", async () => {
    const fetchMock = renameFetch();
    const { user } = await openDeckLibrary(fetchMock);
    const otherPage = listenAsAnotherPage();
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Burn");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(deckPanel).getByRole("button", { name: "Rename deck" }));
    await user.clear(within(deckPanel).getByLabelText("Deck name"));
    await user.type(within(deckPanel).getByLabelText("Deck name"), "Red Burn");
    const listLoadsBefore = deckListRequests(fetchMock);

    // The server holds Charlie, the later rename; Bravo's message arrives after Charlie's.
    fetchMock.names.set("deck-burn", "Charlie");
    otherPage.channel.postMessage({ deckId: "deck-burn", from: "other-page", name: "Charlie", type: "deck-renamed" });
    await screen.findByRole("region", { name: "Charlie" });
    otherPage.channel.postMessage({ deckId: "deck-burn", from: "other-page", name: "Bravo", type: "deck-renamed" });

    await waitFor(() => expect(deckListRequests(fetchMock)).toBe(listLoadsBefore + 2));
    const settled = await screen.findByRole("region", { name: "Charlie" });
    // Only the name changed: the unsaved card and the typed name stay.
    expect(within(settled).getByText("Unsaved changes")).toBeTruthy();
    expect(within(settled).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect((within(settled).getByLabelText("Deck name") as HTMLInputElement).value).toBe("Red Burn");
  });

  it("shows a deck renamed in another page or window, for this workspace's decks only", async () => {
    const fetchMock = renameFetch();
    const { library } = await openDeckLibrary(fetchMock);
    const otherPage = listenAsAnotherPage();
    // The other window's rename is on the server.
    fetchMock.names.set("deck-angels", "Angel Wings");

    // A season deck with the same id is not this profile deck.
    otherPage.channel.postMessage({
      deckId: "deck-burn",
      from: "other-page",
      name: "Season Burn",
      seasonId: "season-1",
      type: "deck-renamed"
    });
    // Nor is a deck this page doesn't have.
    otherPage.channel.postMessage({ deckId: "deck-elsewhere", from: "other-page", name: "Elsewhere", type: "deck-renamed" });
    otherPage.channel.postMessage({ deckId: "deck-angels", from: "other-page", name: "Angel Wings", type: "deck-renamed" });

    expect(await within(library).findByRole("button", { name: "Rename Angel Wings" })).toBeTruthy();
    expect(within(library).getByRole("button", { name: "Rename Burn" })).toBeTruthy();
    expect(within(library).queryByRole("button", { name: "Rename Elsewhere" })).toBeNull();
    expect(within(library).getAllByRole("button", { name: /^Rename / })).toHaveLength(2);
  });
});

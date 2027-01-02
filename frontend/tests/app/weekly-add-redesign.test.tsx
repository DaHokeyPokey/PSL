import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { AppRoutes } from "../../src/routes/AppRoutes";
import { confirmStep, findStepDialog } from "../confirmStep";
import { cascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT } from "../cssCascade";
import { MemoryDataRouter } from "../dataRouter";
import {
  BASE_SEARCH_CARDS,
  importPrinting,
  jsonResponse,
  previewRow,
  renderSeasonVaultRoute,
  requestUrl,
  resultsCount,
  vaultRouteFetch,
  weeklyAddPreviewEnvelope
} from "./vault-test-support";

// Frames 4 to 6 of PSL mockups/psl-card-search-weekly-add-mockup.html (#702), in the Weekly Add's own window unless a
// test opens the in-page dialog. Saving, loading and refreshing are covered in vault-persistence.test.tsx.

type Pick = { card: unknown; finish: string; quantity: number };

const [BOLT, , , , ORNITHOPTER] = BASE_SEARCH_CARDS;
const DEADLINE = "Open until your next match starts";

// Stored week 3 is Week 2 and stored week 2 is Week 1 (#451). Week 2 is open and Week 1 is locked.
function serveWeeklyAdd({
  allowance = {},
  finishes,
  items = [],
  lockedItems = [],
  onRequest,
  onSeason
}: {
  allowance?: Record<string, unknown>;
  finishes?: string[];
  items?: Pick[];
  lockedItems?: Pick[];
  // Answers an import or a save, or leaves it to the saved picks.
  onRequest?: (url: URL, init?: RequestInit) => Response | undefined;
  // Answers the season itself, to fail it, change it or hold it back.
  onSeason?: () => Response | Promise<Response>;
} = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const answer = onRequest?.(url, init);
    if (answer) {
      return answer;
    }
    const saved = items.reduce((total, item) => total + item.quantity, 0);
    const lockedSaved = lockedItems.reduce((total, item) => total + item.quantity, 0);
    if (url.pathname.endsWith("/seasons/season-1")) {
      return onSeason ? onSeason() : jsonResponse({ season: SEASON });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      // A save names its week in the body.
      const week = init?.body
        ? (JSON.parse(String(init.body)) as { week_number: number }).week_number
        : Number(url.searchParams.get("week_number"));
      const isLocked = week === 2;
      return jsonResponse({
        submission: {
          week_number: week,
          items: isLocked ? lockedItems : items,
          allowance: {
            week_number: week,
            allowance_cards: 84,
            submitted_cards: isLocked ? lockedSaved : saved,
            remaining_cards: 84 - (isLocked ? lockedSaved : saved),
            season_card_cap: 210,
            season_submitted_cards: saved,
            season_remaining_cards: 210 - saved,
            eligible: true,
            bye_cards: 0,
            open_weeks: [{ week_number: 3, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 0 }],
            locked_weeks: [{ week_number: 2, submitted_cards: lockedSaved }],
            ...allowance
          }
        }
      });
    }
    if (finishes && url.pathname.endsWith("/cards/search")) {
      return jsonResponse({
        items: [{ ...BOLT, finishes }],
        pagination: { limit: 100, offset: 0, has_more: false, total_count: 1 }
      });
    }
    return vaultRouteFetch()(input, init);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const SEASON = {
  id: "season-1",
  name: "Season 5",
  status: "active",
  catch_up: false,
  catch_up_finished_at: null,
  in_catch_up: false,
  weekly_add_current_week: 3,
  selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
  selected_set_id: "set-1",
  secondary_selected_set: null,
  secondary_selected_set_id: null,
  season_start_date: "2026-11-29",
  week_start_day: "sunday",
  business_timezone: "UTC",
  season_end_date: "2027-02-27",
  playoff_start_date: "2027-03-07",
  playoff_end_date: "2027-03-14",
  playoff_slots: 4,
  participant_limit: 8,
  deck_minimum_size: 40,
  initial_pack_count: 6,
  season_pack_count: 15,
  secondary_season_pack_count: 0,
  include_commissioner_as_member: true,
  max_copies_per_card: null,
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
};

// The Weekly Add in its own window; `week` is the stored week it opens on.
async function openWindow(options: Parameters<typeof serveWeeklyAdd>[0] & { week?: number } = {}) {
  const fetchMock = serveWeeklyAdd(options);
  const user = userEvent.setup();
  render(
    <MemoryDataRouter initialEntries={[`/window/seasons/season-1/weekly-add?week=${options.week ?? 3}`]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
  const weeklyAdd = await screen.findByRole("region", { name: "Weekly Add" });
  return { fetchMock, header: weeklyAdd.querySelector("header") as HTMLElement, user, weeklyAdd };
}

async function openPicker(options: Parameters<typeof openWindow>[0] = {}) {
  const opened = await openWindow(options);
  await within(opened.weeklyAdd).findByRole("article", { name: "Lightning Bolt" });
  const picks = within(opened.weeklyAdd).getByRole("complementary", { name: "Your picks" });
  return { ...opened, picks, tile: (name: string) => within(opened.weeklyAdd).getByRole("article", { name }) };
}

const pick = (card: unknown, quantity: number, finish = "nonfoil"): Pick => ({ card, finish, quantity });

// Saved picks named Pick 1, Pick 2, … of one copy each.
const numberedPicks = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    pick({ ...BOLT, id: `pick-${index + 1}`, name: `Pick ${index + 1}` }, 1)
  );

// A meter's text beside its bar, such as "This week 12 of 84 used".
function stats(header: HTMLElement) {
  return [...header.querySelectorAll<HTMLElement>(".psl-weekly-add-stat")].map((stat) => ({
    bar: stat.querySelector<HTMLElement>(".psl-meter") as HTMLElement,
    stat,
    text: stat.textContent
  }));
}

describe("Weekly Add: an open week (frame 4, #702)", () => {
  it("draws the cards at the Vault's Large size, so their text can be read", async () => {
    const { tile } = await openPicker();
    const area = tile("Lightning Bolt").closest(".psl-vault-card-scroll-area") as HTMLElement;
    expect(cascadedValue(area, "--psl-vault-search-card-min")).toBe("13.5rem");
  });

  it("opens a card's details from its picture, and picks nothing by it", async () => {
    const { header, tile, user } = await openPicker();
    const picture = within(tile("Lightning Bolt")).getByRole("button", { name: "View details for Lightning Bolt" });
    await user.click(picture);
    const details = await screen.findByRole("dialog", { name: /Lightning Bolt/ });
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 0" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(details.isConnected).toBe(false);
    expect(document.activeElement).toBe(picture);
  });

  it("adds one copy of a card dropped on Your picks, and lights the list up while a card is dragged", async () => {
    const { picks, tile } = await openPicker();
    const bolt = tile("Lightning Bolt");
    const drag = () => ({ dataTransfer: { dropEffect: "", effectAllowed: "", setData: vi.fn(), setDragImage: vi.fn() } });
    const highlight = () => cascadedValue(picks, "box-shadow");
    const resting = highlight();

    // Something dragged in from elsewhere, such as a link, is no card.
    expect(fireEvent.dragOver(picks, drag())).toBe(true);
    fireEvent.drop(picks, drag());
    expect(within(picks).getByText("No cards picked yet.")).toBeTruthy();

    expect(bolt.draggable).toBe(true);
    fireEvent.dragStart(bolt, drag());
    const offered = highlight();
    expect(offered).not.toBe(resting);
    expect(fireEvent.dragOver(picks, drag())).toBe(false);
    expect(highlight()).not.toBe(offered);
    fireEvent.dragLeave(picks, { ...drag(), relatedTarget: document.body });
    expect(highlight()).toBe(offered);
    fireEvent.dragOver(picks, drag());
    fireEvent.drop(picks, drag());
    fireEvent.dragEnd(bolt, drag());
    expect(highlight()).toBe(resting);
    expect(within(picks).getByText(/^1 card · /)).toBeTruthy();

    // Another drop adds another copy, as Add one does.
    fireEvent.dragStart(bolt, drag());
    fireEvent.drop(picks, drag());
    expect(within(picks).getByText(/^2 cards · /)).toBeTruthy();

    // Let go anywhere else, it adds nothing.
    fireEvent.dragStart(bolt, drag());
    fireEvent.dragEnd(bolt, drag());
    fireEvent.drop(picks, drag());
    expect(within(picks).getByText(/^2 cards · /)).toBeTruthy();
    expect(highlight()).toBe(resting);
  });

  it("puts the title, week, both meters, the deadline and the actions in one header row", async () => {
    const { header, weeklyAdd } = await openPicker({ items: [pick(BOLT, 8), pick(ORNITHOPTER, 4)] });

    expect(within(header).getByRole("heading", { level: 1 }).textContent).toBe("Weekly Add");
    const week = within(header).getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    // Week 2 is the season's second week from its start date; a locked week only says it is locked.
    expect(within(week).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Week 1 (locked)",
      "Week 2 · Dec 6 – Dec 12"
    ]);
    expect(week.value).toBe("3");

    const [weekStat, seasonStat] = stats(header);
    expect(weekStat?.text).toBe("This week 12 of 84 used");
    expect(weekStat?.stat.querySelector("b")?.textContent).toBe("12 of 84");
    expect(parseFloat((weekStat?.bar.firstElementChild as HTMLElement).style.width)).toBeCloseTo(14.29, 1);
    expect(seasonStat?.text).toBe("Season 12 of 210 used");
    expect(parseFloat((seasonStat?.bar.firstElementChild as HTMLElement).style.width)).toBeCloseTo(5.71, 1);
    expect(within(header).getByText(DEADLINE).className).toContain("psl-badge");

    expect(within(header).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Cancel",
      "Import",
      "Save Weekly Add · 12"
    ]);
    // The header is the whole top of the window: no second title bar, and no five lines of text under it.
    expect(document.querySelector(".psl-viewer-window-header")).toBeNull();
    expect(document.title).toBe("Weekly Add · Week 2 · PSL");
    expect(within(weeklyAdd).queryByText(/allowed|^Selected:/)).toBeNull();
  });

  it("draws the header, meters and badge at the mockup's sizes", async () => {
    const { header, weeklyAdd } = await openPicker({ items: [pick(BOLT, 12)] });
    const value = (element: Element, property: string | string[]) => cascadedValue(element, property);

    expect(value(header, "display")).toBe("flex");
    expect(value(header, "flex-wrap")).toBe("wrap");
    expect(value(header, "gap")).toBe("0.75rem");
    expect(value(header, "padding")).toBe("0.75rem 1rem");
    expect(value(header, "border-bottom")).toBe("1px solid var(--border-color)");

    const logo = header.querySelector("img") as HTMLElement;
    expect(logo.getAttribute("src")).toBe("/psl-symbol.png");
    expect(value(logo, "width")).toBe("2.375rem");
    const title = within(header).getByRole("heading", { name: "Weekly Add" });
    expect(value(title, "font-size")).toBe("1.25rem");
    expect(value(title, "text-transform")).toBe("uppercase");
    expect(value(title, "letter-spacing")).toBe("0.03em");

    const [week] = stats(header);
    expect(value(week?.stat as HTMLElement, "min-width")).toBe("9.375rem");
    expect(value(week?.stat as HTMLElement, "font-size")).toBe("0.8125rem");
    expect(value(week?.bar as HTMLElement, "height")).toBe("0.375rem");
    expect(value(week?.bar.firstElementChild as HTMLElement, "background")).toBe("var(--accent-gold)");
    const badge = within(header).getByText(DEADLINE);
    expect(value(badge, ["height", "min-height"])).toBe("1.75rem");
    expect(value(badge, "font-size")).toBe("0.8125rem");

    // The window is the mockup's frame: its two panes fill the screen and scroll on their own.
    const body = weeklyAdd.querySelector(".psl-weekly-add-vault") as HTMLElement;
    expect(value(body, "grid-template-columns")).toBe("minmax(0, 1fr) 20rem");
    expect(value(document.querySelector("main") as HTMLElement, "padding")).toBe("0");
    expect(value(weeklyAdd, "height")).toBe("100dvh");
    // The panes scroll on their own, so the window has no empty scrollbar beside them.
    expect(value(document.documentElement, "overflow-y")).toBe("auto");
  });

  it("keeps the meters on the header's first line on a phone, with the picks under the cards", async () => {
    const { header, weeklyAdd } = await openPicker({ items: [pick(BOLT, 12)] });
    const order = (element: Element, viewport = PHONE_VIEWPORT) => cascadedValue(element, "order", [], viewport);

    for (const { stat } of stats(header)) {
      expect(order(stat)).toBe("-1");
      // Two meters and their gap share the phone's one line.
      expect(cascadedValue(stat, "min-width", [], PHONE_VIEWPORT)).toBe("0");
      expect(order(stat, DESKTOP_VIEWPORT)).toBeUndefined();
    }
    expect(order(within(header).getByRole("heading", { name: "Weekly Add" }))).toBeUndefined();

    const body = weeklyAdd.querySelector(".psl-weekly-add-vault") as HTMLElement;
    expect(cascadedValue(body, "grid-template-columns", [], PHONE_VIEWPORT)).toBe("minmax(0, 1fr)");
    expect(cascadedValue(weeklyAdd, "height", [], PHONE_VIEWPORT)).toBe("auto");
  });

  it("uses the same header in the page's own dialog, named by its title and left with Cancel or Escape", async () => {
    serveWeeklyAdd({ items: [pick(BOLT, 12)] });
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    const open = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => expect(open.getAttribute("aria-disabled")).toBe("false"));
    await user.click(open);

    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    const header = dialog.querySelector("header") as HTMLElement;
    expect(within(header).getByRole("heading", { level: 2, name: "Weekly Add" })).toBeTruthy();
    expect(stats(header).map(({ text }) => text)).toEqual(["This week 12 of 84 used", "Season 12 of 210 used"]);
    // The mockup has no × beside Cancel.
    expect(within(dialog).queryByRole("button", { name: "Close Weekly Add" })).toBeNull();
    expect(cascadedValue(dialog, "padding")).toBe("0");
    expect(cascadedValue(dialog, "width")).toBe("min(90rem, 100%)");

    await user.click(within(header).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
    await user.click(open);
    await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
  });

  it("searches with the Vault's filter row, removable chips and results bar, with the cards always shown", async () => {
    const { user, weeklyAdd } = await openPicker();
    const search = within(weeklyAdd);

    expect(search.queryByRole("button", { name: /^(Hide|Show) cards$/ })).toBeNull();
    expect(weeklyAdd.querySelector(".psl-vault-filter-row")).not.toBeNull();
    const bar = weeklyAdd.querySelector(".psl-vault-results-bar") as HTMLElement;
    expect(within(bar).getByText(resultsCount("1–2 of 2"))).toBeTruthy();
    expect(within(bar).getByLabelText("Order source cards")).toBeTruthy();
    expect(within(bar).getByLabelText("Cards per page")).toBeTruthy();
    expect(within(bar).getByRole("navigation", { name: "Weekly Add source pages" })).toBeTruthy();

    await user.click(search.getByRole("button", { name: /^Rarity/ }));
    await user.click(search.getByLabelText("Common"));
    await user.click(search.getByRole("button", { name: "Search" }));
    expect(await search.findByText(resultsCount("1 of 1"))).toBeTruthy();
    expect(search.getByRole("button", { name: "Remove filter: Common" })).toBeTruthy();

    await user.click(search.getByRole("button", { name: "Clear all" }));
    expect(await search.findByText(resultsCount("1–2 of 2"))).toBeTruthy();
    expect(search.queryByRole("button", { name: "Remove filter: Common" })).toBeNull();
  });

  it("searches without a filter as soon as its chip is removed, keeping the rest of the last search", async () => {
    const { fetchMock, user, weeklyAdd } = await openPicker();
    const search = within(weeklyAdd);
    const lastSearch = () =>
      fetchMock.mock.calls.map(([input]) => requestUrl(input)).filter((url) => url.pathname.endsWith("/cards/search")).at(-1);
    await user.click(search.getByRole("button", { name: /^Rarity/ }));
    await user.click(search.getByLabelText("Common"));
    await user.type(search.getByLabelText("Card search"), "o");
    await user.click(search.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(lastSearch()?.search).toContain("common"));

    // Typed since, and not searched for yet.
    await user.type(search.getByLabelText("Card search"), "rnith");
    await user.click(search.getByRole("button", { name: "Remove filter: Common" }));

    await waitFor(() => expect(lastSearch()?.search).not.toContain("common"));
    expect(lastSearch()?.searchParams.get("q")).toBe("o");
  });

  it("adds one of each card on the page and clears every pick from the results bar", async () => {
    const { header, user, weeklyAdd } = await openPicker({ items: [pick(BOLT, 3)] });
    const addAll = within(weeklyAdd).getByRole("button", { name: "Add 1 of each on this page" }) as HTMLButtonElement;

    // A card already picked keeps its copies, as All did.
    await user.click(addAll);
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 4" })).toBeTruthy();
    expect(addAll.disabled).toBe(true);

    await user.click(within(weeklyAdd).getByRole("button", { name: "Clear all picks" }));
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 0" })).toBeTruthy();
    expect(addAll.disabled).toBe(false);
  });

  it("shows Add under an unpicked card and the stepper and ×N once it is picked, and keeps the focus there", async () => {
    const { header, tile, user } = await openPicker();
    const bolt = tile("Lightning Bolt");
    const add = within(bolt).getByRole("button", { name: "Add one Lightning Bolt" });
    expect(add.textContent).toBe("Add");
    expect(cascadedValue(add, "border")).toBe("1px dashed var(--border-color-strong)");
    expect(cascadedValue(add, ["height", "min-block-size"])).toBe("1.75rem");
    // Add takes the place of the Vault's rarity and number.
    expect(bolt.querySelector(".psl-vault-card-meta")).toBeNull();
    expect(bolt.querySelector(".psl-deck-card-stack-count")).toBeNull();

    add.focus();
    await user.keyboard("{Enter}");
    expect(bolt.querySelector(".psl-vault-card-stepper")).not.toBeNull();
    expect(bolt.querySelector(".psl-deck-card-stack-count")?.textContent).toBe("×1");
    // Add gave way to the stepper, so its + has the focus; the same keys keep adding.
    expect(document.activeElement).toBe(within(bolt).getByRole("button", { name: "Add one Lightning Bolt" }));
    await user.keyboard("{Enter}");
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 2" })).toBeTruthy();

    const removeOne = within(bolt).getByRole("button", { name: "Remove one Lightning Bolt" });
    removeOne.focus();
    await user.keyboard("{Enter}{Enter}");
    expect(bolt.querySelector(".psl-vault-card-stepper")).toBeNull();
    expect(document.activeElement).toBe(within(bolt).getByRole("button", { name: "Add one Lightning Bolt" }));
  });

  it("asks before its checkbox takes a picked card out, with no second delete button on the card", async () => {
    const { header, tile, user } = await openPicker({ items: [pick(BOLT, 3)] });
    const bolt = tile("Lightning Bolt");
    await user.hover(bolt);
    expect(within(bolt).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();

    await user.click(within(bolt).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(within(await findStepDialog("Remove pick")).getByText("Remove Lightning Bolt from this Weekly Add?")).toBeTruthy();
    await confirmStep(user, "Remove pick");
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 0" })).toBeTruthy();
  });
});

describe("Weekly Add: Your picks (frame 4, #702)", () => {
  it("lists each pick with a stepper, its name and set, a finish select and ×, under the cards left this week", async () => {
    const { picks, user } = await openPicker({
      allowance: { remaining_cards: 79 },
      items: [pick(BOLT, 2), pick(ORNITHOPTER, 3)]
    });

    expect(within(picks).getByRole("heading", { name: "Your picks" })).toBeTruthy();
    expect(within(picks).getByText("5 cards · 79 left this week")).toBeTruthy();
    const rows = within(within(picks).getByRole("list", { name: "Weekly Add picks" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const [bolt] = rows as [HTMLElement, HTMLElement];
    expect(within(bolt).getByText("M10").tagName).toBe("SMALL");
    expect(within(bolt).getByLabelText("2 selected Lightning Bolt cards").textContent).toBe("2");
    const finish = within(bolt).getByRole("combobox", { name: "Lightning Bolt finish" }) as HTMLSelectElement;
    expect([...finish.options].map((option) => option.textContent)).toEqual(["Nonfoil", "Foil"]);

    // The stepper's mousedown guard, for dragging cards, swallows user-event's pointer sequence.
    fireEvent.click(within(bolt).getByRole("button", { name: "Add one Lightning Bolt" }));
    expect(within(picks).getByText("6 cards · 78 left this week")).toBeTruthy();

    await user.click(within(bolt).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(within(picks).queryByText("Lightning Bolt")).toBeNull();
    expect(within(picks).getByText("3 cards · 81 left this week")).toBeTruthy();
  });

  it("draws the list at the mockup's sizes and scrolls it on its own", async () => {
    const { picks } = await openPicker({ items: [pick(BOLT, 2)] });
    const row = within(picks).getByRole("listitem");
    expect(cascadedValue(row, "grid-template-columns")).toBe("4.625rem minmax(0, 1fr) auto 1.125rem");
    expect(cascadedValue(row, "padding")).toBe("0.5625rem 1rem");
    const stepper = row.querySelector(".psl-vault-card-stepper") as HTMLElement;
    expect(cascadedValue(stepper, "height")).toBe("1.625rem");
    expect(cascadedValue(within(row).getByRole("combobox"), "height")).toBe("1.625rem");
    // × keeps a 24px target in its 18px column (#684).
    const remove = within(row).getByRole("button", { name: "Remove Lightning Bolt from Weekly Add" });
    expect(cascadedValue(remove, ["min-inline-size"])).toBe("1.5rem");
    expect(cascadedValue(row.parentElement as HTMLElement, "overflow-y")).toBe("auto");
    const next = within(picks).getByRole("button", { name: "Next picks" });
    expect(cascadedValue(next, "width")).toBe("1.625rem");
    expect(cascadedValue(next, "height")).toBe("1.625rem");
    // On a phone the whole panel scrolls, so the list grows with its picks.
    expect(cascadedValue(row.parentElement as HTMLElement, "overflow-y", [], PHONE_VIEWPORT)).toBe("visible");
  });

  it("pages the picks 100 at a time, with the pager drawn for a short list too", async () => {
    const { picks, user } = await openPicker({ items: numberedPicks(101) });
    expect(within(picks).getByText("1–100 of 101 picks")).toBeTruthy();
    await user.click(within(picks).getByRole("button", { name: "Next picks" }));
    expect(within(picks).getByText("101 of 101 picks")).toBeTruthy();
    expect(within(picks).getAllByRole("listitem")).toHaveLength(1);

    // Taking the page's last pick out moves the focus to the list, which stays.
    await user.click(within(picks).getByRole("button", { name: "Remove Pick 101 from Weekly Add" }));
    await confirmStep(user, "Remove pick");
    expect(within(picks).getByText("1–100 of 100 picks")).toBeTruthy();
    expect(within(picks).getByRole("button", { name: "Previous picks" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(picks).getByRole("button", { name: "Next picks" }).getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(picks);
  });

  it("says when nothing is picked, and keeps the bye pack's note", async () => {
    const { picks } = await openPicker({ allowance: { allowance_cards: 28, bye_cards: 14, remaining_cards: 28 } });
    expect(within(picks).getByText("0 cards · 28 left this week")).toBeTruthy();
    expect(within(picks).getByText("The allowance includes 1 bye pack.")).toBeTruthy();
    expect(within(picks).getByText("No cards picked yet.")).toBeTruthy();
    expect(within(picks).queryByRole("button", { name: "Next picks" })).toBeNull();
  });
});

describe("Weekly Add: over the allowance (frame 5, #702)", () => {
  it("turns the week's meter and count red, keeps Save off and says how many cards to remove", async () => {
    const { header, user, weeklyAdd } = await openPicker({
      allowance: { remaining_cards: 2, submitted_cards: 82, season_submitted_cards: 82, season_remaining_cards: 128 },
      items: [pick(BOLT, 82)]
    });
    const add = within(weeklyAdd).getByRole("article", { name: "Lightning Bolt" });
    for (let copies = 0; copies < 5; copies += 1) {
      fireEvent.click(within(add).getByRole("button", { name: "Add one Lightning Bolt" }));
    }

    const [week, season] = stats(header);
    expect(week?.text).toBe("This week 87 of 84 · 3 over");
    const fill = week?.bar.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("100%");
    expect(cascadedValue(fill, "background")).toBe("var(--psl-meter-over)");
    expect(cascadedValue(week?.stat.querySelector("b") as HTMLElement, "color")).toBe("var(--danger-text)");
    // The season still has room, so its meter stays gold.
    expect(season?.text).toBe("Season 87 of 210 used");
    expect(cascadedValue(season?.bar.firstElementChild as HTMLElement, "background")).toBe("var(--accent-gold)");

    const strip = within(weeklyAdd).getByText("Too many cards selected: 2 left this week. Remove 3 cards to save.");
    expect(header.nextElementSibling).toBe(strip);
    expect(cascadedValue(strip, "padding")).toBe("0.5rem 1rem");
    const save = within(header).getByRole("button", { name: "Save Weekly Add · 87" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // The disabled look every button shares (#685), readable rather than gold on gold.
    expect(cascadedValue(save, "color")).toBe("var(--psl-button-disabled-text) !important");

    for (let copies = 0; copies < 3; copies += 1) {
      fireEvent.click(within(add).getByRole("button", { name: "Remove one Lightning Bolt" }));
    }
    expect(within(weeklyAdd).queryByText(/^Too many cards selected/)).toBeNull();
    await user.click(within(header).getByRole("button", { name: "Save Weekly Add · 84" }));
    expect(await findStepDialog("Save Weekly Add")).toBeTruthy();
  });

  it("counts the cards to remove from the tighter of the week's and the season's limits", async () => {
    const { header, weeklyAdd } = await openPicker({
      allowance: { remaining_cards: 2, season_remaining_cards: 1, season_submitted_cards: 209 }
    });
    const bolt = within(weeklyAdd).getByRole("article", { name: "Lightning Bolt" });
    for (let copies = 0; copies < 3; copies += 1) {
      fireEvent.click(within(bolt).getByRole("button", { name: "Add one Lightning Bolt" }));
    }

    expect(stats(header).map(({ text }) => text)).toEqual(["This week 3 of 84 used", "Season 212 of 210 · 2 over"]);
    expect(
      within(weeklyAdd).getByText("Too many cards selected: 1 left this season. Remove 2 cards to save.")
    ).toBeTruthy();
  });

  // A corrected winner can leave a saved week over its new allowance; its cards stay (#527, D-146).
  it("shows a saved week that is over its allowance in red, and still lets it be saved", async () => {
    const { header, weeklyAdd } = await openPicker({
      allowance: { allowance_cards: 14, remaining_cards: 0 },
      items: [pick(BOLT, 16)]
    });
    expect(stats(header)[0]?.text).toBe("This week 16 of 14 · 2 over");
    expect(within(weeklyAdd).queryByText(/^Too many cards selected/)).toBeNull();
    expect((within(header).getByRole("button", { name: "Save Weekly Add · 16" }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });
});

describe("Weekly Add: the season answers after its Weekly Add (#702)", () => {
  const CATCH_UP = {
    locked_weeks: [],
    open_weeks: [1, 2, 3].map((week_number) => ({
      closes_at: null,
      closes_with: "catch_up",
      eligible: true,
      submitted_cards: 2,
      week_number
    }))
  };
  const catchUpSeason = () => jsonResponse({ season: { ...SEASON, catch_up: true, in_catch_up: true } });

  async function openDialog(onSeason: () => Response | Promise<Response>) {
    serveWeeklyAdd({ allowance: CATCH_UP, items: [pick(BOLT, 2)], lockedItems: [pick(BOLT, 2)], onSeason });
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    const open = await screen.findByRole("button", { name: "Weekly Add" });
    await waitFor(() => expect(open.getAttribute("aria-disabled")).toBe("false"));
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    const week = within(dialog).getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    return { dialog, user, week };
  }

  it("keeps the week the player chose, its picks and the dialog when the season's own week comes late", async () => {
    const held: Array<() => void> = [];
    const { dialog, user, week } = await openDialog(
      () => new Promise<Response>((resolve) => held.push(() => resolve(catchUpSeason())))
    );
    await waitFor(() => expect(week.value).toBe("3"));
    await user.selectOptions(week, "2");
    const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
    await user.click(within(picks).getByRole("button", { name: "Add one Lightning Bolt" }));
    expect(within(dialog).getByText(/^3 cards · /)).toBeTruthy();

    await act(async () => held.forEach((answer) => answer()));
    // The season is in: its sets are searched.
    expect(await within(dialog).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    expect(week.value).toBe("2");
    expect(within(dialog).getByText(/^3 cards · /)).toBeTruthy();
    await user.selectOptions(week, "3");
    expect(await findStepDialog("Switch without saving")).toBeTruthy();
  });

  it("keeps picks edited on the week it opened on, before any week is chosen", async () => {
    const held: Array<() => void> = [];
    const { dialog, user, week } = await openDialog(
      () =>
        new Promise<Response>((resolve) =>
          held.push(() => resolve(jsonResponse({ season: { ...SEASON, weekly_add_current_week: 2 } })))
        )
    );
    await waitFor(() => expect(week.value).toBe("3"));
    const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
    await user.click(within(picks).getByRole("button", { name: "Add one Lightning Bolt" }));

    await act(async () => held.forEach((answer) => answer()));
    expect(await within(dialog).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    expect(week.value).toBe("3");
    expect(within(dialog).getByText(/^3 cards · /)).toBeTruthy();
  });

  it("keeps a chosen week and its picks when the season answered first", async () => {
    const { dialog, user, week } = await openDialog(catchUpSeason);
    await user.selectOptions(week, "2");
    const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
    await user.click(within(picks).getByRole("button", { name: "Add one Lightning Bolt" }));

    expect(week.value).toBe("2");
    expect(within(dialog).getByText(/^3 cards · /)).toBeTruthy();
    await user.selectOptions(week, "1");
    expect(await findStepDialog("Switch without saving")).toBeTruthy();
  });
});

describe("Weekly Add: a week the commissioner reopened (#871)", () => {
  const REOPENED = {
    locked_weeks: [{ week_number: 1, submitted_cards: 0 }],
    open_weeks: [
      { week_number: 2, closes_at: null, closes_with: "commissioner", eligible: true, submitted_cards: 0 },
      { week_number: 3, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 0 }
    ]
  };

  it("says the commissioner reopened it and offers cards, Import and Save like any open week", async () => {
    const { header, user, tile } = await openPicker({ allowance: REOPENED, week: 2 });

    expect(within(header).getByText("Reopened by the commissioner until they close it")).toBeTruthy();
    await user.click(within(tile("Lightning Bolt")).getByRole("button", { name: /^Add/ }));
    expect((within(header).getByRole("button", { name: "Save Weekly Add · 1" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(header).getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("imports cards into it and saves them", async () => {
    const saved: Pick[] = [];
    let sent: unknown;
    const { header, user } = await openPicker({
      allowance: REOPENED,
      lockedItems: saved,
      onRequest: (url, init) => {
        if (url.pathname.endsWith("/imports/preview")) {
          const bolt = importPrinting("lightning-bolt-m10-146", "Lightning Bolt", ["nonfoil", "foil"]);
          return jsonResponse(weeklyAddPreviewEnvelope([previewRow(1, 2, bolt)]));
        }
        if (init?.method === "PUT") {
          sent = JSON.parse(String(init.body));
          saved.push(pick(BOLT, 2));
        }
        return undefined;
      },
      week: 2
    });

    await user.click(within(header).getByRole("button", { name: "Import" }));
    const wizard = await screen.findByRole("dialog", { name: "Import cards" });
    await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "2 Lightning Bolt");
    await user.click(within(wizard).getByRole("button", { name: "Preview import" }));
    await user.click(await within(wizard).findByRole("button", { name: "Continue" }));
    await user.click(within(wizard).getByRole("button", { name: "Add to Weekly Add" }));
    await user.click(within(header).getByRole("button", { name: "Save Weekly Add · 2" }));
    await confirmStep(user, "Save Weekly Add");

    expect(await screen.findByText("Weekly Add saved: 2 of 84 cards for Week 1")).toBeTruthy();
    expect(sent).toMatchObject({
      items: [{ card_printing_id: "lightning-bolt-m10-146", finish: "nonfoil", quantity: 2 }],
      week_number: 2
    });
  });

  it("refuses a save after the commissioner closed it meanwhile, then shows the unsaved picks read-only", async () => {
    const allowance: Record<string, unknown> = { ...REOPENED };
    const { header, tile, user, weeklyAdd } = await openPicker({
      allowance,
      onRequest: (_, init) =>
        init?.method === "PUT"
          ? jsonResponse(
              { error: { code: "weekly_intake_window_closed", message: "This week's Weekly Add is closed." } },
              { status: 422 }
            )
          : undefined,
      week: 2
    });
    await user.click(within(tile("Lightning Bolt")).getByRole("button", { name: "Add one Lightning Bolt" }));
    allowance.locked_weeks = [1, 2].map((week_number) => ({ week_number, submitted_cards: 0 }));
    allowance.open_weeks = REOPENED.open_weeks.slice(1);
    await user.click(within(header).getByRole("button", { name: "Save Weekly Add · 1" }));
    await confirmStep(user, "Save Weekly Add");

    const step = await findStepDialog("Save Weekly Add");
    expect((await within(step).findByRole("alert")).textContent).toBe("This week's Weekly Add is closed.");
    expect(screen.queryByText("Weekly Add saved", { exact: false })).toBeNull();
    await user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(within(header).getByRole("button", { name: "Save Weekly Add · 1" })).toBeTruthy();

    // Once the page reads the week again, here as another page's change makes it, the pick stays to be read.
    const otherPage = new BroadcastChannel("psl");
    onTestFinished(() => otherPage.close());
    otherPage.postMessage({ deckIds: [], from: "season-page", seasonId: "season-1", type: "season-pool-changed" });
    expect(
      await within(weeklyAdd).findByText(
        "Your changes to these picks aren't saved, because Week 1 is no longer open. Switching weeks drops them."
      )
    ).toBeTruthy();
    expect(within(header).getAllByRole("button").map((button) => button.textContent)).toEqual(["Close"]);
    expect(within(weeklyAdd).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "1 × Lightning Bolt (Nonfoil)"
    ]);
  });

  it("marks it in the Week list, whichever week is shown", async () => {
    const { header } = await openPicker({ allowance: REOPENED });

    const week = within(header).getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual([
      "Pre-Week 1 (locked)",
      "Week 1 · Nov 29 – Dec 5 (reopened)",
      "Week 2 · Dec 6 – Dec 12"
    ]);
  });
});

describe("Weekly Add: a locked week (frame 6, #702)", () => {
  it.each([
    { name: "once the season is over", season: { status: "completed" }, week: 2 },
    { name: "for Pre-Week 1 of an archived season", season: { status: "archived" }, week: 1 }
  ])("says the season is over, not that a match started, $name", async ({ season, week }) => {
    const { header } = await openWindow({
      allowance: { locked_weeks: [1, 2, 3].map((week_number) => ({ submitted_cards: 0, week_number })), open_weeks: [] },
      onSeason: () => jsonResponse({ season: { ...SEASON, ...season } }),
      week
    });
    expect(await within(header).findByText("Locked: the season is over")).toBeTruthy();
  });

  it("gives no reason for the lock when the season can't be read", async () => {
    const { header } = await openWindow({ onSeason: () => jsonResponse({}, { status: 500 }), week: 2 });
    expect(await within(header).findByText("Locked")).toBeTruthy();
  });

  it("shows the lock, one sentence and Close over the list of what was added", async () => {
    const { header, weeklyAdd } = await openWindow({
      lockedItems: [pick(BOLT, 2), pick(ORNITHOPTER, 1, "foil"), pick({ ...BOLT, id: "plains", name: "Plains" }, 3)],
      allowance: { season_submitted_cards: 6, season_remaining_cards: 204 },
      week: 2
    });

    const badge = await within(header).findByText("Locked: your next match has started");
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(cascadedValue(badge, "border-color")).toBe("var(--danger-border)");
    const sentence = header.querySelector(".psl-weekly-add-sentence") as HTMLElement;
    expect(sentence.textContent).toBe("6 of 84 added this week · 204 left for the season");
    expect([...sentence.querySelectorAll("b")].map((count) => count.textContent)).toEqual(["6 of 84", "204"]);
    expect(stats(header)).toEqual([]);
    expect(within(header).getAllByRole("button").map((button) => button.textContent)).toEqual(["Close"]);

    const list = within(weeklyAdd).getByRole("list");
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "2 × Lightning Bolt (Nonfoil)",
      "1 × Ornithopter (Foil)",
      "3 × Plains (Nonfoil)"
    ]);
    // Three columns on a desktop, and as many 12rem ones as fit on a phone.
    expect(cascadedValue(list, "columns")).toBe("3 12rem");
    expect(cascadedValue(list.parentElement as HTMLElement, "padding")).toBe("1rem 1.25rem 1.375rem");
    expect(within(weeklyAdd).queryByRole("checkbox")).toBeNull();
  });

  it("says when a locked week has no cards", async () => {
    const { header, weeklyAdd } = await openWindow({ week: 2 });
    expect(await within(weeklyAdd).findByText("No cards were added this week.")).toBeTruthy();
    expect(header.querySelector(".psl-weekly-add-sentence")?.textContent).toBe(
      "0 of 84 added this week · 210 left for the season"
    );
  });

  it("asks before another week drops unsaved picks: Stay keeps them, and saved picks switch right away", async () => {
    const { header, picks, tile, user, weeklyAdd } = await openPicker({ items: [pick(ORNITHOPTER, 1)] });
    const week = () => within(header).getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    await user.click(within(tile("Lightning Bolt")).getByRole("button", { name: "Add one Lightning Bolt" }));
    expect(within(picks).getByText("Lightning Bolt")).toBeTruthy();

    await user.selectOptions(week(), "2");
    const step = await findStepDialog("Switch without saving");
    expect(within(step).getByText("Switch weeks without saving?")).toBeTruthy();
    expect(within(step).getByText("Your picks for Week 2 aren't saved. Switching weeks drops them.")).toBeTruthy();
    expect(within(step).getByRole("button", { name: "Switch without saving" }).className).toMatch(/is-danger/);
    await user.click(within(step).getByRole("button", { name: "Stay" }));
    expect(week().value).toBe("3");
    expect(within(picks).getByText("Lightning Bolt")).toBeTruthy();

    await user.selectOptions(week(), "2");
    await confirmStep(user, "Switch without saving");
    expect(await within(weeklyAdd).findByText("No cards were added this week.")).toBeTruthy();

    // Back on Week 2, its saved pick is all there is, so leaving it again asks nothing.
    await user.selectOptions(week(), "3");
    expect(await within(header).findByRole("button", { name: "Save Weekly Add · 1" })).toBeTruthy();
    await user.selectOptions(week(), "2");
    expect(await within(weeklyAdd).findByText("No cards were added this week.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Switch weeks without saving?" })).toBeNull();
  });

  it("takes Import and Save away as soon as a locked week is chosen, and brings them back on an open one", async () => {
    const { header, user, weeklyAdd } = await openPicker();
    await user.selectOptions(within(header).getByRole("combobox", { name: "Week" }), "2");
    expect(within(header).getAllByRole("button").map((button) => button.textContent)).toEqual(["Close"]);
    expect(await within(weeklyAdd).findByText("No cards were added this week.")).toBeTruthy();

    await user.selectOptions(within(header).getByRole("combobox", { name: "Week" }), "3");
    expect(await within(header).findByRole("button", { name: "Save Weekly Add · 0" })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Import" })).toBeTruthy();
  });
});

describe("Weekly Add: back to the tab (#943)", () => {
  it("loads the season workspace's Weekly Add and deadline again when the player comes back to the tab", async () => {
    // Read at each answer, so the week can change while the tab is away.
    const allowance: Record<string, unknown> = {};
    const fetchMock = serveWeeklyAdd({ allowance });
    const weeklyAddReads = () =>
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          (init?.method ?? "GET") === "GET" && requestUrl(input).pathname.endsWith("/card-pool/weekly-submission")
      ).length;

    renderSeasonVaultRoute();
    const back = await screen.findByRole("link", { name: "Back to season page" });
    const strip = back.closest(".psl-season-vault-strip") as HTMLElement;
    expect(await within(strip).findByText(DEADLINE)).toBeTruthy();
    await act(async () => undefined);
    const loadedReads = weeklyAddReads();
    expect(loadedReads).toBeGreaterThan(0);

    // A result entered elsewhere moved the week on: it now stays open until the first playoff match.
    allowance.open_weeks = [
      { week_number: 3, closes_at: null, closes_with: "first_playoff_match", eligible: true, submitted_cards: 0 }
    ];
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // A reload after a return can take longer than Testing Library's 1 s default on a CI runner.
    expect(await within(strip).findByText("Open until your first playoff match", undefined, { timeout: 3_000 })).toBeTruthy();
    expect(weeklyAddReads()).toBeGreaterThan(loadedReads);
  });
});

import { useLayoutEffect, useRef, useState, type FormEvent } from "react";

import {
  completeSandboxWeek,
  loadSandboxStatus,
  switchSandboxUser,
  updateSandboxClock,
  type SandboxClockUpdate,
  type SandboxCompleteWeekResult,
  type SandboxJumpTarget,
  type SandboxOpenMatch,
  type SandboxSeasonSummary,
  type SandboxStatus,
  type SandboxUserSummary
} from "../api/sandbox";
import { ToastNotification } from "../components/ToastNotification";
import { CANNOT_UNDO, useConfirmAction } from "../components/useConfirmAction";
import { safeSeasonError } from "../features/seasons/seasonErrors";
import {
  reloadWithSandboxOffset,
  SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY,
  SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY
} from "./sandboxClock";

const COLLAPSED_STORAGE_KEY = "psl.sandbox.toolbarCollapsed";
const SEASON_STORAGE_KEY = "psl.sandbox.selectedSeasonId";
const OPEN_MATCH_REASONS: Record<string, string> = {
  excluded_player: "excluded player",
  no_sandbox_deck: "no Sandbox Deck",
  disputed: "disputed",
  error: "error"
};

// Test-only tools, rendered by AppShell while the season sandbox is on.
export function SandboxToolbar({ status }: { status: SandboxStatus }) {
  const [isCollapsed, setIsCollapsed] = useState(() => readStored(COLLAPSED_STORAGE_KEY) === "true");
  const [seasonId, setSeasonId] = useState(() => initialSeasonId(status.seasons));
  const [targetDate, setTargetDate] = useState(status.clock?.businessToday ?? "");
  const [switchUserId, setSwitchUserId] = useState(status.currentUserId);
  const [includeMe, setIncludeMe] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [weekResult, setWeekResult] = useState<SandboxCompleteWeekResult | null>(null);
  const { confirmAction, confirmElements } = useConfirmAction();
  const season = status.seasons.find((item) => item.id === seasonId) ?? null;
  const toolbarRef = useRef<HTMLElement>(null);

  // Measured when the bar shows and on each collapse or expand. The open bar is never measured with a week's
  // summary, which a reload drops, so its last height without one stays kept.
  useLayoutEffect(() => {
    if (isCollapsed || weekResult === null) {
      writeStored(
        isCollapsed ? SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY : SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY,
        String(toolbarRef.current?.offsetHeight ?? 0)
      );
    }
  }, [isCollapsed, weekResult]);

  // Requests that end in a reload keep the buttons disabled until the page goes.
  async function runRequest(request: () => Promise<void>, fallback: string) {
    setIsBusy(true);
    setError(null);
    try {
      await request();
    } catch (caught) {
      setError(safeSeasonError(caught, fallback));
      setIsBusy(false);
    }
  }

  // Runs a confirmed change; a failure stays in the confirm step (#361). Requests that end in a
  // reload keep the buttons disabled until the page goes, and the reload shows the result.
  async function runConfirmed<T>(request: () => Promise<T>, fallback: string): Promise<T> {
    setIsBusy(true);
    setError(null);
    try {
      return await request();
    } catch (caught) {
      setIsBusy(false);
      throw new Error(safeSeasonError(caught, fallback));
    }
  }

  function changeClock(update: SandboxClockUpdate, message: string) {
    confirmAction({
      confirmLabel: "Set clock",
      message: `${message} The page reloads.`,
      run: () =>
        runConfirmed(async () => {
          const clock = await updateSandboxClock(update);
          reloadWithSandboxOffset(clock.offsetSeconds);
          return null;
        }, "The sandbox clock could not be changed."),
      title: "Set sandbox clock"
    });
  }

  function handleDateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    changeClock({ targetDate }, `Set the sandbox date to ${targetDate}?`);
  }

  function selectSeason(nextSeasonId: string) {
    setSeasonId(nextSeasonId);
    writeStored(SEASON_STORAGE_KEY, nextSeasonId);
  }

  function completeWeek(selected: SandboxSeasonSummary) {
    confirmAction({
      confirmLabel: "Complete week",
      message: `Complete this week of ${selected.name}${includeMe ? ", including you" : ""}? ${CANNOT_UNDO}`,
      run: () =>
        runConfirmed(async () => {
          const result = await completeSandboxWeek(selected.id, includeMe);
          setWeekResult(result);
          setIsBusy(false);
          return result.weekCompleted === null ? "Playoff week completed." : `Week ${result.weekCompleted} completed.`;
        }, "This week could not be completed."),
      title: "Complete this week"
    });
  }

  // The week may have moved the clock. Storing the server's offset first stops the sign-in
  // check after the reload from reloading a second time; without a status, reload anyway.
  function reloadAfterWeek() {
    void runRequest(async () => {
      const latest = await loadSandboxStatus().catch(() => null);
      if (latest) {
        reloadWithSandboxOffset(latest.clock?.offsetSeconds ?? 0);
      } else {
        window.location.reload();
      }
    }, "The page could not be reloaded.");
  }

  function switchUser() {
    const target = status.users.find((user) => user.id === switchUserId);
    confirmAction({
      confirmLabel: "Switch user",
      message: `Switch to ${target?.username ?? "this user"}? The page reloads signed in as them.`,
      run: () =>
        runConfirmed(async () => {
          await switchSandboxUser(switchUserId);
          window.location.reload();
          return null;
        }, "The user could not be switched."),
      title: "Switch user"
    });
  }

  function toggleCollapsed() {
    setIsCollapsed(!isCollapsed);
    writeStored(COLLAPSED_STORAGE_KEY, String(!isCollapsed));
  }

  return (
    <section aria-label="Sandbox tools" className="psl-sandbox-toolbar" ref={toolbarRef}>
      {confirmElements}
      {error ? (
        <ToastNotification onDismiss={() => setError(null)} tone="danger">
          {error}
        </ToastNotification>
      ) : null}
      <div className="psl-sandbox-toolbar-row">
        <span className="tag is-warning">Sandbox</span>
        {status.clock ? (
          <time
            className="psl-sandbox-toolbar-date"
            dateTime={status.clock.businessToday}
            title={`Real time: ${new Date(status.clock.realNow).toLocaleString()}`}
          >
            {status.clock.businessToday}
          </time>
        ) : null}
        <button
          aria-controls="psl-sandbox-tools"
          aria-expanded={!isCollapsed}
          className="button is-small is-light"
          onClick={toggleCollapsed}
          type="button"
        >
          {isCollapsed ? "Show sandbox tools" : "Hide sandbox tools"}
        </button>
      </div>

      {isCollapsed ? null : (
        <div className="psl-sandbox-toolbar-tools" id="psl-sandbox-tools">
          <div aria-label="Sandbox clock" className="psl-sandbox-toolbar-group" role="group">
            <button
              className="button is-small"
              disabled={isBusy}
              onClick={() => changeClock({ advanceDays: 1 }, "Move the sandbox clock forward 1 day?")}
              type="button"
            >
              +1 day
            </button>
            <button
              className="button is-small"
              disabled={isBusy}
              onClick={() => changeClock({ advanceDays: 7 }, "Move the sandbox clock forward 7 days?")}
              type="button"
            >
              +1 week
            </button>
            <form className="psl-sandbox-toolbar-group" onSubmit={handleDateSubmit}>
              <label htmlFor="psl-sandbox-date">Sandbox date</label>
              <input
                className="input is-small psl-sandbox-toolbar-date-input"
                id="psl-sandbox-date"
                onChange={(event) => setTargetDate(event.target.value)}
                type="date"
                value={targetDate}
              />
              <button className="button is-small" disabled={isBusy || !targetDate} type="submit">
                Go to date
              </button>
            </form>
            <button
              className="button is-small"
              disabled={isBusy}
              onClick={() => changeClock({ reset: true }, "Reset the sandbox clock to real time?")}
              type="button"
            >
              Reset to real time
            </button>
          </div>

          <div aria-label="Sandbox season" className="psl-sandbox-toolbar-group" role="group">
            {season ? (
              <>
                <label htmlFor="psl-sandbox-season">Season</label>
                <div className="select is-small">
                  <select
                    id="psl-sandbox-season"
                    onChange={(event) => selectSeason(event.target.value)}
                    value={season.id}
                  >
                    {status.seasons.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>
                <span>{seasonPhaseText(season)}</span>
                {season.jumpTargets.map((target) => (
                  <button
                    className="button is-small"
                    disabled={isBusy}
                    key={target.key}
                    onClick={() => changeClock({ targetDate: target.targetDate }, `Set the sandbox date to ${target.targetDate}?`)}
                    title={target.targetDate}
                    type="button"
                  >
                    {jumpTargetLabel(target, season)}
                  </button>
                ))}
                <div className="psl-sandbox-toolbar-group">
                  <label className="checkbox">
                    <input
                      checked={includeMe}
                      onChange={(event) => setIncludeMe(event.target.checked)}
                      type="checkbox"
                    />{" "}
                    Include me
                  </label>
                  <button
                    className="button is-small is-warning"
                    disabled={isBusy}
                    onClick={() => completeWeek(season)}
                    type="button"
                  >
                    Complete this week
                  </button>
                </div>
              </>
            ) : (
              <span>No seasons to simulate.</span>
            )}
          </div>

          <div aria-label="Sandbox user" className="psl-sandbox-toolbar-group" role="group">
            <label htmlFor="psl-sandbox-user">Switch user</label>
            <div className="select is-small">
              <select
                id="psl-sandbox-user"
                onChange={(event) => setSwitchUserId(event.target.value)}
                value={switchUserId}
              >
                {status.users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {userOptionLabel(user, status.currentUserId)}
                  </option>
                ))}
              </select>
            </div>
            <button
              className="button is-small"
              disabled={isBusy || switchUserId === status.currentUserId}
              onClick={switchUser}
              type="button"
            >
              Switch
            </button>
          </div>

          {weekResult ? <WeekSummary isBusy={isBusy} onReload={reloadAfterWeek} result={weekResult} /> : null}
        </div>
      )}
    </section>
  );
}

// Shown before the reload, which the user starts, so the summary can be read first.
function WeekSummary({
  isBusy,
  onReload,
  result
}: {
  isBusy: boolean;
  onReload: () => void;
  result: SandboxCompleteWeekResult;
}) {
  const heading = result.weekCompleted === null ? "Playoff week" : `Week ${result.weekCompleted}`;
  const clockText = result.clockAdvanced
    ? `Sandbox date is now ${result.sandboxDate}.`
    : `The sandbox clock stayed at ${result.sandboxDate} because some work failed; completing again retries this week.`;

  return (
    <section aria-label="Week summary" className="psl-sandbox-toolbar-summary">
      <p>
        {heading} completed. {clockText}
        {result.playoffsFinalized ? " Playoffs finalized." : ""}
      </p>
      <ul>
        {result.players.map((player) => (
          <li key={player.userId}>
            {player.username}: {plural(player.cardsAdded, "card", "cards")} added,{" "}
            {player.deckCardCount === null ? "no deck saved" : `${player.deckCardCount}-card deck`},{" "}
            {plural(player.matchesReported, "match", "matches")} reported
            {player.errors.length > 0 ? ` (${player.errors.join(", ")})` : ""}
          </li>
        ))}
      </ul>
      <p>{openMatchesText(result.openMatches)}</p>
      <button
        className="button is-small"
        disabled={isBusy}
        onClick={onReload}
        type="button"
      >
        Reload page
      </button>
    </section>
  );
}

function initialSeasonId(seasons: SandboxSeasonSummary[]): string | null {
  const storedId = readStored(SEASON_STORAGE_KEY);
  return seasons.find((season) => season.id === storedId)?.id ?? seasons[0]?.id ?? null;
}

function seasonPhaseText(season: SandboxSeasonSummary): string {
  const phase = season.phase.replace(/_/g, " ");
  return season.currentWeek === null ? phase : `${phase} · week ${season.currentWeek}`;
}

// The server calls it "Next week"; the number says which week the jump starts.
function jumpTargetLabel(target: SandboxJumpTarget, season: SandboxSeasonSummary): string {
  return target.key === "next_week" && season.currentWeek !== null
    ? `Start of week ${season.currentWeek + 1}`
    : target.label;
}

function userOptionLabel(user: SandboxUserSummary, currentUserId: string): string {
  const name = user.displayName ? `${user.displayName} (${user.username})` : user.username;
  const marks = [
    user.roleSlugs.includes("admin") ? "Admin" : null,
    user.roleSlugs.includes("commissioner") ? "Commissioner" : null,
    user.id === currentUserId ? "you" : null
  ];
  return [name, ...marks].filter(Boolean).join(" · ");
}

function openMatchesText(openMatches: SandboxOpenMatch[]): string {
  if (openMatches.length === 0) {
    return "No matches left open.";
  }
  const counts = new Map<string, number>();
  for (const match of openMatches) {
    const reason = OPEN_MATCH_REASONS[match.reason] ?? match.reason;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const details = [...counts].map(([reason, count]) => `${reason}: ${count}`).join(", ");
  return `Matches left open: ${openMatches.length} (${details}).`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

// Holds the bar's last height, open or collapsed as it was left, while the sign-in status check runs, so the page
// does not move when the bar arrives (#687). Nothing is held when the last answer was "off" or there is none.
export function SandboxToolbarPlaceholder() {
  const height = Number(
    readStored(
      readStored(COLLAPSED_STORAGE_KEY) === "true"
        ? SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY
        : SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY
    )
  );
  return height > 0 ? (
    <div aria-hidden="true" className="psl-sandbox-toolbar psl-sandbox-toolbar-placeholder" style={{ height }} />
  ) : null;
}

// Blocked storage only means the toolbar forgets its state between reloads.
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do: see readStored.
  }
}

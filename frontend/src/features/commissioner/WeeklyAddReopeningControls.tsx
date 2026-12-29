import { useEffect, useRef, useState } from "react";

import { SeasonParticipant } from "../../api/seasons";
import {
  type WeeklyAddReopenings,
  closeWeeklyAddWeek,
  loadWeeklyAddReopenings,
  reopenWeeklyAddWeek
} from "../../api/vault";
import { formatLogTime } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { LoadError } from "../../components/LoadError";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { SelectField } from "./SeasonSettingsFields";

// Card pool corrections → Reopen a Weekly Add (#871): opens a closed week again for the chosen player, and lists the
// season's reopened weeks with a Close for each.
export function WeeklyAddReopeningControls({
  isAdmin,
  owner,
  participants,
  seasonId
}: {
  isAdmin: boolean;
  owner: SeasonParticipant | undefined;
  participants: SeasonParticipant[];
  seasonId: string;
}) {
  // The server lets only an admin change a commissioner's Weekly Add, their own too.
  const needsAdmin = (userId: string) =>
    !isAdmin && participants.some(({ role, user }) => user.id === userId && role === "commissioner");
  const ownerNeedsAdmin = owner !== undefined && needsAdmin(owner.user.id);
  const askedOwnerId = owner && !ownerNeedsAdmin ? owner.user.id : null;
  // `lists` is null after a failed load. The reopened weeks are the season's; the closed ones are `ownerId`'s.
  const [loaded, setLoaded] = useState<{ lists: WeeklyAddReopenings | null; ownerId: string | null } | null>(null);
  const [reloads, setReloads] = useState(0);
  const [chosenWeek, setChosenWeek] = useState<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Close goes away with its row.
  const { confirmAction, confirmElements } = useConfirmAction({ fallbackFocus: () => headingRef.current });

  useEffect(() => {
    let isCurrent = true;
    const show = (lists: WeeklyAddReopenings | null) => {
      if (isCurrent) {
        setLoaded({ lists, ownerId: askedOwnerId });
      }
    };
    loadWeeklyAddReopenings(seasonId, askedOwnerId).then(show, () => show(null));
    return () => {
      isCurrent = false;
    };
  }, [askedOwnerId, reloads, seasonId]);

  const reopenings = loaded?.lists?.reopenings ?? null;
  const lockedWeeks = askedOwnerId !== null && loaded?.ownerId === askedOwnerId ? loaded.lists?.lockedWeeks : undefined;
  const weekNumber =
    chosenWeek !== null && lockedWeeks?.includes(chosenWeek) ? chosenWeek : (lockedWeeks?.at(-1) ?? null);

  // The answer's closed weeks are the changed player's, who isn't always the chosen one.
  async function change(action: typeof reopenWeeklyAddWeek, ownerUserId: string, week: number) {
    try {
      const lists = await action({ ownerUserId, seasonId, weekNumber: week });
      setLoaded((current) => ({
        lists:
          current?.ownerId === ownerUserId
            ? lists
            : { lockedWeeks: current?.lists?.lockedWeeks ?? [], reopenings: lists.reopenings },
        ownerId: current?.ownerId ?? null
      }));
      return lists;
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "We could not change this Weekly Add."), { cause: caught });
    } finally {
      // Another commissioner may have been first, and a list still on its way may be from before this change: load the
      // weeks as they are now, which drops it.
      setReloads((count) => count + 1);
    }
  }

  function handleReopen(ownerUserId: string, name: string, week: number) {
    const label = weeklyAddWeekLabel(week);
    confirmAction({
      confirmLabel: "Reopen",
      message: `Reopen ${name}'s ${label} Weekly Add? It stays open until you close it.`,
      run: async () => {
        await change(reopenWeeklyAddWeek, ownerUserId, week);
        return `${label} reopened for ${name}.`;
      },
      title: "Reopen a Weekly Add"
    });
  }

  function handleClose(ownerUserId: string, name: string, week: number) {
    const label = weeklyAddWeekLabel(week);
    confirmAction({
      confirmLabel: "Close week",
      message: `Close ${name}'s ${label} Weekly Add? The cards they saved stay.`,
      run: async () => {
        const { lockedWeeks: closedWeeks } = await change(closeWeeklyAddWeek, ownerUserId, week);
        // The match that locked it may have been cancelled or moved since.
        return closedWeeks.includes(week)
          ? `${label} closed for ${name}.`
          : `${label} isn't locked for ${name} right now, so it follows its normal rule again.`;
      },
      title: "Close a Weekly Add"
    });
  }

  return (
    <>
      {ownerNeedsAdmin || (owner && lockedWeeks) ? (
        <div className="psl-commissioner-form">
          {ownerNeedsAdmin ? (
            <p className="help">Only an admin can reopen or close a commissioner&apos;s Weekly Add.</p>
          ) : null}
          {owner && weekNumber !== null ? (
            <div className="psl-commissioner-search">
              <SelectField
                label="Closed week"
                onChange={(week) => setChosenWeek(Number(week))}
                options={(lockedWeeks ?? []).map((week) => ({ label: weeklyAddWeekLabel(week), value: String(week) }))}
                value={String(weekNumber)}
              />
              <button
                className="button is-primary"
                onClick={() => handleReopen(owner.user.id, playerName(owner.user), weekNumber)}
                type="button"
              >
                Reopen week
              </button>
            </div>
          ) : null}
          {owner && lockedWeeks?.length === 0 ? <p>{playerName(owner.user)} has no closed week to reopen.</p> : null}
        </div>
      ) : null}

      <h4 className="psl-commissioner-subhead" id="weekly-add-reopenings-heading" ref={headingRef} tabIndex={-1}>
        Reopened weeks
      </h4>
      {loaded?.lists === null ? (
        <LoadError
          message="The closed and reopened weeks couldn't be loaded."
          onRetry={() => setReloads((count) => count + 1)}
        />
      ) : null}
      {reopenings?.length === 0 ? <p className="psl-season-empty">No week is reopened in this season.</p> : null}
      {reopenings && reopenings.length > 0 ? (
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table
              aria-labelledby="weekly-add-reopenings-heading"
              className="table is-fullwidth psl-season-table is-tight"
            >
              <thead>
                <tr>
                  <th className="psl-season-player-cell" scope="col">
                    Player
                  </th>
                  <th scope="col">Week</th>
                  <th scope="col">Reopened</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reopenings.map((reopening) => {
                  const name = playerName(reopening.owner);
                  const label = weeklyAddWeekLabel(reopening.weekNumber);
                  return (
                    <tr key={`${reopening.owner.id}:${reopening.weekNumber}`}>
                      <th className="psl-season-player-cell" scope="row">
                        {name}
                      </th>
                      <td>{label}</td>
                      <td>{formatLogTime(reopening.reopenedAt)}</td>
                      <td>
                        {needsAdmin(reopening.owner.id) ? (
                          "Admin only"
                        ) : (
                          <button
                            aria-label={`Close ${label} for ${name}`}
                            className="button is-small"
                            onClick={() => handleClose(reopening.owner.id, name, reopening.weekNumber)}
                            type="button"
                          >
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {confirmElements}
    </>
  );
}

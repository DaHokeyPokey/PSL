import { useState } from "react";

import { cancelSeason, type SeasonDetail } from "../../api/seasons";
import { ConfirmationDialog, focusOpenDialog } from "../../components/ConfirmationDialog";
import { CANNOT_UNDO } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";

// Cancel season on Manage season and Upcoming Seasons, in a danger zone apart from the routine actions (#678), with its
// two-step confirm. onCanceled is told also after the viewer left the page.
export function CancelSeasonZone({
  onCanceled,
  season
}: {
  onCanceled: (notice: string) => void;
  season: Pick<SeasonDetail, "id" | "name" | "status">;
}) {
  const [step, setStep] = useState<"final" | "first" | null>(null);
  const [isCanceling, setIsCanceling] = useState(false);
  // A failed cancel stays in its dialog (#361).
  const [error, setError] = useState<string | null>(null);
  const isUpcoming = season.status === "scheduled";
  const kind = isUpcoming ? "Upcoming" : "Current";
  const isFinalStep = step === "final";

  // The focused button goes with each step, so the dialog takes the focus: Escape still closes it, and a held Enter on
  // Continue doesn't press the final confirm.
  function showStep(next: "final" | "first") {
    focusOpenDialog();
    setStep(next);
  }

  async function confirmCancel() {
    focusOpenDialog();
    setIsCanceling(true);
    setError(null);
    try {
      await cancelSeason(season.id);
      setStep(null);
      onCanceled(`${kind} season canceled.`);
    } catch (caught) {
      setError(safeSeasonError(caught, `${kind} season could not be canceled.`));
    } finally {
      setIsCanceling(false);
    }
  }

  return (
    <>
      <div className="psl-commissioner-danger-zone">
        <div>
          <b>Cancel season</b>{" "}
          <small>
            <span className="psl-text-long">
              {isUpcoming
                ? `Deletes ${season.name} and releases its members and pending invites.`
                : `Deletes ${season.name} with its members, matches and records.`}
            </span>{" "}
            {CANNOT_UNDO}
          </small>
        </div>{" "}
        <button
          className="button is-danger is-outlined"
          onClick={() => {
            setError(null);
            setStep("first");
          }}
          type="button"
        >
          Cancel season
        </button>
      </div>
      <ConfirmationDialog
        actions={
          <>
            {isFinalStep ? (
              <button
                className="button is-ghost"
                disabled={isCanceling}
                onClick={() => showStep("first")}
                type="button"
              >
                Back
              </button>
            ) : null}
            <button className="button" disabled={isCanceling} onClick={() => setStep(null)} type="button">
              Keep season
            </button>
            {isFinalStep ? (
              <button
                className="button is-danger"
                disabled={isCanceling}
                // The second click of a double-click on Continue lands here; it isn't a choice to delete the season.
                onClick={(event) => event.detail < 2 && void confirmCancel()}
                type="button"
              >
                {isCanceling ? "Canceling" : "Cancel and delete season"}
              </button>
            ) : (
              <button className="button" onClick={() => showStep("final")} type="button">
                Continue
              </button>
            )}
          </>
        }
        headingId={`cancel-season-heading-${season.id}`}
        isOpen={step !== null}
        isPending={isCanceling}
        onClose={() => setStep(null)}
        title={`Cancel ${kind} Season${isFinalStep ? " Permanently" : ""}`}
      >
        {isFinalStep ? (
          <>
            <p>
              {`Canceling will delete ${season.name}, release all members, and remove ${
                isUpcoming ? "outstanding invites" : "its schedule"
              }.`}
            </p>
            <p>{CANNOT_UNDO}</p>
            {error ? (
              <p className="help is-danger" role="alert">
                {error}
              </p>
            ) : null}
          </>
        ) : (
          <>
            <p>
              {`This will cancel and delete ${season.name}. ${
                isUpcoming
                  ? "All members and pending invites will be released from this season."
                  : "All members, matches, and season records will be removed."
              }`}
            </p>
            <p>{`Continue only if this ${kind.toLowerCase()} season should be permanently removed.`}</p>
          </>
        )}
      </ConfirmationDialog>
    </>
  );
}

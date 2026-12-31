import type { PlayoffBracket, SeasonDetail, SeasonParticipant } from "../../api/seasons";
import { countLabel, ordinal } from "../../app/formatCount";
import { formatShortDate } from "../../app/formatTime";
import { scoreText } from "../../app/matchScore";
import { playerName } from "../../app/playerName";
import { DisabledReason } from "../../components/DisabledReason";
import { type Step, Steps } from "../../components/Steps";
import { type RegularSeasonFinish, sortedSeeds } from "./PlayoffCards";
import { currentRoundNumber, lastRoundNumber } from "./playoffBracketLayout";

// Where the season is, from generating the bracket in the Commissioner portal to finalizing.
export function PlayoffSteps({ bracket, today }: { bracket: PlayoffBracket; today: string }) {
  const { matches, status } = bracket;
  const now = status === "draft" ? 1 : status === "finalized" ? 5 : finalizeBlockedReason(bracket) === null ? 4 : 3;
  const starts = matches.flatMap((match) => match.roundStartDate ?? []).sort();
  const rounds =
    status === "draft"
      ? starts.length > 0
        ? `Round 1 from ${formatShortDate(starts[0])}`
        : "Round by round"
      : `Round ${currentRoundNumber(matches, today) ?? 1} of ${lastRoundNumber(matches)}`;
  const steps: Array<Omit<Step, "state">> = [
    { long: "Generate", note: "Commissioner portal", short: "Generate" },
    { long: "Review the seeds", note: "Optional", short: "Review" },
    { long: "Approve and publish", note: "Ends the regular season", short: "Publish" },
    { long: "Play the rounds", note: rounds, short: "Play" },
    { long: "Finalize the season", note: "When every place is decided", short: "Finalize" }
  ];
  return (
    <Steps steps={steps.map((step, index) => ({ ...step, state: index < now ? "done" : index === now ? "now" : "" }))} />
  );
}

// The draft's seeds, each with its player's regular season; a player picked twice is named on every row that has them.
export function SeedOrderPanel({
  bracket,
  finishes,
  isMutating,
  onChange,
  onSave,
  participants,
  seedOrder
}: {
  bracket: PlayoffBracket;
  finishes: Map<string, RegularSeasonFinish>;
  isMutating: boolean;
  onChange: (seedOrder: string[]) => void;
  onSave: () => void;
  participants: SeasonParticipant[];
  seedOrder: string[];
}) {
  const saved = seedOrderFromBracket(bracket);
  const options = seedOptions(bracket, participants);
  const nameOf = (userId: string) => options.find((option) => option.userId === userId)?.name ?? "";
  const seedless = options.filter((option) => !seedOrder.includes(option.userId)).map((option) => option.name);
  const hasClash = new Set(seedOrder).size < seedOrder.length;
  return (
    <section aria-labelledby="playoff-seed-order-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="playoff-seed-order-heading">
          Seed order
        </h2>
        <p className="psl-season-panel-note">Changes stay in the draft until you approve</p>
        <div className="psl-season-panel-action psl-playoff-seed-actions">
          <button
            className="button is-ghost"
            disabled={isMutating || seedOrder.join() === saved.join()}
            onClick={() => onChange(saved)}
            type="button"
          >
            Discard changes
          </button>
          <button className="button is-primary" disabled={isMutating || hasClash} onClick={onSave} type="button">
            Save seed order
          </button>
        </div>
      </div>
      <table className="table is-fullwidth psl-season-table psl-playoff-table psl-playoff-seed-table">
        <thead>
          <tr>
            <th scope="col">Seed</th>
            <th scope="col">Player</th>
            <th scope="col">Regular season</th>
          </tr>
        </thead>
        <tbody>
          {seedOrder.map((userId, index) => {
            const seedNumber = index + 1;
            const clash = seedOrder.flatMap((other, otherIndex) => (other === userId ? [otherIndex + 1] : []));
            const errorId = `playoff-seed-${seedNumber}-error`;
            const finish = finishes.get(userId);
            return (
              <tr className={clash.length > 1 ? "is-clash" : undefined} key={seedNumber}>
                <th scope="row">{seedNumber}</th>
                <td>
                  <span className="select">
                    <select
                      aria-describedby={clash.length > 1 ? errorId : undefined}
                      aria-invalid={clash.length > 1 || undefined}
                      aria-label={`Seed ${seedNumber} player`}
                      onChange={(event) =>
                        onChange(seedOrder.map((current, seedIndex) => (seedIndex === index ? event.target.value : current)))
                      }
                      value={userId}
                    >
                      {options.map((option) => (
                        <option key={option.userId} value={option.userId}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  </span>
                  {clash.length > 1 ? (
                    <span className="psl-playoff-seed-error" id={errorId}>
                      {clash[0] === seedNumber
                        ? `${nameOf(userId)} is picked for seeds ${listOf(clash.map(String))}.`
                        : `Pick another player. ${listOf(seedless)} ${seedless.length === 1 ? "has" : "have"} no seed.`}
                    </span>
                  ) : null}
                </td>
                <td>
                  {finish
                    ? `${ordinal(finish.rank)} · ${scoreText(finish.matchRecord)} · ${countLabel(finish.totalPoints, "point")}`
                    : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function ApprovePanel({
  hasUnsavedSeedOrder,
  isMutating,
  onApprove
}: {
  hasUnsavedSeedOrder: boolean;
  isMutating: boolean;
  onApprove: () => void;
}) {
  return (
    <section aria-labelledby="playoff-approve-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="playoff-approve-heading">
          Approve and publish
        </h2>
      </div>
      <div className="psl-playoff-actions">
        <button
          aria-describedby={hasUnsavedSeedOrder ? "approve-playoffs-help" : undefined}
          className="button is-primary psl-button-wrap"
          disabled={isMutating || hasUnsavedSeedOrder}
          onClick={onApprove}
          type="button"
        >
          <span>Approve playoffs &amp; complete the regular season</span>
        </button>
        {hasUnsavedSeedOrder ? (
          <DisabledReason id="approve-playoffs-help" reason="Save or discard your seed order first." />
        ) : null}
        <ul className="psl-playoff-facts">
          <li>Publishes the bracket; players get a notification</li>
          <li>Freezes the regular-season standings</li>
          <li>You can reopen approval until a playoff result is entered</li>
        </ul>
      </div>
    </section>
  );
}

export function AfterPublishingPanel({
  bracket,
  isMutating,
  onFinalize,
  onReopen,
  season
}: {
  bracket: PlayoffBracket;
  isMutating: boolean;
  onFinalize: () => void;
  onReopen: () => void;
  season: SeasonDetail;
}) {
  // An archived season is frozen (#533): nothing is left to reopen, finalize or archive (#914).
  if (season.status === "archived") {
    return null;
  }
  const isDraft = bracket.status === "draft";
  const reopenBlocker = isDraft
    ? "Opens once the bracket is published."
    : bracket.resultActivityStarted === true
      ? "A playoff result is recorded, so approval can't be reopened."
      : null;
  const finalizeBlocker = finalizeBlockedReason(bracket) ?? (isDraft ? "Opens once the bracket is published." : null);
  return (
    <section aria-labelledby="playoff-after-publishing-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="playoff-after-publishing-heading">
          After publishing
        </h2>
      </div>
      {bracket.status === "finalized" ? (
        <div className="psl-playoff-actions">
          <p>Next: archive the season in the Commissioner portal</p>
        </div>
      ) : (
        <div className="psl-playoff-actions">
          <div>
            <button
              aria-describedby={reopenBlocker ? "reopen-playoffs-help" : undefined}
              className="button"
              disabled={isMutating || reopenBlocker !== null}
              onClick={onReopen}
              type="button"
            >
              Reopen playoff approval
            </button>
            {reopenBlocker ? <DisabledReason id="reopen-playoffs-help" reason={reopenBlocker} /> : null}
          </div>
          <div>
            <button
              aria-describedby={finalizeBlocker ? "finalize-season-help" : undefined}
              className="button is-primary"
              disabled={isMutating || finalizeBlocker !== null}
              onClick={onFinalize}
              type="button"
            >
              Finalize season
            </button>
            {finalizeBlocker ? <DisabledReason id="finalize-season-help" reason={finalizeBlocker} /> : null}
          </div>
        </div>
      )}
    </section>
  );
}

export function seedOrderFromBracket(bracket: PlayoffBracket | null): string[] {
  return bracket ? sortedSeeds(bracket).map((seed) => seed.userId) : [];
}

// The active players, and a stand-in for a seeded one no longer listed.
function seedOptions(
  bracket: PlayoffBracket,
  participants: SeasonParticipant[]
): Array<{ name: string; userId: string }> {
  const active = participants
    .filter((participant) => participant.status === "active")
    .map((participant) => ({ name: playerName(participant.user), userId: participant.user.id }));
  const known = new Set(active.map((participant) => participant.userId));
  const unlisted = sortedSeeds(bracket)
    .filter((seed) => !known.has(seed.userId))
    .map((seed) => ({ name: `Seed ${seed.seedNumber} participant`, userId: seed.userId }));
  return [...active, ...unlisted];
}

// Why the season can't be finalized yet, by the server's rule; null when it can.
function finalizeBlockedReason(bracket: PlayoffBracket): string | null {
  const placementMatches = bracket.matches.filter((match) => match.winnerPlace !== null || match.loserPlace !== null);
  if (placementMatches.length === 0) {
    return "This bracket has no placement matches, so the season can't be finalized.";
  }
  const left = placementMatches.filter((match) => !match.winnerUserId).length;
  return left > 0
    ? `Opens when every place is decided: ${countLabel(left, "placement match", "placement matches")} left.`
    : null;
}

// "4 and 5", "2, 4 and 5": British English lists without a comma before "and".
function listOf(items: string[]): string {
  return new Intl.ListFormat("en-GB").format(items);
}

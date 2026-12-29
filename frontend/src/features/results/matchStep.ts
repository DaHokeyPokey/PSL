import type {
  MatchResult,
  ResultSubmission,
  ScheduleMatch,
  SchedulePlayer,
  ScheduleResultSummary
} from "../../api/seasons";
import { formatAgreedMatchTime } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { formatLifecyclePhase } from "../seasons/seasonSettings";

type StepMatch = Pick<ScheduleMatch, "agreedMatchDate" | "agreedMatchTimeAt" | "resultSummary" | "status"> & {
  playerTwo: Pick<SchedulePlayer, "id"> | null;
};

// The match's state and the player's next step, in the match page's words, on Home and the playoff page (#746). A result
// read after the schedule is newer than its summary, so an entry settled meanwhile shows as settled.
export function matchStep(
  match: StepMatch,
  readResult: MatchResult | null,
  userId: string,
  opponentName: string,
  hasStarted: boolean
): { isDue: boolean; status: string; step: string } {
  const entrantId = pendingEntry(readResult)?.userId ?? null;
  const result = readResult ? summaryOf(readResult, entrantId) : match.resultSummary;
  if (result?.status === "confirmed") {
    const score = winnerFirstScore(
      result.winnerUserId,
      match.playerTwo?.id,
      result.playerOneGameWins,
      result.playerTwoGameWins
    );
    return { isDue: false, status: `${result.winnerUserId === userId ? "You" : opponentName} won ${score}`, step: "Open match" };
  }
  if (result?.status === "dispute") {
    return { isDue: false, status: "Disputed", step: "Open match" };
  }
  if (result?.status === "entered") {
    // Only the player who answers the entry has something to do.
    if (entrantId === userId) {
      return { isDue: false, status: `Waiting for ${opponentName}`, step: "Open match" };
    }
    return entrantId
      ? { isDue: true, status: `${opponentName} entered a result`, step: "Confirm or dispute" }
      : { isDue: false, status: "Awaiting confirmation", step: "Open match" };
  }
  const ended = [match.status, result?.status].find((status) => status === "forfeit" || status === "cancelled");
  if (ended) {
    return { isDue: false, status: formatLifecyclePhase(ended), step: "Open match" };
  }
  const agreedTime = formatAgreedMatchTime(match);
  if (!agreedTime) {
    return { isDue: true, status: "Time not set", step: "Agree a time" };
  }
  // The server takes a result only once the agreed start has passed.
  return hasStarted
    ? { isDue: true, status: agreedTime, step: "Enter the result" }
    : { isDue: false, status: agreedTime, step: "Open match" };
}

// The unanswered entry of a pending result, which the other player confirms or disputes (#498).
export function pendingEntry(result: MatchResult | null): ResultSubmission | undefined {
  return result?.status === "pending"
    ? result.submissions.find((submission) => submission.kind === "entry")
    : undefined;
}

// A read result in the schedule summary's terms.
function summaryOf(result: MatchResult, entrantId: string | null): ScheduleResultSummary {
  return {
    displayText: "",
    playerOneGameWins: result.playerOneGameWins,
    playerTwoGameWins: result.playerTwoGameWins,
    status:
      result.status === "pending" ? (entrantId ? "entered" : "tbd") : result.status === "disputed" ? "dispute" : result.status,
    winnerUserId: result.winnerUserId
  };
}

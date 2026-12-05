import { useParams, useSearchParams } from "react-router-dom";

import { ViewerWindowFrame } from "../../app/viewerWindows";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { useWeeklyAdd } from "./useWeeklyAdd";

// The Weekly Add in its own window (#475), with its own Import; a save tells every other PSL page and window.
export function WeeklyAddWindow() {
  const { seasonId } = useParams();
  const [searchParams] = useSearchParams();
  const week = Number(searchParams.get("week"));
  const weeklyAdd = useWeeklyAdd(seasonId, null, { week: Number.isInteger(week) && week > 0 ? week : null });

  return (
    <ViewerWindowFrame title={`Weekly Add · ${weeklyAddWeekLabel(weeklyAdd.weekNumber)}`}>
      {weeklyAdd.dialogs}
    </ViewerWindowFrame>
  );
}

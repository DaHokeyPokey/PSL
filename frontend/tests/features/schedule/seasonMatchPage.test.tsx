import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SeasonMatchPage } from "../../../src/features/schedule/ScheduleViews";
import { MemoryDataRouter } from "../../dataRouter";

describe("SeasonMatchPage", () => {
  // Rendered outside its /seasons/:seasonId/matches/:matchId route, so it has no ids to load.
  it("says the match link is incomplete in plain words (#686)", async () => {
    render(
      <MemoryDataRouter>
        <SeasonMatchPage />
      </MemoryDataRouter>
    );

    expect(await screen.findByText("This link is missing its season or match.")).toBeTruthy();
    expect(screen.queryByText(/route|context/i)).toBeNull();
  });
});

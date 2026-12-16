import { describe, expect, it } from "vitest";

import { winnerFirstScore } from "../../src/app/matchScore";

describe("winnerFirstScore (#676)", () => {
  it("puts the winner's games first, whichever seat won", () => {
    expect(winnerFirstScore("user-1", "user-2", 2, 1)).toBe("2-1");
    expect(winnerFirstScore("user-2", "user-2", 0, 2)).toBe("2-0");
  });

  it("keeps seat order with no winner, even when the second seat is empty", () => {
    expect(winnerFirstScore(null, "user-2", 1, 1)).toBe("1-1");
    expect(winnerFirstScore(null, null, 0, 2)).toBe("0-2");
  });
});

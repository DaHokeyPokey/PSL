import { describe, expect, it } from "vitest";

import { scoreText, winnerFirstScore } from "../../src/app/matchScore";

describe("winnerFirstScore (#676)", () => {
  it("puts the winner's games first, whichever seat won, with an en dash as the mockups do (#790)", () => {
    expect(winnerFirstScore("user-1", "user-2", 2, 1)).toBe("2–1");
    expect(winnerFirstScore("user-2", "user-2", 0, 2)).toBe("2–0");
  });

  it("keeps seat order with no winner, even when the second seat is empty", () => {
    expect(winnerFirstScore(null, "user-2", 1, 1)).toBe("1–1");
    expect(winnerFirstScore(null, null, 0, 2)).toBe("0–2");
  });
});

describe("scoreText (#790)", () => {
  it("draws a score or record the server or a choice spells with a hyphen with an en dash", () => {
    expect(scoreText("3-1")).toBe("3–1");
    expect(scoreText("12-10")).toBe("12–10");
    expect(scoreText("2–0")).toBe("2–0");
  });

  it("leaves a hyphen that is not between two numbers alone", () => {
    expect(scoreText("Best-of-three")).toBe("Best-of-three");
    expect(scoreText("-")).toBe("-");
  });
});

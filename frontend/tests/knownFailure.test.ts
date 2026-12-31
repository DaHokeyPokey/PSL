import { describe, expect, it } from "vitest";

import { knownFailure } from "./knownFailure";

describe("knownFailure", () => {
  it("takes the issue's own failure", async () => {
    await expect(knownFailure("#1", () => expect(2, "two decks").toBe(1), /two decks/)).resolves.toBeUndefined();
  });

  it("fails the test on any other failure", async () => {
    await expect(knownFailure("#1", () => expect(3).toBe(1), /two decks/)).rejects.toThrow("expected 3 to be 1");
  });

  it("asks for its mark to go once the check passes", async () => {
    await expect(knownFailure("#1", () => expect(1).toBe(1), /two decks/)).rejects.toThrow(
      "fixed: remove the #1 mark"
    );
  });
});

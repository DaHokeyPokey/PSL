import { describe, expect, it } from "vitest";

import { ApiClientError } from "../../../src/api/client";
import { safeSeasonError } from "../../../src/features/seasons/seasonErrors";

describe("safeSeasonError", () => {
  it("uses normalized transport messaging without duplicating response parsing", () => {
    const error = new ApiClientError(503, {
      error: { code: "internal_error", message: "Internal server error." }
    });

    expect(safeSeasonError(error, "Season data is unavailable.")).toBe(
      "The request could not be completed. Please try again."
    );
  });

  it("keeps endpoint-specific fallback for unknown errors", () => {
    expect(safeSeasonError(new Error("unexpected"), "Season data is unavailable.")).toBe(
      "Season data is unavailable."
    );
  });
});

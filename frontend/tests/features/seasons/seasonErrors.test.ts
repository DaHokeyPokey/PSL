import { describe, expect, it } from "vitest";

import { ApiClientError } from "../../../src/api/client";
import { safeSeasonError } from "../../../src/features/seasons/seasonErrors";

describe("safeSeasonError", () => {
  it("uses endpoint context for generic transport errors without parsing responses", () => {
    const error = new ApiClientError(503, {
      error: { code: "internal_error", message: "Internal server error." }
    });

    expect(safeSeasonError(error, "Season data is unavailable.")).toBe(
      "Season data is unavailable."
    );
  });

  it("preserves normalized structured messages", () => {
    const error = new ApiClientError(404, {
      error: { code: "season_not_found", message: "Season not found." }
    });

    expect(safeSeasonError(error, "Season data is unavailable.")).toBe("Season not found.");
  });

  it("keeps endpoint-specific fallback for unknown errors", () => {
    expect(safeSeasonError(new Error("unexpected"), "Season data is unavailable.")).toBe(
      "Season data is unavailable."
    );
  });
});

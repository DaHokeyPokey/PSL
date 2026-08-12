import { expectTypeOf, it } from "vitest";

import type {
  ApiOperationRequestBody,
  ApiOperationResponse
} from "../../src/api/seasons";

type LoadSeasonResponse = ApiOperationResponse<"/api/v1/seasons/{season_id}", "get">;
type UpdateSeasonRequest = ApiOperationRequestBody<
  "/api/v1/seasons/{season_id}/settings",
  "put"
>;

it("binds seasons wire contracts to generated path operations", () => {
  expectTypeOf<LoadSeasonResponse["season"]["name"]>().toEqualTypeOf<string>();
  expectTypeOf<UpdateSeasonRequest["name"]>().toEqualTypeOf<string | null | undefined>();
});

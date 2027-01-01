import { expect, test } from "@playwright/test";

import { knownFailure } from "./knownFailure";

// No page: these check the mark itself, on the failures the marked specs' last checks throw.
test.describe("knownFailure", () => {
  test("passes when the check fails with the issue's own message", async () => {
    await knownFailure("#1", /^#1: the deck shows the card/, async () => {
      expect(0, "#1: the deck shows the card").toBe(1);
    });
  });

  test("passes when a count the check polls stays short, with the issue's own message", async () => {
    await knownFailure("#1", /^#1: the list is asked for again/, async () => {
      await expect.poll(() => 0, { message: "#1: the list is asked for again", timeout: 200 }).toBeGreaterThan(0);
    });
  });

  test("throws any other failure, so a broken step still fails", async () => {
    await expect(
      knownFailure("#1", /^#1: the deck shows the card/, async () => {
        expect(0, "the deck opens").toBe(1);
      })
    ).rejects.toThrow(/^the deck opens/);
  });

  test("passes when the page still shows today's state after the issue's own failure", async () => {
    await knownFailure(
      "#1",
      /^#1: the stage shows the playoffs/,
      async () => {
        expect("Regular season", "#1: the stage shows the playoffs").toBe("Playoffs");
      },
      async () => {
        expect("Regular season", "the stage still shows the regular season").toBe("Regular season");
      }
    );
  });

  test("throws when today's state is gone too, so a view that broke or moved elsewhere still fails", async () => {
    await expect(
      knownFailure(
        "#1",
        /^#1: the stage shows the playoffs/,
        async () => {
          expect("", "#1: the stage shows the playoffs").toBe("Playoffs");
        },
        async () => {
          expect("", "the stage still shows the regular season").toBe("Regular season");
        }
      )
    ).rejects.toThrow(/^the stage still shows the regular season/);
  });

  test("asks for the mark to go once the check passes", async () => {
    await expect(knownFailure("#1", /^#1: /, async () => undefined)).rejects.toThrow("fixed: remove the #1 mark");
  });
});

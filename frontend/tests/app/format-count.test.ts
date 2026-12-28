import { describe, expect, it } from "vitest";

import { countLabel, formatCount, ordinal } from "../../src/app/formatCount";
import { switchLocale } from "../locale";

describe("formatCount", () => {
  it("groups thousands in the viewer's locale", () => {
    switchLocale("en-US");
    expect(formatCount(120278)).toBe("120,278");
    expect(formatCount(7)).toBe("7");
  });

  it("follows another locale's separators", () => {
    switchLocale("de-DE");
    expect(formatCount(120278)).toBe("120.278");
  });

  it("changes only the default locale: a formatter given its own locale keeps it", () => {
    switchLocale("de-DE");
    expect(formatCount(120278)).toBe("120.278");
    expect(new Intl.NumberFormat("en-US").format(120278)).toBe("120,278");
  });
});

describe("ordinal", () => {
  it.each([
    [1, "1st"],
    [2, "2nd"],
    [3, "3rd"],
    [4, "4th"],
    [11, "11th"],
    [12, "12th"],
    [13, "13th"],
    [21, "21st"]
  ])("names place %i as %s", (value, name) => {
    expect(ordinal(value)).toBe(name);
  });
});

describe("countLabel", () => {
  it("agrees in number: 1 point, 0 points, 2 points", () => {
    switchLocale("en-US");
    expect(countLabel(1, "point")).toBe("1 point");
    expect(countLabel(0, "point")).toBe("0 points");
    expect(countLabel(2, "point")).toBe("2 points");
  });

  it("takes an irregular plural and formats the count", () => {
    switchLocale("en-US");
    expect(countLabel(1, "loss", "losses")).toBe("1 loss");
    expect(countLabel(3, "loss", "losses")).toBe("3 losses");
    expect(countLabel(80781, "card")).toBe("80,781 cards");
  });
});

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PlayerPicture } from "../../../src/features/seasons/PlayerPicture";

const riker = { avatarUrl: null, displayName: "Riker", username: "riker" };

describe("PlayerPicture", () => {
  it("names the picture for screen readers by default", () => {
    const { container } = render(<PlayerPicture player={riker} />);
    const picture = container.querySelector(".psl-season-player-avatar");
    expect(picture?.getAttribute("role")).toBe("img");
    expect(picture?.getAttribute("aria-label")).toBe("Riker profile picture");
    expect(picture?.hasAttribute("aria-hidden")).toBe(false);
  });

  it("hides the picture from screen readers beside a name they already read (isHidden, #712)", () => {
    const { container } = render(<PlayerPicture isHidden player={riker} />);
    const picture = container.querySelector(".psl-season-player-avatar");
    expect(picture?.getAttribute("aria-hidden")).toBe("true");
    expect(picture?.hasAttribute("role")).toBe(false);
    expect(picture?.hasAttribute("aria-label")).toBe(false);
    expect(picture?.querySelector("img")).toBeTruthy();
  });
});

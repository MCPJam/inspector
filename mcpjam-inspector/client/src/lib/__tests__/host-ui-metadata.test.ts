import { describe, expect, it } from "vitest";
import {
  getHostCardAppearance,
  HOST_LOGO_OPTIONS,
} from "@/lib/host-ui-metadata";

describe("getHostCardAppearance", () => {
  const gray = getHostCardAppearance(null, "light").passImage;

  it.each(HOST_LOGO_OPTIONS.map(({ id }) => id))(
    "gives %s its own card colors instead of the gray fallback",
    (id) => {
      expect(getHostCardAppearance(id, "light").passImage).not.toBe(gray);
    },
  );

  it.each([
    ["claude-ios", "claude"],
    ["claude-android", "claude"],
    ["chatgpt-ios", "chatgpt"],
    ["chatgpt-android", "chatgpt"],
    ["github-copilot", "copilot-cli"],
  ])("colors %s like %s", (variant, family) => {
    for (const theme of ["light", "dark"] as const) {
      expect(getHostCardAppearance(variant, theme)).toEqual(
        getHostCardAppearance(family, theme),
      );
    }
  });
});

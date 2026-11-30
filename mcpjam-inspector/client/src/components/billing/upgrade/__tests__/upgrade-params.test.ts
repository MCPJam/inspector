import { describe, expect, it } from "vitest";
import { buildUpgradeSearch, readUpgradeParams } from "../upgrade-params";

describe("readUpgradeParams", () => {
  it("reads plan, interval, source and the Stripe return flag", () => {
    expect(
      readUpgradeParams(
        new URLSearchParams(
          "plan=team&interval=monthly&source=sidebar_cta&done=1",
        ),
      ),
    ).toEqual({
      tier: "team",
      interval: "monthly",
      source: "sidebar_cta",
      returned: true,
    });
  });

  it("defaults to Pro annual and drops a source that isn't a plain token", () => {
    expect(
      readUpgradeParams(new URLSearchParams("plan=enterprise&source=<x>")),
    ).toEqual({
      tier: "pro",
      interval: "annual",
      source: "direct",
      returned: false,
    });
  });

  it("round-trips through buildUpgradeSearch", () => {
    const search = buildUpgradeSearch({
      tier: "team",
      interval: "annual",
      source: "plans",
    });
    expect(readUpgradeParams(new URLSearchParams(search))).toMatchObject({
      tier: "team",
      interval: "annual",
      source: "plans",
      returned: false,
    });
  });
});

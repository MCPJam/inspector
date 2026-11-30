import { describe, expect, it } from "vitest";
import {
  buildUpgradeHref,
  buildUpgradeSearch,
  readReturnTo,
  readUpgradeParams,
} from "../upgrade-params";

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

describe("buildUpgradeHref", () => {
  it("links to /upgrade with the org and an in-app return path", () => {
    expect(
      buildUpgradeHref({
        tier: "team",
        interval: "monthly",
        source: "evals",
        organizationId: "org 1",
        returnTo: "/evals?upgrade=return",
      }),
    ).toBe(
      "/upgrade?plan=team&interval=monthly&source=evals&org=org+1&return=%2Fevals%3Fupgrade%3Dreturn",
    );
  });

  it("drops a return path that points off the app", () => {
    expect(
      readReturnTo(new URLSearchParams("return=//evil.example")),
    ).toBeNull();
    expect(
      readReturnTo(new URLSearchParams("return=https://evil.example")),
    ).toBeNull();
    expect(readReturnTo(new URLSearchParams("return=/evals"))).toBe("/evals");
  });
});

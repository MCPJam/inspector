import { describe, expect, it } from "vitest";
import {
  buildUpgradeHref,
  buildUpgradeSearch,
  defaultUpgradeInterval,
  isInstantUpgrade,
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

  it("counts the billing portal's confirm marker as a return", () => {
    expect(
      readUpgradeParams(new URLSearchParams("plan=team&plan_checkout=success"))
        .returned,
    ).toBe(true);
  });

  it("defaults to Pro, leaves the interval to the org and drops a source that isn't a plain token", () => {
    expect(
      readUpgradeParams(new URLSearchParams("plan=enterprise&source=<x>")),
    ).toEqual({
      tier: "pro",
      interval: null,
      source: "direct",
      returned: false,
    });
  });

  it("leaves an unknown interval to the org", () => {
    expect(
      readUpgradeParams(new URLSearchParams("plan=team&interval=yearly"))
        .interval,
    ).toBeNull();
  });
});

describe("defaultUpgradeInterval", () => {
  it("keeps the link's interval, then the paid interval, then the saved choice or monthly", () => {
    expect(defaultUpgradeInterval("annual", "monthly")).toBe("annual");
    expect(defaultUpgradeInterval(null, "annual")).toBe("annual");
    expect(defaultUpgradeInterval(null, "monthly")).toBe("monthly");
    expect(defaultUpgradeInterval(null, "monthly", "annual")).toBe("monthly");
    expect(defaultUpgradeInterval(null, null, "annual")).toBe("annual");
    expect(defaultUpgradeInterval(null, null)).toBe("monthly");
    expect(defaultUpgradeInterval(null, undefined)).toBe("monthly");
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

  it("leaves the interval out when the button has no picker", () => {
    expect(
      buildUpgradeHref({ tier: "team", source: "member_invite" }),
    ).toBe("/upgrade?plan=team&source=member_invite");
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

describe("isInstantUpgrade", () => {
  it("allows a higher tier or monthly to annual", () => {
    const proMonthly = { plan: "pro", interval: "monthly" as const };
    expect(isInstantUpgrade(proMonthly, "team", "monthly")).toBe(true);
    expect(isInstantUpgrade(proMonthly, "pro", "annual")).toBe(true);
    expect(
      isInstantUpgrade({ plan: "free", interval: null }, "pro", "monthly"),
    ).toBe(true);
  });

  it("leaves downgrades and annual to monthly for renewal", () => {
    const proAnnual = { plan: "pro", interval: "annual" as const };
    expect(isInstantUpgrade(proAnnual, "team", "monthly")).toBe(false);
    expect(isInstantUpgrade(proAnnual, "pro", "monthly")).toBe(false);
    expect(
      isInstantUpgrade({ plan: "team", interval: "monthly" }, "pro", "annual"),
    ).toBe(false);
    expect(
      isInstantUpgrade(
        { plan: "enterprise", interval: "annual" },
        "team",
        "annual",
      ),
    ).toBe(false);
  });
});

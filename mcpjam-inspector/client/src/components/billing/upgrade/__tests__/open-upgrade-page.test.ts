import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { flagValue, toastInfo, openTab } = vi.hoisted(() => ({
  flagValue: { current: undefined as boolean | undefined },
  toastInfo: vi.fn(),
  openTab: vi.fn(async () => undefined),
}));

vi.mock("@/lib/feature-flags", () => ({
  isFeatureEnabled: () => flagValue.current,
  useFeatureFlagEnabled: () => flagValue.current,
}));
vi.mock("@/lib/toast", () => ({ toast: { info: toastInfo } }));
vi.mock("@/lib/billing-portal-tab", () => ({ openBillingUrlInNewTab: openTab }));

import { openUpgradePage } from "../open-upgrade-page";

const assign = vi.fn();

describe("openUpgradePage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
    window.isElectron = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    assign.mockReset();
    toastInfo.mockReset();
    openTab.mockClear();
    flagValue.current = undefined;
  });

  it.each([undefined, true])(
    "opens /upgrade when the flag is %s",
    (value) => {
      flagValue.current = value;
      openUpgradePage("/upgrade?plan=team&source=member_invite&org=org-1");
      expect(assign).toHaveBeenCalledWith(
        "/upgrade?plan=team&source=member_invite&org=org-1",
      );
    },
  );

  it("opens the org's Plans page when the flag is off", () => {
    flagValue.current = false;
    openUpgradePage("/upgrade?plan=team&interval=annual&org=org-1");
    expect(assign).toHaveBeenCalledWith("/organizations/org-1/plans");
  });

  it("keeps the plan for Billing when an off-flag link names no org", () => {
    flagValue.current = false;
    openUpgradePage("/upgrade?plan=team&interval=annual&source=evals");
    expect(assign).toHaveBeenCalledWith("/billing?plan=team&interval=annual");
  });

  it("stays in the desktop app when the flag is off", () => {
    flagValue.current = false;
    window.isElectron = true;
    openUpgradePage("/upgrade?plan=pro&org=org-1");
    expect(openTab).not.toHaveBeenCalled();
    expect(toastInfo).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/organizations/org-1/plans");
  });

  it("hands the desktop app off to the browser when the flag is on", () => {
    window.isElectron = true;
    openUpgradePage("/upgrade?plan=pro&org=org-1");
    expect(openTab).toHaveBeenCalledWith(
      expect.stringMatching(/\/upgrade\?plan=pro&org=org-1$/),
      null,
    );
    expect(assign).not.toHaveBeenCalled();
  });
});

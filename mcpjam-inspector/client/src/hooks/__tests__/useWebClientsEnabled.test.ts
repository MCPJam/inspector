import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const flags = vi.hoisted(() => ({ values: {} as Record<string, boolean | undefined> }));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) => flags.values[key],
}));

import { useWebClientsEnabledState } from "../useWebClientsEnabled";

const state = () => renderHook(() => useWebClientsEnabledState()).result.current;

describe("useWebClientsEnabledState", () => {
  afterEach(() => {
    window.isElectron = undefined;
    flags.values = {};
  });

  it("reads only web-clients-enabled outside the desktop app", () => {
    flags.values = { "web-clients-enabled": true, "web-clients-desktop": false };
    expect(state()).toBe(true);
  });

  it("also needs web-clients-desktop in the desktop app", () => {
    window.isElectron = true;
    flags.values = { "web-clients-enabled": true, "web-clients-desktop": false };
    expect(state()).toBe(false);
    flags.values = { "web-clients-enabled": true, "web-clients-desktop": true };
    expect(state()).toBe(true);
    flags.values = { "web-clients-enabled": false, "web-clients-desktop": true };
    expect(state()).toBe(false);
  });

  it("stays undefined in the desktop app while the desktop flag loads", () => {
    window.isElectron = true;
    flags.values = { "web-clients-enabled": true };
    expect(state()).toBeUndefined();
  });
});

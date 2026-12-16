/**
 * In the desktop app a local web client turn also needs `web-clients-desktop`,
 * asked with the desktop platform. Evidence: fixture (PostHog is a stub; the
 * platform is mocked as macOS).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isFeatureEnabled = vi.fn();
vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function () {
    return { isFeatureEnabled, shutdown: vi.fn().mockResolvedValue(undefined) };
  }),
}));
vi.mock("../../../utils/local-platform.js", () => ({
  localPlatform: () => "mac",
}));

import { createLocalTurnGate } from "../local-turn-gate.js";

let memberNumber = 0;
const member = () => `user_01H00000000000000000000DT${memberNumber++}`;

function gateFor(distinctId: string) {
  return createLocalTurnGate({
    subjectOf: vi.fn(async () => ({ kind: "id" as const, distinctId, member: true })),
  });
}

beforeEach(() => {
  isFeatureEnabled.mockReset();
  vi.stubEnv("DO_NOT_TRACK", "");
  vi.stubEnv("MCPJAM_FEATURE_FLAGS_FILE", "");
  vi.stubEnv("MCPJAM_FEATURE_FLAGS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the local turn gate in the desktop app", () => {
  it("runs a turn only when both web client flags are on, asking with the desktop platform", async () => {
    const id = member();
    isFeatureEnabled.mockResolvedValue(true);
    await expect(gateFor(id)("Bearer member-token", "claude")).resolves.toBe(id);
    const asked = { sendFeatureFlagEvents: false, personProperties: { deployment: "self_hosted", platform: "mac" } };
    expect(isFeatureEnabled).toHaveBeenCalledWith("web-clients-enabled", id, asked);
    expect(isFeatureEnabled).toHaveBeenCalledWith("web-clients-desktop", id, asked);
  });

  it("refuses the turn when web-clients-desktop is off", async () => {
    isFeatureEnabled.mockImplementation(async (flag: string) => flag === "web-clients-enabled");
    await expect(gateFor(member())("Bearer member-token", "chatgpt")).rejects.toMatchObject({
      failure: { kind: "not_enabled" },
    });
  });

  it("needs both flags from a flag file too", async () => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "web-clients-enabled": true }));
    await expect(gateFor(member())("Bearer member-token", "claude")).rejects.toMatchObject({
      failure: { kind: "not_enabled" },
    });
    vi.stubEnv(
      "MCPJAM_FEATURE_FLAGS",
      JSON.stringify({ "web-clients-enabled": true, "web-clients-desktop": true }),
    );
    await expect(gateFor(member())("Bearer member-token", "claude")).resolves.toBeDefined();
    expect(isFeatureEnabled).not.toHaveBeenCalled();
  });
});

/**
 * A local web client turn runs only for a member whose `web-clients-enabled`
 * is on, asked of PostHog with the same person properties as the flags the
 * client reads, unless a flag file answers. Evidence: fixture (PostHog is a
 * stub; the bearer's identity is given).
 */
import { enableMockTelemetry } from "../../../test/support/mock-telemetry.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlagsIdentity } from "../../../utils/flag-identity.js";

const isFeatureEnabled = vi.fn();
vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function () {
    return { isFeatureEnabled, shutdown: vi.fn().mockResolvedValue(undefined) };
  }),
}));

import { createLocalTurnGate } from "../local-turn-gate.js";
import { WebClientRunError } from "../web-client-harness-turn.js";

enableMockTelemetry();

// Answers are kept for a minute per id, so each case asks about its own member.
let memberNumber = 0;
const nextMember = () => `user_01H0000000000000000000000${memberNumber++}`;

function gateFor(identity: FlagsIdentity) {
  const subjectOf = vi.fn(async () => identity);
  return { gate: createLocalTurnGate({ subjectOf }), subjectOf };
}

async function refusal(promise: Promise<unknown>): Promise<WebClientRunError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof WebClientRunError)) throw new Error("The turn was not refused.");
  return error;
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

describe("the local turn gate", () => {
  it("runs a member's turn with the flag on, under the member's id, asking with the client's person properties", async () => {
    const member = nextMember();
    const { gate, subjectOf } = gateFor({ kind: "id", distinctId: member, member: true });
    isFeatureEnabled.mockResolvedValue(true);
    await expect(gate("Bearer member-token", "claude")).resolves.toBe(member);
    expect(subjectOf).toHaveBeenCalledWith("member-token");
    expect(isFeatureEnabled).toHaveBeenCalledWith("web-clients-enabled", member, {
      sendFeatureFlagEvents: false,
      personProperties: { deployment: "self_hosted", platform: "npm" },
    });
  });

  it("refuses a member's turn with the flag off", async () => {
    const { gate } = gateFor({ kind: "id", distinctId: nextMember(), member: true });
    isFeatureEnabled.mockResolvedValue(false);
    const error = await refusal(gate("Bearer member-token", "chatgpt"));
    expect(error.message).toBe(
      "ChatGPT web isn't turned on for this MCPJam account. Ask the MCPJam team to turn it on, then send again.",
    );
    expect(error.failure).toMatchObject({ kind: "not_enabled" });
  });

  it("refuses the turn when PostHog can't answer, and asks again on the next one", async () => {
    const member = nextMember();
    const { gate } = gateFor({ kind: "id", distinctId: member, member: true });
    isFeatureEnabled.mockRejectedValueOnce(new Error("PostHog is unreachable"));
    expect((await refusal(gate("Bearer member-token", "claude"))).failure.kind).toBe("not_enabled");
    isFeatureEnabled.mockResolvedValueOnce(true);
    await expect(gate("Bearer member-token", "claude")).resolves.toBe(member);
  });

  it("asks PostHog nothing for a guest and refuses unless a flag file turns web clients on", async () => {
    const { gate } = gateFor({ kind: "id", distinctId: "guest-1" });
    const error = await refusal(gate("Bearer guest-token", "claude"));
    expect(error.message).toBe("Sign in to use Claude web.");
    expect(isFeatureEnabled).not.toHaveBeenCalled();
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "web-clients-enabled": true }));
    await expect(gate("Bearer guest-token", "claude")).resolves.toBeUndefined();
  });

  it("refuses a turn with no bearer unless a flag file turns web clients on", async () => {
    const { gate, subjectOf } = gateFor({ kind: "none" });
    expect((await refusal(gate(undefined, "claude"))).message).toBe("Sign in to use Claude web.");
    expect(subjectOf).not.toHaveBeenCalled();
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "web-clients-enabled": true }));
    await expect(gate(undefined, "claude")).resolves.toBeUndefined();
  });

  it("lets a flag file answer for a member ahead of PostHog, either way", async () => {
    const { gate } = gateFor({ kind: "id", distinctId: nextMember(), member: true });
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "web-clients-enabled": true }));
    await expect(gate("Bearer member-token", "claude")).resolves.toBeDefined();
    const off = gateFor({ kind: "id", distinctId: nextMember(), member: true }).gate;
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "web-clients-enabled": false }));
    isFeatureEnabled.mockResolvedValue(true);
    expect((await refusal(off("Bearer member-token", "claude"))).failure.kind).toBe("not_enabled");
    expect(isFeatureEnabled).not.toHaveBeenCalled();
  });
});

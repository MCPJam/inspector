import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mocks = vi.hoisted(() => ({
  isFeatureEnabled: vi.fn(),
  flagAccountEmail: vi.fn(),
  validateGuestToken: vi.fn(),
  verifyAuthKitToken: vi.fn(),
}));

vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function () {
    return {
      isFeatureEnabled: mocks.isFeatureEnabled,
      capture: vi.fn(),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));
vi.mock("../flag-account.js", () => ({
  flagAccountEmail: mocks.flagAccountEmail,
}));
vi.mock("../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: mocks.validateGuestToken,
}));
vi.mock("../../services/authkit-jwt.js", () => ({
  verifyAuthKitToken: mocks.verifyAuthKitToken,
}));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  HOSTED_MODE: false,
}));

import {
  NEW_CHECKS_ANSWER_TTL_MS,
  resetConformanceNewChecksRolloutForTests,
  resolveConformanceNewChecks,
} from "../conformance-new-checks-rollout.js";

const FLAG = "conformance-new-checks";
import { shutdownAnalytics } from "../analytics.js";

const MEMBER = "user_01H00000000000000000000000";

beforeEach(() => {
  resetConformanceNewChecksRolloutForTests();
  vi.clearAllMocks();
  delete process.env.DO_NOT_TRACK;
  delete process.env.MCPJAM_FEATURE_FLAGS_FILE;
  delete process.env.MCPJAM_FEATURE_FLAGS;
  mocks.validateGuestToken.mockResolvedValue({ valid: false });
  mocks.verifyAuthKitToken.mockResolvedValue({ sub: MEMBER, sid: "sess_1" });
  mocks.flagAccountEmail.mockResolvedValue("member@example.test");
});

afterEach(async () => {
  vi.useRealTimers();
  await shutdownAnalytics();
});

describe("resolveConformanceNewChecks", () => {
  it("is on when PostHog says yes for the verified member, with the flags route's properties", async () => {
    mocks.isFeatureEnabled.mockResolvedValue(true);

    await expect(resolveConformanceNewChecks("Bearer token-1")).resolves.toBe(
      true,
    );
    expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
      FLAG,
      MEMBER,
      {
        sendFeatureFlagEvents: false,
        personProperties: {
          deployment: "self_hosted",
          email: "member@example.test",
        },
      },
    );
  });

  it("keeps a yes for a minute without asking again", async () => {
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await resolveConformanceNewChecks("token-1");
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(true);
    expect(mocks.isFeatureEnabled).toHaveBeenCalledTimes(1);
    expect(mocks.flagAccountEmail).toHaveBeenCalledTimes(1);
  });

  it("keeps a no for a minute without asking again, then asks", async () => {
    vi.useFakeTimers();
    mocks.isFeatureEnabled.mockResolvedValue(false);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    expect(mocks.isFeatureEnabled).toHaveBeenCalledTimes(1);
    expect(mocks.flagAccountEmail).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(NEW_CHECKS_ANSWER_TTL_MS);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(true);
    expect(mocks.isFeatureEnabled).toHaveBeenCalledTimes(2);
  });

  it("is off when evaluation fails, and does not keep the failure", async () => {
    mocks.isFeatureEnabled.mockRejectedValueOnce(new Error("posthog down"));
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    // PostHog answered nothing for the flag: no decision to keep either.
    mocks.isFeatureEnabled.mockResolvedValueOnce(undefined);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(true);
    expect(mocks.isFeatureEnabled).toHaveBeenCalledTimes(3);
  });

  it("is off when the bearer does not verify or is missing", async () => {
    mocks.verifyAuthKitToken.mockRejectedValue(new Error("bad token"));
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    await expect(resolveConformanceNewChecks(undefined)).resolves.toBe(false);
    await expect(resolveConformanceNewChecks("Bearer ")).resolves.toBe(false);
    expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
  });

  it("is off under DO_NOT_TRACK without asking PostHog", async () => {
    process.env.DO_NOT_TRACK = "1";
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(false);
    expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
  });

  it("reads a flag file's answer for every identity", async () => {
    const dir = mkdtempSync(join(tmpdir(), "new-checks-flags-"));
    const path = join(dir, "flags.json");
    writeFileSync(path, JSON.stringify({ [FLAG]: true }));
    process.env.MCPJAM_FEATURE_FLAGS_FILE = path;
    try {
      await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(true);
      expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
    } finally {
      delete process.env.MCPJAM_FEATURE_FLAGS_FILE;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads MCPJAM_FEATURE_FLAGS for every visitor, signed in or not", async () => {
    process.env.MCPJAM_FEATURE_FLAGS = JSON.stringify({ [FLAG]: true });
    try {
      await expect(resolveConformanceNewChecks(undefined)).resolves.toBe(true);
      await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(true);
      expect(mocks.verifyAuthKitToken).not.toHaveBeenCalled();
      expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
    } finally {
      delete process.env.MCPJAM_FEATURE_FLAGS;
    }
  });

  it("is off when the inline answers leave the flag out or name a variant", async () => {
    try {
      for (const answers of [{}, { [FLAG]: false }, { [FLAG]: "variant" }]) {
        process.env.MCPJAM_FEATURE_FLAGS = JSON.stringify(answers);
        await expect(resolveConformanceNewChecks("token-1")).resolves.toBe(
          false,
        );
      }
      expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
    } finally {
      delete process.env.MCPJAM_FEATURE_FLAGS;
    }
  });

  it("evaluates a guest by its guest id, without an account lookup", async () => {
    mocks.validateGuestToken.mockResolvedValue({
      valid: true,
      guestId: "0192a3f1-8c5e-7b3d-8f21-6a4c9e0d1b2f",
    });
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(resolveConformanceNewChecks("guest-token")).resolves.toBe(true);
    expect(mocks.flagAccountEmail).not.toHaveBeenCalled();
    expect(mocks.isFeatureEnabled.mock.calls[0]?.[1]).toBe(
      "0192a3f1-8c5e-7b3d-8f21-6a4c9e0d1b2f",
    );
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isFeatureEnabled: vi.fn(),
  flagAccountEmail: vi.fn(),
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
vi.mock("../flag-account", () => ({
  flagAccountEmail: mocks.flagAccountEmail,
}));
vi.mock("../../config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config")>()),
  HOSTED_MODE: true,
}));

import {
  clientPageSwarmsEnabled,
  sharedInterfaceEnabled,
} from "../shared-client-rollout";
import { shutdownAnalytics } from "../analytics";

const MEMBER = "user_01H00000000000000000000000";
// The callers pass a bearer they already verified; the subject is all that's read.
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const BEARER = `Bearer ${encode({ alg: "none" })}.${encode({ sub: MEMBER })}.signature`;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.DO_NOT_TRACK;
  delete process.env.MCPJAM_FEATURE_FLAGS_FILE;
  mocks.flagAccountEmail.mockResolvedValue("staff@mcpjam.com");
});

afterEach(async () => {
  await shutdownAnalytics();
});

describe("client-page-swarms", () => {
  it("is asked for the launcher with their account's email, which its internal-only condition targets", async () => {
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(clientPageSwarmsEnabled(BEARER)).resolves.toBe(true);
    expect(mocks.flagAccountEmail).toHaveBeenCalledWith(
      BEARER.slice("Bearer ".length),
      MEMBER,
    );
    expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
      "client-page-swarms",
      MEMBER,
      {
        sendFeatureFlagEvents: false,
        personProperties: { deployment: "hosted", email: "staff@mcpjam.com" },
      },
    );
  });

  it("is off when PostHog has no answer or fails, and for a bearer with no subject", async () => {
    mocks.isFeatureEnabled
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("posthog down"));
    await expect(clientPageSwarmsEnabled(BEARER)).resolves.toBe(false);
    await expect(clientPageSwarmsEnabled(BEARER)).resolves.toBe(false);
    await expect(clientPageSwarmsEnabled("Bearer not-a-token")).resolves.toBe(
      false,
    );
    expect(mocks.isFeatureEnabled).toHaveBeenCalledTimes(2);
  });

  it("leaves the shared interface's read as it was, without an account lookup", async () => {
    mocks.isFeatureEnabled.mockResolvedValue(true);
    await expect(sharedInterfaceEnabled(BEARER)).resolves.toBe(true);
    expect(mocks.flagAccountEmail).not.toHaveBeenCalled();
    expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
      "shared-client-interface",
      MEMBER,
      {
        sendFeatureFlagEvents: false,
        personProperties: { deployment: "hosted" },
      },
    );
  });
});

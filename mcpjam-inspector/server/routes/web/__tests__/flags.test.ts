import { enableMockTelemetry } from "../../../test/support/mock-telemetry.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const mocks = vi.hoisted(() => ({
  getAllFlags: vi.fn(),
  flagAccountEmail: vi.fn(),
  constructPostHog: vi.fn(),
  validateGuestToken: vi.fn(),
  verifyAuthKitToken: vi.fn(),
  localHarnessAccountEnabled: vi.fn(async (..._args: unknown[]) => false),
}));

vi.mock("../../../utils/flag-account.js", () => ({ flagAccountEmail: mocks.flagAccountEmail }));

// The account check is its own module's concern (readiness.test.ts); here it
// only matters what the route does with its answer, or its failure.
vi.mock("../../../utils/harness/local/readiness.js", () => ({
  localHarnessAccountEnabled: mocks.localHarnessAccountEnabled,
}));

vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function () {
    mocks.constructPostHog();
    return {
      getAllFlags: mocks.getAllFlags,
      capture: vi.fn(),
      shutdown: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: mocks.validateGuestToken,
}));

vi.mock("../../../services/authkit-jwt.js", () => ({
  verifyAuthKitToken: mocks.verifyAuthKitToken,
}));

vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  HOSTED_MODE: false,
}));

import clientFlags from "../flags.js";
import { shutdownAnalytics } from "../../../utils/analytics.js";
import { CLIENT_FEATURE_FLAG_KEYS } from "../../../../shared/client-feature-flags.js";
import {
  LOCAL_HARNESS_IDS,
  localHarnessRolloutFlag,
} from "../../../../shared/harness-descriptors.js";

enableMockTelemetry();

// posthog-js generates a v7 UUID for a visitor it has not identified.
const ANONYMOUS_ID = "0192a3f1-8c5e-7b3d-8f21-6a4c9e0d1b2f";
// Each local harness's flag, as answered to anyone the server has not
// verified as a member who may run it here.
// Every local runtime's rollout flag, each answered here rather than by PostHog.
const LOCAL_HARNESS_FLAGS_OFF = Object.fromEntries(
  LOCAL_HARNESS_IDS.map((id) => [localHarnessRolloutFlag(id), false]),
);

function createApp() {
  const app = new Hono();
  app.route("/api/web/flags", clientFlags);
  return app;
}

async function getFlags(query = "", headers: Record<string, string> = {}) {
  const response = await createApp().request(`/api/web/flags${query}`, {
    headers,
  });
  return { response, body: (await response.json()) as { flags: unknown } };
}

describe("GET /api/web/flags", () => {
  beforeEach(() => {
    mocks.getAllFlags.mockReset().mockResolvedValue({});
    mocks.flagAccountEmail.mockReset().mockResolvedValue(undefined);
    mocks.constructPostHog.mockReset();
    mocks.validateGuestToken
      .mockReset()
      .mockResolvedValue({ valid: false, reason: "invalid" });
    mocks.verifyAuthKitToken
      .mockReset()
      .mockRejectedValue(new Error("not verified"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await shutdownAnalytics();
  });

  it("returns only allowlisted keys with flag-shaped values", async () => {
    mocks.getAllFlags.mockResolvedValueOnce({
      "sandbox-images-enabled": true,
      "guest-credit-wall-copy": "treatment",
      "learn-more-enabled": false,
      "unlisted-flag": true,
      "registry-enabled": { nested: true },
      "evals-preview": true,
    });

    const { response, body } = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);

    expect(response.status).toBe(200);
    expect(body).toEqual({
      flags: {
        ...LOCAL_HARNESS_FLAGS_OFF,
        "sandbox-images-enabled": true,
        "guest-credit-wall-copy": "treatment",
        "learn-more-enabled": false,
      },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toContain("Authorization");
  });

  it("keeps Jamroom's preview override out of the actor-wide bootstrap", async () => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS_FILE", "");
    vi.stubEnv(
      "MCPJAM_FEATURE_FLAGS",
      JSON.stringify({ "evals-preview": true, "evaluation-reports": true }),
    );
    const { body } = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);
    expect(body.flags).toEqual({
      ...LOCAL_HARNESS_FLAGS_OFF,
      "evaluation-reports": true,
    });
    expect(mocks.getAllFlags).not.toHaveBeenCalled();
  });

  it("returns the mock servers flag the Servers card's marker reads", async () => {
    mocks.getAllFlags.mockResolvedValueOnce({ "mock-servers-enabled": true });

    const { body } = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);

    expect(body).toEqual({
      flags: { ...LOCAL_HARNESS_FLAGS_OFF, "mock-servers-enabled": true },
    });
    expect(mocks.getAllFlags.mock.calls[0][1].flagKeys).toContain("mock-servers-enabled");
  });

  it("answers each local harness flag server-side, never from PostHog alone", async () => {
    // Without a verified member this machine runs no runtime locally,
    // whatever PostHog evaluates for the distinct id.
    mocks.getAllFlags.mockResolvedValueOnce(
      Object.fromEntries(LOCAL_HARNESS_IDS.map((id) => [localHarnessRolloutFlag(id), true])),
    );

    const { body } = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);

    expect(body).toEqual({ flags: LOCAL_HARNESS_FLAGS_OFF });
  });

  it("evaluates exactly the allowlist, whatever the request names", async () => {
    await getFlags(
      `?distinct_id=${ANONYMOUS_ID}&flag_keys=unlisted-flag&key=unlisted-flag`,
    );

    expect(mocks.getAllFlags).toHaveBeenCalledTimes(1);
    const [distinctId, options] = mocks.getAllFlags.mock.calls[0];
    expect(distinctId).toBe(ANONYMOUS_ID);
    expect(options.flagKeys).toEqual(
      CLIENT_FEATURE_FLAG_KEYS.filter((key) => key !== "evals-preview"),
    );
    expect(options.flagKeys).not.toContain("unlisted-flag");
    expect(options).not.toHaveProperty("sendFeatureFlagEvents", true);
  });

  it("sends the person properties the server knows, and a known platform", async () => {
    await getFlags(`?distinct_id=${ANONYMOUS_ID}&platform=mac`);
    await getFlags(`?distinct_id=${ANONYMOUS_ID}&platform=unexpected`);

    expect(mocks.getAllFlags.mock.calls[0][1].personProperties).toEqual({
      deployment: "self_hosted",
      platform: "mac",
    });
    expect(mocks.getAllFlags.mock.calls[1][1].personProperties).toEqual({
      deployment: "self_hosted",
    });
  });

  it("evaluates the verified guest, not a distinct_id the request names", async () => {
    mocks.validateGuestToken.mockResolvedValueOnce({
      valid: true,
      guestId: "a1234567-1234-4234-8234-123456789abc",
    });

    await getFlags("?distinct_id=user_someone_else", {
      Authorization: "Bearer guest-token",
    });

    expect(mocks.validateGuestToken).toHaveBeenCalledWith("guest-token");
    expect(mocks.getAllFlags.mock.calls[0][0]).toBe("a1234567-1234-4234-8234-123456789abc");
    expect(mocks.getAllFlags.mock.calls[0][1].personProperties).not.toHaveProperty("email");
    expect(mocks.flagAccountEmail).not.toHaveBeenCalled();
  });

  it("evaluates the verified signed-in user", async () => {
    mocks.verifyAuthKitToken.mockResolvedValueOnce({ sub: "user_01H00000000000000000000000" });

    await getFlags("?distinct_id=user_someone_else", {
      Authorization: "Bearer access-token",
    });

    expect(mocks.verifyAuthKitToken).toHaveBeenCalledWith("access-token");
    expect(mocks.getAllFlags.mock.calls[0][0]).toBe("user_01H00000000000000000000000");
  });


  it("targets authenticated account email while ignoring caller email", async () => {
    mocks.verifyAuthKitToken.mockResolvedValueOnce({ sub: "user_01H00000000000000000000000" });
    mocks.flagAccountEmail.mockResolvedValueOnce("account@example.test");
    await getFlags("?email=caller@example.test", { Authorization: "Bearer access-token" });
    expect(mocks.flagAccountEmail).toHaveBeenCalledWith("access-token", "user_01H00000000000000000000000");
    expect(mocks.getAllFlags.mock.calls[0][1].personProperties.email).toBe("account@example.test");
    await getFlags(`?distinct_id=${ANONYMOUS_ID}&email=caller@example.test`);
    expect(mocks.getAllFlags.mock.calls[1][1].personProperties).not.toHaveProperty("email");
  });

  it("answers a failed local account check as that flag off, not a failed response", async () => {
    // With a published runtime pack the local check is reached for a member;
    // a backend hiccup there must not take every other flag down with it.
    mocks.verifyAuthKitToken.mockResolvedValueOnce({ sub: "user_01H00000000000000000000000" });
    mocks.getAllFlags.mockResolvedValueOnce({ "some-other-flag": true });
    mocks.localHarnessAccountEnabled.mockRejectedValue(new Error("backend down"));

    const { response, body } = await getFlags("", {
      Authorization: "Bearer access-token",
    });

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ flags: LOCAL_HARNESS_FLAGS_OFF });
    mocks.localHarnessAccountEnabled.mockReset().mockResolvedValue(false);
  });

  it("answers an unverified bearer with no values", async () => {
    const { response, body } = await getFlags("?distinct_id=user_1", {
      Authorization: "Bearer unverified-token",
    });

    expect(response.status).toBe(200);
    expect(body).toEqual({ flags: LOCAL_HARNESS_FLAGS_OFF });
    expect(mocks.getAllFlags).not.toHaveBeenCalled();
  });

  it.each([
    ["no identity", ""],
    ["an oversized id", `?distinct_id=${"x".repeat(201)}`],
    ["an id with spaces", "?distinct_id=two%20words"],
    ["a signed-in user's id without a bearer", "?distinct_id=user_01HZX5J8K2"],
    [
      "a guest id without a bearer",
      "?distinct_id=5b0e3c6d-2f1a-4e8b-9c7d-1a2b3c4d5e6f",
    ],
  ])("answers %s with no values", async (_name, query) => {
    const { response, body } = await getFlags(query);

    expect(response.status).toBe(200);
    expect(body).toEqual({ flags: LOCAL_HARNESS_FLAGS_OFF });
    expect(mocks.getAllFlags).not.toHaveBeenCalled();
  });

  it("answers with defaults when PostHog is unavailable", async () => {
    mocks.getAllFlags.mockRejectedValueOnce(new Error("unavailable"));
    const failed = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);
    expect(failed.response.status).toBe(200);
    expect(failed.body).toEqual({ flags: LOCAL_HARNESS_FLAGS_OFF });

    await shutdownAnalytics();
    mocks.constructPostHog.mockImplementationOnce(() => {
      throw new Error("not configured");
    });
    const unconfigured = await getFlags(`?distinct_id=${ANONYMOUS_ID}`);
    expect(unconfigured.response.status).toBe(200);
    expect(unconfigured.body).toEqual({ flags: LOCAL_HARNESS_FLAGS_OFF });
  });
});

/**
 * A v1 eval run outlives its request, so with `MCPJAM_TOKEN_EXCHANGE` on it
 * runs on a background grant that renews, rather than the request's token,
 * and ends the grant when it settles.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const {
  validateGuestTokenMock,
  prepareEvalRunMock,
  createAuthorizedManagerMock,
  loadSuiteHostConfigMock,
  convexQueryMock,
  convexMutationMock,
  grantMock,
} = vi.hoisted(() => ({
  grantMock: vi.fn(),
  validateGuestTokenMock: vi.fn(),
  prepareEvalRunMock: vi.fn(),
  createAuthorizedManagerMock: vi.fn(),
  loadSuiteHostConfigMock: vi.fn(),
  convexQueryMock: vi.fn(),
  convexMutationMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

vi.mock("../../shared/evals.js", async () => {
  const actual = await vi.importActual<typeof import("../../shared/evals.js")>(
    "../../shared/evals.js",
  );
  return { ...actual, prepareEvalRun: prepareEvalRunMock };
});

vi.mock("../../web/auth.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../web/auth.js")>(
      "../../web/auth.js",
    );
  return { ...actual, createAuthorizedManager: createAuthorizedManagerMock };
});

vi.mock("../../../services/evals/compat-runtime.js", () => ({
  loadSuiteHostConfig: loadSuiteHostConfigMock,
}));

vi.mock("../../../utils/v1-convex-token.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/v1-convex-token.js")
  >()),
  getBackgroundGrantForRequest: grantMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: convexMutationMock,
      action: vi.fn(),
    };
  }),
}));

import v1Routes from "../index.js";
import { bindGrant, type GrantBearer } from "../../../services/run-tokens.js";

const PROJECT_ID = "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx";
const SUITE_ID = "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx";

/** A host that pins one of everything the connection can carry. */
const PINNED_HOST = {
  computer: { kind: "personal" },
  clientCapabilities: { roots: {}, sampling: {} },
  connectionDefaults: { requestTimeout: 12_000 },
  mcpProfile: {
    profileVersion: 1,
    mcpProtocolVersion: "2026-07-28",
    initialize: {
      clientInfo: { name: "Claude Code", version: "2.0.0" },
      supportedProtocolVersions: ["2026-07-28"],
    },
    paginationTraversal: "firstPageOnly",
    mrtrSupport: "none",
  },
  serverConnectionOverrides: {
    "srv-1": {
      mcpProtocolVersionOverride: "2025-11-25",
      requestTimeoutOverride: 4_000,
    },
  },
};

function request(body: Record<string, unknown>): Promise<Response> {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return Promise.resolve(
    app.request(`/api/v1/projects/${PROJECT_ID}/eval-runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok",
      },
      body: JSON.stringify(body),
    }),
  );
}

function managerOptions() {
  return createAuthorizedManagerMock.mock.calls[0] ?? [];
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.example.com";
  process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
  validateGuestTokenMock.mockResolvedValue({ valid: false });
  convexQueryMock.mockImplementation(async (fn: string) => {
    if (fn === "testSuites:getTestSuite") {
      return { _id: SUITE_ID, projectId: PROJECT_ID, name: "Smoke" };
    }
    return null;
  });
  loadSuiteHostConfigMock.mockResolvedValue(PINNED_HOST);
  createAuthorizedManagerMock.mockResolvedValue({
    manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
    oauthServerUrls: {},
    authenticatedUserId: null,
  });
  prepareEvalRunMock.mockResolvedValue({
    suiteId: SUITE_ID,
    runId: "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    caseUpsert: { committed: [], failed: [] },
    recorder: { finalize: vi.fn() },
    execute: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  delete process.env.CONVEX_URL;
  delete process.env.CONVEX_HTTP_URL;
});

function fakeGrant() {
  const grant: GrantBearer = {
    grantId: "grant_1",
    current: () => "grant-token",
    last: () => "grant-token",
    onRenew: () => {},
    refusal: () => null,
    release: vi.fn(async () => {}),
  };
  return bindGrant(grant, grant);
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("v1 eval run on a background grant", () => {
  it("connects, prepares and runs on the grant, asks for an eval_run grant, and ends it when the run settles", async () => {
    const grant = fakeGrant();
    grantMock.mockResolvedValue(grant);
    const response = await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    expect(response.status).toBeLessThan(400);
    expect(grantMock).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, {
      kind: "eval_run",
    });
    const [callerContext, bearer] = managerOptions();
    expect(bearer).toBe(grant);
    expect(callerContext).toMatchObject({
      authMethod: undefined,
      workosUserId: undefined,
      mcpjamOrganizationId: undefined,
    });
    expect(prepareEvalRunMock.mock.calls[0][1].convexAuthToken).toBe(grant);
    await settle();
    expect(grant.release).toHaveBeenCalledOnce();
  });

  it("ends the grant of a launch that fails before it detaches", async () => {
    const grant = fakeGrant();
    grantMock.mockResolvedValue(grant);
    prepareEvalRunMock.mockRejectedValueOnce(new Error("prepare failed"));
    const response = await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(grant.release).toHaveBeenCalledOnce();
  });

  it("keeps the request's token when there is no grant", async () => {
    grantMock.mockResolvedValue(undefined);
    const response = await request({ suiteId: SUITE_ID, serverIds: ["srv-1"] });
    expect(response.status).toBeLessThan(400);
    expect(typeof managerOptions()[1]).toBe("string");
    expect(typeof prepareEvalRunMock.mock.calls[0][1].convexAuthToken).toBe(
      "string",
    );
  });
});

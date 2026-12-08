/**
 * A hosted run that uses a mock with sign-in, started by someone with no
 * sign-in to it, is refused with the backend's `MOCK_SIGN_IN_REQUIRED` whichever
 * side refuses first: the launch's own connect (an OAuth challenge at the
 * mock's hosted address) or the backend's `startTestSuiteRun`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { ErrorCode, WebRouteError } from "../../web/errors.js";

const {
  validateGuestTokenMock,
  prepareEvalRunMock,
  createAuthorizedManagerMock,
  loadSuiteHostConfigMock,
  convexQueryMock,
  convexMutationMock,
} = vi.hoisted(() => ({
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

const PROJECT_ID = "proj1xxxxxxxxxxxxxxxxxxxxxxxxxxx";
const SUITE_ID = "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx";

const MOCK_ID = "vx8mockxxxxxxxxxxxxxxxxxxxxxxxxx";
const HOSTED = `https://app.mcpjam.com/api/web/mock-mcp/${MOCK_ID}`;
const SIGN_IN =
  "Sign in to Acme Orders once so runs can use it. Each run signs in as the person who starts it.";

/** What the hosted authorize pass throws for a server with no stored sign-in. */
const oauthRequired = (serverId: string, serverUrl: string) =>
  new WebRouteError(
    401,
    ErrorCode.UNAUTHORIZED,
    '"Acme Orders" needs you to sign in. Sign in from the Servers page, then try again.',
    {
      oauthRequired: true,
      serverId,
      serverName: "Acme Orders",
      serverUrl,
      serverRefusalReason: "needs_sign_in",
    },
  );

async function startRun(serverId: string) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  const response = await app.request(
    `/api/v1/projects/${PROJECT_ID}/eval-runs`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok",
      },
      body: JSON.stringify({ suiteId: SUITE_ID, serverIds: [serverId] }),
    },
  );
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.example.com";
  process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
  validateGuestTokenMock.mockResolvedValue({ valid: false });
  convexQueryMock.mockImplementation(async (fn: string) =>
    fn === "testSuites:getTestSuite"
      ? { _id: SUITE_ID, projectId: PROJECT_ID, name: "Smoke" }
      : null,
  );
  loadSuiteHostConfigMock.mockResolvedValue({});
  createAuthorizedManagerMock.mockResolvedValue({
    manager: { disconnectAllServers: vi.fn().mockResolvedValue(undefined) },
    oauthServerUrls: {},
    authenticatedUserId: null,
  });
});

afterEach(() => {
  delete process.env.CONVEX_URL;
  delete process.env.CONVEX_HTTP_URL;
});

describe("v1 eval run on a mock with sign-in", () => {
  it("answers the launch's connect refusal as MOCK_SIGN_IN_REQUIRED", async () => {
    createAuthorizedManagerMock.mockRejectedValue(
      oauthRequired(MOCK_ID, HOSTED),
    );
    const { status, body } = await startRun(MOCK_ID);
    expect(status).toBe(400);
    expect(body).toEqual({
      code: "VALIDATION_ERROR",
      message: SIGN_IN,
      details: {
        code: "MOCK_SIGN_IN_REQUIRED",
        mockId: MOCK_ID,
        mockName: "Acme Orders",
      },
    });
    expect(prepareEvalRunMock).not.toHaveBeenCalled();
  });

  it("answers the backend's own refusal the same way, details kept", async () => {
    prepareEvalRunMock.mockRejectedValue(
      new ConvexError({
        code: "MOCK_SIGN_IN_REQUIRED",
        message: SIGN_IN,
        details: { mockId: MOCK_ID, mockName: "Acme Orders" },
      }),
    );
    const { status, body } = await startRun(MOCK_ID);
    expect(status).toBe(400);
    expect(body).toEqual({
      code: "VALIDATION_ERROR",
      message: SIGN_IN,
      details: {
        code: "MOCK_SIGN_IN_REQUIRED",
        mockId: MOCK_ID,
        mockName: "Acme Orders",
      },
    });
  });

  it("keeps OAUTH_REQUIRED for a server that is not a mock", async () => {
    createAuthorizedManagerMock.mockRejectedValue(
      oauthRequired("srv-1", "https://mcp.acme.example/mcp"),
    );
    const { status, body } = await startRun("srv-1");
    expect(status).toBe(401);
    expect(body.code).toBe("OAUTH_REQUIRED");
    expect(body.details).toMatchObject({
      oauthRequired: true,
      serverUrl: "https://mcp.acme.example/mcp",
    });
  });
});

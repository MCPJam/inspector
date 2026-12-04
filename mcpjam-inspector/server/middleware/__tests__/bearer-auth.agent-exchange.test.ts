/**
 * The agent-registration branch with `MCPJAM_TOKEN_EXCHANGE`: the backend
 * resolves the approver from the agent token and issues the token routes
 * send instead of acting-as. Off, the caller is resolved here as before
 * (`bearer-auth.agent.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const {
  classifyAuthKitBearerMock,
  exchangeAgentTokenMock,
  resolveUserMock,
  resolveOrganizationMock,
  loggerMock,
} = vi.hoisted(() => ({
  classifyAuthKitBearerMock: vi.fn(),
  exchangeAgentTokenMock: vi.fn(),
  resolveUserMock: vi.fn(),
  resolveOrganizationMock: vi.fn(),
  loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../services/authkit-jwt.js", () => ({
  classifyAuthKitBearer: classifyAuthKitBearerMock,
}));
vi.mock("../../services/token-exchange-subjects.js", () => ({
  exchangeAgentToken: exchangeAgentTokenMock,
}));
vi.mock("../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: vi.fn(async () => ({ valid: false })),
}));
vi.mock("../../services/identity.js", () => ({
  resolveUserByExternalId: resolveUserMock,
}));
vi.mock("../../services/slack-backend.js", () => ({
  resolveOrganizationByWorkosId: resolveOrganizationMock,
}));
vi.mock("../../utils/logger.js", () => ({ logger: loggerMock }));

import {
  bearerAuthMiddleware,
  resetWorkOSRateLimitForTests,
} from "../bearer-auth.js";
import { getRequestLocal } from "../request-local.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { ServiceCredentialUnavailableError } from "../../services/service-credential.js";

const AGENT_TOKEN = "eyJ.agent.token";
const REGISTRATION = "agent_reg_01TEST";
const APPROVER = "user_01APPROVER";

function exchanged() {
  return {
    kind: "exchanged" as const,
    value: {
      token: "exchanged-agent-jwt",
      expiresAt: Date.now() + 300_000,
      userId: "mcpjam_user_1",
      externalId: APPROVER,
      organizationId: "mcpjam_org_1",
    },
  };
}

function request() {
  const app = new Hono();
  app.use("*", bearerAuthMiddleware);
  app.get("/test", async (c) =>
    c.json({
      authMethod: c.get("authMethod") ?? null,
      workosUserId: c.get("workosUserId") ?? null,
      workosAgentRegistrationId: c.get("workosAgentRegistrationId") ?? null,
      mcpjamUserId: c.get("mcpjamUserId") ?? null,
      mcpjamOrganizationId: c.get("mcpjamOrganizationId") ?? null,
      exchanged: getRequestLocal(c, "exchangedConvexBearer")?.token ?? null,
      convexBearer: await getConvexBearerForRequest(c),
    }),
  );
  return app.request("/test", {
    headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWorkOSRateLimitForTests();
  vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "on");
  classifyAuthKitBearerMock.mockResolvedValue({
    kind: "verified",
    sub: REGISTRATION,
    orgId: "org_01WORKOS",
    agent: { registrationId: REGISTRATION, userId: APPROVER },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("bearerAuthMiddleware: agent tokens through the token exchange", () => {
  it("takes the approver from the backend and sends its token instead of acting-as", async () => {
    exchangeAgentTokenMock.mockResolvedValue(exchanged());
    const res = await request();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      authMethod: "workos_agent",
      workosUserId: APPROVER,
      workosAgentRegistrationId: REGISTRATION,
      mcpjamUserId: "mcpjam_user_1",
      mcpjamOrganizationId: "mcpjam_org_1",
      exchanged: "exchanged-agent-jwt",
      convexBearer: "exchanged-agent-jwt",
    });
    expect(exchangeAgentTokenMock).toHaveBeenCalledWith(AGENT_TOKEN, "rest");
    // The backend resolves the user and organization now.
    expect(resolveUserMock).not.toHaveBeenCalled();
    expect(resolveOrganizationMock).not.toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(
      "WorkOS agent request",
      expect.objectContaining({ token_exchange: true }),
    );
  });

  it("off, resolves the caller here and exchanges nothing", async () => {
    vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "off");
    resolveUserMock.mockResolvedValue({ _id: "mcpjam_user_1" });
    resolveOrganizationMock.mockResolvedValue({
      organizationId: "mcpjam_org_1",
      name: "Acme",
    });
    const app = new Hono();
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) =>
      c.json({
        authMethod: c.get("authMethod") ?? null,
        mcpjamOrganizationId: c.get("mcpjamOrganizationId") ?? null,
        exchanged: getRequestLocal(c, "exchangedConvexBearer") ?? null,
      }),
    );
    const res = await app.request("/test", {
      headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
    });

    await expect(res.json()).resolves.toEqual({
      authMethod: "workos_agent",
      mcpjamOrganizationId: "mcpjam_org_1",
      exchanged: null,
    });
    expect(exchangeAgentTokenMock).not.toHaveBeenCalled();
  });

  it("falls back to resolving the caller here when the backend predates agent exchange", async () => {
    exchangeAgentTokenMock.mockResolvedValue({ kind: "unsupported" });
    resolveUserMock.mockResolvedValue({ _id: "mcpjam_user_1" });
    resolveOrganizationMock.mockResolvedValue({
      organizationId: "mcpjam_org_1",
      name: "Acme",
    });
    const app = new Hono();
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) =>
      c.json({
        mcpjamUserId: c.get("mcpjamUserId") ?? null,
        exchanged: getRequestLocal(c, "exchangedConvexBearer") ?? null,
      }),
    );
    const res = await app.request("/test", {
      headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
    });
    await expect(res.json()).resolves.toEqual({
      mcpjamUserId: "mcpjam_user_1",
      exchanged: null,
    });
    expect(resolveUserMock).toHaveBeenCalledWith(APPROVER);
  });

  it.each([
    ["agent_not_approved", "AGENT_NOT_CLAIMED"],
    ["agent_org_missing", "AGENT_ORG_MISSING"],
    ["org_unknown", "AGENT_ORG_UNLINKED"],
    ["user_unknown", "AGENT_USER_UNKNOWN"],
  ])(
    "answers the backend's %s as this server's own %s refusal",
    async (backendReason, reason) => {
      exchangeAgentTokenMock.mockResolvedValue({
        kind: "refused",
        status: 401,
        reason: backendReason,
      });
      const res = await request();
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toMatchObject({
        code: "UNAUTHORIZED",
        details: { reason },
      });
    },
  );

  it("answers 403 with the backend's message for an approver who may not act", async () => {
    exchangeAgentTokenMock.mockResolvedValue({
      kind: "refused",
      status: 403,
      reason: "not_member",
      message: "This user is not a member of the organization.",
    });
    const res = await request();
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      code: "FORBIDDEN",
      message: "This user is not a member of the organization.",
    });
  });

  it("answers 401 when the backend finds the agent token itself unusable", async () => {
    exchangeAgentTokenMock.mockResolvedValue({
      kind: "refused",
      status: 401,
      reason: "agent_token_invalid",
    });
    const res = await request();
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      code: "UNAUTHORIZED",
      message: "Invalid or expired session token",
    });
  });

  it("answers 500 when AuthKit or the exchange can't be reached, and reports it", async () => {
    exchangeAgentTokenMock.mockResolvedValueOnce({
      kind: "refused",
      status: 401,
      reason: "authkit_unavailable",
    });
    expect((await request()).status).toBe(500);
    exchangeAgentTokenMock.mockRejectedValueOnce(new Error("socket hang up"));
    expect((await request()).status).toBe(500);
    expect(loggerMock.error).toHaveBeenCalledTimes(2);
  });

  it("answers hosted-only on a server without the service credential", async () => {
    exchangeAgentTokenMock.mockRejectedValue(
      new ServiceCredentialUnavailableError("Using an agent"),
    );
    const res = await request();
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      details: { reason: "FEATURE_REQUIRES_HOSTED" },
    });
  });
});

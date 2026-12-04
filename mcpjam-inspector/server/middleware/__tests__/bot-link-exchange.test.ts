/**
 * Slack (`slk_`) and Discord (`dsc_`) requests with `MCPJAM_TOKEN_EXCHANGE`:
 * after this server checks the credential and finds the chat user's link, the
 * backend gets the credential and the named user and issues the linked
 * user's token, which routes send instead of acting-as. Off, nothing changes
 * (`slack-service-auth.test.ts`, `surface-service-auth.test.ts`).
 */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  exchangeBotLinkMock,
  resolveSlackActingUser,
  resolveSurfaceActingUser,
  loggerMock,
} = vi.hoisted(() => ({
  exchangeBotLinkMock: vi.fn(),
  resolveSlackActingUser: vi.fn(),
  resolveSurfaceActingUser: vi.fn(),
  loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../services/token-exchange-subjects.js", () => ({
  exchangeBotLink: exchangeBotLinkMock,
}));
vi.mock("../../services/slack-backend.js", () => ({
  resolveSlackActingUser,
  resolveSurfaceActingUser,
  SlackBackendUnavailable: class SlackBackendUnavailable extends Error {},
}));
vi.mock("../../utils/logger.js", () => ({ logger: loggerMock }));

import { bearerAuthMiddleware } from "../bearer-auth.js";
import { getRequestLocal } from "../request-local.js";
import { resetSlackRateLimitForTests } from "../slack-service-auth.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";

const SLACK_TOKEN = "slk_test_token_value_0123456789abcdef";
const DISCORD_TOKEN = "dsc_test_token_value_0123456789abcdef";
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const LINK = {
  userId: "user_1",
  workosUserId: "workos|alice",
  organizationId: "org_1",
  defaultProjectId: null,
};

const BOTS = {
  slack: {
    token: SLACK_TOKEN,
    headers: { "x-mcpjam-slack-team-id": "T1", "x-mcpjam-slack-user-id": "U1" },
    botUser: { tenant: "T1", user: "U1" },
    resolve: resolveSlackActingUser,
  },
  discord: {
    token: DISCORD_TOKEN,
    headers: {
      "x-mcpjam-surface-tenant-id": "G1",
      "x-mcpjam-surface-actor-id": "U1",
    },
    botUser: { tenant: "G1", user: "U1" },
    resolve: resolveSurfaceActingUser,
  },
} as const;

function request(bot: keyof typeof BOTS) {
  const app = new Hono();
  app.use("*", bearerAuthMiddleware);
  app.all("*", async (c) =>
    c.json({
      authMethod: c.get("authMethod"),
      workosUserId: c.get("workosUserId"),
      organizationId: c.get("mcpjamOrganizationId"),
      exchanged: getRequestLocal(c, "exchangedConvexBearer")?.token ?? null,
      convexBearer: getRequestLocal(c, "exchangedConvexBearer")
        ? await getConvexBearerForRequest(c)
        : null,
    }),
  );
  return app.request(
    new Request("http://localhost/api/v1/projects/p1/agent", {
      headers: {
        authorization: `Bearer ${BOTS[bot].token}`,
        ...BOTS[bot].headers,
      },
    }),
  );
}

function exchanged() {
  return {
    kind: "exchanged" as const,
    value: {
      token: "exchanged-bot-jwt",
      expiresAt: Date.now() + 600_000,
      userId: "user_1",
      externalId: "workos|alice",
      organizationId: "org_1",
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSlackRateLimitForTests();
  resolveSlackActingUser.mockResolvedValue(LINK);
  resolveSurfaceActingUser.mockResolvedValue(LINK);
  vi.stubEnv("MCPJAM_SLACK_SERVICE_TOKEN_HASH", sha256(SLACK_TOKEN));
  vi.stubEnv("MCPJAM_DISCORD_SERVICE_TOKEN_HASH", sha256(DISCORD_TOKEN));
  vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "on");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["slack", "discord"] as const)(
  "%s requests through the token exchange",
  (bot) => {
    const { token, botUser, resolve } = BOTS[bot];

    it("forwards the credential and the named chat user, and sends the backend's token", async () => {
      exchangeBotLinkMock.mockResolvedValue(exchanged());
      const res = await request(bot);

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        authMethod: `${bot}_service`,
        workosUserId: "workos|alice",
        organizationId: "org_1",
        exchanged: "exchanged-bot-jwt",
        convexBearer: "exchanged-bot-jwt",
      });
      expect(exchangeBotLinkMock).toHaveBeenCalledWith(token, botUser, {
        externalId: "workos|alice",
        organizationId: "org_1",
      });
      // The link is still looked up here first, on every request.
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it("off, exchanges nothing and keeps acting-as", async () => {
      vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "off");
      const res = await request(bot);
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        authMethod: `${bot}_service`,
        exchanged: null,
      });
      expect(exchangeBotLinkMock).not.toHaveBeenCalled();
    });

    it("keeps acting-as when the backend predates bot_link", async () => {
      exchangeBotLinkMock.mockResolvedValue({ kind: "unsupported" });
      const res = await request(bot);
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({ exchanged: null });
    });

    it("never asks the backend for a chat user this server finds unlinked", async () => {
      resolve.mockResolvedValue(null);
      expect((await request(bot)).status).toBe(401);
      expect(exchangeBotLinkMock).not.toHaveBeenCalled();
    });

    it.each(["bot_user_unlinked", "user_unknown"])(
      "answers the backend's %s as an unlinked account",
      async (reason) => {
        exchangeBotLinkMock.mockResolvedValue({
          kind: "refused",
          status: reason === "bot_user_unlinked" ? 403 : 401,
          reason,
        });
        const res = await request(bot);
        expect(res.status).toBe(401);
        const body = await res.json();
        expect(body.code).toBe("UNAUTHORIZED");
        expect(body.message).toMatch(/not linked to MCPJam/);
      },
    );

    it("answers 403 with the backend's message for a user who may not act", async () => {
      exchangeBotLinkMock.mockResolvedValue({
        kind: "refused",
        status: 403,
        reason: "not_member",
        message: "This user is not a member of the organization.",
      });
      const res = await request(bot);
      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toEqual({
        code: "FORBIDDEN",
        message: "This user is not a member of the organization.",
      });
    });

    it("answers 401 and warns when the backend refuses a credential this server accepted", async () => {
      exchangeBotLinkMock.mockResolvedValue({
        kind: "refused",
        status: 401,
        reason: "bot_credential_invalid",
      });
      const res = await request(bot);
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({
        code: "UNAUTHORIZED",
        message: "Invalid API key",
      });
      expect(loggerMock.warn).toHaveBeenCalledWith(
        "The backend refused a bot credential this server accepted",
        expect.objectContaining({ reason: "bot_credential_invalid" }),
      );
    });

    it("keeps acting-as, and warns, while the backend has no value to check this bot against", async () => {
      // A backend deployed before its bot credential is set (the Slack hash
      // is new) must not lock every chat user out once the switch is on.
      exchangeBotLinkMock.mockResolvedValue({
        kind: "refused",
        status: 401,
        reason: "bot_not_configured",
      });
      const res = await request(bot);
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        authMethod: `${bot}_service`,
        workosUserId: "workos|alice",
        exchanged: null,
      });
      expect(loggerMock.warn).toHaveBeenCalledWith(
        "The backend can't check this bot's credential yet; using acting-as",
        expect.objectContaining({ event: "auth.bot_link_unconfigured" }),
      );
    });

    it("answers 503, never 401, when the exchange fails", async () => {
      exchangeBotLinkMock.mockRejectedValue(new Error("socket hang up"));
      const res = await request(bot);
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({
        code: "SERVER_UNREACHABLE",
      });
    });
  },
);

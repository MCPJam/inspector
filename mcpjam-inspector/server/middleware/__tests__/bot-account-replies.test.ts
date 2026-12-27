/**
 * A bot asks people to connect their MCPJam account. That only helps someone
 * who isn't connected, so the server's reply has to say when that is the
 * reason, and not when MCPJam's own bot is set up wrong.
 */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bearerAuthMiddleware } from "../bearer-auth.js";

vi.mock("../../services/slack-backend.js", () => ({
  resolveSlackActingUser: async () => null,
  resolveSurfaceActingUser: async () => null,
  SlackBackendUnavailable: class extends Error {},
}));

const app = new Hono();
app.use("*", bearerAuthMiddleware);
app.all("*", (c) => c.json({ ok: true }));

const TURN = "/api/v1/projects/p1/agent";
const PERSON = {
  "x-mcpjam-surface-tenant-id": "team",
  "x-mcpjam-surface-actor-id": "person",
};

/** The parts of a reply that a bot can act on. The message is for people. */
async function reply(token: string, path: string, person = {}) {
  const response = await app.request(path, {
    headers: { authorization: `Bearer ${token}`, ...person },
  });
  const { code, details } = (await response.json()) as Record<string, unknown>;
  return { status: response.status, code, details };
}

async function checkReplies(token: string) {
  const notConnected = await reply(token, TURN, PERSON);
  expect(notConnected.status).toBe(401);
  const ourFaults = {
    "a token the server doesn't accept": await reply(`${token}x`, TURN, PERSON),
    "a page the bot may not use": await reply(token, "/api/v1/none", PERSON),
    "a request that names nobody": await reply(token, TURN),
  };
  for (const [fault, answer] of Object.entries(ourFaults))
    expect(answer, fault).not.toEqual(notConnected);
}

describe("a bot can tell that a person isn't connected", () => {
  const tokens = { SLACK: "slk_test", DISCORD: "dsc_test" };

  beforeAll(() => {
    for (const [bot, token] of Object.entries(tokens))
      vi.stubEnv(
        `MCPJAM_${bot}_SERVICE_TOKEN_HASH`,
        createHash("sha256").update(token).digest("hex"),
      );
  });
  afterAll(() => vi.unstubAllEnvs());

  it("on Slack", () => checkReplies(tokens.SLACK));

  // Expected failure until the fix lands (PP-447). Remove `.fails` with it.
  it.fails("on Discord", () => checkReplies(tokens.DISCORD));
});

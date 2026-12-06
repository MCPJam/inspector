import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context, type Next } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every gate on the local agent-session nonce mint gets a negative test. The
 * nonce opens a socket that starts coding agents running as the user, so the
 * stack is the local terminal mint's: verified sign-in, kill switches,
 * non-guest, member, server-verified consent, bounded project key.
 */
const scratch = mkdtempSync(join(tmpdir(), "mcpjam-agent-sessions-token-"));
vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => scratch };
});

const authState = vi.hoisted(() => ({
  verified: true,
  guest: false,
  member: true,
}));
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: (c: Context, next: Next) => {
    if (authState.guest) c.set("guestId", "guest-1");
    return next();
  },
}));
vi.mock("../../../middleware/require-verified-auth.js", () => ({
  requireVerifiedAuth: () => (c: Context, next: Next) =>
    authState.verified ? next() : c.json({ error: "unauthorized" }, 401),
}));
vi.mock("../../../utils/harness/local/acting-user.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/harness/local/acting-user.js")
  >("../../../utils/harness/local/acting-user.js");
  return {
    ...actual,
    resolveLocalHarnessActor: async () =>
      authState.member
        ? {
            ok: true,
            actor: {
              credential: "authkit",
              userId: "authkit:user_1",
              subject: "user_1",
            },
          }
        : {
            ok: false,
            reason: "unsupported-credential",
            status: 403,
            message: "requires a signed-in member",
          },
  };
});

const configState = vi.hoisted(() => ({ agents: true, computer: true }));
vi.mock("../../../config.js", async () => {
  const actual = await vi.importActual<typeof import("../../../config.js")>(
    "../../../config.js",
  );
  return {
    ...actual,
    get LOCAL_AGENT_SESSIONS_ENABLED() {
      return configState.agents;
    },
    get LOCAL_COMPUTER_ENABLED() {
      return configState.computer;
    },
  };
});

import agentSessions from "../agent-sessions.js";
import {
  LOCAL_CONSENT_HEADER,
  grantLocalComputerConsent,
} from "../../../utils/computers/local-consent.js";
import {
  consumeLocalNonce,
  resetLocalTerminalNoncesForTests,
} from "../../../utils/computers/local-terminal-auth.js";

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function mint(body: unknown, headers: Record<string, string> = {}) {
  const app = new Hono();
  app.route("/api/mcp/agent-sessions", agentSessions);
  return app.request("/api/mcp/agent-sessions/token", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function consentHeader(): Promise<Record<string, string>> {
  const { token } = await grantLocalComputerConsent();
  return { [LOCAL_CONSENT_HEADER]: token };
}

beforeEach(() => {
  authState.verified = true;
  authState.guest = false;
  authState.member = true;
  configState.agents = true;
  configState.computer = true;
  resetLocalTerminalNoncesForTests();
});

describe("POST /api/mcp/agent-sessions/token", () => {
  it("mints an agent-sessions nonce, and only that, for a consented member", async () => {
    const response = await mint({ projectId: "proj_1" }, await consentHeader());
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(json).sort()).toEqual(["expiresAtMs", "nonce"]);
    const nonce = String(json.nonce);
    // A terminal redemption spends it without honoring it.
    expect(consumeLocalNonce("terminal", nonce)).toBeNull();

    const again = await mint({ projectId: "proj_1" }, await consentHeader());
    const second = String(((await again.json()) as Record<string, unknown>).nonce);
    expect(consumeLocalNonce("agent-sessions", second)).toMatchObject({
      projectId: "proj_1",
    });
  });

  it("401s an unverified caller", async () => {
    authState.verified = false;
    expect((await mint({ projectId: "p" }, await consentHeader())).status).toBe(401);
  });

  it("404s when either kill switch is off", async () => {
    const headers = await consentHeader();
    configState.agents = false;
    expect((await mint({ projectId: "p" }, headers)).status).toBe(404);
    configState.agents = true;
    configState.computer = false;
    expect((await mint({ projectId: "p" }, headers)).status).toBe(404);
  });

  it("403s a guest and a non-member", async () => {
    const headers = await consentHeader();
    authState.guest = true;
    expect((await mint({ projectId: "p" }, headers)).status).toBe(403);
    authState.guest = false;
    authState.member = false;
    expect((await mint({ projectId: "p" }, headers)).status).toBe(403);
  });

  it("403s without server-verified consent", async () => {
    expect((await mint({ projectId: "p" })).status).toBe(403);
    expect(
      (await mint({ projectId: "p" }, { [LOCAL_CONSENT_HEADER]: "forged" }))
        .status,
    ).toBe(403);
  });

  it("400s a malformed body or an invalid project key", async () => {
    const headers = await consentHeader();
    expect((await mint("{not json", headers)).status).toBe(400);
    expect((await mint({ projectId: "../etc" }, headers)).status).toBe(400);
  });
});

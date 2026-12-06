/**
 * Local coding-agent sessions — the handshake nonce mint,
 * `POST /api/mcp/agent-sessions/token`.
 *
 * The WebSocket at `/api/web/agent-sessions` can start coding agents that run
 * commands on this machine as the user, so it is opened only with a
 * single-use, 60s, project-bound nonce minted here. This route copies the
 * local terminal mint's gates exactly:
 *
 *   session          — the app-level `/api/mcp` session-token middleware
 *   verified sign-in — `requireVerifiedAuth` (401)
 *   kill switches    — MCPJAM_LOCAL_AGENT_SESSIONS_ENABLED (default off) and
 *                      MCPJAM_LOCAL_COMPUTER_ENABLED (404)
 *   non-guest        — explicit guest check (403)
 *   member           — `requireLocalMember` (403)
 *   consent          — server-verified local computer consent (403)
 *   project key      — one bounded path segment (400)
 *
 * The response carries the nonce and its deadline and nothing else.
 */
import { Hono } from "hono";
import { z } from "zod";
import {
  LOCAL_AGENT_SESSIONS_ENABLED,
  LOCAL_COMPUTER_ENABLED,
} from "../../config.js";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { requireLocalMember } from "../../middleware/require-local-member.js";
import { requireVerifiedAuth } from "../../middleware/require-verified-auth.js";
import {
  LOCAL_CONSENT_HEADER,
  verifyAndFingerprintLocalConsent,
} from "../../utils/computers/local-consent.js";
import { issueLocalNonce } from "../../utils/computers/local-terminal-auth.js";
import { logger } from "../../utils/logger.js";

const TokenBodySchema = z.object({ projectId: z.string() });

/** The requested project key, or "" (refused below) for a malformed body. */
async function readProjectId(request: Request): Promise<string> {
  const text = await request.text();
  try {
    const parsed = TokenBodySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.projectId : "";
  } catch (error) {
    logger.debug("[agent-sessions] token request body is not JSON", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "";
  }
}

const agentSessions = new Hono();

agentSessions.use("/token", bearerAuthMiddleware, requireVerifiedAuth());
agentSessions.use("/token", async (c, next) => {
  if (!LOCAL_AGENT_SESSIONS_ENABLED || !LOCAL_COMPUTER_ENABLED) {
    return c.json({ error: "Not found" }, 404);
  }
  if (c.get("guestId")) {
    return c.json({ error: "Guests cannot start local agent sessions" }, 403);
  }
  return next();
});
agentSessions.use("/token", requireLocalMember);

agentSessions.post("/token", async (c) => {
  // One read verifies the capability and captures its fingerprint, so a
  // concurrent re-grant cannot bind the nonce to a capability it did not see.
  const consentFingerprint = await verifyAndFingerprintLocalConsent(
    c.req.header(LOCAL_CONSENT_HEADER),
  );
  if (!consentFingerprint) {
    return c.json({ error: "Local computer consent is required" }, 403);
  }
  const projectId = await readProjectId(c.req.raw);
  try {
    return c.json(
      issueLocalNonce({ kind: "agent-sessions", projectId, consentFingerprint }),
    );
  } catch {
    return c.json({ error: "Invalid project for local agent sessions" }, 400);
  }
});

export default agentSessions;

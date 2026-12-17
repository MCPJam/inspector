import { createHash, createHmac } from "node:crypto";
import type { Context } from "hono";
import { HOSTED_MODE } from "../../config.js";
import { getRequestLocal } from "../../middleware/request-local.js";
import { activeRevokedSessionCache } from "../../services/revoked-session-cache.js";
import {
  getServiceCredential,
  MIN_SERVICE_TOKEN_LENGTH,
} from "../../services/service-credential.js";
import type { StreamTurnDriver } from "../stream-turn-driver.js";
import { logger } from "../logger.js";

export const CLAUDE_PROOF = "x-mcpjam-claude-proof";
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type Trace = Pick<StreamTurnDriver, "turnId" | "promptIndex" | "traceBaseMs">;
type Operation =
  | { op: "bind" }
  | { op: "read"; handle: string }
  | {
      op: "ingest";
      handle: string;
      promptIndex: number;
      startedAt: number;
      snapshotHash: string;
    };

export type ClaudeEvidence = NonNullable<ReturnType<typeof pinClaudeEvidence>>;

// Keep the original session in this turn's closures, never in a trace or retry ticket.
export function pinClaudeEvidence(
  c: Context,
  projectId: string,
  sessionId: string,
  sandboxRowId: string,
) {
  if (
    !HOSTED_MODE ||
    c.req.path !== "/api/web/chat-v2" ||
    c.req.method !== "POST" ||
    c.get("authMethod") !== "authkit_jwt" ||
    c.get("guestId") ||
    !sandboxRowId ||
    !sessionId
  )
    return;
  const session = getRequestLocal(c, "verifiedAppSession");
  const project = getRequestLocal(c, "authorizedProject");
  if (
    !session ||
    !project?.organizationId ||
    project.projectId !== projectId ||
    session.sub !== c.get("workosUserId") ||
    session.sid !== c.get("workosSessionId") ||
    session.bearerHash !== digest(project.bearer) ||
    c.req.header("authorization") !== `Bearer ${project.bearer}`
  )
    return;
  const { sessionExp, sid, sub } = session;
  const { organizationId } = project;
  const backend = URL.parse(process.env.CONVEX_HTTP_URL ?? "");
  if (
    !backend ||
    backend.username ||
    backend.password ||
    (backend.protocol !== "https:" &&
      !(backend.protocol === "http:" && backend.hostname === "127.0.0.1"))
  )
    return;
  const current = () => {
    const cache = activeRevokedSessionCache();
    return (
      Date.now() < sessionExp && !!cache?.isFresh() && !cache.isRevoked(sid)
    );
  };
  if (!current()) return;
  const origin = backend.origin;
  let bound: { turnId: string; runId: string } | undefined;
  let segment: string | undefined;
  let final: Extract<Operation, { op: "ingest" }> | undefined;
  function sign(url: string, authorization: string, operation: Operation) {
    try {
      const key = getServiceCredential();
      const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
      const iat = Date.now();
      const path =
        operation.op === "ingest"
          ? "/ingest-chat"
          : "/web/harness/model-broker/" +
            (operation.op === "bind" ? "start" : "claude-inventory");
      if (
        !bound ||
        !token ||
        !key ||
        key.length < MIN_SERVICE_TOKEN_LENGTH ||
        url !== origin + path ||
        !current()
      )
        return;
      const { op, ...extra } = operation;
      const payload = Buffer.from(
        JSON.stringify({
          aud: "mcpjam-backend",
          op,
          iat,
          exp: Math.min(iat + 30_000, sessionExp),
          sessionExp,
          sid,
          sub,
          organizationId,
          projectId,
          sessionId,
          ...bound,
          sandboxRowId,
          bearerHash: digest(token),
          ...extra,
        }),
      ).toString("base64url");
      const signature = createHmac("sha256", key)
        .update("mcpjam:claude-inventory:v1." + payload)
        .digest("base64url");
      return payload + "." + signature;
    } catch {
      logger.warn("[harness] inventory signing unavailable");
      return;
    }
  }
  return {
    current,
    bind(
      url: string,
      authorization: string,
      row: string,
      runId: string,
      binding: { sessionId: string; turnId: string },
    ) {
      if (
        row !== sandboxRowId ||
        binding.sessionId !== sessionId ||
        !binding.turnId ||
        !runId ||
        (bound && (bound.turnId !== binding.turnId || bound.runId !== runId))
      )
        return;
      bound = { turnId: binding.turnId, runId };
      return sign(url, authorization, { op: "bind" });
    },
    read(url: string, authorization: string, runId: string, handle: string) {
      if (bound?.runId !== runId || !handle || (segment && segment !== handle))
        return;
      const proof = sign(url, authorization, { op: "read", handle });
      if (proof) segment = handle;
      return proof;
    },
    finish(handle: string, wire: unknown, trace: Trace) {
      if (bound?.turnId === trace.turnId && handle === segment && current())
        final = {
          op: "ingest",
          handle,
          promptIndex: trace.promptIndex,
          startedAt: trace.traceBaseMs,
          snapshotHash: digest(JSON.stringify(wire)),
        };
    },
    forSave(body: string) {
      if (!final || !bound) return;
      let save;
      try {
        save = JSON.parse(body);
      } catch {
        logger.warn("[harness] inventory save binding unavailable");
        return;
      }
      if (
        save?.sourceType !== "direct" ||
        save.origin !== "playground" ||
        save.modelSource !== "mcpjam" ||
        save.surface !== undefined ||
        save.scenarioId !== undefined ||
        save.projectId !== projectId ||
        save.chatSessionId !== sessionId ||
        save.turnId !== bound.turnId ||
        save.turnTrace?.turnId !== bound.turnId ||
        save.turnTrace.promptIndex !== final.promptIndex ||
        save.turnTrace.startedAt !== final.startedAt
      )
        return;
      const operation = final;
      return (url: string, authorization: string) =>
        sign(url, authorization, operation);
    },
  };
}

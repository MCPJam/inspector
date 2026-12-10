import { createHmac } from "node:crypto";
import type { Context } from "hono";
import { z } from "zod";
import { isLogConvexIdShape } from "../../shared/strict-log.js";
import { HOSTED_MODE } from "../config.js";
import { getRequestLocal, setRequestLocal } from "../middleware/request-local.js";
import { deriveLabeledKey } from "./signing-keys.js";

export const chatSendIdempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x20-\x7E]+$/, "idempotencyKey must be printable ASCII");

export interface ChatSendTelemetry {
  chat_turn_phase: "first" | "continuation";
  chat_session_ref?: string;
  chat_turn_ref?: string;
  chat_turn_completed?: true;
}

function correlationKey() {
  return deriveLabeledKey(
    process.env.CHAT_SEND_TELEMETRY_SECRET,
    "mcpjam.chat-send-telemetry.v1",
  );
}

function digest(key: Buffer, ...parts: string[]): string {
  return createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
}

export function recordChatSendIntent(c: Context, input: unknown): void {
  if (!HOSTED_MODE || c.get("authMethod") !== "workos_api_key") return;
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const org = c.get("mcpjamOrganizationId");
  const keyId = c.get("workosApiKeyId");
  if (!org || !keyId) return;

  const session = "sessionId" in input ? input.sessionId : undefined;
  const project = "projectId" in input ? input.projectId : undefined;
  const phase = session === undefined ? "first" : "continuation";
  const facts: ChatSendTelemetry = { chat_turn_phase: phase };
  const key = correlationKey();
  if (key) {
    const scope = phase === "first" ? project : session;
    if (isLogConvexIdShape(session)) {
      facts.chat_session_ref = `cs1_${digest(key, "session", org, session)}`;
    }
    const parsedKey = chatSendIdempotencyKey.safeParse(
      "idempotencyKey" in input ? input.idempotencyKey : undefined,
    );
    const turnKey = parsedKey.success ? parsedKey.data.trim() : "";
    if (isLogConvexIdShape(scope) && turnKey) {
      facts.chat_turn_ref = `ct1_${digest(key, "turn", org, keyId, phase, scope, turnKey)}`;
    }
  }
  setRequestLocal(c, "chatSendTelemetry", facts);
}

export function markChatSendCompleted(
  c: Context,
  sessionId?: string | null,
): void {
  const facts = getRequestLocal(c, "chatSendTelemetry");
  if (!facts) return;
  facts.chat_turn_completed = true;

  const org = c.get("mcpjamOrganizationId");
  if (org && isLogConvexIdShape(sessionId)) {
    const key = correlationKey();
    if (!key) return;
    facts.chat_session_ref = `cs1_${digest(key, "session", org, sessionId)}`;
  }
}

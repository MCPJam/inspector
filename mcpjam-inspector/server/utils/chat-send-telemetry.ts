import { createHmac } from "node:crypto";
import type { Context } from "hono";
import { z } from "zod";
import { isLogConvexIdShape } from "../../shared/strict-log.js";
import { HOSTED_MODE } from "../config.js";
import { getRequestLocal, setRequestLocal } from "../middleware/request-local.js";
import { deriveLabeledKey } from "./signing-keys.js";
import type { ChatSendValidationReason } from "../../shared/chat-send-validation-reasons.js";
import { ErrorCode, WebRouteError } from "../routes/web/errors.js";

export const chatSendIdempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x20-\x7E]+$/, "idempotencyKey must be printable ASCII");

export interface ChatSendTelemetry {
  /** Absent only when the body could not be read as a JSON object. */
  chat_turn_phase?: "first" | "continuation";
  chat_session_ref?: string;
  chat_turn_ref?: string;
  chat_turn_completed?: true;
  chat_validation_reason?: ChatSendValidationReason;
  /** A top-level request field name from the route's own schema. */
  chat_validation_field?: string;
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

function isMeasuredCaller(c: Context): boolean {
  return (
    HOSTED_MODE &&
    c.get("authMethod") === "workos_api_key" &&
    Boolean(c.get("mcpjamOrganizationId")) &&
    Boolean(c.get("workosApiKeyId"))
  );
}

export function recordChatSendIntent(c: Context, input: unknown): void {
  if (!isMeasuredCaller(c)) return;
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

/** A send whose body never parsed has no phase to record, only the refusal. */
export function recordUnreadableChatSend(c: Context): void {
  if (!isMeasuredCaller(c)) return;
  setRequestLocal(c, "chatSendTelemetry", {
    chat_validation_reason: "invalid_body",
  });
}

/** The first refusal wins; later catch-alls only fill a missing reason. */
export function markChatSendRejected(
  c: Context,
  reason: ChatSendValidationReason,
  field?: string,
): void {
  const facts = getRequestLocal(c, "chatSendTelemetry");
  if (!facts || facts.chat_validation_reason) return;
  facts.chat_validation_reason = reason;
  if (field) facts.chat_validation_field = field;
}

/**
 * Names the first schema issue without its message. Only keys the schema
 * declares are recorded; an unrecognized key is caller text, so it is not.
 */
export function markChatSendSchemaRejected(
  c: Context,
  schema: z.ZodObject,
  input: unknown,
): void {
  const issue = schema.safeParse(input).error?.issues[0];
  if (!issue) return;
  if (issue.code === "unrecognized_keys") {
    markChatSendRejected(c, "unknown_field");
    return;
  }
  const field = issue.path[0];
  if (issue.code === "custom" && field === undefined) {
    markChatSendRejected(c, "conflicting_fields");
    return;
  }
  markChatSendRejected(
    c,
    "invalid_field",
    typeof field === "string" && Object.hasOwn(schema.shape, field)
      ? field
      : undefined,
  );
}

const DECLARED_REASONS: Record<string, ChatSendValidationReason> = {
  MODEL_NOT_RUNNABLE: "model_not_runnable",
  MODEL_AMBIGUOUS: "model_ambiguous",
};

/** Records a thrown 400 that no call site named, so gaps stay countable. */
export function markThrownChatSendRejection(c: Context, error: unknown): void {
  if (
    !(error instanceof WebRouteError) ||
    error.code !== ErrorCode.VALIDATION_ERROR
  )
    return;
  const declared = error.details?.reason;
  markChatSendRejected(
    c,
    (typeof declared === "string" && DECLARED_REASONS[declared]) ||
      "unclassified",
  );
}

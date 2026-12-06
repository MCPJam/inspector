/**
 * One normalized trace event schema for local coding-agent sessions.
 *
 * Every coding-agent CLI the Inspector drives speaks ACP (Agent Client
 * Protocol), and each one reports its work as `session/update` notifications,
 * permission requests and a stop reason. The server folds those into the
 * events below, persists each one with a per-session `seq`, and pushes it to
 * the browser. The browser never sees raw ACP.
 *
 * `AgentTraceEventBody` is what the normalizer produces. `AgentTraceEvent` is
 * the persisted form: the store adds `sessionId`, `seq` and `at`.
 */
import { z } from "zod";

export const AGENT_SESSION_STATES = [
  "starting",
  "running",
  "awaiting_approval",
  "stopped",
  "crashed",
] as const;
export const AgentSessionStateSchema = z.enum(AGENT_SESSION_STATES);
export type AgentSessionState = z.infer<typeof AgentSessionStateSchema>;

/** Terminal states: no process is attached and none will be again. */
export function isTerminalAgentSessionState(state: AgentSessionState): boolean {
  return state === "stopped" || state === "crashed";
}

const ToolKindSchema = z.enum([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);
const ToolStatusSchema = z.enum(["pending", "in_progress", "completed", "failed"]);

export const PermissionOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);

export const AgentPermissionOptionSchema = z.object({
  optionId: z.string().min(1),
  name: z.string(),
  kind: PermissionOptionKindSchema,
});
export type AgentPermissionOption = z.infer<typeof AgentPermissionOptionSchema>;

export const AgentStopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
export type AgentStopReason = z.infer<typeof AgentStopReasonSchema>;

/** The answer to one permission request, as the user gave it. */
export const AgentApprovalOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("selected"), optionId: z.string().min(1) }),
  z.object({ outcome: z.literal("cancelled") }),
]);
export type AgentApprovalOutcome = z.infer<typeof AgentApprovalOutcomeSchema>;

/**
 * Tool input and output are vendor-shaped JSON. They are kept as opaque JSON,
 * size-bounded by the normalizer, so the browser can show them without the
 * schema pretending to know their shape.
 */
const OpaqueJsonSchema = z.unknown();

export const AgentTraceEventBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user_message"), text: z.string() }),
  z.object({
    type: z.literal("agent_message_chunk"),
    text: z.string(),
    /** Set when the chunk carried non-text content (an image, a resource). */
    contentType: z.string().optional(),
    messageId: z.string().optional(),
  }),
  z.object({ type: z.literal("agent_thought_chunk"), text: z.string() }),
  z.object({
    type: z.literal("tool_call"),
    toolCallId: z.string(),
    title: z.string(),
    kind: ToolKindSchema.optional(),
    status: ToolStatusSchema.optional(),
    locations: z.array(z.string()).optional(),
    rawInput: OpaqueJsonSchema.optional(),
  }),
  z.object({
    type: z.literal("tool_call_update"),
    toolCallId: z.string(),
    title: z.string().optional(),
    status: ToolStatusSchema.optional(),
    /** Text the tool produced, joined from its text content blocks. */
    text: z.string().optional(),
    rawOutput: OpaqueJsonSchema.optional(),
  }),
  z.object({
    type: z.literal("plan"),
    entries: z.array(
      z.object({
        content: z.string(),
        priority: z.enum(["high", "medium", "low"]),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    ),
  }),
  z.object({
    type: z.literal("permission_request"),
    /** Inspector-assigned id the approval decision must echo. */
    requestId: z.string(),
    toolCallId: z.string(),
    title: z.string().optional(),
    options: z.array(AgentPermissionOptionSchema),
  }),
  z.object({
    type: z.literal("permission_resolved"),
    requestId: z.string(),
    outcome: AgentApprovalOutcomeSchema,
  }),
  z.object({ type: z.literal("turn_end"), stopReason: AgentStopReasonSchema }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    code: z.string().optional(),
  }),
  z.object({
    type: z.literal("state_changed"),
    state: AgentSessionStateSchema,
    reason: z.string().optional(),
  }),
]);
export type AgentTraceEventBody = z.infer<typeof AgentTraceEventBodySchema>;
export type AgentTraceEventType = AgentTraceEventBody["type"];

export const AgentTraceEventSchema = z.intersection(
  z.object({
    sessionId: z.string(),
    /** Per-session, monotonic, assigned by the store. Starts at 1. */
    seq: z.number().int().positive(),
    /** Epoch milliseconds at persistence. */
    at: z.number().int().nonnegative(),
  }),
  AgentTraceEventBodySchema,
);
export type AgentTraceEvent = z.infer<typeof AgentTraceEventSchema>;

import {
  describeMcpCall,
  toolCallSpanFields,
  type MCPClientManager,
  type McpCallSpanFields,
} from "@mcpjam/sdk";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { clientDenialOf } from "@/shared/tool-approval";
import { toolOrigin } from "@/shared/tool-origin";
import {
  toolSkillSpanField,
  type ToolSkillSpanField,
} from "@/shared/tool-skill";
import { logger } from "../../utils/logger.js";
import { isMrtrSuspendedSignal } from "../../utils/mrtr-hosted-collector.js";
import { isScopeStepUpSuspendSignal } from "../../utils/scope-step-up-continuation.js";
import { readToolAuthChallenge } from "./tool-auth-challenges.js";

/**
 * The per-call fields of a tool span, built in one place for both eval-trace
 * wrappers, so a task that adds a field appends one source to
 * {@link TOOL_SPAN_FIELD_SOURCES} instead of editing each wrapper's span.
 */

/** One finished tool call, as a trace wrapper saw it. */
export type ToolSpanCall = {
  name: string;
  /** The tool as the wrapper received it, with the manager's metadata. */
  tool: unknown;
  toolCallId: string;
  input: unknown;
  /** Epoch ms the wrapper started the call. */
  startedAt: number;
  outcome: { result?: unknown; error?: unknown };
  abortSignal?: AbortSignal;
  /**
   * The `traceparent` the wrapper attached before the call. Decided before
   * the call, by the wrapper alone, so it rides on the call record.
   */
  traceparent?: string;
};

export type ToolSpanFields = McpCallSpanFields &
  ToolSkillSpanField &
  Pick<EvalTraceSpan, "clientDenial">;

type ToolSpanFieldSource = (call: ToolSpanCall) => ToolSpanFields;

export type PauseReason = NonNullable<ToolSpanFields["pause"]>["reason"];

/**
 * Why a call stopped to wait for the user, read off the signal its collector
 * threw; undefined for anything that is not a pause. Sign-in and scope
 * step-up throw the same code and differ by their event.
 */
export function pauseReasonOf(error: unknown): PauseReason | undefined {
  if (isMrtrSuspendedSignal(error)) return "question";
  if (!isScopeStepUpSuspendSignal(error)) return undefined;
  // The predicate types every such signal as a step-up; a sign-in's event
  // says otherwise.
  const event: { kind?: unknown } | undefined = error.event;
  return event?.kind === "auth_required" ? "sign_in" : "scope_step_up";
}

/** How an MCP call was made and, when it failed, why. Other tools get none. */
function mcpCallFields(call: ToolSpanCall): ToolSpanFields {
  const tool = (call.tool ?? {}) as { _serverId?: unknown };
  if (toolOrigin(call.name, tool) !== "mcp") return {};
  const { error, result } = call.outcome;
  // A pause is not a failure: a sign-in or step-up pause carries its
  // challenge but no cause, and a pause for the user's input carries
  // nothing (K14).
  const paused = pauseReasonOf(error) !== undefined;
  const challenge = readToolAuthChallenge(call.outcome);
  const fields = describeMcpCall({
    tool: call.tool,
    toolCallId: call.toolCallId,
    startedAt: call.startedAt,
    signal: call.abortSignal,
    ...(paused ? {} : { error }),
    result,
    ...(challenge ? { challenge } : {}),
  });
  if (!paused) return fields;
  const { errorType: _type, errorSource: _source, ...identity } = fields;
  return identity;
}

/** The trace context sent to the server, so a reader can check its ids. */
function traceparentField(call: ToolSpanCall): ToolSpanFields {
  return call.traceparent ? { traceparent: call.traceparent } : {};
}

/**
 * What the call cost: requests sent, the user's wait and the task. A hosted
 * pause keeps no wait: the answer comes in a request this span does not
 * cover, so its time belongs to the resumed call (K10).
 */
function toolCallSummaryFields(call: ToolSpanCall): ToolSpanFields {
  const fields = toolCallSpanFields(call.tool, call.toolCallId, call.startedAt);
  if (!isMrtrSuspendedSignal(call.outcome.error)) return fields;
  const { userWaitMs: _paused, ...rest } = fields;
  return rest;
}

/** MCPJam refused the call because no one could approve it. */
function clientDenialField(call: ToolSpanCall): ToolSpanFields {
  return clientDenialOf(call.outcome.result) === "refused"
    ? { clientDenial: "refused" }
    : {};
}

/** The call stopped here to wait for the user; its resume is another span. */
function pausedField(call: ToolSpanCall): ToolSpanFields {
  const reason = pauseReasonOf(call.outcome.error);
  return reason ? { pause: { reason, paused: true } } : {};
}

export const TOOL_SPAN_FIELD_SOURCES: readonly ToolSpanFieldSource[] = [
  mcpCallFields,
  pausedField,
  traceparentField,
  // The skill a skill tool addressed, and the server that served it.
  ({ tool, input }) => toolSkillSpanField(tool, input),
  toolCallSummaryFields,
  clientDenialField,
];

/** Never throws: a source that fails adds nothing, and the span is written. */
export function toolSpanFields(call: ToolSpanCall): ToolSpanFields {
  const fields: ToolSpanFields = {};
  for (const source of TOOL_SPAN_FIELD_SOURCES) {
    try {
      Object.assign(fields, source(call));
    } catch (error) {
      // The span is worth more than the field.
      logger.debug("A tool span field source failed", { error });
    }
  }
  return fields;
}

/** The cause, for the companion `error` span a failed call also writes. */
export function errorSpanFields(fields: ToolSpanFields): ToolSpanFields {
  return {
    ...(fields.errorType ? { errorType: fields.errorType } : {}),
    ...(fields.errorSource ? { errorSource: fields.errorSource } : {}),
  };
}

/** Identity and cause for an eval run's `connect` and `tools/list` spans. */
export function setupSpanFields(
  manager: Pick<MCPClientManager, "describeMcpCallTarget"> | undefined,
  serverId: string,
  observation: { outcome: "ok" | "failed"; error?: unknown },
): ToolSpanFields {
  try {
    return describeMcpCall({
      ...(manager ? { target: manager.describeMcpCallTarget(serverId) } : {}),
      ...(observation.outcome === "failed"
        ? { error: observation.error ?? new Error("setup failed") }
        : {}),
    });
  } catch (error) {
    logger.debug("Could not describe a setup span's server", { error });
    return {};
  }
}

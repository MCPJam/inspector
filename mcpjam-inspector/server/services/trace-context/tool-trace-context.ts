/**
 * W3C trace context on the MCP tool calls of a turn MCPJam means to save.
 *
 * The value names the tool span MCPJam will export for the call:
 * `00-{traceId}-{spanId}-01`, derived before the call with a copy of the
 * exporter's own formula (`shared/trace-identity.ts`), so a server that
 * follows its parent files its spans under that span in any tool that
 * receives both. The `01` flag says MCPJam records the trace.
 *
 * One plan per turn, from the switch, the client's setting and whether the
 * turn will be saved; one binding per run, once the engine has its `turnId`;
 * one value per call, attached to the call's execution options. A surface that
 * passes no plan sends nothing.
 */

import { toolCallMetadataOf, withToolCallMetadata } from "@mcpjam/sdk";
import { isValidTraceparent } from "@mcpjam/sdk/browser";
import type { ToolOrigin } from "@/shared/tool-origin";
import {
  deriveSpanId,
  deriveTraceId,
  type TraceIdSeed,
} from "@/shared/trace-identity";
import { logger } from "../../utils/logger.js";

/** A turn that may send trace context. Absent: the turn sends none. */
export interface ToolTraceContextPlan {
  /** The session id the saved row is exported under. */
  chatSessionId: string;
  /** The seed the exporter uses for that row: `turn` for chat, `position` for evals. */
  scheme: TraceIdSeed["scheme"];
}

/** Whether a turn sends: the switch is on, the client sends, and it will be saved. */
export function planToolTraceContext(input: {
  enabled: boolean;
  /** `resolveHostTraceContext(host).toolCalls`, read from the resolved host. */
  hostSends: boolean | undefined;
  savedAs: ToolTraceContextPlan | undefined;
}): ToolTraceContextPlan | undefined {
  return input.enabled && input.hostSends === true && input.savedAs
    ? {
        chatSessionId: input.savedAs.chatSessionId,
        scheme: input.savedAs.scheme,
      }
    : undefined;
}

/** One call's tool span, as the trace wrapper will store it. */
export type ToolTraceSpan = {
  localSpanId: string;
  /** For a per-server off switch; unused today. */
  serverId?: string;
  promptIndex: number;
};

export type TraceparentFor = (span: ToolTraceSpan) => Promise<string>;

/** The value for each call of one run. Called once the run's `turnId` exists. */
export function bindToolTraceContext(
  plan: ToolTraceContextPlan | undefined,
  run: { turnId: string },
): TraceparentFor | undefined {
  if (!plan) return undefined;
  const { chatSessionId, scheme } = plan;
  const { turnId } = run;
  return async ({ localSpanId, promptIndex }) => {
    const seed: TraceIdSeed =
      scheme === "turn" ? { scheme, turnId } : { scheme, promptIndex };
    const [traceId, spanId] = await Promise.all([
      deriveTraceId(chatSessionId, seed),
      deriveSpanId(chatSessionId, seed, localSpanId),
    ]);
    return `00-${traceId}-${spanId}-01`;
  };
}

/**
 * The call's execution options with `traceparent` attached, and the value
 * sent. Options come back unchanged for a run with no binding, a tool that is
 * not an MCP server's, and a call that already carries a value (an outer
 * wrapper sent it, and its span stores it). A value that cannot be computed
 * is logged and the call proceeds without it.
 */
export async function attachToolTraceContext<T extends object>(
  traceparentFor: TraceparentFor | undefined,
  call: ToolTraceSpan & { toolOrigin: ToolOrigin },
  options: T,
): Promise<{ options: T; traceparent?: string }> {
  if (!traceparentFor || call.toolOrigin !== "mcp") return { options };
  if (toolCallMetadataOf(options)?.traceparent !== undefined) {
    return { options };
  }
  try {
    const traceparent = await traceparentFor(call);
    if (!isValidTraceparent(traceparent)) {
      logger.warn("Tool call trace context was not a valid traceparent", {
        localSpanId: call.localSpanId,
      });
      return { options };
    }
    return {
      options: withToolCallMetadata(options, { traceparent }),
      traceparent,
    };
  } catch (error) {
    logger.warn("Tool call trace context could not be computed", { error });
    return { options };
  }
}

/**
 * Stamping evidence provenance onto a turn's tool spans.
 *
 * The spans are already built — by the harness turn, from what it narrated —
 * and this annotates them in place with what the reconciliation learned. It
 * deliberately does not BUILD spans from evidence: a span carries timing,
 * step indices and message ranges that only the turn loop knows, and a second
 * builder would drift from the first in exactly the places a reader compares
 * them.
 *
 * What each field claims, and why a reader needs it:
 *
 *   `outputSource` — where the recorded output came from. Without it a trace
 *   viewer cannot tell a result the model reported from one the proxy saw.
 *   `wireCorroborated` — on a COMPLETE turn, `false` means the model narrated
 *   a call the proxy never saw. On an incomplete one it would mean "we could
 *   not look", so it is left absent there rather than stated as a fact.
 *   `evidenceRequestId` — the join back to the row, so a reader can go from a
 *   span to the raw arguments and result.
 *   `evidenceStatus` — the turn's own completeness, carried per span because
 *   that is where a reader of one span needs it.
 *   `errorSource`, `errorType` and `invalidArguments` — on a call the tool
 *   answered with an error result, the cause and the argument check MCPJam's
 *   engine records, worked out from the row's arguments and response.
 */
import { describeMcpCall, type MCPClientManager } from "@mcpjam/sdk";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { getManagerConnections } from "../../utils/mcp-connections.js";
import { logger } from "../../utils/logger.js";
import {
  canonicalJson,
  jsonBytesWithin,
  MAX_CHECKED_SCHEMA_BYTES,
} from "@mcpjam/sdk/contract";
import type { CanonicalMcpCall, MergeResult } from "./harness-evidence-merge";
import { evidenceToolCallId } from "./harness-evidence-merge";

/** The input schema a server listed for one of its tools, if known. */
export type ListedInputSchema = (serverId: string, toolName: string) => unknown;

/**
 * Reads the schemas the manager captured from each `tools/list`. An evidence
 * row does not say which of a server's accounts the proxy called, so when the
 * accounts list the tool with different schemas there is no schema to check
 * against, and the call is left unchecked.
 *
 * A server can list huge schemas and fail many calls, so each account's
 * catalog is read once per lookup function (one turn), each tool's answer is
 * cached, and a schema over the checker's size cap is refused by a bounded
 * count before any comparison: no per-call work grows with schema size.
 */
export function listedInputSchemaFrom(
  manager: MCPClientManager,
): ListedInputSchema {
  const catalogs = new Map<string, Map<string, unknown>>();
  const answers = new Map<string, unknown>();
  const catalog = (key: string) => {
    let tools = catalogs.get(key);
    if (!tools) {
      tools = new Map();
      for (const tool of manager.getCapturedToolDeclarations(key)?.tools ??
        []) {
        if (!tools.has(tool.name)) tools.set(tool.name, tool.inputSchema);
      }
      catalogs.set(key, tools);
    }
    return tools;
  };
  const lookup = (serverId: string, toolName: string): unknown => {
    const group = getManagerConnections(manager)?.[serverId];
    const keys = group?.length ? group.map((c) => c.key) : [serverId];
    const listed = keys
      .map((key) => catalog(key).get(toolName))
      .filter((schema) => schema !== undefined);
    if (
      listed.some(
        (schema) =>
          jsonBytesWithin(schema, MAX_CHECKED_SCHEMA_BYTES) === undefined,
      )
    ) {
      return undefined;
    }
    const first = listed[0];
    if (listed.length <= 1) return first;
    const digest = canonicalJson(first);
    return listed.every((s) => canonicalJson(s) === digest) ? first : undefined;
  };
  return (serverId, toolName) => {
    if (typeof manager?.getCapturedToolDeclarations !== "function") return;
    const id = JSON.stringify([serverId, toolName]);
    if (answers.has(id)) return answers.get(id);
    let answer: unknown;
    try {
      answer = lookup(serverId, toolName);
    } catch (error) {
      // No schema means no argument check; the span keeps its cause.
      logger.debug("Could not read a tool's listed input schema", { error });
    }
    answers.set(id, answer);
    return answer;
  };
}

/**
 * Only a tool error result is described: a `jsonrpc_error` row holds the
 * envelope MCPJam's bridge answered with, which does not say whether the
 * server or MCPJam's client failed the call.
 */
function evidenceCallFields(
  call: CanonicalMcpCall,
  listedInputSchema: ListedInputSchema | undefined,
): Partial<EvalTraceSpan> {
  if (call.outcomeKind !== "call_tool_error") return {};
  const inputSchema = listedInputSchema?.(call.serverId, call.toolName);
  return describeMcpCall({
    result: call.response,
    ...(inputSchema === undefined
      ? {}
      : { arguments: call.arguments, inputSchema }),
  });
}

/**
 * Annotate a turn's spans with the merge's findings.
 *
 * Returns a new array; the input spans are not mutated, because they are also
 * held by the accumulator the caller pushes into and a mutation would edit
 * history that has already been read.
 */
export function annotateSpansWithEvidence(
  spans: readonly EvalTraceSpan[],
  merge: MergeResult,
  listedInputSchema?: ListedInputSchema,
): EvalTraceSpan[] {
  const complete = merge.completeness.status === "complete";
  const evidenceStatus = complete ? "complete" : "incomplete";

  return spans.map((span) => {
    if (span.category !== "tool" || !span.toolCallId) {
      // Only tool spans make claims about MCP traffic. Stamping an llm or step
      // span would say something about a call it does not describe.
      return span;
    }

    const matched = merge.matchedByToolCallId.get(span.toolCallId);
    if (matched) {
      return {
        ...span,
        // The output the model saw is still the narrated one; what the wire
        // adds is corroboration and the raw result behind it.
        outputSource: "narration",
        wireCorroborated: true,
        evidenceRequestId: matched.requestId,
        evidenceStatus,
        ...evidenceCallFields(matched, listedInputSchema),
      };
    }

    if (span.toolCallId.startsWith("evidence:")) {
      // A span built for a wire-only call: its output was reconstructed from
      // the raw result, because there was no narration to take one from.
      const requestId = span.toolCallId.slice("evidence:".length);
      return {
        ...span,
        outputSource: "reconstructed",
        wireCorroborated: true,
        evidenceRequestId: requestId,
        evidenceStatus,
      };
    }

    if (merge.narrationOnlyToolCallIds.has(span.toolCallId)) {
      return {
        ...span,
        outputSource: "narration",
        // Only on a complete turn is this a claim about the world. On an
        // incomplete one the honest answer is that nobody could say, and
        // absent is how that is said.
        ...(complete ? { wireCorroborated: false } : {}),
        evidenceStatus,
      };
    }

    // A native harness tool (Bash, Read) or a policy-blocked call: never
    // crossed the proxy, so corroboration is not a meaningful question. The
    // turn's status still rides along, because a reader comparing spans within
    // one turn needs to know which turn they came from.
    return { ...span, evidenceStatus };
  });
}

/** The span ids a wire-only call's projected messages will use. */
export function wireOnlyToolCallIds(merge: MergeResult): string[] {
  return merge.wireOnlyCalls.map((call) => evidenceToolCallId(call.requestId));
}

import {
  getManagerConnections,
  listBaseServers,
} from "../../utils/mcp-connections.js";
import { isCallToolResult, type MCPClientManager } from "@mcpjam/sdk";
/**
 * Pull the evidence the Response and Tool-call checks need out of what the
 * runner already captured.
 *
 * THE PROBLEM. The runner has more than the predicate transcript carried.
 * Per-call `startMs`/`endMs` live on trace spans and were dropped;
 * `tool-result` message parts carry the model-visible output (and sometimes
 * the raw `CallToolResult`) and were reduced to `{kind, toolName}`; the tool
 * inventory lives on the run's snapshot and never reached a check at all. So
 * "was the payload too big", "did the call take too long" and "did the
 * arguments match the declared schema" were unanswerable over data we were
 * already holding.
 *
 * WHAT IS AND IS NOT MEASURED HERE. Bytes are measured on the SERIALIZED
 * OUTPUT PART, before the transcript's own text cap, so a budget grades what
 * the server returned rather than what we chose to keep. That is not "context
 * consumed" — what a model's context actually holds is a host fact — and the
 * basis rides with every number so nobody reads it as one.
 *
 * A NARRATED CALL PRODUCES NOTHING. A harness that reports it called a tool,
 * without a result or a timed span, yields no row here. A fabricated zero
 * would be worse than an absent measurement: checks fail closed on absence in
 * the honest direction (`status: "error"`), and they cannot do that if we
 * invent the row.
 *
 * `*Captured` answers a NARROWER question than "is this evidence complete":
 * it says only that we LOOKED at the channel. A trace can carry a `spans`
 * array with no tool span in it, or messages with no `tool-result` part, and
 * that is `true` with zero rows. Which of the observed calls a row exists for
 * is a question the CHECK answers, against `toolCalls` — an empty channel
 * with calls in it is unmeasured there, never "nothing ran". Do not widen
 * these flags into a completeness claim they cannot support.
 */

import type { EvalTraceSpan } from "@/shared/eval-trace";
import type {
  TranscriptToolCall,
  TranscriptToolCallTiming,
  TranscriptToolDeclaration,
  TranscriptToolInventoryEntry,
  TranscriptToolResult,
} from "@mcpjam/sdk/predicates";
import { serverToolName, type AccountRouting } from "./account-routing";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** UTF-8 byte length, without Buffer (this module is shared with the client). */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Byte length of a value's JSON, or `undefined` when it will not serialize. */
function jsonBytes(value: unknown): number | undefined {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? undefined : utf8Bytes(json);
  } catch {
    return undefined;
  }
}

/**
 * Flatten a `tool-result` part's `output` union to model-visible text.
 *
 * The union is `{type: "json" | "text" | "content", value}` — the shapes an
 * MCP result reaches the model as. Text is returned as-is; the other two are
 * serialized, because "contains" is a question about what the model could
 * read, and a model reads the serialized form.
 */
function outputText(output: unknown): string | undefined {
  if (!isRecord(output)) return undefined;
  const value = output.value;
  if (output.type === "text") {
    return typeof value === "string" ? value : undefined;
  }
  if (value === undefined) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** Matched by wording, the only signal a transcript keeps; tests read it from the installed client and SDK. */
export function toolCallFailure(
  output: unknown,
  toolName: string,
): TranscriptToolResult["callFailure"] {
  if (!isRecord(output)) return undefined;
  if (output.type === "error-text" && typeof output.value === "string") {
    // The AI SDK persists only the error message from upstream or MRTR.
    const message = output.value.replace(/^(?:ProtocolError|TypeError): /, "");
    if (
      message.startsWith("Structured content does not match the tool's output schema: ") ||
      message.startsWith(
        `Tool "${toolName}" structured content does not match its output schema: `,
      )
    ) {
      return "output_schema_mismatch";
    }
    if (
      message === `Tool ${toolName} has an output schema but did not return structured content` ||
      message === `Tool "${toolName}" has an output schema but did not return structured content.`
    ) {
      return "missing_structured_content";
    }
  }
  return output.type === "error-text" || output.type === "error-json"
    ? "protocol"
    : undefined;
}

/** The JSON payload of a `{type: "json"}` output part. */
function outputJson(output: unknown): unknown {
  if (!isRecord(output)) return undefined;
  return output.type === "json" ? output.value : undefined;
}

export type ExtractedEvidence = {
  toolResults: TranscriptToolResult[];
  /** True when the trace carried readable messages — see `resultsCaptured`. */
  resultsCaptured: boolean;
  toolCallTimings: TranscriptToolCallTiming[];
  timingsCaptured: boolean;
};

/**
 * Extract results and timings from an iteration's trace.
 *
 * `*Captured` is the honest half of the answer: it says we LOOKED, which is
 * what licenses a check to read "no rows" as "nothing happened" rather than
 * as "we do not know". A trace with no messages sets it false, and every
 * result-shaped check over that iteration reports `status: "error"`.
 */
export function extractTranscriptEvidence(
  trace: unknown,
  accountRouting?: AccountRouting,
  connectionKeys?: ReadonlyMap<string, string>,
): ExtractedEvidence {
  const messages = isRecord(trace)
    ? trace.messages
    : Array.isArray(trace)
      ? trace
      : undefined;
  const spans: EvalTraceSpan[] = isRecord(trace) && Array.isArray(trace.spans)
    ? (trace.spans as EvalTraceSpan[])
    : [];
  const toolSpans = new Map<string, EvalTraceSpan>();
  for (const span of spans) {
    if (span.category === "tool" && span.toolCallId) toolSpans.set(span.toolCallId, span);
  }

  const toolResults: TranscriptToolResult[] = [];
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (!isRecord(message) || message.role !== "tool") continue;
      const content = message.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!isRecord(part) || part.type !== "tool-result") continue;
        const toolName =
          typeof part.toolName === "string" ? part.toolName : undefined;
        if (!toolName) continue;
        const declaredToolName = accountRouting?.get(toolName)?.serverToolName;
        const span = typeof part.toolCallId === "string"
          ? toolSpans.get(part.toolCallId)
          : undefined;
        const declaredServerKey = span?.connectionId
          ? connectionKeys?.get(span.connectionId)
          : span?.serverId;

        const text = outputText(part.output);
        const json = outputJson(part.output);
        // The direct AI SDK path can project the whole MCP result as JSON.
        const raw = isRecord(part.result)
          ? part.result
          : isCallToolResult(json)
            ? json
            : undefined;
        const structuredContent = raw?.structuredContent;
        const callFailure =
          raw === undefined
            ? toolCallFailure(part.output, declaredToolName ?? toolName)
            : undefined;

        // MEASURED ON THE OUTPUT PART, BEFORE any cap the transcript applies.
        // `complete: false` when the part will not serialize — a size check
        // over it then reports an error rather than a small number.
        const bytes = jsonBytes(part.output);
        const rawBytes = raw === undefined ? undefined : jsonBytes(raw);

        toolResults.push({
          ...(typeof part.toolCallId === "string"
            ? { toolCallId: part.toolCallId }
            : {}),
          toolName,
          ...(declaredToolName !== undefined ? { declaredToolName } : {}),
          ...(declaredServerKey !== undefined ? { declaredServerKey } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(structuredContent !== undefined ? { structuredContent } : {}),
          ...(json !== undefined ? { json } : {}),
          ...(raw !== undefined && typeof raw.isError === "boolean"
            ? { isError: raw.isError }
            : {}),
          ...(callFailure !== undefined ? { callFailure } : {}),
          size: {
            bytes: bytes ?? 0,
            basis: "model_visible_output",
            complete: bytes !== undefined,
          },
          ...(rawBytes !== undefined ? { rawBytes } : {}),
        });
      }
    }
  }

  // Only TOOL spans that actually ran. A narrated call has no span, and a span
  // with a non-finite envelope has no duration to report — both are absences,
  // and an absence is not a zero.
  const toolCallTimings: TranscriptToolCallTiming[] = [];
  for (const span of spans) {
    if (span.category !== "tool") continue;
    if (typeof span.toolName !== "string" || span.toolName.length === 0) {
      continue;
    }
    const durationMs = span.endMs - span.startMs;
    if (!Number.isFinite(durationMs) || durationMs < 0) continue;
    toolCallTimings.push({
      ...(typeof span.toolCallId === "string"
        ? { toolCallId: span.toolCallId }
        : {}),
      toolName: span.toolName,
      durationMs,
      provenance: "span",
    });
  }

  return {
    toolResults,
    resultsCaptured: Array.isArray(messages),
    toolCallTimings,
    // The span channel is the measurement. A trace that carries no span array
    // at all is a custom executor that reports nothing — the same distinction
    // `traceLacksSpanChannel` draws for the stage chain.
    timingsCaptured: isRecord(trace) && Array.isArray(trace.spans),
  };
}

/**
 * A row for a result held as a raw `CallToolResult` rather than as a
 * `tool-result` part: a pinned call's, which no model ever saw. Its text is
 * every text block, and its bytes are measured on the whole result
 * (`raw_result`), because there is no model-visible output to measure.
 */
export function callToolResultRow(
  toolName: string,
  result: unknown,
  toolCallId?: string,
  declaredServerKey?: string,
): TranscriptToolResult | undefined {
  if (!isRecord(result)) return undefined;
  const texts = Array.isArray(result.content)
    ? result.content.flatMap((part) =>
        isRecord(part) && part.type === "text" && typeof part.text === "string"
          ? [part.text]
          : [],
      )
    : [];
  const bytes = jsonBytes(result);
  return {
    ...(toolCallId !== undefined ? { toolCallId } : {}),
    toolName,
    ...(declaredServerKey !== undefined ? { declaredServerKey } : {}),
    ...(texts.length > 0 ? { text: texts.join("\n") } : {}),
    ...(result.structuredContent !== undefined
      ? { structuredContent: result.structuredContent }
      : {}),
    ...(typeof result.isError === "boolean" ? { isError: result.isError } : {}),
    size: {
      bytes: bytes ?? 0,
      basis: "raw_result",
      complete: bytes !== undefined,
    },
    ...(bytes !== undefined ? { rawBytes: bytes } : {}),
  };
}

/** One advertised tool, as a check needs to see it. */
export type SelectionToolLike = {
  description?: unknown;
  inputSchema?: unknown;
  annotations?: unknown;
  _mcpToolName?: unknown;
  _connectionId?: unknown;
  _connectionIds?: unknown;
};

/** Optional per-connection raw declarations, for multi-account inventory lookup. */
export type ToolInventoryDeclarationsContext = {
  toolDeclarations?: readonly TranscriptToolDeclaration[];
  connectionKeys?: ReadonlyMap<string, string>;
};

function withoutSyntheticAccountSelectorSchema(inputSchema: unknown): unknown {
  if (!isRecord(inputSchema)) return inputSchema;
  const props = isRecord(inputSchema.properties)
    ? inputSchema.properties
    : undefined;
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required
    : undefined;
  if (!props?.link_id && !required?.includes("link_id")) return inputSchema;
  const next: Record<string, unknown> = { ...inputSchema };
  if (props && Object.hasOwn(props, "link_id")) {
    const { link_id: _linkId, ...restProps } = props;
    next.properties = restProps;
  }
  if (required) {
    next.required = required.filter((field) => field !== "link_id");
  }
  return next;
}

/**
 * The JSON Schema BEHIND an AI SDK tool's `inputSchema`.
 *
 * `convertMCPToolsToVercelTools`' automatic path — the one every live eval
 * takes — stores `jsonSchema(normalized)`, the AI SDK `Schema` wrapper
 * `{ jsonSchema, validate, … }`, not the schema itself. Handing that wrapper
 * to `argumentsMatchToolSchema` validates every call against an object with
 * no constraints, so malformed arguments PASS and the check reports the
 * server's contract as met. Override-mode tools carry a bare schema and are
 * passed through. `selection-tool-catalog.ts` draws the same distinction for
 * the same reason.
 */
function unwrapInputSchema(inputSchema: unknown): unknown {
  if (isRecord(inputSchema) && isRecord(inputSchema.jsonSchema)) {
    return inputSchema.jsonSchema;
  }
  return inputSchema;
}

/** The subset of the client manager this module reads, structurally. */
export type ToolAnnotationSource = {
  listServers(): string[];
  hasCachedToolAnnotations(serverId: string): boolean;
  getAllToolAnnotations(
    serverId: string,
  ): Record<string, Record<string, unknown> | undefined>;
};

/**
 * MCP `annotations` by tool name, from the servers whose `tools/list` we
 * actually read.
 *
 * The AI SDK `ToolSet` is lossy: `dynamicTool` carries description, schema
 * and hooks, and drops the server's `ToolAnnotations` entirely — so
 * `destructiveHint` never reaches a check through `allTools`, and
 * `noDestructiveToolCalled` reports an evidence error on every trial of every
 * run. The declaration does exist; it just lives in the manager's own cache.
 *
 * Servers with a COLD cache contribute nothing rather than an empty map: "the
 * server declared no annotations" and "we never asked" are different facts,
 * and only the first licenses reading a missing `destructiveHint` as a tool
 * that is not destructive.
 */
export function collectToolAnnotations(
  manager: Partial<ToolAnnotationSource> | undefined,
  /**
   * The servers this run actually selected. Annotations are keyed by BARE tool
   * name — the same key `allTools` uses — so a server the run never selected
   * could otherwise supply a `destructiveHint` for a name it happens to share
   * with a selected tool. Omitted means every registered server, which is only
   * right when the caller has no narrower answer.
   */
  serverIds?: readonly string[],
): Record<string, Record<string, unknown>> | undefined {
  // Reading evidence must never be able to fail a run. A manager that does
  // not implement this surface (an older path, a test double) contributes
  // nothing, exactly as a cold cache does.
  if (
    typeof manager?.listServers !== "function" ||
    typeof manager.hasCachedToolAnnotations !== "function" ||
    typeof manager.getAllToolAnnotations !== "function"
  ) {
    return undefined;
  }
  const merged: Record<string, Record<string, unknown>> = {};
  let read = false;
  try {
    // `undefined` is "the caller has no narrower answer"; `[]` is "this run
    // selected no server", and reading the second as the first would merge
    // annotations from every registered server — the exact leak the scope is
    // here to close.
    const scope = serverIds === undefined ? undefined : new Set(serverIds);
    for (const serverId of listBaseServers(manager)) {
      if (scope && !scope.has(serverId)) continue;
      if (!manager.hasCachedToolAnnotations(serverId)) continue;
      read = true;
      for (const [name, annotations] of Object.entries(
        manager.getAllToolAnnotations(serverId) ?? {},
      )) {
        if (isRecord(annotations)) merged[name] = annotations;
      }
    }
  } catch {
    // Silent on purpose, and it is a trade: a logger would be this module's
    // only runtime import — it holds two type imports and nothing else, which
    // is what lets an evidence extractor be read as a pure function of the
    // trace. The failure is not invisible: `noDestructiveToolCalled` reports
    // an evidence error naming the missing declarations on every trial it
    // touches, which is the surface an operator actually looks at.
    return undefined;
  }
  return read ? merged : undefined;
}

/**
 * Map the runner's live tool registry onto the transcript's inventory.
 *
 * Names only from the keys; everything else is the server's own declaration,
 * unwrapped from the two lossy shapes the AI SDK stores it in.
 * `annotations` matter as much as the schema here: `destructiveHint` is a
 * DECLARATION, and a check about a declaration is unevaluatable without it —
 * so they come from {@link collectToolAnnotations} when the ToolSet entry has
 * dropped them, which for a live run is always.
 */
export function toTranscriptToolInventory(
  tools: Record<string, SelectionToolLike> | undefined,
  annotationsByTool?: Record<string, Record<string, unknown>> | undefined,
  declarationsContext?: ToolInventoryDeclarationsContext,
): TranscriptToolInventoryEntry[] | undefined {
  if (!tools) return undefined;
  const declarationsByServerAndName = new Map<string, TranscriptToolDeclaration>();
  for (const decl of declarationsContext?.toolDeclarations ?? []) {
    declarationsByServerAndName.set(`${decl.serverKey}\0${decl.name}`, decl);
  }
  return Object.entries(tools).map(([name, tool]) => {
    const bareName = serverToolName(tool, name);
    const rawInputSchema = unwrapInputSchema(tool?.inputSchema);
    const inputSchema = Array.isArray(tool?._connectionIds)
      ? withoutSyntheticAccountSelectorSchema(rawInputSchema)
      : rawInputSchema;
    const serverKey =
      typeof tool?._connectionId === "string"
        ? declarationsContext?.connectionKeys?.get(tool._connectionId)
        : undefined;
    const matchedDecl = serverKey
      ? declarationsByServerAndName.get(`${serverKey}\0${bareName}`)
      : undefined;
    const annotations = isRecord(tool?.annotations)
      ? tool.annotations
      : matchedDecl !== undefined
        ? isRecord(matchedDecl.annotations)
          ? matchedDecl.annotations
          : undefined
        : (annotationsByTool?.[name] ?? annotationsByTool?.[bareName]);
    const description =
      typeof matchedDecl?.description === "string"
        ? matchedDecl.description
        : typeof tool?.description === "string"
          ? tool.description
          : undefined;
    return {
      name,
      ...(description !== undefined ? { description } : {}),
      ...(inputSchema !== undefined ? { inputSchema } : {}),
      ...(isRecord(annotations)
        ? {
            annotations:
              annotations as TranscriptToolInventoryEntry["annotations"],
          }
        : {}),
    };
  });
}

/** Key under which a server-scoped declaration sits in `toolInventory`. */
export function declaredServerInventoryKey(
  serverKey: string,
  toolName: string,
): string {
  return `${serverKey}\0${toolName}`;
}

function declarationToInventoryEntry(
  tool: TranscriptToolDeclaration,
  name: string,
): TranscriptToolInventoryEntry {
  return {
    name,
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
    ...(tool.inputSchema !== undefined
      ? { inputSchema: tool.inputSchema }
      : {}),
    ...(tool.annotations !== undefined
      ? { annotations: tool.annotations }
      : {}),
  };
}

/**
 * Project raw `tools/list` declarations into inventory entries for model-free
 * iterations that never ran `prepareChatV2`.
 *
 * Each declaration with a `serverKey` is indexed under
 * `declaredServerInventoryKey(serverKey, name)` so pinned calls match the
 * exact server they targeted even when two selected servers share a tool name.
 * Unambiguous tool names also keep a bare-name entry.
 */
export function declarationsToToolInventory(
  declarations: readonly TranscriptToolDeclaration[] | undefined,
): TranscriptToolInventoryEntry[] {
  const list = declarations ?? [];
  const nameCounts = new Map<string, number>();
  for (const tool of list) {
    nameCounts.set(tool.name, (nameCounts.get(tool.name) ?? 0) + 1);
  }
  const entries: TranscriptToolInventoryEntry[] = [];
  for (const tool of list) {
    if (tool.serverKey) {
      entries.push(
        declarationToInventoryEntry(
          tool,
          declaredServerInventoryKey(tool.serverKey, tool.name),
        ),
      );
    }
    if (!tool.serverKey || (nameCounts.get(tool.name) ?? 0) === 1) {
      entries.push(declarationToInventoryEntry(tool, tool.name));
    }
  }
  return entries;
}

export type PinnedCallServerLink = {
  toolName: string;
  declaredServerKey?: string;
  callIndices: readonly number[];
};

/**
 * Ensure `toolInventory` includes server-qualified entries from
 * `toolDeclarations` for any pinned call whose `declaredServerKey` is known,
 * so hybrid runs with two servers sharing a tool name also grade pinned calls
 * against the server they actually targeted.
 */
export function withPinnedDeclarationInventory(
  toolInventory: TranscriptToolInventoryEntry[] | undefined,
  toolDeclarations: readonly TranscriptToolDeclaration[] | undefined,
  pinnedCalls: readonly PinnedCallServerLink[] | undefined,
): TranscriptToolInventoryEntry[] | undefined {
  if (!toolInventory || !toolDeclarations?.length || !pinnedCalls?.length) {
    return toolInventory;
  }
  const existingNames = new Set(toolInventory.map((entry) => entry.name));
  const declarationsByKey = new Map<string, TranscriptToolDeclaration>();
  for (const decl of toolDeclarations) {
    if (decl.serverKey) {
      declarationsByKey.set(
        declaredServerInventoryKey(decl.serverKey, decl.name),
        decl,
      );
    }
  }
  const additions: TranscriptToolInventoryEntry[] = [];
  for (const pinned of pinnedCalls) {
    if (!pinned.declaredServerKey) continue;
    const key = declaredServerInventoryKey(
      pinned.declaredServerKey,
      pinned.toolName,
    );
    if (existingNames.has(key)) continue;
    const decl = declarationsByKey.get(key);
    if (!decl) continue;
    existingNames.add(key);
    additions.push(declarationToInventoryEntry(decl, key));
  }
  return additions.length > 0 ? [...toolInventory, ...additions] : toolInventory;
}

/**
 * Stamp `inventoryKey` on in-memory tool calls so inventory checks validate:
 * - routed model account variants (e.g. `edit__work` -> `edit`) against the
 *   exact variant they invoked, and
 * - pinned calls against the exact server (`declaredServerKey`) they targeted
 *   when that server's qualified declaration is present in `toolInventory`.
 */
export function annotateToolCallsWithInventoryKeys(
  toolCalls: readonly TranscriptToolCall[],
  trace: unknown,
  accountRouting?: AccountRouting,
  pinnedCalls?: readonly PinnedCallServerLink[],
  toolInventory?: readonly TranscriptToolInventoryEntry[],
): TranscriptToolCall[] {
  if (toolCalls.length === 0) {
    return toolCalls as TranscriptToolCall[];
  }
  const pinnedByIndex = new Map<number, { toolName: string; key: string }>();
  if (pinnedCalls?.length && toolInventory?.length) {
    const inventoryNames = new Set(toolInventory.map((entry) => entry.name));
    for (const pinned of pinnedCalls) {
      if (!pinned.declaredServerKey) continue;
      const key = declaredServerInventoryKey(
        pinned.declaredServerKey,
        pinned.toolName,
      );
      if (!inventoryNames.has(key)) continue;
      for (const idx of pinned.callIndices) {
        pinnedByIndex.set(idx, { toolName: pinned.toolName, key });
      }
    }
  }

  const byId = new Map<string, string>();
  const byServerName = new Map<string, string[]>();
  if (accountRouting && accountRouting.size > 0) {
    const messages = isRecord(trace)
      ? trace.messages
      : Array.isArray(trace)
        ? trace
        : undefined;
    if (Array.isArray(messages)) {
      const recordModelCall = (modelToolName: string, toolCallId?: string) => {
        const route = accountRouting.get(modelToolName);
        if (!route || route.serverToolName === modelToolName) return;
        if (toolCallId) {
          if (!byId.has(toolCallId)) {
            byId.set(toolCallId, modelToolName);
          }
          return;
        }
        const queue = byServerName.get(route.serverToolName) ?? [];
        queue.push(modelToolName);
        byServerName.set(route.serverToolName, queue);
      };

      for (const message of messages) {
        if (!isRecord(message) || !Array.isArray(message.content)) continue;
        if (message.role === "assistant") {
          for (const part of message.content) {
            if (!isRecord(part) || part.type !== "tool-call") continue;
            if (typeof part.toolName !== "string") continue;
            recordModelCall(
              part.toolName,
              typeof part.toolCallId === "string" ? part.toolCallId : undefined,
            );
          }
        }
      }
      if (byId.size === 0 && byServerName.size === 0) {
        for (const message of messages) {
          if (
            !isRecord(message) ||
            message.role !== "tool" ||
            !Array.isArray(message.content)
          ) {
            continue;
          }
          for (const part of message.content) {
            if (!isRecord(part) || part.type !== "tool-result") continue;
            if (typeof part.toolName !== "string") continue;
            recordModelCall(
              part.toolName,
              typeof part.toolCallId === "string" ? part.toolCallId : undefined,
            );
          }
        }
      }
    }
  }

  if (pinnedByIndex.size === 0 && byId.size === 0 && byServerName.size === 0) {
    return toolCalls as TranscriptToolCall[];
  }

  return toolCalls.map((call, idx) => {
    const pinned = pinnedByIndex.get(idx);
    if (
      pinned &&
      call.toolCallId === undefined &&
      call.toolName === pinned.toolName
    ) {
      return { ...call, inventoryKey: pinned.key };
    }
    const byCallId =
      call.toolCallId !== undefined ? byId.get(call.toolCallId) : undefined;
    const modelKey = byCallId ?? byServerName.get(call.toolName)?.shift();
    if (!modelKey || modelKey === call.toolName) return call;
    return { ...call, inventoryKey: modelKey };
  });
}

/** Collect original catalogs only for the selected servers, without name merging. */
export function collectToolDeclarations(
  manager: MCPClientManager | undefined,
  serverIds: readonly string[],
): {
  toolDeclarations?: import("@mcpjam/sdk/predicates").TranscriptToolDeclaration[];
  declarationsCaptured: "complete" | "partial" | "absent";
  connectionKeys?: ReadonlyMap<string, string>;
} {
  if (typeof manager?.getCapturedToolDeclarations !== "function")
    return { declarationsCaptured: "absent" };
  const toolDeclarations: import("@mcpjam/sdk/predicates").TranscriptToolDeclaration[] =
    [];
  let complete = true;
  const groups = getManagerConnections(manager);
  const connectionKeys = new Map<string, string>();
  const keys = serverIds.flatMap((serverId) => {
    const group = groups?.[serverId];
    if (!group?.length) return [serverId];
    for (const { connectionId, key } of group) connectionKeys.set(connectionId, key);
    return group.map(({ key }) => key);
  });
  try {
    for (const serverKey of new Set(keys)) {
      const captured = manager.getCapturedToolDeclarations(serverKey);
      if (!captured) {
        complete = false;
        continue;
      }
      if (captured.capture !== "complete") complete = false;
      for (const tool of captured.tools) {
        toolDeclarations.push({
          serverKey,
          name: tool.name,
          ...(tool.description !== undefined
            ? { description: tool.description }
            : {}),
          ...(tool.inputSchema !== undefined
            ? { inputSchema: tool.inputSchema }
            : {}),
          ...(tool.outputSchema !== undefined
            ? { outputSchema: tool.outputSchema }
            : {}),
          ...(isRecord(tool.annotations)
            ? { annotations: tool.annotations }
            : {}),
        });
      }
    }
  } catch {
    complete = false;
  }
  return {
    toolDeclarations,
    declarationsCaptured: complete ? "complete" : "partial",
    ...(connectionKeys.size ? { connectionKeys } : {}),
  };
}

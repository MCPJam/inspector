import type { DynamicToolUIPart, ModelMessage, UIMessage } from "ai";

// Inline replacement for the @mcp-ui/client `isUIResource` predicate after
// the MCP-UI legacy renderer was removed. Matches the same shapes the trace
// viewer needs to scrub from display: an EmbeddedResource with a `ui://`
// uri, or a UIResource wrapper with `resource.uri.startsWith("ui://")`.
function isUIResourceShape(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.uri === "string" && v.uri.startsWith("ui://")) return true;
  if (v.resource && typeof v.resource === "object") {
    const r = v.resource as Record<string, unknown>;
    if (typeof r.uri === "string" && r.uri.startsWith("ui://")) return true;
  }
  return false;
}
import { buildPersistedExecutionReplay } from "./persisted-execution-replay";
import {
  extractDisplayFromToolResult,
  extractTextFromToolResult,
} from "./tool-result-text";
import { getToolServerId } from "./tool-server";
import type { TraceDisplayMode } from "./trace-display";
import { detectUIType, getUIResourceUri, UIType } from "./widget-detection";
import {
  traceToolOriginMetadata,
  traceToolOriginServerId,
} from "./trace-tool-origin";
import {
  buildTraceToolErrorLookup,
  formatTraceToolErrorLine,
  resolveTraceToolErrorDetail,
  type TraceToolErrorLookup,
} from "./trace-tool-error";
import {
  readToolResultMeta,
  readToolResultServerId,
} from "./tool-result-utils";
import type {
  OpenAiAppsCapabilities,
  ToolRenderOverride,
  ToolServerMap,
  WidgetCsp,
  WidgetPermissions,
} from "../types";

export interface TraceContentPart {
  type: string;
  text?: string;
  input?: Record<string, unknown>;
  output?: unknown;
  result?: unknown;
  error?: unknown;
  toolCallId?: string;
  toolName?: string;
  name?: string;
  parameters?: Record<string, unknown>;
  args?: Record<string, unknown>;
  isError?: boolean;
  serverId?: string;
  [key: string]: unknown;
}

export interface TraceMessage {
  role: string;
  content?: string | TraceContentPart[];
}

export type TraceSourceMessage = TraceMessage | ModelMessage;

export interface TraceWidgetSnapshot {
  toolCallId: string;
  toolName: string;
  protocol: "mcp-apps" | "openai-apps";
  serverId: string;
  resourceUri?: string;
  toolMetadata: Record<string, unknown>;
  widgetCsp?: WidgetCsp | null;
  widgetPermissions?: WidgetPermissions | null;
  widgetPermissive?: boolean;
  prefersBorder?: boolean;
  widgetHtmlUrl?: string | null;
  toolOutput?: unknown;
  /**
   * Whether the cached widget HTML was captured with the OpenAI Apps
   * SDK `window.openai` shim injected. Propagated to the renderer so
   * replay matches what the bytes contain.
   */
  injectedOpenAiCompat?: boolean;
  /**
   * Per-method `window.openai.*` capability surface the runtime was
   * configured with at capture time. Travels into the renderer so
   * replay reconstructs the same set of methods on `window.openai`
   * the original capture had. Absent for pre-feature snapshots —
   * the renderer falls back to the runtime's full ChatGPT surface
   * (matches the default at capture time).
   */
  injectedOpenAiCompatCapabilities?: OpenAiAppsCapabilities;
}

/**
 * Rebuild the tool metadata a saved snapshot implies, so detectUIType returns
 * the correct widget type. Without this, PartSwitch won't enter the widget
 * rendering path.
 */
function snapshotToolMetadata(
  protocol: unknown,
  resourceUri: unknown,
): Record<string, unknown> {
  return protocol === "mcp-apps" &&
    typeof resourceUri === "string" &&
    resourceUri
    ? { ui: { resourceUri } }
    : protocol === "openai-apps"
      ? { "openai/outputTemplate": "__cached__" }
      : {};
}

/**
 * Convert raw SharedChatWidgetSnapshot records (from Convex) into the
 * TraceWidgetSnapshot shape used by the trace viewer adapter.
 */
export function snapshotsToTraceWidgetSnapshots(
  snapshots: Array<{
    toolCallId: string;
    toolName: string;
    serverId: string;
    uiType: "mcp-apps" | "openai-apps";
    resourceUri?: string;
    widgetCsp: WidgetCsp | null;
    widgetPermissions: WidgetPermissions | null;
    widgetPermissive: boolean;
    prefersBorder: boolean;
    widgetHtmlUrl?: string | null;
    toolOutput?: unknown;
    injectedOpenAiCompat?: boolean;
    injectedOpenAiCompatCapabilities?: OpenAiAppsCapabilities;
  }>,
): TraceWidgetSnapshot[] {
  return snapshots.map((snap) => {
    const toolMetadata = snapshotToolMetadata(snap.uiType, snap.resourceUri);

    return {
      toolCallId: snap.toolCallId,
      toolName: snap.toolName,
      protocol: snap.uiType,
      serverId: snap.serverId,
      resourceUri: snap.resourceUri,
      toolMetadata,
      widgetCsp: snap.widgetCsp,
      widgetPermissions: snap.widgetPermissions,
      widgetPermissive: snap.widgetPermissive,
      prefersBorder: snap.prefersBorder,
      widgetHtmlUrl: snap.widgetHtmlUrl,
      toolOutput: snap.toolOutput,
      injectedOpenAiCompat: snap.injectedOpenAiCompat,
      injectedOpenAiCompatCapabilities: snap.injectedOpenAiCompatCapabilities,
    };
  });
}

/**
 * Build toolRenderOverrides directly from TraceWidgetSnapshot[].
 * Used when loading a persisted session where we have snapshots
 * but don't need the full adaptTraceToUiMessages pipeline.
 *
 * When `preferLiveWhenPossible` is set, snapshots that have enough information
 * to live-fetch (mcp-apps with a real `resourceUri`) get `liveFetchPreferred:
 * true` so the renderer attempts the live MCP Apps path first and only falls
 * back to the cached snapshot HTML if live fetch fails (e.g., the server is
 * no longer connected). The cached URL is preserved as the fallback. OpenAI
 * Apps snapshots (whose `toolMetadata["openai/outputTemplate"]` is
 * `"__cached__"`) and mcp-apps snapshots missing `resourceUri` cannot
 * live-fetch, so they stay on the cached path unconditionally.
 */
export function buildToolRenderOverridesFromSnapshots(
  snapshots: TraceWidgetSnapshot[],
  options: { preferLiveWhenPossible?: boolean } = {},
): Record<string, ToolRenderOverride> {
  const preferLive = options.preferLiveWhenPossible ?? false;
  const overrides: Record<string, ToolRenderOverride> = {};
  for (const snap of snapshots) {
    const canLiveFetch =
      preferLive && snap.protocol === "mcp-apps" && !!snap.resourceUri;
    const cachedWidgetHtmlUrl = snap.widgetHtmlUrl ?? undefined;
    const replay = buildPersistedExecutionReplay({
      protocol: snap.protocol,
      toolCallId: snap.toolCallId,
      toolName: snap.toolName,
      toolOutput: snap.toolOutput,
      toolState: "output-available",
      serverId: snap.serverId,
      isOffline: !!cachedWidgetHtmlUrl,
      cachedWidgetHtmlUrl,
      liveFetchPreferred: canLiveFetch,
      resourceUri: snap.resourceUri,
      toolMetadata: snap.toolMetadata,
      widgetCsp: snap.widgetCsp as any,
      widgetPermissions: snap.widgetPermissions as any,
      widgetPermissive: snap.widgetPermissive,
      prefersBorder: snap.prefersBorder,
      injectedOpenAiCompat: snap.injectedOpenAiCompat,
      injectedOpenAiCompatCapabilities: snap.injectedOpenAiCompatCapabilities,
    });
    overrides[snap.toolCallId] = replay.renderOverride;
  }
  return overrides;
}

/**
 * Structural trace input consumed by `adaptTraceToUiMessages` — only the
 * `messages` and `widgetSnapshots` it actually reads. Hosts may pass a richer
 * envelope (e.g. the inspector's `TraceEnvelope`, which adds eval spans /
 * browser artifacts); the extra fields are tolerated via the index signature
 * and ignored here. Keeps the package free of eval-domain types.
 */
export interface TraceInput {
  traceVersion?: 1;
  messages?: TraceSourceMessage[];
  widgetSnapshots?: TraceWidgetSnapshot[];
  traceStartedAtMs?: number;
  traceEndedAtMs?: number;
  [key: string]: unknown;
}

export interface AdaptedTraceResult {
  messages: UIMessage[];
  toolRenderOverrides: Record<string, ToolRenderOverride>;
  uiMessageSourceRanges: Record<
    string,
    { startIndex: number; endIndex: number }
  >;
  sourceMessageIndexToUiMessageIds: Record<number, string[]>;
  sourceMessageIndexToFocusUiMessageId: Record<number, string>;
}

type ToolResultDisplay = "sibling-text" | "attached-to-tool" | "tool-card";
type ToolResultDisplayPolicy =
  | ToolResultDisplay
  | ((toolCallId: string) => ToolResultDisplay);
type TraceDisplayAttachment =
  | { kind: "text"; text: string; mode: "markdown" }
  | {
      kind: "json";
      value: unknown;
      text: string;
      mode: "json-markdown";
    };

interface TraceToolResultEntry {
  part: TraceContentPart;
  messageIndex: number;
  partIndex: number;
}

interface AdaptedUiMessage {
  message: UIMessage;
  sourceRange: {
    startIndex: number;
    endIndex: number;
  };
  focusSourceIndices?: number[];
}

const EMPTY_TOOL_METADATA: Record<string, unknown> = {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function unwrapTraceToolOutput(output: unknown): unknown {
  if (!isRecord(output)) return output;
  if (!("type" in output) || !("value" in output)) return output;
  return output.value;
}

function attachServerId<T>(value: T, serverId?: string): T {
  if (!serverId || !isRecord(value) || typeof value._serverId === "string") {
    return value;
  }

  return {
    ...value,
    _serverId: serverId,
  } as T;
}

function isWidgetUiType(uiType: UIType | null): boolean {
  return (
    uiType === UIType.OPENAI_SDK ||
    uiType === UIType.MCP_APPS ||
    uiType === UIType.OPENAI_SDK_AND_MCP_APPS
  );
}

function isUiResourceLike(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (isUIResourceShape(value)) return true;
  const resource = value.resource;
  return isRecord(resource) && typeof resource.uri === "string";
}

function scrubUiResourceContent(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map((item) => scrubUiResourceContent(item))
      .filter((item) => item !== undefined);
  }

  if (!isRecord(value)) return value;
  if (isUiResourceLike(value)) return undefined;

  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "_meta" || key === "_serverId") continue;
    if (key === "resource" && isUiResourceLike({ resource: entry })) continue;

    const scrubbed = scrubUiResourceContent(entry);
    if (scrubbed !== undefined) {
      next[key] = scrubbed;
    }
  }

  return next;
}

function toMarkdownJson(value: unknown): string | null {
  if (value === undefined) return null;

  try {
    return `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
  } catch {
    return `\`\`\`\n${String(value)}\n\`\`\``;
  }
}

function resolveTraceMessages(
  trace: TraceInput | TraceSourceMessage | TraceSourceMessage[] | null,
) {
  let messages: TraceSourceMessage[] = [];
  let widgetSnapshots: TraceWidgetSnapshot[] = [];

  if (Array.isArray(trace)) {
    messages = trace;
  } else if (
    isRecord(trace) &&
    "messages" in trace &&
    Array.isArray(trace.messages)
  ) {
    messages = trace.messages as TraceSourceMessage[];
    if ("widgetSnapshots" in trace && Array.isArray(trace.widgetSnapshots)) {
      // Eval trace envelopes carry `protocol` + `resourceUri` but no
      // `toolMetadata`; rebuild it the same way snapshotsToTraceWidgetSnapshots
      // does so the saved App is recognised as a widget. When nothing can be
      // rebuilt, leave it unset so readers still fall back to the tool's live
      // or streamed metadata.
      widgetSnapshots = (trace.widgetSnapshots as TraceWidgetSnapshot[]).map(
        (snapshot) => {
          if (!isRecord(snapshot) || isRecord(snapshot.toolMetadata))
            return snapshot;
          const toolMetadata = snapshotToolMetadata(
            snapshot.protocol,
            snapshot.resourceUri,
          );
          return Object.keys(toolMetadata).length > 0
            ? { ...snapshot, toolMetadata }
            : snapshot;
        },
      );
    }
  } else if (isRecord(trace) && typeof trace.role === "string") {
    messages = [trace as unknown as TraceSourceMessage];
  }

  return { messages, widgetSnapshots };
}

function normalizeMessageContent(
  message: TraceSourceMessage,
): TraceContentPart[] {
  if (typeof message.content === "string") {
    return [
      {
        type: "text",
        text: message.content,
      },
    ];
  }

  if (!Array.isArray(message.content)) return [];
  return message.content.filter(
    (part): part is TraceContentPart =>
      !!part && typeof part === "object" && typeof part.type === "string",
  );
}

function getToolName(part: TraceContentPart): string {
  const toolName = part.toolName ?? part.name;
  return typeof toolName === "string" && toolName.trim() ? toolName : "Tool";
}

function getToolInput(part: TraceContentPart): Record<string, unknown> {
  const input = part.input ?? part.parameters ?? part.args ?? {};
  return isRecord(input) ? input : {};
}

function isInternalScreenshotPart(
  part: TraceContentPart,
  internalScreenshotToolCallIds: ReadonlySet<string>,
): boolean {
  if (
    (part.type !== "tool-call" && part.type !== "tool-result") ||
    getToolName(part) !== "computer" ||
    typeof part.toolCallId !== "string" ||
    !internalScreenshotToolCallIds.has(part.toolCallId)
  ) {
    return false;
  }

  // An orphan result has no paired call to tell us which computer action ran.
  const input = getToolInput(part);
  return (
    input.action === "screenshot" &&
    Object.keys(input).length === 1
  );
}

function getUnambiguousInternalScreenshotToolCallIds(
  messages: TraceSourceMessage[],
  internalScreenshotToolCallIds: ReadonlySet<string>,
): Set<string> {
  const toolCallIdCounts = new Map<string, number>();
  const externalToolResultIds = new Set<string>();

  for (const message of messages) {
    for (const part of normalizeMessageContent(message)) {
      const { toolCallId } = part;
      if (
        typeof toolCallId !== "string" ||
        !internalScreenshotToolCallIds.has(toolCallId)
      ) {
        continue;
      }

      if (part.type === "tool-call") {
        toolCallIdCounts.set(
          toolCallId,
          (toolCallIdCounts.get(toolCallId) ?? 0) + 1,
        );
      }

      if (
        part.type === "tool-result" &&
        ((typeof part.serverId === "string" && part.serverId.length > 0) ||
          !!readToolResultServerId(getToolResultPayload(part)))
      ) {
        externalToolResultIds.add(toolCallId);
      }
    }
  }

  return new Set(
    [...internalScreenshotToolCallIds].filter(
      (toolCallId) =>
        (toolCallIdCounts.get(toolCallId) ?? 0) <= 1 &&
        !externalToolResultIds.has(toolCallId),
    ),
  );
}

function getToolResultPayload(part: TraceContentPart): unknown {
  if (part.output !== undefined) {
    const unwrappedOutput = unwrapTraceToolOutput(part.output);
    return attachServerId(
      unwrappedOutput,
      typeof part.serverId === "string" ? part.serverId : undefined,
    );
  }

  if (part.result !== undefined) {
    return attachServerId(
      part.result,
      typeof part.serverId === "string" ? part.serverId : undefined,
    );
  }

  return undefined;
}

function getToolResultDisplayValue(
  part: TraceContentPart | undefined,
): unknown {
  if (!part) return undefined;
  if (part.result !== undefined) return part.result;
  return unwrapTraceToolOutput(part.output);
}

function getToolErrorText(
  part: TraceContentPart | undefined,
): string | undefined {
  if (!part) return undefined;
  const displayValue = getToolResultDisplayValue(part);

  if (typeof part.error === "string" && part.error.trim()) {
    return part.error.trim();
  }

  if (isRecord(part.error) && typeof part.error.message === "string") {
    return part.error.message;
  }

  if (isRecord(part.output) && part.output.type === "error-text") {
    return typeof part.output.value === "string"
      ? part.output.value
      : "Tool error";
  }

  if (isRecord(part.result) && part.result.isError === true) {
    const extracted = extractTextFromToolResult(displayValue);
    return extracted ?? "Tool error";
  }

  if (
    isRecord(part.output) &&
    isRecord(part.output.value) &&
    part.output.value.isError === true
  ) {
    const extracted = extractTextFromToolResult(displayValue);
    return extracted ?? "Tool error";
  }

  if (part.isError) {
    const extracted = extractTextFromToolResult(displayValue);
    return extracted ?? "Tool error";
  }

  return undefined;
}

function buildSyntheticToolCallId(
  messageIndex: number,
  partIndex: number,
  toolName: string,
) {
  return `trace-tool-${messageIndex}-${partIndex}-${toolName}`;
}

function createResultBuckets(entries: TraceToolResultEntry[]) {
  const keyed = new Map<string, TraceToolResultEntry[]>();
  const unkeyed: TraceToolResultEntry[] = [];

  for (const entry of entries) {
    const toolCallId = entry.part.toolCallId;
    if (typeof toolCallId === "string" && toolCallId) {
      const bucket = keyed.get(toolCallId) ?? [];
      bucket.push(entry);
      keyed.set(toolCallId, bucket);
    } else {
      unkeyed.push(entry);
    }
  }

  return { keyed, unkeyed };
}

function claimMatchingResult(
  resultBuckets: ReturnType<typeof createResultBuckets>,
  toolCallId: string,
  prefersUnkeyedFallback: boolean,
) {
  const keyedBucket = resultBuckets.keyed.get(toolCallId);
  if (keyedBucket && keyedBucket.length > 0) {
    return keyedBucket.shift();
  }

  if (prefersUnkeyedFallback) {
    return resultBuckets.unkeyed.shift();
  }

  return undefined;
}

function getRemainingResults(
  resultBuckets: ReturnType<typeof createResultBuckets>,
) {
  const keyed = [...resultBuckets.keyed.values()].flat();
  return [...keyed, ...resultBuckets.unkeyed];
}

function shouldAttemptWidgetReplay(params: {
  toolName: string;
  toolCallId: string;
  rawToolOutput: unknown;
  toolsMetadata: Record<string, Record<string, any>>;
  toolServerMap: ToolServerMap;
  connectedServerIds: Set<string>;
  widgetSnapshotMap: Map<string, TraceWidgetSnapshot>;
  originServerId?: string;
}) {
  const snapshot = params.widgetSnapshotMap.get(params.toolCallId);
  const streamedToolMetadata = readToolResultMeta(params.rawToolOutput);
  const effectiveToolMetadata =
    snapshot?.toolMetadata ??
    params.toolsMetadata[params.toolName] ??
    streamedToolMetadata;
  const effectiveUiType = detectUIType(
    effectiveToolMetadata,
    params.rawToolOutput,
  );
  const effectiveServerId =
    snapshot?.serverId ??
    getToolServerId(params.toolName, params.toolServerMap) ??
    readToolResultServerId(params.rawToolOutput) ??
    params.originServerId;
  const effectiveResourceUri =
    snapshot?.resourceUri ??
    getUIResourceUri(effectiveUiType, effectiveToolMetadata);

  return Boolean(
    effectiveServerId &&
    effectiveResourceUri &&
    isWidgetUiType(effectiveUiType) &&
    params.connectedServerIds.has(effectiveServerId),
  );
}

function createReplayOverride(
  snapshot: TraceWidgetSnapshot,
  toolInput: Record<string, unknown>,
  toolOutput: unknown,
) {
  const replayToolOutput = snapshot.toolOutput ?? toolOutput;
  return buildPersistedExecutionReplay({
    protocol: snapshot.protocol,
    toolCallId: snapshot.toolCallId,
    toolName: snapshot.toolName,
    toolInput,
    toolOutput: replayToolOutput,
    toolState: "output-available",
    toolMetadata: snapshot.toolMetadata,
    serverId: snapshot.serverId,
    isOffline: true,
    cachedWidgetHtmlUrl: snapshot.widgetHtmlUrl ?? undefined,
    resourceUri: snapshot.resourceUri,
    widgetCsp: snapshot.widgetCsp as any,
    widgetPermissions: snapshot.widgetPermissions as any,
    widgetPermissive: snapshot.widgetPermissive,
    prefersBorder: snapshot.prefersBorder,
    injectedOpenAiCompat: snapshot.injectedOpenAiCompat,
    injectedOpenAiCompatCapabilities: snapshot.injectedOpenAiCompatCapabilities,
  }).renderOverride;
}

function createLiveSnapshotOverride(snapshot: TraceWidgetSnapshot) {
  return {
    serverId: snapshot.serverId,
    toolOutput: snapshot.toolOutput,
    resourceUri: snapshot.resourceUri,
    toolMetadata: snapshot.toolMetadata,
    widgetCsp: snapshot.widgetCsp as any,
    widgetPermissions: snapshot.widgetPermissions as any,
    widgetPermissive: snapshot.widgetPermissive,
    prefersBorder: snapshot.prefersBorder,
    injectedOpenAiCompat: snapshot.injectedOpenAiCompat,
    injectedOpenAiCompatCapabilities: snapshot.injectedOpenAiCompatCapabilities,
  } satisfies ToolRenderOverride;
}

function getTraceDisplayAttachment(params: {
  displayedOutput: unknown;
  adaptedOutput: unknown;
  canReplayWidget: boolean;
}): TraceDisplayAttachment | null {
  const display = extractDisplayFromToolResult(params.displayedOutput);
  if (display?.kind === "text") {
    return {
      kind: "text",
      text: display.text,
      mode: "markdown",
    };
  }
  if (display?.kind === "json") {
    return {
      kind: "json",
      value: display.value,
      text: toMarkdownJson(display.value) ?? "",
      mode: "json-markdown",
    };
  }

  if (params.canReplayWidget) {
    return null;
  }

  const jsonMarkdown = toMarkdownJson(params.adaptedOutput);
  if (!jsonMarkdown) {
    return null;
  }

  return {
    kind: "json",
    value: params.adaptedOutput,
    text: jsonMarkdown,
    mode: "json-markdown",
  };
}

function buildToolParts(params: {
  toolCall: TraceContentPart;
  matchedResult?: TraceContentPart;
  messageIndex: number;
  partIndex: number;
  widgetSnapshotMap: Map<string, TraceWidgetSnapshot>;
  toolsMetadata: Record<string, Record<string, any>>;
  toolServerMap: ToolServerMap;
  connectedServerIds: Set<string>;
  toolRenderOverrides: Record<string, ToolRenderOverride>;
  toolResultDisplay: ToolResultDisplayPolicy;
  toolErrorLookup?: TraceToolErrorLookup;
}): UIMessage["parts"] {
  const toolName = getToolName(params.toolCall);
  const toolInput = getToolInput(params.toolCall);
  const toolCallId =
    params.toolCall.toolCallId ??
    params.matchedResult?.toolCallId ??
    buildSyntheticToolCallId(params.messageIndex, params.partIndex, toolName);
  const toolResultDisplay = typeof params.toolResultDisplay === "function"
    ? params.toolResultDisplay(toolCallId)
    : params.toolResultDisplay;
  const rawToolOutput = getToolResultPayload(
    params.matchedResult ?? params.toolCall,
  );
  const displayedOutput = getToolResultDisplayValue(params.matchedResult);
  const errorText = getToolErrorText(params.matchedResult);
  const isError = !!errorText;
  const snapshot = params.widgetSnapshotMap.get(toolCallId);
  const liveToolMetadata = params.toolsMetadata[toolName];
  const streamedToolMeta = readToolResultMeta(rawToolOutput);
  const effectiveToolMeta =
    snapshot?.toolMetadata ?? liveToolMetadata ?? streamedToolMeta;
  const widgetUiType = detectUIType(effectiveToolMeta, rawToolOutput);
  const originServerId = traceToolOriginServerId(
    params.toolCall,
    params.matchedResult,
  );
  const canReplayWidget =
    !isError &&
    !!params.matchedResult &&
    shouldAttemptWidgetReplay({
      toolName,
      toolCallId,
      rawToolOutput,
      toolsMetadata: params.toolsMetadata,
      toolServerMap: params.toolServerMap,
      connectedServerIds: params.connectedServerIds,
      widgetSnapshotMap: params.widgetSnapshotMap,
      originServerId,
    });

  let adaptedOutput = rawToolOutput;
  if (!isError && snapshot?.widgetHtmlUrl) {
    // Always use cached offline replay when snapshot has pre-bundled HTML
    params.toolRenderOverrides[toolCallId] = createReplayOverride(
      snapshot,
      toolInput,
      rawToolOutput,
    );
  } else if (canReplayWidget) {
    if (snapshot) {
      params.toolRenderOverrides[toolCallId] = {
        ...createLiveSnapshotOverride(snapshot),
        ...(params.toolRenderOverrides[toolCallId] ?? {}),
      };
    }
  } else if (!isError && isWidgetUiType(widgetUiType)) {
    // No replay possible — scrub widget metadata to prevent broken iframe
    adaptedOutput = scrubUiResourceContent(rawToolOutput);
    params.toolRenderOverrides[toolCallId] = {
      ...(params.toolRenderOverrides[toolCallId] ?? {}),
      toolMetadata: EMPTY_TOOL_METADATA,
    };
  }

  const traceDisplayAttachment =
    toolResultDisplay !== "tool-card" && !isError && params.matchedResult
      ? getTraceDisplayAttachment({
          displayedOutput,
          adaptedOutput,
          canReplayWidget,
        })
      : null;

  const parts: UIMessage["parts"] = [];
  const toolPart: DynamicToolUIPart & {
    traceDisplayText?: string;
    traceDisplayMode?: TraceDisplayMode;
  } = isError
    ? {
        type: "dynamic-tool",
        toolCallId,
        toolName,
        state: "output-error",
        input: toolInput,
        errorText,
      }
    : params.matchedResult
      ? {
          type: "dynamic-tool",
          toolCallId,
          toolName,
          state: "output-available",
          input: toolInput,
          output: adaptedOutput,
        }
      : {
          type: "dynamic-tool",
          toolCallId,
          toolName,
          state: "input-available",
          input: toolInput,
        };
  if (
    toolResultDisplay === "attached-to-tool" &&
    traceDisplayAttachment
  ) {
    toolPart.traceDisplayText = traceDisplayAttachment.text;
    toolPart.traceDisplayMode = traceDisplayAttachment.mode;
  }
  const errorDetail = isError
    ? resolveTraceToolErrorDetail(
        toolCallId,
        originServerId,
        params.toolErrorLookup,
      )
    : undefined;
  Object.assign(
    toolPart,
    traceToolOriginMetadata(originServerId, errorDetail),
  );
  parts.push(toolPart);

  if (isError) {
    if (toolResultDisplay !== "tool-card") {
      parts.push({
        type: "text",
        text: formatTraceToolErrorLine(errorText, errorDetail),
      });
    }
    return parts;
  }

  if (!params.matchedResult) {
    return parts;
  }

  if (
    toolResultDisplay === "attached-to-tool" ||
    toolResultDisplay === "tool-card"
  ) {
    return parts;
  }

  if (traceDisplayAttachment) {
    if (traceDisplayAttachment.kind === "json") {
      parts.push({
        type: "data-result",
        data: traceDisplayAttachment.value,
      } as any);
    } else {
      parts.push({
        type: "text",
        text: traceDisplayAttachment.text,
      });
    }
  }

  return parts;
}

function adaptTracePart(
  part: TraceContentPart,
): UIMessage["parts"][number] | null {
  if (part.type === "tool-call" || part.type === "tool-result") {
    return null;
  }

  if (part.type === "text" && typeof part.text !== "string") {
    return null;
  }

  return part as UIMessage["parts"][number];
}

function buildAssistantMessage(params: {
  message: TraceSourceMessage;
  messageIndex: number;
  toolMessages: TraceSourceMessage[];
  widgetSnapshotMap: Map<string, TraceWidgetSnapshot>;
  toolsMetadata: Record<string, Record<string, any>>;
  toolServerMap: ToolServerMap;
  connectedServerIds: Set<string>;
  toolRenderOverrides: Record<string, ToolRenderOverride>;
  toolResultDisplay: ToolResultDisplayPolicy;
  internalScreenshotToolCallIds?: ReadonlySet<string>;
  toolErrorLookup?: TraceToolErrorLookup;
}): { message: AdaptedUiMessage; extraMessages: AdaptedUiMessage[] } {
  const assistantParts = normalizeMessageContent(params.message);
  const toolResultEntries = params.toolMessages.flatMap(
    (toolMessage, toolMessageOffset) =>
      normalizeMessageContent(toolMessage)
        .map((part, partIndex) => ({
          part,
          messageIndex: params.messageIndex + toolMessageOffset + 1,
          partIndex,
        }))
        .filter((entry) => entry.part.type === "tool-result"),
  );
  const resultBuckets = createResultBuckets(toolResultEntries);
  const parts: UIMessage["parts"] = [];
  const focusSourceIndices = new Set<number>([params.messageIndex]);

  assistantParts.forEach((part, partIndex) => {
    if (part.type === "tool-call") {
      const toolCallId =
        part.toolCallId ??
        buildSyntheticToolCallId(
          params.messageIndex,
          partIndex,
          getToolName(part),
        );
      const matchedResultEntry = claimMatchingResult(
        resultBuckets,
        toolCallId,
        !part.toolCallId,
      );
      if (
        params.internalScreenshotToolCallIds &&
        isInternalScreenshotPart(part, params.internalScreenshotToolCallIds) &&
        matchedResultEntry &&
        !getToolErrorText(matchedResultEntry.part)
      ) {
        return;
      }
      if (matchedResultEntry) {
        focusSourceIndices.add(matchedResultEntry.messageIndex);
      }
      const matchedResult = matchedResultEntry?.part;

      const toolCallWithId = part.toolCallId ? part : { ...part, toolCallId };

      parts.push(
        ...buildToolParts({
          toolCall: toolCallWithId,
          matchedResult,
          messageIndex: params.messageIndex,
          partIndex,
          widgetSnapshotMap: params.widgetSnapshotMap,
          toolsMetadata: params.toolsMetadata,
          toolServerMap: params.toolServerMap,
          connectedServerIds: params.connectedServerIds,
          toolRenderOverrides: params.toolRenderOverrides,
          toolResultDisplay: params.toolResultDisplay,
          toolErrorLookup: params.toolErrorLookup,
        }),
      );
      return;
    }

    const adaptedPart = adaptTracePart(part);
    if (adaptedPart) {
      parts.push(adaptedPart);
    }
  });

  const remainingResults = getRemainingResults(resultBuckets);
  const extraMessages = remainingResults
    .filter(
      (entry) =>
        !params.internalScreenshotToolCallIds ||
        !isInternalScreenshotPart(
          entry.part,
          params.internalScreenshotToolCallIds,
        ) ||
        !!getToolErrorText(entry.part),
    )
    .map((entry, orphanIndex) => {
      const toolName = getToolName(entry.part);
      const toolCallId =
        entry.part.toolCallId ??
        buildSyntheticToolCallId(
          entry.messageIndex,
          entry.partIndex,
          `${toolName}-${orphanIndex}`,
        );
      const syntheticToolCall: TraceContentPart = {
        type: "tool-call",
        toolCallId,
        toolName,
        input: {},
      };

      return {
        message: {
          id: `trace-assistant-orphan-${entry.messageIndex}-${entry.partIndex}`,
          role: "assistant",
          parts: buildToolParts({
            toolCall: syntheticToolCall,
            matchedResult: {
              ...entry.part,
              toolCallId,
              toolName,
            },
            messageIndex: entry.messageIndex,
            partIndex: entry.partIndex,
            widgetSnapshotMap: params.widgetSnapshotMap,
            toolsMetadata: params.toolsMetadata,
            toolServerMap: params.toolServerMap,
            connectedServerIds: params.connectedServerIds,
            toolRenderOverrides: params.toolRenderOverrides,
            toolResultDisplay: params.toolResultDisplay,
            toolErrorLookup: params.toolErrorLookup,
          }),
        } satisfies UIMessage,
        sourceRange: {
          startIndex: entry.messageIndex,
          endIndex: entry.messageIndex,
        },
        focusSourceIndices: [entry.messageIndex],
      } satisfies AdaptedUiMessage;
    });

  return {
    message: {
      message: {
        id: `trace-${params.message.role}-${params.messageIndex}`,
        role: "assistant",
        parts,
      },
      sourceRange: {
        startIndex: params.messageIndex,
        endIndex: params.messageIndex + params.toolMessages.length,
      },
      focusSourceIndices: [...focusSourceIndices],
    },
    extraMessages,
  };
}

function buildUserMessage(
  message: TraceSourceMessage,
  messageIndex: number,
): AdaptedUiMessage {
  const parts = normalizeMessageContent(message)
    .map((part) => adaptTracePart(part))
    .filter((part): part is NonNullable<typeof part> => Boolean(part));

  return {
    message: {
      id: `trace-user-${messageIndex}`,
      role: "user",
      parts,
    },
    sourceRange: {
      startIndex: messageIndex,
      endIndex: messageIndex,
    },
    focusSourceIndices: [messageIndex],
  };
}

function buildOrphanToolMessages(params: {
  toolMessages: TraceSourceMessage[];
  startIndex: number;
  widgetSnapshotMap: Map<string, TraceWidgetSnapshot>;
  toolsMetadata: Record<string, Record<string, any>>;
  toolServerMap: ToolServerMap;
  connectedServerIds: Set<string>;
  toolRenderOverrides: Record<string, ToolRenderOverride>;
  toolResultDisplay: ToolResultDisplayPolicy;
  internalScreenshotToolCallIds?: ReadonlySet<string>;
  toolErrorLookup?: TraceToolErrorLookup;
}) {
  return params.toolMessages.flatMap((message, messageOffset) =>
    normalizeMessageContent(message).flatMap((part, partIndex) => {
      if (part.type !== "tool-result") return [];
      if (
        params.internalScreenshotToolCallIds &&
        isInternalScreenshotPart(part, params.internalScreenshotToolCallIds) &&
        !getToolErrorText(part)
      ) {
        return [];
      }
      const toolName = getToolName(part);
      const toolCallId =
        part.toolCallId ??
        buildSyntheticToolCallId(
          params.startIndex + messageOffset,
          partIndex,
          toolName,
        );

      return [
        {
          message: {
            id: `trace-assistant-orphan-${params.startIndex + messageOffset}-${partIndex}`,
            role: "assistant",
            parts: buildToolParts({
              toolCall: {
                type: "tool-call",
                toolCallId,
                toolName,
                input: {},
              },
              matchedResult: {
                ...part,
                toolCallId,
                toolName,
              },
              messageIndex: params.startIndex + messageOffset,
              partIndex,
              widgetSnapshotMap: params.widgetSnapshotMap,
              toolsMetadata: params.toolsMetadata,
              toolServerMap: params.toolServerMap,
              connectedServerIds: params.connectedServerIds,
              toolRenderOverrides: params.toolRenderOverrides,
              toolResultDisplay: params.toolResultDisplay,
              toolErrorLookup: params.toolErrorLookup,
            }),
          } satisfies UIMessage,
          sourceRange: {
            startIndex: params.startIndex + messageOffset,
            endIndex: params.startIndex + messageOffset,
          },
          focusSourceIndices: [params.startIndex + messageOffset],
        } satisfies AdaptedUiMessage,
      ];
    }),
  );
}

export function adaptTraceToUiMessages(params: {
  trace: TraceInput | TraceSourceMessage | TraceSourceMessage[] | null;
  toolsMetadata?: Record<string, Record<string, any>>;
  toolServerMap?: ToolServerMap;
  connectedServerIds?: string[];
  toolResultDisplay?: ToolResultDisplayPolicy;
  internalScreenshotToolCallIds?: ReadonlySet<string>;
}): AdaptedTraceResult {
  const { messages, widgetSnapshots } = resolveTraceMessages(params.trace);
  const internalScreenshotToolCallIds = params.internalScreenshotToolCallIds
    ? getUnambiguousInternalScreenshotToolCallIds(
        messages,
        params.internalScreenshotToolCallIds,
      )
    : undefined;
  const widgetSnapshotMap = new Map(
    widgetSnapshots.map((snapshot) => [snapshot.toolCallId, snapshot]),
  );
  const toolErrorLookup = buildTraceToolErrorLookup(params.trace);
  const toolRenderOverrides: Record<string, ToolRenderOverride> = {};
  const uiMessages: UIMessage[] = [];
  const uiMessageSourceRanges: Record<
    string,
    { startIndex: number; endIndex: number }
  > = {};
  const sourceMessageIndexToUiMessageIds: Record<number, string[]> = {};
  const sourceMessageIndexToFocusUiMessageId: Record<number, string> = {};
  const toolsMetadata = params.toolsMetadata ?? {};
  const toolServerMap = params.toolServerMap ?? {};
  const connectedServerIds = new Set(params.connectedServerIds ?? []);
  const toolResultDisplay = params.toolResultDisplay ?? "sibling-text";

  function recordUiMessage(entry: AdaptedUiMessage): void {
    uiMessages.push(entry.message);
    uiMessageSourceRanges[entry.message.id] = entry.sourceRange;
    for (
      let sourceIndex = entry.sourceRange.startIndex;
      sourceIndex <= entry.sourceRange.endIndex;
      sourceIndex += 1
    ) {
      sourceMessageIndexToUiMessageIds[sourceIndex] ??= [];
      sourceMessageIndexToUiMessageIds[sourceIndex]!.push(entry.message.id);
    }
    for (const sourceIndex of entry.focusSourceIndices ?? []) {
      sourceMessageIndexToFocusUiMessageId[sourceIndex] = entry.message.id;
    }
  }

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];

    if (message.role === "user") {
      recordUiMessage(buildUserMessage(message, index));
      continue;
    }

    if (message.role === "assistant") {
      const toolMessages: TraceSourceMessage[] = [];
      let nextIndex = index + 1;
      while (messages[nextIndex]?.role === "tool") {
        toolMessages.push(messages[nextIndex]);
        nextIndex += 1;
      }

      const adaptedAssistant = buildAssistantMessage({
        message,
        messageIndex: index,
        toolMessages,
        widgetSnapshotMap,
        toolsMetadata,
        toolServerMap,
        connectedServerIds,
        toolRenderOverrides,
        toolResultDisplay,
        internalScreenshotToolCallIds,
        toolErrorLookup,
      });
      if (
        internalScreenshotToolCallIds === undefined ||
        adaptedAssistant.message.message.parts.length > 0
      ) {
        recordUiMessage(adaptedAssistant.message);
      }
      adaptedAssistant.extraMessages.forEach((entry) => recordUiMessage(entry));
      index = nextIndex - 1;
      continue;
    }

    if (message.role === "tool") {
      const toolMessages: TraceSourceMessage[] = [];
      let nextIndex = index;
      while (messages[nextIndex]?.role === "tool") {
        toolMessages.push(messages[nextIndex]);
        nextIndex += 1;
      }

      buildOrphanToolMessages({
        toolMessages,
        startIndex: index,
        widgetSnapshotMap,
        toolsMetadata,
        toolServerMap,
        connectedServerIds,
        toolRenderOverrides,
        toolResultDisplay,
        internalScreenshotToolCallIds,
        toolErrorLookup,
      }).forEach((entry) => recordUiMessage(entry));
      index = nextIndex - 1;
    }
  }

  return {
    messages: uiMessages,
    toolRenderOverrides,
    uiMessageSourceRanges,
    sourceMessageIndexToUiMessageIds,
    sourceMessageIndexToFocusUiMessageId,
  };
}

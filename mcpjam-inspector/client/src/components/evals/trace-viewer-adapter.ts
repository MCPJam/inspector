import { approvalNotes, swarmApprovalNotes } from "./swarm-approval-notes";
import type {
  LiveChatTraceTurnSummary,
  LiveChatTraceTurnEvent,
  PersistedRequestPayloadEntry,
} from "@/shared/live-chat-trace";
import type { HarnessModelRequestAtPrompt } from "@/shared/harness-model-request";
// Inspector boundary shim over @mcpjam/chat-ui/trace.
//
// The Tier-A-compatible trace/replay adaptation LOGIC is single-sourced in the
// package. This module keeps two inspector-specific concerns at the boundary so
// chat-ui stays free of eval-domain and MCP-Apps-SDK type dependencies:
//   1. `TraceEnvelope` — the inspector's richer envelope (eval spans + browser
//      render artifacts). The package adapter only reads `messages` /
//      `widgetSnapshots`, so the envelope is structurally compatible with the
//      package's `TraceInput`.
//   2. The package returns placeholder widget/CSP types on `ToolRenderOverride`;
//      we bridge those back to the inspector's real MCP-Apps SDK types so
//      interactive consumers (TranscriptThread, live chat, Views) keep their
//      types. The read-only paths never read those widget fields, so the cast is
//      safe here.
import {
  adaptTraceToUiMessages as adaptTraceToUiMessagesImpl,
  buildToolRenderOverridesFromSnapshots as buildToolRenderOverridesFromSnapshotsImpl,
  type AdaptedTraceResult as PackageAdaptedTraceResult,
  type TraceMessage,
  type TraceSourceMessage,
  type TraceWidgetSnapshot,
} from "@mcpjam/chat-ui/trace";
import type { ToolRenderOverride } from "@/components/chat-v2/thread/tool-render-overrides";
import type { ToolServerMap } from "@/lib/apis/mcp-tools-api";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceVideoMeta,
  EvalTraceSpan,
  EvalTraceWidgetRenderObservationView,
} from "@/shared/eval-trace";

export { snapshotsToTraceWidgetSnapshots } from "@mcpjam/chat-ui/trace";
export type {
  TraceContentPart,
  TraceMessage,
  TraceSourceMessage,
  TraceWidgetSnapshot,
} from "@mcpjam/chat-ui/trace";

type ToolResultDisplay = "sibling-text" | "attached-to-tool" | "tool-card";

/**
 * Inspector trace envelope: the package's structural trace input plus
 * eval-domain spans / browser-render artifacts. Kept inspector-side so chat-ui
 * stays free of eval-domain types.
 */
export interface TraceEnvelope {
  projectedMessages?: true;
  requestPayloads?: PersistedRequestPayloadEntry[];
  requestPayloadsJson?: string;
  /** Saved requests exist for this session but did not load. */
  requestPayloadsError?: string;
  /** Saved requests are still loading. */
  requestPayloadsPending?: true;
  traceVersion?: 1;
  messages?: TraceSourceMessage[];
  widgetSnapshots?: TraceWidgetSnapshot[];
  spans?: EvalTraceSpan[];
  /** Saved project server names keyed by serverId for display-only tool error labels. */
  serverNamesById?: Record<string, string>;
  widgetRenderObservations?: EvalTraceWidgetRenderObservationView[];
  browserInteractionSteps?: EvalTraceBrowserInteractionStepView[];
  /**
   * Resolved URL for the iteration's replay `.webm` (backend resolves
   * `videoBlobId → videoUrl` the same way it does screenshots). Iteration-level;
   * absent when no browser ran or the upload failed → no replay player.
   */
  videoUrl?: string | null;
  /**
   * What that recording says about itself — duration, the rate it was asked
   * for, how many distinct frames it holds, and whether it stopped at its size
   * cap before the run ended. Absent for every trace written before recordings
   * reported anything, and for the local widget harness, which knows none of
   * it: the player shows what is there rather than guessing.
   */
  videoMeta?: EvalTraceVideoMeta | null;
  traceStartedAtMs?: number;
  traceEndedAtMs?: number;
  /** The turns an MCP event started, for the timeline's event label and section. */
  turnEvents?: LiveChatTraceTurnEvent[];
  turns?: LiveChatTraceTurnSummary[];
  [key: string]: unknown;
}

/**
 * Inspector-typed adapter result: the package result carries placeholder
 * widget/CSP types on `ToolRenderOverride`; bridge to the inspector's real
 * MCP-Apps types so interactive consumers keep their types.
 */
export interface AdaptedTraceResult
  extends Omit<PackageAdaptedTraceResult, "toolRenderOverrides"> {
  toolRenderOverrides: Record<string, ToolRenderOverride>;
}

export function getHarnessModelRequests(
  trace: TraceEnvelope | TraceMessage | TraceMessage[] | null,
): HarnessModelRequestAtPrompt[] {
  if (!trace || Array.isArray(trace) || !("spans" in trace)) return [];
  if (!Array.isArray(trace.spans)) return [];
  return trace.spans.flatMap((span) =>
    span.harnessFirstRequest === undefined ? [] : [{
      promptIndex: span.promptIndex ?? 0,
      ...(span.harnessFirstRequest ? { receipt: span.harnessFirstRequest } : {}),
    }],
  );
}

function getUnambiguousInternalScreenshotToolCallIds(
  traceSpans: EvalTraceSpan[],
): Set<string> {
  const toolCallIdCounts = new Map<string, number>();
  for (const span of traceSpans) {
    if (span.category !== "tool" || typeof span.toolCallId !== "string") {
      continue;
    }
    toolCallIdCounts.set(
      span.toolCallId,
      (toolCallIdCounts.get(span.toolCallId) ?? 0) + 1,
    );
  }

  return new Set<string>(
    traceSpans.flatMap((span) =>
      span.category === "tool" &&
      span.toolName === "computer" &&
      span.toolOrigin === "builtin" &&
      !span.serverId &&
      span.status === "ok" &&
      typeof span.toolCallId === "string" &&
      toolCallIdCounts.get(span.toolCallId) === 1
        ? [span.toolCallId]
        : [],
    ),
  );
}

export function adaptTraceToUiMessages(params: {
  trace: TraceEnvelope | TraceSourceMessage | TraceSourceMessage[] | null;
  toolsMetadata?: Record<string, Record<string, unknown>>;
  toolServerMap?: ToolServerMap;
  connectedServerIds?: string[];
  toolResultDisplay?: ToolResultDisplay;
  showClientRefusals?: boolean;
  hideInternalScreenshotCalls?: boolean;
}): AdaptedTraceResult {
  const traceSpans =
    params.trace &&
    !Array.isArray(params.trace) &&
    "spans" in params.trace &&
    Array.isArray(params.trace.spans)
      ? params.trace.spans
      : [];
  const internalScreenshotToolCallIds = params.hideInternalScreenshotCalls
    ? getUnambiguousInternalScreenshotToolCallIds(traceSpans)
    : undefined;
  const toolResultDisplay = params.toolResultDisplay ?? "sibling-text";
  const notes = swarmApprovalNotes(traceSpans);
  const refusedIds = toolResultDisplay === "tool-card" || params.showClientRefusals
    ? new Set(traceSpans.flatMap((span) =>
        span.category === "tool" &&
        (span.clientRefused === true || span.clientDenial === "refused") &&
        span.toolCallId
          ? [span.toolCallId]
          : [],
      ))
    : undefined;
  // Only `toolRenderOverrides` needs the placeholder→real widget-type bridge;
  // narrow the cast to that field so the rest of the result keeps compile-time
  // checking against the package shape.
  const result = adaptTraceToUiMessagesImpl({
    trace: params.trace,
    toolsMetadata: params.toolsMetadata,
    toolServerMap: params.toolServerMap,
    connectedServerIds: params.connectedServerIds,
    toolResultDisplay: refusedIds?.size && toolResultDisplay !== "tool-card"
      ? (toolCallId) => (refusedIds.has(toolCallId) ? "tool-card" : toolResultDisplay)
      : toolResultDisplay,
    internalScreenshotToolCallIds,
  });
  // Stabilize message React keys across the streaming-trace → persisted-blob
  // swap. The package adapter assigns index-based ids (`trace-<role>-<index>`),
  // but the streaming envelope and the persisted blob reconstruct the message
  // list with different merge/skip patterns, so a tool-bearing message can land
  // on a different index at completion. `transcript-thread.tsx` keys rows by
  // `message.id`, so an id shift remounts that message's whole subtree —
  // reloading any mounted MCP App widget iframe (wiping live widget state, e.g.
  // a populated cart). Re-key tool-bearing messages by their first toolCallId
  // (stable across both representations) so the widget's row keeps its identity.
  // Non-tool rows keep the index-based id (no widget → a harmless text re-render
  // if their index shifts). toolCallId is unique per UI message here (call +
  // result are merged into one), so no key collisions; a `seen` guard is kept
  // for safety.
  const seenIds = new Set<string>();
  const idRemap = new Map<string, string>();
  const stabilizedMessages = (result.messages ?? []).map((message, index) => {
    const parts = (message.parts ?? []) as Array<{ toolCallId?: unknown }>;
    const firstToolCallId = parts.find(
      (part) =>
        part &&
        typeof part === "object" &&
        typeof part.toolCallId === "string" &&
        part.toolCallId.length > 0,
    )?.toolCallId as string | undefined;
    let nextId = firstToolCallId
      ? `trace-tool-${firstToolCallId}`
      : (message.id ?? `trace-msg-${index}`);
    if (seenIds.has(nextId)) nextId = `${nextId}-${index}`;
    seenIds.add(nextId);
    if (message.id && nextId !== message.id) idRemap.set(message.id, nextId);
    const renderedParts = refusedIds?.size || notes.size
      ? message.parts.map((part) => {
          if (!("toolCallId" in part)) return part;
          if (refusedIds?.has(part.toolCallId)) return { ...part, clientRefused: true };
          const lines = notes.get(part.toolCallId);
          return lines ? { ...part, [approvalNotes]: lines } : part;
        })
      : message.parts;
    return nextId === message.id && renderedParts === message.parts
      ? message
      : { ...message, id: nextId, parts: renderedParts };
  });

  // Re-keying tool messages above also requires remapping the package's
  // source-index → uiMessageId lookups (still keyed by the ORIGINAL ids).
  // Without this, "Reveal in Chat" from a tool/step row resolves a focus id
  // that no longer matches any rendered message (chat never opens) and tool
  // rows lose their `data-source-range`.
  const remapId = (id: string) => idRemap.get(id) ?? id;
  const uiMessageSourceRanges = Object.fromEntries(
    Object.entries(result.uiMessageSourceRanges).map(([id, range]) => [
      remapId(id),
      range,
    ]),
  ) as AdaptedTraceResult["uiMessageSourceRanges"];
  const sourceMessageIndexToUiMessageIds = Object.fromEntries(
    Object.entries(result.sourceMessageIndexToUiMessageIds).map(([k, ids]) => [
      k,
      (ids as string[]).map(remapId),
    ]),
  ) as AdaptedTraceResult["sourceMessageIndexToUiMessageIds"];
  const sourceMessageIndexToFocusUiMessageId = Object.fromEntries(
    Object.entries(result.sourceMessageIndexToFocusUiMessageId).map(
      ([k, id]) => [k, remapId(id as string)],
    ),
  ) as AdaptedTraceResult["sourceMessageIndexToFocusUiMessageId"];

  return {
    ...result,
    messages: stabilizedMessages,
    uiMessageSourceRanges,
    sourceMessageIndexToUiMessageIds,
    sourceMessageIndexToFocusUiMessageId,
    toolRenderOverrides:
      result.toolRenderOverrides as AdaptedTraceResult["toolRenderOverrides"],
  };
}

export function buildToolRenderOverridesFromSnapshots(
  snapshots: TraceWidgetSnapshot[],
  options: { preferLiveWhenPossible?: boolean } = {},
): Record<string, ToolRenderOverride> {
  return buildToolRenderOverridesFromSnapshotsImpl(
    snapshots,
    options,
  ) as unknown as Record<string, ToolRenderOverride>;
}

import { MODEL_CONTEXT_POLICY_CEILINGS } from "@mcpjam/sdk/host-config/internal";
import { mergeHarnessApprovalSegments, mergeTranscriptApprovals, readTranscriptApproval } from "./transcript-tool-approvals";
import { parsePluginModelContext } from "@/shared/plugin-model-context";
import { readPluginMessageHistoryTitle } from "@/shared/plugin-message-history";
import { PLUGIN_MESSAGE_TEXT_PART } from "@/shared/plugin-message";
import { type UIMessage } from "@ai-sdk/react";
import {
  mergeMcpToolOriginMetadata,
  readMcpToolOriginServerId,
  mergeMcpOriginalResult,
  hasMcpToolResultSignature,
  stripMcpOriginalResult,
  readMcpWidgetContext,
} from "@/shared/mcp-tool-origin-metadata";
import { readHydratedToolOutput } from "@/shared/hydrated-tool-output";
import {
  TOOL_OUTPUT_TEXT_DEPTH,
  unwrapToolOutputEnvelope,
} from "@/shared/tool-output-envelope";
import { getMessageTimestampMs, withMessageTimestamp } from "@mcpjam/chat-ui";

/**
 * Convert a persisted transcript blob (array of message objects from the
 * backend chat ingestion) into UIMessage[] suitable for the AI SDK useChat hook.
 *
 * The transcript format is the "session trace" produced by
 * buildSessionTraceMessages in chatIngestion/common.ts. Each entry has at least
 * { role, content } where content may be a string or an array of parts.
 */

interface TranscriptPart {
  type?: string;
  text?: string;
  value?: string;
  content?: string;
  [key: string]: unknown;
}

interface TranscriptMessage {
  id?: string;
  role?: string;
  content?: string | TranscriptPart[];
  /** Stamped by the backend on persisted user messages in shared sessions. */
  senderUserId?: string;
  [key: string]: unknown;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(",")}}`;
}

function stableHash(value: unknown): string {
  const input = stableStringify(value);
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function readUiPartToolCallId(part: unknown): string | undefined {
  if (!part || typeof part !== "object") return undefined;
  const candidate = part as { toolCallId?: unknown };
  if (
    typeof candidate.toolCallId === "string" &&
    candidate.toolCallId.length > 0
  ) {
    return candidate.toolCallId;
  }
  return undefined;
}

function normalizeUiPartForContinuity(part: unknown): unknown {
  if (!part || typeof part !== "object" || Array.isArray(part)) {
    return part;
  }

  const {
    id: _id,
    toolCallId: _toolCallId,
    ...rest
  } = part as Record<string, unknown>;
  return rest;
}

function getUiMessageContinuityKey(message: UIMessage): string {
  const toolCallIds = (message.parts ?? [])
    .map(readUiPartToolCallId)
    .filter((id): id is string => !!id);

  if (toolCallIds.length > 0) {
    return `${message.role}:tools:${toolCallIds.join("|")}`;
  }

  return `${message.role}:parts:${stableHash(
    (message.parts ?? []).map(normalizeUiPartForContinuity),
  )}`;
}

function getStableMessageId(msg: TranscriptMessage, index: number): string {
  if (typeof msg.id === "string" && msg.id.length > 0) {
    return msg.id;
  }
  return `transcript-${index}-${msg.role ?? "unknown"}-${stableHash(
    msg.content,
  )}`;
}

function getStableToolCallId(
  part: TranscriptPart,
  messageIndex: number,
  partIndex: number,
): string {
  const explicitId = readToolCallId(part);
  if (explicitId) return explicitId;

  return `transcript-tool-${messageIndex}-${partIndex}-${stableHash({
    args: part.args ?? part.input,
    toolName: part.toolName,
  })}`;
}

function readToolCallId(part: TranscriptPart): string | undefined {
  if (typeof part.toolCallId === "string" && part.toolCallId.length > 0) {
    return part.toolCallId;
  }
  if (typeof part.id === "string" && part.id.length > 0) {
    return part.id;
  }
  return undefined;
}

function readToolOriginMetadata(
  part: TranscriptPart,
): Record<string, unknown> | undefined {
  const metadataCandidates = [
    part.providerOptions,
    part.callProviderMetadata,
    part.resultProviderMetadata,
    part.providerMetadata,
  ];
  const providerMetadata = metadataCandidates.find(
    (candidate) =>
      candidate !== null &&
      typeof candidate === "object" &&
      !Array.isArray(candidate),
  );
  const directServerId =
    typeof part.serverId === "string" && part.serverId.length > 0
      ? part.serverId
      : undefined;
  const serverId =
    directServerId ??
    metadataCandidates
      .map((candidate) => readMcpToolOriginServerId(candidate))
      .find((candidate): candidate is string => !!candidate);
  return mergeMcpToolOriginMetadata(providerMetadata, serverId);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A text UI part, keeping the provider options stored with the part as its
 * provider metadata. The server's provenance signature rides there (MJ-009):
 * it is what lets a reopened conversation's earlier replies verify as the
 * server's own when they are sent back.
 */
function textPartWithProvenance(
  part: TranscriptPart,
  text: string,
): UIMessage["parts"][number] {
  const metadata = isPlainObject(part.providerOptions)
    ? part.providerOptions
    : isPlainObject(part.providerMetadata)
    ? part.providerMetadata
    : undefined;
  return {
    type: "text",
    text,
    ...(metadata ? { providerMetadata: metadata } : {}),
  } as UIMessage["parts"][number];
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function cloneTranscriptMessage(msg: TranscriptMessage): TranscriptMessage {
  if (typeof msg.content === "string") {
    return { ...msg };
  }
  if (Array.isArray(msg.content)) {
    return {
      ...msg,
      content: msg.content.map((p) => {
        if (typeof p === "string") return p;
        if (p && typeof p === "object") {
          return { ...(p as object) } as TranscriptPart;
        }
        return p;
      }),
    };
  }
  return { ...msg };
}

/**
 * In persisted traces, tool outputs live in separate `role: tool` messages.
 * `convertToModelMessages` / the model require those results paired with the
 * assistant `tool-call` parts. Merge tool-result payloads into the matching
 * assistant tool-call parts, then drop standalone tool rows.
 */
export function mergeTranscriptToolResults(transcript: unknown[]): unknown[] {
  if (!Array.isArray(transcript)) return [];

  const out: unknown[] = [];

  for (const raw of mergeTranscriptApprovals(transcript)) {
    const msg = raw as TranscriptMessage;
    if (!msg || typeof msg !== "object") continue;

    if (msg.role === "tool") {
      const content = msg.content;
      if (!Array.isArray(content)) continue;

      for (const trPart of content) {
        if (typeof trPart !== "object" || trPart === null) continue;
        const tp = trPart as TranscriptPart;
        if (tp.type !== "tool-result") continue;

        const targetCallId = readToolCallId(tp);
        if (!targetCallId) continue;

        let patched = false;
        for (let i = out.length - 1; i >= 0 && !patched; i--) {
          const prior = out[i] as TranscriptMessage;
          if (prior?.role !== "assistant") continue;
          const ac = prior.content;
          if (!Array.isArray(ac)) continue;

          for (const part of ac) {
            if (typeof part !== "object" || part === null) continue;
            const p = part as TranscriptPart;
            if (p.type !== "tool-call") continue;
            if (readToolCallId(p) !== targetCallId) continue;

            const mergedResult =
              tp.result !== undefined ? tp.result : tp.output;
            if (mergedResult !== undefined) {
              p.result = mergedResult;
            }
            if (tp.output !== undefined) {
              p.output = tp.output;
            }
            const providerMetadata =
              readToolOriginMetadata(tp) ?? readToolOriginMetadata(p);
            if (providerMetadata) {
              p.providerOptions = providerMetadata;
            }
            patched = true;
            break;
          }
        }
      }
      continue;
    }

    out.push(cloneTranscriptMessage(msg));
  }

  return out;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((part: TranscriptPart) => {
      if (typeof part === "string") return part;
      if (part.type === "text" && typeof part.text === "string")
        return part.text;
      if (typeof part.value === "string") return part.value;
      if (typeof part.content === "string") return part.content;
      return "";
    })
    .filter((t: string) => t.length > 0)
    .join("\n");
}

function convertParts(
  content: unknown,
  messageIndex: number,
): UIMessage["parts"] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }

  if (!Array.isArray(content)) {
    return [{ type: "text", text: "" }];
  }

  const parts: UIMessage["parts"] = [];
  for (const [partIndex, part] of content.entries()) {
    if (typeof part === "string") {
      parts.push({ type: "text", text: part });
      continue;
    }

    const partType = part?.type;
    if (partType === "text" && typeof part.text === "string") {
      const title = readPluginMessageHistoryTitle(part);
      parts.push(
        title
          ? { type: PLUGIN_MESSAGE_TEXT_PART, data: { title, text: part.text } }
          : textPartWithProvenance(part, part.text),
      );
    } else if (partType === "file" && typeof part.data === "string") {
      // Persisted model file parts use data, while UI file parts use url. Only
      // supplied, bounded image bytes may hydrate here: never fetch a URL or
      // reconstruct a resource grant from a persisted reference.
      const match =
        /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
          part.data,
        );
      if (match && part.mediaType === match[1]) {
        try {
          parsePluginModelContext(
            {
              content: [{ type: "image", mimeType: match[1], data: match[2] }],
            },
            MODEL_CONTEXT_POLICY_CEILINGS,
          );
          parts.push({ type: "file", mediaType: match[1], url: part.data });
        } catch {
          /* Malformed/oversized stored bytes stay unavailable. */
        }
      }
    } else if (partType === "tool-call") {
      const originMetadata = readToolOriginMetadata(part);
      const output = readHydratedToolOutput(part);
      const omitDuplicateOriginalResult =
        part.result !== undefined &&
        output === part.result &&
        hasMcpToolResultSignature(originMetadata);
      const providerMetadata = mergeMcpOriginalResult(
        omitDuplicateOriginalResult
          ? stripMcpOriginalResult(originMetadata)
          : originMetadata,
        omitDuplicateOriginalResult ? undefined : part.result,
      );
      // A tool-call with no merged tool-result row is UNRESOLVED — a turn
      // suspended mid-call (SEP-2350 scope step-up, MRTR). It must hydrate as
      // "input-available": stamping "output-available" with a synthetic `{}`
      // output makes the resent history look resolved server-side, so a
      // resume request finds no unresolved tool-call and silently no-ops.
      const isResolved = hasOwn(part, "result") || hasOwn(part, "output");
      // Use "dynamic-tool" format so that PartSwitch can access toolCallId
      // at the top level (required for toolRenderOverrides lookup).
      // Use "output-available" state (not "result") — the rendering pipeline
      // (WidgetReplay) checks for this state to decide whether to render.
      // Preserve the UI/raw tool payload. Image tool traces may carry
      // model-facing media in `output` and raw MCP JSON in `result`; legacy
      // widget traces may carry raw widget data in `output`.
      parts.push({
        type: "dynamic-tool",
        toolCallId: getStableToolCallId(part, messageIndex, partIndex),
        toolName: part.toolName ?? "unknown",
        input: part.args ?? part.input ?? {},
        ...(typeof part.providerExecuted === "boolean"
          ? { providerExecuted: part.providerExecuted }
          : {}),
        ...(isResolved
          ? {
              state: "output-available" as const,
              output,
            }
          : { state: "input-available" as const }),
        ...readTranscriptApproval(part, isResolved),
        ...(providerMetadata ? { callProviderMetadata: providerMetadata } : {}),
      } as any);
    } else if (partType === "tool-result") {
      // Tool results are typically already captured via tool-call results
      // in the AI SDK format, so we skip standalone tool-result parts.
    } else if (typeof part.text === "string") {
      // A stored reasoning part lands here, and is signed as the text it
      // becomes.
      parts.push(textPartWithProvenance(part, part.text));
    } else if (typeof part.value === "string") {
      parts.push({ type: "text", text: part.value });
    }
  }

  if (parts.length === 0) {
    parts.push({ type: "text", text: extractTextContent(content) });
  }

  return parts;
}

export function transcriptToUIMessages(transcript: unknown[]): UIMessage[] {
  if (!Array.isArray(transcript)) return [];

  const mergedTranscript = mergeHarnessApprovalSegments(mergeTranscriptToolResults(transcript));
  const messages: UIMessage[] = [];
  for (const [index, raw] of mergedTranscript.entries()) {
    const msg = raw as TranscriptMessage;
    if (!msg || typeof msg !== "object") continue;

    const role = msg.role;
    if (role !== "user" && role !== "assistant" && role !== "system") continue;

    // role=tool rows are stripped by mergeTranscriptToolResults
    const uiRole =
      role === "system"
        ? ("system" as const)
        : role === "user"
        ? ("user" as const)
        : ("assistant" as const);

    const senderUserId =
      typeof msg.senderUserId === "string" && msg.senderUserId.length > 0
        ? msg.senderUserId
        : undefined;

    messages.push({
      id: getStableMessageId(msg, index),
      role: uiRole,
      parts: convertParts(msg.content, index),
      ...(senderUserId
        ? { metadata: { senderUserId } as Record<string, unknown> }
        : {}),
    } as UIMessage);
  }

  return messages;
}

/**
 * Each resolved tool call's raw result, keyed by its toolCallId, for a
 * reopened conversation's `toolRenderOverrides`.
 *
 * A hydrated tool part's `output` is the model-facing copy (the value the
 * server signs, see `readHydratedToolOutput`), and for an MCP App that copy
 * drops `structuredContent`. A reopened App needs the result it got live, so
 * the raw result rides beside the part, the way a hosted chat's widget
 * snapshot supplies it. A legacy result stored only as `output` is unwrapped
 * instead.
 */
export function buildRawToolResultOverrides(
  transcript: unknown[],
): Record<string, { toolOutput: unknown }> {
  const overrides: Record<string, { toolOutput: unknown }> = {};
  for (const raw of mergeTranscriptToolResults(transcript)) {
    const msg = raw as TranscriptMessage;
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;

    for (const part of msg.content) {
      if (!isPlainObject(part) || part.type !== "tool-call") continue;
      const toolCallId = readToolCallId(part);
      if (!toolCallId || !hasOwn(part, "result")) continue;
      // A call made from inside a widget already hydrates its original result.
      if (readMcpWidgetContext(part.providerOptions)) continue;
      const modelOutput = isPlainObject(part.output) ? part.output : undefined;
      if (
        modelOutput?.type === "error-text" ||
        modelOutput?.type === "error-json"
      ) {
        continue;
      }

      const unwrapped = unwrapToolOutputEnvelope(
        part.result,
        TOOL_OUTPUT_TEXT_DEPTH,
      );
      if (unwrapped.status !== "ok" || !isPlainObject(unwrapped.value)) {
        continue;
      }
      overrides[toolCallId] = { toolOutput: unwrapped.value };
    }
  }
  return overrides;
}

export function preserveHydratedMessageIds(
  currentMessages: UIMessage[],
  hydratedMessages: UIMessage[],
): UIMessage[] {
  if (currentMessages.length === 0 || hydratedMessages.length === 0) {
    return hydratedMessages;
  }

  const currentMessagesByContinuityKey = new Map<string, UIMessage[]>();
  for (const message of currentMessages) {
    const key = getUiMessageContinuityKey(message);
    const matchingMessages = currentMessagesByContinuityKey.get(key);
    if (matchingMessages) {
      matchingMessages.push(message);
    } else {
      currentMessagesByContinuityKey.set(key, [message]);
    }
  }

  return hydratedMessages.map((message) => {
    const key = getUiMessageContinuityKey(message);
    const existing = currentMessagesByContinuityKey.get(key)?.shift();
    if (!existing) return message;

    const withStableId =
      existing.id === message.id ? message : { ...message, id: existing.id };
    const timestampMs = getMessageTimestampMs(existing);
    return timestampMs === undefined
      ? withStableId
      : withMessageTimestamp(withStableId, timestampMs);
  });
}

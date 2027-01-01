import type { UIMessage } from "@ai-sdk/react";
import {
  BookOpen,
  FileText,
  List,
  Pencil,
  Play,
  Search,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { detectUIType } from "@/lib/mcp-ui/mcp-apps-utils";
import { readToolResultMeta } from "@/lib/tool-result-utils";
import { isMcpResourceToolName } from "@/shared/mcp-resource-tools";
import { readMcpOriginalResult } from "@/shared/mcp-tool-origin-metadata";
import {
  TOOL_OUTPUT_TEXT_DEPTH,
  unwrapToolOutputEnvelope,
} from "@/shared/tool-output-envelope";
import type { McpToolResultImageRenderingPolicy } from "@/lib/client-config-v2";
import { hasMcpToolResultImageCandidate } from "../../shared/mcp-tool-result-image-preview";
import type { ToolRenderOverride } from "../tool-render-overrides";
import { ASK_USER_TOOL_NAME } from "@/lib/webmcp/ask-user-answer";
import {
  describeHarnessToolStep,
  isHarnessActivityToolName,
} from "../harness-tool-steps";
import { getToolInfo, isDynamicTool, isToolPart } from "../thread-helpers";
import { isFailedWidgetResult } from "../widget-result-policy";
import type { ToolCallGroupItem, ToolCallStatus } from "./tool-call-group";

type MessagePart = UIMessage["parts"][number];
type ToolPartLike = Parameters<typeof getToolInfo>[0];

export interface SegmentContext {
  toolsMetadata: Record<string, Record<string, unknown>>;
  toolRenderOverrides?: Record<string, ToolRenderOverride>;
  imageRendering?: McpToolResultImageRenderingPolicy;
  /** Show that a tool ran, but not its input, output or error text. */
  hidesDetails?: boolean;
}

export type TranscriptSegment =
  | { kind: "part"; part: MessagePart; index: number }
  | { kind: "tools"; calls: ToolCallGroupItem[]; index: number };

const ICONS: [RegExp, LucideIcon][] = [
  [/search|find|query|grep|glob/, Search],
  [/doc|guide|help/, BookOpen],
  [/list|browse/, List],
  [/read|get|fetch|view|open|show/, FileText],
  [/run|exec|bash|eval|test|call|invoke/, Play],
  [/create|update|write|edit|set|add|delete|remove|save/, Pencil],
];

export function toolIcon(toolName: string): LucideIcon {
  const name = toolName.toLowerCase();
  return ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? Wrench;
}

/** `search_mcp_docs` or `searchMcpDocs` as "Search mcp docs". */
function humanizeToolName(toolName: string): string {
  const words = toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : toolName;
}

const DETAIL_KEYS = ["query", "q", "search", "path", "url", "name", "id"];

/** The call's subject, such as its search query, when the input has a short one. */
function inputDetail(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  for (const key of DETAIL_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim() && value.length <= 60) {
      return value.trim();
    }
  }
  return undefined;
}

function toolStatus(state: string | undefined, errorText?: string) {
  if (state === "output-error" || errorText) return "error";
  return (state === "output-available" ? "done" : "running") as ToolCallStatus;
}

/** The call went through, but its result says that the tool failed. */
function resultFailed(info: ReturnType<typeof getToolInfo>): boolean {
  const result = unwrapToolOutputEnvelope(
    info.rawOutput,
    TOOL_OUTPUT_TEXT_DEPTH,
  ).value;
  return (
    isFailedWidgetResult(result) ||
    (isMcpResourceToolName(info.toolName) &&
      (result as { error?: unknown } | null | undefined)?.error !== undefined)
  );
}

/**
 * A tool call the compact group can stand in for: no open or denied approval, no question,
 * App widget or image result, which each need their own card.
 */
function asGroupableTool(
  part: MessagePart,
  context: SegmentContext,
): ToolPartLike | null {
  if (!isToolPart(part) && !isDynamicTool(part)) return null;
  const tool = part as ToolPartLike;
  const info = getToolInfo(tool);
  // Once approved and settled, the call reads like any other in the group.
  if ("approval" in tool && tool.approval && tool.approval.approved !== true) {
    return null;
  }
  if (info.toolState?.startsWith("approval")) return null;
  if (info.toolState === "output-denied") return null;
  if (info.toolName === ASK_USER_TOOL_NAME) return null;
  if (info.toolCallId && context.toolRenderOverrides?.[info.toolCallId]) {
    return null;
  }
  const metadataOf = (key: string) =>
    readMcpOriginalResult((tool as Record<string, unknown>)[key]);
  const rawOutput =
    metadataOf("resultProviderMetadata") ??
    metadataOf("callProviderMetadata") ??
    info.rawOutput;
  const metadata =
    context.toolsMetadata[info.toolName] ?? readToolResultMeta(rawOutput);
  if (detectUIType(metadata, rawOutput)) return null;
  return hasMcpToolResultImageCandidate(rawOutput, context.imageRendering)
    ? null
    : tool;
}

/** The call in plain words: "Search mcp docs · login bug". */
export function toolCallSummary(toolName: string, input: unknown): string {
  const step = isHarnessActivityToolName(toolName)
    ? describeHarnessToolStep(
        toolName,
        input && typeof input === "object"
          ? (input as Record<string, unknown>)
          : undefined,
      )
    : undefined;
  return step
    ? [step.verb, step.detail].filter(Boolean).join(" ")
    : [humanizeToolName(toolName), inputDetail(input)]
        .filter(Boolean)
        .join(" · ");
}

export function toToolCallGroupItem(
  part: ToolPartLike,
  hidesDetails = false,
): ToolCallGroupItem {
  const info = getToolInfo(part);
  return {
    id: info.toolCallId ?? info.toolName,
    toolName: info.toolName,
    // The summary quotes the input, so it leaves with the details.
    summary: toolCallSummary(
      info.toolName,
      hidesDetails ? undefined : info.input,
    ),
    // With the output hidden, only the status can say that the result failed.
    status:
      hidesDetails && resultFailed(info)
        ? "error"
        : toolStatus(info.toolState, info.errorText),
    icon: toolIcon(info.toolName),
    ...(!hidesDetails && {
      input: info.input,
      output: info.output,
      errorText: info.errorText,
    }),
  };
}

/** Folds each run of plain tool calls in a step into one group segment. */
export function segmentStepParts(
  parts: MessagePart[],
  context: SegmentContext,
): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  parts.forEach((part, index) => {
    const tool = asGroupableTool(part, context);
    const last = segments.at(-1);
    if (!tool) {
      segments.push({ kind: "part", part, index });
    } else if (last?.kind === "tools") {
      last.calls.push(toToolCallGroupItem(tool, context.hidesDetails));
    } else {
      segments.push({
        kind: "tools",
        calls: [toToolCallGroupItem(tool, context.hidesDetails)],
        index,
      });
    }
  });
  return segments;
}

/**
 * Whether the turn's last part already shows it is working (text or
 * reasoning streaming, a tool running), so a separate "Thinking" line would
 * repeat it.
 */
export function lastPartShowsProgress(
  parts: MessagePart[],
  { reasoningVisible }: { reasoningVisible: boolean },
): boolean {
  const last = parts.filter((part) => part.type !== "step-start").at(-1);
  if (!last) return false;
  if (last.type === "text") return last.state === "streaming";
  if (last.type === "reasoning") {
    return reasoningVisible && last.state === "streaming";
  }
  if (isToolPart(last) || isDynamicTool(last)) {
    const info = getToolInfo(last as ToolPartLike);
    return toolStatus(info.toolState, info.errorText) === "running";
  }
  return false;
}

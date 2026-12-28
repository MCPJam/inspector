/**
 * pinned-turn.ts — execute one model-free "pinned tool call" turn.
 *
 * A pinned turn is the unified-engine replacement for the old `widget_probe`
 * synthetic monitor: instead of asking the model, the runner executes a fixed
 * tool call (fixture input) and renders its widget through the SAME
 * browser-session-context render+observe pipeline the model turns use. Shared
 * by every iteration function (local AI-SDK, hosted backend, streaming) so the
 * pinned-turn semantics live in exactly one place.
 *
 * The render observation and any tool error are collected on the shared
 * browser context / returned record; the caller folds them into the iteration
 * transcript and verdict exactly as it does for model turns.
 */

import type { ModelMessage } from "ai";
import type { MCPClientManager } from "@mcpjam/sdk";
import { scrubCaseSecrets, withToolCallScope, type ToolCallScope } from "./input-answers.js";
import { decideToolPolicy } from "@mcpjam/sdk/contract";
import type { ToolCall, ToolErrorRecord } from "@/shared/eval-matching";
import type { PinnedToolCall } from "@/shared/steps";
import {
  annotateToolAuthChallenge,
  classifyToolAuthChallenge,
} from "./run-setup-signals";
import type { BrowserSessionContext } from "../browser-session-context";
import {
  TOOL_POLICY_BLOCK_MARKER,
  toolAnnotationsKey,
  type ToolPolicyGate,
} from "./tool-policy-gate";

/** Stable error token for "the pinned turn's server isn't connected to this run". */
export const PINNED_SERVER_NOT_CONNECTED = "pinned_server_not_connected";

/** First text block of a CallToolResult, for content-error messages. */
export function extractResultText(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  for (const part of content) {
    if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      return (part as { text: string }).text;
    }
  }
  return undefined;
}

export interface RunPinnedTurnParams {
  pinned: PinnedToolCall;
  /** Manager key for the pinned server, pre-resolved by the caller against the
   *  run environment's bindings. `undefined` ⇒ the server isn't connected:
   *  records a not-connected error instead of executing. */
  resolvedServerKey: string | undefined;
  mcpClientManager: MCPClientManager;
  /** Shared render path — records an explicit `no_ui_resource` observation for
   *  a tool that declares no UI resource (so a render check fails closed). It
   *  also replays any active widget-check group matching the pinned tool. */
  browser: Pick<BrowserSessionContext, "renderPinnedToolResult">;
  /** Turn index, used to build a unique synthetic toolCallId. */
  promptIndex: number;
  toolPolicyGate?: ToolPolicyGate | null;
  expectedQuestions?: number;
  toolCallTimeoutForServer?: import("@/shared/eval-tool-call-timeout").ToolCallTimeoutForServer;
}

export interface PinnedTurnResult {
  /** The pinned call, recorded only when an MCP call actually happened
   *  (success or error). `null` for a not-connected server — no phantom call. */
  toolCall: ToolCall | null;
  declaredServerKey?: string;
  /** Synthetic id shared by the live SSE tool events and widget render. */
  toolCallId?: string;
  /** MCP result for live streaming; synthetic error text when the call threw. */
  toolResult?: unknown;
  /** `toolResult` as the server returned it, for grading only. Absent ⇒ `toolResult`. */
  gradedResult?: unknown;
  /** True when `toolResult` represents a failed tool execution. */
  toolResultIsError?: boolean;
  /** Tool failure (content-error / protocol-error), threaded to the transcript
   *  so `noToolErrors` gates correctly even though there is no trace. */
  toolError?: ToolErrorRecord;
  /** Fatal, iteration-level error (server not connected). */
  iterationError?: string;
  setupFailure?: boolean;
  /** Human-readable one-line outcome for the synthesized assistant message. */
  summary: string;
}

/**
 * What a pinned call returned, kept as grading evidence. Its transcript entry
 * is the one-line summary only, so an assertion about the call's result reads
 * this instead (see `pinned-call-grading.ts`).
 */
export interface PinnedCallEvidence {
  toolCallId?: string;
  declaredServerKey?: string;
  failureMessage?: string;
  /** The call's result as `runPinnedTurn` reports it, a thrown call's error
   *  included. Absent when no call was made (blocked by policy, no tool
   *  selected, server not connected) or the server returned nothing. */
  result?: unknown;
  /** True when the call failed: an `isError` result or a thrown call. */
  isError: boolean;
}

/**
 * Everything a pinned turn contributes to an iteration, derived once from the
 * pinned spec + `runPinnedTurn`'s result. Engine-agnostic: the local and
 * hosted step handlers apply the same accounting to their own acc shapes
 * (local's rich acc vs hosted's narrow one), so the semantics — message
 * shapes, phantom-call suppression, error classification — live here and
 * cannot drift between paths.
 */
export interface PinnedTurnAccounting {
  /** The synthesized user line, `Pinned tool call: <tool> on "<server>"`.
   *  Doubles as the SSE `turn_start` prompt. */
  prompt: string;
  userMessage: ModelMessage;
  /** Assistant message carrying the one-line outcome summary. Plain TEXT by
   *  contract: hosted injects this pair into the `/stream` input history,
   *  which only round-trips untouched for text-only messages. */
  assistantMessage: ModelMessage;
  summary: string;
  /** [] when no MCP call happened (not-connected / no tool selected). */
  toolCalls: ToolCall[];
  toolErrors: ToolErrorRecord[];
  /** Set ⇒ fatal setup failure (server not connected). */
  iterationError?: string;
  setupFailure: boolean;
  /** The call's own result, which the text-only message pair leaves out. */
  evidence: PinnedCallEvidence;
}

/**
 * The saved replies a scripted call's questions take: a reply that couldn't
 * answer its form, or, with `expectedQuestions`, questions not answered once
 * each in saved reply order, fail the step with `failure()`.
 */
export function scriptedCallQuestions(toolName: string, expectedQuestions?: number) {
  const replies: Array<number | undefined> = [];
  let refused: string | undefined;
  const scope: Pick<ToolCallScope, "onReplyRefused" | "orderedAnswers" | "record"> = {
    onReplyRefused: (message) => {
      refused ??= message;
    },
    ...(expectedQuestions !== undefined
      ? { orderedAnswers: true, record: (exchange) => {
          if (exchange.kind === "question")
            replies.push(exchange.mode === "form" ? exchange.replyIndex : undefined);
        } }
      : {}),
  };
  const failure = (): string | undefined => {
    if (refused) return refused;
    const missing = expectedQuestions !== undefined &&
      (replies.length !== expectedQuestions || replies.some((reply, index) =>
        reply === undefined || (index > 0 && reply <= (replies[index - 1] ?? -1)),
      ));
    return missing
      ? `Expected ${expectedQuestions} form questions answered in saved reply order from "${toolName}". Observed ${replies.length} questions.`
      : undefined;
  };
  return { scope, failure };
}

/** Opens a pinned turn's synthesized user line, which marks the turn in a trace. */
export const PINNED_TURN_PROMPT_PREFIX = "Pinned tool call: ";

export function buildPinnedTurnAccounting(
  pinned: PinnedToolCall,
  result: PinnedTurnResult
): PinnedTurnAccounting {
  const prompt = `${PINNED_TURN_PROMPT_PREFIX}${pinned.toolName} on "${pinned.serverName}"`;
  return {
    prompt,
    userMessage: { role: "user", content: prompt },
    assistantMessage: { role: "assistant", content: result.summary },
    summary: result.summary,
    toolCalls: result.toolCall ? [result.toolCall] : [],
    toolErrors: result.toolError ? [result.toolError] : [],
    ...(result.iterationError ? { iterationError: result.iterationError } : {}),
    setupFailure: result.iterationError !== undefined,
    evidence: {
      declaredServerKey: result.declaredServerKey,
      failureMessage: result.toolError?.kind === "protocol-error"
        ? result.toolError.message
        : undefined,
      ...(result.toolCallId ? { toolCallId: result.toolCallId } : {}),
      ...(result.toolCall && (result.gradedResult ?? result.toolResult) !== undefined
        ? { result: result.gradedResult ?? result.toolResult }
        : {}),
      isError: result.toolError !== undefined,
    },
  };
}

/**
 * Execute a pinned tool call and render its widget. Mirrors the legacy
 * `runProbeIteration` body: only a clean tool call is rendered (an errored
 * call has no widget data worth mounting, and the render predicates fail
 * closed without an observation — the verdict we want).
 */
export async function runPinnedTurn(
  params: RunPinnedTurnParams
): Promise<PinnedTurnResult> {
  const {
    pinned,
    resolvedServerKey,
    mcpClientManager,
    browser,
    promptIndex,
    toolPolicyGate,
    expectedQuestions,
  } = params;
  const args = (pinned.arguments ?? {}) as Record<string, unknown>;

  if (!resolvedServerKey) {
    return {
      toolCall: null,
      iterationError: `${PINNED_SERVER_NOT_CONNECTED}: "${pinned.serverName}" is not connected in this run's environment`,
      setupFailure: true,
      summary: `Pinned tool call skipped: server "${pinned.serverName}" not connected`,
    };
  }

  // Guard against an unfinished pinned turn reaching the runner (the editor's
  // save gate normally blocks this): never call executeTool with an empty
  // tool name — surface a clear content-error instead of a cryptic one.
  if (!pinned.toolName || pinned.toolName.trim().length === 0) {
    const toolError: ToolErrorRecord = {
      toolName: pinned.toolName ?? "",
      kind: "content-error",
      message: "Pinned tool call has no tool selected",
    };
    return {
      toolCall: null,
      toolError,
      summary: "Pinned tool call has no tool selected",
    };
  }

  let rawResult: unknown;
  let thrown: unknown;
  let toolCallOk = false;
  let toolError: ToolErrorRecord | undefined;
  const toolCallId = `pinned-${promptIndex}-${Date.now()}`;
  if (toolPolicyGate) {
    const decision = decideToolPolicy({
      toolName: pinned.toolName,
      annotations: toolPolicyGate.annotations.get(
        toolAnnotationsKey(resolvedServerKey, pinned.toolName)
      ),
      policy: toolPolicyGate.policy,
    });
    if (!decision.allowed) {
      toolPolicyGate.recordBlock({
        toolName: pinned.toolName,
        reason: decision.reason,
        classification: decision.classification,
        toolCallId,
      });
      return {
        toolCall: null,
        toolCallId,
        toolResult: {
          content: [
            {
              type: "text",
              text: `Call blocked by tool policy: ${decision.reason}`,
            },
          ],
          [TOOL_POLICY_BLOCK_MARKER]: true,
        },
        summary: `Pinned tool call ${pinned.toolName} blocked by tool policy: ${decision.reason}`,
      };
    }
  }
  const questions = scriptedCallQuestions(pinned.toolName, expectedQuestions);
  try {
    rawResult = await withToolCallScope(
      { tool: pinned.toolName, serverId: resolvedServerKey, raw: true, ...questions.scope },
      () => {
        const timeout = params.toolCallTimeoutForServer?.(resolvedServerKey);
        return timeout === undefined
          ? mcpClientManager.executeTool(resolvedServerKey, pinned.toolName, args)
          : mcpClientManager.executeTool(resolvedServerKey, pinned.toolName, args, {
              toolCallTimeoutMs: timeout,
            });
      },
    );
    const isError =
      !!rawResult &&
      typeof rawResult === "object" &&
      (rawResult as { isError?: unknown }).isError === true;
    if (isError) {
      toolError = {
        toolName: pinned.toolName,
        kind: "content-error",
        message: extractResultText(rawResult),
      };
    } else {
      toolCallOk = true;
    }
  } catch (error) {
    thrown = error;
    toolError = {
      toolName: pinned.toolName,
      kind: "protocol-error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (toolError) {
    // A pinned call never signs in either: a challenge is filed on the
    // call's own error record (see `classifyToolAuthChallenge`).
    const authChallenge = classifyToolAuthChallenge(
      toolError.kind === "protocol-error"
        ? { error: thrown }
        : { result: rawResult },
      { serverId: resolvedServerKey, toolName: pinned.toolName }
    );
    if (authChallenge) {
      annotateToolAuthChallenge(toolError, {
        ...authChallenge,
        toolCallId,
        toolName: pinned.toolName,
        serverId: resolvedServerKey,
        promptIndex,
      });
    }
  }

  const questionFailure = questions.failure();
  if (toolCallOk && !questionFailure) {
    await browser.renderPinnedToolResult({
      toolCallId,
      toolName: pinned.toolName,
      serverId: resolvedServerKey,
      toolInput: args,
      output: rawResult,
    });
  }

  const toolCall: ToolCall | null =
    toolCallOk || toolError
      ? { toolName: pinned.toolName, arguments: args }
      : null;
  const summary = toolCallOk
    ? `Pinned tool call ${pinned.toolName} executed`
    : `Pinned tool call ${pinned.toolName} failed: ${
        toolError?.message ?? "unknown error"
      }`;

  const result =
    rawResult ??
    (toolError
      ? {
          error: toolError.message ?? "Pinned tool call failed",
          kind: toolError.kind,
        }
      : undefined);
  // A server a saved reply sent a secret can echo it in its result or error:
  // the run shows and records the placeholder, and only grading reads the
  // result as returned.
  return {
    toolCall,
    declaredServerKey: resolvedServerKey,
    toolCallId,
    toolResult: scrubCaseSecrets(result),
    gradedResult: result,
    ...(toolError ? { toolResultIsError: true } : {}),
    ...(toolError ? { toolError: scrubCaseSecrets(toolError) } : {}),
    ...(questionFailure ? { iterationError: questionFailure } : {}),
    summary: scrubCaseSecrets(summary),
  };
}


export function pinnedTraceMessages(
  call: ToolCall,
  toolCallId: string,
  { summary, toolResult, toolResultIsError }: PinnedTurnResult,
): ModelMessage[] {
  const toolName = call.toolName;
  const messages: ModelMessage[] = [
    {
      role: "assistant",
      content: [
        { type: "text", text: summary },
        {
          type: "tool-call",
          toolCallId,
          toolName,
          input: scrubCaseSecrets(call.arguments),
        },
      ],
    },
  ];
  if (toolResult !== undefined) {
    const value =
      typeof toolResult === "string" ? toolResult : JSON.stringify(toolResult);
    messages.push({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId,
          toolName,
          output: toolResultIsError
            ? { type: "error-text", value }
            : { type: "text", value },
        },
      ],
    });
  }
  return messages;
}

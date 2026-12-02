import { desanitizeFromConvexTransport } from "./convex-sanitize.js";
import { mergeMcpToolOriginMetadata } from "@/shared/mcp-tool-origin-metadata";
import { viewToolEvidenceForStep } from "./view-tool-evidence.js";
import {
  convertToModelMessages,
  type ModelMessage,
  type UIMessage,
} from "ai";
import { structuredContentRuleOf } from "@mcpjam/sdk";
import { getHarnessAdapter } from "../../utils/harness/registry.js";
import { mapMcpImageToolOutputs } from "../../utils/mcp-tool-result-model-output.js";
import {
  filterPinnedNativeToolResultText,
  omitPinnedNativeHiddenTextResources,
  stripPinnedNativeToolResultMetadata,
} from "./native-pinned-tool-prompt.js";
// Phase-4 PR2 (plan: please-do-a-sequential-fail-fast-verdict.md).
//
// Production `StepExecutorHandlers` for the LOCAL (BYOK / AI-SDK) path. These are
// THIN adapters over the existing `driveLocalEvalTurn` — the reuse-gate: no new
// runner, no low-level driver bypass. `driveLocalEvalTurn` MUTATES a rich
// `LocalEvalTurnAcc` in place; the executor's handler contract instead RETURNS a
// `StepEngineOutcome`. So the bridge snapshots the acc before the call and reports
// the per-step DELTA (new messages, this turn's tool calls / errors, usage delta,
// any fatal error). The acc remains the source for trace spans + pinned tool
// errors that the verdict reads alongside the executor's bucketed state.

import {
  driveLocalEvalTurn,
  type DriveLocalEvalTurnParams,
  type LocalEvalTurnAcc,
  type LocalEvalTurnSinks,
} from "./drive-local-eval-turn";
import {
  driveHostedEvalTurn,
  type DriveHostedEvalTurnParams,
} from "./drive-hosted-eval-turn";
import type { PinnedToolCall, PromptTurn, ToolCallStep } from "@/shared/steps";
import {
  extractToolErrors,
  type ToolErrorRecord,
} from "@/shared/eval-matching";
import { buildPinnedTurnAccounting, runPinnedTurn } from "./pinned-turn";
import type { PinnedTurnSsePayload } from "./pinned-turn-sse";
import type { StepEngineOutcome, StepExecutorHandlers } from "./step-executor";
import { hostedAgentStepModel, localAgentStepModel } from "./agent-step/model";

/**
 * Everything `driveLocalEvalTurn` needs except the per-step `promptIndex`/
 * `promptTurn`. The per-turn streaming sinks are built lazily by `buildSinks`
 * (the SSE play-by-play closes over the turn index), not passed statically.
 */
export type LocalStepHandlerContext = Omit<
  DriveLocalEvalTurnParams,
  "promptIndex" | "promptTurn" | "sinks"
> & {
  buildSinks?: (turnOrdinal: number, prompt: string) => LocalEvalTurnSinks;
};

/**
 * Build `onPrompt`/`onToolCall` for the local path. A single shared `acc`
 * (`ctx.acc`) accumulates across steps exactly as the legacy turn loop's `acc`
 * does; each handler reports only what its step added.
 */
export function buildLocalStepHandlers(
  ctx: LocalStepHandlerContext,
): StepExecutorHandlers {
  const { buildSinks, ...driverParams } = ctx;
  const acc: LocalEvalTurnAcc = ctx.acc;

  async function drive(
    promptTurn: PromptTurn,
    turnOrdinal: number,
    expectedQuestions?: number,
  ): Promise<StepEngineOutcome> {
    const messagesBefore = acc.conversationMessages.length;
    const spansBefore = acc.capturedSpans.length;
    const viewCallsBefore = ctx.browser.viewToolCalls?.length ?? 0;
    const inBefore = acc.accumulatedUsage.inputTokens ?? 0;
    const outBefore = acc.accumulatedUsage.outputTokens ?? 0;
    const totalBefore = acc.accumulatedUsage.totalTokens ?? 0;
    const errorBefore = acc.iterationError;

    const outcome = await driveLocalEvalTurn({
      ...driverParams,
      promptIndex: turnOrdinal,
      promptTurn,
      expectedQuestions,
      acc,
      sinks: buildSinks?.(turnOrdinal, promptTurn.prompt),
    });

    // Delta the acc mutated into a return-style outcome.
    const messages = acc.conversationMessages.slice(messagesBefore);
    const spans = acc.capturedSpans.slice(spansBefore);
    const toolCalls = viewToolEvidenceForStep(acc.toolsCalledByPrompt[turnOrdinal] ?? [], ctx.browser.viewToolCalls?.slice(viewCallsBefore) ?? []);
    const toolErrors = acc.toolErrorsByPrompt[turnOrdinal] ?? [];
    const usage = {
      inputTokens: (acc.accumulatedUsage.inputTokens ?? 0) - inBefore,
      outputTokens: (acc.accumulatedUsage.outputTokens ?? 0) - outBefore,
      totalTokens: (acc.accumulatedUsage.totalTokens ?? 0) - totalBefore,
    };
    // A fatal error newly set by THIS step (the loop stops; the verdict reads it).
    const newError =
      acc.iterationError && acc.iterationError !== errorBefore
        ? acc.iterationError
        : undefined;

    return {
      ...(messages.length ? { messages } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(toolErrors.length ? { toolErrors } : {}),
      ...(spans.length ? { spans } : {}),
      usage,
      // Optional-chained: `driveLocalEvalTurn` always returns an outcome, but
      // this bridge has no business crashing over one it did not get.
      ...(outcome?.kind === "cancelled" ? { cancelled: true } : {}),
      ...(outcome?.kind === "completed" && outcome.pinnedCall
        ? { pinnedCall: outcome.pinnedCall }
        : {}),
      ...(newError
        ? {
            ...(acc.timeout ? { timeout: acc.timeout } : {}),
            iterationError: newError,
            ...(acc.iterationErrorDetails
              ? { iterationErrorDetails: acc.iterationErrorDetails }
              : {}),
            setupFailure: acc.pinnedSetupFailure,
          }
        : {}),
    };
  }

  // R2: drive a model turn (prompt or widget `ui/message` follow-up) and return
  // the delta derived from THIS turn's new messages + spans — NOT the
  // `acc.toolsCalledByPrompt[turnOrdinal]` / `acc.toolErrorsByPrompt[turnOrdinal]`
  // indices, which for a follow-up sharing the parent's turn ordinal hold the
  // PARENT turn's data (the silent mis-grade trap). Capturing the span delta also
  // surfaces `toolErrors` for follow-up turns (the gap `driveFollowUp` had).
  // NOTE: `onPrompt` migrates onto this in R3, once the hosted recursion is gone
  // and a prompt turn's message slice is unambiguous; the pinned `toolCall` path
  // stays on `drive()` (model-free, different delta source).
  async function driveTurn(
    promptTurn: PromptTurn,
    turnOrdinal: number,
  ): Promise<StepEngineOutcome> {
    const messagesBefore = acc.conversationMessages.length;
    const spansBefore = acc.capturedSpans.length;
    const viewCallsBefore = ctx.browser.viewToolCalls?.length ?? 0;
    const inBefore = acc.accumulatedUsage.inputTokens ?? 0;
    const outBefore = acc.accumulatedUsage.outputTokens ?? 0;
    const totalBefore = acc.accumulatedUsage.totalTokens ?? 0;
    const errorBefore = acc.iterationError;

    const outcome = await driveLocalEvalTurn({
      ...driverParams,
      promptIndex: turnOrdinal,
      promptTurn,
      acc,
      sinks: buildSinks?.(turnOrdinal, promptTurn.prompt),
    });

    const messages = acc.conversationMessages.slice(messagesBefore);
    const spans = acc.capturedSpans.slice(spansBefore);
    const toolCalls = viewToolEvidenceForStep(driverParams.extractToolCalls({ messages }), ctx.browser.viewToolCalls?.slice(viewCallsBefore) ?? []);
    const toolErrors = extractToolErrors({
      spans,
      messages: messages as Array<{ role: string; content: unknown }>,
    });
    const usage = {
      inputTokens: (acc.accumulatedUsage.inputTokens ?? 0) - inBefore,
      outputTokens: (acc.accumulatedUsage.outputTokens ?? 0) - outBefore,
      totalTokens: (acc.accumulatedUsage.totalTokens ?? 0) - totalBefore,
    };
    const newError =
      acc.iterationError && acc.iterationError !== errorBefore
        ? acc.iterationError
        : undefined;
    return {
      ...(messages.length ? { messages } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(toolErrors.length ? { toolErrors } : {}),
      ...(spans.length ? { spans } : {}),
      usage,
      // Optional-chained: `driveLocalEvalTurn` always returns an outcome, but
      // this bridge has no business crashing over one it did not get.
      ...(outcome?.kind === "cancelled" ? { cancelled: true } : {}),
      ...(newError
        ? {
            ...(acc.timeout ? { timeout: acc.timeout } : {}),
            iterationError: newError,
            ...(acc.iterationErrorDetails
              ? { iterationErrorDetails: acc.iterationErrorDetails }
              : {}),
            setupFailure: acc.pinnedSetupFailure,
          }
        : {}),
    };
  }

  return {
    onPrompt: ({ step, turnOrdinal }) =>
      drive(
        { id: step.id, prompt: step.prompt, expectedToolCalls: [] },
        turnOrdinal,
      ),
    onToolCall: ({ step, turnOrdinal }) =>
      drive(
        {
          id: step.id,
          prompt: "",
          expectedToolCalls: [],
          pinnedToolCall: {
            serverName: step.serverName,
            toolName: step.toolName,
            arguments: desanitizeFromConvexTransport(step.arguments),
          },
        },
        turnOrdinal,
        step.expectedQuestions,
      ),
    onFollowUp: ({ text, turnOrdinal }) =>
      driveTurn(
        { id: `followup-${turnOrdinal}`, prompt: text, expectedToolCalls: [] },
        turnOrdinal,
      ),
    onAgentModel: localAgentStepModel(ctx),
  };
}

/** Everything `driveHostedEvalTurn` needs except the per-turn `promptIndex`/`prompt`/`widgetChecks`. */
export type HostedStepHandlerContext = Omit<
  DriveHostedEvalTurnParams,
  "promptIndex" | "prompt" | "widgetChecks"
> & {
  /** Mirrors `DriveLocalEvalTurnParams.resolvePinnedServerKey`: resolve a pinned
   *  server ref to a connected manager key (`undefined` ⇒ not-connected setup
   *  failure). */
  resolvePinnedServerKey: (pinned: PinnedToolCall) => string | undefined;
  /** Iteration-level pinned tool failures, kept OFF the driver acc so
   *  `driveHostedEvalTurn` stays pinned-agnostic. The runner threads this into
   *  the verdict's `failOnToolError` gate (the hosted analogue of
   *  `LocalEvalTurnAcc.pinnedToolErrors`). */
  pinnedToolErrors: ToolErrorRecord[];
  /** Streaming only: the shared pinned SSE synthesis (absent ⇒ batch, headless). */
  emitPinnedTurn?: (payload: PinnedTurnSsePayload) => void;
};

/**
 * Production `StepExecutorHandlers` for the HOSTED (MCPJam / org cloud) path — the
 * hosted analogue of {@link buildLocalStepHandlers}. `driveHostedEvalTurn` also
 * mutates a shared `acc` (`{messageHistory, capturedSpans, accumulatedUsage,
 * toolsCalledByPrompt}`) and returns a `completed`/`cancelled`/`failed` outcome;
 * the bridge reports the per-step delta. Pinned (`toolCall`) steps never touch
 * the backend: `runPinnedTurn` is model-free, so `onToolCall` executes it
 * inspector-side and stores the pinned turn's messages in the Eval transcript.
 */
export function buildHostedStepHandlers(
  ctx: HostedStepHandlerContext,
): StepExecutorHandlers {
  const acc = ctx.acc;

  async function drivePrompt(
    prompt: string,
    turnOrdinal: number,
  ): Promise<StepEngineOutcome> {
    const messagesBefore = acc.messageHistory.length;
    const spansBefore = acc.capturedSpans.length;
    const viewCallsBefore = ctx.browser.viewToolCalls?.length ?? 0;
    const inBefore = acc.accumulatedUsage.inputTokens ?? 0;
    const outBefore = acc.accumulatedUsage.outputTokens ?? 0;
    const totalBefore = acc.accumulatedUsage.totalTokens ?? 0;

    const outcome = await driveHostedEvalTurn({
      ...ctx,
      promptIndex: turnOrdinal,
      prompt,
      acc,
    });

    const messages = acc.messageHistory.slice(messagesBefore);
    const spans = acc.capturedSpans.slice(spansBefore);
    const toolCalls = viewToolEvidenceForStep(acc.toolsCalledByPrompt[turnOrdinal] ?? [], ctx.browser.viewToolCalls?.slice(viewCallsBefore) ?? []);
    const usage = {
      inputTokens: (acc.accumulatedUsage.inputTokens ?? 0) - inBefore,
      outputTokens: (acc.accumulatedUsage.outputTokens ?? 0) - outBefore,
      totalTokens: (acc.accumulatedUsage.totalTokens ?? 0) - totalBefore,
    };

    return {
      ...(messages.length ? { messages } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(spans.length ? { spans } : {}),
      usage,
      ...(outcome.kind === "cancelled" ? { cancelled: true } : {}),
      ...(outcome.kind === "failed"
        ? {
            ...(outcome.timeout ? { timeout: outcome.timeout } : {}),
            iterationError: outcome.iterationError,
            ...(outcome.iterationErrorDetails
              ? { iterationErrorDetails: outcome.iterationErrorDetails }
              : {}),
            // WHICH LAYER failed, carried across the bridge.
            //
            // Dropping these was enough to make provider attribution dead on
            // the hosted path entirely: `drive-hosted-eval-turn` classifies the
            // failure, `step-executor` propagates whatever it is handed, and
            // `evals-runner` builds `stepError` from it — but this conversion
            // sat in the middle copying only the message, so `errorSource` was
            // always undefined and no hosted run was ever attributed.
            ...(outcome.errorSource
              ? { errorSource: outcome.errorSource }
              : {}),
            ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
            ...(typeof outcome.errorHttpStatus === "number"
              ? { errorHttpStatus: outcome.errorHttpStatus }
              : {}),
            ...(outcome.errorInfra ? { errorInfra: outcome.errorInfra } : {}),
          }
        : {}),
    };
  }

  // R2: drive a model turn (prompt or widget `ui/message` follow-up) and return
  // the delta derived from THIS turn's new messages + spans, NOT
  // `acc.toolsCalledByPrompt[turnOrdinal]` (the shared-turn mis-grade trap). The
  // span delta surfaces `toolErrors`. `driveHostedEvalTurn` no longer self-recurses
  // for follow-ups (R3 deleted that); the executor owns the bounded drain-loop.
  async function driveTurn(
    prompt: string,
    turnOrdinal: number,
  ): Promise<StepEngineOutcome> {
    const messagesBefore = acc.messageHistory.length;
    const spansBefore = acc.capturedSpans.length;
    const viewCallsBefore = ctx.browser.viewToolCalls?.length ?? 0;
    const inBefore = acc.accumulatedUsage.inputTokens ?? 0;
    const outBefore = acc.accumulatedUsage.outputTokens ?? 0;
    const totalBefore = acc.accumulatedUsage.totalTokens ?? 0;

    const outcome = await driveHostedEvalTurn(
      { ...ctx, promptIndex: turnOrdinal, prompt, widgetChecks: [] },
      "widget-follow-up",
    );

    const messages = acc.messageHistory.slice(messagesBefore);
    const spans = acc.capturedSpans.slice(spansBefore);
    const toolCalls = viewToolEvidenceForStep(ctx.extractToolCalls(messages), ctx.browser.viewToolCalls?.slice(viewCallsBefore) ?? []);
    const toolErrors = extractToolErrors({
      spans,
      messages: messages as Array<{ role: string; content: unknown }>,
    });
    const usage = {
      inputTokens: (acc.accumulatedUsage.inputTokens ?? 0) - inBefore,
      outputTokens: (acc.accumulatedUsage.outputTokens ?? 0) - outBefore,
      totalTokens: (acc.accumulatedUsage.totalTokens ?? 0) - totalBefore,
    };
    return {
      ...(messages.length ? { messages } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(toolErrors.length ? { toolErrors } : {}),
      ...(spans.length ? { spans } : {}),
      usage,
      ...(outcome.kind === "cancelled" ? { cancelled: true } : {}),
      ...(outcome.kind === "failed"
        ? {
            ...(outcome.timeout ? { timeout: outcome.timeout } : {}),
            iterationError: outcome.iterationError,
            ...(outcome.iterationErrorDetails
              ? { iterationErrorDetails: outcome.iterationErrorDetails }
              : {}),
            // WHICH LAYER failed, carried across the bridge.
            //
            // Dropping these was enough to make provider attribution dead on
            // the hosted path entirely: `drive-hosted-eval-turn` classifies the
            // failure, `step-executor` propagates whatever it is handed, and
            // `evals-runner` builds `stepError` from it — but this conversion
            // sat in the middle copying only the message, so `errorSource` was
            // always undefined and no hosted run was ever attributed.
            ...(outcome.errorSource
              ? { errorSource: outcome.errorSource }
              : {}),
            ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
            ...(typeof outcome.errorHttpStatus === "number"
              ? { errorHttpStatus: outcome.errorHttpStatus }
              : {}),
            ...(outcome.errorInfra ? { errorInfra: outcome.errorInfra } : {}),
          }
        : {}),
    };
  }

  // Model-free pinned turn, executed inspector-side (mirrors the local pinned
  // branch in driveLocalEvalTurn). The whole body is caught: local is shielded
  // by runLocalIteration's broad iteration catch, but nothing wraps
  // executeSteps on the hosted path — a throw from `dismissCarriedWidget` /
  // `renderPinnedToolResult` would otherwise escape persistence entirely.
  async function drivePinned(
    step: ToolCallStep,
    turnOrdinal: number,
  ): Promise<StepEngineOutcome> {
    const pinned: PinnedToolCall = {
      serverName: step.serverName,
      toolName: step.toolName,
      arguments: desanitizeFromConvexTransport(step.arguments),
    };
    let cancelledRawMessages: ModelMessage[] | undefined;
    let historyRecorded = false;
    try {
      const serverId = ctx.resolvePinnedServerKey(pinned);
      // Mirror the local pinned branch's pre-steps; the executor already
      // stamped `setActivePromptIndex(turnOrdinal)` before dispatching here.
      ctx.browser.setActiveWidgetChecks([]);
      await ctx.browser.dismissCarriedWidget();
      const result = await runPinnedTurn({
        pinned,
        resolvedServerKey: serverId,
        mcpClientManager: ctx.mcpClientManager,
        browser: ctx.browser,
        promptIndex: turnOrdinal,
        toolPolicyGate: ctx.toolPolicyGate,
        expectedQuestions: step.expectedQuestions,
      });
      const accounting = buildPinnedTurnAccounting(pinned, result);
      let recordedMessages: ModelMessage[] = [
        accounting.userMessage,
        accounting.assistantMessage,
      ];
      if (
        ctx.harness &&
        getHarnessAdapter(ctx.harness).mcpNativeDelivery !== "web-connector" &&
        result.toolCall &&
        result.toolCallId &&
        result.toolResult !== undefined
      ) {
        const toolName = result.toolCall.toolName;
        const toolCallMessage: ModelMessage = {
          role: "assistant",
          content: [
            { type: "text", text: accounting.summary },
            {
              type: "tool-call",
              toolCallId: result.toolCallId,
              toolName,
              input: result.toolCall.arguments,
            },
          ],
        };
        const resultText =
          typeof result.toolResult === "string"
            ? result.toolResult
            : JSON.stringify(result.toolResult) ?? "";
        const toolResultMessage: ModelMessage = {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: result.toolCallId,
              toolName,
              output: result.toolResultIsError
                ? { type: "error-text", value: resultText }
                : { type: "text", value: resultText },
            },
          ],
        };
        recordedMessages = [
          accounting.userMessage,
          toolCallMessage,
          toolResultMessage,
        ];
        cancelledRawMessages = recordedMessages;
        const structuredContentRule = structuredContentRuleOf(
          ctx.modelVisibleMcpToolResults,
        );
        const resultMessage = [
          {
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolCallId: result.toolCallId,
                toolName,
                state: "output-available",
                input: result.toolCall.arguments,
                output: omitPinnedNativeHiddenTextResources(
                  structuredContentRule
                    ? stripPinnedNativeToolResultMetadata(result.toolResult)
                    : filterPinnedNativeToolResultText(
                        result.toolResult,
                        ctx.modelVisibleMcpToolResults,
                      ),
                  ctx.modelVisibleMcpToolResults,
                ),
              },
            ],
          } satisfies Omit<UIMessage, "id">,
        ];
        const convertedResult = await convertToModelMessages(resultMessage);
        const resultWithOrigin: ModelMessage[] = convertedResult.map(
          (message) => {
            if (message.role === "assistant" && Array.isArray(message.content)) {
              return {
                ...message,
                content: message.content.map((part) =>
                  part.type === "tool-call" &&
                  part.toolCallId === result.toolCallId
                    ? {
                        ...part,
                        providerOptions: mergeMcpToolOriginMetadata(
                          part.providerOptions,
                          serverId,
                        ),
                      }
                    : part,
                ),
              };
            }
            if (message.role === "tool") {
              return {
                ...message,
                content: message.content.map((part) =>
                  part.type === "tool-result" &&
                  part.toolCallId === result.toolCallId
                    ? {
                        ...part,
                        providerOptions: mergeMcpToolOriginMetadata(
                          part.providerOptions,
                          serverId,
                        ),
                      }
                    : part,
                ),
              };
            }
            return message;
          },
        );
        const modelVisibleResult = await mapMcpImageToolOutputs(resultWithOrigin, {
          modelVisibleMcpToolResults: {
            ...ctx.modelVisibleMcpToolResults,
            structuredContent: structuredContentRule ?? "both",
          },
          abortSignal: ctx.abortSignal,
          ...(serverId
            ? {
                resolveLinkedResourceServerId: () => serverId,
                readLinkedResource: ({
                  serverId: linkedServerId,
                  uri,
                  options,
                }) =>
                  options?.abortSignal
                    ? ctx.mcpClientManager.readResource(
                        linkedServerId,
                        { uri },
                        { signal: options.abortSignal },
                      )
                    : ctx.mcpClientManager.readResource(linkedServerId, { uri }),
              }
            : {}),
        });
        if (ctx.abortSignal?.aborted) {
          throw ctx.abortSignal.reason ?? new Error("Operation aborted");
        }
        (acc.pendingNativeToolResults ??= []).push({
          server: step.serverName,
          tool: toolName,
          callId: result.toolCallId,
          input: result.toolCall.arguments,
          output: modelVisibleResult,
          isError: result.toolResultIsError === true,
        });
      }
      acc.messageHistory.push(...recordedMessages);
      // The trace transcript moves at every site the model transcript does; a
      // pinned turn is inspector-executed (no harness narration to enrich), so
      // its slice is identical in both.
      acc.traceMessageHistory.push(...recordedMessages);
      historyRecorded = true;
      (acc.toolsCalledByPrompt[turnOrdinal] ??= []).push(
        ...accounting.toolCalls,
      );
      ctx.pinnedToolErrors.push(...accounting.toolErrors);
      ctx.emitPinnedTurn?.({
        turnIndex: turnOrdinal,
        prompt: accounting.prompt,
        messages: acc.messageHistory,
        spans: acc.capturedSpans,
        usage: acc.accumulatedUsage,
        ...(result.toolCall ? { toolCall: result.toolCall } : {}),
        ...(result.toolCallId ? { toolCallId: result.toolCallId } : {}),
        ...("toolResult" in result ? { toolResult: result.toolResult } : {}),
        ...(result.toolResultIsError
          ? { toolResultIsError: result.toolResultIsError }
          : {}),
        ...(result.toolError ? { toolError: result.toolError } : {}),
        ...(result.iterationError
          ? { iterationError: result.iterationError }
          : {}),
      });
      return {
        messages: recordedMessages,
        ...(accounting.toolCalls.length
          ? { toolCalls: accounting.toolCalls }
          : {}),
        ...(accounting.toolErrors.length
          ? { toolErrors: accounting.toolErrors }
          : {}),
        // The result reaches grading here, never through `messageHistory`.
        pinnedCall: accounting.evidence,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        ...(accounting.iterationError
          ? { iterationError: accounting.iterationError, setupFailure: result.setupFailure === true }
          : {}),
      };
    } catch (error) {
      if (
        ctx.abortSignal?.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        if (cancelledRawMessages && !historyRecorded) {
          acc.messageHistory.push(...cancelledRawMessages);
          acc.traceMessageHistory.push(...cancelledRawMessages);
        }
        return {
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          cancelled: true,
        };
      }
      // Not a setup failure (that flag means "pinned server not connected");
      // a failed outcome halts the executor, records the remaining steps as
      // skipped, and lets the iteration persist with the error.
      const message = error instanceof Error ? error.message : String(error);
      return {
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        iterationError: `pinned tool call "${step.toolName}" failed: ${message}`,
      };
    }
  }

  return {
    onPrompt: ({ step, turnOrdinal }) => drivePrompt(step.prompt, turnOrdinal),
    onToolCall: ({ step, turnOrdinal }) => drivePinned(step, turnOrdinal),
    onFollowUp: ({ text, turnOrdinal }) => driveTurn(text, turnOrdinal),
    onAgentModel: hostedAgentStepModel(ctx),
  };
}

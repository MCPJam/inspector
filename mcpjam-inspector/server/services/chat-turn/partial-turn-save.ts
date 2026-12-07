/**
 * The hook an engine calls when a chat turn was stopped, or failed without its
 * conversation being saved. It saves the turn's trace alone, so the turn
 * reaches trace exports labelled `stopped` or `failed` while the conversation,
 * its token totals and every screen stay as they were.
 */

import type { Context } from "hono";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { logger } from "../../utils/logger.js";
import { getRequestLogger } from "../../utils/request-logger.js";
import { abortable } from "../sessionSimulation/target-discovery.js";
import {
  PARTIAL_TURN_BUDGET_MS,
  persistPartialTurnToConvex,
  type PartialTurnSaveOutcome,
} from "../../utils/partial-turn-ingestion.js";
import type { SecretScrubber } from "../../utils/secrets/secret-scrubber";
import {
  endedTurnOutcome,
  settleSpansForStop,
  stampFailedSpans,
  withOpenSpans,
  type OpenStep,
  type OpenToolCall,
} from "./partial-turn-spans.js";

/** No `usage`: a trace-only turn counts toward no token total. */
export interface PartialTurnTrace {
  turnId: string;
  promptIndex: number;
  startedAt: number;
  endedAt: number;
  outcome: "stopped" | "failed";
  spans: EvalTraceSpan[];
  modelId: string;
}

/** Awaited by the engine; never throws. */
export type OnPartialTurn = (trace: PartialTurnTrace) => Promise<void>;

export type { OpenStep } from "./partial-turn-spans.js";

/** When a failure path closed the turn's spans (turn-relative ms), and why. */
export interface TurnFailure {
  atMs: number;
  errorType?: string;
}

/** Codes are cut to 64 characters, the most a span's `errorType` holds. */
export function turnFailure(
  atMs: number,
  code: string | undefined,
): TurnFailure {
  return { atMs, errorType: code?.slice(0, 64) };
}

/**
 * What a turn saved with its conversation gains when the chat screen passed
 * the hook: its outcome, and the failure's code on the spans the failure
 * closed. Headless callers pass no hook: they copy the trace into saves that
 * state no outcome.
 */
export function savedTurnLabels(
  spans: EvalTraceSpan[],
  stepFailed: boolean,
  failure: TurnFailure | undefined,
): { outcome: "completed" | "failed"; spans?: EvalTraceSpan[] } {
  if (!stepFailed) return { outcome: "completed" };
  if (!failure) return { outcome: "failed" };
  return {
    outcome: "failed",
    spans: stampFailedSpans({
      spans,
      failMs: failure.atMs,
      errorType: failure.errorType ?? "_OTHER",
      stripMessageRanges: false,
    }),
  };
}

/**
 * The trace of a turn that did not complete, from what its engine recorded.
 * Undefined when no span is left, such as a stop before the first step.
 */
export function partialTurnTrace(input: {
  trace: Pick<
    PartialTurnTrace,
    "turnId" | "promptIndex" | "startedAt" | "modelId" | "spans"
  >;
  signalFired: boolean;
  /** The engine took its cancellation path for an abort-shaped error. */
  abortShaped: boolean;
  /** Epoch ms the request signal fired. */
  stopAt?: number;
  failure?: TurnFailure;
  openSteps?: readonly OpenStep[];
  openToolCalls?: readonly OpenToolCall[];
}): PartialTurnTrace | undefined {
  const { trace } = input;
  const ended = endedTurnOutcome(input.signalFired, input.abortShaped);
  const endedAt =
    ended.outcome === "stopped" && input.stopAt !== undefined
      ? input.stopAt
      : Date.now();
  const { failure } = input;
  // A failure recorded before the open step began was retried past (context
  // compaction): it keeps the spans it closed, and the turn ended later.
  const retried =
    failure !== undefined &&
    (input.openSteps ?? []).some((step) => step.startMs > failure.atMs);
  const earlier = retried ? failure : undefined;
  const ending = retried ? undefined : failure;
  const failMs = ending?.atMs ?? endedAt - trace.startedAt;
  const spans =
    ended.outcome === "stopped"
      ? settleSpansForStop({
          spans: trace.spans,
          stopMs: endedAt - trace.startedAt,
          openSteps: input.openSteps,
          openToolCalls: input.openToolCalls,
        })
      : stampFailedSpans({
          spans: withOpenSpans({
            spans: earlier
              ? stampFailedSpans({
                  spans: trace.spans,
                  failMs: earlier.atMs,
                  errorType: earlier.errorType ?? "_OTHER",
                  stripMessageRanges: false,
                })
              : trace.spans,
            atMs: failMs,
            failed: true,
            openSteps: input.openSteps,
            openToolCalls: input.openToolCalls,
          }),
          failMs,
          errorType: ending?.errorType ?? ended.errorType ?? "_OTHER",
          stripMessageRanges: true,
        });
  if (spans.length === 0) return undefined;
  return {
    turnId: trace.turnId,
    promptIndex: trace.promptIndex,
    startedAt: trace.startedAt,
    endedAt,
    outcome: ended.outcome,
    spans,
    modelId: trace.modelId,
  };
}

export interface PartialTurnSaveContext {
  chatSessionId?: string;
  sourceType?: "direct" | "scenario";
  projectId?: string;
  scenarioId?: string;
  /** Called at save time; a stopped turn's request may have ended by then. */
  getAuthorization?: () => Promise<string>;
  authHeader?: string;
  secretScrubber?: SecretScrubber;
  /** The provenance the conversation save adds to its trace. */
  turnFields?: () => Record<string, unknown>;
  c?: Context;
}

function logFields(result: PartialTurnSaveOutcome) {
  switch (result.outcome) {
    case "saved":
      return { result: "saved" as const };
    case "skipped":
    case "not-attempted":
      return { result: "skipped" as const, reason: result.reason };
    case "failed":
      return {
        result: "failed" as const,
        failureKind: result.failureKind,
        ...(result.status !== undefined
          ? { ingestStatusCode: result.status }
          : {}),
      };
  }
}

/**
 * Undefined when the turn has no conversation id to save under. The hook
 * ends within `PARTIAL_TURN_BUDGET_MS`, authorization included, because the
 * engine awaits it before the turn's cleanup.
 */
export function buildOnPartialTurn(
  ctx: PartialTurnSaveContext,
): OnPartialTurn | undefined {
  const { chatSessionId } = ctx;
  if (!chatSessionId) return undefined;
  return async (trace) => {
    try {
      const deadline = Date.now() + PARTIAL_TURN_BUDGET_MS;
      let authHeader = ctx.authHeader;
      if (ctx.getAuthorization) {
        authHeader = await abortable(
          ctx.getAuthorization(),
          AbortSignal.timeout(PARTIAL_TURN_BUDGET_MS),
        ).catch((error: unknown) => {
          logger.warn("Partial turn save authorization unavailable", {
            errorName: error instanceof Error ? error.name : typeof error,
          });
          return undefined;
        });
      }
      const result = await persistPartialTurnToConvex({
        chatSessionId,
        ...(ctx.sourceType ? { sourceType: ctx.sourceType } : {}),
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.scenarioId ? { scenarioId: ctx.scenarioId } : {}),
        authHeader,
        ...(ctx.secretScrubber ? { secretScrubber: ctx.secretScrubber } : {}),
        turnTrace: { ...ctx.turnFields?.(), ...trace },
        deadline,
      });
      const payload = {
        ...logFields(result),
        turnOutcome: trace.outcome,
        ...(ctx.sourceType ? { sourceType: ctx.sourceType } : {}),
      };
      if (ctx.c) {
        getRequestLogger(ctx.c, "services.chat-turn.partial-turn-save").event(
          "chat.partial_turn.persist",
          payload,
        );
      } else {
        logger.info("[partial-turn] trace save finished", payload);
      }
    } catch (error) {
      logger.warn("[partial-turn] trace save failed", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  };
}

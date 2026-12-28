import { AsyncLocalStorage } from "node:async_hooks";
import type { TranscriptClientDecision } from "@mcpjam/sdk/predicates";
import type { InputExchange } from "../../../shared/eval-input-exchange.js";
import type { OffRecordingMark } from "../../../shared/eval-step-replay.js";

/** Why the run denied a call itself: no rule fit it, or its rule's cap was used up. */
export type ApprovalOffRecording = "no-rule" | "over-cap";

/** Where a decision happened and what it cost, beside the transcript entry. */
export type ClientDecisionDetail = {
  /** The authored step running when it was made. */
  stepId?: string;
  /** How long the run took to present and settle it. */
  ms: number;
  /** Set when the run left the recording here. */
  mark?: OffRecordingMark;
};

/**
 * One iteration's decisions channel: every question a server asked and every
 * tool call the client decided, in order, as `IterationTranscript.clientDecisions`
 * reads them. `serverAsked` and `approvalDecided` grade it, and a decision no
 * saved reply or rule covered is marked `offRecording`.
 */
export interface ClientDecisionLog {
  /** Live, in order. The step executor's point-in-time checks read it. */
  readonly decisions: TranscriptClientDecision[];
  /** One per decision, by position. */
  readonly details: ClientDecisionDetail[];
  /** Each question as the run answered it, with its turn, for the iteration's evidence. */
  readonly questions: ReadonlyArray<{ promptIndex?: number; exchange: InputExchange }>;
  /** The authored step now running and its turn; the executor reports them as each step starts. */
  setActiveStep(stepId: string | undefined, promptIndex?: number): void;
  activeStep(): string | undefined;
  question(exchange: InputExchange, ms: number): void;
  approval(
    decision: { server?: string; tool: string; approved: boolean; offRecording?: ApprovalOffRecording },
    ms: number,
  ): void;
}

const APPROVAL_MARK_REASON: Record<ApprovalOffRecording, string> = {
  "no-rule": "No approval rule fits this call, so the run denied it.",
  "over-cap": "This call went past its approval rule's limit, so the run denied it.",
};

export function createClientDecisionLog(): ClientDecisionLog {
  const decisions: TranscriptClientDecision[] = [];
  const details: ClientDecisionDetail[] = [];
  const questions: Array<{ promptIndex?: number; exchange: InputExchange }> = [];
  let active: string | undefined;
  let turn: number | undefined;
  const add = (decision: TranscriptClientDecision, ms: number, mark?: OffRecordingMark) => {
    decisions.push(decision);
    details.push({
      ...(active !== undefined && { stepId: active }),
      ms: Math.max(0, ms),
      ...(mark && { mark }),
    });
  };
  return {
    decisions,
    details,
    questions,
    setActiveStep: (stepId, promptIndex) => {
      active = stepId;
      turn = promptIndex;
    },
    activeStep: () => active,
    question(exchange, ms) {
      // A request to the run's model is not a question to the person.
      if (exchange.kind !== "question") return;
      questions.push({ ...(turn !== undefined && { promptIndex: turn }), exchange });
      // A form question no saved reply fit. A URL question is declined by
      // design, since an eval cannot follow a link, so it marks nothing, and
      // an agent step answering is part of the case.
      const offRecording = exchange.replyIndex === undefined && exchange.mode === "form" &&
        exchange.byAgent !== true;
      const where = {
        ...(exchange.server !== undefined && { server: exchange.server }),
        ...(exchange.tool !== undefined && { tool: exchange.tool }),
      };
      add({
        kind: "question",
        ...where,
        message: exchange.message,
        outcome:
          exchange.action === "accept"
            ? "accepted"
            : exchange.action === "decline"
              ? "declined"
              : "cancelled",
        // As recorded: a saved reply's secret keeps its placeholder.
        ...(exchange.content !== undefined && { content: exchange.content }),
        ...(offRecording && { offRecording: true }),
      }, ms, offRecording ? {
        kind: "question",
        ...where,
        message: exchange.message,
        reason: "No saved reply fits this question, so the run declined it.",
      } : undefined);
    },
    approval({ server, tool, approved, offRecording }, ms) {
      add({
        kind: "approval",
        ...(server !== undefined && { server }),
        tool,
        outcome: approved ? "approved" : "denied",
        ...(offRecording && { offRecording: true }),
      }, ms, offRecording && {
        kind: "approval",
        ...(server !== undefined && { server }),
        tool,
        reason: APPROVAL_MARK_REASON[offRecording],
      });
    },
  };
}

/** The marks each authored step left, for its step result. */
export function offRecordingMarksByStep(
  log: ClientDecisionLog | undefined,
): Map<string, OffRecordingMark[]> {
  const byStep = new Map<string, OffRecordingMark[]>();
  for (const { stepId, mark } of log?.details ?? []) {
    if (!stepId || !mark) continue;
    byStep.set(stepId, [...(byStep.get(stepId) ?? []), mark]);
  }
  return byStep;
}

const logScope = new AsyncLocalStorage<ClientDecisionLog | undefined>();

/** Runs one iteration's steps with `log` as the channel its decisions land in. */
export function withClientDecisionLog<T>(
  log: ClientDecisionLog | undefined,
  run: () => T,
): T {
  return logScope.run(log, run);
}

export function currentClientDecisionLog(): ClientDecisionLog | undefined {
  return logScope.getStore();
}

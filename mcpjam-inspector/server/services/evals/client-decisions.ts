import { AsyncLocalStorage } from "node:async_hooks";
import type { TranscriptClientDecision } from "@mcpjam/sdk/predicates";
import type { InputExchange } from "../../../shared/eval-input-exchange.js";

/**
 * One iteration's decisions channel: every question a server asked and every
 * tool call the client decided, in order, as `IterationTranscript.clientDecisions`
 * reads them. `serverAsked` and `approvalDecided` grade it, and a decision no
 * saved reply or rule covered is marked `offRecording`.
 */
export interface ClientDecisionLog {
  /** Live, in order. The step executor's point-in-time checks read it. */
  readonly decisions: TranscriptClientDecision[];
  /** How long the run took to present and settle each decision, by position. */
  readonly durationsMs: number[];
  question(exchange: InputExchange, ms: number): void;
  approval(
    decision: { server?: string; tool: string; approved: boolean; offRecording: boolean },
    ms: number,
  ): void;
}

export function createClientDecisionLog(): ClientDecisionLog {
  const decisions: TranscriptClientDecision[] = [];
  const durationsMs: number[] = [];
  const add = (decision: TranscriptClientDecision, ms: number) => {
    decisions.push(decision);
    durationsMs.push(Math.max(0, ms));
  };
  return {
    decisions,
    durationsMs,
    question(exchange, ms) {
      // A request to the run's model is not a question to the person.
      if (exchange.kind !== "question") return;
      add({
        kind: "question",
        ...(exchange.server !== undefined && { server: exchange.server }),
        ...(exchange.tool !== undefined && { tool: exchange.tool }),
        message: exchange.message,
        outcome:
          exchange.action === "accept"
            ? "accepted"
            : exchange.action === "decline"
              ? "declined"
              : "cancelled",
        // A form question no saved reply fit. A URL question is declined by
        // design, since an eval cannot follow a link, so it marks nothing.
        ...(exchange.replyIndex === undefined &&
          exchange.mode === "form" && { offRecording: true }),
      }, ms);
    },
    approval({ server, tool, approved, offRecording }, ms) {
      add({
        kind: "approval",
        ...(server !== undefined && { server }),
        tool,
        outcome: approved ? "approved" : "denied",
        ...(offRecording && { offRecording: true }),
      }, ms);
    },
  };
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
